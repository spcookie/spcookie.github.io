---
title: "解构 Agent Loop：Turn 生命周期、Responses API 与 WebSocket 增量传输优化"
publishDate: "2026-12-29T11:00:00+08:00"
description: "深入 codex-core 心脏 run_turn：拆解 Thread/Turn/Step 三级循环、中途插话 Steer 机制、ZDR 零数据保留下的加密推理链复用，以及从无状态 HTTP SSE 到 WebSocket 持久增量连接的 40% 提速演进。"
tags: ["ai", "Agent", "Codex", "Rust", "WebSocket", "架构设计"]
series: codex-agent-architecture
seriesOrder: 2
draft: false
---

在[上一篇](/posts/codex-arch-01-overview-and-protocol/)中，我们拆解了 Codex CLI 的外层骨架：客户端把用户的意图打包成 `Submission` 塞进提交队列（SQ），无头内核 `CodexThread` 一边后台运转，一边把进度切成细碎的 `Event` 吐回事件队列（EQ）。

现在，镜头推近到 `CodexThread` 内部。当队列里弹出一条“帮我定位并修好失败的测试”时，Agent 真正的心脏 —— **Agent Loop（智能体执行循环）** 开始跳动。

看似只是“调模型 → 跑工具 → 再调模型”的循环，一旦放进高并发、强合规、追求极致响应速度的生产环境，立刻会撞上三道硬墙：

1. **执行粒度与中途纠偏难题**：用户只发了一句话，Agent 却可能连续执行 25 次文件读取和命令测试。如果跑到第 10 步时，你从流式日志里一眼看出它找错了目录，你肯定不希望按 `Ctrl+C` 把前 9 步积累的上下文全作废重来 —— 如何在**不中断当前轮次**的前提下，把一句“去 `packages/web` 下面找”精准塞进第 11 次模型采样之前？
2. **零数据保留（ZDR）与推理链失忆的冲突**：前沿编程模型在调工具前会产生深层的内部推理状态（Reasoning）。企业安全合规要求开启 **ZDR（Zero Data Retention，服务端绝不落盘客户会话数据）**，这意味着你不能在服务端存一个会话 ID 让它自己查历史；可如果客户端拿不到模型的私有原始思维链，下一步把工具结果发回去时，模型岂不是瞬间“忘记”自己上一步为什么要调这个工具？
3. **1000 TPS 时代的反常识性能瓶颈**：过去模型每秒只吐 60 个 Token，HTTP 建连和请求解析那几百毫秒根本没人注意。但当高速编程模型（如 `GPT-5.3-Codex-Spark`）的推理吞吐冲上 **1000+ Tokens/s** 时，一个包含 20 步工具调用的任务里，**等待 API 网关重复校验与重分词整包历史 JSON 的 CPU 时间，竟然超过了 GPU 真正生成代码的时间**！

这一篇，我们就深入 `codex-rs/core/src/session/turn.rs` 与 `codex-rs/core/src/client.rs`，看清 Codex 如何用一套精密的三级循环与双模传输层同时解开这三个死结。

## 核心心智模型：Thread ⊃ Turn ⊃ Step 三级生命周期

阅读 `codex-core` 源码前，必须先把三个在代码里高频出现、却极易在口语中混为一谈的名词对齐：

| 层级概念 | 源码对应核心载体 | 生命周期起点与终点 | 核心职责边界 |
| --- | --- | --- | --- |
| **Thread（会话线程）** | `CodexThread` / `Session` | 新建会话或 `codex resume` 时创建，退出或驱逐时销毁 | 持有跨轮次的完整对话历史、Rollout 落盘账本、长期权限配置与后台存活的交互终端 |
| **Turn（对话轮次）** | `run_turn()` / `TurnContext` | 用户发起一次输入启动；模型给出最终答复且无后续工具/插话时结束 | 绑定一次明确的用户任务目标、独立的 `CancellationToken`、单轮粘性路由状态与单轮 Diff 追踪 |
| **Step（采样步）** | `StepContext` / `run_sampling_request()` | Turn 内部 `loop` 的单次迭代：发一次推理请求 + 执行该次请求产出的所有工具调用 | 吸收在途插话（Steer）、检查上下文窗口水位、发起一次 Responses API 流式采样并等待本批工具落地 |

