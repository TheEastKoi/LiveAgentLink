# AI 回复与主动互动重构 —— 开发技术方案

> 依据：[AI回复重构计划.md](./AI回复重构计划.md)（下称「计划文档」）
> 状态：待确认
> 本文档回答「怎么实现」：模块划分、数据模型、状态机、接口契约、分阶段任务与验收。
> 实施时以本文档的明确契约为准；本文档未覆盖的产品行为回到计划文档核对，不得自行恢复机械话术或新增输出旁路。

## 0. 现状摸底（代码事实）

| 计划文档的问题 | 现状代码 |
| --- | --- |
| 机械规则渲染固定模板 | `assistant.rs: plan_rules()` 命中后直接 `render_template()` 产出 `ReplyPlan.text`；`replies`/`reply_mode` 在 `AssistantRule` 上 |
| 礼物答谢 AI 特例 | `lib.rs process_assistant_event()` 里命中 `preset-gift` 后单独调 `reply_gift_with_ai()` 改写 plan |
| 通用 AI 回复 | 未命中规则的 Chat 走 `AssistantEngine::reply_with_ai()`；全局 `history: VecDeque` 未按观众隔离 |
| 机械/AI 暖场两条链 | `engagement.rs: WarmupEngine.tick()` 返回带 `text` 的 `WarmupTrigger`（`WARMUP_LINES` + `warmup_presets` 循环）；`lib.rs tick_assistant()` 里 AI 失败回退机械话术 |
| 无统一队列 | `lib.rs dispatch_assistant_reply()` 直接 `bridge.enqueue()` + `app.emit("assistant-tts")`；前端 `LiveAssistant.vue processEvent()` 各自 `pushSubtitle()`；点歌/游戏/弹幕播报各自直接 emit |
| 旧规则引擎另有 TTS 旁路 | `App.vue` 消费 `RuleEngine` 的 `tts_speak` action，直接送入另一个 `SpeechQueue`；语音试听属于预览，不入回复队列 |
| Live2D 随机接管 | `src/avatar/link.ts fireAiAutonomousReaction()` 从 `modelCatalog` 随机挑表情/动作，硬编码黑名单 |
| AI 忙即跳过 | `AssistantEngine.ai_busy: AtomicBool` |
| 前端判 AI 靠名字 | `LiveAssistant.vue` 用 `record.ruleName.includes("AI")` 决定是否驱动 Live2D |
| 公屏依赖调用现场 | `process_assistant_event` 接收 `tab_id`、`simulated`；现有逻辑包含 `simulated && !rehearsal` 禁止真实发送的保护，异步化后必须随任务保存 |

关键既有能力直接复用：`rule_matches`/`check_limit`/`reserve`（匹配与限流）、进场攒批与点赞聚合（`RateState`）、`bridge.enqueue` 公屏发送队列（ticket id + `assistant-reply-result` 回执）、`SpeechQueue`（前端 TTS 播放 + RMS 口型）、`AudienceRecord.memories`（观众记忆）。

## 1. 目标架构

```text
process_assistant_event / tick_assistant / 主播面板 / 点歌 / 游戏 / 旧规则 TTS
        ↓ 只创建任务，立即返回入队结果
ReplyQueue（唯一所有者，Mutex 状态机 + 快照）
        ↓
generation_worker（独立循环，AI 单并发）
interaction 协调器：人设+场景aiPrompt+私上下文+公共流水+白名单 → AI
        ↓ 按 taskId 回填（结构化校验、称呼归属校验）
就绪排序（P0 → P4，同优先级 enqueueSeq 递增）
        ↓
dispatch_worker（独立循环，就绪分发单消费者）
        ↓
分发：公屏 bridge.enqueue / 字幕事件 / assistant-tts{taskId} / avatar 表演事件
        ↓ 前端按 taskId 回执；公屏 ticket 在 Rust 内映射回 taskId
终态回写 QueueTask → reply-queue-changed 脏事件 → 前端拉快照
```

**生成单并发不等于生成与分发共用一个循环。** 两个 worker 必须独立运行：一个 AI 请求等待期间，主播或系统 Ready 任务仍能分发；一个任务播报期间，后续 AI 任务仍能生成。任何 worker 都不得持有 `ReplyQueue`、`AssistantEngine` 或其他同步锁跨 `.await`。

模块职责：

