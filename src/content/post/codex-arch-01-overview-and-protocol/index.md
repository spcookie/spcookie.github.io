---
title: "从一次模型调用到 60 万行生产级 Harness：Codex CLI 渐进式架构全景与 SQ/EQ 协议解耦"
publishDate: "2026-12-29T10:00:00+08:00"
description: "为什么 50 行的 while 循环做不出好用的 Coding Agent？以最新 Codex CLI（codex-rs v0.181）60 万行 Rust 源码为样本，拆解五层架构全景、arg0 单二进制多态分发与 SQ/EQ 异步双队列协议。"
tags: ["ai", "Agent", "Codex", "Rust", "架构设计"]
series: codex-agent-architecture
seriesOrder: 1
draft: false
---

第一次写 Coding Agent 的人，大多写过下面这段不超过 30 行的程序：读一行终端输入，调一次大模型接口，如果模型返回了 `shell` 工具调用，就用 `subprocess` 跑完命令，把标准输出拼回消息数组继续请求，直到模型返回普通文本。

跑通第一个 Demo 往往只需要半小时。但只要把它放进真实的日常开发，问题会在一天之内集中爆发：

1. **界面假死与取消失灵**：一条 `cargo test` 跑了 40 秒，或者流式推理卡在半路，你想按 `Ctrl+C` 只停掉当前这一步、顺便补一句“别跑全量测试，只跑单测”，结果要么整个进程直接退出、上下文全丢，要么终端根本没响应。
2. **越界审批无处挂起**：模型准备执行 `rm -rf` 或联网装包，安全策略要求停下来等用户拍板（允许一次、本会话允许、拒绝并附带修改意见）。在同步函数调用栈里，等待人工输入会把整个执行线程死死卡住。
3. **宿主机裸奔与孤儿进程**：模型在测试脚本里顺手起了个后台开发服务器，Turn 结束后子进程还在后台占着端口；更危险的是，没有任何系统级边界阻止一条拼错的命令改写 `.git/hooks` 或读取本机密钥。
4. **多端演进彻底锁死**：今天你在写终端界面（TUI），明天团队要在 CI 里跑无头模式（Headless），后天 VS Code 插件和桌面端 App 也要接入同一个 Agent 内核。如果核心循环里到处散落着终端打印和键盘监听代码，每扩一个端就得把 Agent 重写一遍。

在前两篇实战文章[《提示词工程、上下文工程和 Harness 工程，差在哪儿？》](/posts/prompt-context-harness/)与[《Harness Engineering 中文教程》](/posts/harness-engineering/)里，我们站在**使用者与项目维护者**的视角，讨论了如何给智能体准备指令、上下文与验收环境。从这一篇开始，我们换到**系统架构师与源码实现者**的视角，把目前开源界工程完成度最高的本地编程智能体之一 —— **OpenAI Codex CLI**（`openai/codex` 最新 Rust 主干 `v0.181`，逾 60 万行 Rust 代码、90+ Crates）拆开，一层一层看清一个生产级 Agent Harness 究竟是怎么长出来的。

:::note[专栏阅读约定与源码基线]
本专栏所有源码分析均对齐 `openai/codex` 仓库 `codex-rs/` 最新主干（`rust-v0.181.x` 系列），拒绝过时的早期 TypeScript 原型。每一篇解决一个渐进式架构阶段的核心矛盾，按**“演进痛点 → 架构原理与图解 → 最新 Rust 源码走读 → 设计取舍对比 → CLI 实战配置”**展开。
:::

## 渐进式演进：从紧耦合循环到一核多端

先不急着陷入 90 多个 Crate 的目录树。我们把架构演进放慢成三个阶段，看 Codex 是如何一步步拆掉那个脆弱的 `while` 循环的。点击下方图解顶部的标签，对比三个阶段的结构变化：

:::figure-tabs
::image[阶段一：终端读写、HTTP 请求与子进程执行绑死在同一个同步循环里，任何一步阻塞都会冻住全局，且无法跨端复用。]{src="stage1-tight-loop.svg" width="640" tab="1. 紧耦合循环" selected}
::image[阶段二：引入 SQ（提交队列）与 EQ（事件队列）双异步通道，Session 变成纯粹的无头状态机，客户端只负责投递意图与消费事件流。]{src="stage2-sq-eq-core.svg" width="640" tab="2. SQ/EQ 异步解耦"}
::image[阶段三：ThreadManager 统一托管多会话与共享服务，向上同时驱动 TUI、CI 无头执行、IDE JSON-RPC 与 MCP 服务，向下通过 arg0 单二进制多态派发沙箱与补丁工具。]{src="stage3-multi-surface-harness.svg" width="640" tab="3. 一核多端生产架构"}
:::