一句话概括：**一个 `Thread` 由若干轮 `Turn` 串成；而每一轮 `Turn` 内部，又包含 1 到 $K$ 个 `Step` 的闭环迭代。**

用 Mermaid 状态图把单轮 `Turn` 内部的真实流转画出来，你会发现它远比教科书上的双节点 ReAct 图丰富得多：

```mermaid
stateDiagram-v2
    [*] --> PreTurnCheck: 收到 TurnInput
    PreTurnCheck --> PreCompact: 模态校验 & 回收上轮异步 Hook
    PreCompact --> StepPrepare: Token 预估超限时先做前置压缩

    state "Turn 内层主循环 (Step 1..K)" as StepLoop {
        StepPrepare --> DrainSteer: 检查在途 pending_input (中途插话/信箱)
        DrainSteer --> ModelSampling: 动态激活新增 MCP/Plugin & 发起流式推理
        ModelSampling --> ToolDispatch: 收到 function_call / custom_tool_call
        ModelSampling --> TurnConverged: 仅产出 assistant 消息且无待处理输入
        ToolDispatch --> WaitApproval: 触发沙箱越界策略
        WaitApproval --> ToolDispatch: Guardian 或人工审批通过
        ToolDispatch --> MidCompactCheck: 工具输出回填至历史末尾
        MidCompactCheck --> StepPrepare: 仍需下一轮采样 (needs_follow_up)
    }

    TurnConverged --> PostTurnHooks: 执行停止 Hook & 汇总本轮 Token 账单
    StepLoop --> TurnAborted: 收到 Op::Interrupt 触发 CancellationToken
    PostTurnHooks --> [*]
    TurnAborted --> [*]
```

## Responses API 视角：单轮 Turn 内的精确前缀增长

Codex CLI 并不是基于老旧的 `Chat Completions API` 构建的，而是原生构建在 **OpenAI Responses API**（`/v1/responses`）之上。

每次发起一个 `Step` 的模型调用时，Codex 发出的请求体核心由三块组成：`instructions`（模型级系统指令）、`tools`（可用工具规格数组）以及 `input`（按严格时序排列的上下文项列表）。点击下方分步图解的标签，仔细观察从 **Step 1 → Step 2 → Turn 2**，`input` 数组是如何像只追加日志（Append-only Log）一样生长的：

:::figure-tabs
::image[Step 1：客户端组装初始环境与用户问题发出请求；服务端流式返回带加密字段的 reasoning 项、function_call 项，并在响应头下发本轮粘性路由令牌。]{src="step1-initial-request.svg" width="640" tab="1. 首步采样请求" selected}
::image[Step 2：前一步的全部载荷一字不改成为只读前缀（100% 命中服务端 Prefix Cache），仅在末尾依次追加加密推理块、工具调用请求与本地执行输出。]{src="step2-tool-append.svg" width="640" tab="2. 工具回填与前缀复用"}
::image[Step K 与跨轮延续：当模型不再发起工具调用且没有排队插话时，本轮收敛结束并清空粘性路由头；下一轮 Turn 继续在历史末尾追加。]{src="step3-next-turn.svg" width="640" tab="3. 收敛完成与跨轮延续"}
:::

观察第二张图（**2. 工具回填与前缀复用**），你会看到一个极其关键的数据结构细节。当模型在 Step 1 决定调用 `shell` 工具时，Responses API 流式返回的并不只是 `function_call`，前面还紧挨着一个 `type: "reasoning"` 项：

