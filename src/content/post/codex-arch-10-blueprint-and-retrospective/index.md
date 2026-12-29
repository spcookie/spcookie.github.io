---
title: "架构师总复盘：从 60 万行 Codex CLI 提炼你的生产级 Agent 系统设计蓝图"
publishDate: "2026-12-29T19:00:00+08:00"
description: "收官总复盘：一张藏宝总图串联 Codex CLI 九层渐进式架构，深度剖析十大反直觉工程决策，横向对比 Codex CLI、Claude Code 与通用 Agent SDK 的设计哲学分野，并给出从 500 行骨架演进到企业级 Harness 的自研落地路线。"
tags: ["ai", "Agent", "Codex", "Claude Code", "架构设计", "系统复盘"]
series: codex-agent-architecture
seriesOrder: 10
draft: false
---

走到这里，我们已经结伴穿越了 `openai/codex` 最新主干（`codex-rs` `v0.181`）60 多万行 Rust 源码、90 多个 Crate 的核心腹地。

回看[第 01 篇](/posts/codex-arch-01-overview-and-protocol/)开头那段 30 行的 `while` 循环，你现在一定能清晰地感受到：**一个真正能在生产环境里挑大梁的 Agent，大模型本身只占了舞台中央的 30%，剩下 70% 决定成败的，全是围绕模型搭建的那座精密机械城池 —— Agent Harness。**

作为全专栏的收官之作，我们不再钻进某一个具体函数的分支细节，而是退后三步，做四件对架构师最有长期价值的事：

1. **全景收束**：用一张完整藏宝图把九层渐进式架构拼合归位；
2. **决策提纯**：复盘 Codex 源码中最反直觉、也最值钱的**十大架构设计取舍**；
3. **横向对标**：把 **Codex CLI**、**Claude Code** 与 **通用编排框架（OpenAI Agents SDK / LangGraph）** 放在同一张解剖台上，看清不同设计哲学的边界；
4. **自研蓝图**：给出一套按需裁剪决策树、一份浓缩核心精髓的 Rust 微内核骨架，以及从 **Day 1 到 Day 90** 的分阶段演进清单。

## 一图胜千言：Codex CLI 全栈架构藏宝总图

先把我们在前九篇逐块拆开的零件组装回一台完整的机器。建议点击放大下方全景图，沿着数据与控制流重温一遍每层之间的咬合关系：

::image[Codex CLI 全栈架构藏宝总图：顶层多端通过 App-Server JSON-RPC 与 SQ/EQ 双队列接入无头内核；中部左翼负责 Turn 循环与工具/Code Mode 执行，右翼负责五层前缀缓存栈与四层沙箱/Guardian 安全防线；底层左翼由双存储与 Git 差分记忆跨越时间限制，右翼由渐进扩展生态与留言板多智能体突破空间限制。]{src="codex-master-blueprint.svg" width="640" alt="串联 Codex CLI 全专栏九大架构模块的完整生产级 Agent Harness 藏宝总图。"}

对照这张总图，我们可以把整套系统的演进脉络压缩成一张**“问题 — 架构层 — 核心原语”速查索引表**，日后你在做任何 Agent 架构评审时都可以拿出来逐行对表：