这一演进路线背后的第一条架构铁律非常清晰：**Agent 内核必须对“谁在驱动它”一无所知。**

在 Codex 的设计中，`codex-core` 里没有任何一行渲染终端颜色、监听键盘按键或弹窗询问用户的 UI 代码。当模型需要执行一条越界命令时，内核只做两件事：向事件队列（EQ）发出一帧携带唯一关联 ID 的 `ExecApprovalRequest` 事件，然后把当前异步任务挂起在一个 `oneshot` 通道上；至于外面的宿主是在终端里画一个选择框、在 VS Code 里弹一个通知条，还是在无头 CI 里直接按策略自动驳回，最后都只是往提交队列（SQ）塞回一帧 `Op::ExecApproval` 而已。

## 60 万行 `codex-rs` 的五层职责地图

打开 `openai/codex` 仓库下的 `codex-rs/Cargo.toml`，你会看到一个包含 90 多个成员 Crate 的庞大 Workspace。初学者直接扎进去很容易迷路。按依赖方向从上往下切分，整座代码库可以归入五个清晰的职责层：

::image[codex-rs 五层职责地图。上层宿主全部收敛到 L4 协议契约与 L3 核心编排层，底层模型传输与三端内核沙箱彼此正交隔离。]{src="crate-domains.svg" width="640" alt="codex-rs 分为 L5 接入层、L4 契约层、L3 编排层、L2 能力层与 L1 底座层五个架构层次。"}

这五层恰好构成了本专栏 **10 篇渐进式架构演进**的完整路线图：

| 专栏篇序 | 架构演进阶段 | 解决的核心工程矛盾 | 重点解剖的 `codex-rs` Crates |
| --- | --- | --- | --- |
| **第 01 篇（本文）** | 协议与骨架解耦 | UI 阻塞、难以取消、多客户端无法复用同一内核 | `cli`, `arg0`, `protocol`, `core` (`CodexThread`, `SessionIo`) |
| **第 02 篇** | 核心执行循环与传输 | Turn/Step 边界治理、高吞吐推理下的 HTTP 往返瓶颈与 ZDR 合规 | `core/session/turn`, `codex-api`, `websocket-client`, `model-provider` |
| **第 03 篇** | 上下文装配与缓存 | $O(N^2)$ 历史膨胀、分层指令覆盖、动态状态变更击穿 Prefix Cache | `prompts`, `context-fragments`, `core/agents_md` |
| **第 04 篇** | 行动工具与代码模式 | 一次性命令与交互式 PTY 统一、Diff 行号漂移、多轮串行工具延迟 | `tools`, `apply-patch`, `core/unified_exec`, `code-mode` |
| **第 05 篇** | 三端 OS 原生沙箱 | 不用 Docker 如何在宿主机隔离文件写入并防止网络/DNS 外泄 | `sandboxing`, `linux-sandbox`, `bwrap`, `mxc-sandbox`, `network-proxy` |
| **第 06 篇** | 策略引擎与 AI 审批 | 消除人工“审批疲劳”，用静态规则与独立 AI 陪审团拦截高危操作 | `execpolicy`, `shell-command`, `core/guardian` |
| **第 07 篇** | 状态、压缩与长期记忆 | 崩溃精确恢复、突破上下文窗口上限、跨会话经验沉淀与污染清理 | `rollout`, `state`, `core/compact_remote_v2`, `memories` |
| **第 08 篇** | 渐进式扩展生态 | 避免启动时塞入上百个工具拖垮上下文，实现按需披露与外部连接 | `skills`, `codex-mcp`, `rmcp-client`, `plugin`, `hooks` |
| **第 09 篇** | 多智能体与统一控制面 | 单 Agent 上下文过载、并行改代码冲突、跨进程驱动 IDE 与桌面端 | `agent-roles`, `message-board`, `worktree`, `app-server` |
| **第 10 篇** | 架构师总复盘 | 提炼十大反直觉架构决策，横向对比 Claude Code 并给出自研蓝图 | 全栈复盘与自研 Agent 分阶段落地 Checklist |

看清了全局版图，接下来我们直接切入第一层基石源码：从你敲下 `codex` 回车的那一刻起，二进制入口是怎么初始化的，SQ/EQ 双队列协议又是如何在内存里运转的。