```json
[
  /* ... Step 1 原封不动的前 4 个 input 项（严格前缀匹配） ... */
  {
    "type": "reasoning",
    "summary": [
      { "type": "summary_text", "text": "**排查测试失败原因**\n\n先运行 cargo test 获取报错堆栈..." }
    ],
    "encrypted_content": "gAAAAABpaDWNMxMeLw..."
  },
  {
    "type": "function_call",
    "name": "shell",
    "arguments": "{\"command\":[\"bash\",\"-lc\",\"cargo test\"]}",
    "call_id": "call_8675309"
  },
  {
    "type": "function_call_output",
    "call_id": "call_8675309",
    "output": "test result: FAILED. 1 passed; 1 failed..."
  }
]
```

这就是解开开篇第二个死结（**ZDR 零数据保留 vs 推理链连续性**）的钥匙：

- `summary` 是给人类开发者看的简明思考摘要（TUI 界面上实时滚动的灰色思考文字就来自 `response.reasoning_summary_text.delta` 事件）；
- `encrypted_content` 则是服务端用客户专属密钥加密后的**模型原始隐层推理状态**。服务端自己不落盘任何一行用户代码或聊天记录（满足最严苛的金融/政企 ZDR 合规），只是把密文推给本地的 Codex CLI 保管；下一秒 Codex CLI 在 Step 2 把这段密文连同 `function_call_output` 一起发回去，服务端在内存里瞬时解密还原推理上下文，用完即焚！

## 最新 `codex-rs` 源码深度走读

理清了协议语义，我们直接打开 `codex-rs/core` 的两份核心大文件 —— `session/turn.rs`（3300+ 行）与 `client.rs`（3900+ 行），看工业级实现里那些教科书不会告诉你的细节。

### 1. `run_turn` 与中途插话（Steer）的无损注入

打开 `codex-rs/core/src/session/turn.rs`，`run_turn` 函数在真正进入 `loop` 采样循环前，先做了三道严密的防线：

```rust
// 源码路径：codex-rs/core/src/session/turn.rs（提炼主干逻辑）
pub(crate) async fn run_turn(
    sess: Arc<Session>,
    turn_context: Arc<TurnContext>,
    mut input: Vec<TurnInput>,
    mcp_startup_requirements: &mut McpStartupRequirements,
    prewarmed_client_session: Option<ModelClientSession>,
    cancellation_token: CancellationToken,
) -> CodexResult<Option<String>> {
    // 1. 模态防御：如果当前模型不支持音频输入，但用户挂载了音频文件，提前留痕并快速失败
    let model_info = turn_context.capture_current_model_info();
    if !model_info.input_modalities.contains(&InputModality::Audio)
        && input.iter().any(turn_input_has_uploaded_audio_file)
    {
        // ... 记录输入并返回 unsupported_uploaded_audio_error()
    }

    // 2. 回收上一轮结束后才异步跑完的后台 Hook 结果，避免丢失环境通知
    drain_async_hook_results(&sess, &turn_context, /*before_user_prompt*/ true).await;

    // 3. 复用预热好的连接会话（如已提前握手的 WebSocket），否则新建本轮专属的 ModelClientSession
    let mut client_session =
        prewarmed_client_session.unwrap_or_else(|| sess.services.model_client.new_session());

    // 4. 预估本次新输入的字节折算 Token 数，若加上历史已逼近窗口上限，在入库前先触发前置自动压缩！
    let pending_tokens = /* approx_tokens_from_byte_count(text_bytes) */;
    if auto_compaction_enabled {
        preserve_initial_input_during(
            &sess, &turn_context, &mut input, reads_host_roster,
            run_pre_sampling_compact(&sess, &turn_context, &mut client_session, pending_tokens),
        ).await?;
    }
    // ... 进入内层 Step loop
}
```

紧接着进入内层 `loop`（源码第 626 行附近），这就是开篇第一个问题 —— **“用户如何在不按 Ctrl+C 作废重来的情况下中途插话（Steer）”** 的真实落点：

