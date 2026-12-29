---
title: "对抗窗口极限与跨会话失忆：Rollout 账本、加密 Compaction 与两阶段 Memories 管线"
publishDate: "2026-12-29T16:00:00+08:00"
description: "长任务跑爆上下文窗口怎么办？新开会话总是重蹈覆辙怎么破？深入 codex-rs 的 rollout、state、compact_remote_v2 与基于本地 Git 基线差分的 memories 两阶段记忆管线，拆解状态持久化、加密潜层压缩与污染记忆自愈。"
tags: ["ai", "Agent", "Codex", "记忆系统", "上下文压缩", "SQLite"]
series: codex-agent-architecture
seriesOrder: 7
draft: false
---

前六篇把单次会话内的协议、循环、缓存、工具与安全防线全部打通了。但当一个 Coding Agent 从“跑五分钟的小玩具”变成“陪你连续重构三天大型系统的主力搭档”时，它会立刻撞上两堵**时间维度**的高墙：

1. **会话内的“短期记忆溢出”与崩溃恢复**：一次深度排障可能连续读取上百个源文件、跑几十次构建日志，输入体积迅速逼近模型的上下文窗口红线（Context Window）。如果粗暴地砍掉前半截历史，模型就会忘掉最初的重构约束；如果简单让模型写一段纯文本摘要，又会丢失推理模型在多步博弈中形成的深层隐状态。此外，万一跑到一半机器断电或进程被杀，重启后怎样精确还原现场？
2. **跨会话的“金鱼失忆症”与脏记忆污染**：今天你花了二十分钟纠正 Codex：“我们仓库的测试不能直接跑 `cargo test`，必须先调 `./scripts/with-db.sh`”。它今天记住了，明天你新开一个终端窗口修另一个 Bug，它又上来直接敲 `cargo test` 报错！很多开源框架试图用“每次对话完往向量数据库（Vector RAG）里塞一段总结”来解决，结果没过两周，向量库里堆满了过期的旧接口、互相矛盾的猜测、甚至某次读取外部恶意网页留下的污染数据，越检索越胡说八道。

打开 `codex-rs` 的持久化与记忆子系统（`rollout`、`state`、`core/src/compact_remote_v2.rs` 与 `codex-rs/memories`），你会看到一套完全不同于传统“外挂向量库”的工业级工程解法 —— **JSONL + SQLite 双存储事件溯源、保留潜层加密表征的 Remote Compaction V2，以及基于本地 Git 工作区差分的后台两阶段记忆合并管线**。

## 状态底座：为什么同时需要 Rollout JSONL 与 SQLite State DB？

很多自研 Agent 纠结会话历史到底该存本地文件还是存数据库：全存纯文本文件，想按项目查最近 20 条会话标题与 Token 消耗就得全盘扫文件；全塞进 SQLite 大字段，高频流式追加每一步工具输出和并发后台读取又容易在锁竞争（`SQLITE_BUSY`）和网络文件系统（NFS）上踩坑。

Codex 在 `codex-rs/rollout` 与 `codex-rs/state` 中采用了经典的 **日志账本 + 结构化索引双存储架构**：

::image[Codex 双存储分工：左侧 Append-only 的 Rollout JSONL 文件作为会话完整历史的唯一事实源，支撑崩溃重建与分叉；右侧 SQLite State DB 承担高速会话检索、Token 记账与后台记忆作业并发锁。]{src="dual-storage-rollout-sqlite.svg" width="640" alt="Rollout JSONL 只追加事件账本与 SQLite State DB 状态协调索引的双存储架构图。"}

1. **`codex-rollout`（只追加事件溯源账本）**：每个非临时会话都在 `~/.codex/sessions/YYYY/MM/DD/` 下对应一份独立的 `.jsonl` 文件。每当一个 `TurnItem` 产出 —— 无论是用户输入、模型推理块、跨智能体邮件、工具结果、Compaction 压缩节点还是 `WorldState` 环境变更 —— 都会实时以一行 JSON 追加落盘。
   - **崩溃零丢失与精确重建（`rollout_reconstruction.rs`）**：当你执行 `codex resume` 时，内核按序回放 Rollout 账本（自动定位最后一个有效的压缩基线及后续增量项），即可 100% 还原出当时的模型视角上下文；
   - **会话分叉（`codex fork`）**：想在同一个排查现场尝试两种完全不同的重构路线？基于不可变事件流，只需按 `ForkPersistence` 策略复制或引用前序账本开启新 `ThreadId`，两条分支互不干扰。
