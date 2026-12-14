//! 互动协调器：独立的 generation_worker 与 dispatch_worker。
//!
//! 两个 worker 各自单并发，通过 `ReplyQueue` 状态与 `Notify` 协作：
//! - AI 请求等待期间，主播/系统 Ready 任务仍可分发；
//! - 当前任务播报期间，后续 AI 任务仍可生成。
//!
//! 任何 worker 都不持有同步锁跨 `.await`。
//!
//! 生成器与 IO 均可注入：生产环境由 lib.rs 提供真实实现（AI 接口 +
//! AppHandle 事件），测试用模拟实现验证调度行为。

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Notify;

use crate::reply_queue::{
    ActingBeat, ActingPlan, GenerationOutput, OutputKind, OutputRecord, OutputStatus, Performance,
    QueueTask, ReplyQueue, TaskStatus,
};

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

/// 情绪固定枚举：不同皮肤按本地映射解释，模型只需在此集合内取值。
pub const EMOTIONS: &[&str] = &[
    "neutral",
    "gentle",
    "happy",
    "excited",
    "moved",
    "surprised",
    "calm",
    "shy",
    "pout",
    "apologetic",
    "curious",
];

/// AI 语义表演允许值（与前端 ActingChannel 解耦：AI 只输出语义）。
pub const GAZE_INTENTS: &[&str] = &["audience", "center", "left", "right", "up", "down", "away"];
pub const GESTURE_INTENTS: &[&str] = &[
    "none",
    "nod",
    "doubleNod",
    "shake",
    "tiltLeft",
    "tiltRight",
    "leanIn",
    "excitedBounce",
    "lowerHead",
    "lookThinking",
];
pub const BEAT_ACTIONS: &[&str] = &["nod", "glanceLeft", "glanceRight", "blink", "emphasize"];

/// 组装好的生成请求：system/user 之外，携带输出契约（纯文本或 JSON）与是否只生成表演。
pub struct GenerationRequest {
    pub system: String,
    pub user: String,
    /// true = 要求模型按 text/emotion/expression/motion/intensity JSON 契约输出
    pub json: bool,
    /// true = 只生成表演字段，正文保持入队原文不变（主播「AI 仅匹配表演」）
    pub performance_only: bool,
}

/// 阶段二：生成器返回原始正文（json 模式下为 JSON 文本），由协调器解析校验。
pub trait TextGenerator: Send + Sync {
    fn generate<'a>(
        &'a self,
        task: &'a QueueTask,
        system: String,
        user: String,
    ) -> Pin<Box<dyn Future<Output = Result<GenerationOutput, String>> + Send + 'a>>;
}

/// 协调器对外的副作用接口：Prompt 组装、历史写入、全局开关、事件发送与公屏发送。
/// lib.rs 用真实实现（经 AppHandle 取受管状态），测试用假实现。
pub trait InteractionIO: Send + Sync {
    /// 组装生成请求：system = 人设 + 直播场景 + 场景 aiPrompt + 输出契约；
    /// user = 私历史 + 公共流水 + 任务事实。
    fn build_generation(&self, task: &QueueTask) -> GenerationRequest;
    /// 正文被任务采纳后写入 (roomId,userId) 私历史与公共流水；聚合/主播/失败任务不写。
    fn on_generation_adopted(&self, task: &QueueTask, text: &str);
    /// 公共流水中其他观众昵称（称呼归属校验用，不得出现在正文里）。
    fn other_audience_names(&self, task: &QueueTask) -> Vec<String>;
    /// 表演白名单校验/收敛：过滤不在当前皮肤清单（或允许清单）里的表情动作名，
    /// 收敛情绪与强度；无白名单数据时原样放行（播放层对不存在名称会安全失败）。
    fn validate_performance(&self, task: &QueueTask, performance: Performance) -> Performance;
    /// 全局总开关：false 视同暂停，不开始新输出（任务保持 Ready）。
    fn assistant_enabled(&self) -> bool;
    /// 演练模式：公屏路 Skipped，其余路照常。
    fn rehearsal(&self) -> bool;
    /// 演唱等输出阻塞状态（前端经 set_interaction_output_blocked 同步）。
    fn output_blocked(&self) -> bool;
    /// 公屏发送：进入 bridge 队列，返回 ticket id。
    fn enqueue_public(&self, task: &QueueTask, text: &str) -> Result<String, String>;
    /// 发送 Tauri 事件（assistant-tts / assistant-subtitle / assistant-performance /
    /// reply-queue-changed / assistant-output-stop 等）。
    fn emit(&self, event: &str, payload: Value);
    /// 任务到达终态后的收尾（写回运行统计等）。
    fn on_task_finished(&self, task: &QueueTask);
    /// 任务开始调用 LLM 生成前通知（用于触发倾听/思考预表现）。
    fn on_generating_started(&self, _task: &QueueTask) {}
    /// 当前激活陪伴风格的 TTS 音色覆盖（None = 跟随全局设置）。
    fn tts_voice(&self) -> Option<String> {
        None
    }
    /// 当前模型自定义情绪标识/显示名（除内置 EMOTIONS 外额外允许解析的情绪值）。
    fn custom_emotions(&self) -> Vec<String> {
        Vec::new()
    }
}

/// 表演仲裁：相同动作/表情短冷却，避免复读式表演。
/// 覆盖与打断由前端播放层（FORCE 语义）处理；演唱期间整体分发已被阻塞。
const PERFORMANCE_COOLDOWN_MS: i64 = 8_000;

#[derive(Default)]
struct PerformanceArbiter {
    last_motion: Option<(String, i64)>,
    last_expression: Option<(String, i64)>,
    last_gesture: Option<(String, i64)>,
    last_dance: Option<(String, i64)>,
}

impl PerformanceArbiter {
    /// 冷却过滤：冷却期内的相同动作/表情/舞蹈/语义动作被剔除。
    fn filter(&self, performance: &Performance, now: i64) -> Performance {
        let motion = performance.motion.clone().filter(|name| {
            self.last_motion
                .as_ref()
                .is_none_or(|(last, at)| last != name || now - at >= PERFORMANCE_COOLDOWN_MS)
        });
        let expression = performance.expression.clone().filter(|name| {
            self.last_expression
                .as_ref()
                .is_none_or(|(last, at)| last != name || now - at >= PERFORMANCE_COOLDOWN_MS)
        });
        let dance = performance.dance.clone().filter(|name| {
            self.last_dance
                .as_ref()
                .is_none_or(|(last, at)| last != name || now - at >= PERFORMANCE_COOLDOWN_MS)
        });
        let acting = performance.acting.clone().map(|mut plan| {
            if self.last_gesture.as_ref().is_some_and(|(last, at)| {
                last == &plan.gesture && now - at < PERFORMANCE_COOLDOWN_MS
            }) && !plan.gesture.is_empty()
                && plan.gesture != "none"
            {
                plan.gesture = "none".to_owned();
            }
            plan
        });
        Performance {
            motion,
            expression,
            dance,
            acting,
            ..performance.clone()
        }
    }