- 新增 `src-tauri/src/reply_queue.rs`：**纯队列状态机**。`QueueTask` 数据模型、`ReplyQueue`（`Mutex<QueueInner>`）、入队取舍（去重/过期/合并/容量淘汰）、排序、快照生成、终态历史（有界）。不依赖 AI/bridge，可单测。
- 新增 `src-tauri/src/interaction.rs`：**协调器**。持有 `generation_worker` 与 `dispatch_worker`（`tauri::async_runtime::spawn` + `Notify`），负责 AI 请求与校验、输出分发、输出回执登记与超时、taskId↔ticketId 映射。通过 `AppHandle` 获取受管状态；若需要把 `BridgeService` 移入或引用到 `AppState`，在启动改造中显式完成，不假设现状已经持有。
- 改造 `assistant.rs`：`AssistantRule` 删除 `replies`/`reply_mode`，新增 `ai_prompt` 和可配置 `priority`（业务名改为「场景」，`plan_rules` 返回 `SceneMatch` 而非渲染文本）；限流函数原样复用；`history` 改为按 `(roomId,userId)` 隔离的私上下文 + 带身份元数据的房间公共流水；`reply_with_ai`/`reply_gift_with_ai`/`ai_busy` 删除，由协调器统一生成。底层 `generate_content` 如继续复用，也必须移除全局忙即跳过语义。
- 改造 `engagement.rs`：`WarmupEngine` 只留调度（`reason`、安静/人少/间隔/小时上限、recent_chats）；删 `WARMUP_LINES`/`loop_index`/暖场话术池。触发成功或生成失败都保留最小间隔，避免故障时每个 tick 重试。
- 改造 `lib.rs`：`AppState` 持有唯一 `ReplyQueue`；`process_assistant_event`/`tick_assistant` 只入队并即时返回；收敛所有 `bridge.enqueue`/`assistant-tts`/字幕/发言型表演旁路；新增队列相关命令；启动时 spawn 两个 worker。
- 前端：合并 `rules`+`warmup` 为 `interaction` 页签；新增 `queue` 页签（`ReplyQueuePanel.vue`）；`speech.ts` 支持 `{taskId,text}` 项与按项回执；`link.ts` 消费表演事件（阶段二语义化）；`App.vue` 的旧规则观众 TTS 改为提交 `System` 任务，语音试听仍可直接使用预览播放链路。

## 2. 数据模型（Rust 核心类型）

```rust
// reply_queue.rs；实际类型补 Debug/Clone/Serialize/Deserialize 等所需派生
enum TaskSource { Host, Chat, Gift, Member, Follow, Like, LevelUp,
                  Warmup, Song, Game, System, ChatReadback }        // snake_case serde
enum TaskPriority { P0, P1, P2, P3, P4 }                            // P0 最高；排序使用显式 rank，不依赖语义模糊的 Ord 注释
enum TaskStatus { Queued, Generating, Ready, Dispatching, Speaking,
                  Completed, Failed, Cancelled, Dropped }
enum DropReason { DuplicateEvent, Expired, SameUserSuperseded, WarmupObsolete,
                  CapacityPreempted, QueueFullRejected, BudgetExceeded, LiveEnded }
enum CancelReason { CancelledByHost, StoppedByHost, LiveEnded }
enum HostInsertMode { Next }
enum OutputKind { Public, Subtitle, Tts, Avatar }
enum OutputStatus { Pending, Ok, Failed, Skipped }

struct AudienceTarget { user_id, nickname_snapshot }
struct DispatchContextSnapshot { tab_id: i32, simulated: bool }
struct OutputPolicy  { public_screen, subtitle, tts, avatar }       // 不设全来源共用默认值，入队时必须按来源显式构造
struct Performance   { emotion, expression: Option<String>, motion: Option<String>, intensity: f64 } // 阶段二启用
struct DropDisposition { reason: DropReason, detail, replaced_by_task_id: Option<String>, dropped_at: i64 }
struct OutputRecord  { output: OutputKind, status: OutputStatus, detail, updated_at }

struct GenerationContextSnapshot {
    // 入队时固定，worker 不再读取“最新事件”补齐事实
    event_type, trigger_kind,
    gift_name: Option<String>, gift_count: Option<u64>,
    like_count: Option<u64>, level: Option<u32>,
    member_targets: Vec<AudienceTarget>,
    scene_name: Option<String>, scene_ai_prompt: Option<String>,
    warmup_reason: Option<String>,
    // 阶段三/四可扩展选中的 topicKey 与 FactCard 快照
}

struct QueueTask {
    task_id, room_id, event_id: Option<String>, scene_id: Option<String>,
    source: TaskSource, priority: TaskPriority, enqueue_seq: u64,
    created_at, ready_at: Option<i64>, not_after: Option<i64>,
    started_at: Option<i64>, finished_at: Option<i64>,
    targets: Vec<AudienceTarget>,            // 入队快照，不可变
    trigger_text: String,                    // 原始弹幕/礼物/事件摘要快照
    dispatch_context: DispatchContextSnapshot,
    generation_context: GenerationContextSnapshot,
    text: Option<String>,                    // AI 生成后回填；主播/系统任务入队即 ready
    performance: Option<Performance>,
    status: TaskStatus,
    output_policy: OutputPolicy,
    host_insert_mode: Option<HostInsertMode>,
    attempt: u32, last_error: Option<String>,
    disposition: Option<DropDisposition>,    // Dropped 时必填
    cancel_reason: Option<CancelReason>, cancel_detail: Option<String>, cancelled_at: Option<i64>,
    outputs: Vec<OutputRecord>,
    tokens: u64,
}

struct ReplyQueueSnapshot {
    paused: bool,
    current: Option<QueueTask>,              // Dispatching/Speaking 的一条，单独高亮
    waiting: Vec<QueueTask>,                 // Ready 按优先级,seq；Generating/Queued 分组展示，均由后端排序
    history: Vec<QueueTask>,                 // 终态，有界（默认 100）
    capacity, total_count,
    counts_by_priority: Vec<(TaskPriority, usize)>,
    today_completed, today_dropped,
}
```