| 演进层级 | 对应篇章 | 这一层消灭的核心故障 | `codex-rs` 标志性工程原语 |
| --- | --- | --- | --- |
| **L1 协议与分发** | [第 01 篇](/posts/codex-arch-01-overview-and-protocol/) | UI 阻塞、难以取消、辅助二进制丢失 | `SQ/EQ`（`Box<Submission>` 8B 槽位）、`arg0` 多态自举 |
| **L2 循环与传输** | [第 02 篇](/posts/codex-arch-02-agent-loop-and-transport/) | 中途无法纠偏、ZDR 推理失忆、千 TPS 下 HTTP 瓶颈 | `Thread⊃Turn⊃Step`、步间 `Steer`、`WebsocketContinuation` |
| **L3 上下文装配** | [第 03 篇](/posts/codex-arch-03-context-and-prefix-cache/) | 提示词注入越权、Prefix Cache 频繁击穿导致账单暴涨 | 五层权威栈、未信任仓库禁读、状态变更一律走尾部增量帧 |
| **L4 行动与编排** | [第 04 篇](/posts/codex-arch-04-tools-patch-and-codemode/) | 交互式 REPL 卡死、行号漂移、多轮工具乒乓往返税 | `RwLock<()>` 批次锁、自适应 PTY、`seek_sequence`、V8 `Code Mode` |
| **L5 内核级沙箱** | [第 05 篇](/posts/codex-arch-05-native-os-sandbox-and-proxy/) | Docker 破坏本机工具链、`.git` 持久化投毒、DNS 泄密 | Seatbelt / `bwrap`+`seccomp`+FD 桥接 / MXC、先审后解 DNS |
| **L6 规则与陪审** | [第 06 篇](/posts/codex-arch-06-execpolicy-and-guardian-approvals/) | 人工弹窗“审批疲劳”、间接提示词注入骗过自动审批 | Starlark 内联单测 `.rules`、`Guardian` 证据隔离 + `ScoreAuthorization` |
| **L7 持久化与记忆** | [第 07 篇](/posts/codex-arch-07-rollout-compaction-and-memories/) | 长对话撑爆窗口、崩溃丢进度、跨会话失忆与脏记忆腐化 | `Rollout` JSONL + SQLite、加密 `Compaction V2`、`.git` 差分合并记忆 |
| **L8 渐进式生态** | [第 08 篇](/posts/codex-arch-08-skills-mcp-plugins-and-hooks/) | 百级工具启动即烧光数万 Token、模型忙中漏跑硬性验收 | `Skills` 按需披露、MCP 8KB/64KB 预算、`PreToolUse` / `Stop` Hooks |
| **L9 军团与控制面** | [第 09 篇](/posts/codex-arch-09-multi-agent-and-app-server/) | 父子传话撑爆主窗口、并发改代码踩踏、多端重写状态机 | `AgentMessageBoard`、权限求交集、`Worktree`、`App-Server` 热重连 |

## Codex CLI 十大反直觉架构决策深度复盘

阅读顶级开源项目最过瘾的地方，不是看它用了什么流行框架，而是看它在关键十字路口**拒绝了哪些看似顺理成章的平庸方案**。纵观 60 万行代码，以下十个反直觉决策最值得反复咀嚼：

### 1. 宁可在 HTTP 下每步重传全量 JSON，也坚决不用 `previous_response_id`
- **直觉做法**：把会话存在模型服务端，客户端每次只传一个 `previous_response_id` 省带宽。
- **Codex 抉择**：客户端永远持有唯一完整历史账本；HTTP 模式保持 100% 无状态（配合 `reasoning.encrypted_content` 满足最严苛的企业 ZDR 零数据保留，靠 `x-codex-turn-state` 粘性路由命中 GPU Prefix Cache）；而在需要极致低延迟时，用**单连接生命周期内的 WebSocket 内存增量帧（`WebsocketContinuation`）**砍掉 40% 往返开销，断连随时无损退回 HTTP。

### 2. 环境变了绝不回头改 System Prompt，永远往历史末尾追加“修正帧”
- **直觉做法**：用 Jinja / 字符串模板把 `cwd`、当前时间、当前权限渲染在 System Prompt 里，每步重新生成。
- **Codex 抉择**：前面发出去的每一个字节都是神圣不可侵犯的 KV Cache 资产。切目录、改沙箱、过午夜，统统通过在对话末尾追加 `<environment_context>` 或 `<permissions instructions>` 增量消息帧来表达。

