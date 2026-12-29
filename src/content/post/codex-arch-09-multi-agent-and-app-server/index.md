---
title: "从单兵到军团，从终端到全平台：多智能体留言板、Worktree 隔离与 App-Server 控制面"
publishDate: "2026-12-29T18:00:00+08:00"
description: "单 Agent 跨模块大重构为何频频顾此失彼？同一 Rust 内核又如何驱动 TUI、VS Code 与桌面端？深入拆解 AgentGraph、共享留言板 Message Board、权限单调交集、Git Worktree 隔离与 App-Server JSON-RPC 控制面。"
tags: ["ai", "Agent", "Codex", "多智能体", "JSON-RPC", "分布式系统"]
series: codex-agent-architecture
seriesOrder: 9
draft: false
---

走到第 08 篇，我们已经打磨出了一个能力完备的“超级单兵 Agent”。但在真实的工业级软件工程中，再强的单兵也会遇到两道物理极限：

1. **单会话注意力与并发修改极限**：假设你要完成一次跨 4 个子系统的接口升级。如果让一个主会话串行读完 80 个文件再挨个改，不仅耗时漫长，到改第 4 个模块时前 2 个模块的细节早已被挤进压缩摘要；如果你简单粗暴地同时开 3 个子 Agent 在**同一个工作目录**里并发改代码、跑 `cargo test`，它们会瞬间互相覆盖未保存的文件、抢占同一测试端口，把 `git diff` 搅成一锅粥！
2. **产品形态的多端分裂极限**：开发者在服务器上偏爱极速终端 TUI（`codex`），写前端时习惯留在 VS Code / Cursor 侧栏里点审 Diff，做异步多任务管理时喜欢独立的桌面端（`Codex App`），而夜间回归又跑在 GitHub Actions 的无头容器（`codex exec`）里。如果每个端各自维护一套 Agent 状态机，修一个 Bug 改四遍代码，整个产品线半年就会死于逻辑分叉。

这一篇，我们揭开 `codex-rs` 架构演进的第九层 —— 向上看它如何用 **管控树 + 共享留言板（`Message Board`）+ 权限交集收窄 + `Git Worktree`** 把单兵扩展为纪律严明的智能体军团；向外看它如何用 **`App-Server` JSON-RPC 2.0 控制面** 与 **`Exec-Server` 远程执行中继** 实现真正的全平台大一统。

## 多智能体协同架构：为什么不能只靠“父子传话筒”？

几乎所有 Agent 框架做多智能体的第一步，都是提供一个 `spawn_subagent(prompt)` 工具：父 Agent 把子任务派下去，挂起等待子 Agent 返回一段总结文本。

这种纯星型（Hub-and-Spoke）父子传话拓扑在纯调研任务上很好用，但一旦进入多角色协同开发，就会暴露严重瓶颈：

::image[左：纯星型父子传话拓扑中，主 Agent 沦为所有子任务细节的搬运工，上下文迅速过载且子任务间无法直接对齐接口；右：Codex 采用 AgentGraph 管控树负责生命周期与权限上限，搭配 AgentMessageBoard 共享留言板实现跨角色频道订阅与按需唤醒。]{src="tree-bottleneck-vs-board.svg" width="640" alt="对比纯父子传话拓扑的上下文瓶颈与 Codex 管控树加共享留言板的混合协同拓扑。"}

在 `codex-rs` 最新主干中，多智能体基础设施横跨 `agent-roles`、`agent-identity`、`agent-graph-store`、`message-board`（及 `agent-message-board-host` / `message-board-mcp`）、`collaboration-mode-templates` 与 `worktree` 等十余个专门的 Crate。点击下方分步标签，先建立**多智能体军团**与**全平台控制面**的整体架构视图：

:::figure-tabs
::image[多智能体安全协同三支柱：通过权限交集保证子会话绝不越权，用只读共享加 Git Worktree 隔离消灭并发写冲突，用独立上下文的 Verifier 盲测杜绝自我欺骗。]{src="multi-agent-board-worktree.svg" width="640" tab="1. 多智能体隔离与验收拓扑" selected}
::image[App-Server 全平台控制面：170+ JSON-RPC 2.0 双向接口统一承接 IDE、桌面端与自动化脚本，支持运行中途重连补齐流式现场，并通过 exec-server 将编排大脑与远端执行机解耦。]{src="app-server-control-plane.svg" width="640" tab="2. App-Server 全平台控制面"}
:::