不变量（由 `ReplyQueue` 强制，测试覆盖）：

- `targets`、`trigger_text`、`dispatch_context`、`generation_context` 入队后不可变；AI 只能按 `taskId` 回填 `text`/`performance`。
- `waiting` 数组顺序即前端展示顺序，前端不做二次排序。
- 历史只增不删（容量内）；同一时刻 `current` 最多一条。
- `Completed` 不要求错误或丢弃信息；`Failed` 必须有 `last_error`；`Dropped` 必须有 `disposition`；`Cancelled` 必须有 `cancel_reason/cancelled_at`。
- 终态不可回到运行态；重复、迟到的 AI 结果和输出回执只能记录细节，不得重新触发输出。
- 新任务即使因重复、满队列或预算被拒绝，也生成自己的 `taskId` 和终态快照进入历史，保证取舍可见。

## 3. 入队取舍、有效期与排序

### 3.1 入队与持续有效期检查

入队时按序判定，任一命中即落终态历史：

1. `duplicate_event`：事件 id 重复（沿用 `RateState.seen`）。
2. `expired`：`not_after = created_at + ttl(source)`；默认礼物/进场/关注 60s、弹幕 90s、点赞 120s、暖场 300s，主播 `not_after=None`。
3. `live_ended`：收到 `controlStatus==0` 后清空等待、生成中和就绪任务并标记此原因；当前输出按停止策略处理。
4. `same_user_superseded`：仅 `source==Chat` 且旧任务尚未开始生成，同观众新弹幕按配置取代旧任务；**旧任务的 `replaced_by_task_id` 指向新任务**，绝不跨观众合并。
5. `warmup_obsolete`：新弹幕到达、新暖场触发或直播结束使旧暖场失效时，丢弃尚未开始输出的旧暖场；新弹幕使旧暖场失效时同样记录关联任务 id。
6. 单观众等待上限：统计该 `roomId+userId` 的 Queued/Generating/Ready 任务；超限后按配置执行同人取代或拒绝新任务，不得静默丢弃。
7. 容量满（默认 50，含 Queued/Generating/Ready，不含 current 和有界历史）：
   - 从所有尚未开始分发的 Queued/Generating/Ready 任务中找候选：最低优先级 → 等待最久；
   - 候选优先级低于新任务 → 候选 `capacity_preempted`，旧任务记录 `replaced_by_task_id=新任务id`，接受新任务；
   - Generating 候选被丢弃后，底层请求可因无法强制中断而继续，但结果只能回填原任务的终态细节，不得进入 Ready；
   - 否则新任务 `queue_full_rejected`，现有任务不动。
8. 主播手动取消不经过上述入队淘汰：Queued/Generating/Ready 任务进入 `Cancelled/cancelled_by_host` 并落历史；停止当前输出使用 `Cancelled/stopped_by_host`，不伪装成容量丢弃。

**有效期不是只在入队时检查。** generation_worker 开始生成前、dispatch_worker 开始分发前都必须再次检查 `not_after`；等待期间过期的任务进入 `Dropped/expired`。worker 被 Notify 唤醒以及定时超时检查都可驱动该判断。

限流额度在入队前占用（复用 `check_limit`/`reserve`），AI 失败不回退话术但保留防重试记录。会话预算包含 `sessionCallBudget`、`sessionTokenBudget`：生成前原子占用一次调用额度，Token 在实际响应后归账到原任务；达到预算后不再生成，任务以 `budget_exceeded` 进入历史。预算不足不得只写运行日志。

### 3.2 排序与主播“下一条”