2. **`codex-state`（SQLite 状态与作业协调中心）**：把高频检索的轻量元数据（会话自动生成的标题、绑定的工作目录、累计 Token 用量）以及**后台异步管线的分布式/多进程租约锁（Job Lease）**交给 SQLite 事务管理，各取所长。

## 突破单会话窗口极限：从纯文本摘要到加密 `Compaction V2`

当一个长会话越跑越厚，眼看要撞上模型的 `context_window`（或配置的 `auto_compact_limit`）时，系统必须触发 **Compaction（上下文压缩）**。

对比下方分步图解里的第一个标签（**1. 会话内加密 Compaction**）与第二个标签（**2. 跨会话两阶段 Git 记忆**），先建立起**短期窗口瘦身**与**长期跨会话记忆**的清晰边界：

:::figure-tabs
::image[单会话内瘦身：保留固定头部不破基础缓存，通过 /responses/compact 将上百步陈旧轨迹折叠为携带 encrypted_content 潜层语义的 compaction 项，并按预算精确保留近期关键工具输出与图片。]{src="compaction-before-after.svg" width="640" tab="1. 会话内：加密 Compaction V2" selected}
::image[跨会话长期沉淀：Phase 1 从空闲历史账本并发提取结构化记忆；Phase 2 借助内置 Git 仓库生成与上一版基线的精确增删 Diff，驱动断网合并子智能体更新 MEMORY.md 并洗净被污染的历史。]{src="two-phase-git-memories.svg" width="640" tab="2. 跨会话：两阶段 Git 记忆管线"}
:::

### 源码深潜：`compact_remote_v2.rs` 的四大工程考究

在早期版本（以及用户手动敲 `/compact` 的本地回退路径 `compact.rs`）中，压缩的做法是给模型发一段总结提示词，拿返回的纯文本摘要替换旧历史。但纯文本摘要有个致命伤：**自然语言是有损压缩**，模型前 50 步在复杂代码图谱里建立的微妙隐层推理线索很容易在转成三段中文/英文总结时丢干净。

打开最新的 `codex-rs/core/src/compact_remote_v2.rs` 及配套的 `compact_retained_tool_outputs.rs`、`compact_remote_v2_media.rs`、`session/async_compaction.rs`，你会看到远超“调一次总结 Prompt”的四处精妙设计：

1. **专用的 `/responses/compact` 潜层加密压缩节点**：
   服务端压缩端点返回的不仅仅是一段摘要，而是一个特殊的 `type: "compaction"` 上下文项 —— 它内部同样携带着不透明的 **`encrypted_content`**，能够在大幅释放数万上下文窗口空间的同时，在服务端解密保留模型对前序长对话的潜在语义表征（Latent Understanding），且依然完美兼容零数据保留（ZDR）！
2. **三时机无缝触发（前置、步间与后台预压缩）**：
   - **采样前守门（`run_pre_sampling_compact`）**：第 02 篇我们在 `turn.rs` 见过，新 Turn 收到大段用户输入时，先预估字节 Token 水位，不够放就先压缩老历史再接纳新输入；
   - **步间自动触发（Mid-Turn Auto-Compact）**：单轮连续跑几十步工具期间，每步汇总 `TokenUsageInfo` 一旦越过 `auto_compact_limit` 自动在线瘦身；
   - **后台候选预压缩（`BackgroundCompactionCandidate` / `async_compaction.rs`）**：减少前台等待卡顿。
3. **精细的“保留预算（Retained Budgets）”而非一刀切清空**：
   如果压缩刚结束，模型下一步马上又要对照刚才最后一次编译报错改第 42 行代码，而报错全文刚被压缩抹掉了，模型就只能尴尬地重跑一遍编译！为此，源码专门拆分了多个预算计算器：
   - `compact_retained_tool_outputs.rs`：按策略保留最近关键工具的原始输出；
   - `compact_remote_v2_media.rs`（`RetainedImageBudget`）与音频时长折算：专门限制保留在窗口内的近期截图与多媒体 Token 占比，防止几张高清截图把刚压出来的空间又占满；
   - `compact_pending_input.rs`：保护尚未消费的跨智能体邮件（`is_retained_pending_mail`）与最新的 `WorldState` 环境上下文不丢失。
4. **可插拔的前后置生命周期钩子**：压缩前后依次触发 `run_pre_compact_hooks` 与 `run_post_compact_hooks`，并向 EQ 队列广播 `EventMsg::ContextCompacted`，方便外部扩展在压缩前后留存关键业务锚点。