```rust
// 源码路径：codex-rs/core/src/session/turn.rs（Step 循环顶部节选）
loop {
    // 在每一步即将采样模型前，从会话输入队列中捞取模型运行期间用户新敲入的消息（Steer）
    let can_take_input = can_drain_pending_input
        && sess.work_budget().can_receive_turn_input(sess.thread_id(), &turn_context.sub_id);
    let pending_input = if can_take_input {
        sess.take_for_sampling(&turn_context).await?
    } else {
        Vec::new()
    };

    // 如果用户在插话里新 @ 了某个插件或触发了新的按需 MCP Server，动态追加并排序去重！
    if !pending_input.is_empty() {
        let pending_user_input = input_for_extensions(pending_input.iter().map(|e| &e.input));
        let (pending_required_servers, _) = required_mcp_servers_for_input(
            &sess, turn_context.as_ref(), &pending_user_input,
        ).or_cancel(&cancellation_token).await?;
        required_servers.extend(pending_required_servers);
        required_servers.sort_unstable(); // 关键细节：保持稳定字典序，防止工具列表乱序击穿缓存！
        required_servers.dedup();
    }

    // 执行输入侧 Hook 并以 SteeredUserInput 上下文实时写入 Rollout 账本
    if run_hooks_and_record_input_entries(
        &sess, &turn_context, &input_model, None, &pending_input,
        Recording::Live(PersistContext::SteeredUserInput),
    ).await?.blocked {
        break;
    }

    // 组装本步 StepContext 并发起流式采样 + 并行/串行工具调度...
}
```

看这段代码有多细腻：

1. **安全插话边界（Sampling Boundary）**：当你在 Codex TUI 运行途中直接打字回车发补充指令时，内核并不会粗暴地切断正在飞行的 HTTP/WebSocket 流（那会导致半截损坏的 Tool Call），而是把它暂存在会话的 `input_queue` 里。当前这一步的工具刚执行完、下一步 `run_sampling_request` 刚要发出的瞬间，`sess.take_for_sampling` 会把你的插话捞出来，作为一条正规的 `SteeredUserInput` 追加在工具输出后面一起喂给模型！
2. **随处可见的缓存保卫战**：哪怕是中途动态扩容 `required_servers`，源码也紧跟着写了 `sort_unstable()` + `dedup()`。正如第 03 篇将重点剖析的那样，传给大模型的工具定义只要顺序颠倒一次，整段前缀缓存就会全部失效。

### 2. `x-codex-turn-state`：无状态 HTTP 下的粘性路由契约

打开 `codex-rs/core/src/client.rs`，你会注意到一个每个 Turn 独享一实例的结构体 —— `ModelClientSession`：

```rust
// 源码路径：codex-rs/core/src/client.rs
pub struct ModelClientSession {
    client: ModelClient,
    websocket_session: WebsocketSession,
    /// 用于 HTTP 连接池与服务端粘性路由（Sticky Routing）的单轮状态令牌。
    /// Turn 首步收到服务端的 `x-codex-turn-state` 响应头后写入 OnceLock，
    /// 同一 Turn 内的后续所有重试、续传请求原样带回该请求头，但严禁跨 Turn 携带！
    turn_state: ResponsesTurnState,
}
```

为什么无状态 HTTP 请求还需要一个 `x-codex-turn-state` 头？

设想后端推理集群有成百上千台 GPU/API 节点。如果一个 Turn 里连续 15 步工具调用被负载均衡器随机打散到 15 台不同的机器上，每台机器都得从零加载或跨节点拉取几万 Token 的 KV Cache！通过首步下发、同轮回传 `x-codex-turn-state`，服务端网关可以把同一轮高频迭代的多次请求精准钉（Sticky Route）在同一个热缓存工作节点上；而一旦本轮结束，新的 `ModelClientSession` 自动丢弃旧令牌，既保护了隐私隔离，又允许下一轮重新均衡负载。

### 3. `WebsocketSession`：把 1000 TPS 模型的回路延迟砍掉 40%