## 核心原理：SQ/EQ（提交队列 / 事件队列）模型

如果你熟悉 Linux 内核的 `io_uring` 或者 NVMe 存储协议，一定对 **SQ/EQ（Submission Queue / Event Queue，也常称 Queue-Pair）** 印象深刻：调用方从不直接调用执行方的业务函数并原地等待返回值，而是把请求封装成带编号的 **Submission** 推入提交队列；执行方异步消费队列，并在状态推进的每一步往事件队列里吐出关联同一编号的 **Event**。

在大模型 Agent 场景下，请求与响应天然就不是 `1:1` 的 RPC 关系，而是典型的 **`1:N` 异步流 + 双向抢占**关系：

- 用户只提交 **1 次** `TurnInput`（“帮我修好这个测试”）；
- Agent 可能会持续吐出 **几十甚至上百个** 事件：推理思考增量（`ReasoningContentDelta`）、工具启动通知、标准输出流式分片、文件补丁预览、越界审批请求（需要客户端反向再投递一次 `Op` 才能继续）、上下文自动压缩通知（`ContextCompacted`），最后才是本轮完成事件；
- 在此期间，用户随时可能投递一帧 `Op::Interrupt` 紧急刹车，或者在运行途中追加一帧 `Steer` 指令修正方向。

用 Mermaid 时序图把一次含“越界审批 + 中途插话/取消”的交互画出来，SQ/EQ 的威力一目了然：

```mermaid
sequenceDiagram
    autonumber
    participant Client as "宿主前端 (TUI / App-Server)"
    participant SQ as "SQ 提交队列 (tx_sub)"
    participant Session as "无头内核 (CodexThread / Session)"
    participant EQ as "EQ 事件队列 (rx_event)"

    Client->>SQ: submit(id="sub-1", TurnInput("运行测试并修 Bug"))
    SQ->>Session: 异步出队，启动 Turn 采样循环
    Session-->>EQ: Event(id="sub-1", TurnStarted)
    Session-->>EQ: Event(id="sub-1", AgentReasoningDelta("先执行测试..."))
    EQ-->>Client: 流式渲染思考过程

    Note over Session: 工具命令需越界联网，挂起当前工具 Future
    Session-->>EQ: Event(id="sub-1", ExecApprovalRequest(call_id="c1"))
    EQ-->>Client: 弹出审批提示（内核与 UI 均不阻塞）
    Client->>SQ: submit(id="sub-2", Op::ExecApproval(call_id="c1", Approved))
    SQ->>Session: 唤醒 oneshot 挂起点，放行沙箱升级执行

    Session-->>EQ: Event(id="sub-1", ExecCommandOutputDelta("running 12 tests..."))
    Note over Client: 用户发现跑错了目录，按 Esc 取消
    Client->>SQ: submit(id="sub-3", Op::Interrupt)
    SQ->>Session: 触发 CancellationToken.cancel()
    Session-->>EQ: Event(id="sub-1", TurnAborted(Interrupted))
```

注意图中第 7～10 步与第 12～15 步：无论是**内核反向向用户索要审批**，还是**用户随时打断正在流式输出的内核**，在 SQ/EQ 模型里都只是往各自队列里多发一帧普通消息，没有任何跨层回调锁死的风险。

## 最新 `codex-rs` 源码深度走读

下面我们沿着 `codex-rs` 的真实调用路径，依次拆解 **二进制入口多态分发（`arg0`）**、**协议契约定义（`protocol`）** 与 **内核会话队列实现（`core`）** 三个关键模块。

### 1. `codex-arg0`：一个二进制文件如何分饰多角？

打开 `codex-rs/cli/src/main.rs`，整个 CLI 程序的真正起点并不是 `clap::Parser::parse()`，而是包在最外层的 `arg0_dispatch_or_else`（定义于 `codex-rs/arg0/src/lib.rs`）。

为什么一个命令行工具需要在 `main()` 的第一行拦截 `argv[0]`（即进程启动时的可执行文件名）？这源于本地 Coding Agent 极特殊的分发难题：

1. 模型在执行 Shell 命令或内部工具时，经常需要调用 `apply_patch` 来打文件补丁；
2. 在 Linux 上启动原生沙箱时，`bwrap`（bubblewrap）进入隔离命名空间后，需要再执行一个专门挂载 `seccomp-bpf` 系统调用过滤器的辅助程序 `codex-linux-sandbox`；
3. 如果把这些辅助程序拆成三四个独立的二进制文件随包分发，一旦用户只把 `codex` 拷进了 `/usr/local/bin`，或者版本升级时漏更了某个辅助二进制，整个沙箱和补丁链路就会当场崩溃。