    fn note_played(&mut self, performance: &Performance, now: i64) {
        if let Some(name) = &performance.motion {
            self.last_motion = Some((name.clone(), now));
        }
        if let Some(name) = &performance.expression {
            self.last_expression = Some((name.clone(), now));
        }
        if let Some(name) = &performance.dance {
            self.last_dance = Some((name.clone(), now));
        }
        if let Some(plan) = &performance.acting {
            if !plan.gesture.is_empty() && plan.gesture != "none" {
                self.last_gesture = Some((plan.gesture.clone(), now));
            }
        }
    }
}

/// 解析模型的原始输出（支持自定义情绪扩展）。
/// - 纯文本模式：正文即原文；
/// - JSON 契约模式：解析 text/emotion/expression/motion/intensity；解析失败但正文可
///   靠提取时只保留正文（表演为空）；结构与容错规则见技术方案 4.1/9。
pub fn parse_generation_with_emotions(
    raw: &str,
    tokens: u64,
    json_mode: bool,
    extra_emotions: &[String],
) -> GenerationOutput {
    if !json_mode {
        return GenerationOutput {
            text: raw.to_owned(),
            tokens,
            performance: None,
            translation: None,
        };
    }
    match parse_json_contract(raw, extra_emotions) {
        Some((text, translation, performance)) => GenerationOutput {
            text,
            tokens,
            performance: Some(performance),
            translation,
        },
        None => GenerationOutput {
            text: salvage_generation_text(raw).unwrap_or_else(|| raw.trim().to_owned()),
            tokens,
            performance: None,
            translation: None,
        },
    }
}

/// 解析模型的原始输出。
pub fn parse_generation(raw: &str, tokens: u64, json_mode: bool) -> GenerationOutput {
    parse_generation_with_emotions(raw, tokens, json_mode, &[])
}

fn salvage_generation_text(raw: &str) -> Option<String> {
    let key_end = raw.find("\"text\"")? + "\"text\"".len();
    let colon = raw[key_end..].find(':')? + key_end;
    let value_start =
        raw[colon + 1..].find(|character: char| !character.is_whitespace())? + colon + 1;
    if !raw[value_start..].starts_with('"') {
        return None;
    }
    let bytes = raw.as_bytes();
    let mut escaped = false;
    for index in value_start + 1..bytes.len() {
        if escaped {
            escaped = false;
            continue;
        }
        match bytes[index] {
            b'\\' => escaped = true,
            b'"' => {
                let text = serde_json::from_str::<String>(&raw[value_start..=index])
                    .unwrap_or_else(|_| raw[value_start + 1..index].to_owned());
                return Some(text.trim().to_owned());
            }
            _ => {}
        }
    }
    let truncated = raw[value_start + 1..].trim();
    if truncated.is_empty() {
        None
    } else {
        Some(truncated.to_owned())
    }
}

fn parse_json_contract(
    raw: &str,
    extra_emotions: &[String],
) -> Option<(String, Option<String>, Performance)> {
    let trimmed = raw.trim();
    let body = trimmed
        .strip_prefix("```")
        .map(|inner| {
            let inner = inner.strip_prefix("json").unwrap_or(inner);
            inner.strip_suffix("```").unwrap_or(inner).trim()
        })
        .unwrap_or(trimmed);
    let start = body.find('{')?;
    let end = body.rfind('}')?;
    let value: Value = serde_json::from_str(body.get(start..=end)?).ok()?;
    let text = value
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let emotion = value
        .get("emotion")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let emotion = if EMOTIONS.contains(&emotion.as_str())
        || extra_emotions.iter().any(|item| item == &emotion)
    {
        emotion
    } else {
        "neutral".to_owned()
    };
    let name_of = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
    };
    let intensity = value
        .get("intensity")
        .and_then(Value::as_f64)
        .unwrap_or(0.6)
        .clamp(0.0, 1.0);
    let acting = value.get("acting").and_then(parse_acting_plan);
    let translation = name_of("translation");
    Some((
        text,
        translation,
        Performance {
            emotion,
            expression: name_of("expression"),
            motion: name_of("motion"),
            dance: name_of("dance"),
            intensity,
            acting,
        },
    ))
}

