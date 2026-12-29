---
title: "渐进式能力披露：Skills、双向 MCP 协议、Plugins 体系与生命周期 Hooks"
publishDate: "2026-12-29T17:00:00+08:00"
description: "接入上百个外部工具与数十份团队 SOP 时，如何避免首轮烧光 6 万 Token？深入 codex-rs 的 skills、codex-mcp、plugin 与 hooks 源码，拆解三级渐进式披露、MCP Schema 预算与父子连接复用、以及 PreToolUse/Stop 确定性切面。"
tags: ["ai", "Agent", "Codex", "MCP", "Skills", "插件架构"]
series: codex-agent-architecture
seriesOrder: 8
draft: false
---

当你的 Agent 具备了核心循环、沙箱与长期记忆之后，团队里的所有人都会跑来提需求：前端组想塞进一套 2000 字的视觉回归验收手册，SRE 组想把 Grafana、Sentry、PagerDuty、Kubernetes 四个平台的 90 个查询工具接进来，架构组还要求每次 Agent 宣布“改完了”之前必须自动跑一遍代码规范与安全扫描。

如果你用最直觉的“全量预加载（Eager Loading）”方式去满足他们，灾难立刻降临。点击下方分步图解的两个标签，对比 **全量预加载灾难** 与 **Codex 三级渐进式能力披露（Progressive Disclosure）**：

:::figure-tabs
::image[全量预加载反例：用户只问了一句 45 Token 的话，请求头里却背着 4.2 万 Token 的工具 JSON Schema 和 2.4 万 Token 的 SOP 文档，既拖垮首响又严重干扰工具选择。]{src="eager-bloat-antipattern.svg" width="640" tab="反例：全量预加载撑爆窗口" selected}
::image[Codex 渐进式披露：初始上下文只放百字级技能目录摘要（~600 Tokens），对插件 MCP 实施 8KB/64KB 硬预算上限，直到用户显式点名技能或任务命中时才即时展开全文与依赖连接。]{src="progressive-disclosure-codex.svg" width="640" tab="Codex 做法：三级渐进式披露"}
:::