Codex 借鉴了嵌入式 Linux 中 **BusyBox** 的经典手法 —— 把所有辅助工具全部静态编译进同一个 `codex` 可执行文件，启动时创建临时软链接目录并注入 `PATH`，再根据 `argv[0]` 的名字瞬间切换身份：

```rust
// 源码路径：codex-rs/arg0/src/lib.rs（节选核心逻辑）
pub const TERMINAL_RESUME_TOKEN_ENV: &str = "OSC7577_TOKEN";
const LEGACY_RESUME_TOKEN_ENV: &str = "PROGRAM_RESUME_TOKEN";

const APPLY_PATCH_ARG0: &str = "apply_patch";
const MISSPELLED_APPLY_PATCH_ARG0: &str = "applypatch";

pub struct Arg0PathEntryGuard {
    // 字段按声明顺序析构！必须先关闭文件锁，再删除临时目录，
    // 否则在 NFS 网络文件系统上会残留 `.nfs*` 幽灵文件。
    _lock_file: File,
    _temp_dir: TempDir,
    paths: Arg0DispatchPaths,
}

pub fn arg0_dispatch() -> Option<Arg0PathEntryGuard> {
    // 1. 安全擦除：主进程在单线程启动初期抹掉终端恢复凭证，防止泄露给后续派生的子进程
    for key in [TERMINAL_RESUME_TOKEN_ENV, LEGACY_RESUME_TOKEN_ENV] {
        unsafe {
            #[cfg(target_os = "linux")]
            linux_startup_env::scrub_value(key);
            std::env::remove_var(key);
        }
    }

    // 2. 读取 argv[0] 文件名进行多态路由
    let mut args = std::env::args_os();
    let argv0 = args.next().unwrap_or_default();
    let exe_name = Path::new(&argv0).file_name().and_then(|s| s.to_str()).unwrap_or("");

    if exe_name == CODEX_LINUX_SANDBOX_ARG0 {
        codex_linux_sandbox::run_main(); // 变身 Linux 沙箱启动器（永不返回）
    } else if exe_name == APPLY_PATCH_ARG0 || exe_name == MISSPELLED_APPLY_PATCH_ARG0 {
        // 变身独立补丁执行器，执行完直接 exit
        // ...
    }
    // 3. 常规启动：创建带 apply_patch 等软链的临时目录，前置注入 PATH
    // ...
}
```

短短几十行启动代码里，藏着三个只有大规模真实落地才会踩出来的工程细节：

- **连模型的拼写错误都提前兜底了**：注意常量 `MISSPELLED_APPLY_PATCH_ARG0 = "applypatch"`。工程团队在海量轨迹里发现，大模型偶尔会在 Shell 里手滑把 `apply_patch` 敲成少一个下划线的 `applypatch`。与其让命令报错浪费一轮推理重试，不如直接在 `arg0` 软链里把两个名字都接住！
- **Rust 结构体字段顺序防 `.nfs*` 泄漏**：在 `Arg0PathEntryGuard` 中，`_lock_file` 必须声明在 `_temp_dir` 之前。因为 Rust 按字段声明顺序依次调用 `Drop` —— 如果先删目录而后关文件句柄，企业环境中挂载在 NFS 上的主目录会自动生成删不掉的 `.nfs0000...` 锁文件。
- **单线程期原地擦除凭证内存**：像 `OSC7577_TOKEN` 这类终端面板恢复令牌只允许交互式 CLI 自身持有。仅仅调用 `env::remove_var` 在某些 Linux libc 实现下仍可能在 `/proc/self/environ` 留痕，因此 Codex 在创建 Tokio 多线程运行时之前，专门调用 `linux_startup_env::scrub_value` 原地覆写了环境变量内存字节。

### 2. `codex-protocol`：强类型契约与跨语言代码生成约束

穿过 `cli` 入口后，所有前端与内核对话的唯一普通话定义在 `codex-rs/protocol/src/protocol.rs` 中。文件开头的模块注释只有两句话，却点透了整个会话层的通信哲学：

```rust
//! Defines the protocol for a Codex session between a client and an agent.
//!
//! Uses a SQ (Submission Queue) / EQ (Event Queue) pattern to asynchronously communicate
//! between user and agent.
```

在协议层，客户端发往内核的指令被抽象为 `Op` 枚举，而内核吐给客户端的通知被抽象为 `Event` 结构体与 `EventMsg` 枚举：