现在来看 `client.rs` 里最精彩的重头戏 —— **WebSocket 持久增量连接**。

先看一张架构对比图，理解为什么 HTTP SSE 在超高速模型面前力不从心，以及 Codex 是怎么在 `ModelClientSession` 里破局的：

::image[左：HTTP SSE 每步重传整包历史，API 网关重复解析与鉴权开销随步数线性累加；右：WebSocket 持久连接支持预热握手，经前缀一致性校验后仅发送本步新增的增量项，异常时自动无感降级回 HTTP。]{src="sse-vs-websocket-transport.svg" width="640" alt="对比 HTTP SSE 全量重传与 WebSocket 持久增量续传机制及 HttpFallback 降级保护。"}

根据 OpenAI 工程团队在《Speeding up agentic workflows with WebSockets》中的实测数据：当推理吞吐从 ~65 TPS 跃升至 `GPT-5.3-Codex-Spark` 的 **1000+ TPS** 后，单步 GPU 生成耗时已经缩减到百毫秒级。此时在 HTTP 模式下，每一步都要重新经历“序列化几十上百 KB 的全量对话 JSON → 网络上传 → API 服务反序列化、全量重分词、跑安全分类器”，导致用户明明用着千字每秒的模型，体感却卡在每步之间的停顿上。

在 `codex-rs/core/src/client.rs` 中，Codex 设计了一套**对上层 `Turn` 完全透明的增量差分传输机制**。看下面这组真实的核心数据结构：

```rust
// 源码路径：codex-rs/core/src/client.rs（第 434-510 行核心结构）
#[derive(Debug, Clone)]
struct LastResponse {
    response_id: String,
    items_added: Vec<ResponseItem>,
}

/// WebSocket 增量续传载荷：只携带上一次响应锚点与本步新增的上下文项！
struct WebsocketContinuation {
    response_id: String,
    items: Vec<ResponseItem>,
    from_untraced_warmup: bool,
}

#[derive(Debug, Clone, Copy)]
enum HttpFallback {
    Until(TokioInstant), // 临时退避降级到某个时间点后重试 WebSocket
    Session,             // 当前整个会话周期锁定退回 HTTP SSE
}

/// 严格审计为什么某一次请求不能走增量续传（诊断标签不含任何用户隐私内容）
#[derive(Debug, PartialEq, Eq)]
enum NonIncrementalReason {
    NoPreviousRequest,
    NoPreviousResponse,
    NoPreviousResponseId,
    RequestPropertyChanged { reason: &'static str }, // 模型、工具列表或采样参数发生改变
    InputShortened { previous: &'static str },       // 发生了 Compaction 压缩或回滚，输入变短了
    InputMismatch { previous: &'static str, current: &'static str }, // 历史前缀某一项对不上
}
```

把这四个结构体连起来读，整套增量传输协议的运行精髓跃然纸上：

1. **`generate=false` 零推理连接预热（Prewarm）**：在交互式会话刚启动、用户甚至还在敲字的时候，Codex 就可以调用 `prewarm_websocket()`（内部标记 `warmup = true`）提前完成 TLS/WebSocket 握手、鉴权与初始工具集同步。等用户真正按下回车时，首步请求直接复用热连接，省去了整段建连冷启动延迟。
2. **客户端自动求差（Auto-Diffing）**：上层 `turn.rs` 根本不需要为了 WebSocket 写两套状态逻辑 —— 它依然每一步老老实实构造完整的 `Prompt`。到了 `ModelClientSession` 内部，客户端会拿当前请求与 `WebsocketSession.last_request` + `LastResponse.items_added` 做精确前缀比对：
   - 如果前缀严丝合缝，它只切出末尾新增的那几个 `ResponseItem`（比如刚刚跑完的 `function_call_output` 和用户的 `SteeredUserInput`），打包成轻巧的 `WebsocketContinuation` 推入长连接，服务端直接复用驻留在连接内存里的分词和前置状态继续采样，**端到端全链路提速约 40%**！
   - 如果中间恰好触发了上下文压缩（触发 `NonIncrementalReason::InputShortened`）或者用户中途切换了模型/工具集（触发 `RequestPropertyChanged`），客户端自动判定无法增量，平滑退化为在同一条 WebSocket 上发送一帧全量新基准请求，立刻重建新的增量基线！