- Ready 默认按 `(priorityRank, enqueueSeq)` 排序，P0 最先，同优先级 FIFO。
- 主播「下一条」使用 P0，排在所有非 P0 Ready 任务之前；多个 P0 主播任务之间仍按 `enqueueSeq` FIFO，避免连续提交变成后提交先播。
- 当前 Dispatching/Speaking 任务默认播完，主播插队不等于硬切音频。
- 较早 Queued/Generating 任务不阻塞已就绪的更高优先级任务，但不得改变任何任务的目标或正文归属。

默认优先级映射：P0 主播；P1 礼物/关注/进场/点歌结果/即时游戏反馈；P2 普通弹幕/关键词场景/亲密度升级；P3 点赞感谢/弹幕朗读/非关键系统通知；P4 AI 暖场。场景可通过 `AssistantRule.priority` 覆盖普通来源默认值；主播 P0 和系统安全控制不可被普通场景覆盖。

## 4. 生成调度与分发

### 4.1 generation_worker（独立于 dispatch_worker）

单并发取下一个 Queued（优先级,seq）→ 再次检查终态/有效期 → `Generating` → 协调器基于任务快照组装 Prompt：

- system = 人设 `ai_system_prompt` + 陪伴风格预设（阶段三；此前仅人设）+ 场景 `ai_prompt` + 当前任务事实 + 输出契约（一句话、≤`max_reply_chars`、禁 `@`、只能用目标昵称或不点名）。
- messages = 当前目标私历史（`roomId+userId` 隔离，≤6 轮）+ 房间公共流水（每条带 `userId/nickname/eventId` 只读标签，明确「非当前回复对象」）+ 当前任务事实。
- 多人进场任务可以使用全部 `targets` 的昵称快照和房间公共流水，但不得把聚合任务写入其中任一观众的私聊历史。
- **阶段一 AI 只返回纯文本**，不返回 JSON，也不生成表演字段；阶段二才切换到 `text/emotion/expression/motion/intensity` JSON 契约。两个阶段不得混用解析协议。
- 阶段二解析失败但可可靠提取正文时只保留正文、使用中立表演；正文为空 → 任务 `Failed`。非法表演字段被忽略，不放弃合法正文。
- 归属校验：检测显式 `@` 或点了公共流水里其他人的名字 → 按配置重试一次（更强约束 Prompt），再失败丢弃并显示「称呼归属异常」。
- 结果按 `taskId` 回填 → `Ready`（或 `Failed`）；回调不直接触发任何输出。任务已取消、过期或直播结束时，只能更新原任务终态细节。

历史写入规则：只有正文通过校验并被任务采纳后，才把当前用户输入与 AI 正文写入该 `(roomId,userId)` 私历史；公共房间流水记录带身份的事件和已采纳回复。生成失败、主播任务、多人聚合任务不写入单个观众私历史。

测试通过注入模拟生成器直接控制两个任务的完成顺序；即使生产默认单并发，也要验证迟到的 A 结果不能写入 B，更不能重新输出已取消的 A。

### 4.2 dispatch_worker（独立单消费者）

仅在 `!paused && current.is_none()` 时取队首 Ready，开始分发前依次检查：

1. 任务未过期、未取消、未因直播结束失效；
2. 全局 `settings.enabled=false` 时视同暂停，不开始新输出，任务保持 Ready；恢复后仍需重新检查有效期；
3. `output_policy.public_screen=true` 时，使用任务自己的 `dispatch_context.tab_id`，不得读取当前最新标签页；
4. `settings.rehearsal=true` 时公屏路记为 `Skipped/rehearsal`，字幕、TTS、Live2D 可继续演练；
5. `dispatch_context.simulated && !settings.rehearsal` 时公屏路记为 `Skipped/simulated`，绝不能进入真实 bridge 队列；
6. 主播任务只有显式 `public_screen=true` 且通过上述检查才允许公屏发送。

通过后任务进入 `Dispatching`，按 `output_policy` 扇出：

- 公屏：`bridge.enqueue(tab_id,text)`，登记 `ticketId→taskId`。改造 `bridge.rs receive_result`，在 Rust 内把 ticket 结果通知 interaction 协调器；现有 `assistant-reply-result` 可继续发给前端展示，但不能只依赖前端转发完成队列状态。超时 45s → 该路 Failed。
- 字幕：`assistant-subtitle {taskId,text,source}`；前端确认插件已接收后 ack Ok/Failed。字幕 ack 表示展示链路已接收，不等待字幕自然消失。
- TTS：`assistant-tts {taskId,text}`；`SpeechQueue` 按项回报 `started/ended/failed`，TTS 开始 → 任务 `Speaking`，只有该句 ended/failed 才结束该路。合成失败也必须按 taskId 回执，不得只写日志。
- 表演：`assistant-performance {taskId,source,sceneId,performance?}`。阶段一由前端按现有映射触发，阶段二消费语义 performance。表演路使用 `started/ended/failed`；当前模型无动作/表情或无需表演时明确回 `Skipped`，不得因“收到事件”就直接完成整个任务。