## 跨会话长期记忆：`codex-rs/memories` 的两阶段 Git 差分管线

现在来看整篇最惊艳的架构创新 —— **为什么 Codex 没用向量数据库做长期记忆，而是把 `~/.codex/memories/` 建成了一个隐藏的本地 Git 仓库？**

直接阅读 `codex-rs/memories/README.md`、`memories/read`、`memories/write` 与 `core/src/memories/`，这套**后台两阶段异步记忆管线（Two-Phase Memory Pipeline）**的完整运转逻辑如下。

### 什么时候触发？绝不拖慢前台，绝不递归死循环

当一个会话启动时，记忆管线**仅在同时满足以下四个条件**时，才会在后台异步悄然拉起：

1. 当前不是一次性无痕会话（Not Ephemeral）；
2. `memories` 特性开关已启用；
3. **当前会话是根会话（Root Session），绝不是子智能体（Not a Sub-agent）**；
4. SQLite `State DB` 可用。

依次按序执行 **Phase 1（单会话并行提取）** → **Phase 2（全局串行合并）**。

```mermaid
flowchart TD
    Boot["根会话启动 (后台异步触发)"] --> P1Claim["Phase 1: 从 SQLite 抢占近期空闲合格 Rollout 作业"]
    P1Claim --> P1Run["受控并发调模型提取单会话记忆:<br/>产出 raw_memory + compact rollout_summary 写回 DB"]
    P1Run --> P2Lock["Phase 2: 获取全局唯一 Phase-2 租约锁 (带心跳续租)"]
    P2Lock --> Rank["按 usage_count 优先 + 最近活跃度排序优选 Top-N 记忆<br/>(剔除超过 max_unused_days 未用及已标记 polluted 的脏会话)"]
    Rank --> Sync["按 thread_id 稳定升序写入 raw_memories.md 与 rollout_summaries/<br/>清理已落选或过期的旧摘要文件"]
    Sync --> GitDiff{"对比 ~/.codex/memories/.git<br/>上一版成功基线有变更?"}
    GitDiff -- "无任何变更 (Clean)" --> FastExit["零模型调用开销! 直接标记成功并释放锁"]
    GitDiff -- "有增/改/删变更 (Dirty)" --> WriteDiff["生成 phase2_workspace_diff.md 增量补丁文件"]
    WriteDiff --> SubAgent["拉起内部 Consolidation 合并子智能体<br/>(断网 + 免审批 + 仅本地记忆目录可写 + 禁用多智能体委派)"]
    SubAgent --> UpdateFiles["审阅 Diff，归并更新 MEMORY.md / memory_summary.md / 沉淀 skills/"]
    UpdateFiles --> CleanReset["先删除 phase2_workspace_diff.md，再重置本地 Git 基线并更新水位"]
```

请仔细品味这张图里三个堪称艺术品级的系统工程设计：

### 1. 为什么拆成两阶段？（Map-Reduce 式的读写分离）

- **Phase 1 是无共享并发的 Map 阶段**：你可能一天开了 15 个不同的开发会话。Phase 1 只读那些“已经空闲足够久（防止总结还在进行中的半截会话）、且未被其他进程抢占”的 Rollout 账本，过滤掉无关噪声后并行提炼出标准化的 `raw_memory` 与 `rollout_summary` 存入 SQLite。
- **Phase 2 是全局单锁串行的 Reduce 阶段**：最终写进 `MEMORY.md` 的全局知识库只有一份。如果多个终端窗口同时去改 `MEMORY.md`，必然发生知识覆盖或文件损坏。通过 SQLite 里的全局唯一租约锁（带运行期心跳续期，崩溃自动过期恢复），保证同一时刻全世界只有一个 Consolidation Agent 在整理你的记忆书架！

### 2. 为什么在记忆目录里藏一个 `.git` 仓库？（稳定序防抖与精确增量）

这是最值得所有做 Agent Memory 的工程师拍大腿的设计：