3. **`HttpFallback` 无感韧性降级**：企业办公网的代理防火墙常常会拦截或掐断长时 WebSocket 连接。一旦 `stream_responses_websocket` 遭遇握手失败或协议不支持，`WebsocketState` 会立刻设置 `HttpFallback::Until(...)` 或 `HttpFallback::Session`，当场无缝切回 `stream_responses_http` 完成当前采样 —— 用户界面上连一个报错闪烁都不会有。

```mermaid
sequenceDiagram
    autonumber
    participant Turn as "Turn 循环 (turn.rs)"
    participant MCS as "ModelClientSession (client.rs)"
    participant WS as "Responses API (WebSocket 连接)"
    participant HTTP as "Responses API (HTTP SSE 兜底)"

    Note over MCS,WS: 会话空闲期提前预热连接 (prewarm_websocket, generate=false)
    Turn->>MCS: Step 1 请求 (完整 Prompt: [init + user_msg])
    MCS->>WS: 发送基准帧 & 缓存 last_request
    WS-->>MCS: 流式返回 Event + response_id="resp_1" (记录 items_added)
    MCS-->>Turn: 映射为 ResponseEvent (推理增量 + function_call)

    Note over Turn: 本地沙箱执行工具，产出 function_call_output
    Turn->>MCS: Step 2 请求 (完整 Prompt: [Step1 前缀 + output])
    Note over MCS: 前缀校验通过! 切出增量切片 WebsocketContinuation
    MCS->>WS: 仅发送 { previous: "resp_1", items: [function_call_output] }
    WS-->>MCS: 免重复分词/校验，极速流式返回下一轮推理

    opt 企业网关掐断 WebSocket 时自动降级
        WS--xMCS: 连接异常断开
        MCS->>MCS: 标记 HttpFallback::Until(now + backoff)
        MCS->>HTTP: 自动回退 POST /v1/responses (携带完整 Prompt + x-codex-turn-state)
        HTTP-->>Turn: SSE 流式返回，当前 Turn 零中断续跑
    end
```

## 架构设计取舍与深度辨析

### 为什么 Codex 在无状态 HTTP 下坚决不用 `previous_response_id`？

熟悉 OpenAI Responses API 文档的读者一定会问：*“既然嫌 HTTP 每步重传整个 `input` 数组费流量，官方 API 明明提供了 `previous_response_id` 参数，为什么 Codex 在 HTTP 模式下偏偏不用它？”*

这是一个极其经典的**分布式系统架构权衡**：

1. **网络字节是二次方的，但只要命中 Prefix Cache，GPU 推理计算就是线性的**：假设一个 Turn 走了 $M$ 步，每步新增 $L$ 个字节，HTTP 上传的总 JSON 体积确实是 $O(M^2 L)$。但在几十到几百 KB 的纯文本量级上，现代宽带上传多花的时间只有几毫秒；真正昂贵的是大模型 Prefill 计算，而由于每一步旧 Prompt 都是新 Prompt 的**严格字节级前缀**，GPU 侧直接命中 KV Prefix Cache，实际计算复杂度依然是 $O(M L)$。
2. **`previous_response_id` 要求服务端持久化会话历史，直接与 ZDR 冲突**：要在跨 HTTP 请求之间靠一个 ID 找回前文，服务端就必须把前文的明文输入输出存进数据库。对于开启了 **Zero Data Retention（零数据保留）** 的企业客户，服务端按法律与安全承诺**绝对不能持久化存储任何请求载荷**！
3. **WebSocket 持久连接恰恰补齐了最后一块拼图**：为什么 WebSocket 模式又可以用内存级的 `response_id` 增量续传了？因为该状态**只存活在这一条 TCP/WebSocket 连接的进程内存生命周期内**，连接一关内存即释放，既不落盘违反 ZDR，又消灭了千 TPS 时代重复解析全量 JSON 的 API CPU 开销！而一旦连接断开，客户端手里始终握着完整的本地 `Prompt` 账本，随时能在新连接或 HTTP 上全量重放。**“客户端永远持有唯一状态真理源（Client as Source of Truth），服务端只做瞬时内存加速”** —— 这条原则让韧性与合规做到了两全其美。