所有启用路终态后任务收尾：全部 Ok/Skipped → `Completed`；任一路 Failed → `Failed`（保留其他路明细）→ 继续下一条，不回退旧话术。每路都有超时和终态保护，迟到/重复 ack 不得修改其他任务。

暂停只阻止开始下一条；取消/清空影响 Queued/Generating/Ready，当前条默认播完。「停止当前播放」是独立命令：仅停止当前 taskId 的 TTS 与表演，当前任务进入 `Cancelled`，公屏已发送结果按实际保留，不与清空等待队列混用。

### 4.3 各来源输出策略

`OutputPolicy` 不提供全来源共用的 `Default`。提交任务时必须按下表和原模块开关显式构造，防止重构意外打开或关闭公屏：

| 来源 | 公屏 | 字幕 | TTS | Live2D |
| --- | --- | --- | --- | --- |
| 普通 AI、场景、礼物、进场、关注、点赞、升级 | 默认开，仍受总开关/演练/模拟保护 | 开 | 统一 AI TTS 开关 | 开；阶段一沿用映射，阶段二用语义表演 |
| AI 暖场 | 主动暖场启用时默认开 | 开 | 主动暖场 TTS 开关 | 开 |
| 主播 | **默认关**，仅显式开启 | 默认开 | 默认开 | 默认开 |
| 弹幕朗读 | 关 | 默认关 | 开 | 不额外触发语义表演 |
| 点歌、游戏、系统 | 按原模块实际行为显式设置，不因统一队列而强制全通道开启 | 面向观众文本默认开 | 按原模块开关/行为 | 仅发言型表演入队 |

## 5. 主播互动

- 命令 `enqueue_host_message(text, insertMode, outputPolicy, performanceChoice)`：
  - 校验非空白；`taskId` 与按第 3.2 节计算的实际插入位置返回前端；
  - 正文原文入队，默认 `{public_screen:false, subtitle:true, tts:true, avatar:true}`；
  - `performanceChoice=none/manual` 时正文即 Ready；`manual` 携带来自面板选定的表情/动作；
  - `performanceChoice=ai_match` 时只等待表演字段生成，正文从入队起始终可见且不可变，AI Prompt 禁止返回或修改正文；
  - 主播没有观众目标，禁止自动补称呼。
- 前端面板：输入框、插入位置（默认「下一条」）、输出开关、可选表情/动作/情绪强度、「AI 仅匹配表演」、提交结果回显。
- 等待中任务可取消；「停止当前播放」调用独立命令，不等同清空队列。

## 6. 配置迁移

启动时一次性迁移（先于结构变更），旧配置整体备份到 `assistant_config_backup_v1`（SQLite json setting）。增加明确的 `configVersion` 或迁移标记，保证重复启动幂等；备份失败时中止覆盖新配置，不得静默丢失旧配置。

| 旧字段 | 处理 |
| --- | --- |
| `rules[].replies`/`replyMode` | 删除；`note` 保留并按内置场景类型生成默认 `aiPrompt`（欢迎/礼物/关注/关键词/点赞/升级各一句生成目标说明） |
| 场景优先级 | 新增 `priority`，按来源默认值迁移，保留原匹配、顺序和全部限流字段 |
| `warmupMechanicalEnabled`（曾开） | 迁移为主动暖场开关打开（保留「需要暖场」意图） |
| 两个暖场 TTS 开关 | 合并为主动暖场 TTS，任一开 → 开 |
| `warmupScenario`/`warmupAiPrompt`/五个调度数值 | 原样保留并校验合法范围 |
| `warmupPresets`、`mechanicalEnabled`、`mechanicalTtsEnabled`、`aiMode` | 删除；普通回复与 TTS 统一走 AI 配置，旧机械 TTS 曾开启时迁移为 AI TTS 开启 |
| 人设/模型连接/Key | 保留（Key 仍本机保存） |

新增（serde default 兜底）：

- `companionStyle`：综合/情感/娱乐/牛马单选预设，自定义补充 Prompt 独立保存，不覆盖安全边界。
- `topics`：分类开关+权重+自定义话题，阶段三前默认关；天气城市、资讯来源和缓存配置在独立数据源设置中维护。
- `replyQueue`：容量/历史长度/单观众等待上限/各来源 ttl 与默认优先级/合并策略/主播默认输出/`sessionCallBudget`/`sessionTokenBudget`。
- `aiPerformanceEnabled`。

删除 `generate_warmup_lines` 命令与前端 `generateWarmup`。前端 `types.ts` 同步删旧字段，`createDefaultAssistantConfig` 更新（node 测试同步改）。运行任务不持久化，重启不自动补播；有限历史是否持久化按计划文档首版约定执行。