下面我们直接深入源码，拆解多智能体协同中最核心的四个工程机制。

### 1. 子智能体 7 态生命周期与 `AgentGraphStore` 级联治理

当一个子智能体被派生出来后，它在 `codex-core` 中的状态由 `CollabAgentStatusEntry` 严格追踪（7 种状态、14 条合法跃迁）：

```mermaid
stateDiagram-v2
    [*] --> PendingInit: spawn_agent 分配身份与角色模板
    PendingInit --> Running: 会话预热完成，投递首轮任务
    Running --> Completed: 正常收敛产出最终结果
    Running --> Errored: 采样或环境发生不可恢复错误
    Running --> Interrupted: 收到 Op::InterruptAgent 在采样边界暂停
    Completed --> Running: 收到新邮件唤醒或 followup_task 追问
    Interrupted --> Running: resume_agent 恢复执行
    Completed --> ShutDown: close_agent / 父树级联关停
    Errored --> ShutDown: 回收驻留资源
    Interrupted --> ShutDown: AgentTreeShutdown 强制收尾
```

所有父子派生边都持久化在 `codex-rs/agent-graph-store`（`LocalAgentGraphStore`）中。为什么需要专门的图存储？
- **防僵尸军团泄漏**：当用户在根会话按下退出或关闭窗口时，`thread_manager.rs` 中的 `AgentTreeShutdown` 会沿着 `AgentGraphStore` 自顶向下优雅关停整棵派生树（并生成 `AgentTreeShutdownReport`），绝不允许孙辈智能体在后台失控空转偷烧 Token！
- **驻留防驱逐保护**：还记得[第 01 篇](/posts/codex-arch-01-overview-and-protocol/#3.-SessionIo-与-Submission：为什么有界队列里要包一层-Box？)在 `Submission` 结构体里埋下的伏笔 `residency_guard` 吗？当一个空闲子智能体收到留言板通知或跟进消息时，在途消息持有的读锁保证目标 `CodexThread` 在处理完这封信之前绝不会被内存管理器驱逐。

### 2. `AgentMessageBoard`：带订阅与空闲唤醒的共享黑板

打开 `codex-rs/message-board/src/api.rs`，看看 Codex 是如何把多智能体横向协作抽象成 `AgentMessageBoard` Trait 的：

```rust
// 源码路径：codex-rs/message-board/src/api.rs（核心契约节选）
pub trait AgentMessageBoard: Send + Sync {
    fn identity(&self) -> SessionId;

    fn create_channel(
        &self,
        caller: ThreadId,
        request: CreateChannelRequest,
    ) -> BoxFuture<'_, Result<ChannelSummary>>;

    fn upsert_channel(
        &self,
        caller: ThreadId,
        request: UpsertChannelRequest,
    ) -> BoxFuture<'_, Result<()>>;

    fn list_channels(
        &self,
        caller: ThreadId,
        query: ChannelQuery,
    ) -> BoxFuture<'_, Result<ChannelPage>>;
    // 以及发帖、分页拉取讨论串、原子变更订阅状态、嵌套 JSON 指针字面量检索...
}
```

阅读文件顶部的契约注释，能学到四条非常老辣的分布式多智能体通信准则：

1. **发帖确认与阅读解耦（Async Buffering & Wake Policy）**：发帖成功只代表留言板收下了帖子，不阻塞等待接收方读完；`MessageBoardHost` 会为正处于空闲睡眠（Waiting/Idle，零 Token 消耗）的订阅者缓冲通知，并按宿主调度策略唤醒它；
2. **强制排除作者回声（No Self-Echo）**：哪怕发帖人在收件人列表里显式写了 `@自己`，底层实现也强制把发帖者本人剔除出通知列表，从协议层杜绝两个智能体或自己跟自己陷入无限礼貌回复死循环！
3. **幂等重试保护**：发帖请求绑定逻辑调用 ID，相同 ID 相同内容重试返回同一份 `PostMetadata`，相同 ID 不同内容直接报错，保证网络抖动重试时不会在黑板上刷出重复指令；
4. **原生支持 MCP 形态挂载（`message-board-mcp`）**：既可以作为进程内内存板（`in_memory.rs`），也可以通过标准 MCP 接口暴露给异构智能体接入同一块黑板。

### 3. `permission_profile_intersection.rs`：数学级单调权限收窄

多智能体系统最可怕的安全漏洞叫 **借刀杀人（Confused Deputy / Privilege Escalation via Sub-agent）**：父会话明明被限制在只读模式，或者父会话只想派一个只读调研员去读不可信的第三方代码，结果子会话却拿到了宿主机默认的可写权限！

打开 `codex-rs/protocol/src/permission_profile_intersection.rs`，Codex 用严格的集合求交运算堵死了这条路：

```rust
// 源码路径：codex-rs/protocol/src/permission_profile_intersection.rs
/// 对父级授权权限 (authority) 与子级请求权限 (requested) 求严格交集。
/// 任何无法在不削弱任一方约束的前提下安全求交的策略形状，一律 Fail-Closed 报错拒绝！
pub fn intersect_effective_permission_profiles(
    authority: &PermissionProfile,
    requested: &PermissionProfile,
    cwd: &Path,
) -> Result<PermissionProfile, PermissionIntersectionError> {
    if matches!(authority, PermissionProfile::External { .. })
        || matches!(requested, PermissionProfile::External { .. })
    {
        return Err(PermissionIntersectionError::ExternalSandbox);
    }
    // ... 逐项求文件系统读写掩码与网络策略的最严交集：
    // 网络仅在 authority 与 requested 同时允许时才开启，域名白名单取交集、黑名单取并集！
}
```

这就是**单调权限衰减（Monotonic Privilege Attenuation）**：子智能体的有效沙箱永远满足 $\text{Effective} = \text{Parent} \cap \text{RoleRequested}$。配合 `codex-rs/agent-roles` 里的角色配置（例如给 `explorer` / `reviewer` 角色模板预设 `:read-only`），你可以放心大胆地派十个调研子智能体去翻找全仓代码，它们在内核物理层面上连改一个字节的权限都没有。

### 4. `codex-worktree` 与独立盲测复核

当真有两组互不依赖的代码需要并行动手修改时，`codex-rs/worktree` 利用 Git 原生的多工作树机制，为每个写角色分配独立的物理检出目录（并支持通过仓库根目录的 `.worktreeinclude` 自动把 `.env.test` 或本地编译缓存软链/同步进新工作树），让两个智能体各自改代码、各自跑单测而互不干扰，最后再由主智能体审阅分支 Diff 合并。

而在角色协同的方法论上，正如我们在[《Harness Engineering 中文教程》](/posts/harness-engineering/#什么时候值得用多个-Agent)里实践过的那样：**永远让独立上下文的复核官（Verifier）去验收实现者（Worker）的产出**。实现者因为看过了自己一路试错的 30 步过程，极容易陷入“我改了那行所以肯定好了”的确认偏误；而一个只拿到“原始验收标准 + 预览地址/分支代码”的全新子智能体，往往一眼就能抓出漏测的边界条件。

## 一核多端控制面：`codex-app-server` JSON-RPC 2.0 深度拆解

看完了内核里的智能体军团，我们再看最后一个架构拼图：**VS Code 插件、Codex 桌面端和第三方 Rust/TS SDK，究竟是怎样驾驭这头 60 万行 Rust 巨兽的？**

答案在 `codex-rs/app-server`、`app-server-protocol`、`app-server-daemon`、`app-server-transport` 与 `exec-server` 这一组 Crate 中。

### 1. 双向 JSON-RPC 2.0 + 热重连现场补齐（Mid-Turn Rejoin）

很多初学者以为服务端只能被动响应客户端请求。但在 `codex app-server` 的 JSON-RPC 2.0 长连接（支持 `stdio://`、Unix Domain Socket 或 WebSocket 守护进程模式）上，**客户端与服务端是完全对等的双向 RPC 节点**：

```mermaid
sequenceDiagram
    autonumber
    participant IDE as "IDE 插件 / Desktop App"
    participant AppSrv as "codex-app-server (JSON-RPC 2.0)"
    participant Core as "ThreadManager / CodexThread"
    participant ExecSrv as "本地沙箱 或 远端 codex-exec-server"

    IDE->>AppSrv: Request: initialize { experimentalApi, requiredHumanApproval }
    AppSrv-->>IDE: Response: { serverInfo, capabilities }
    IDE->>AppSrv: Request: thread/start (或断线重连 thread/resume)
    opt 若该 Thread 正处于运行中途 (Mid-Turn Rejoin!)
        AppSrv-->>IDE: Notification: item/started (回放未完结项 + 已流式文本 + 近 20,000 字命令输出!)
    end
    IDE->>AppSrv: Request: turn/start { input: "重构鉴权中间件" }
    AppSrv->>Core: 转化为内部 SQ Submission
    Core-->>AppSrv: EQ 流式事件
    AppSrv-->>IDE: Notification: item/agentMessage/delta ...

    Note over Core,AppSrv: 命中 requirements.toml 的 decision="prompt-user" 强制人工卡点
    AppSrv->>IDE: Reverse RPC Request: item/commandExecution/requestApproval { kind: "humanCommand" }
    IDE-->>AppSrv: Reverse RPC Response: { decision: "accept" }
    Core->>ExecSrv: 下发沙箱指令执行并流式回传输出
    AppSrv-->>IDE: Notification: item/completed & turn/completed
```

注意翻阅 `codex-rs/app-server/README.md` 源码文档时看到的三个工业级细节：

1. **窗口刷新不丢现场（Rejoining a running thread）**：你在桌面端或 VS Code 里让 Codex 跑一个 10 分钟的大任务，中途不小心重载了编辑器窗口。客户端重连后只需发一条 `thread/resume`，`app-server` 会立刻在新实时事件到来前，先把当前未完结的所有 `item/started`、已生成的流式回答文本以及**最近 20,000 个字符的实时终端输出**一次性补齐回放给你，进度条无缝衔接！
2. **强制真人审批卡点（`decision = "prompt-user"` / `humanCommand`）**：企业管理员可以在 `requirements.toml` 里给生产高危命令标上 `prompt-user`。哪怕用户开了 Guardian AI 自动审查、哪怕之前点过“本会话总是允许”，遇到这条规则也一律作废，必须由声明了 `requiredHumanApproval: true` 的真实人类客户端当场点确认；如果没有在线的合格客户端连接，服务端直接 Fail-Closed 拒绝执行！
3. **防软链穿越的原子目录操作（`fs/createUniqueDirectory`）**：连给客户端提供的文件系统辅助 RPC 都默认采用 `no-follow` 逐级路径遍历并严禁 `..` 分量，从底层掐灭通过恶意仓库软链接越界写宿主机目录的漏洞。

### 2. `codex-exec-server`：把“大脑编排”与“手脚执行机”物理拆开

在仓库里你还会看到一套独立的 `exec-server`、`exec-server-protocol` 与 `exec-server-cli`。为什么有了 `app-server` 还要有一个 `exec-server`？

因为开发者的代码不一定在跑 UI 的那台笔记本上！它可能在 WSL2 里、在一台远程 Linux 云开发机（Devbox）上，或者在一个隔离的远端测试容器里。通过抽象统一的 `EnvironmentManager` 与 `exec-server` 中继协议，`codex-core` 的编排大脑可以通过远程连接把文件读取、`AGENTS.md` 探测（还记得第 03 篇里的单轮批量 256 个并发元数据探针吗？正是为降低远程 `exec-server` 往返延迟优化的！）以及沙箱命令执行无缝投送到远端机器上运行。

## Codex CLI 实战用法：多智能体分工、CI 无头集成与 OTEL 追踪

### 1. 在复杂任务中组织“调研 — 实现 — 独立盲测”多智能体流水线

结合我们在本篇看到的底层隔离原理，在交互式 Codex 中派发大型改动时，最稳健的分工范式是**“并发只读调研 → 单写者或分 Worktree 修改 → 独立子智能体盲测”**：

```text
请用子智能体按三步推进本次改动：
1. 并行启动两个只读调研子智能体：
   - Agent-A 梳理 src/utils/series.ts 与专栏排序测试的现有约束；
   - Agent-B 检查 src/pages/series/ 下所有路由与统计清单生成脚本的耦合点。
2. 主会话汇总两份证据，确认无冲突后完成最小代码修改。
3. 启动一个全新的独立复核子智能体（不传你的修改心路历程，只给需求验收表与测试命令），运行 pnpm run ci 并逐项核对边界条件，若发现任何未覆盖场景直接打回。
```

### 2. 在 GitHub Actions / CI 中运行结构化无头 `codex exec`

在自动化脚本或 CI 流水线中，`codex exec` 支持 `--json`（JSONL 事件流输出）以及 `--output-schema`（强制最终答复符合给定的 JSON Schema），非常适合做自动化 PR 风险审查或构建故障诊断：

```bash
# 以只读无审批模式运行，实时输出结构化 JSONL 事件流，并将最终结构化报告写入文件
codex exec \
  --sandbox read-only \
  --ask-for-approval never \
  --json \
  -o review-summary.txt \
  "对比当前分支与 main 的 git diff，检查是否存在破坏向前兼容的协议字段变更。"
```

### 3. 接入 OpenTelemetry 全链路可观测性（`codex-otel`）

当你把多智能体和 `app-server` 跑在团队生产环境中，想看清一次慢请求到底卡在模型首字、MCP 工具调用、Guardian 审查还是沙箱启动，可以直接在 `~/.codex/config.toml` 中开启内置的 OpenTelemetry 导出器（由 `codex-rs/otel` 实现，自动串联第 01 篇提到的 `W3cTraceContext`）：

```toml
# ~/.codex/config.toml
[otel]
environment = "dev-workstation"
# 默认为保护代码隐私不记录原始 Prompt 明文，仅在受控调试环境按需开启
log_user_prompt = false

[otel.exporter.otlp-http]
endpoint = "http://127.0.0.1:4318/v1/logs"
protocol = "binary"
```

## 自研 Agent 架构启示录（Stage 9 清单）

走到渐进式架构的第九层，如果你要将单智能体升级为多智能体协同与多端共享平台，请收好这四条顶层架构原则：

- [ ] **管控走树（Hierarchy），协作走板（Blackboard）**：用父子关系图管理预算、级联停机与权限天花板；用带订阅唤醒的共享留言板承载跨角色信息同步，解放主协调者的上下文窗口。
- [ ] **子智能体派生必须实施“单调权限交集 + 写目录物理隔离”**：严禁子会话拥有超出父会话的任何权限（$\text{Child} \subseteq \text{Parent}$）；并发读共享目录，并发写则必须分配独立 Git Worktree 或沙箱副本。
- [ ] **把你的 Agent 服务做成双向 JSON-RPC 控制面，并设计断线重连回放**：客户端界面随时会刷新或闪退，控制面必须能缓存当前轮未完结项与最近一段终端输出，支持任意时刻 `resume` 热接管。
- [ ] **预留“编排层”与“执行环境层”的网络分界线（`Exec-Server` 抽象）**：不要在核心编排代码里到处硬编码 `std::fs::read_to_string`。把文件读写和命令执行抽成统一的环境接口，未来就能不改一行核心代码从本机平滑迁移到云端容器或远程开发机！

---

从第 01 篇那段脆弱的 30 行 `while` 循环出发，历经 **SQ/EQ 双队列、Turn/Step 与 WebSocket 增量流、五层前缀缓存栈、Unified Exec / `apply_patch` / V8 Code Mode、三端 OS 内核沙箱、Starlark `execpolicy` 与 Guardian AI 陪审团、Rollout 与两阶段 Git 记忆、渐进式 Skills/MCP/Hooks 生态，直到今天的多智能体留言板与 App-Server 全平台控制面** —— 我们已经把 60 万行 `codex-rs` 的九大核心架构层全部拆解完毕！

最后一篇（**第 10 篇 · 收官总复盘**），我们将跳出单个文件的代码细节，站在总架构师的高度：把这九层演进浓缩成一张**完整架构藏宝图**，集中复盘 Codex CLI 最反直觉的**十大架构设计决策**，横向对比 **Codex CLI vs Claude Code vs 通用 Agent SDK** 的设计哲学分野，并给你一份从 Day 1（500 行）演进到 Day 90（生产级企业 Harness）的**自研 Agent 落地蓝图**！

## 源码索引与参考资料

- **核心源码路径（`openai/codex`）**：
  - 多智能体角色、拓扑图与权限求交：`codex-rs/agent-roles/`、`agent-identity/`、`agent-graph-store/`、`codex-rs/protocol/src/permission_profile_intersection.rs`、`codex-rs/core/src/tools/multi_agent_tool.rs`
  - 共享留言板与宿主调度：`codex-rs/message-board/src/api.rs`、`agent-message-board-host/`、`message-board-mcp/`
  - Git Worktree 隔离：`codex-rs/worktree/`
  - 统一控制面、远程执行与遥测：`codex-rs/app-server/`、`app-server-protocol/`、`app-server-daemon/`、`exec/`、`exec-server/`、`tui/`、`otel/`
- **官方工程博客与文档**：
  - Codex 官方文档：[Subagents](https://developers.openai.com/codex/subagents/)、[Non-interactive mode (`codex exec`)](https://developers.openai.com/codex/noninteractive/)
  - GitMir 代码架构模型：[App server, Multi-agent status flows & 30 Customer Paths](https://gitmir.com/models/codex/architecture)