### 3. 告别 JSON 字符串包代码，用 Lark 上下文无关文法（Freeform Tool）裸写代码与补丁
- **直觉做法**：所有工具一律定义为 JSON Object，让模型在 `{"code": "line1\\nline2\\\"..."}` 里痛苦地做双重转义。
- **Codex 抉择**：对 `apply_patch` 与 `code_mode` 采用 Responses API 的 `ToolSpec::Freeform` + Lark 文法受限解码，让模型零转义直出原生补丁与现代 JavaScript，同时把 Token 损耗与语法报错率压到最低。

### 4. 补丁格式彻底废除行号，用语义锚点 + 四级模糊匹配迁就 Transformer 特性
- **直觉做法**：直接复用 Unix 几十年的 `unified diff`（`@@ -42,6 +42,8 @@`）。
- **Codex 抉择**：承认大模型“擅长认局部代码纹理、不擅长数全局行号”的客观物理特性。废除行号，并用 `seek_sequence.rs`（精确 → 去行尾空白 → 去两端空白 → Unicode 弯引号/破折号归一化）兜底细微格式漂移。

### 5. 不调宿主机 Node.js，而是内嵌零 I/O 的纯净 V8 跑 Code Mode 并回调宿主权限管线
- **直觉做法**：想让模型写脚本批量处理数据，直接扔进 `node -e` 或 `python -c`。
- **Codex 抉择**：内嵌独立 V8 引擎（支持进程外 gRPC 隔离与 `V8JitMode::Disabled` 无 JIT 硬化），剥离一切原生文件/网络 API，只暴露 `tools` 代理对象；脚本内每一次嵌套工具调用都必须原路穿透回宿主的 `ToolOrchestrator` 接受沙箱与审批检验。

### 6. 本地 CLI 放弃省事的 Docker 容器，死磕三大操作系统原生内核沙箱
- **直觉做法**：要求用户装 Docker，把仓库挂载进 Linux 容器执行。
- **Codex 抉择**：为了零摩擦融入开发者本机工具链（如 macOS Xcode/模拟器），分别为 macOS（Seatbelt SBPL）、Linux（`bwrap` + `seccomp-bpf` + Unix Socket `SCM_RIGHTS` 跨命名空间 FD 代理桥接）和 Windows（免提权零残留的 MXC）打造原生进程树沙箱。

### 7. 网络代理死守“先过域名审批，后发 DNS 查询”
- **直觉做法**：代理收到连接请求先解析 DNS 拿到 IP，再检查防火墙规则。
- **Codex 抉择**：任何在授权前发出的 DNS 请求都会成为 `$(cat secret).evil.com` 的数据外泄隧道。`codex-network-proxy` 严格先对原始域名做 `deny > allow` 及人工/AI 审批，放行后才允许触发第一次 DNS 解析。

### 8. 静态规则必须自带内联单测，动态 AI 审批官必须实施“证据隔离 + 零工具”
- **直觉做法**：正则表达式写黑白名单；再拿同一个会话上下文调一次小模型问“这命令安全吗？”。
- **Codex 抉择**：用确定性的 Starlark 语言写 `.rules`，加载瞬间强制跑通每条规则自带的 `match / not_match` 单元测试；在 Guardian AI 陪审团中严格物理隔离“人类可信授权原话（`GuardianRootMessage`）”与“不可信外部工具输出（`ShadowTranscript`）”，且不给评审会话挂载任何工具，从根上免疫间接提示词注入与二次劫持。

### 9. 长期记忆不用黑盒向量数据库，改用“本地 `.git` 差分工作区 + 引用计数优胜劣汰”
- **直觉做法**：每次对话结束切块算 Embedding 塞进本地向量库，下次按余弦相似度 Top-K 召回。
- **Codex 抉择**：把 `~/.codex/memories/` 初始化为真实 Git 仓库！Phase 1 并发提取单会话记忆入 SQLite，Phase 2 按真实 `MemoryCitation` 引用次数优选后按 `thread_id` 稳定序落盘，靠 **Git Diff** 驱动单个断网合并子智能体增量维护透明可读的 `MEMORY.md` —— 无变更零 Token 消耗，且一旦某旧会话被标为 `polluted`，Git 删除补丁会自动引导合并智能体洗掉脏记忆！