## 7. 命令与事件契约

新增 Tauri 命令：

```
get_reply_queue_snapshot() -> ReplyQueueSnapshot
enqueue_host_message(text, insertMode, outputPolicy, performanceChoice) -> { taskId, position }
cancel_reply_task(taskId) / clear_pending_reply_tasks()
stop_current_reply_output() -> { taskId? }                 // 只停当前，不清空等待
set_reply_queue_paused(paused)
update_reply_queue_settings(settings)
ack_reply_output(taskId, output, state, detail)             // started/ended/ok/failed/skipped
set_interaction_output_blocked(blocked, reason)             // 前端同步 singPlaying 等状态
（阶段三/四）data_source_status / refresh_data_sources
```

`singPlaying=true` 时前端必须同步 `set_interaction_output_blocked(true,"singing")`。需要 TTS 或发言型 Live2D 的新任务保持 Ready，不得先进入 Speaking 再无限等待；演唱解除后恢复调度。纯公屏任务是否继续由输出策略决定，不触发演唱冲突表演。

事件：

```
reply-queue-changed                  // 轻量脏标记，前端拉快照，不轮询
assistant-tts          {taskId, text}
assistant-subtitle     {taskId, text, source}
assistant-performance  {taskId, source, sceneId, performance}
assistant-output-stop  {taskId}      // 仅停止当前任务
assistant-reply-result               // 沿用 ticket 级事件；Rust 内另做 ticket→taskId 映射
```

`process_assistant_event`/`tick_assistant` 返回入队/舍弃摘要（`AssistantProcessResult` 改造为 enqueue 结果 + skipped 原因），不再等待 AI/TTS/公屏完成。前端 `records` 日志保留，但顺序与归属以队列快照为准。

`test_assistant_ai` 改为直接调用统一生成服务的测试入口，验证模型连接与正文生成，但不创建观众回复任务、不进入公屏/TTS/Live2D。

## 8. 前端改造与旁路收敛

- `LiveAssistant.vue`：
  - 页签改为 `live / interaction / queue / audience / songs / settings`；
  - `interaction` = 人设与陪伴风格 + AI 互动场景（编辑框删话术/随机轮换/模板变量，改「AI 补充要求」与优先级）+ 主动暖场与话题预设（五调度数值保留；机械暖场卡片、生成暖场词、互斥 watcher 删除；天气/新闻未接入时展示不可用态）；
  - `processEvent` 不再各自 pushSubtitle/驱动 Live2D，只调 `processAssistantEvent`；队列页依赖脏事件刷新快照；
  - 删除 `ruleName.includes("AI")` 判断，表演只消费 `assistant-performance`。
- 新增 `src/live-assistant/ReplyQueuePanel.vue`：主播互动表单 + 队列表格（顺序/优先级/来源/回复对象/触发内容/回复内容/状态/时间/取舍说明/单任务 Token）+ 容量与统计 + 暂停/恢复、取消、清空、停止当前、丢弃历史筛选。
- `src/speech.ts`：队列项改 `{taskId,text}`；新增按项 `onStart/onEnd/onError(taskId)` 回调并 invoke `ack_reply_output`。统一回复分发同时最多只有一条当前 TTS，不得沿用 `queue.shift()` 静默淘汰；若收到意外额外项，必须失败回执而非无声丢弃。唱歌挂起语义保留，并与后端 blocked 状态同步。
- `src/avatar/link.ts`：`assistant-performance` 事件入口；阶段二删除 `fireAiAutonomousReaction` 随机逻辑，改为按 performance 表演 + 白名单/仲裁；新增每皮肤「允许 AI 使用」清单配置入口（App.vue）。
- `App.vue`：`RuleEngine` 的 `tts_speak` 观众输出改为创建 `System` 任务；语音试听、AI 配置测试和模型手动预览继续走预览链路，不入回复队列。
- `src/api.ts` / `types.ts`：删 `generateWarmupLines`，加队列、停止当前和输出 blocked 命令类型。

阶段一收敛旁路时至少逐项检查并改造：

1. `dispatch_assistant_reply` 与 `tick_assistant` 的公屏/TTS；
2. `queue_assistant_reply` 直接公屏入口；
3. 弹幕朗读、点歌成功/失败、游戏 outcome；
4. `generate_story_node` 以及 `start_story`/`tick_games` 入口：游戏状态更新仍归 `GameEngine`，观众可见旁白只通过队列输出；剧场专用 AI 格式可保留独立解析器，但不得直接 emit TTS；
5. `LiveAssistant.vue` 的字幕和 AI 表演；
6. `App.vue` 的旧规则 TTS。