在前文[《Harness Engineering 中文教程》](/posts/harness-engineering/#Skill、MCP、Hook-和-CI-怎么选)中，我们从应用侧总结过一张“什么时候选 Skill、MCP 还是 Hook”的速查表。这一篇，我们直接潜入 `codex-rs/skills`、`codex-mcp`、`plugin*` 与 `hooks` 的 Rust 源码，从扩展引擎设计者的高度，拆解这五大扩展构件在内核里是如何咬合运转的。

## 五大扩展构件的架构定位矩阵

在写任何扩展代码前，先用一张全景职责矩阵把 `AGENTS.md`、`Skills`、`MCP`、`Hooks` 与 `Plugins` 的架构边界彻底划清：

::image[Codex 扩展生态五大构件：AGENTS.md 管每轮常驻底线，Skills 管按需展开的操作手册，双向 MCP 管外部工具连接与对外服务封装，Hooks 管不依赖模型自觉的确定性切面拦截，Plugins 则是将它们打包签名分发的容器。]{src="extension-four-quadrants.svg" width="640" alt="Skills、双向 MCP、生命周期 Hooks、AGENTS.md 与 Plugins 的职责分层矩阵图。"}

一句话记住它们的本质分工：
- **给模型“立长期规矩”** → `AGENTS.md`（每轮常驻，越短越精越好）；
- **教模型“按特定步骤办某件事”** → `Skills`（平时只露一行简介，用时展开全文）；
- **给模型“接外部系统的手和眼”** → `MCP`（标准化跨进程工具与数据协议）；
- **在关键节点“用代码硬性卡住或改写行为”** → `Hooks`（100% 确定性执行，不靠模型自觉）；
- **把上面几样东西“打成一个安装包发给全公司”** → `Plugins`。

## 源码走读一：`codex-skills` 的多源加载与按需唤醒

打开 `codex-rs/skills/src/lib.rs` 及同目录下的 `loading.rs`、`parser.rs`、`invocation.rs`、`selection.rs` 与 `core/src/mcp_skill_dependencies.rs`，你会发现一个看似简单的 `SKILL.md` 文件夹，背后有四层精细的工程支撑：

### 1. 指纹标记免重复 I/O 与多根目录汇聚

Codex 自身内置了一批官方系统技能（如 `match-settings-to-the-task`，通过 `include_dir!` 编译进二进制）。每次启动时如果都往磁盘重写一遍文件既慢又伤 SSD，`install_system_skills` 专门在 `$CODEX_HOME/skills/.system/` 下写入一份带哈希指纹的 `.codex-system-skills.marker` —— 只要二进制内嵌版本没变，启动瞬间直接跳过磁盘写入！

随后，`SkillRootLoader` 会并发扫描系统目录、用户级 `~/.codex/skills/`、项目工作区 `.agents/skills/` 以及已启用插件贡献的技能目录，并用 `SkillRootSnapshotCache` 缓存解析快照。

### 2. 两阶段解析：Frontmatter 目录 vs 正文与依赖物化

在会话刚启动组装第 5 层 Prompt 时，`parse_skill_frontmatter_metadata` **只提取 YAML 头部的 `SkillMetadata`（名称、一句话 `description` 与策略声明）** 渲染成极简目录。

只有当以下两种唤醒条件之一触发时，完整正文和附属资产才会真正进入上下文：

1. **显式信标点名（Explicit Mention）**：用户在输入框敲出 `$check-toc`（由 `collect_explicit_skill_mentions` 精确捕获）；
2. **隐式行为匹配（Implicit Access）**：模型自己判断当前任务吻合目录中某项技能描述而主动读取该 `SKILL.md`（源码中甚至在 `invocation.rs` 实现了 `detect_implicit_skill_invocation_for_command`，即便模型是通过 `cat .agents/skills/foo/SKILL.md` 读的文件，内核也能自动识别出这是一次隐式技能调用并上报精确遥测与权限联动！）。

更妙的是 `core/src/mcp_skill_dependencies.rs`：一份 Skill 可以在元数据里声明自己依赖某个特定的 MCP Server（`SkillDependencies`）。平时这个 MCP Server 甚至不需要启动或暴露，**只有当该 Skill 被激活的那一轮，内核才按需引导安装或连接对应的 MCP 服务**！

## 源码走读二：`codex-mcp` 双向架构、Schema 预算与连接池

MCP（Model Context Protocol）是当前 Agent 生态事实上的“USB-C 接口”。Codex 在 `codex-rs/codex-mcp`（近 50 个源码文件）与 `rmcp-client` 中同时实现了 **工业级 MCP Client** 与 **原生 MCP Server**。

### 1. 作为 MCP Client：7 态连接机、8KB/64KB 硬预算与父子套接字共享

在企业环境里大规模接第三方 MCP Server，会遇到三个开源 Demo 从不提的工程噩梦：连接半死不活、巨型 Schema 撑爆上下文、多智能体派生 10 个子会话瞬间拉起 100 个重复的 Node/Python 子进程。看 Codex 源码怎么逐一化解：

```mermaid
stateDiagram-v2
    [*] --> NotStarted
    NotStarted --> Starting: 会话预热或按需唤醒
    Starting --> Connected: initialize 握手与工具目录拉取成功
    Starting --> AuthRequired: 返回 401 / 触发 MCP OAuth 流程
    AuthRequired --> Connected: 完成 OAuth 或 Elicitation 授权
    Starting --> Failed: 进程崩溃或握手超时
    Starting --> Cancelled: 用户取消当前启动
    NotStarted --> Disabled: 配置显式禁用或策略拦截
```

打开 `codex-rs/core/src/mcp_tool_exposure.rs` 与 `codex-mcp/src/`，看三处硬核防御代码：

```rust
// 源码路径：codex-rs/core/src/mcp_tool_exposure.rs（节选）
// 防护 1：严控插件/外部 MCP 工具 Schema 体积，防止劣质 Server 一个工具塞进 100KB JSON Schema！
const MAX_AGENT_PLUGIN_MCP_SPEC_BYTES: usize = 8_000;
const MAX_AGENT_PLUGIN_MCP_TOTAL_BYTES: usize = 64_000;

/// 防护 2：利用 Weak 弱引用跨会话共享已归一化的工具定义，会话结束后自动释放绝不内存泄漏！
#[derive(Default)]
pub(crate) struct SharedMcpDefinitions {
    definitions: Mutex<HashMap<McpDefinitionKey, Weak<McpHandlerDefinition>>>,
}
```

- **Schema 字节硬预算（`8 KB / 64 KB`）**：有些自动从 OpenAPI 转出来的 MCP Server，单个工具的 `inputSchema` 就能展开成几万字节的深层嵌套 JSON。Codex 直接划定了单工具规格上限（8 KB）与总暴露预算（64 KB），并配合 `AgentPluginSearchBudget` 防止外部工具反客为主挤占推理空间。
- **`Weak` 弱引用无锁归一化缓存**：把外部五花八门的 JSON Schema 清洗归一化为 Responses API 兼容格式（`McpHandlerDefinition::new`）相当耗 CPU。`SharedMcpDefinitions` 在释放索引锁的前提下完成重活，并用 `Weak<McpHandlerDefinition>` 跨会话复用 —— 只要还有活跃会话在用就零成本共享，所有会话一关自动回收内存。
- **`parent_socket.rs` 父子连接复用**：当主会话派生出 5 个子智能体并发调研代码时（第 09 篇详解），子智能体通过 `ParentMcpBindings` / `parent_socket` 直接复用父会话已经握好手的 MCP 连接池（`connection_pool.rs`），绝不会在你的笔记本上瞬间炸出 5 倍的 `npx` 进程！
- **Elicitation 交互补全（`elicitation.rs`）**：当外部 MCP 工具执行到一半反向要求用户补充表单参数或二次确认身份（`user_verification_elicitation.rs`）时，内核将其无缝桥接进第 01 篇的 EQ 事件流，体验与原生审批完全一致。

### 2. 作为 MCP Server：`codex mcp-server` 把自己变成积木

反过来，打开 `codex-rs/codex-mcp/src/server.rs`，当你运行 `codex mcp-server` 时，整套拥有三端沙箱、无行号补丁引擎和本地上下文能力的 Codex CLI 会摇身一变，将自己封装成标准的 MCP 工具（如发起新 Codex 会话、向已有会话继续发送指令）暴露在 stdio 上！这意味着你可以用 OpenAI Agents SDK 或任何顶层编排器把多个专职 Codex 实例当成标准 MCP 节点来调度。

## 源码走读三：`codex-hooks` 确定性生命周期切面与 `Plugins`

提示词和 Skill 再怎么精心编写，本质上仍是**概率性的软约束** —— 模型忙中出错时依然可能忘了跑格式化，或者给工具传了不符合团队规范的参数。

遇到**“哪怕 1% 的概率漏掉也不行”**的硬约束，就轮到 **`codex-hooks`**（`codex-rs/hooks/src/` 与 `core/src/hook_runtime.rs`）登场了。

### 1. 覆盖全生命周期的 10 大 Hook 切点

浏览 `codex-rs/hooks/src/events/` 目录，Codex 将一次会话从生到死切分出了完整的拦截点：

```mermaid
sequenceDiagram
    autonumber
    participant User as "用户 / 宿主"
    participant Hook as "Hook Runtime (脚本 / MCP 执行器)"
    participant Turn as "Turn & 模型采样"
    participant Tool as "ToolOrchestrator"

    User->>Hook: 1. SessionStart (会话初始化注入动态环境背景)
    User->>Hook: 2. UserPromptSubmit (可审计输入、附加上下文或直接拦截提交!)
    Hook->>Turn: 进入采样循环 (ModelRequest 切点)
    Turn->>Hook: 3. PreToolUse (执行工具前：可动态改写 updated_input 或 Blocked 否决!)
    opt 触发权限请示时
        Tool->>Hook: 4. PermissionRequest (可由企业合规脚本自动编程裁决!)
    end
    Hook->>Tool: 沙箱执行工具
    Tool->>Hook: 5. PostToolUse (工具完成后：如改完代码自动跑 lint 并将报错塞回上下文)
    opt 上下文压缩或用户按中断时
        Turn->>Hook: 6. PreCompact / PostCompact / Interrupt
    end
    Turn->>Hook: 7. Stop (模型准备交卷前! 若验收脚本未过可置 should_stop=false 打回重做!)
    User->>Hook: 8. SessionEnd (清理临时资源与归档审计日志)
```

看 `codex-rs/core/src/hook_runtime.rs` 里最强大的两个返回值设计：

```rust
// 源码路径：codex-rs/core/src/hook_runtime.rs
#[derive(Default)]
pub(crate) struct HookRuntimeOutcome {
    pub should_stop: bool,
    pub additional_contexts: Vec<codex_hooks::HookContext>,
}

pub(crate) enum PreToolUseHookResult {
    /// 允许继续执行，甚至可以由 Hook 原地改写模型传入的工具参数 JSON！
    Continue { updated_input: Option<Value> },
    /// 当场拦截该次工具调用，并把拒绝原因作为工具反馈直接还给模型
    Blocked(String),
}
```

- **`PreToolUse` 参数改写与硬否决**：比如模型准备调用部署命令却漏带了 `--dry-run` 标志，你的 `PreToolUse` Hook 可以直接修改 `updated_input` 强行补上，或者返回 `Blocked("生产分支禁止直接操作")`；
- **`Stop` 切点防“半场开香槟”**：大模型最常见的毛病是改完代码自我感觉良好，没跑测试就输出“我已经彻底修好了”准备结束当前 Turn。在 `Stop` Hook 里挂一条快速验收脚本：只要测试退出码非 0，Hook 就把报错输出塞进 `additional_contexts`（打上第 03 篇见过的 `hooks.additional_context` 标签）并驳回停止请求，**逼着模型留在当前 Turn 里把刚捅出的娄子修干净再交卷**！
- **超长输出落盘防爆（`output_spill.rs`）**：如果一个 Hook 脚本不小心吐出了 5MB 编译日志，`codex-hooks` 的 `output_spill.rs` 会自动将超长输出溢写到临时文件，只在上下文里留下文件路径与摘要片段，绝不让一颗失控的 Hook 撑爆主模型窗口。

### 2. `codex-plugin`：签名校验与一键物化装载

当团队积累了成熟的 `Skills` + `MCP` 配置 + `bundled_hooks.rs` 后，散装拷文件既难升级又缺乏完整性校验。`codex-rs/plugin`、`plugin-archive-verification` 与 `plugin-materialization` 将它们封装为带 `manifest.rs` 清单的标准插件包：安装或启停插件时，不仅经过归档完整性校验物化到本地插件仓，更会自动触发会话级有效插件集重算（Recompute Effective Plugin Set），使关联的技能、MCP 绑定与内置 Hook 同步生效或卸载。

## Codex CLI 实战用法：组装你的渐进式团队武器库

下面用一套可直接落地的最小配置，把 Skill、MCP 与 Hook 串成完整的本地工程闭环。

### 1. 编写按需唤醒的项目级 Skill

在你的项目仓库创建 `.agents/skills/release-verify/SKILL.md`：

```markdown
---
name: release-verify
description: 发版前执行完整的构建、路由统计一致性检查与单元测试验收。
---

执行发版前验收时，请严格按以下次序操作，不得跳过任何一步：
1. 运行 `pnpm run ci` 执行类型检查、生产构建与测试集。
2. 运行 `git status --short lib/stats-pages.json` 确认统计清单无未提交漂移。
3. 按“通过项 / 失败项 / 未覆盖项”三栏输出最终核验表，附实际退出码。
```

平时这段说明只占目录里的二十几个 Token；发版前只需在 Codex CLI 输入 `$release-verify`，整套严谨 SOP 立即挂载生效！

### 2. 用 CLI 管理 MCP 服务与接入生命周期 Hook

无需手改繁琐的 TOML，也可以直接用 `codex mcp` 子命令管理外部工具服务：

```bash
# 查看已配置的 MCP Server 列表与连接状态
codex mcp list

# 添加一个本地 stdio MCP Server（生产中建议结合第 05 篇的 codex sandbox 包裹）
codex mcp add context7 -- npx -y @upstash/context7-mcp
```

再配合项目或用户配置中的 Hook（例如在 `PostToolUse` 或 `Stop` 阶段自动运行 `biome check` 快速静态检查），就能做到“自由探索靠模型，底线验收靠代码”。

## 自研 Agent 架构启示录（Stage 8 清单）

设计面向复杂企业场景的可扩展 Agent 平台时，请牢记 Codex 第八层架构的四条黄金法则：

- [ ] **把“知道有什么能力”与“加载完整说明书”彻底拆成两步（渐进式披露）**：初始 Prompt 永远只放名称与一句话简介；完整 SOP、示例和重型依赖留到显式点名或意图命中时再动态挂载。
- [ ] **永远不要无条件信任外部 MCP Server 的 Schema 体积**：在宿主侧对外部工具描述和 JSON Schema 实施单工具与总字节硬上限（如 8KB / 64KB），否则一个粗糙的第三方插件就能拖垮整个系统的延迟与账单。
- [ ] **用确定性的生命周期 Hook 兜底概率性的 Prompt**：凡是“改完代码必须过 Lint”“提交前必须过合规检查”“完结前必须跑通单测”这类零容忍规则，一律放进 `PreToolUse` / `PostToolUse` / `Stop` Hook，并用 `output_spill` 防止日志撑爆上下文。
- [ ] **让你的 Agent 自身也能成为标准 MCP Server**：不仅消费别人的 MCP 工具，也把整个 Agent 会话能力封装成标准协议对外暴露，它才能无缝嵌入更高维度的自动化网络。

---

看到最后一句“把 Agent 自身变成可编排的节点”，我们已经站在了单智能体架构的天花板上。

当面对一个横跨前后端十几个模块的大型需求 —— 既要并行调研三套旧代码，又要在互不冲突的工作区里同时编写两个子系统，还要让一个没看过实现过程的独立复核者交叉挑刺；与此同时，同一套 Rust 内核既要在终端里跑 60 帧的 Ratatui TUI，又要通过 JSON-RPC 驱动 VS Code 插件、桌面端 App 和远程云端 Worker —— 这套宏大的交响乐是怎么指挥的？

下一篇（**第 09 篇**），我们揭晓 Codex 架构的终极形态：**多智能体协作（`agent-roles`、`agent-graph-store`、共享留言板 `Message Board` 与 `Git Worktree` 物理隔离）以及全平台统一控制面 `App-Server` JSON-RPC 协议**！

## 源码索引与参考资料

- **核心源码路径（`openai/codex`）**：
  - Skills 渐进披露与依赖激活：`codex-rs/skills/src/`、`codex-rs/core/src/skills.rs`、`codex-rs/core/src/mcp_skill_dependencies.rs`
  - 双向 MCP、Schema 预算与父子连接池：`codex-rs/codex-mcp/src/`、`codex-rs/rmcp-client/`、`codex-rs/core/src/mcp_tool_exposure.rs`、`elicitation.rs`
  - 生命周期 Hooks 与超长输出溢写：`codex-rs/hooks/src/events/`、`output_spill.rs`、`codex-rs/core/src/hook_runtime.rs`
  - 插件校验与物化装载：`codex-rs/plugin/`、`plugin-archive-verification/`、`plugin-materialization/`、`core-plugins/`
- **官方工程博客与文档**：
  - Codex 官方文档：[Build & Use Skills](https://developers.openai.com/codex/skills/)、[Model Context Protocol (MCP)](https://developers.openai.com/codex/mcp/)、[Lifecycle Hooks](https://developers.openai.com/codex/hooks/)