### 10. 多智能体“管控走树，协作走板”，子会话权限强制求数学交集
- **直觉做法**：所有子智能体靠父智能体居中传话，且默认共享同一个工作目录和父级配置。
- **Codex 抉择**：用 `AgentGraphStore` 树管级联停机并强制执行 $\text{ChildPerm} = \text{ParentPerm} \cap \text{RequestedPerm}$ 单调收窄；用 `AgentMessageBoard` 共享频道实现跨角色异步订阅唤醒；并发写操作则交给 `Git Worktree` 物理隔离。

## 横向架构对标：Codex CLI vs Claude Code vs 通用 Agent SDK

很多读者在深入学习时，常常会问：同样是顶级 Coding Agent 或框架，**OpenAI Codex CLI**、**Anthropic Claude Code**（参考前文引用的《Claude Code 和 Codex 的 Harness 设计哲学》）以及 **通用 Agent SDK（如 OpenAI Agents SDK / LangGraph）** 在架构取舍上究竟有什么本质不同？

我们把它们放在六个核心工程维度上做一次客观清晰的对照：

| 架构维度 | OpenAI Codex CLI (`codex-rs`) | Anthropic Claude Code | 通用编排 SDK (Agents SDK / LangGraph) |
| --- | --- | --- | --- |
| **运行时与分发底座** | 纯原生 **Rust** 巨型工作区（90+ Crates）+ `arg0` 单二进制多态自举，极致冷启动与内核系统调用亲和力 | 以 Node.js / Bun 生态为起点演进，极度强调终端交互流与轻量脚本生态亲和 | Python / TypeScript 库形态，嵌入业务后端服务运行，不自带终端宿主与 OS 沙箱 |
| **多端与控制面架构** | **强中心控制面**：底层 `SQ/EQ` + `codex app-server` 版本化双向 JSON-RPC 2.0，一核同构驱动 TUI、IDE、Desktop 与 CI | 以 CLI 为核心交互原语，通过 SDK / IDE 桥接协议与编辑器协同 | 纯代码级 API / Graph 状态机，UI 流式协议与断线重连需业务方自行封装 |
| **文件修改与工具范式** | **Freeform 文法流派**：无行号语义锚点 `apply_patch` + 自适应 `Unified Exec` PTY + 内嵌 **V8 `Code Mode`** 批量脚本编排 | **结构化原子工具流派**：偏好细粒度专用工具（`Read` / `Edit` 精确字符串替换 / `Write` / `Glob` / `Grep` / `Bash`）组合 | 仅提供通用 Function Tool 装饰器（最新 Agents SDK 已开始反向吸收 Codex 的 `apply_patch` 与沙箱原语） |
| **安全沙箱与审批体系** | **极重度纵深内核工程**：三端自研原生沙箱 + 防 DNS 泄密代理 + Starlark 自测规则 + **Guardian 独立 AI 陪审团** | 同样支持 OS 沙箱（Seatbelt / `bwrap` 等）与分层权限规则 + 强大的确定性 Hooks 拦截机制 | 框架层仅提供输入输出 Guardrails（护栏函数），进程与网络隔离完全依赖外部容器宿主 |
| **跨会话长期记忆** | **后台两阶段离线合并管线**：`Rollout` → SQLite 引用计数 → 本地 `.git` 差分驱动后台子智能体演进 `MEMORY.md` | 强调显式分层记忆文件（`CLAUDE.md` / Auto-memory 笔记），由主会话或轻量机制直接读写维护 | 提供可插拔 Memory Store 接口（常对接 Redis / Postgres / 向量库），淘汰与去污策略需自建 |
| **多智能体拓扑** | **管控树 + 共享留言板（`Message Board`）混合模型**，支持频道订阅唤醒、权限求交与原生 Worktree 集成 | 以 Task 子智能体委派（独立上下文窗口探索/执行）及进程级协作为主，保持主上下文干净 | 图编排（DAG / Handoffs）最为灵活，适合固定业务工作流，但缺少针对代码仓并发写的内置物理隔离 |