```rust
// 源码路径：codex-rs/protocol/src/protocol.rs（核心结构归纳）
pub enum Op {
    /// 中止当前正在执行的 Turn，但保留后台长驻终端进程；服务端随后发出 TurnAborted
    Interrupt,
    /// 仅当目标 Turn 没有排队中的待处理输入时才安全中断，通过 oneshot 立即回执决策
    InterruptIfNoPendingInput {
        turn_id: String,
        reply: oneshot::Sender<bool>,
    },
    /// 主动清理当前会话关联的所有后台长驻终端进程
    CleanBackgroundTerminals,
    /// 用户输入、审批决策（ExecApproval / PatchApproval）、上下文手动压缩（Compact）、
    /// 实时语音流控制（RealtimeConversation*）、动态配置热更新等数十种操作变体...
}

pub struct Event {
    /// 与触发该事件的 Submission `id` 严格关联，用于全链路因果追踪
    pub id: String,
    /// 具体事件载荷
    pub msg: EventMsg,
}

/// 来自 Agent 的响应事件流
/// NOTE: 确保变体内部不要直接包裹裸 Option 类型，否则会破坏扩展端的代码自动生成！
#[derive(Debug, Clone, Deserialize, Serialize, Display, JsonSchema, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(tag = "type")]
pub enum EventMsg {
    Error(ErrorEvent),
    Warning(WarningEvent),
    GuardianWarning(WarningEvent),
    ContextCompacted(ContextCompactedEvent),
    AuthRecoveryStarted(AuthRecoveryEvent),
    AuthRecoveryCompleted(AuthRecoveryEvent),
    // 以及 Turn 启停、流式文本/推理 Delta、工具调用起止、审批请求、子智能体状态等...
}
```

这里有两处非常值得借鉴的架构细节：

1. **协议定义即跨语言 Schema 真理源**：注意 `EventMsg` 上同时派生的 `JsonSchema`（`schemars`）与 `TS`（`ts-rs`）宏，以及那句醒目的注释 *“Make sure none of these values have optional types, as it will mess up the extension code-gen”*。VS Code 插件与桌面端前端都是 TypeScript 编写的，Codex 直接从 Rust 的协议枚举编译导出 JSON Schema 与 `.ts` 类型声明，任何一端增删字段在编译期就会暴露不兼容，彻底杜绝了手写双端协议的数据漂移。
2. **细粒度中断语义**：早期的取消往往只有一个粗暴的 `Interrupt`。但在最新源码中，Codex 区分了 `Interrupt`（停掉当前 Turn 但保留用户可能还要观察的后台测试/服务终端）、`CleanBackgroundTerminals`（显式杀掉所有后台终端）以及 `InterruptIfNoPendingInput`（防竞态中断：如果用户刚发了一条排队消息，就不要误杀正在收尾的轮次，且不往下一轮历史塞入合成的 `<turn_aborted>` 标记）。

### 3. `SessionIo` 与 `Submission`：为什么有界队列里要包一层 `Box`？

当协议层的 `Op` 进入 `codex-core` 时，内核并没有直接把裸 `Op` 塞进通道，而是在 `codex-rs/core/src/session/submission.rs` 与 `session/mod.rs` 里做了一层精巧的内核级封装：

```rust
// 源码路径：codex-rs/core/src/session/submission.rs
pub(crate) enum SubmissionOp {
    AttachEnvironment(Box<super::environment_attach::EnvironmentAttach>),
    Protocol(Box<Op>),
    Answer(Box<super::prompts::QueuedAnswer>),
    StopWorker(oneshot::Sender<std::sync::Arc<super::worker_stop::WorkerSlots>>),
    TurnInput {
        request: Box<TurnInputRequest<ResolvedUserInput>>,
        mode: TurnInputMode,
        reply: oneshot::Sender<CodexResult<TurnInputSubmission>>,
    },
}

pub(crate) struct Submission {
    pub id: String,
    pub op: SubmissionOp,
    pub turn_extension_init: Option<ExtensionDataInit>,
    /// 跨异步队列传递的 W3C 分布式追踪上下文（OpenTelemetry 链路不断裂）
    pub trace: Option<W3cTraceContext>,
    pub parent_turn_id: Option<String>,
    pub root_turn_id: Option<String>,
    /// 驻留读锁守卫：确保多智能体信箱投递的消息在被消费或丢弃前，目标线程绝不会被内存回收器驱逐！
    pub residency_guard: Option<OwnedRwLockReadGuard<()>>,
    pub message_delivery: Option<crate::agent_communication::MessageDelivery>,
}
```

