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
    GenerationOutput, OutputKind, OutputRecord, OutputStatus, QueueTask, ReplyQueue, TaskStatus,
};

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

/// 阶段一纯文本生成器；阶段二替换为结构化 JSON 契约（见技术方案 9）。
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
    /// 组装生成 Prompt：system = 人设 + 场景 aiPrompt + 输出契约；user = 私历史 + 公共流水 + 任务事实。
    fn build_prompt(&self, task: &QueueTask) -> (String, String);
    /// 正文被任务采纳后写入 (roomId,userId) 私历史与公共流水；聚合/主播/失败任务不写。
    fn on_generation_adopted(&self, task: &QueueTask, text: &str);
    /// 公共流水中其他观众昵称（称呼归属校验用，不得出现在正文里）。
    fn other_audience_names(&self, task: &QueueTask) -> Vec<String>;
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
}

pub struct Interaction {
    pub queue: Arc<ReplyQueue>,
    io: Arc<dyn InteractionIO>,
    generator: Arc<dyn TextGenerator>,
    generation_notify: Notify,
    dispatch_notify: Notify,
    /// bridge ticket id → taskId（公屏回执在 Rust 内映射回任务）。
    pending_tickets: Mutex<HashMap<String, String>>,
    /// 前端同步的演唱等阻塞状态（set_interaction_output_blocked 命令写入）。
    output_blocked: AtomicBool,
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
            output_blocked: AtomicBool::new(false),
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
        let finished = self
            .queue
            .ack_output(task_id, output, status, detail, now_ms());
        if let Some(task) = &finished {
            self.io.on_task_finished(task);
        }
        self.io
            .emit("reply-queue-changed", json!({ "taskId": task_id }));
        self.kick_dispatch();
        finished
    }

    /// 归属校验：默认禁止显式 @；公共流水里其他观众的名字不得出现在正文。
    /// 返回 Err 时按配置重试一次。
    fn attribution_error(&self, task: &QueueTask, text: &str) -> Option<String> {
        if text.contains('@') {
            return Some("正文包含显式 @，归属校验失败".to_owned());
        }
        let others = self.io.other_audience_names(task);
        for name in others {
            if !name.trim().is_empty() && text.contains(name.trim()) {
                return Some(format!(
                    "正文点了公共流水中其他观众「{name}」，归属校验失败"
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
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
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
            let mut result: Result<GenerationOutput, String> = Err(String::new());
            for attempt in 0..2 {
                let (system, user) = self.io.build_prompt(&task);
                let system = if attempt > 0 {
                    format!(
                        "{system}\n再次强调：只回复当前指定观众，禁止 @ 任何人，禁止点名公共上下文中的其他观众。"
                    )
                } else {
                    system
                };
                let generated = self.generator.generate(&task, system, user).await;
                match generated {
                    Ok(output) => {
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
                self.io.on_task_finished(&finished);
                self.io
                    .emit("reply-queue-changed", json!({ "taskId": finished.task_id }));
                continue;
            }
            if self.is_output_blocked() || !self.io.assistant_enabled() {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                }
                continue;
            }
            let Some(task) = self.queue.claim_next_ready(now) else {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                }
                continue;
            };
            let Some(text) = task.text.clone() else {
                // 无正文的任务不应到达就绪队列；防御性收尾，避免卡死分发者。
                self.queue
                    .stop_current("就绪任务缺少正文".to_owned(), now_ms());
                self.io
                    .emit("reply-queue-changed", json!({ "taskId": task.task_id }));
                continue;
            };
            self.begin_outputs(&task, &text);
            // 等待当前任务所有输出收敛（回执驱动 + 500ms 轮询兜底）。
            loop {
                tokio::select! {
                    _ = self.dispatch_notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                }
                if let Some(finished) = self.queue.sweep_output_timeouts(now_ms()) {
                    self.io.on_task_finished(&finished);
                    self.io
                        .emit("reply-queue-changed", json!({ "taskId": finished.task_id }));
                }
                if self.queue.current_task_id().as_deref() != Some(task.task_id.as_str()) {
                    break;
                }
            }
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
        if policy.avatar {
            records.push(pending(OutputKind::Avatar, now));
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
                    match self.io.enqueue_public(task, text) {
                        Ok(ticket) => {
                            self.pending_tickets
                                .lock()
                                .expect("pending tickets lock poisoned")
                                .insert(ticket.clone(), task.task_id.clone());
                        }
                        Err(error) => {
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
                    self.io.emit(
                        "assistant-subtitle",
                        json!({ "taskId": task.task_id, "text": text, "source": task.source }),
                    );
                }
                OutputKind::Tts if record.status == OutputStatus::Pending => {
                    self.io.emit(
                        "assistant-tts",
                        json!({ "taskId": task.task_id, "text": text }),
                    );
                }
                OutputKind::Avatar if record.status == OutputStatus::Pending => {
                    self.io.emit(
                        "assistant-performance",
                        json!({
                            "taskId": task.task_id,
                            "source": task.source,
                            "sceneId": task.scene_id,
                            "performance": task.performance,
                        }),
                    );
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
    }

    impl FakeIO {
        fn new(queue: Arc<ReplyQueue>) -> Self {
            Self {
                queue,
                events: Mutex::new(Vec::new()),
                adopted: Mutex::new(Vec::new()),
                hold_tts: AtomicBool::new(false),
                public_fail: AtomicBool::new(false),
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
        fn build_prompt(&self, _task: &QueueTask) -> (String, String) {
            ("system".to_owned(), "user".to_owned())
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
                Ok(GenerationOutput { text, tokens: 7 })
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
        let host = queue.enqueue(host_task("主播插话"), base_now() + 1).task;
        interaction.kick_dispatch();
        let tts = io
            .wait_for_event("assistant-tts", 3000)
            .expect("host tts emitted while AI pending");
        assert_eq!(tts["text"], "主播插话");
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if snapshot
                    .history
                    .iter()
                    .any(|t| t.task_id == host.task_id && t.status == TaskStatus::Completed)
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
        let chat = queue.enqueue(chat_task("u1"), base_now()).task;
        interaction.kick_generation();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                let task = snapshot
                    .waiting
                    .iter()
                    .chain(snapshot.history.iter())
                    .find(|t| t.task_id == chat.task_id && t.text.is_some());
                if let Some(done) = task {
                    assert_eq!(done.text.as_deref(), Some("换个说法"));
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("retried and ready");
        assert_eq!(generator.calls.load(AtomicOrdering::SeqCst), 2);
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
        let host = queue.enqueue(task, base_now()).task;
        interaction.kick_dispatch();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = queue.snapshot(now_ms());
                if let Some(done) = snapshot.history.iter().find(|t| t.task_id == host.task_id) {
                    assert_eq!(done.status, TaskStatus::Failed);
                    assert!(done
                        .last_error
                        .as_deref()
                        .unwrap_or_default()
                        .contains("公屏发送失败"));
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("failed via public output");
    }
}