看完这张表你会豁然开朗：**没有脱离场景的“绝对最优架构”**。
- 通用 SDK 追求的是**业务编排灵活性**；
- Claude Code 把**极简原子工具组合与开发者直觉交互**打磨到了极高水准；
- 而开源的 `codex-rs` 则像一部**把系统安全、跨平台控制面协议、极限传输性能与分布式后台管线全部推到工业级天花板的硬核教科书** —— 这也是为什么拿 `codex-rs` 源码来深度学习 Agent 架构，收获会如此巨大的原因。

## 自研 Agent 架构裁剪指南与演进路线图

读懂了 60 万行代码，绝不是为了让你明天回公司也立项写 90 个 Rust Crate。真正的架构功力在于**知道什么时候该上哪一层、什么时候坚决不加复杂度**。

### 1. 场景化架构裁剪决策树

在动手写第一行代码前，先顺着下面这棵决策树为你的目标场景做减法：

```mermaid
flowchart TD
    Start["准备自研一个新 Agent 系统"] --> Q1{"需要执行任意代码 / Shell<br/>或修改宿主机文件吗?"}
    Q1 -- "否 (纯知识问答 / 内部 API 查询)" --> Lite["轻量栈: L1(SQ/EQ) + L2(SSE 循环) + L3(前缀缓存) + L8(按需 Skills/MCP)"]
    Q1 -- "是 (Coding / 运维 / 数据分析 Agent)" --> Q2{"运行在用户本地电脑<br/>还是云端托管环境?"}
    Q2 -- "云端多租户托管" --> Cloud["容器/微虚机隔离 (Firecracker/gVisor) + L4(PTY/Patch) + L6(Guardian 审批) + L9(App-Server 热重连)"]
    Q2 -- "开发者本地终端 / 桌面" --> Local["对标 Codex 原生栈: L5(OS 原生沙箱 + 防 DNS 代理) + L6(Starlark 自测规则)"]
    Lite --> Q3{"单次任务工具调用 > 15 步<br/>或接入外部工具 > 30 个?"}
    Cloud --> Q3
    Local --> Q3
    Q3 -- "是" --> Scale["必加扩展层: L4(V8 Code Mode 聚合调用) + L7(保留预算 Compaction + Git 差分记忆)"]
    Q3 -- "否" --> SkipScale["暂缓 Code Mode 与自动记忆管线，用好 AGENTS.md 与确定性 Stop Hook 即可"]
```

### 2. 浓缩版微内核骨架：用 70 行 Rust 抓住 Codex 的灵魂

如果把前九篇最核心的五个设计原语（**`SQ/EQ` 双队列 + `Box` 窄槽位 + 只追加保前缀缓存 + `RwLock<()>` 读写工具批次锁 + `Stop` 确定性验收钩子**）浓缩成一份可以直接放进你架构笔记里的最小 Rust 原型骨架，它长这样：