fn parse_acting_plan(value: &Value) -> Option<ActingPlan> {
    let gaze = value
        .get("gaze")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| "audience".to_owned());
    let gaze = if GAZE_INTENTS.contains(&gaze.as_str()) {
        gaze
    } else {
        "audience".to_owned()
    };
    let gesture = value
        .get("gesture")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| "none".to_owned());
    let gesture = if GESTURE_INTENTS.contains(&gesture.as_str()) {
        gesture
    } else {
        "none".to_owned()
    };
    let beats = value
        .get("beats")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let action = item
                        .get("action")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?
                        .to_owned();
                    if !BEAT_ACTIONS.contains(&action.as_str()) {
                        return None;
                    }
                    let at = item
                        .get("at")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or_default()
                        .clamp(0.0, 1.0);
                    let strength = item
                        .get("strength")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.5)
                        .clamp(0.0, 1.0);
                    Some(ActingBeat {
                        at,
                        action,
                        strength,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Some(ActingPlan {
        gaze,
        gesture,
        beats: sanitize_beats(beats),
    })
}

/// 节拍归一化：按时间排序、200ms 内合并（保留更强者）、最多 8 条。
///
/// AI 返回的节拍可能密度过高、时间乱序或出现非有限数，这里统一收敛，
/// 保证渲染侧拿到的计划是有限、有序、可控长度的。
fn sanitize_beats(mut beats: Vec<ActingBeat>) -> Vec<ActingBeat> {
    const MAX_BEATS: usize = 8;
    const MERGE_WINDOW: f64 = 0.2;

    beats.retain(|beat| beat.at.is_finite() && beat.strength.is_finite());
    beats.sort_by(|a, b| a.at.partial_cmp(&b.at).unwrap_or(std::cmp::Ordering::Equal));

    let mut merged: Vec<ActingBeat> = Vec::with_capacity(beats.len().min(MAX_BEATS));
    for beat in beats {
        match merged.last_mut() {
            Some(last) if beat.at - last.at < MERGE_WINDOW => {
                if beat.strength > last.strength {
                    last.strength = beat.strength;
                    last.action = beat.action;
                }
            }
            _ => merged.push(beat),
        }
    }
    merged.truncate(MAX_BEATS);
    merged
}

pub struct Interaction {
    pub queue: Arc<ReplyQueue>,
    io: Arc<dyn InteractionIO>,
    generator: Arc<dyn TextGenerator>,
    generation_notify: Notify,
    dispatch_notify: Notify,
    /// bridge ticket id → taskId（公屏回执在 Rust 内映射回任务）。
    pending_tickets: Mutex<HashMap<String, String>>,
    /// 等待音频开始播放（tts: started）后再下发的表演载荷（taskId -> (payload, enqueued_at_ms)）。
    deferred_performances: Mutex<HashMap<String, (Value, i64)>>,
    /// 已过滤后的本次任务实际表演（Avatar Started 时写入冷却仲裁）。
    active_filtered_performance: Mutex<Option<(String, Performance)>>,
    /// 前端同步的演唱等阻塞状态（set_interaction_output_blocked 命令写入）。
    output_blocked: AtomicBool,
    /// 表演冷却仲裁。
    arbiter: Mutex<PerformanceArbiter>,
}

impl Interaction {
    pub fn new(
        queue: Arc<ReplyQueue>,
        io: Arc<dyn InteractionIO>,
        generator: Arc<dyn TextGenerator>,
    ) -> Arc<Self> {
        Arc::new(Self {
            queue,
            io,
            generator,
            generation_notify: Notify::new(),
            dispatch_notify: Notify::new(),
            pending_tickets: Mutex::new(HashMap::new()),
            deferred_performances: Mutex::new(HashMap::new()),
            active_filtered_performance: Mutex::new(None),
            output_blocked: AtomicBool::new(false),
            arbiter: Mutex::new(PerformanceArbiter::default()),
        })
    }

    /// 启动双 worker；每个 worker 内部单并发。
    pub fn start(self: &Arc<Self>) {
        let generation = Arc::clone(self);
        tauri::async_runtime::spawn(async move { generation.generation_loop().await });
        let dispatch = Arc::clone(self);
        tauri::async_runtime::spawn(async move { dispatch.dispatch_loop().await });
    }

    pub fn kick_generation(&self) {
        self.generation_notify.notify_one();
    }

    pub fn kick_dispatch(&self) {
        self.dispatch_notify.notify_one();
    }

    pub fn set_output_blocked(&self, blocked: bool) {
        self.output_blocked.store(blocked, Ordering::SeqCst);
        if !blocked {
            self.kick_dispatch();
        }
    }

    pub fn is_output_blocked(&self) -> bool {
        self.output_blocked.load(Ordering::SeqCst) || self.io.output_blocked()
    }

    /// 队列状态变更通知（命令侧操作后调用，驱动前端拉取快照）。
    pub fn emit_queue_changed_public(&self) {
        self.io.emit("reply-queue-changed", json!({}));
    }

    /// bridge ticket 回执入口：把公屏发送结果映射回任务。
    pub fn on_ticket_result(&self, ticket_id: &str, ok: bool, detail: String) {
        let task_id = self
            .pending_tickets
            .lock()
            .expect("pending tickets lock poisoned")
            .remove(ticket_id);
        let Some(task_id) = task_id else {
            return;
        };
        let status = if ok {
            OutputStatus::Ok
        } else {
            OutputStatus::Failed
        };
        self.handle_ack(&task_id, OutputKind::Public, status, detail);
    }

    /// 输出回执统一入口：ack 收敛后收尾任务并发变更通知。
    pub fn handle_ack(
        &self,
        task_id: &str,
        output: OutputKind,
        status: OutputStatus,
        detail: String,
    ) -> Option<QueueTask> {
        if output == OutputKind::Tts && status != OutputStatus::Pending {
            let deferred = self
                .deferred_performances
                .lock()
                .expect("deferred performances lock poisoned")
                .remove(task_id);
            if let Some((payload, _)) = deferred {
                self.io.emit("assistant-performance", payload);
            }
        }
        if output == OutputKind::Avatar && status == OutputStatus::Started {
            // 表演实际开演（前端回执）：优先记录冷却过滤后的真实表演，避免未播动作也算进冷却
            let filtered = self
                .active_filtered_performance
                .lock()
                .expect("filtered performance lock poisoned")
                .take()
                .filter(|(id, _)| id == task_id)
                .map(|(_, perf)| perf);
            if let Some(performance) = filtered {
                self.arbiter
                    .lock()
                    .expect("performance arbiter lock poisoned")
                    .note_played(&performance, now_ms());
            } else if let Some(current) = self.queue.current_task() {
                if current.task_id == task_id {
                    if let Some(performance) = &current.performance {
                        self.arbiter
                            .lock()
                            .expect("performance arbiter lock poisoned")
                            .note_played(performance, now_ms());
                    }
                }
            }
        }
        let finished = self
            .queue
            .ack_output(task_id, output, status, detail, now_ms());
        if let Some(task) = &finished {
            self.cleanup_task_tracking(&task.task_id);
            self.io.on_task_finished(task);
        }
        self.io
            .emit("reply-queue-changed", json!({ "taskId": task_id }));
        self.kick_dispatch();
        finished
    }

    fn cleanup_task_tracking(&self, task_id: &str) {
        self.pending_tickets
            .lock()
            .expect("pending tickets lock poisoned")
            .retain(|_, id| id != task_id);
        self.deferred_performances
            .lock()
            .expect("deferred performances lock poisoned")
            .remove(task_id);
        let mut active = self
            .active_filtered_performance
            .lock()
            .expect("filtered performance lock poisoned");
        if active.as_ref().is_some_and(|(id, _)| id == task_id) {
            *active = None;
        }
    }

    /// 归属校验：默认禁止显式 @；公共流水里其他观众的名字不得出现在正文。
    /// 忽略单字昵称与目标观众昵称的子串，避免常见汉字误伤重试。
    fn attribution_error(&self, task: &QueueTask, text: &str) -> Option<String> {
        if text.contains('@') {
            return Some("正文包含显式 @，归属校验失败".to_owned());
        }
        let others = self.io.other_audience_names(task);
        for name in others {
            let trimmed = name.trim();
            if trimmed.chars().count() < 2 {
                continue;
            }
            let is_target_or_substring = task.targets.iter().any(|target| {
                target.user_id == trimmed
                    || target.nickname_snapshot == trimmed
                    || target.nickname_snapshot.contains(trimmed)
            });
            if is_target_or_substring {
                continue;
            }
            if text.contains(trimmed) {
                return Some(format!(
                    "正文点了公共流水中其他观众「{trimmed}」，归属校验失败"
                ));
            }
        }
        None
    }

    async fn generation_loop(self: Arc<Self>) {
        loop {
            let now = now_ms();
            let picked = self.queue.next_for_generation(now);
            let Some(task) = picked else {
                tokio::select! {
                    _ = self.generation_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(120)) => {}
                }
                continue;
            };
            if !self.queue.try_consume_call_budget() {
                if let Some(dropped) = self.queue.drop_for_budget(&task.task_id, now_ms()) {
                    self.io
                        .emit("reply-queue-changed", json!({ "dropped": dropped.task_id }));
                }
                self.kick_dispatch();
                continue;
            }
            self.io.on_generating_started(&task);
            let mut result: Result<GenerationOutput, String> = Err(String::new());
            for attempt in 0..2 {
                let request = self.io.build_generation(&task);
                let system = if attempt > 0 {
                    format!(
                        "{}\n再次强调：只回复当前指定观众，禁止 @ 任何人，禁止点名公共上下文中的其他观众。",
                        request.system
                    )
                } else {
                    request.system
                };
                let generated = self.generator.generate(&task, system, request.user).await;
                match generated {
                    Ok(raw) => {
                        let extra_emotions = self.io.custom_emotions();
                        let mut output = parse_generation_with_emotions(
                            &raw.text,
                            raw.tokens,
                            request.json,
                            &extra_emotions,
                        );
                        if request.performance_only {
                            // 主播「AI 仅匹配表演」：正文保持入队原文，AI 无权修改
                            output.text = task.text.clone().unwrap_or_default();
                        }
                        if output.text.trim().is_empty() && !request.performance_only {
                            if attempt == 0 {
                                result = Err("AI 返回正文为空".to_owned());
                                continue;
                            }
                            result = Err("AI 返回正文为空".to_owned());
                            break;
                        }
                        output.performance = output
                            .performance
                            .map(|performance| self.io.validate_performance(&task, performance))
                            .filter(|performance| !performance.is_empty());
                        if let Some(error) = self.attribution_error(&task, &output.text) {
                            if attempt == 0 {
                                result = Err(error);
                                continue;
                            }
                            result = Err(error);
                            break;
                        }
                        result = Ok(output);
                        break;
                    }
                    Err(error) => {
                        result = Err(error);
                        break;
                    }
                }
            }
            let finished = self
                .queue
                .complete_generation(&task.task_id, result, now_ms());
            if let Some(done) = &finished {
                if done.status == TaskStatus::Ready {
                    self.queue.account_tokens(done.tokens);
                    if let Some(text) = &done.text {
                        // 多人聚合任务与主播任务不写单观众私历史（io 内部按规则判断）。
                        self.io.on_generation_adopted(done, text);
                    }
                }
                self.io
                    .emit("reply-queue-changed", json!({ "taskId": done.task_id }));
            }
            self.kick_dispatch();
        }
    }

    async fn dispatch_loop(self: Arc<Self>) {
        loop {
            let now = now_ms();
            // 输出回执超时扫尾（每轮都跑，给未回执的路记超时失败）。
            if let Some(finished) = self.queue.sweep_output_timeouts(now) {
                self.cleanup_task_tracking(&finished.task_id);
                self.io.on_task_finished(&finished);
                self.io
                    .emit("reply-queue-changed", json!({ "taskId": finished.task_id }));
                continue;
            }
            if self.is_output_blocked() || !self.io.assistant_enabled() {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(120)) => {}
                }
                continue;
            }
            let Some(task) = self.queue.claim_next_ready(now) else {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(120)) => {}
                }
                continue;
            };
            let Some(text) = task.text.clone() else {
                // 无正文的任务不应到达就绪队列；防御性收尾，避免卡死分发者。
                self.queue
                    .stop_current("就绪任务缺少正文".to_owned(), now_ms());
                self.cleanup_task_tracking(&task.task_id);
                self.io
                    .emit("reply-queue-changed", json!({ "taskId": task.task_id }));
                continue;
            };
            self.begin_outputs(&task, &text);
            // 等待当前任务所有输出收敛（回执驱动 + 500ms 轮询兜底）；若 begin_outputs 已立即收尾则无需干等。
            while self.queue.current_task_id().as_deref() == Some(task.task_id.as_str()) {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(120)) => {}
                }
                let tick_now = now_ms();
                // 兜底释放延迟的表演：适配本地 Breeze TTS 首包与长句缓冲耗时，若超过 10s 未回调 started，不阻塞表情与口型表现
                let expired = {
                    let mut deferred = self
                        .deferred_performances
                        .lock()
                        .expect("deferred performances lock poisoned");
                    if deferred
                        .get(&task.task_id)
                        .is_some_and(|(_, at)| tick_now - *at >= 10_000)
                    {
                        deferred.remove(&task.task_id).map(|(payload, _)| payload)
                    } else {
                        None
                    }
                };
                if let Some(payload) = expired {
                    self.io.emit("assistant-performance", payload);
                }
                if let Some(finished) = self.queue.sweep_output_timeouts(tick_now) {
                    self.cleanup_task_tracking(&finished.task_id);
                    self.io.on_task_finished(&finished);
                    self.io
                        .emit("reply-queue-changed", json!({ "taskId": finished.task_id }));
                }
            }
            self.cleanup_task_tracking(&task.task_id);
            self.io
                .emit("reply-queue-changed", json!({ "taskId": task.task_id }));
        }
    }

    /// 任务成为当前任务后按输出策略扇出；演练/模拟保护在此落地为 Skipped 记录。
    fn begin_outputs(&self, task: &QueueTask, text: &str) {
        let now = now_ms();
        let rehearsal = self.io.rehearsal();
        let simulated = task.dispatch_context.simulated;
        let policy = &task.output_policy;
        let mut records: Vec<OutputRecord> = Vec::new();
        if policy.public_screen {
            if rehearsal {
                records.push(skipped(OutputKind::Public, "演练模式，未发送公屏", now));
            } else if simulated {
                records.push(skipped(OutputKind::Public, "模拟事件禁止真实公屏发送", now));
            } else {
                records.push(pending(OutputKind::Public, now));
            }
        }
        if policy.subtitle {
            records.push(pending(OutputKind::Subtitle, now));
        }
        if policy.tts {
            records.push(pending(OutputKind::Tts, now));
        }
        // 表演仲裁：AI 提供了表演时先过冷却过滤；全部被冷却则整路 Skipped 不再下发。
        let mut performance_for_emit: Option<Performance> = task.performance.clone();
        if policy.avatar {
            match &task.performance {
                Some(performance) if !performance.is_empty() => {
                    let filtered = self
                        .arbiter
                        .lock()
                        .expect("performance arbiter lock poisoned")
                        .filter(performance, now);
                    if filtered.is_empty() {
                        records.push(skipped(
                            OutputKind::Avatar,
                            "表演冷却中（相同动作/表情 8 秒内不重复）",
                            now,
                        ));
                        performance_for_emit = None;
                    } else {
                        records.push(pending(OutputKind::Avatar, now));
                        performance_for_emit = Some(filtered);
                    }
                }
                _ => {
                    // AI 未提供表演：仍下发事件（表演为 null），由前端决定
                    // 机械映射回落或保持待机——AI 模式不随机补动作。
                    records.push(pending(OutputKind::Avatar, now));
                }
            }
        }
        let finalized = self.queue.begin_dispatch(&task.task_id, records, now);
        if let Some(done) = &finalized {
            self.io.on_task_finished(done);
            return;
        }
        for record in &self
            .queue
            .snapshot(now)
            .current
            .as_ref()
            .map(|current| current.outputs.clone())
            .unwrap_or_default()
        {
            match record.output {
                OutputKind::Public if record.status == OutputStatus::Pending => {
                    let mut tickets = self
                        .pending_tickets
                        .lock()
                        .expect("pending tickets lock poisoned");
                    match self.io.enqueue_public(task, text) {
                        Ok(ticket) => {
                            tickets.insert(ticket, task.task_id.clone());
                        }
                        Err(error) => {
                            drop(tickets);
                            let finished = self.queue.ack_output(
                                &task.task_id,
                                OutputKind::Public,
                                OutputStatus::Failed,
                                error,
                                now_ms(),
                            );
                            if let Some(done) = finished {
                                self.io.on_task_finished(&done);
                            }
                        }
                    }
                }
                OutputKind::Subtitle if record.status == OutputStatus::Pending => {
                    let tts_pending = self.queue.snapshot(now_ms()).current.is_some_and(|current| {
                        current.task_id == task.task_id
                            && current.outputs.iter().any(|item| {
                                item.output == OutputKind::Tts
                                    && item.status == OutputStatus::Pending
                            })
                    });
                    self.io.emit(
                        "assistant-subtitle",
                        json!({
                            "taskId": task.task_id,
                            "text": text,
                            "translation": task.translation,
                            "source": task.source,
                            "waitForTts": tts_pending
                        }),
                    );
                }
                OutputKind::Tts if record.status == OutputStatus::Pending => {
                    self.io.emit(
                        "assistant-tts",
                        json!({
                            "taskId": task.task_id,
                            "text": text,
                            "voice": self.io.tts_voice(),
                        }),
                    );
                }
                OutputKind::Avatar if record.status == OutputStatus::Pending => {
                    if let Some(filtered) = performance_for_emit.clone() {
                        *self
                            .active_filtered_performance
                            .lock()
                            .expect("filtered performance lock poisoned") =
                            Some((task.task_id.clone(), filtered));
                    }
                    let perf_payload = json!({
                        "taskId": task.task_id,
                        "source": task.source,
                        "sceneId": task.scene_id,
                        "performance": performance_for_emit,
                    });
                    // 当 TTS 已启动发送但尚未回调 `started` 时，暂存表演到音频起播瞬间再下发，
                    // 确保表情与动作跟声音对齐（无 TTS 或 TTS 已同步启动时立即下发）。
                    let tts_still_pending =
                        self.queue
                            .snapshot(now_ms())
                            .current
                            .is_some_and(|current| {
                                current.task_id == task.task_id
                                    && current.outputs.iter().any(|item| {
                                        item.output == OutputKind::Tts
                                            && item.status == OutputStatus::Pending
                                    })
                            });
                    if tts_still_pending {
                        self.deferred_performances
                            .lock()
                            .expect("deferred performances lock poisoned")
                            .insert(task.task_id.clone(), (perf_payload, now_ms()));
                    } else {
                        self.io.emit("assistant-performance", perf_payload);
                    }
                }
                _ => {}
            }
        }
    }
}