- 在同步 `raw_memories.md` 时，虽然选入哪些记忆是按 **`usage_count`（真实被引用命中的次数）+ 新鲜度** 排名的，但落盘写入文件时却**强制按 `thread_id` 稳定升序排列**！为什么？因为如果按 `usage_count` 顺序写文件，今天某条记忆多用了一次排名上升一位，就会制造出大段无意义的文本位移 Diff！
- 借助 `codex-git-utils` 维护的 `~/.codex/memories/.git` 基线，每次 Phase 2 同步并清理完过期摘要后，直接计算当前工作树与上一次成功基线的 **Git Diff（写入 `phase2_workspace_diff.md`）**：
  - 如果工作树干净（没有任何新会话产出，也没有旧记忆过期淘汰），**Phase 2 连一次大模型都不用调，0 Token 瞬间退出**！
  - 如果有变化，Consolidation 子智能体拿到的是一份清清楚楚标着 `+ 新增了哪条经验`、`- 哪条旧会话摘要已被淘汰删除` 的 `phase2_workspace_diff.md`，直接增量演进 `MEMORY.md`、精简版 `memory_summary.md`，甚至把反复出现的固定操作流程自动提炼到 `skills/` 目录下！

### 3. 脏记忆污染自愈（Pollution Recovery）与彻底销毁

传统长期记忆系统最怕“一朝被投毒，终身乱回答”：假如你在某个会话里读取了一份含恶意诱导或严重错误架构结论的外部上下文，而该会话恰好在昨晚被合并进了 `MEMORY.md` 基线，怎么办？

看我们在第 02 篇 `turn.rs` 和 GitMir 规则表里看到的联动链条：
1. 一旦某个线程被识别或标记为外部污染（`ThreadMemoryMode::Polluted` / `mark_thread_memory_mode_polluted_if_external_context`），只是在数据库里标个脏位是不够的 —— **因为如果它曾带有 `selected_for_phase2 = 1`，它的毒素已经写进磁盘上的 `MEMORY.md` 了！**
2. 因此系统会自动入队一次新的 Phase 2 合并作业：此时被污染的会话从 Top-N 选集中剔除，对应的 `rollout_summaries/<id>.md` 被删除，`phase2_workspace_diff.md` 里立刻浮现出整段 `- 删除` 补丁，驱动合并智能体把当初从该会话吸收的结论从 `MEMORY.md` 里精准剔除！
3. 更严谨的是，源码明确规定：**在重置 `.git` 基线之前，先物理删除 `phase2_workspace_diff.md`** —— 确保已被删除或去污的敏感内容既不会残留在提示词产物里，也不会变成不可达的 Git 松散对象留在磁盘上！

### 4. Read Path：引用追踪驱动的优胜劣汰闭环

写进去的记忆怎么用、怎么知道哪条记忆真有用？这就是 `codex-rs/memories/read` 的职责：

- 新会话启动时，读取路径通过 `read_path.md` 模板将精炼的记忆摘要作为上下文碎片注入，并指引模型在需要细节时查阅本地记忆目录；
- 模型采纳某条历史经验时，会产出结构化的 **`MemoryCitation`（记忆引用凭证）**；
- `codex-memories-read` 解析这些引用，回写更新 SQLite 中对应源记忆的 **`usage_count` 与 `last_usage` 时间戳**！这就与前面 Phase 2 的“按 `usage_count` 优先选入、超期 `max_unused_days` 未用自动淘汰”构成了完美的**用进废退正向反馈闭环**！

## Codex CLI 实战用法：会话恢复、手动压缩与记忆巡检

理解了整套状态与记忆闭环后，来看看在日常 CLI 使用中如何驾驭它们。

### 1. 恢复与分叉历史会话（`resume` / `fork`）

所有的 Rollout 账本都安静地躺在 `~/.codex/sessions/` 里，你可以随时跨天接续工作：

```bash
# 打开交互式选择器，按最近活跃时间与自动生成的会话标题恢复历史会话
codex resume

# 直接一步恢复最近一次离开的会话
codex resume --last

# 从已有会话分叉出一条全新实验分支（保留前序上下文，不破坏原会话账本）
codex fork --last
```