```rust
use tokio::sync::{mpsc, RwLock};
use tokio_util::sync::CancellationToken;
use std::sync::Arc;

/// 1. 窄槽位提交队列：用 Box 将有界通道预分配单槽压缩至 8 字节指针（第 01 篇）
pub enum Op {
    TurnInput(String),
    Steer(String),
    Approval { call_id: String, accepted: bool },
    Interrupt,
}
pub struct Submission { pub id: String, pub op: Box<Op> }
pub struct Event { pub sub_id: String, pub payload: String }

/// 2. 只追加历史账本：严禁原地涂改旧项，一切环境变化只走 append_tail 保 Prefix Cache（第 03/07 篇）
#[derive(Default)]
pub struct AppendOnlyTranscript {
    items: Vec<String>, // 同步流式追加至本地 rollout-*.jsonl
}
impl AppendOnlyTranscript {
    pub fn append_tail(&mut self, item: String) { self.items.push(item); }
    pub fn immutable_snapshot(&self) -> &[String] { &self.items }
}

/// 3. 混合并发工具调度器：空载荷 RwLock 一行代码兼顾并发读与独占写（第 04 篇）
pub struct ToolBatchGate(Arc<RwLock<()>>);
impl ToolBatchGate {
    pub async fn run_tool<F, Fut>(&self, parallel_safe: bool, f: F) -> String
    where F: FnOnce() -> Fut, Fut: std::future::Future<Output = String> {
        if parallel_safe {
            let _guard = self.0.read().await;  // 只读工具同时并发获批
            f().await
        } else {
            let _guard = self.0.write().await; // 写文件/有副作用工具严格串行独占
            f().await
        }
    }
}

/// 4. 无头 Turn 循环骨架：采样边界吸纳 Steer + Stop Hook 验收兜底（第 02/08 篇）
pub async fn run_turn_skeleton(
    sub_id: String,
    initial_prompt: String,
    mut steer_rx: mpsc::Receiver<String>,
    eq_tx: mpsc::Sender<Event>,
    transcript: &mut AppendOnlyTranscript,
    cancel: CancellationToken,
) {
    transcript.append_tail(format!("user: {initial_prompt}"));
    loop {
        if cancel.is_cancelled() { break; }
        // 采样边界：无损吸收运行途中用户新敲入的插话，不破坏已执行前缀
        while let Ok(steered) = steer_rx.try_recv() {
            transcript.append_tail(format!("user_steer: {steered}"));
        }
        // 调用模型（携带 immutable_snapshot，100% 命中前序 Prefix Cache）...
        let model_emitted_tool_calls = false;
        if !model_emitted_tool_calls {
            // 结束前触发确定性 Stop Hook：若单测/Lint 未过，追加报错上下文继续循环，拒绝半场开香槟！
            let stop_hook_passed = true;
            if stop_hook_passed {
                let _ = eq_tx.send(Event { sub_id, payload: "turn_completed".into() }).await;
                break;
            }
        }
    }
}
```

你会发现，这份不到 70 行的骨架里没有任何花哨的第三方 Agent 框架依赖，却把最容易在后期导致推倒重写的四根承重柱一次性立稳了。

### 3. 从 Day 1 到 Day 90 的渐进式演进路线

最后，点击下方分步标签，收好这份**从 1,500 行最小闭环平滑生长为生产级企业 Harness 的两阶段路线图**：

:::figure-tabs
::image[阶段一（Day 1 → Day 7）：用 ~1,500 行代码立住 SQ/EQ 无头微内核、Rollout 事件账本、只追加前缀缓存栈、限时 Yield PTY 与无行号 Patch，先把单轮缓存命中率调到 90% 以上。]{src="day1-to-day7-mvp.svg" width="640" tab="阶段一：Day 1 → Day 7 微内核" selected}
::image[阶段二（Day 30 → Day 90）：在不改动微内核契约的前提下，逐层外挂 ToolOrchestrator 安全沙箱与自测规则、保留预算压缩与 Git 差分记忆、渐进式 Skills/Code Mode 以及留言板多智能体与 JSON-RPC 控制面。]{src="day30-to-day90-production.svg" width="640" tab="阶段二：Day 30 → Day 90 生产级演进"}
:::

## 结语：模型决定上限，而 Harness 决定下限与交付力

回顾整个专栏：

