//! 统一回复队列：唯一的任务所有者。
//!
//! 本模块是纯状态机：不依赖 AI、bridge 或前端，所有时间由调用方以 `now: i64`
//! （Unix 毫秒）显式传入，便于单测。确定性逻辑（入队取舍、有效期、容量淘汰、
//! 排序、状态迁移）全部在这里；生成与分发的副作用由 interaction 协调器完成。

use std::collections::{HashSet, VecDeque};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskSource {
    Host,
    Chat,
    Gift,
    Member,
    Follow,
    Like,
    LevelUp,
    Warmup,
    Song,
    System,
    ChatReadback,
}

impl TaskSource {
    /// 计划文档默认优先级映射：P0 主播；P1 礼物/关注/进场/点歌/即时游戏反馈；
    /// P2 普通弹幕/关键词场景/亲密度升级；P3 点赞/弹幕朗读/非关键系统通知；P4 AI 暖场。
    pub fn default_priority(self) -> TaskPriority {
        match self {
            TaskSource::Host => TaskPriority::P0,
            TaskSource::Gift | TaskSource::Follow | TaskSource::Member | TaskSource::Song => {
                TaskPriority::P1
            }
            TaskSource::Chat | TaskSource::LevelUp => TaskPriority::P2,
            TaskSource::Like | TaskSource::ChatReadback | TaskSource::System => TaskPriority::P3,
            TaskSource::Warmup => TaskPriority::P4,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskPriority {
    P0,
    P1,
    P2,
    P3,
    P4,
}

impl TaskPriority {
    /// 排序用显式 rank，数值越小越优先；不使用派生 Ord，避免“P0 最大却最优先”的语义陷阱。
    pub fn rank(self) -> u8 {
        match self {
            TaskPriority::P0 => 0,
            TaskPriority::P1 => 1,
            TaskPriority::P2 => 2,
            TaskPriority::P3 => 3,
            TaskPriority::P4 => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Queued,
    Generating,
    Ready,
    Dispatching,
    Speaking,
    Completed,
    Failed,
    Cancelled,
    Dropped,
}

impl TaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            TaskStatus::Completed
                | TaskStatus::Failed
                | TaskStatus::Cancelled
                | TaskStatus::Dropped
        )
    }

    /// 任务是否尚未开始生成分正文（用于同人取代等取舍）。
    pub fn not_started(self) -> bool {
        matches!(self, TaskStatus::Queued)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DropReason {
    DuplicateEvent,
    Expired,
    SameUserSuperseded,
    WarmupObsolete,
    CapacityPreempted,
    QueueFullRejected,
    BudgetExceeded,
    LiveEnded,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CancelReason {
    CancelledByHost,
    StoppedByHost,
    LiveEnded,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HostInsertMode {
    Next,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OutputKind {
    Public,
    Subtitle,
    Tts,
    Avatar,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OutputStatus {
    /// 输出已开始（TTS 开播、表演开始），任务可由 Dispatching 进入 Speaking。
    Started,
    Pending,
    Ok,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudienceTarget {
    pub user_id: String,
    pub nickname_snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchContextSnapshot {
    pub tab_id: i32,
    pub simulated: bool,
}

/// 各来源输出策略不允许 Default：提交任务时必须按计划文档 4.3 表显式构造，
/// 防止重构意外打开或关闭某一路输出。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OutputPolicy {
    pub public_screen: bool,
    pub subtitle: bool,
    pub tts: bool,
    pub avatar: bool,
}

/// AI 语义表演计划：AI 只输出语义枚举，参数映射由前端本地每皮肤完成。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ActingPlan {
    pub gaze: String,
    pub gesture: String,
    pub beats: Vec<ActingBeat>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ActingBeat {
    /// 0.0 ~ 1.0：相对本次语音实际时长的位置。
    pub at: f64,
    pub action: String,
    /// 0.0 ~ 1.0
    pub strength: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Performance {
    pub emotion: String,
    pub expression: Option<String>,
    pub motion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dance: Option<String>,
    /// 0.0 ~ 1.0，越界由协调器在阶段二校验时收敛。
    pub intensity: f64,
    /// 阶段二：AI 语义表演计划（gaze/gesture/beats）。
    pub acting: Option<ActingPlan>,
}

impl Performance {
    /// 没有任何可执行的表情/动作/舞蹈/语义表演。
    pub fn is_empty(&self) -> bool {
        self.expression.as_deref().is_none_or(str::is_empty)
            && self.motion.as_deref().is_none_or(str::is_empty)
            && self.dance.as_deref().is_none_or(str::is_empty)
            && self.acting.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DropDisposition {
    pub reason: DropReason,
    pub detail: String,
    /// 被哪条新任务取代（同人取代 / 容量淘汰 / 暖场失效时指向新任务）。
    pub replaced_by_task_id: Option<String>,
    pub dropped_at: i64,
}

/// 简易日志：终态任务即删，只在日志里留一行可核对的结果/原因（右侧日志栏展示）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueueLogEntry {
    pub at: i64,
    /// completed | failed | cancelled | dropped | note
    pub kind: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OutputRecord {
    pub output: OutputKind,
    pub status: OutputStatus,
    pub detail: String,
    pub updated_at: i64,
}

/// 入队时固定的生成上下文快照：worker 不再读取“当前最新事件”补齐事实。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct GenerationContextSnapshot {
    pub event_type: String,
    pub trigger_kind: String,
    pub gift_name: Option<String>,
    pub gift_count: Option<u64>,
    pub like_count: Option<u64>,
    pub level: Option<u32>,
    pub member_targets: Vec<AudienceTarget>,
    pub scene_name: Option<String>,
    pub scene_ai_prompt: Option<String>,
    pub warmup_reason: Option<String>,
    /// 只生成表演字段、正文保持不变（主播「AI 仅匹配表演」）。
    pub performance_only: bool,
    /// 阶段三：主动暖场选中的话题（入队时固定，便于还原生成依据）。
    pub topic_key: Option<String>,
    pub topic_title: Option<String>,
    pub topic_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueTask {
    pub task_id: String,
    pub room_id: String,
    pub event_id: Option<String>,
    pub scene_id: Option<String>,
    pub source: TaskSource,
    pub priority: TaskPriority,
    pub enqueue_seq: u64,
    pub created_at: i64,
    pub ready_at: Option<i64>,
    pub not_after: Option<i64>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// 入队快照，不可变。
    pub targets: Vec<AudienceTarget>,
    pub trigger_text: String,
    pub dispatch_context: DispatchContextSnapshot,
    pub generation_context: GenerationContextSnapshot,
    /// AI 生成后回填；主播/系统任务入队即 ready。
    pub text: Option<String>,
    /// Phase 3：跨语种双语字幕附带译文（可选）。
    #[serde(default)]
    pub translation: Option<String>,
    pub performance: Option<Performance>,
    pub status: TaskStatus,
    pub output_policy: OutputPolicy,
    pub host_insert_mode: Option<HostInsertMode>,
    pub attempt: u32,
    pub last_error: Option<String>,
    pub disposition: Option<DropDisposition>,
    pub cancel_reason: Option<CancelReason>,
    pub cancel_detail: Option<String>,
    pub cancelled_at: Option<i64>,
    pub outputs: Vec<OutputRecord>,
    pub tokens: u64,
}

impl QueueTask {
    fn active_output_kinds(&self) -> Vec<OutputKind> {
        let policy = &self.output_policy;
        [
            (OutputKind::Public, policy.public_screen),
            (OutputKind::Subtitle, policy.subtitle),
            (OutputKind::Tts, policy.tts),
            (OutputKind::Avatar, policy.avatar),
        ]
        .into_iter()
        .filter_map(|(kind, enabled)| enabled.then_some(kind))
        .collect()
    }

    fn outputs_terminal(&self) -> bool {
        let expected: Vec<OutputKind> = self.active_output_kinds();
        expected.is_empty()
            || expected.iter().all(|kind| {
                self.outputs
                    .iter()
                    .find(|record| record.output == *kind)
                    .is_some_and(|record| {
                        matches!(
                            record.status,
                            OutputStatus::Ok | OutputStatus::Failed | OutputStatus::Skipped
                        )
                    })
            })
    }

    fn first_user_key(&self) -> Option<(&str, &str)> {
        self.targets
            .first()
            .map(|target| (target.user_id.as_str(), target.nickname_snapshot.as_str()))
    }
}

/// 调用方提交的新任务描述；id/序号/时间/有效期由队列统一生成。
pub struct NewTask {
    pub room_id: String,
    pub event_id: Option<String>,
    /// 去重键：调用方构造（如 `format!("{source}:{event_id}")`），None 表示不参与去重。
    pub dedupe_key: Option<String>,
    pub scene_id: Option<String>,
    pub source: TaskSource,
    pub priority: TaskPriority,
    pub targets: Vec<AudienceTarget>,
    pub trigger_text: String,
    pub dispatch_context: DispatchContextSnapshot,
    pub generation_context: GenerationContextSnapshot,
    /// Some = 正文已知（主播/系统），入队即 Ready；None = 需要 AI 生成。
    pub text: Option<String>,
    pub output_policy: OutputPolicy,
    pub host_insert_mode: Option<HostInsertMode>,
}

pub struct EnqueueOutcome {
    /// 新任务的最终入队状态（accepted=false 时为终态快照）。
    pub task: QueueTask,
    pub accepted: bool,
    /// 因本次入队被挤掉的旧任务（终态快照）。
    pub displaced: Vec<QueueTask>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PerUserOverflow {
    /// 超限后丢弃该观众最旧的一条等待任务（落历史）。
    SupersedeOldest,
    /// 超限后拒绝新任务（落历史）。
    RejectNew,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SourceTtls {
    pub chat: i64,
    pub gift: i64,
    pub member: i64,
    pub follow: i64,
    pub like: i64,
    pub level_up: i64,
    pub warmup: i64,
    pub song: i64,
    pub system: i64,
    pub chat_readback: i64,
}

impl Default for SourceTtls {
    fn default() -> Self {
        Self {
            chat: 90_000,
            gift: 60_000,
            // 进场欢迎超过 20 秒再说出口只会尴尬（观众早走了），宁可丢弃等下一位
            member: 20_000,
            follow: 60_000,
            like: 120_000,
            level_up: 60_000,
            warmup: 300_000,
            song: 300_000,
            system: 300_000,
            chat_readback: 30_000,
        }
    }
}

impl SourceTtls {
    pub fn ttl_for(&self, source: TaskSource) -> i64 {
        match source {
            TaskSource::Host => 0,
            TaskSource::Chat => self.chat,
            TaskSource::Gift => self.gift,
            TaskSource::Member => self.member,
            TaskSource::Follow => self.follow,
            TaskSource::Like => self.like,
            TaskSource::LevelUp => self.level_up,
            TaskSource::Warmup => self.warmup,
            TaskSource::Song => self.song,
            TaskSource::System => self.system,
            TaskSource::ChatReadback => self.chat_readback,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OutputTimeouts {
    /// 公屏 ticket 发出后等待回执的最长时间。
    pub public_ms: i64,
    /// TTS started → ended 的最长时间。
    pub tts_ms: i64,
    /// 字幕接收回执超时。
    pub subtitle_ms: i64,
    /// 表演 started/ended 回执超时。
    pub avatar_ms: i64,
}

impl Default for OutputTimeouts {
    fn default() -> Self {
        Self {
            public_ms: 45_000,
            tts_ms: 90_000,
            subtitle_ms: 10_000,
            avatar_ms: 10_000,
        }
    }
}

impl OutputTimeouts {
    pub fn for_kind(&self, kind: OutputKind) -> i64 {
        match kind {
            OutputKind::Public => self.public_ms,
            OutputKind::Subtitle => self.subtitle_ms,
            OutputKind::Tts => self.tts_ms,
            OutputKind::Avatar => self.avatar_ms,
        }
    }
}

/// 队列独立持久化配置；运行任务状态不落盘。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ReplyQueueSettings {
    pub capacity: usize,
    /// 简易日志保留条数（终态任务本体即删，不占内存）
    #[serde(alias = "historyLen")]
    pub log_len: usize,
    pub per_user_waiting_limit: usize,
    /// 同一观众连续普通弹幕是否以新任务取代尚未生成的旧任务。
    pub merge_same_user_chat: bool,
    pub per_user_overflow: PerUserOverflow,
    pub ttls: SourceTtls,
    pub output_timeouts: OutputTimeouts,
    /// 会话级预算：0 表示不限制。生成前原子占用一次调用额度，Token 响应后归账。
    pub session_call_budget: u64,
    pub session_token_budget: u64,
}

impl Default for ReplyQueueSettings {
    fn default() -> Self {
        Self {
            capacity: 50,
            log_len: 50,
            per_user_waiting_limit: 3,
            merge_same_user_chat: true,
            per_user_overflow: PerUserOverflow::SupersedeOldest,
            ttls: SourceTtls::default(),
            output_timeouts: OutputTimeouts::default(),
            session_call_budget: 0,
            session_token_budget: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyQueueSnapshot {
    pub paused: bool,
    pub current: Option<QueueTask>,
    pub waiting: Vec<QueueTask>,
    /// 简易日志，最新在前，有界（终态任务本体已删除，不占内存）
    pub log: Vec<QueueLogEntry>,
    pub capacity: usize,
    pub total_count: usize,
    pub counts_by_priority: Vec<(TaskPriority, usize)>,
    pub today_completed: usize,
    pub today_dropped: usize,
}

#[derive(Debug, Default)]
struct QueueInner {
    seq: u64,
    paused: bool,
    live_ended: bool,
    current: Option<QueueTask>,
    waiting: Vec<QueueTask>,
    /// 简易日志，新条目在前。
    log: VecDeque<QueueLogEntry>,
    seen_keys: HashSet<String>,
    day_key: String,
    today_completed: usize,
    today_dropped: usize,
    calls_used: u64,
    tokens_used: u64,
}

pub struct ReplyQueue {
    inner: Mutex<QueueInner>,
    settings: Mutex<ReplyQueueSettings>,
}

impl Default for ReplyQueue {
    fn default() -> Self {
        Self::new(ReplyQueueSettings::default())
    }
}

impl ReplyQueue {
    pub fn new(settings: ReplyQueueSettings) -> Self {
        Self {
            inner: Mutex::new(QueueInner::default()),
            settings: Mutex::new(settings),
        }
    }

    pub fn settings(&self) -> ReplyQueueSettings {
        self.settings
            .lock()
            .expect("queue settings lock poisoned")
            .clone()
    }

    pub fn update_settings(&self, settings: ReplyQueueSettings) {
        *self.settings.lock().expect("queue settings lock poisoned") = settings;
    }

    fn lock(&self) -> MutexGuard<'_, QueueInner> {
        self.inner.lock().expect("reply queue lock poisoned")
    }

    fn finish_task(task: &mut QueueTask, status: TaskStatus, now: i64) {
        task.status = status;
        task.finished_at = task.finished_at.or(Some(now));
    }

    /// 终态落账：统计今日数量，写一行简易日志，任务本体直接删除不占内存。
    fn push_history(inner: &mut QueueInner, settings: &ReplyQueueSettings, task: QueueTask) {
        if !task.status.is_terminal() {
            return;
        }
        let finished_at = task.finished_at.unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or_default()
        });
        let today = day_key(finished_at);
        if inner.day_key != today {
            inner.day_key = today;
            inner.today_completed = 0;
            inner.today_dropped = 0;
        }
        match task.status {
            TaskStatus::Completed => inner.today_completed += 1,
            TaskStatus::Dropped => inner.today_dropped += 1,
            _ => {}
        }
        let (kind, line) = Self::terminal_log_line(&task);
        inner.log.push_front(QueueLogEntry {
            at: finished_at,
            kind: kind.to_owned(),
            line,
        });
        while inner.log.len() > settings.log_len.max(1) {
            inner.log.pop_back();
        }
    }

    /// 从终态任务生成一行可核对的日志（来源/对象/结果或丢弃原因）。
    fn terminal_log_line(task: &QueueTask) -> (&'static str, String) {
        let source = format!("{:?}", task.source);
        let target = task
            .targets
            .first()
            .map(|target| target.nickname_snapshot.as_str())
            .unwrap_or("直播间");
        match task.status {
            TaskStatus::Completed => {
                let text = task.text.clone().unwrap_or_default();
                let text: String = text.chars().take(24).collect();
                ("completed", format!("[{source}] {target}：{text} · 完成"))
            }
            TaskStatus::Failed => {
                let error = task.last_error.clone().unwrap_or_default();
                let text: String = task
                    .text
                    .clone()
                    .unwrap_or_default()
                    .chars()
                    .take(24)
                    .collect();
                (
                    "failed",
                    format!("[{source}] {target}：{text} · 失败：{error}"),
                )
            }
            TaskStatus::Cancelled => {
                let detail = task.cancel_detail.clone().unwrap_or_default();
                let text: String = task
                    .text
                    .clone()
                    .unwrap_or_default()
                    .chars()
                    .take(24)
                    .collect();
                if detail.is_empty() {
                    ("cancelled", format!("[{source}] {target}：{text} · 已取消"))
                } else {
                    (
                        "cancelled",
                        format!("[{source}] {target}：{text} · 已取消（{detail}）"),
                    )
                }
            }
            TaskStatus::Dropped => {
                let reason = task
                    .disposition
                    .as_ref()
                    .map(|d| format!("{:?}：{}", d.reason, d.detail))
                    .unwrap_or_else(|| "已丢弃".to_owned());
                ("dropped", format!("[{source}] {target} · 丢弃：{reason}"))
            }
            _ => ("note", format!("[{source}] {target}")),
        }
    }

    fn drop_task(
        task: &mut QueueTask,
        reason: DropReason,
        detail: String,
        replaced_by: Option<String>,
        now: i64,
    ) {
        Self::finish_task(task, TaskStatus::Dropped, now);
        task.disposition = Some(DropDisposition {
            reason,
            detail,
            replaced_by_task_id: replaced_by,
            dropped_at: now,
        });
    }

    /// 入队判定：返回新任务终态快照与被挤掉的旧任务（均为终态）。
    pub fn enqueue(&self, new: NewTask, now: i64) -> EnqueueOutcome {
        self.enqueue_with_performance(new, None, now)
    }

    /// 入队判定（可选附带预设表演）：在同一队列锁内原子写入 performance，避免 dispatch 抢跑。
    pub fn enqueue_with_performance(
        &self,
        new: NewTask,
        performance: Option<Performance>,
        now: i64,
    ) -> EnqueueOutcome {
        let settings = self.settings();
        let mut inner = self.lock();
        let mut displaced: Vec<QueueTask> = Vec::new();

        let task_id = uuid::Uuid::new_v4().to_string();
        inner.seq += 1;
        // 「AI 仅匹配表演」的任务虽已有正文，仍需等待表演生成，不入即就绪。
        let has_text = new.text.is_some() && !new.generation_context.performance_only;
        let not_after = if new.source == TaskSource::Host {
            None
        } else {
            Some(now + settings.ttls.ttl_for(new.source).max(1_000))
        };
        let mut task = QueueTask {
            task_id: task_id.clone(),
            room_id: new.room_id,
            event_id: new.event_id,
            scene_id: new.scene_id,
            source: new.source,
            priority: new.priority,
            enqueue_seq: inner.seq,
            created_at: now,
            ready_at: if has_text { Some(now) } else { None },
            not_after,
            started_at: None,
            finished_at: None,
            targets: new.targets,
            trigger_text: new.trigger_text,
            dispatch_context: new.dispatch_context,
            generation_context: new.generation_context,
            text: new.text,
            translation: None,
            performance,
            status: if has_text {
                TaskStatus::Ready
            } else {
                TaskStatus::Queued
            },
            output_policy: new.output_policy,
            host_insert_mode: new.host_insert_mode,
            attempt: 0,
            last_error: None,
            disposition: None,
            cancel_reason: None,
            cancel_detail: None,
            cancelled_at: None,
            outputs: Vec::new(),
            tokens: 0,
        };

        // 1. 重复事件（沿用 seen 集语义，按调用方给定的 dedupe_key）。
        if let Some(key) = new.dedupe_key.as_deref() {
            if !inner.seen_keys.insert(key.to_owned()) {
                Self::drop_task(
                    &mut task,
                    DropReason::DuplicateEvent,
                    "重复事件已入队过一次".to_owned(),
                    None,
                    now,
                );
                Self::push_history(&mut inner, &settings, task.clone());
                return EnqueueOutcome {
                    task,
                    accepted: false,
                    displaced,
                };
            }
            if inner.seen_keys.len() > 2000 {
                inner.seen_keys.clear();
                inner.seen_keys.insert(key.to_owned());
            }
        }

        // 2/3. 直播已结束：等待/生成中/就绪全部失效（主播任务不受限）。
        if inner.live_ended && new.source != TaskSource::Host {
            Self::drop_task(
                &mut task,
                DropReason::LiveEnded,
                "直播已结束，任务失效".to_owned(),
                None,
                now,
            );
            Self::push_history(&mut inner, &settings, task.clone());
            return EnqueueOutcome {
                task,
                accepted: false,
                displaced,
            };
        }

        // 4. 同人取代：仅 Chat，旧任务尚未开始生成；跨观众绝不合并。
        if settings.merge_same_user_chat && new.source == TaskSource::Chat {
            let user_key = task
                .first_user_key()
                .map(|(user_id, _)| (user_id.to_owned(), task.room_id.clone()));
            if let Some((user_id, room_id)) = user_key {
                let supersede_index = inner.waiting.iter().position(|existing| {
                    existing.source == TaskSource::Chat
                        && existing.status.not_started()
                        && existing.room_id == room_id
                        && existing
                            .first_user_key()
                            .is_some_and(|(uid, _)| uid == user_id)
                });
                if let Some(index) = supersede_index {
                    let mut old = inner.waiting.remove(index);
                    Self::drop_task(
                        &mut old,
                        DropReason::SameUserSuperseded,
                        "同一观众的新弹幕取代了尚未生成的旧任务".to_owned(),
                        Some(task_id.clone()),
                        now,
                    );
                    displaced.push(old.clone());
                    Self::push_history(&mut inner, &settings, old);
                }
            }
        }

        // 5. 暖场失效：新弹幕到达或新暖场触发时，丢弃尚未开始输出的旧暖场。
        if matches!(new.source, TaskSource::Chat | TaskSource::Warmup) {
            let mut obsolete: Vec<QueueTask> = Vec::new();
            inner.waiting.retain(|existing| {
                if existing.source == TaskSource::Warmup {
                    obsolete.push(existing.clone());
                    false
                } else {
                    true
                }
            });
            for mut old in obsolete {
                Self::drop_task(
                    &mut old,
                    DropReason::WarmupObsolete,
                    "新弹幕或新暖场使旧暖场失效".to_owned(),
                    Some(task_id.clone()),
                    now,
                );
                displaced.push(old.clone());
                Self::push_history(&mut inner, &settings, old);
            }
        }

        // 6. 单观众等待上限。
        let user_key = task
            .first_user_key()
            .map(|(user_id, _)| (user_id.to_owned(), task.room_id.clone()));
        if let Some((user_id, room_id)) = user_key {
            let count = inner
                .waiting
                .iter()
                .filter(|existing| {
                    existing.room_id == room_id
                        && existing
                            .first_user_key()
                            .is_some_and(|(uid, _)| uid == user_id)
                })
                .count();
            if count >= settings.per_user_waiting_limit.max(1) {
                match settings.per_user_overflow {
                    PerUserOverflow::RejectNew => {
                        Self::drop_task(
                            &mut task,
                            DropReason::QueueFullRejected,
                            "该观众等待中的任务已达上限，保留现有任务".to_owned(),
                            None,
                            now,
                        );
                        Self::push_history(&mut inner, &settings, task.clone());
                        return EnqueueOutcome {
                            task,
                            accepted: false,
                            displaced,
                        };
                    }
                    PerUserOverflow::SupersedeOldest => {
                        let oldest = inner
                            .waiting
                            .iter()
                            .enumerate()
                            .filter(|(_, existing)| {
                                existing.room_id == room_id
                                    && existing
                                        .first_user_key()
                                        .is_some_and(|(uid, _)| uid == user_id)
                            })
                            .min_by_key(|(_, existing)| existing.enqueue_seq)
                            .map(|(index, _)| index);
                        if let Some(index) = oldest {
                            let mut old = inner.waiting.remove(index);
                            Self::drop_task(
                                &mut old,
                                DropReason::SameUserSuperseded,
                                "单观众等待上限，被新任务取代".to_owned(),
                                Some(task_id.clone()),
                                now,
                            );
                            displaced.push(old.clone());
                            Self::push_history(&mut inner, &settings, old);
                        }
                    }
                }
            }
        }

        // 7. 容量满：从等待中寻找最低优先级、等待最久的候选。
        if inner.waiting.len() >= settings.capacity.max(1) {
            let candidate = inner
                .waiting
                .iter()
                .enumerate()
                .max_by_key(|(_, existing)| {
                    (
                        existing.priority.rank(),
                        std::cmp::Reverse(existing.enqueue_seq),
                    )
                })
                .map(|(index, _)| index);
            let preempt = candidate
                .map(|index| inner.waiting[index].priority.rank() > task.priority.rank())
                .unwrap_or(false);
            match candidate {
                Some(index) if preempt => {
                    let mut old = inner.waiting.remove(index);
                    Self::drop_task(
                        &mut old,
                        DropReason::CapacityPreempted,
                        "队列已满，为更高优先级的新任务让出容量".to_owned(),
                        Some(task_id.clone()),
                        now,
                    );
                    displaced.push(old.clone());
                    Self::push_history(&mut inner, &settings, old);
                }
                _ => {
                    Self::drop_task(
                        &mut task,
                        DropReason::QueueFullRejected,
                        "队列已满，保留现有任务".to_owned(),
                        None,
                        now,
                    );
                    Self::push_history(&mut inner, &settings, task.clone());
                    return EnqueueOutcome {
                        task,
                        accepted: false,
                        displaced,
                    };
                }
            }
        }

        inner.waiting.push(task.clone());
        EnqueueOutcome {
            task,
            accepted: true,
            displaced,
        }
    }

    /// 持续有效期检查：等待期间过期的任务进入 Dropped/expired。
    pub fn expire_waiting(&self, now: i64) -> Vec<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let mut stale: Vec<QueueTask> = Vec::new();
        inner.waiting.retain(|task| {
            if task.not_after.is_some_and(|deadline| now > deadline) {
                stale.push(task.clone());
                false
            } else {
                true
            }
        });
        let mut expired = Vec::with_capacity(stale.len());
        for mut task in stale {
            Self::drop_task(
                &mut task,
                DropReason::Expired,
                "任务在等待或生成过程中过期".to_owned(),
                None,
                now,
            );
            expired.push(task.clone());
            Self::push_history(&mut inner, &settings, task);
        }
        expired
    }

    /// 生成调度取任务：再次检查有效期后置为 Generating。
    pub fn next_for_generation(&self, now: i64) -> Option<QueueTask> {
        self.expire_waiting(now);
        let mut inner = self.lock();
        let index = inner
            .waiting
            .iter()
            .enumerate()
            .filter(|(_, task)| task.status == TaskStatus::Queued)
            .min_by_key(|(_, task)| (task.priority.rank(), task.enqueue_seq))
            .map(|(index, _)| index)?;
        let task = inner.waiting.get_mut(index)?;
        task.status = TaskStatus::Generating;
        Some(task.clone())
    }

    /// AI 生成前原子占用一次会话调用额度；Token 预算耗尽同样拒绝。
    pub fn try_consume_call_budget(&self) -> bool {
        let settings = self.settings();
        let mut inner = self.lock();
        if settings.session_call_budget > 0 && inner.calls_used >= settings.session_call_budget {
            return false;
        }
        if settings.session_token_budget > 0 && inner.tokens_used >= settings.session_token_budget {
            return false;
        }
        inner.calls_used += 1;
        true
    }

    /// 生成前发现预算不足时占用失败，任务丢弃。
    pub fn drop_for_budget(&self, task_id: &str, now: i64) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let index = inner
            .waiting
            .iter()
            .position(|task| task.task_id == task_id)?;
        let mut task = inner.waiting.remove(index);
        Self::drop_task(
            &mut task,
            DropReason::BudgetExceeded,
            "会话调用或 Token 预算已用完".to_owned(),
            None,
            now,
        );
        Self::push_history(&mut inner, &settings, task.clone());
        Some(task)
    }

    /// 按 taskId 回填生成结果。任务已被取消/丢弃/过期时只记录细节，绝不复活或触发输出。
    pub fn complete_generation(
        &self,
        task_id: &str,
        result: Result<GenerationOutput, String>,
        now: i64,
    ) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let waiting_index = inner
            .waiting
            .iter()
            .position(|task| task.task_id == task_id);
        if let Some(index) = waiting_index {
            if inner.waiting[index].status != TaskStatus::Generating {
                return None;
            }
            match result {
                Ok(output) => {
                    let task = inner.waiting.get_mut(index)?;
                    task.text = Some(output.text);
                    task.translation = output.translation;
                    task.performance = output.performance;
                    task.tokens = output.tokens;
                    task.status = TaskStatus::Ready;
                    task.ready_at = Some(now);
                    return Some(task.clone());
                }
                Err(error) => {
                    let mut task = inner.waiting.remove(index);
                    Self::finish_task(&mut task, TaskStatus::Failed, now);
                    task.last_error = Some(error);
                    Self::push_history(&mut inner, &settings, task.clone());
                    return Some(task);
                }
            }
        }
        // 迟到结果：任务已终态删除，只记一行日志，绝不复活或触发输出。
        let note = match &result {
            Ok(output) => format!(
                "迟到的 AI 结果已忽略（任务已终态）：{}",
                output.text.chars().take(40).collect::<String>()
            ),
            Err(error) => format!("迟到的 AI 失败已忽略（任务已终态）：{error}"),
        };
        inner.log.push_front(QueueLogEntry {
            at: now,
            kind: "note".to_owned(),
            line: format!("[迟到] {note}"),
        });
        while inner.log.len() > settings.log_len.max(1) {
            inner.log.pop_back();
        }
        None
    }

    /// 分发调度：暂停/直播结束/已有当前任务时不取；分发前再次检查有效期。
    pub fn claim_next_ready(&self, now: i64) -> Option<QueueTask> {
        self.expire_waiting(now);
        let mut inner = self.lock();
        if inner.paused || inner.live_ended || inner.current.is_some() {
            return None;
        }
        let index = inner
            .waiting
            .iter()
            .enumerate()
            .filter(|(_, task)| task.status == TaskStatus::Ready)
            .min_by_key(|(_, task)| (task.priority.rank(), task.enqueue_seq))
            .map(|(index, _)| index)?;
        if inner.waiting[index]
            .not_after
            .is_some_and(|deadline| now > deadline)
        {
            return None;
        }
        let mut task = inner.waiting.remove(index);
        task.status = TaskStatus::Dispatching;
        task.started_at = Some(now);
        Some(inner.current.insert(task).clone())
    }

    /// 分发 Worker 根据演练/模拟/开关等现场信息写入初始输出记录
    ///（每个启用路恰好一条：Pending 或 Skipped）。任务必须是当前 Dispatching 任务。
    pub fn begin_dispatch(
        &self,
        task_id: &str,
        outputs: Vec<OutputRecord>,
        now: i64,
    ) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        {
            let current = inner.current.as_ref()?;
            if current.task_id != task_id || current.status != TaskStatus::Dispatching {
                return None;
            }
        }
        inner.current.as_mut()?.outputs = outputs;
        if inner.current.as_ref()?.outputs_terminal() {
            let mut task = inner.current.take()?;
            Self::finish_task(&mut task, TaskStatus::Completed, now);
            Self::push_history(&mut inner, &settings, task.clone());
            return Some(task);
        }
        // 未立即收尾：输出扇出进行中，返回 None 表示“正常进行中”。
        None
    }

    /// 前端/bridge 回执。started 仅推进 TTS→Speaking；
    /// 返回值仅在某次回执使任务到达终态时为 Some（收尾后的任务），否则为 None。
    pub fn ack_output(
        &self,
        task_id: &str,
        output: OutputKind,
        status: OutputStatus,
        detail: String,
        now: i64,
    ) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let mut finalize: Option<bool> = None;
        {
            let current = inner.current.as_mut()?;
            if current.task_id != task_id {
                return None;
            }
            let record = current.outputs.iter_mut().find(|r| r.output == output)?;
            if !matches!(record.status, OutputStatus::Pending) {
                return None;
            }
            match status {
                OutputStatus::Started => {
                    if output == OutputKind::Tts && current.status == TaskStatus::Dispatching {
                        current.status = TaskStatus::Speaking;
                    }
                    record.updated_at = now;
                    return None;
                }
                OutputStatus::Ok | OutputStatus::Failed | OutputStatus::Skipped => {
                    record.status = status;
                    record.detail = detail;
                    record.updated_at = now;
                }
                OutputStatus::Pending => return None,
            }
            if current.outputs_terminal() {
                finalize = Some(
                    current
                        .outputs
                        .iter()
                        .any(|record| record.status == OutputStatus::Failed),
                );
            }
        }
        finalize?;
        let mut task = inner.current.take()?;
        if finalize == Some(true) {
            let reasons: Vec<String> = task
                .outputs
                .iter()
                .filter(|record| record.status == OutputStatus::Failed)
                .map(|record| format!("{:?}: {}", record.output, record.detail))
                .collect();
            task.last_error = Some(reasons.join("；"));
            Self::finish_task(&mut task, TaskStatus::Failed, now);
        } else {
            Self::finish_task(&mut task, TaskStatus::Completed, now);
        }
        Self::push_history(&mut inner, &settings, task.clone());
        Some(task)
    }

    /// 输出回执超时扫尾：Pending 超过对应期限记为该路 Failed；到期任务收尾。
    pub fn sweep_output_timeouts(&self, now: i64) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let mut finalize: Option<bool> = None;
        {
            let current = inner.current.as_mut()?;
            let expected: Vec<OutputKind> = current.active_output_kinds();
            for kind in expected {
                let limit = settings.output_timeouts.for_kind(kind);
                let Some(record) = current.outputs.iter_mut().find(|r| r.output == kind) else {
                    continue;
                };
                if record.status == OutputStatus::Pending && now - record.updated_at > limit {
                    record.status = OutputStatus::Failed;
                    record.detail = "输出回执超时".to_owned();
                    record.updated_at = now;
                }
            }
            if current.outputs_terminal() {
                finalize = Some(
                    current
                        .outputs
                        .iter()
                        .any(|record| record.status == OutputStatus::Failed),
                );
            }
        }
        finalize?;
        let mut task = inner.current.take()?;
        if finalize == Some(true) {
            let reasons: Vec<String> = task
                .outputs
                .iter()
                .filter(|record| record.status == OutputStatus::Failed)
                .map(|record| format!("{:?}: {}", record.output, record.detail))
                .collect();
            task.last_error = Some(reasons.join("；"));
            Self::finish_task(&mut task, TaskStatus::Failed, now);
        } else {
            Self::finish_task(&mut task, TaskStatus::Completed, now);
        }
        Self::push_history(&mut inner, &settings, task.clone());
        Some(task)
    }

    /// 取消等待中的任务（主播操作）；当前任务请用 stop_current。
    pub fn cancel_task(&self, task_id: &str, detail: String, now: i64) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let index = inner
            .waiting
            .iter()
            .position(|task| task.task_id == task_id)?;
        let mut task = inner.waiting.remove(index);
        Self::finish_task(&mut task, TaskStatus::Cancelled, now);
        task.cancel_reason = Some(CancelReason::CancelledByHost);
        task.cancel_detail = Some(detail);
        task.cancelled_at = Some(now);
        Self::push_history(&mut inner, &settings, task.clone());
        Some(task)
    }

    /// 「停止当前播放」：当前任务立即进入 Cancelled/stopped_by_host，
    /// 已发出去的公屏结果按实际保留，由协调器发 assistant-output-stop。
    pub fn stop_current(&self, detail: String, now: i64) -> Option<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let mut task = inner.current.take()?;
        Self::finish_task(&mut task, TaskStatus::Cancelled, now);
        task.cancel_reason = Some(CancelReason::StoppedByHost);
        task.cancel_detail = Some(detail);
        task.cancelled_at = Some(now);
        Self::push_history(&mut inner, &settings, task.clone());
        Some(task)
    }

    /// 当前任务 id（停止当前输出时由协调器用于发事件）。
    pub fn current_task_id(&self) -> Option<String> {
        self.lock()
            .current
            .as_ref()
            .map(|task| task.task_id.clone())
    }

    /// 当前任务快照（表演仲裁按 taskId 核对表演归属）。
    pub fn current_task(&self) -> Option<QueueTask> {
        self.lock().current.clone()
    }

    /// 清空等待队列（不含当前任务）。
    pub fn clear_waiting(&self, detail: String, now: i64) -> Vec<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        let drained = std::mem::take(&mut inner.waiting);
        let mut cleared = Vec::with_capacity(drained.len());
        for mut task in drained {
            Self::finish_task(&mut task, TaskStatus::Cancelled, now);
            task.cancel_reason = Some(CancelReason::CancelledByHost);
            task.cancel_detail = Some(detail.clone());
            task.cancelled_at = Some(now);
            Self::push_history(&mut inner, &settings, task.clone());
            cleared.push(task);
        }
        cleared
    }

    pub fn set_paused(&self, paused: bool) {
        self.lock().paused = paused;
    }

    /// 直播结束：等待/生成中/就绪全部 Dropped/live_ended；当前任务 Cancelled/live_ended。
    pub fn mark_live_ended(&self, now: i64) -> Vec<QueueTask> {
        let settings = self.settings();
        let mut inner = self.lock();
        inner.live_ended = true;
        let mut affected = Vec::new();
        let drained = std::mem::take(&mut inner.waiting);
        for mut task in drained {
            Self::drop_task(
                &mut task,
                DropReason::LiveEnded,
                "直播结束，未开始的任务失效".to_owned(),
                None,
                now,
            );
            affected.push(task.clone());
            Self::push_history(&mut inner, &settings, task);
        }
        if let Some(mut task) = inner.current.take() {
            Self::finish_task(&mut task, TaskStatus::Cancelled, now);
            task.cancel_reason = Some(CancelReason::LiveEnded);
            task.cancel_detail = Some("直播结束，停止当前输出".to_owned());
            task.cancelled_at = Some(now);
            affected.push(task.clone());
            Self::push_history(&mut inner, &settings, task);
        }
        affected
    }

    /// 新一场直播开始（或重新演练）时清除失效标记。
    pub fn clear_live_ended(&self) {
        self.lock().live_ended = false;
    }

    pub fn account_tokens(&self, tokens: u64) {
        self.lock().tokens_used += tokens;
    }

    pub fn snapshot(&self, now: i64) -> ReplyQueueSnapshot {
        let settings = self.settings();
        let inner = self.lock();
        let day_key = day_key(now);
        let (today_completed, today_dropped) = if inner.day_key == day_key {
            (inner.today_completed, inner.today_dropped)
        } else {
            (0, 0)
        };
        let sort_key = |task: &QueueTask| (task.priority.rank(), task.enqueue_seq);
        let mut ready: Vec<QueueTask> = inner
            .waiting
            .iter()
            .filter(|task| task.status == TaskStatus::Ready)
            .cloned()
            .collect();
        ready.sort_by_key(sort_key);
        let mut generating: Vec<QueueTask> = inner
            .waiting
            .iter()
            .filter(|task| task.status == TaskStatus::Generating)
            .cloned()
            .collect();
        generating.sort_by_key(sort_key);
        let mut queued: Vec<QueueTask> = inner
            .waiting
            .iter()
            .filter(|task| task.status == TaskStatus::Queued)
            .cloned()
            .collect();
        queued.sort_by_key(sort_key);
        let mut waiting = ready;
        waiting.extend(generating);
        waiting.extend(queued);
        let counts: Vec<(TaskPriority, usize)> = [
            TaskPriority::P0,
            TaskPriority::P1,
            TaskPriority::P2,
            TaskPriority::P3,
            TaskPriority::P4,
        ]
        .into_iter()
        .map(|priority| {
            let count = inner
                .waiting
                .iter()
                .filter(|task| task.priority == priority)
                .count();
            (priority, count)
        })
        .collect();
        ReplyQueueSnapshot {
            paused: inner.paused,
            current: inner.current.clone(),
            waiting,
            log: inner.log.iter().cloned().collect(),
            capacity: settings.capacity,
            total_count: inner.waiting.len(),
            counts_by_priority: counts,
            today_completed,
            today_dropped,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GenerationOutput {
    pub text: String,
    pub tokens: u64,
    /// 阶段二结构化契约解析出的语义表演（已按白名单校验/收敛）。
    pub performance: Option<Performance>,
    /// Phase 3：可选双语副行译文。
    pub translation: Option<String>,
}

fn day_key(now_ms: i64) -> String {
    let days = now_ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    // 年内天数必须用 era 内的年份（yoe），不能用完整公历年
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = era * 400 + yoe;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: i64 = 1_760_000_000_000;

    fn policy_all() -> OutputPolicy {
        OutputPolicy {
            public_screen: true,
            subtitle: true,
            tts: true,
            avatar: true,
        }
    }

    fn policy_no_public() -> OutputPolicy {
        OutputPolicy {
            public_screen: false,
            subtitle: true,
            tts: true,
            avatar: true,
        }
    }

    fn new_task(source: TaskSource, user: &str, text: Option<String>) -> NewTask {
        NewTask {
            room_id: "room-1".to_owned(),
            event_id: Some(format!("evt-{}-{}", user, uuid::Uuid::new_v4())),
            dedupe_key: Some(format!("{source:?}-{}-{user}", uuid::Uuid::new_v4())),
            scene_id: None,
            source,
            priority: source.default_priority(),
            targets: if user.is_empty() {
                Vec::new()
            } else {
                vec![AudienceTarget {
                    user_id: user.to_owned(),
                    nickname_snapshot: format!("昵称{user}"),
                }]
            },
            trigger_text: "触发内容".to_owned(),
            dispatch_context: DispatchContextSnapshot {
                tab_id: 7,
                simulated: false,
            },
            generation_context: GenerationContextSnapshot::default(),
            text,
            output_policy: policy_all(),
            host_insert_mode: None,
        }
    }

    fn chat(user: &str) -> NewTask {
        new_task(TaskSource::Chat, user, None)
    }

    fn ready_host(text: &str) -> NewTask {
        let mut task = new_task(TaskSource::Host, "", Some(text.to_owned()));
        task.output_policy = policy_no_public();
        task.host_insert_mode = Some(HostInsertMode::Next);
        task
    }

    fn log(queue: &ReplyQueue) -> Vec<QueueLogEntry> {
        queue.snapshot(BASE).log
    }

    #[test]
    fn same_priority_ready_is_fifo() {
        let queue = ReplyQueue::default();
        let a = queue.enqueue(ready_host("A"), BASE).task;
        let b = queue.enqueue(ready_host("B"), BASE + 1).task;
        let c = queue.enqueue(ready_host("C"), BASE + 2).task;
        let first = queue.claim_next_ready(BASE + 10).expect("first");
        assert_eq!(first.task_id, a.task_id);
        queue.stop_current("test".to_owned(), BASE + 11);
        let second = queue.claim_next_ready(BASE + 12).expect("second");
        assert_eq!(second.task_id, b.task_id);
        queue.stop_current("test".to_owned(), BASE + 13);
        let third = queue.claim_next_ready(BASE + 14).expect("third");
        assert_eq!(third.task_id, c.task_id);
    }

    #[test]
    fn host_p0_tasks_fifo_and_before_non_p0() {
        let queue = ReplyQueue::default();
        let chat_task = queue.enqueue(chat("u1"), BASE).task;
        let host_a = queue.enqueue(ready_host("主播A"), BASE + 1).task;
        let host_b = queue.enqueue(ready_host("主播B"), BASE + 2).task;
        assert_eq!(host_a.priority, TaskPriority::P0);
        let first = queue.claim_next_ready(BASE + 20).expect("host A first");
        assert_eq!(first.task_id, host_a.task_id);
        queue.stop_current("test".to_owned(), BASE + 21);
        let second = queue.claim_next_ready(BASE + 22).expect("host B second");
        assert_eq!(second.task_id, host_b.task_id);
        queue.stop_current("test".to_owned(), BASE + 23);
        assert!(queue.claim_next_ready(BASE + 24).is_none());
        let _ = chat_task;
    }

    #[test]
    fn ready_waits_when_current_active() {
        let queue = ReplyQueue::default();
        queue.enqueue(ready_host("A"), BASE);
        queue.enqueue(ready_host("B"), BASE + 1);
        assert!(queue.claim_next_ready(BASE + 5).is_some());
        assert!(
            queue.claim_next_ready(BASE + 6).is_none(),
            "当前任务未结束时不得开始下一条"
        );
    }

    #[test]
    fn generation_completes_into_ready() {
        let queue = ReplyQueue::default();
        let task = queue.enqueue(chat("u1"), BASE).task;
        let picked = queue
            .next_for_generation(BASE + 1)
            .expect("picked for generation");
        assert_eq!(picked.status, TaskStatus::Generating);
        let done = queue
            .complete_generation(
                &task.task_id,
                Ok(GenerationOutput {
                    text: "你好".to_owned(),
                    tokens: 42,
                    performance: None,
                    translation: None,
                }),
                BASE + 2,
            )
            .expect("completion");
        assert_eq!(done.status, TaskStatus::Ready);
        assert_eq!(done.text.as_deref(), Some("你好"));
        assert_eq!(done.tokens, 42);
    }

    #[test]
    fn generation_failure_marks_failed_with_error() {
        let queue = ReplyQueue::default();
        let task = queue.enqueue(chat("u1"), BASE).task;
        queue.next_for_generation(BASE + 1);
        let failed = queue
            .complete_generation(&task.task_id, Err("AI 服务超时".to_owned()), BASE + 2)
            .expect("failed task");
        assert_eq!(failed.status, TaskStatus::Failed);
        assert_eq!(failed.last_error.as_deref(), Some("AI 服务超时"));
        assert!(log(&queue)
            .iter()
            .any(|e| e.kind == "failed" && e.line.contains("AI 服务超时")));
    }

    #[test]
    fn late_generation_result_after_cancel_only_records_detail() {
        let queue = ReplyQueue::default();
        let task = queue.enqueue(chat("u1"), BASE).task;
        queue.next_for_generation(BASE + 1);
        queue.cancel_task(&task.task_id, "主播取消".to_owned(), BASE + 2);
        assert!(queue
            .complete_generation(
                &task.task_id,
                Ok(GenerationOutput {
                    text: "迟到正文".to_owned(),
                    tokens: 1,
                    performance: None,
                    translation: None,
                }),
                BASE + 3,
            )
            .is_none());
        assert!(log(&queue)
            .iter()
            .any(|e| e.line.contains("迟到的 AI 结果已忽略")));
        assert!(
            queue
                .snapshot(BASE + 4)
                .waiting
                .iter()
                .all(|t| t.task_id != task.task_id),
            "迟到结果不得复活任务"
        );
    }

    #[test]
    fn chat_supersedes_only_same_user_queued_task() {
        let queue = ReplyQueue::default();
        let old = queue.enqueue(chat("u1"), BASE).task;
        queue.enqueue(chat("u2"), BASE + 1);
        let outcome = queue.enqueue(chat("u1"), BASE + 2);
        let new = outcome.task.clone();
        assert!(new.accepted_status_queued());
        let dropped = outcome
            .displaced
            .iter()
            .find(|t| t.task_id == old.task_id)
            .cloned()
            .expect("old task dropped");
        assert_eq!(dropped.status, TaskStatus::Dropped);
        let disposition = dropped.disposition.expect("disposition");
        assert_eq!(disposition.reason, DropReason::SameUserSuperseded);
        assert_eq!(
            disposition.replaced_by_task_id.as_deref(),
            Some(new.task_id.as_str())
        );
        let snapshot = queue.snapshot(BASE + 3);
        assert_eq!(snapshot.waiting.len(), 2, "u2 的任务不受影响");
    }

    #[test]
    fn supersede_does_not_touch_ready_or_other_sources() {
        let queue = ReplyQueue::default();
        let ready_old = queue
            .enqueue(
                new_task(TaskSource::Chat, "u1", Some("已生成".to_owned())),
                BASE,
            )
            .task;
        let like_old = queue
            .enqueue(new_task(TaskSource::Like, "u1", None), BASE + 1)
            .task;
        let outcome = queue.enqueue(chat("u1"), BASE + 2);
        let snapshot = queue.snapshot(BASE + 3);
        assert!(snapshot
            .waiting
            .iter()
            .any(|t| t.task_id == ready_old.task_id));
        assert!(snapshot
            .waiting
            .iter()
            .any(|t| t.task_id == like_old.task_id));
        assert!(
            outcome.displaced.is_empty(),
            "就绪任务与其他来源不被同人取代"
        );
    }

    #[test]
    fn per_user_limit_supersede_oldest() {
        let settings = ReplyQueueSettings {
            per_user_waiting_limit: 2,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let a = queue.enqueue(chat("u1"), BASE).task;
        queue.enqueue(chat("u1"), BASE + 1);
        let outcome = queue.enqueue(chat("u1"), BASE + 2);
        let c = outcome.task.clone();
        let snapshot = queue.snapshot(BASE + 3);
        assert_eq!(
            snapshot
                .waiting
                .iter()
                .filter(|t| {
                    t.targets
                        .first()
                        .is_some_and(|target| target.user_id == "u1")
                })
                .count(),
            2
        );
        let dropped = outcome
            .displaced
            .into_iter()
            .find(|t| t.task_id == a.task_id)
            .expect("oldest dropped");
        assert_eq!(
            dropped.disposition.as_ref().unwrap().reason,
            DropReason::SameUserSuperseded
        );
        assert!(snapshot.waiting.iter().any(|t| t.task_id == c.task_id));
    }

    #[test]
    fn per_user_limit_reject_new() {
        let settings = ReplyQueueSettings {
            per_user_waiting_limit: 1,
            per_user_overflow: PerUserOverflow::RejectNew,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let a = queue.enqueue(chat("u1"), BASE).task;
        let b = queue.enqueue(chat("u1"), BASE + 1).task;
        assert!(!b.accepted_status_queued());
        assert_eq!(b.status, TaskStatus::Dropped);
        assert_eq!(
            b.disposition.as_ref().unwrap().reason,
            DropReason::QueueFullRejected
        );
        let snapshot = queue.snapshot(BASE + 2);
        assert_eq!(snapshot.waiting.len(), 1);
        assert_eq!(snapshot.waiting[0].task_id, a.task_id);
    }

    #[test]
    fn capacity_preempts_lower_priority_and_records_replacement() {
        let settings = ReplyQueueSettings {
            capacity: 2,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let warmup = queue
            .enqueue(new_task(TaskSource::Warmup, "", None), BASE)
            .task;
        let like_task = queue
            .enqueue(new_task(TaskSource::Like, "u2", None), BASE + 1)
            .task;
        let outcome = queue.enqueue(ready_host("主播"), BASE + 2);
        let host = outcome.task.clone();
        assert_eq!(host.priority, TaskPriority::P0);
        let dropped = outcome
            .displaced
            .iter()
            .find(|t| t.task_id == warmup.task_id)
            .cloned()
            .expect("lowest priority preempted");
        assert_eq!(
            dropped.disposition.as_ref().unwrap().reason,
            DropReason::CapacityPreempted
        );
        assert_eq!(
            dropped
                .disposition
                .as_ref()
                .unwrap()
                .replaced_by_task_id
                .as_deref(),
            Some(host.task_id.as_str())
        );
        let snapshot = queue.snapshot(BASE + 3);
        assert_eq!(snapshot.waiting.len(), 2);
        assert!(snapshot
            .waiting
            .iter()
            .any(|t| t.task_id == like_task.task_id));
    }

    #[test]
    fn capacity_rejects_when_no_lower_priority_candidate() {
        let settings = ReplyQueueSettings {
            capacity: 1,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let a = queue.enqueue(ready_host("A"), BASE).task;
        let b = queue.enqueue(ready_host("B"), BASE + 1).task;
        assert_eq!(a.status, TaskStatus::Ready);
        assert_eq!(b.status, TaskStatus::Dropped);
        assert_eq!(
            b.disposition.as_ref().unwrap().reason,
            DropReason::QueueFullRejected
        );
        let snapshot = queue.snapshot(BASE + 2);
        assert_eq!(snapshot.waiting.len(), 1);
    }

    #[test]
    fn preempted_generating_task_late_result_never_ready() {
        let settings = ReplyQueueSettings {
            capacity: 1,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let chat_task = queue.enqueue(chat("u1"), BASE).task;
        let picked = queue.next_for_generation(BASE + 1).expect("generating");
        assert_eq!(picked.task_id, chat_task.task_id);
        let host = queue.enqueue(ready_host("主播"), BASE + 2).task;
        assert_eq!(host.status, TaskStatus::Ready);
        assert!(
            queue
                .complete_generation(
                    &chat_task.task_id,
                    Ok(GenerationOutput {
                        text: "迟到".to_owned(),
                        tokens: 3,
                        performance: None,
                        translation: None,
                    }),
                    BASE + 3,
                )
                .is_none(),
            "被容量淘汰的任务收到迟到结果只记日志"
        );
        assert!(log(&queue)
            .iter()
            .any(|e| e.line.contains("迟到的 AI 结果已忽略")));
        let snapshot = queue.snapshot(BASE + 4);
        assert!(
            snapshot
                .waiting
                .iter()
                .all(|t| t.task_id != chat_task.task_id),
            "被容量淘汰的任务不得回到等待列表"
        );
    }

    #[test]
    fn duplicate_event_rejected_with_task_id_in_history() {
        let queue = ReplyQueue::default();
        let mut first = chat("u1");
        first.dedupe_key = Some("dup-key".to_owned());
        let accepted = queue.enqueue(first, BASE).task;
        let mut second = chat("u1");
        second.dedupe_key = Some("dup-key".to_owned());
        let outcome = queue.enqueue(second, BASE + 1);
        assert!(!outcome.accepted);
        assert_eq!(outcome.task.status, TaskStatus::Dropped);
        assert_eq!(
            outcome.task.disposition.as_ref().unwrap().reason,
            DropReason::DuplicateEvent
        );
        assert!(!outcome.task.task_id.is_empty());
        assert!(
            outcome.displaced.is_empty(),
            "重复事件直接拒绝，不挤占既有任务"
        );
        assert!(
            queue
                .snapshot(BASE + 2)
                .waiting
                .iter()
                .any(|t| t.task_id == accepted.task_id),
            "被接受的任务留在等待列表"
        );
        assert!(
            log(&queue).iter().any(|e| e.kind == "dropped"),
            "丢弃原因落简易日志"
        );
    }

    #[test]
    fn expiry_hits_while_waiting_and_before_dispatch() {
        let settings = ReplyQueueSettings {
            ttls: SourceTtls {
                chat: 1_000,
                ..SourceTtls::default()
            },
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        let task = queue.enqueue(chat("u1"), BASE).task;
        let expired = queue
            .expire_waiting(BASE + 5_000)
            .into_iter()
            .find(|t| t.task_id == task.task_id)
            .expect("expired returned");
        assert_eq!(expired.status, TaskStatus::Dropped);
        assert_eq!(
            expired.disposition.as_ref().unwrap().reason,
            DropReason::Expired
        );
        assert!(log(&queue).iter().any(|e| e.kind == "dropped"));
        assert!(
            queue.claim_next_ready(BASE + 5_001).is_none(),
            "已过期任务不得被分发"
        );
    }

    #[test]
    fn warmup_obsolete_by_new_chat_and_new_warmup() {
        let queue = ReplyQueue::default();
        let warmup_a = queue
            .enqueue(new_task(TaskSource::Warmup, "", None), BASE)
            .task;
        let chat_outcome = queue.enqueue(chat("u1"), BASE + 1);
        let dropped_a = chat_outcome
            .displaced
            .iter()
            .find(|t| t.task_id == warmup_a.task_id)
            .cloned()
            .expect("warmup dropped by chat");
        assert_eq!(
            dropped_a.disposition.as_ref().unwrap().reason,
            DropReason::WarmupObsolete
        );
        let warmup_b = queue
            .enqueue(new_task(TaskSource::Warmup, "", None), BASE + 2)
            .task;
        let warmup_c = queue
            .enqueue(new_task(TaskSource::Warmup, "", None), BASE + 3)
            .task;
        let _ = (warmup_b, warmup_c);
        let snapshot = queue.snapshot(BASE + 4);
        assert_eq!(
            snapshot
                .waiting
                .iter()
                .filter(|t| t.source == TaskSource::Warmup)
                .count(),
            1,
            "新暖场取代旧暖场，只保留最新一条"
        );
    }

    #[test]
    fn live_ended_clears_waiting_and_current() {
        let queue = ReplyQueue::default();
        let waiting = queue.enqueue(chat("u1"), BASE).task;
        let current = queue.claim_next_ready_for(ready_host("主播"), BASE + 1);
        let affected = queue.mark_live_ended(BASE + 2);
        assert!(affected.iter().any(|t| t.task_id == waiting.task_id));
        assert!(affected.iter().any(|t| t.task_id == current.task_id));
        let post = queue.enqueue(chat("u2"), BASE + 3).task;
        assert_eq!(post.status, TaskStatus::Dropped);
        assert_eq!(
            post.disposition.as_ref().unwrap().reason,
            DropReason::LiveEnded
        );
        let host = queue.enqueue(ready_host("主播还能说话"), BASE + 4).task;
        assert_eq!(host.status, TaskStatus::Ready, "主播任务不受直播结束限制");
        queue.clear_live_ended();
        let fresh = queue.enqueue(chat("u3"), BASE + 5).task;
        assert_eq!(fresh.status, TaskStatus::Queued);
    }

    impl ReplyQueue {
        fn claim_next_ready_for(&self, new: NewTask, now: i64) -> QueueTask {
            self.enqueue(new, now);
            self.claim_next_ready(now + 1).expect("claimed")
        }
    }

    #[test]
    fn pause_blocks_dispatch_but_not_generation() {
        let queue = ReplyQueue::default();
        queue.enqueue(chat("u1"), BASE);
        let picked = queue.next_for_generation(BASE + 1);
        assert!(picked.is_some(), "暂停只阻止分发，不阻止生成");
        queue.set_paused(true);
        queue.complete_generation(
            &picked.unwrap().task_id,
            Ok(GenerationOutput {
                text: "正文".to_owned(),
                tokens: 0,
                performance: None,
                translation: None,
            }),
            BASE + 2,
        );
        assert!(
            queue.claim_next_ready(BASE + 3).is_none(),
            "暂停时不得开始新输出"
        );
        queue.set_paused(false);
        assert!(queue.claim_next_ready(BASE + 4).is_some());
    }

    #[test]
    fn full_dispatch_flow_completes_and_tracks_speaking() {
        let queue = ReplyQueue::default();
        let host = queue.enqueue(ready_host("主播原文"), BASE).task;
        let claimed = queue.claim_next_ready(BASE + 1).expect("claimed");
        assert_eq!(claimed.status, TaskStatus::Dispatching);
        let records = |now: i64| {
            vec![
                OutputRecord {
                    output: OutputKind::Subtitle,
                    status: OutputStatus::Pending,
                    detail: String::new(),
                    updated_at: now,
                },
                OutputRecord {
                    output: OutputKind::Tts,
                    status: OutputStatus::Pending,
                    detail: String::new(),
                    updated_at: now,
                },
                OutputRecord {
                    output: OutputKind::Avatar,
                    status: OutputStatus::Pending,
                    detail: String::new(),
                    updated_at: now,
                },
            ]
        };
        queue.begin_dispatch(&host.task_id, records(BASE + 2), BASE + 2);
        // started 回执推进 Speaking，但不返回终态任务
        assert!(queue
            .ack_output(
                &host.task_id,
                OutputKind::Tts,
                OutputStatus::Started,
                String::new(),
                BASE + 3,
            )
            .is_none());
        let speaking = queue.snapshot(BASE + 3).current.expect("current task");
        assert_eq!(speaking.status, TaskStatus::Speaking);
        queue.ack_output(
            &host.task_id,
            OutputKind::Subtitle,
            OutputStatus::Ok,
            "已展示".to_owned(),
            BASE + 4,
        );
        queue.ack_output(
            &host.task_id,
            OutputKind::Avatar,
            OutputStatus::Skipped,
            "无表演".to_owned(),
            BASE + 5,
        );
        let done = queue
            .ack_output(
                &host.task_id,
                OutputKind::Tts,
                OutputStatus::Ok,
                "播报完成".to_owned(),
                BASE + 6,
            )
            .expect("finalized");
        assert_eq!(done.status, TaskStatus::Completed);
        assert!(done.finished_at.is_some());
        assert!(
            log(&queue)
                .iter()
                .any(|e| e.kind == "completed" && e.line.contains("主播原文")),
            "完成结果落简易日志"
        );
    }

    #[test]
    fn failed_output_marks_task_failed_but_finishes() {
        let queue = ReplyQueue::default();
        let host = queue.enqueue(ready_host("主播原文"), BASE).task;
        queue.claim_next_ready(BASE + 1);
        let records = vec![
            OutputRecord {
                output: OutputKind::Subtitle,
                status: OutputStatus::Pending,
                detail: String::new(),
                updated_at: BASE + 2,
            },
            OutputRecord {
                output: OutputKind::Tts,
                status: OutputStatus::Pending,
                detail: String::new(),
                updated_at: BASE + 2,
            },
            OutputRecord {
                output: OutputKind::Avatar,
                status: OutputStatus::Skipped,
                detail: "无表演".to_owned(),
                updated_at: BASE + 2,
            },
        ];
        queue.begin_dispatch(&host.task_id, records, BASE + 2);
        queue.ack_output(
            &host.task_id,
            OutputKind::Tts,
            OutputStatus::Failed,
            "合成失败".to_owned(),
            BASE + 3,
        );
        let done = queue
            .ack_output(
                &host.task_id,
                OutputKind::Subtitle,
                OutputStatus::Ok,
                String::new(),
                BASE + 4,
            )
            .expect("finalized");
        assert_eq!(done.status, TaskStatus::Failed);
        assert!(done
            .last_error
            .as_deref()
            .unwrap_or_default()
            .contains("合成失败"));
        assert!(
            queue.claim_next_ready(BASE + 5).is_none(),
            "失败任务已出队，不得阻塞后续"
        );
    }

    #[test]
    fn output_timeout_sweep_fails_stale_output() {
        let queue = ReplyQueue::default();
        let mut new = ready_host("主播原文");
        new.output_policy = OutputPolicy {
            public_screen: false,
            subtitle: true,
            tts: false,
            avatar: false,
        };
        let host = queue.enqueue(new, BASE).task;
        queue.claim_next_ready(BASE + 1);
        let records = vec![OutputRecord {
            output: OutputKind::Subtitle,
            status: OutputStatus::Pending,
            detail: String::new(),
            updated_at: BASE + 2,
        }];
        queue.begin_dispatch(&host.task_id, records, BASE + 2);
        let done = queue
            .sweep_output_timeouts(BASE + 2 + 10_000 + 1)
            .expect("swept");
        assert_eq!(done.status, TaskStatus::Failed);
        assert!(done
            .last_error
            .as_deref()
            .unwrap_or_default()
            .contains("超时"));
    }

    #[test]
    fn cancel_clear_and_stop_current_semantics() {
        let queue = ReplyQueue::default();
        let a = queue.enqueue(ready_host("A"), BASE).task;
        let b = queue.enqueue(ready_host("B"), BASE + 1).task;
        let cancelled = queue
            .cancel_task(&a.task_id, "取消A".to_owned(), BASE + 2)
            .expect("cancelled");
        assert_eq!(cancelled.status, TaskStatus::Cancelled);
        assert_eq!(cancelled.cancel_reason, Some(CancelReason::CancelledByHost));
        assert!(cancelled.cancelled_at.is_some());
        let current = queue.claim_next_ready(BASE + 3).expect("B claimed");
        let cleared = queue.clear_waiting("清空".to_owned(), BASE + 4);
        assert!(cleared.is_empty(), "B 是当前任务，不在清空范围");
        let stopped = queue
            .stop_current("停止当前".to_owned(), BASE + 5)
            .expect("stopped");
        assert_eq!(stopped.task_id, current.task_id);
        assert_eq!(stopped.cancel_reason, Some(CancelReason::StoppedByHost));
        assert_eq!(queue.current_task_id(), None);
        assert!(queue.claim_next_ready(BASE + 6).is_none(), "队列已空");
        let _ = b;
    }

    #[test]
    fn stop_current_rejects_waiting_task_cancel_of_current() {
        let queue = ReplyQueue::default();
        let host = queue.enqueue(ready_host("主播"), BASE).task;
        queue.claim_next_ready(BASE + 1);
        assert!(
            queue
                .cancel_task(&host.task_id, "试图取消当前".to_owned(), BASE + 2)
                .is_none(),
            "当前任务不能走 cancel_task"
        );
        assert_eq!(queue.current_task_id(), Some(host.task_id.clone()));
    }

    #[test]
    fn snapshot_orders_ready_then_generating_then_queued() {
        let queue = ReplyQueue::default();
        let queued = queue.enqueue(chat("u1"), BASE).task;
        let ready_a = queue.enqueue(ready_host("A"), BASE + 1).task;
        let ready_b = queue.enqueue(ready_host("B"), BASE + 2).task;
        let generating = queue
            .enqueue(new_task(TaskSource::Gift, "u9", None), BASE + 3)
            .task;
        queue.next_for_generation(BASE + 4);
        let snapshot = queue.snapshot(BASE + 5);
        let ids: Vec<&str> = snapshot
            .waiting
            .iter()
            .map(|task| task.task_id.as_str())
            .collect();
        assert_eq!(
            ids,
            vec![
                ready_a.task_id.as_str(),
                ready_b.task_id.as_str(),
                generating.task_id.as_str(),
                queued.task_id.as_str(),
            ]
        );
    }

    #[test]
    fn history_is_bounded() {
        let settings = ReplyQueueSettings {
            log_len: 5,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        for index in 0..8 {
            let task = queue
                .enqueue(ready_host(&format!("T{index}")), BASE + index)
                .task;
            queue.claim_next_ready(BASE + index + 1);
            queue.stop_current("test".to_owned(), BASE + index + 2);
            assert!(!task.task_id.is_empty());
        }
        assert_eq!(log(&queue).len(), 5);
        assert!(log(&queue).first().unwrap().line.contains("T7"), "最新在前");
    }

    #[test]
    fn call_budget_limits_and_drops() {
        let settings = ReplyQueueSettings {
            session_call_budget: 2,
            ..ReplyQueueSettings::default()
        };
        let queue = ReplyQueue::new(settings);
        assert!(queue.try_consume_call_budget());
        assert!(queue.try_consume_call_budget());
        assert!(!queue.try_consume_call_budget());
        let task = queue.enqueue(chat("u1"), BASE).task;
        let dropped = queue
            .drop_for_budget(&task.task_id, BASE + 1)
            .expect("dropped");
        assert_eq!(dropped.status, TaskStatus::Dropped);
        assert_eq!(
            dropped.disposition.as_ref().unwrap().reason,
            DropReason::BudgetExceeded
        );
    }

    #[test]
    fn host_task_has_no_expiry() {
        let queue = ReplyQueue::default();
        let host = queue.enqueue(ready_host("主播"), BASE).task;
        assert!(host.not_after.is_none());
        let late_claim = queue.claim_next_ready(BASE + 86_400_000);
        assert!(late_claim.is_some());
    }

    #[test]
    fn ack_for_non_current_task_is_ignored() {
        let queue = ReplyQueue::default();
        let waiting = queue.enqueue(chat("u1"), BASE).task;
        assert!(
            queue
                .ack_output(
                    &waiting.task_id,
                    OutputKind::Tts,
                    OutputStatus::Ok,
                    String::new(),
                    BASE + 1,
                )
                .is_none(),
            "非当前任务的回执必须被忽略"
        );
    }

    #[test]
    fn settings_update_takes_effect() {
        let queue = ReplyQueue::default();
        queue.update_settings(ReplyQueueSettings {
            capacity: 1,
            merge_same_user_chat: false,
            ..ReplyQueueSettings::default()
        });
        queue.enqueue(ready_host("A"), BASE);
        let b = queue.enqueue(ready_host("B"), BASE + 1).task;
        assert_eq!(b.status, TaskStatus::Dropped);
    }

    impl QueueTask {
        fn accepted_status_queued(&self) -> bool {
            self.status == TaskStatus::Queued
        }
    }

    #[test]
    fn today_counters_increment_and_empty_policy_is_terminal() {
        let queue = ReplyQueue::default();
        let mut task = ready_host("无输出");
        task.output_policy = OutputPolicy {
            public_screen: false,
            subtitle: false,
            tts: false,
            avatar: false,
        };
        let accepted = queue.enqueue(task, BASE);
        assert!(accepted.accepted);
        let claimed = queue.claim_next_ready(BASE + 1).expect("claimed");
        let finished = queue
            .begin_dispatch(&claimed.task_id, Vec::new(), BASE + 2)
            .expect("empty output policy must finalize immediately");
        assert_eq!(finished.status, TaskStatus::Completed);

        let drop_task = ready_host("停播丢弃");
        let _ = queue.enqueue(drop_task, BASE + 3);
        queue.mark_live_ended(BASE + 4);

        let snap = queue.snapshot(BASE + 5);
        assert_eq!(snap.today_completed, 1);
        assert_eq!(snap.today_dropped, 1);
    }
}