还记得我们在[《Harness Engineering 中文教程》](/posts/harness-engineering/#把进度写给下一次会话)里强调的实操习惯吗？`codex resume` 恢复的是**对话与模型认知账本**，但磁盘上的代码可能已经被你在外部切过 Git 分支或手动改过了 —— 恢复后的第一句话，最好让它先核对 `git status --short` 和 `git diff` 对齐物理世界状态。

### 2. 控制自动压缩水位与手动 `/compact`

如果你正在做一个多阶段的大型重构，不希望在某个关键推理半途被动触发自动压缩，可以在两个阶段交接的干净节点主动在 TUI 中输入斜杠命令（甚至附带保留重点提示）：

```text
/compact 重点保留已完成的数据表迁移清单、未修复的三个边界单测路径及复现命令，其余早期排查日志可丢弃
```

也可以在 `~/.codex/config.toml` 中根据所用模型的窗口容量微调自动压缩阈值与历史持久化策略：

```toml
# ~/.codex/config.toml
# 当累计上下文 Token 超过该阈值时自动触发 /responses/compact 瘦身
model_auto_compact_token_limit = 160000

[history]
# 控制本地会话历史持久化策略（save-all 或 none 无痕模式）
persistence = "save-all"
```

### 3. 观察本地记忆工作区

开启记忆特性后，你可以直接查看 `~/.codex/memories/` 目录下的纯文本产物（如 `MEMORY.md`、`memory_summary.md` 与 `rollout_summaries/`）。正因为 Codex 选择了**人类可读可编辑的 Markdown 文件 + 本地 Git 基线**而非黑盒二进制向量库，一旦你发现模型记住了某条过时的项目习惯，你甚至可以直接打开 `MEMORY.md` 像审阅普通文档一样一眼看穿并修正它！

## 自研 Agent 架构启示录（Stage 7 清单）

状态与记忆是区分“一次性聊天机器人”与“可成长数字员工”的分水岭。从 Codex 第七层架构中，最值得搬回你自己系统的有四条设计：

- [ ] **用“JSONL 只追加事件流 + SQLite 轻量索引”替代单一存储**：事件流保证崩溃可回放、分支可 Fork 且写入零锁竞争；SQLite 专门服务会话列表查询与后台异步作业租约协调。
- [ ] **上下文压缩必须设“近期保留区（Retained Window）”**：绝不能把全部历史一锅端压成一段摘要。最近 1～2 轮的工具原始输出、正在处理的截图和最新的环境状态（`WorldState`）必须原样保留在摘要之后，保证压缩前后动作不断档。
- [ ] **长期记忆放弃盲目塞向量库，改用“Map 提取 + Git Diff 驱动的单写者合并”**：先并发从历史日志提炼单会话卡片，再由单一无网后台 Agent 对照 Git 增量补丁维护一份结构化的 `MEMORY.md`。纯文本透明可审计、无变化零 Token 消耗、还能靠删除 Diff 实现脏记忆自愈！
- [ ] **给记忆加上“引用计数（Citation Count）”实现用进废退**：追踪模型实际用到了哪几条记忆，高频复用的永久置顶，长期未命中的自动滑出窗口，记忆库才不会随时间腐化变臭。

---

到现在为止，我们的 Agent 已经具备了强悍的内核、严密的沙箱以及能跨越时间维度的压缩与长期记忆。

但如果想让它真正融入千差万别的团队工作流 —— 既要按团队规范走一套 10 步发布验收 SOP，又要查飞书/Notion 文档、连 Sentry 报错、读内部数据库，还要在每次改完文件后自动跑团队的合规检查脚本 —— 难道要把这几百个外部工具的 JSON Schema 和几万字手册在启动时一股脑全塞进第 2 层和第 5 层 Prompt 吗？真那样干，第一轮还没开口说话，5 万 Token 和宝贵的前缀缓存就已经灰飞烟灭了！

下一篇（**第 08 篇**），我们拆解 Codex 的开放扩展生态 —— **`Skills` 渐进式披露、双向 `MCP`（既当 Client 又当 Server）、`Plugins` 物化体系与生命周期 `Hooks`**，看如何用最小的上下文代价撬动无限的外部能力！

## 源码索引与参考资料

- **核心源码路径（`openai/codex`）**：
  - 事件账本与会话重建：`codex-rs/rollout/`、`codex-rs/core/src/session/rollout_reconstruction.rs`、`codex-rs/thread-store/`
  - SQLite 状态与任务锁：`codex-rs/state/`
  - 远端加密压缩与保留预算：`codex-rs/core/src/compact.rs`、`compact_remote_v2.rs`、`compact_retained_tool_outputs.rs`、`compact_remote_v2_media.rs`、`session/async_compaction.rs`
  - 两阶段 Git 基线记忆系统：`codex-rs/memories/README.md`、`codex-rs/memories/read/`、`codex-rs/memories/write/`、`codex-rs/protocol/src/memory_citation.rs`
- **官方工程博客与文档**：
  - OpenAI Engineering：[Unrolling the Codex agent loop — Context compaction](https://openai.com/index/unrolling-the-codex-agent-loop/)
  - GitMir 架构规则提取：[Extract and consolidate memories & Polluted thread consolidation](https://gitmir.com/models/codex/architecture)