再看 `CodexThread` 对外暴露的通信句柄 `SessionIo`（位于 `codex-rs/core/src/session/mod.rs`）：

```rust
// 源码路径：codex-rs/core/src/session/mod.rs
#[derive(Clone)]
pub(crate) struct SessionIo {
    // 有界通道在会话启动时会一次性预分配所有槽位内存。
    // 外面套一层 Box 后，每个空闲槽位只占一个 8 字节指针，真正发送时才在堆上分配完整载荷。
    pub(crate) tx_sub: Sender<Box<Submission>>,
    pub(crate) rx_event: Receiver<Event>,
    // 旁路状态观察器：零等待读取当前 Agent 最新运行状态
    pub(crate) agent_status: watch::Receiver<AgentStatus>,
    // 共享的后台循环终止 Future，方便多处调用方同时 .await 优雅停机
    pub(crate) session_loop_termination: SessionLoopTermination,
}
```

这段源码展现了极高的 Rust 系统编程水准：

- **有界通道（Bounded Channel）的槽位内存控制**：为了施加背压（Backpressure）防止客户端疯狂发消息打爆内存，`tx_sub` 使用的是固定容量的有界 `async_channel`。在 Rust 中，有界环形缓冲区在创建时就会按 ` capacity * size_of::<T>()` 一次性分配连续内存。像 `Submission` 和 `Op` 这样包含数十种复杂变体的大枚举，直接放进通道会让每个空闲会话白白占掉大块内存（尤其在多智能体并发开启十几个子会话时）。套上 `Box<Submission>` 后，队列单槽固定只有 **8 字节**！
- **`residency_guard` 读写锁反转妙用**：在 `CodexThread` 结构体里有一把 `residency_gate: Arc<RwLock<()>>`。平时排队的跨智能体邮件会在 `Submission` 里持有一份 `OwnedRwLockReadGuard<()>`（读锁允许任意多条消息并发持有）；而当 `ThreadManager` 想要从内存里卸载/驱逐一个空闲线程时，必须尝试获取这把锁的 **写锁** —— 只要队列里还有任何一条在途消息没处理完，读锁就还没释放，驱逐操作就会天然互斥等待，从根源上消灭了“消息刚进队列，接收方 Session 已经被卸载”的并发竞态！
- **附件解析前置化**：注意 `TurnInputRequest<ResolvedUserInput>` 的类型参数。注释明确规定：*“Turn input crosses this queue only after the submitting host has resolved its attachments.”* 客户端提及的图片、本地路径等附件必须在进队列前解析校验完毕，保持内核事件循环纯洁高效。

### 4. `ThreadManager`：多会话与共享基础设施的总管家

单个会话由 `CodexThread`（包装 `Arc<Session>` 与 `SessionIo`）承载，而整个进程内的所有会话（包括主会话、代码审查子会话、多智能体派生的 Worker 会话）都归 `codex-rs/core/src/thread_manager.rs` 中的 `ThreadManager` 统一编排。

`ThreadManager` 维护着一个 `ThreadRegistry` 注册表，并把昂贵的跨会话基础设施抽取为进程级共享服务：

- **统一鉴权与模型目录**：`AuthManager`（OAuth 令牌自动续期）与 `SharedModelsManager`（模型能力与上下文窗口元数据缓存）；
- **统一安全与连接池**：`ExecPolicyManager`（编译好的策略树）、`McpManager`（外部 MCP Server 连接生命周期）与 `PluginsManager`；
- **多智能体拓扑存储**：`AgentGraphStore`（记录父子智能体派生树，支持 `AgentTreeShutdown` 级联优雅关停整棵智能体树）。

## 架构设计取舍与横向对比

读到这里，我们停下来思考两个最常被问到的架构“为什么”。

### 为什么 OpenAI 放弃早期 TypeScript 版，全面用 Rust 重写 Codex CLI？

2025 年 4 月 Codex CLI 刚开源时其实是基于 Node.js + TypeScript 编写的，但短短两个月后 OpenAI 就宣布全面转向 `codex-rs` 原生实现。从今天的 60 万行源码回看，这次重写绝不是“语言洁癖”，而是由本地 Coding Agent 的四个硬约束决定的：