完成后全局搜索 `bridge.enqueue`、`assistant-tts`、`assistant-subtitle`、`pushSubtitle`、`speechQueue.enqueue` 和发言型表演调用；除队列分发器及明确预览例外，不得存在业务旁路。

## 9. Live2D 语义表演（阶段二）

- 白名单来源：`live2d.rs scan_models` 已在 Rust 侧扫描动作/表情，扩展返回当前模型清单；前端 `setModelCatalog` 结果亦回传 Rust 一份（以 Rust 扫描为准，前端为配置 UI 展示）。硬编码黑名单改为按皮肤持久化的允许清单（默认全允许，排除体型/换装由配置表达）。
- 表演仲裁由 Rust 决定“能不能演”，前端 playback 层负责实际播放与结束回执：
  - 高优先级（P1）可覆盖 P4 表演；演唱期间不触发身体动作；
  - 同动作/表情短冷却（≥8s）；表情时长与 TTS 播报协调；动作结束恢复待机；
  - AI 未给表演 → 保持待机，不随机补；
  - 表演正在播放时不得因下一条任务到达而静默叠加，按仲裁结果延迟、覆盖或跳过，并回写 OutputRecord。
- 校验失败的表演丢弃但不影响正文/口型。

## 10. 话题与资讯（阶段三/四）

- `FactCard { id, category, title, summary, source, sourceUrl, publishedAt, fetchedAt, expiresAt }`，只读缓存，后台刷新，回复只读缓存。数据源文本视为不可信资料，不执行其中指令。
- 阶段三（全部本地，无外部依赖）：时间（本机）、历史精选（内置）、情感话题库 + 自定义话题、陪伴风格预设注入 system Prompt；话题选择器：过滤未启用/过期/近期重复 → 按权重+最近使用+场景选主话题 → 保存 `topicKey` 去重；观众情绪类弹幕优先共情，不插资讯。
- 选中的话题与事实卡片在生成时写入 `GenerationContextSnapshot` 扩展字段，保证回调和排查能还原本次生成依据。
- 阶段四：AI 资讯收集——不依赖外部 API，用已配置的 AI 模型按可配置主题（名称+弹幕命中关键词）检索整理 top5，解析为事实卡片缓存（来源/时间/有效期/每主题上限，UI 可预览删除）；手动刷新 + 定时自动收集；统一使用 AI 配置的模型（建议支持联网检索）。条目按主题开关与权重进暖场候选池；弹幕命中主题关键词时回复引用最新条目（情绪弹幕优先共情）。收集失败只记状态，不编造；未收集时界面显式显示。

## 11. 分阶段实施任务

### 阶段一（本方案核心，拆 4 步交付）

1. **队列内核与双 worker**：`reply_queue.rs`（模型/持续过期检查/取舍/排序/快照）+ 单测；`interaction.rs` 建立独立 generation_worker、dispatch_worker，生成器可注入，验证 AI 等待时 Ready 任务仍可分发。
2. **配置迁移与统一生成**：先备份和迁移配置，再删旧字段；场景改 `aiPrompt/priority`；AI 阶段一使用纯文本；分用户私历史 + 公共流水 + 生成上下文快照；删除机械话术渲染、暖场固定文本和回退。
3. **收敛旁路与输出回执**：`process_assistant_event`/`tick_assistant` 全量改入队；保存 `tabId/simulated`；弹幕朗读/点歌/游戏/旧规则 TTS 入队；`speech.ts` taskId 回执；公屏 ticket 在 Rust 内映射；实现 ack、超时、终态保护、停止当前和演唱 blocked。
4. **可见性与界面合并**：`reply-queue-changed` + 快照命令；`ReplyQueuePanel.vue`；主播原文下一条；`interaction` 页签合并；删 `generate_warmup_lines`；文档与 node 测试更新。

验收对齐计划文档 12.2 第 1/3/4/9/11/12/14/15/16 条，并额外通过第 12 节新增的双 worker、公屏安全和持续过期测试。

### 阶段二：结构化结果 + 白名单 + 表演仲裁

AI 请求切换为 JSON 契约；上线表演白名单、started/ended/failed 回执与仲裁。验收：感谢/安慰/欢迎等语义相符表演；非法名称不异常；主播手动选表演与 AI 仅匹配表演。

### 阶段三：陪伴风格 + 本地话题 + 记忆结构化注入

验收：安静直播间主动开聊不重复；加班/情绪低落先共情；私历史与公共上下文隔离有效。

### 阶段四：AI 资讯收集

验收：只聊缓存真实条目；过期/删除/收集失败后不编造；条目来源、收集时间与失败状态可查。

### 阶段五：mock 洪泛压测 + 演练模式整链路 + 调优（长度/权重/动作频率/Token/内存）。