- 在[《提示词工程、上下文工程和 Harness 工程，差在哪儿？》](/posts/prompt-context-harness/)与[《Harness Engineering 中文教程》](/posts/harness-engineering/)里，我们看到哪怕强如最新一代模型，只要缺少一条能观察真实像素与标题的检查命令，依然会对着错误的跳转和遮挡自信地宣布“全部通过”；
- 而在本专栏从 **第 01 篇到第 10 篇** 的 60 万行 `codex-rs` 源码之旅中，我们亲眼见证了顶级工程团队是如何把这种认知变成代码的 —— 从一个 `Box<Submission>` 的 8 字节内存算计、到 `applypatch` 少一个下划线的拼写兜底、到 Linux 网络命名空间里隔空递出的那枚文件描述符、再到 `~/.codex/memories/.git` 里静默运转的删除补丁。

大模型的能力每隔几个月就会跃迁一次，今天需要复杂提示词引导的推理，明天可能变成模型的本能；但**异步解耦的协议、符合缓存物理学的上下文栈、独立于模型意愿的内核级安全边界、透明可自愈的状态账本，以及确定性的验收闭环**，永远是软件工程不可替代的基石。

希望这套以 Codex CLI 为样本的十篇源码解剖专栏，不仅能帮你彻底用透手头的编程智能体，更能成为你亲手设计下一代生产级 Agent 系统时随时翻阅的案头蓝图。

## 全专栏十篇导航与核心参考汇总

1. [第 01 篇：从一次模型调用到 60 万行生产级 Harness —— 架构全景与 SQ/EQ 协议解耦](/posts/codex-arch-01-overview-and-protocol/)
2. [第 02 篇：解构 Agent Loop —— Turn 生命周期、Responses API 与 WebSocket 增量传输优化](/posts/codex-arch-02-agent-loop-and-transport/)
3. [第 03 篇：Prompt 与 Context 装配源码揭秘 —— 分层指令发现与严格前缀缓存护城河](/posts/codex-arch-03-context-and-prefix-cache/)
4. [第 04 篇：Agent 的手脚如何接上大脑 —— ToolRouter、Unified Exec、apply_patch 与 V8 Code Mode](/posts/codex-arch-04-tools-patch-and-codemode/)
5. [第 05 篇：不靠 Docker 的纵深防御 —— 三端 OS 原生内核沙箱与跨命名空间网络代理](/posts/codex-arch-05-native-os-sandbox-and-proxy/)
6. [第 06 篇：在安全与心流之间 —— Starlark execpolicy 规则引擎与 Guardian AI 自动审批陪审团](/posts/codex-arch-06-execpolicy-and-guardian-approvals/)
7. [第 07 篇：对抗窗口极限与跨会话失忆 —— Rollout 账本、加密 Compaction 与两阶段 Memories 管线](/posts/codex-arch-07-rollout-compaction-and-memories/)
8. [第 08 篇：渐进式能力披露 —— Skills、双向 MCP 协议、Plugins 体系与生命周期 Hooks](/posts/codex-arch-08-skills-mcp-plugins-and-hooks/)
9. [第 09 篇：从单兵到军团，从终端到全平台 —— 多智能体留言板、Worktree 隔离与 App-Server 控制面](/posts/codex-arch-09-multi-agent-and-app-server/)
10. **第 10 篇（本文）**：架构师总复盘 —— 十大反直觉工程决策、横向对标与自研 Agent 系统设计蓝图

- **一手源码与权威资料总入口**：
  - GitHub 开源仓库：[openai/codex (`codex-rs`)](https://github.com/openai/codex)
  - OpenAI 核心工程系列：[Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/) · [Inside the Codex sandbox](https://openai.com/index/inside-the-codex-sandbox/) · [Speeding up agentic workflows with WebSockets](https://openai.com/index/speeding-up-agentic-workflows-with-websockets/) · [Running Codex safely at OpenAI](https://openai.com/index/running-codex-safely/) · [Harness engineering](https://openai.com/index/harness-engineering/)
  - 架构图谱与设计哲学对标：[GitMir Codex Architecture (30 Areas, 30 Paths)](https://gitmir.com/models/codex/architecture) · [《Claude Code 和 Codex 的 Harness 设计哲学》](https://harness-books.agentway.dev/book2-comparing/)