| 评估维度 | Node.js / TypeScript 方案的掣肘 | Rust (`codex-rs`) 原生方案的收益 |
| --- | --- | --- |
| **零依赖安装与启动** | 强依赖宿主机 Node 版本（常见 Node 18/20/22 冲突与原生模块编译失败），冷启动百毫秒级 | 单一静态编译二进制（Linux 下甚至集成 `tikv_jemallocator` + `musl`），零运行时依赖，毫秒级启动 |
| **内核级沙箱系统调用** | 在 JS 运行时里操作 Linux `unshare`/Mount Namespace、`seccomp-bpf` 字节码或 Windows 进程令牌极度别扭且易出安全漏洞 | 原生安全封装系统调用，结合 `arg0` 直接自举成为 `codex-linux-sandbox` 启动器，零外部脚本依赖 |
| **高并发流式 TUI 渲染** | 单线程 Event Loop 既要解析高频 SSE/WebSocket JSON 分片，又要跑海量文件搜索与终端重绘，GC 抖动易掉帧 | Tokio 多线程异步运行时把内核采样、文件检索（`file-search`）、网络代理与 Ratatui 60fps 终端渲染彻底隔离 |
| **协议类型与内存安全** | 运行时动态对象容易在数十种事件流和跨智能体并发状态中漏判分支 | 巨型代数数据类型（`enum Op` / `EventMsg`）编译器穷尽检查 + 借用检查器消灭并发数据竞争 |

### SQ/EQ 队列架构 vs 传统 Callback / 单体 CLI 架构

对比市面上的其他 Agent 框架与工具，也能看清 Codex 在控制流解耦上的取舍：

- **对比 LangChain / 传统 SDK 的 Callback 钩子模式**：Callback 模式把控制权留在深层递归调用栈中，只允许外部注册 `on_tool_start` / `on_llm_new_token` 监听器。一旦遇到“暂停整轮对话等待远程 IDE 用户点击审批、甚至中途恢复到另一台机器继续跑”的场景，深层调用栈很难序列化和异步挂起；而 SQ/EQ 把每次输入输出都显式物化为可追踪、可落盘（直通第 07 篇要讲的 `Rollout` 账本）的消息帧。
- **对比紧耦合终端 Agent**：很多终端 Agent 先把 TUI 做到了极致，后期想提供 SDK 或 IDE 插件时，只能靠外层套一个伪终端（PTY）去抓取屏幕 ANSI 字符流 —— 既脆弱又丢失结构化语义。Codex 从底层就把 `Session` 做成了只认 `SQ/EQ` 的无头引擎，因此无论是终端 `codex-tui`、脚本 `codex exec`，还是给 VS Code 供电的 `codex app-server`，拿到的都是完全一致的一等公民结构化事件。

## Codex CLI 实战用法：亲手验证“一核多端”与目录解剖

理解了底层骨架，再回看 Codex CLI 的命令行入口与本地目录结构，所有设计就都能对上号了。

### 1. 同一个二进制的四种运行形态

你可以在本地终端依次体验 `codex`（由 `codex-rs/cli/src/main.rs` 统一分发）驱动同一个 `codex-core` 的四种宿主模式：

```bash
# 形态 1：交互式 TUI 模式（默认入口，启动 codex-tui 通过内存 SQ/EQ 直连 Session）
codex

# 形态 2：无头非交互模式（启动 codex-exec，适合 CI 流水线、Git Hook 与批量脚本）
codex exec --sandbox read-only "梳理当前仓库的目录结构与构建命令"

# 形态 3：JSON-RPC 2.0 统一控制面（VS Code 插件与桌面端 App 背后真正调用的守护接口）
codex app-server --listen stdio://

# 形态 4：作为标准 MCP Server 暴露给外部智能体编排器调用
codex mcp-server
```

如果你想亲眼看看第三种形态（`app-server`）是如何把内部 SQ/EQ 包装成跨进程协议的，甚至可以在终端里用一行管道直接跟它握手：

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"arch-lab","version":"0.1.0"}}}' \
  | codex app-server --listen stdio://