### 为什么不在每轮之间轮询账户余额和限流配额？

在 `codex-rs/core/src/responses_headers.rs` 里还能看到另一个克制的设计：TUI 右下角显示的 5 小时 / 周度速率限制进度条（Rate Limit Meter），**从来不在后台发独立的 HTTP 轮询请求**。

每一次模型采样响应返回时，响应头里天然就顺带了最新的 `RateLimitSnapshot` 窗口水位，Codex 顺手从 Header 解析更新内存状态；甚至当 Access Token 在长任务中途过期返回 `401 Unauthorized` 时，`client.rs` 里的 `UnauthorizedRecovery` 状态机也会发出 `AuthRecoveryStarted` 事件、静默刷新凭证并原地重试当前请求，绝不轻易让跑了半小时的长 Turn 功亏一篑。

## Codex CLI 实战用法：多后端路由、推理调优与中途插话

看懂了 `turn.rs` 和 `client.rs` 的运转机制，你在日常使用和配置 Codex CLI 时就能精准掌控底层行为了。

### 1. 四种 Responses API 推理后端切换

`codex-model-provider` 把所有实现 Responses API 协议的后端统一收敛到了同一套 `ModelClient` 下：

```bash
# 方式 1：ChatGPT 账号登录（默认走 https://chatgpt.com/backend-api/codex/responses）
codex login
codex

# 方式 2：使用 OpenAI API Key（默认走 https://api.openai.com/v1/responses，支持企业 ZDR 组织）
export OPENAI_API_KEY="sk-..."
codex --config model="gpt-5.2-codex"

# 方式 3：使用本地开源模型（自动对接本机 Ollama 0.13.4+ 或 LM Studio 0.3.39+ 的 /v1/responses 端点）
codex --oss -m gpt-oss:20b
```

如果需要接入企业自建网关、Azure OpenAI 或兼容 Responses API 的代理服务，只需在 `~/.codex/config.toml` 中声明自定义 `model_providers`：

```toml
# ~/.codex/config.toml
model = "gpt-5.2-codex"
model_provider = "corp-gateway"
# 按任务复杂度调节推理深度：low | medium | high | xhigh
model_reasoning_effort = "high"
# 控制界面展示的思考摘要详略：auto | concise | detailed | none
model_reasoning_summary = "detailed"

[model_providers.corp-gateway]
name = "Corporate Responses Gateway"
base_url = "https://ai-gateway.internal.example.com/v1"
env_key = "CORP_OPENAI_API_KEY"
wire_api = "responses"
```

### 2. 善用 Steer（中途插话）而非盲目 `Ctrl+C`

下次在交互式 `codex` TUI 中，看到模型正在跑第 3 个工具、思路稍微偏了一点时，记住 `turn.rs` 里那个精妙的 `take_for_sampling` 循环：

- **需要微调方向时（Steer）**：**不要按 `Esc` / `Ctrl+C`**！直接在底部输入框敲入补充线索（例如：`不用查 legacy 目录，配置都在 astro.config.ts 里`）并发送。你的消息会排队挂在当前 Step 尾部，等当前命令一跑完，立刻合并进下一步请求，前面已命中的 Prefix Cache 分毫不损！
- **方向彻底错了或命令卡死时（Interrupt）**：再按中断键触发 `Op::Interrupt`。此时 `CancellationToken` 会立即掐断当前流式采样与在途工具，把控制权交还给你，而已完成的工具记录仍然保留在当前 `Thread` 历史中。