fn pending(output: OutputKind, now: i64) -> OutputRecord {
    OutputRecord {
        output,
        status: OutputStatus::Pending,
        detail: String::new(),
        updated_at: now,
    }
}

fn skipped(output: OutputKind, detail: &str, now: i64) -> OutputRecord {
    OutputRecord {
        output,
        status: OutputStatus::Skipped,
        detail: detail.to_owned(),
        updated_at: now,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reply_queue::{
        AudienceTarget, DispatchContextSnapshot, GenerationContextSnapshot, HostInsertMode,
        NewTask, OutputPolicy, TaskPriority, TaskSource,
    };
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

    fn base_now() -> i64 {
        now_ms()
    }

    fn policy_no_public() -> OutputPolicy {
        OutputPolicy {
            public_screen: false,
            subtitle: true,
            tts: true,
            avatar: true,
        }
    }

    fn chat_task(user: &str) -> NewTask {
        NewTask {
            room_id: "room-1".to_owned(),
            event_id: Some(format!("evt-{}", uuid::Uuid::new_v4())),
            dedupe_key: Some(format!("chat-{}", uuid::Uuid::new_v4())),
            scene_id: None,
            source: TaskSource::Chat,
            priority: TaskSource::Chat.default_priority(),
            targets: vec![AudienceTarget {
                user_id: user.to_owned(),
                nickname_snapshot: format!("昵称{user}"),
            }],
            trigger_text: "触发内容".to_owned(),
            dispatch_context: DispatchContextSnapshot {
                tab_id: 1,
                simulated: false,
            },
            generation_context: GenerationContextSnapshot::default(),
            text: None,
            output_policy: policy_no_public(),
            host_insert_mode: None,
        }
    }

    fn host_task(text: &str) -> NewTask {
        let mut task = chat_task("");
        task.source = TaskSource::Host;
        task.priority = TaskPriority::P0;
        task.text = Some(text.to_owned());
        task.dedupe_key = None;
        task.targets = Vec::new();
        task.output_policy = policy_no_public();
        task.host_insert_mode = Some(HostInsertMode::Next);
        task
    }

    /// 假 IO：同步记录事件并模拟前端/bridge 回执；可配置 TTS 挂起与公屏失败。
    struct FakeIO {
        queue: Arc<ReplyQueue>,
        events: Mutex<Vec<(String, Value)>>,
        adopted: Mutex<Vec<(String, String)>>,
        hold_tts: AtomicBool,
        public_fail: AtomicBool,
        json_mode: AtomicBool,
        whitelist: Mutex<Option<(Vec<String>, Vec<String>)>>,
    }

    impl FakeIO {
        fn new(queue: Arc<ReplyQueue>) -> Self {
            Self {
                queue,
                events: Mutex::new(Vec::new()),
                adopted: Mutex::new(Vec::new()),
                hold_tts: AtomicBool::new(false),
                public_fail: AtomicBool::new(false),
                json_mode: AtomicBool::new(false),
                whitelist: Mutex::new(None),
            }
        }

        fn wait_for_event(&self, name: &str, timeout_ms: u64) -> Option<Value> {
            let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
            loop {
                {
                    let events = self.events.lock().expect("events lock");
                    if let Some((_, payload)) = events.iter().find(|(event, _)| event == name) {
                        return Some(payload.clone());
                    }
                }
                if std::time::Instant::now() > deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    impl InteractionIO for FakeIO {
        fn build_generation(&self, task: &QueueTask) -> GenerationRequest {
            GenerationRequest {
                system: "system".to_owned(),
                user: "user".to_owned(),
                json: self.json_mode.load(AtomicOrdering::SeqCst),
                performance_only: task.generation_context.performance_only,
            }
        }

        fn validate_performance(&self, _task: &QueueTask, performance: Performance) -> Performance {
            match self.whitelist.lock().expect("whitelist lock").clone() {
                Some((motions, expressions)) => Performance {
                    motion: performance
                        .motion
                        .filter(|name| motions.iter().any(|allowed| allowed == name)),
                    expression: performance
                        .expression
                        .filter(|name| expressions.iter().any(|allowed| allowed == name)),
                    ..performance
                },
                None => performance,
            }
        }

        fn on_generation_adopted(&self, task: &QueueTask, text: &str) {
            self.adopted
                .lock()
                .expect("adopted lock")
                .push((task.task_id.clone(), text.to_owned()));
        }

        fn other_audience_names(&self, _task: &QueueTask) -> Vec<String> {
            Vec::new()
        }

        fn assistant_enabled(&self) -> bool {
            true
        }

        fn rehearsal(&self) -> bool {
            false
        }

        fn output_blocked(&self) -> bool {
            false
        }

        fn enqueue_public(&self, _task: &QueueTask, _text: &str) -> Result<String, String> {
            if self.public_fail.load(AtomicOrdering::SeqCst) {
                return Err("公屏发送失败".to_owned());
            }
            Ok(format!("ticket-{}", uuid::Uuid::new_v4()))
        }

        fn emit(&self, event: &str, payload: Value) {
            // 模拟前端：tts 立即 started→ok（可挂起），字幕 ok，表演 skipped。
            if event == "assistant-tts" {
                let task_id = payload
                    .get("taskId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                self.queue.ack_output(
                    &task_id,
                    OutputKind::Tts,
                    OutputStatus::Started,
                    String::new(),
                    now_ms(),
                );
                // 挂起模式模拟「正在播报」：started 已回（任务进入 Speaking），
                // 但永远不回 ended，直到外部解除阻塞。
                if !self.hold_tts.load(AtomicOrdering::SeqCst) {
                    self.queue.ack_output(
                        &task_id,
                        OutputKind::Tts,
                        OutputStatus::Ok,
                        "播报完成".to_owned(),
                        now_ms() + 1,
                    );
                }
            }
            if event == "assistant-subtitle" {
                let task_id = payload
                    .get("taskId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                self.queue.ack_output(
                    &task_id,
                    OutputKind::Subtitle,
                    OutputStatus::Ok,
                    "已展示".to_owned(),
                    now_ms(),
                );
            }
            if event == "assistant-performance" {
                let task_id = payload
                    .get("taskId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                self.queue.ack_output(
                    &task_id,
                    OutputKind::Avatar,
                    OutputStatus::Skipped,
                    "无表演".to_owned(),
                    now_ms(),
                );
            }
            self.events
                .lock()
                .expect("events lock")
                .push((event.to_owned(), payload));
        }

        fn on_task_finished(&self, _task: &QueueTask) {}
    }

    /// 可控生成器：可让某次调用永久卡住，按顺序返回预设文本。
    struct FakeGenerator {
        calls: AtomicUsize,
        gate: Mutex<VecDeque<tokio::sync::oneshot::Sender<()>>>,
        texts: Mutex<VecDeque<Result<String, String>>>,
    }

    impl FakeGenerator {
        fn new() -> Self {
            Self {
                calls: AtomicUsize::new(0),
                gate: Mutex::new(VecDeque::new()),
                texts: Mutex::new(VecDeque::new()),
            }
        }

        fn push_text(&self, text: Result<String, String>) {
            self.texts.lock().expect("texts lock").push_back(text);
        }

        /// 下一次 generate 调用会通知返回的 Receiver，然后永久卡住。
        fn hold_next(&self) -> tokio::sync::oneshot::Receiver<()> {
            let (tx, rx) = tokio::sync::oneshot::channel();
            self.gate.lock().expect("gate lock").push_back(tx);
            rx
        }
    }

    impl TextGenerator for FakeGenerator {
        fn generate<'a>(
            &'a self,
            _task: &'a QueueTask,
            _system: String,
            _user: String,
        ) -> Pin<Box<dyn Future<Output = Result<GenerationOutput, String>> + Send + 'a>> {
            Box::pin(async move {
                self.calls.fetch_add(1, AtomicOrdering::SeqCst);
                let gate = self.gate.lock().expect("gate lock").pop_front();
                if let Some(tx) = gate {
                    let _ = tx.send(());
                    std::future::pending::<()>().await;
                }
                let text = self
                    .texts
                    .lock()
                    .expect("texts lock")
                    .pop_front()
                    .unwrap_or_else(|| Ok("默认回复".to_owned()))?;
                Ok(GenerationOutput {
                    text,
                    tokens: 7,
                    performance: None,
                    translation: None,
                })
            })
        }
    }

    fn interaction_fixture(
        hold_tts: bool,
    ) -> (
        Arc<Interaction>,
        Arc<ReplyQueue>,
        Arc<FakeIO>,
        Arc<FakeGenerator>,
    ) {
        let queue = Arc::new(ReplyQueue::default());
        let io = Arc::new(FakeIO::new(Arc::clone(&queue)));
        io.hold_tts.store(hold_tts, AtomicOrdering::SeqCst);
        let generator = Arc::new(FakeGenerator::new());
        let interaction = Interaction::new(
            Arc::clone(&queue),
            Arc::clone(&io) as Arc<dyn InteractionIO>,
            Arc::clone(&generator) as Arc<dyn TextGenerator>,
        );
        (interaction, queue, io, generator)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ready_task_dispatches_while_ai_request_pending() {
        let (interaction, queue, io, generator) = interaction_fixture(false);
        interaction.start();
        let gate = generator.hold_next();
        let chat = queue.enqueue(chat_task("u1"), base_now()).task;
        assert_eq!(chat.status, TaskStatus::Queued);
        interaction.kick_generation();
        let _ = tokio::time::timeout(Duration::from_secs(3), gate)
            .await
            .expect("generation started");
        std::thread::sleep(Duration::from_millis(100));
        // AI 等待期间主播任务入队即分发
        let _host = queue.enqueue(host_task("主播插话"), base_now() + 1).task;
        interaction.kick_dispatch();
        let tts = io
            .wait_for_event("assistant-tts", 3000)
            .expect("host tts emitted while AI pending");
        assert_eq!(tts["text"], "主播插话");
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if snapshot
                    .log
                    .iter()
                    .any(|e| e.kind == "completed" && e.line.contains("主播插话"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("host task completed");
        // 弹幕任务仍在生成中，未因主播任务被误处理
        let snapshot = queue.snapshot(now_ms());
        assert!(snapshot
            .waiting
            .iter()
            .any(|t| t.task_id == chat.task_id && t.status == TaskStatus::Generating));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn generation_continues_while_current_task_speaking() {
        let (interaction, queue, io, generator) = interaction_fixture(true);
        interaction.start();
        let host = queue.enqueue(host_task("长播报"), base_now()).task;
        interaction.kick_dispatch();
        let tts = io
            .wait_for_event("assistant-tts", 3000)
            .expect("tts emitted");
        assert_eq!(
            tts["taskId"],
            serde_json::Value::String(host.task_id.clone())
        );
        // TTS 一直处于播报中（hold_tts），当前任务保持 Speaking
        tokio::time::sleep(Duration::from_millis(200)).await;
        let snapshot = queue.snapshot(now_ms());
        assert_eq!(
            snapshot.current.as_ref().map(|task| task.status),
            Some(TaskStatus::Speaking)
        );
        // 期间新弹幕任务照常生成：AI 回调不直接输出，等当前播完再分发
        let chat = queue.enqueue(chat_task("u2"), base_now() + 1).task;
        generator.push_text(Ok("弹幕回复".to_owned()));
        interaction.kick_generation();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if snapshot
                    .waiting
                    .iter()
                    .any(|t| t.task_id == chat.task_id && t.status == TaskStatus::Ready)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("chat generated while speaking");
        // 播报期间不得开始下一条分发
        assert_eq!(
            queue
                .snapshot(now_ms())
                .current
                .as_ref()
                .map(|task| task.task_id.clone()),
            Some(host.task_id)
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn attribution_failure_retries_once_then_adopts() {
        let (interaction, queue, _io, generator) = interaction_fixture(false);
        interaction.start();
        generator.push_text(Ok("@小明 你好呀".to_owned()));
        generator.push_text(Ok("换个说法".to_owned()));
        let _chat = queue.enqueue(chat_task("u1"), base_now()).task;
        interaction.kick_generation();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if snapshot
                    .log
                    .iter()
                    .any(|e| e.kind == "completed" && e.line.contains("换个说法"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("retried and completed");
        assert_eq!(generator.calls.load(AtomicOrdering::SeqCst), 2);
    }

    #[test]
    fn parse_generation_json_contract_full() {
        let out = parse_generation(
            r#"{"text":"你好呀","emotion":"happy","expression":"微笑","motion":"招手","intensity":1.4}"#,
            5,
            true,
        );
        assert_eq!(out.text, "你好呀");
        let performance = out.performance.expect("性能字段");
        assert_eq!(performance.emotion, "happy");
        assert_eq!(performance.expression.as_deref(), Some("微笑"));
        assert_eq!(performance.motion.as_deref(), Some("招手"));
        assert_eq!(performance.intensity, 1.0, "强度收敛到 0~1");
    }

    #[test]
    fn parse_generation_fenced_json_and_fallbacks() {
        let fenced = parse_generation(
            "```json
{\"text\":\"带围栏\",\"emotion\":\"weird\",\"expression\":\"\",\"motion\":\"\",\"intensity\":0.1}
```",
            1,
            true,
        );
        assert_eq!(fenced.text, "带围栏");
        let performance = fenced.performance.expect("围栏 JSON 仍被解析");
        assert_eq!(performance.emotion, "neutral", "非法情绪回落 neutral");
        assert!(performance.is_empty());

        let malformed = parse_generation(
            r#"{"text":"GTA6 昨天真上线了，我说：\"先冲主线\"","emotion":"gentle",}"#,
            1,
            true,
        );
        assert_eq!(malformed.text, "GTA6 昨天真上线了，我说：\"先冲主线\"");
        assert!(malformed.performance.is_none());

        let truncated = parse_generation(r#"{"text":"这句话被截断了"#, 1, true);
        assert_eq!(truncated.text, "这句话被截断了");

        let bad = parse_generation("这不是 JSON", 1, true);
        assert_eq!(bad.text, "这不是 JSON", "解析失败保留原文");
        assert!(bad.performance.is_none(), "解析失败使用中立表演（空）");

        let plain = parse_generation("纯文本回复", 1, false);
        assert_eq!(plain.text, "纯文本回复");
        assert!(plain.performance.is_none());
    }

    #[test]
    fn parse_generation_with_emotions_accepts_custom_ids_and_rejects_unknown() {
        let extra = vec!["custom-sajiao".to_owned()];
        let out = parse_generation_with_emotions(
            r#"{"text":"好嘛","emotion":"custom-sajiao","expression":"","motion":"","intensity":0.7}"#,
            3,
            true,
            &extra,
        );
        assert_eq!(
            out.performance.expect("custom emotion").emotion,
            "custom-sajiao"
        );
        let fallback = parse_generation_with_emotions(
            r#"{"text":"奇怪","emotion":"weird","expression":"","motion":"","intensity":0.5}"#,
            3,
            true,
            &extra,
        );
        assert_eq!(
            fallback.performance.expect("fallback emotion").emotion,
            "neutral"
        );
    }

    #[test]
    fn arbiter_filters_repeated_performance_within_cooldown() {
        let mut arbiter = PerformanceArbiter::default();
        let base = 1_000_000i64;
        let perf = Performance {
            emotion: "happy".to_owned(),
            expression: Some("微笑".to_owned()),
            motion: Some("招手".to_owned()),
            dance: None,
            intensity: 0.6,
            acting: None,
        };
        let first = arbiter.filter(&perf, base);
        assert!(first.expression.is_some() && first.motion.is_some());
        arbiter.note_played(&perf, base);
        let again = arbiter.filter(&perf, base + 3_000);
        assert!(again.is_empty(), "冷却期内相同动作/表情全部剔除");
        let different = arbiter.filter(
            &Performance {
                motion: Some("点头".to_owned()),
                acting: None,
                ..perf.clone()
            },
            base + 3_000,
        );
        assert!(
            different.motion.is_some() && different.expression.is_none(),
            "不同动作不受冷却限制，相同表情仍被剔除"
        );
        let later = arbiter.filter(&perf, base + PERFORMANCE_COOLDOWN_MS + 1);
        assert!(later.expression.is_some(), "冷却结束后允许复演");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn host_ai_match_preserves_text_and_validates_whitelist() {
        let (interaction, queue, io, generator) = interaction_fixture(false);
        interaction.start();
        // 暂停队列：分发被阻止，Ready 任务留在等待列表，便于稳定断言
        queue.set_paused(true);
        io.json_mode.store(true, AtomicOrdering::SeqCst);
        *io.whitelist.lock().expect("whitelist lock") =
            Some((vec!["招手".to_owned()], vec!["微笑".to_owned()]));
        // ai_match：正文已存在但任务仍需等待表演生成
        let mut new = host_task("主播原文不变");
        new.generation_context.performance_only = true;
        let host = queue.enqueue(new, base_now()).task;
        assert_eq!(host.status, TaskStatus::Queued, "ai_match 等待表演生成");
        generator.push_text(Ok(
            r#"{"expression":"微笑","motion":"不存在的动作","emotion":"happy","intensity":0.8}"#
                .to_owned(),
        ));
        interaction.kick_generation();
        let ready = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if let Some(done) = snapshot
                    .waiting
                    .iter()
                    .find(|t| t.task_id == host.task_id && t.status == TaskStatus::Ready)
                    .cloned()
                {
                    return done;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("ai_match 任务就绪");
        assert_eq!(ready.text.as_deref(), Some("主播原文不变"), "正文不可变");
        let performance = ready.performance.expect("表演已生成");
        assert_eq!(performance.expression.as_deref(), Some("微笑"));
        assert_eq!(
            performance.motion.as_deref(),
            None,
            "白名单之外的动作名必须被剔除"
        );
        // 恢复分发：任务完成即删，只在简易日志留一行
        queue.set_paused(false);
        interaction.kick_dispatch();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if queue
                    .snapshot(now_ms())
                    .log
                    .iter()
                    .any(|e| e.kind == "completed" && e.line.contains("主播原文不变"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("ai_match 任务完成并落日志");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn public_screen_failure_marks_task_failed_not_completed() {
        let (interaction, queue, io, _generator) = interaction_fixture(false);
        io.public_fail.store(true, AtomicOrdering::SeqCst);
        interaction.start();
        let mut task = host_task("要发公屏");
        task.output_policy = OutputPolicy {
            public_screen: true,
            subtitle: false,
            tts: false,
            avatar: false,
        };
        let _host = queue.enqueue(task, base_now()).task;
        interaction.kick_dispatch();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if let Some(entry) = snapshot
                    .log
                    .iter()
                    .find(|e| e.kind == "failed" && e.line.contains("公屏发送失败"))
                {
                    assert!(entry.line.contains("公屏发送失败"));
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("failed via public output");
    }

    fn beat(at: f64, action: &str, strength: f64) -> ActingBeat {
        ActingBeat {
            at,
            action: action.to_owned(),
            strength,
        }
    }

    #[test]
    fn sanitize_beats_sorts_merges_and_caps() {
        // 乱序 + 200ms 内密集 + 超过 8 条
        let raw = vec![
            beat(0.90, "nod", 0.4),
            beat(0.10, "blink", 0.3),
            beat(0.15, "nod", 0.9),
            beat(0.50, "glanceLeft", 0.5),
            beat(0.55, "glanceRight", 0.2),
            beat(0.60, "emphasize", 0.6),
            beat(0.65, "nod", 0.2),
            beat(0.70, "blink", 0.3),
            beat(0.75, "nod", 0.4),
            beat(0.80, "glanceLeft", 0.5),
            beat(0.85, "glanceRight", 0.6),
            beat(0.95, "emphasize", 0.7),
        ];
        let out = sanitize_beats(raw);
        assert!(out.len() <= 8, "节拍最多 8 条，实际 {}", out.len());
        assert!(
            out.windows(2).all(|pair| pair[0].at <= pair[1].at),
            "输出必须按时间升序"
        );
        // 0.10 与 0.15 合并，保留更强者（nod/0.9）
        assert_eq!(out[0].at, 0.10);
        assert_eq!(out[0].action, "nod");
        assert_eq!(out[0].strength, 0.9);
        assert!(out.iter().all(|b| (0.0..=1.0).contains(&b.at)));
    }

    #[test]
    fn parse_acting_plan_guards_beats() {
        let raw = serde_json::json!({
            "gaze": "left",
            "gesture": "nod",
            "beats": [
                { "at": 0.5, "action": "nod", "strength": 0.5 },
                { "at": 0.52, "action": "blink", "strength": 0.8 },
                { "at": 1.6, "action": "nod", "strength": 1.4 },
                { "at": -0.2, "action": "nod", "strength": 0.3 },
                { "at": 0.1, "action": "dance", "strength": 0.5 },
                { "at": 0.2, "action": "nod", "strength": 0.5 },
                { "at": 0.3, "action": "nod", "strength": 0.5 },
                { "at": 0.4, "action": "nod", "strength": 0.5 },
                { "at": 0.6, "action": "nod", "strength": 0.5 },
                { "at": 0.7, "action": "nod", "strength": 0.5 },
                { "at": 0.8, "action": "nod", "strength": 0.5 },
                { "at": 0.9, "action": "nod", "strength": 0.5 }
            ]
        });
        let plan = parse_acting_plan(&raw).expect("acting 可解析");
        assert_eq!(plan.gaze, "left");
        assert_eq!(plan.gesture, "nod");
        assert!(plan.beats.len() <= 8);
        assert!(plan.beats.iter().all(|b| (0.0..=1.0).contains(&b.at)));
        assert!(plan
            .beats
            .iter()
            .all(|b| BEAT_ACTIONS.contains(&b.action.as_str())));
    }

    #[test]
    fn attribution_ignores_single_char_and_target_substrings() {
        struct NamesIO(Vec<String>);
        impl InteractionIO for NamesIO {
            fn build_generation(&self, _task: &QueueTask) -> GenerationRequest {
                unreachable!()
            }
            fn on_generation_adopted(&self, _task: &QueueTask, _text: &str) {}
            fn other_audience_names(&self, _task: &QueueTask) -> Vec<String> {
                self.0.clone()
            }
            fn validate_performance(&self, _task: &QueueTask, p: Performance) -> Performance {
                p
            }
            fn assistant_enabled(&self) -> bool {
                true
            }
            fn rehearsal(&self) -> bool {
                false
            }
            fn output_blocked(&self) -> bool {
                false
            }
            fn enqueue_public(&self, _task: &QueueTask, _text: &str) -> Result<String, String> {
                unreachable!()
            }
            fn emit(&self, _event: &str, _payload: Value) {}
            fn on_task_finished(&self, _task: &QueueTask) {}
        }
        let queue = Arc::new(ReplyQueue::default());
        let io = Arc::new(NamesIO(vec![
            "风".to_owned(),
            "明哥".to_owned(),
            "隔壁老王".to_owned(),
        ]));
        let interaction = Interaction::new(Arc::clone(&queue), io, Arc::new(FakeGenerator::new()));
        let mut task = queue.enqueue(chat_task("u1"), base_now()).task;
        task.targets[0].nickname_snapshot = "大明哥".to_owned();
        // 单字“风”与目标“大明哥”的子串“明哥”均不应误判
        assert!(interaction
            .attribution_error(&task, "晚风很温柔呀，大明哥好")
            .is_none());
        // 真正的非目标多字观众名仍会被拦截
        assert!(interaction
            .attribution_error(&task, "谢谢隔壁老王")
            .is_some());
    }
}