```

你会看到它立刻从标准输出吐回包含服务端版本与能力集的标准 JSON-RPC 响应帧 —— 这正是“一核多端”最直观的证明。

### 2. `$CODEX_HOME`（`~/.codex`）本地运行时目录解剖

Codex 启动时会通过 `codex-home` Crate 解析数据目录（默认 `~/.codex`，可通过环境变量 `CODEX_HOME` 覆盖，做实验时非常有用，比如 `CODEX_HOME=/tmp/codex-lab codex` 可以开一个完全干净的沙盒配置环境）：

```text
~/.codex/
├── config.toml          # 用户级核心配置（模型、沙箱 Profile、MCP Servers、特性开关）
├── auth.json            # 登录凭证存储（若启用系统密钥环则由 keyring-store 托管）
├── AGENTS.md            # 个人全局长期指令（所有项目共享，优先级低于项目内 AGENTS.md）
├── sessions/            # 按日期分目录存放的 Rollout 会话事件账本（JSONL 格式）
├── sqlite / state db    # 会话索引、Token 累计与后台记忆提取任务抢占锁（codex-state）
├── memories/            # 两阶段后台合并生成的长期记忆文件（codex-memories）
├── skills/              # 用户级自定义技能包
└── log/                 # 运行时诊断与追踪日志（TUI 模式下不会污染终端屏幕）
```

### 3. 开启协议级日志追踪 SQ/EQ 流转

在阅读源码或排查自定义工具/MCP 故障时，可以通过 `RUST_LOG` 环境变量打开 `codex_core` 与协议层的细粒度日志（TUI 模式下日志会自动写进 `~/.codex/log/`，无头 `exec` 模式下可直接观察）：

```bash
RUST_LOG=codex_core=debug,codex_protocol=trace \
  codex exec --sandbox read-only "列出当前目录下的 Markdown 文件"
```

配合 `~/.codex/sessions/` 下最新生成的 `.jsonl` Rollout 文件，你能清晰看到每一帧用户提交是如何转化为内部事件、如何关联 `id` 并最终落盘的。

## 自研 Agent 架构启示录（Stage 1 清单）

如果今天你要从零架构一个面向生产环境的 Agent 系统，从 Codex CLI 的第一层底座中至少可以直接带走四条准则：

- [ ] **第一天就切断 UI 与内核的直接调用**：哪怕前期只做一个命令行版本，也先用一对异步通道（`Submission Queue` + `Event Queue`）把内核封成无头状态机。所有人工确认（审批、追问）都设计成“发出请求事件 + 等待下一帧提交”，未来接 Web、IDE 或 CI 时几乎零改造成本。
- [ ] **每帧消息必须携带因果关联 ID 与 Trace 上下文**：并发工具调用、子智能体回调和用户中途打断交织在一起时，像 `Submission.id` + `W3cTraceContext` 这样的全链路信封是唯一能帮你理清时序的救命绳。
- [ ] **为取消（Cancellation）设计分级语义**：不要只做一个“杀进程”开关。区分“中断当前轮推理但保留后台环境”“无待处理输入时安全中断”和“彻底销毁会话树”，用户体验会提升一个量级。
- [ ] **认真对待分发与进程边界**：本地 Agent 会高频派生子进程。学会利用单二进制多态（`arg0`）收敛辅助工具依赖，并在进程启动第一时间擦除不应被模型子进程继承的敏感环境变量。

---

搭好了 `SQ/EQ` 异步骨架，此时 `CodexThread` 已经能稳稳接住外部投递进来的 `TurnInput` 了。下一篇（**第 02 篇**），我们推门进入 `codex-core` 的心脏 `run_turn` —— 看看一轮对话内部的 **Thread / Turn / Step 三级循环**究竟如何运转，为什么推理速度冲上 1000 TPS 后必须从 HTTP SSE 演进到 **WebSocket 持久增量连接**，以及为什么 Codex 宁可每次重传上下文也坚决不用 `previous_response_id`。

## 源码索引与参考资料

- **核心源码路径（`openai/codex`）**：
  - 单二进制多态入口：`codex-rs/cli/src/main.rs`、`codex-rs/arg0/src/lib.rs`
  - SQ/EQ 协议契约：`codex-rs/protocol/src/protocol.rs`
  - 会话队列与线程管理：`codex-rs/core/src/session/submission.rs`、`codex-rs/core/src/session/mod.rs`、`codex-rs/core/src/codex_thread.rs`、`codex-rs/core/src/thread_manager.rs`
- **官方工程博客与文档**：
  - OpenAI Engineering：[Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/)（Michael Bolin, 2026）
  - Codex 官方文档：[Codex CLI Overview](https://developers.openai.com/codex/cli/)
- **架构图谱与延伸阅读**：
  - GitMir 代码架构模型：[OpenAI Codex Architecture — 30 Areas, 30 Paths](https://gitmir.com/models/codex/architecture)
  - 社区源码拆解：[GitHub Discussion #17051](https://github.com/openai/codex/discussions/17051) 及《Claude Code 和 Codex 的 Harness 设计哲学》