### 3. 诊断传输层耗时与连接降级

如果你感觉公司网络下 Codex 每步工具切换比家里慢一截，很可能是防火墙拦截了 WebSocket 触发了 `HttpFallback`。可以通过开启传输层日志直接确认当前走的是 `stream_responses_websocket` 还是退化到了 HTTP：

```bash
RUST_LOG=codex_core::client=debug,codex_api=debug \
  codex exec --sandbox read-only "统计 src 目录下各扩展名的文件数量"
```

在日志中检索 `websocket`、`NonIncrementalReason` 或 `x-codex-turn-state`，就能一眼看清每一步到底命中了增量续传，还是发生了全量回退。

## 自研 Agent 架构启示录（Stage 2 清单）

把 Codex 的核心循环浓缩成自研 Agent 时的工程准则，有四点最值得写进你的架构手册：

- [ ] **严格区分 Thread / Turn / Step 三级上下文**：会话管持久化账本，轮次管取消令牌与粘性路由，单步管采样与在途输入吸收。不要把所有状态全堆在一个扁平的 `Agent` 对象里。
- [ ] **预留“采样边界插话口（Steer Queue）”**：在每步工具执行完毕、下一次 LLM 请求发出前设一个非阻塞捞取点。这是让长耗时 Agent 从“黑盒批处理”变成“可实时协同搭档”的关键交互飞跃。
- [ ] **坚持“客户端持有完整账本，长连接只做内存增量加速”**：永远保证客户端在连接断开的任意瞬间都能靠本地状态重放出合法的全量请求；在此基础上叠加 WebSocket 增量帧与粘性路由头，才能兼顾千 TPS 极速响应、网络容错与企业零数据保留（ZDR）。
- [ ] **先估水位再进历史**：在把新一轮大段输入正式写入历史前，先做字节级 Token 快速预估与前置压缩检查（Pre-sampling Compaction），避免一脚踩爆模型上下文窗口导致整轮报错无法恢复。

---

在连续两步的图示里你已经注意到了：为了让每一步推理既快又省钱，Codex 像护眼珠子一样保护着请求开头的**只读精确前缀**。可是，真实开发过程中：`AGENTS.md` 有全局级也有子目录级，用户中途会 `cd` 切换目录，会动态修改沙箱审批模式，MCP 服务器还会随时通知工具列表变了……这些动态变化怎么塞给模型才不会把宝贵的 Prefix Cache 炸得粉碎？

下一篇（**第 03 篇**），我们深入 `codex-rs/prompts`、`context-fragments` 与 `agents_md.rs`，彻底揭开 **五层 Prompt 栈拼装与严格前缀缓存护城河** 的源码真相。

## 源码索引与参考资料

- **核心源码路径（`openai/codex`）**：
  - Turn 与 Step 主循环：`codex-rs/core/src/session/turn.rs`、`codex-rs/core/src/session/step_context.rs`、`codex-rs/core/src/session/sampling_interrupt.rs`
  - HTTP SSE 与 WebSocket 增量客户端：`codex-rs/core/src/client.rs`、`codex-rs/codex-api/`、`codex-rs/websocket-client/`
  - 响应事件映射与限流头解析：`codex-rs/core/src/event_mapping.rs`、`codex-rs/core/src/stream_events_utils.rs`、`codex-rs/core/src/responses_headers.rs`
- **官方工程博客与文档**：
  - OpenAI Engineering：[Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/)（Michael Bolin, 2026-01）
  - OpenAI Engineering：[Speeding up agentic workflows with WebSockets in the Responses API](https://openai.com/index/speeding-up-agentic-workflows-with-websockets/)（Brian Yu & Ashwin Nathan, 2026-04）
  - OpenAI API 文档：[Responses API & Prompt Caching](https://developers.openai.com/api/docs/guides/prompt-caching)