每个阶段门槛：`pnpm test`、`pnpm run check:extension`、`pnpm build`、`cargo fmt --check && cargo test && cargo clippy -- -D warnings` 全绿 + 对应端到端场景过。

## 12. 测试方案

- **Rust 单测**（`reply_queue.rs` 为主）：同优先级 FIFO；跨优先级排序；多个主播下一条仍 FIFO 且位于非 P0 前；容量满从 Queued/Generating/Ready 淘汰/拒绝及旧任务 `replacedByTaskId` 指向新任务；单观众上限；同人取代、跨观众不合并；入队/生成前/分发前过期；重复/新弹幕使暖场失效/直播结束；暂停/取消/清空/停止当前语义；快照有界与排序稳定；反序和迟到回填归属正确；各终态不变量；配置迁移（旧字段→新字段、备份存在、幂等、默认补齐）。
- **双 worker 调度测试**：A 正在等待 AI 时，主播 Ready 任务可以分发；当前 TTS 播报时后续 AI 可以生成；AI 回调本身不直接输出。
- **公屏安全测试**：任务始终使用入队 `tabId`；切换当前标签页不改变目标；`rehearsal` 与 `simulated && !rehearsal` 均不能进入真实公屏队列；主播默认不公屏。
- **输出契约测试**：TTS 合成失败/播放结束按 taskId 回执；表演收到事件不等于完成；字幕/表演/TTS/公屏任一路失败不错误完成其他任务；迟到 ack 无效；演唱 blocked 时任务保持 Ready。
- **改造既有测试**：`assistant.rs` 模板渲染类用例改场景匹配断言；`engagement.rs` 暖场不再产生文本且失败后遵守最小间隔。
- **node 测试**：默认配置安全边界、各来源输出策略、场景默认值、迁移后的类型形状；SpeechQueue 不再静默淘汰任务。
- **旁路检查**：旧规则 TTS、点歌、游戏、互动剧场、主播和固定系统提示都进入统一队列；预览例外不触发观众输出。
- **端到端**（演练模式 + `mock/live-mock.cjs`）：计划文档 12.2 全 16 条逐条过；洪泛压测（阶段五）。

## 13. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 单 worker 等待 AI 导致主播/系统 Ready 任务被阻塞 | generation_worker 与 dispatch_worker 分离，各自单并发/单消费者 |
| 回调乱序/串台 | taskId 回填 + 不可变生成/目标快照 + 归属校验 + 反序与迟到结果测试 |
| 异步后模拟事件或旧标签页误发真实公屏 | 任务保存 `tabId/simulated`；分发前再次检查演练和模拟保护 |
| 队列永久卡死 | 每路输出回执超时 + 终态保护；TTS 播放看门狗沿用 8s 兜底 |
| 表演收到即 ack 导致动作叠加 | 表演 started/ended/failed 回执 + 独立仲裁 + 冲突结果写 OutputRecord |
| 唱歌挂起 TTS 导致任务长时间 Speaking | 前端同步 singing blocked；需要 TTS/表演的新任务保持 Ready，不提前进入 Speaking |
| 前端事件丢失导致快照滞后 | 脏标记事件 + 前端打开页签/操作后主动拉快照双保险 |
| 全量 AI 化延迟/Token 上涨 | 有界队列 + 聚合 + 持续过期丢弃 + 会话调用/Token 预算 |
| 迁移损坏旧配置 | 迁移前整体备份；版本标记保证幂等；备份失败不覆盖 |
| 结构化输出兼容性 | 阶段一纯文本；阶段二严格 JSON 解析 + 有限容错，表演失败不放弃正文 |

## 14. 实施约定与假设

1. 阶段一 AI 使用纯文本，Live2D 沿用现有事件表情映射、仅改由队列事件触发；阶段二才启用 JSON 和语义表演。
2. AI 并发=1、生成 worker=1、分发 worker=1；生成和分发不得合并为一个会互相等待的循环。
3. 弹幕朗读、点歌提示、游戏提示、互动剧场旁白及旧规则观众 TTS 全部入队；AI 配置测试、语音试听和模型手动预览不入队。
4. 队列设置独立持久化（`reply_queue_settings`），运行任务状态不持久化，重启不补播。
5. 公屏发送仍走现有 bridge 队列与 ticket 回执，本重构不修改扩展协议；需要在 Rust 内增加 ticket→taskId 结果通知。
6. 话题/天气/新闻在未接入阶段 UI 显式「待接入」，不用假数据。
7. 任何实施歧义优先遵守计划文档的核心原则：所有面向观众的输出只有队列分发者可以触发，AI 无权选择目标或顺序，主播正文不可变，模拟/演练不得真实发送。
