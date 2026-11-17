mod assistant;
#[cfg(windows)]
mod avatar_frame;
mod bridge;
mod danmaku;
mod domain;
mod engagement;
mod engine;
mod games;
mod interaction;
mod live2d;
mod mock;
mod protocol;
mod reply_queue;
mod songs;
mod storage;
mod tts;

use std::sync::RwLock;

use assistant::{AssistantConfig, AssistantEngine, ReplyPlan};
use bridge::{BridgeInfo, BridgeService};
use domain::{AppSettings, LiveEvent, ProcessResult, TriggerRule};
use engagement::{AudienceEngine, AudienceRecord, WarmupEngine};
use engine::RuleEngine;
use games::{GameEngine, GameSnapshot};
use protocol::AssistantEvent;
use serde::Serialize;
use songs::{SongManager, SongSnapshot};
use storage::Repository;
use tauri::{AppHandle, Emitter, Manager, State};
use tts::{SpeechAudio, TtsService};

struct AppState {
    repository: Repository,
    engine: RuleEngine,
    settings: RwLock<AppSettings>,
    assistant: AssistantEngine,
    warmup: WarmupEngine,
    audience: AudienceEngine,
    songs: SongManager,
    games: GameEngine,
    tts: TtsService,
    live2d_root: live2d::SharedLive2dRoot,
    /// 直连弹幕客户端（软件直连抖音弹幕服务器，无需浏览器插件）
    danmaku: danmaku::DanmakuHandle,
    /// 直连模式匿名设备 ID（持久化，抖音接口用它区分设备）
    danmaku_device_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SendTicket {
    id: String,
    status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantDispatch {
    rule_name: String,
    text: String,
    status: String,
    detail: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantProcessResult {
    records: Vec<AssistantDispatch>,
    token_used: u64,
}

#[tauri::command]
fn list_rules(state: State<'_, AppState>) -> Vec<TriggerRule> {
    state.engine.list()
}

#[tauri::command]
fn save_rule(mut rule: TriggerRule, state: State<'_, AppState>) -> Result<TriggerRule, String> {
    if rule.id.trim().is_empty() {
        rule.id = uuid::Uuid::new_v4().to_string();
    }
    RuleEngine::validate(&rule)?;
    state
        .repository
        .save_rule(&rule)
        .map_err(|error| error.to_string())?;
    state.engine.upsert(rule.clone());
    Ok(rule)
}

#[tauri::command]
fn delete_rule(rule_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .repository
        .delete_rule(&rule_id)
        .map_err(|error| error.to_string())?;
    state.engine.remove(&rule_id);
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone()
}

#[tauri::command]
fn update_settings(settings: AppSettings, state: State<'_, AppState>) -> Result<(), String> {
    settings.validate()?;
    state
        .repository
        .save_settings(&settings)
        .map_err(|error| error.to_string())?;
    *state.settings.write().expect("settings lock poisoned") = settings;
    Ok(())
}

#[tauri::command]
fn simulate_event(
    mut event: LiveEvent,
    state: State<'_, AppState>,
) -> Result<ProcessResult, String> {
    validate_event(&event)?;
    if event.event_id.trim().is_empty() {
        event.event_id = uuid::Uuid::new_v4().to_string();
    }
    if event.ts == 0 {
        event.ts = now_ms();
    }
    let settings = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone();
    if !settings.enabled {
        return Ok(ProcessResult {
            event_id: event.event_id,
            matched_rules: Vec::new(),
            actions: Vec::new(),
        });
    }
    Ok(state.engine.process(&event, &settings.voice))
}

#[tauri::command]
async fn speak_text(text: String, state: State<'_, AppState>) -> Result<SpeechAudio, String> {
    let settings = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone();
    let tts = state.tts.clone();
    tts.synthesize(text, settings).await
}

#[tauri::command]
fn get_assistant_config(state: State<'_, AppState>) -> AssistantConfig {
    state.assistant.config()
}

#[tauri::command]
async fn save_assistant_config(
    mut config: AssistantConfig,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
) -> Result<(), String> {
    bridge.set_room_url(&config.room_url)?;
    // 产品决策：AI 回复「API 配置好后默认允许」，界面不再提供总开关，保存时强制开启
    config.ai_enabled = true;
    state
        .repository
        .save_json_setting(
            "assistant_config",
            &serde_json::to_value(&config).map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
    state.assistant.update_config(config);
    // 弹幕来源或房间变化时同步直连客户端（插件模式则确保直连已停止）
    let config = state.assistant.config();
    if config.danmaku_source == "direct" && !config.room_url.trim().is_empty() {
        state
            .danmaku
            .restart(
                app,
                bridge.inner().clone(),
                config.room_url,
                state.danmaku_device_id.clone(),
            )
            .await;
    } else {
        state.danmaku.stop().await;
    }
    Ok(())
}

#[tauri::command]
fn set_assistant_api_key(key: String, state: State<'_, AppState>) -> Result<(), String> {
    state.assistant.set_api_key(key.clone());
    // 暂无用户系统：API Key 作为本机长期记忆写入本地 SQLite，重启后无需重新配置；
    // 仅本机保存，不随配置导出
    state
        .repository
        .save_json_setting("assistant_api_key", &serde_json::Value::String(key))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn get_assistant_api_key(state: State<'_, AppState>) -> String {
    state.assistant.api_key()
}

/// 按直播场景用 AI 批量生成暖场词（每行一条），供循环播报/发送
#[tauri::command]
async fn generate_warmup_lines(
    scenario: String,
    count: u32,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let count = count.clamp(3, 30) as usize;
    let scenario = scenario.trim();
    if scenario.is_empty() {
        return Err("请先填写直播场景，例如：深夜电台唱歌聊天、游戏实况、带货美妆".to_owned());
    }
    let system = "你是直播间暖场话术写手。根据用户给出的直播场景，生成适合该场景循环播报的暖场弹幕。要求：口语化、亲切自然、能带动互动；每条不超过 20 字；内容互不重复；只输出暖场话本身，每行一条，不要序号、不要引号、不要任何解释。".to_owned();
    let user = format!("直播场景：{scenario}\n\n请生成 {count} 条暖场话，每行一条。");
    // 估算输出长度：每条 20 字 + 换行，再留一部分余量
    let budget = count * 30 + 120;
    let text = state
        .assistant
        .generate_content(system, user, budget)
        .await?;
    let mut seen = std::collections::HashSet::new();
    let mut lines: Vec<String> = Vec::new();
    for raw in text.lines() {
        let line = raw
            .trim()
            .trim_start_matches(|c: char| {
                c.is_ascii_digit() || c == '.' || c == '、' || c == ')' || c == '）'
            })
            .trim()
            .trim_start_matches(['-', '*', '•', '·'])
            .trim();
        if line.is_empty() || line.chars().count() > 40 || !seen.insert(line.to_owned()) {
            continue;
        }
        lines.push(line.to_owned());
        if lines.len() >= count {
            break;
        }
    }
    if lines.is_empty() {
        return Err("AI 没有返回可用的暖场词，请重试".to_owned());
    }
    Ok(lines)
}

#[tauri::command]
fn get_bridge_info(bridge: State<'_, BridgeService>) -> BridgeInfo {
    bridge.info()
}

#[tauri::command]
fn queue_assistant_reply(
    text: String,
    tab_id: i32,
    app: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
) -> Result<SendTicket, String> {
    let settings = app.settings.read().expect("settings lock poisoned").clone();
    if !settings.enabled {
        return Err("全局总开关已关闭，回复未进入队列".to_owned());
    }
    if settings.rehearsal {
        return Ok(SendTicket {
            id: uuid::Uuid::new_v4().to_string(),
            status: "rehearsal".to_owned(),
        });
    }
    let command = bridge.enqueue(tab_id, text)?;
    Ok(SendTicket {
        id: command.id,
        status: "queued".to_owned(),
    })
}

async fn generate_story_node(
    state: &AppState,
    app: &AppHandle,
    choice: &str,
) -> Result<GameSnapshot, String> {
    let current = state.games.snapshot();
    let topic = current.story.topic.clone();
    let prompt = format!(
        "主题：{topic}。当前第 {}/{} 幕。观众选择：{}。请继续一个适合直播间的安全、简短剧情。只输出：旁白|A选项|B选项|C选项|D选项",
        current.story.step,
        current.story.max_steps,
        if choice.is_empty() { "开场" } else { choice }
    );
    let text = state
        .assistant
        .generate_content(
            "你是直播互动剧场编剧。内容必须健康、安全、无政治宗教色情暴力，不剧透其他作品。每项简短，不要解释。".to_owned(),
            prompt,
            500,
        )
        .await?;
    let story = state.games.apply_story_text(&text, now_ms())?;
    let _ = app.emit("assistant-tts", story.narration.clone());
    Ok(state.games.snapshot())
}

#[tauri::command]
async fn start_story(
    topic: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<GameSnapshot, String> {
    state.games.start_story(&topic, now_ms());
    generate_story_node(&state, &app, "").await
}

#[tauri::command]
async fn tick_games(state: State<'_, AppState>, app: AppHandle) -> Result<GameSnapshot, String> {
    state.games.draw_tick(now_ms());
    if let Some(advance) = state.games.story_tick(now_ms()) {
        return generate_story_node(&state, &app, &advance.choice).await;
    }
    Ok(state.games.snapshot())
}

#[tauri::command]
fn start_draw(state: State<'_, AppState>) -> GameSnapshot {
    state.games.start_draw(now_ms(), 5);
    state.games.snapshot()
}

#[tauri::command]
fn stop_games(state: State<'_, AppState>) -> GameSnapshot {
    state.games.stop();
    state.games.snapshot()
}

#[tauri::command]
fn game_snapshot(state: State<'_, AppState>) -> GameSnapshot {
    state.games.snapshot()
}

#[tauri::command]
async fn request_song(
    query: String,
    user_id: String,
    nickname: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<SongSnapshot, String> {
    let mut song = state.songs.search_qq(&query).await?;
    song.requester_id = user_id;
    song.requested_by = nickname;
    let snapshot = state.songs.add_song(song, now_ms())?;
    if snapshot.elapsed_ms == 0 && snapshot.current.is_some() {
        start_song_playback(&app, state.inner(), &snapshot)?;
    }
    Ok(snapshot)
}

#[tauri::command]
async fn song_cover(url: String) -> Result<String, String> {
    songs::fetch_cover(&url).await
}

#[tauri::command]
async fn song_lyrics(songmid: String) -> Result<Vec<songs::LyricLine>, String> {
    songs::fetch_lyrics(&songmid).await
}

#[tauri::command]
fn skip_song(state: State<'_, AppState>, app: AppHandle) -> Result<SongSnapshot, String> {
    let config = state.assistant.config();
    let snapshot = state.songs.skip(now_ms(), true, config.song_min_play_sec)?;
    if snapshot.current.is_some() {
        start_song_playback(&app, state.inner(), &snapshot)?;
    }
    Ok(snapshot)
}

/// 歌曲开始播放的分发：sing 模式发事件交给前端应用内播放（含 Live2D 口型），
/// player 模式拉起本机音乐进程播原唱
fn start_song_playback(
    app: &AppHandle,
    state: &AppState,
    snapshot: &SongSnapshot,
) -> Result<(), String> {
    let Some(current) = &snapshot.current else {
        return Ok(());
    };
    if state.assistant.config().song_mode == "sing" {
        let _ = app.emit(
            "assistant-sing-song",
            serde_json::json!({
                "songmid": current.songmid,
                "title": current.title,
                "artist": current.artist,
                "requestedBy": current.requested_by,
            }),
        );
        return Ok(());
    }
    // player 模式：优先拉起本机 QQ 音乐客户端；拉不起来退回软件内原唱播放
    match state.songs.play_current() {
        Ok(_) => Ok(()),
        Err(reason) => {
            eprintln!("song player unavailable: {reason}; falling back to in-app playback");
            let _ = app.emit(
                "assistant-sing-song",
                serde_json::json!({
                    "songmid": current.songmid,
                    "title": current.title,
                    "artist": current.artist,
                    "requestedBy": current.requested_by,
                    "raw": true,
                    "reason": reason,
                }),
            );
            Ok(())
        }
    }
}

/// 检查演唱引擎连通性（Applio/RVC 适配层 /control/model/change/info），返回可用说话人列表
#[tauri::command]
async fn check_sing_engine(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let config = state.assistant.config();
    let base = config.svc_base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请先填写演唱引擎地址".to_owned());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(format!("{base}/control/model/change/info"))
        .send()
        .await
        .map_err(|error| format!("无法连接演唱引擎：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("演唱引擎返回 {}", response.status()));
    }
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("演唱引擎响应无效：{error}"))?;
    let speakers = data
        .pointer("/names")
        .and_then(serde_json::Value::as_array)
        .or_else(|| {
            data.pointer("/spk_list")
                .and_then(serde_json::Value::as_array)
        })
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(serde_json::json!({ "ok": true, "speakers": speakers }))
}

/// 准备指定歌曲的演唱音频（解析试听地址下载，配置 SVC 后做音色转换），结果进缓存
#[tauri::command]
async fn prepare_sing_audio(
    songmid: String,
    raw: Option<bool>,
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
) -> Result<songs::SingAudio, String> {
    let snapshot = state.songs.snapshot(now_ms());
    let song = snapshot
        .current
        .iter()
        .chain(snapshot.queue.iter())
        .find(|song| song.songmid == songmid)
        .cloned()
        .ok_or_else(|| "点歌队列中找不到这首歌".to_owned())?;
    let config = state.assistant.config();
    let svc = songs::SingConfig {
        base_url: if raw.unwrap_or(false) {
            String::new()
        } else {
            config.svc_base_url
        },
        spk: config.svc_spk,
        pitch: config.svc_pitch,
    };
    songs::prepare_sing(&song, &svc, &bridge.sing_root()).await
}

#[tauri::command]
fn song_snapshot(state: State<'_, AppState>) -> SongSnapshot {
    state.songs.snapshot(now_ms())
}

#[tauri::command]
fn list_audience(state: State<'_, AppState>) -> Vec<AudienceRecord> {
    state.audience.list()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudiencePage {
    total: usize,
    items: Vec<AudienceRecord>,
}

/// 观众表格分页查询：先按昵称过滤、再整体排序，最后切片分页（数据从后端排完再取）
#[tauri::command]
fn list_audience_page(
    state: State<'_, AppState>,
    search: String,
    sort_by: String,
    sort_order: String,
    page: u32,
    page_size: u32,
) -> AudiencePage {
    let keyword = search.trim().to_lowercase();
    let mut rows = state.audience.list();
    if !keyword.is_empty() {
        rows.retain(|record| record.nickname.to_lowercase().contains(&keyword));
    }
    match sort_by.as_str() {
        "level" => rows.sort_by_key(|record| record.level),
        "points" => rows.sort_by_key(|record| record.points),
        "streak" => rows.sort_by_key(|record| record.streak),
        _ => {}
    }
    if sort_order == "descending" {
        rows.reverse();
    }
    let total = rows.len();
    let page = page.max(1) as usize;
    let size = page_size.clamp(1, 100) as usize;
    let start = (page - 1).saturating_mul(size).min(total);
    let items = rows.into_iter().skip(start).take(size).collect();
    AudiencePage { total, items }
}

fn persist_audience(state: &AppState) -> Result<(), String> {
    let audience: std::collections::HashMap<_, _> = state
        .audience
        .list()
        .into_iter()
        .map(|record| (record.user_id.clone(), record))
        .collect();
    state
        .repository
        .save_json_setting(
            "assistant_audience",
            &serde_json::to_value(audience).map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn remove_audience(user_ids: Vec<String>, state: State<'_, AppState>) -> Result<usize, String> {
    let removed = state.audience.remove(&user_ids);
    persist_audience(&state)?;
    Ok(removed)
}

#[tauri::command]
fn clear_audience(state: State<'_, AppState>) -> Result<(), String> {
    state.audience.clear();
    persist_audience(&state)
}

#[tauri::command]
async fn tick_assistant(
    online: u64,
    tab_id: i32,
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
    app: AppHandle,
) -> Result<AssistantProcessResult, String> {
    if state.songs.tick(now_ms()) {
        start_song_playback(&app, state.inner(), &state.songs.snapshot(now_ms()))?;
    }
    let config = state.assistant.config();
    let settings = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone();
    // 进场批量欢迎：攒批窗口到期后合并成一条触发（独立于暖场，助理启用时始终执行）
    let mut flush_records: Vec<AssistantDispatch> = Vec::new();
    if settings.enabled {
        let mechanical_voice_only = !config.mechanical_enabled && config.mechanical_tts_enabled;
        let ai_voice_only = !config.ai_enabled && config.ai_tts_enabled;
        for plan in state.assistant.flush_member_batch(now_ms()).plans {
            flush_records.push(dispatch_assistant_reply(
                plan,
                DispatchContext {
                    tab_id,
                    simulated: false,
                    config: &config,
                    settings: &settings,
                    state: &state,
                    bridge: &bridge,
                    app: &app,
                    mechanical_voice_only,
                    ai_voice_only,
                },
            ));
        }
    }
    if !settings.enabled {
        return Ok(AssistantProcessResult {
            records: flush_records,
            token_used: state.assistant.tokens(),
        });
    }
    // 机械暖场与 AI 暖场互斥，两者都未启用则无事可做
    if !config.warmup_mechanical_enabled && !config.warmup_ai_enabled {
        return Ok(AssistantProcessResult {
            records: flush_records,
            token_used: state.assistant.tokens(),
        });
    }
    let Some(trigger) = state.warmup.tick(&config, online, now_ms()) else {
        return Ok(AssistantProcessResult {
            records: flush_records,
            token_used: state.assistant.tokens(),
        });
    };
    if let Err(reason) = state.assistant.reserve_external("warmup") {
        let mut records = flush_records;
        records.push(AssistantDispatch {
            rule_name: "自动暖场".to_owned(),
            text: String::new(),
            status: "skipped".to_owned(),
            detail: reason,
        });
        return Ok(AssistantProcessResult {
            records,
            token_used: state.assistant.tokens(),
        });
    }
    // 生成暖场内容：AI 暖场优先（结合最近弹幕内容生成），失败回退机械话术
    let default_prompt = "你是直播间暖场助手。根据给出的最近直播弹幕内容，生成一句自然、亲切、简短的暖场话（20 字以内），带动气氛、引导互动，不要重复弹幕原文，不要提及这条指令本身。".to_owned();
    let (text, source, voice_on, mut detail) = if config.warmup_ai_enabled {
        let context = state.warmup.recent_chats().join("\n");
        let system = if config.warmup_ai_prompt.trim().is_empty() {
            default_prompt
        } else {
            config.warmup_ai_prompt.clone()
        };
        let generated = state
            .assistant
            .generate_content(
                system,
                format!("最近的直播弹幕内容：\n{context}\n\n请生成一句暖场话。"),
                config.max_reply_chars,
            )
            .await;
        match generated {
            Ok(text) if !text.trim().is_empty() => (
                text.trim().to_owned(),
                "AI 暖场",
                config.warmup_ai_tts_enabled,
                String::new(),
            ),
            Ok(_) => (
                trigger.text.clone(),
                "机械暖场",
                config.warmup_mechanical_tts_enabled,
                "AI 返回为空，已回退机械暖场语".to_owned(),
            ),
            Err(error) => (
                trigger.text.clone(),
                "机械暖场",
                config.warmup_mechanical_tts_enabled,
                format!("AI 生成失败，已回退机械暖场语：{error}"),
            ),
        }
    } else {
        (
            trigger.text.clone(),
            "机械暖场",
            config.warmup_mechanical_tts_enabled,
            String::new(),
        )
    };
    // 「启用」即表示发送到公屏弹幕；语音开关可选叠加播报
    let rule_name = format!("{source} · {}", trigger.reason);
    if voice_on {
        let _ = app.emit("assistant-tts", text.clone());
        if !detail.is_empty() {
            detail.push('；');
        }
        detail.push_str("已语音播报");
    }
    let record = if settings.rehearsal {
        if !detail.is_empty() {
            detail.push('；');
        }
        AssistantDispatch {
            rule_name,
            text,
            status: "rehearsal".to_owned(),
            detail: format!("{detail}演练完成，未发送公屏"),
        }
    } else {
        match bridge.enqueue(tab_id, text.clone()) {
            Ok(command) => {
                state.assistant.note_sent(&text, now_ms());
                if !detail.is_empty() {
                    detail.push('；');
                }
                AssistantDispatch {
                    rule_name,
                    text,
                    status: "queued".to_owned(),
                    detail: format!("{detail}已进入发送队列：{}", command.id),
                }
            }
            Err(error) => AssistantDispatch {
                rule_name,
                text,
                status: "error".to_owned(),
                detail: error,
            },
        }
    };
    let mut records = flush_records;
    records.push(record);
    Ok(AssistantProcessResult {
        records,
        token_used: state.assistant.tokens(),
    })
}

#[tauri::command]
async fn test_assistant_ai(state: State<'_, AppState>) -> Result<AssistantProcessResult, String> {
    let event = AssistantEvent {
        id: uuid::Uuid::new_v4().to_string(),
        event_type: protocol::AssistantEventType::Chat,
        method: "LocalTest".to_owned(),
        ts: now_ms(),
        room_id: "local".to_owned(),
        user: Some(protocol::AssistantUser {
            id: "local-user".to_owned(),
            nickname: "测试观众".to_owned(),
            avatar: String::new(),
            level: 0,
            follow_status: 0,
            fans_club: None,
        }),
        content: Some("你好，请用一句话介绍你自己。".to_owned()),
        can_reply: true,
        gift: None,
        member: None,
        like: None,
        stats: None,
        control_status: None,
    };
    let (plan, _) = state.assistant.reply_with_ai(&event).await?;
    Ok(AssistantProcessResult {
        records: vec![AssistantDispatch {
            rule_name: "AI 测试".to_owned(),
            text: plan.text,
            status: "test".to_owned(),
            detail: "真实接口调用成功，未发送公屏".to_owned(),
        }],
        token_used: state.assistant.tokens(),
    })
}

#[tauri::command]
async fn process_assistant_event(
    event: AssistantEvent,
    tab_id: i32,
    simulated: bool,
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
    app: AppHandle,
) -> Result<AssistantProcessResult, String> {
    if !state.assistant.accept_event(&event) || (!simulated && now_ms() - event.ts > 20_000) {
        return Ok(AssistantProcessResult {
            records: Vec::new(),
            token_used: state.assistant.tokens(),
        });
    }
    state.warmup.on_event(&event, now_ms());
    let settings = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone();
    let config = state.assistant.config();
    let mechanical_voice_only = !config.mechanical_enabled && config.mechanical_tts_enabled;
    let ai_voice_only = !config.ai_enabled && config.ai_tts_enabled;
    let mut early_records: Vec<AssistantDispatch> = Vec::new();
    if let Some(update) = state.audience.record_event(&event, now_ms()) {
        let audience: std::collections::HashMap<_, _> = state
            .audience
            .list()
            .into_iter()
            .map(|record| (record.user_id.clone(), record))
            .collect();
        state
            .repository
            .save_json_setting(
                "assistant_audience",
                &serde_json::to_value(audience).map_err(|error| error.to_string())?,
            )
            .map_err(|error| error.to_string())?;
        if update.level_up && settings.enabled && config.mechanical_enabled {
            let nickname = protocol::tts_nickname(&update.record.nickname);
            let nickname: String = nickname.chars().take(12).collect();
            let planned = state.assistant.plan_level_up(
                &update.record.user_id,
                &nickname,
                update.record.level,
                &event.id,
                now_ms(),
            );
            for plan in planned.plans {
                early_records.push(dispatch_assistant_reply(
                    plan,
                    DispatchContext {
                        tab_id,
                        simulated,
                        config: &config,
                        settings: &settings,
                        state: &state,
                        bridge: &bridge,
                        app: &app,
                        mechanical_voice_only,
                        ai_voice_only,
                    },
                ));
            }
        }
    }
    if !settings.enabled {
        return Ok(AssistantProcessResult {
            records: early_records,
            token_used: state.assistant.tokens(),
        });
    }
    if state.assistant.should_read_chat(&event, now_ms()) {
        if let Some(content) = &event.content {
            let content = protocol::tts_content(content);
            if !content.is_empty() {
                let nickname = event
                    .user
                    .as_ref()
                    .map(|user| protocol::tts_nickname(&user.nickname))
                    .filter(|nickname| !nickname.is_empty())
                    .unwrap_or_else(|| "这位观众".to_owned());
                let _ = app.emit("assistant-tts", format!("{nickname} 说，{content}"));
            }
        }
    }
    if let Some(outcome) = state.games.handle_chat(&event, now_ms()) {
        if !outcome.text.is_empty() {
            let _ = app.emit("assistant-tts", outcome.text.clone());
        }
        if outcome.kind == "story-start" {
            if let Err(error) = generate_story_node(&state, &app, "").await {
                return Ok(AssistantProcessResult {
                    records: vec![AssistantDispatch {
                        rule_name: "互动剧场".to_owned(),
                        text: String::new(),
                        status: "error".to_owned(),
                        detail: error,
                    }],
                    token_used: state.assistant.tokens(),
                });
            }
        }
        return Ok(AssistantProcessResult {
            records: vec![AssistantDispatch {
                rule_name: "互动玩法".to_owned(),
                text: outcome.text,
                status: outcome.kind,
                detail: "游戏状态已由 Rust 更新".to_owned(),
            }],
            token_used: state.assistant.tokens(),
        });
    }
    if !config.ai_enabled
        && !config.mechanical_enabled
        && !mechanical_voice_only
        && !ai_voice_only
        && !config.song_enabled
        && !simulated
    {
        return Ok(AssistantProcessResult {
            records: Vec::new(),
            token_used: state.assistant.tokens(),
        });
    }

    let mut plans = Vec::new();
    let mut records = Vec::new();
    if config.mechanical_enabled {
        if let Some(memory) = state.audience.memory_reply(&event) {
            state
                .assistant
                .reserve_external(&event_user_id_for_memory(&event))?;
            plans.push(ReplyPlan {
                rule_id: "viewer-memory".to_owned(),
                rule_name: "观众记忆".to_owned(),
                text: memory,
                user_id: event_user_id_for_memory(&event),
                event_id: event.id.clone(),
            });
        }
    }
    // 点歌只受自己的「弹幕点歌」开关控制，不依赖机械回复总开关：
    // 只开 AI 回复时观众点歌也应生效（song_plan_from_event 内部判断 song_enabled）
    if plans.is_empty() {
        match song_plan_from_event(&event, &config, &state, &app).await {
            Ok(Some(plan)) => plans.push(plan),
            Ok(None) => {}
            Err(error) => {
                records.push(AssistantDispatch {
                    rule_name: "弹幕点歌".to_owned(),
                    text: String::new(),
                    status: "error".to_owned(),
                    detail: error.clone(),
                });
                // 观众看不到运行日志：点歌失败也要在公屏回一句，
                // 走和正常回复完全相同的发送通道（演练模式、队列、限流一致）
                if let Some(user) = event.user.as_ref() {
                    let _ = state.assistant.reserve_external(&user.id);
                    plans.push(ReplyPlan {
                        rule_id: "song-request".to_owned(),
                        rule_name: "弹幕点歌".to_owned(),
                        text: song_fallback_text(&event, &error),
                        user_id: user.id.clone(),
                        event_id: event.id.clone(),
                    });
                }
            }
        }
    }
    if (config.mechanical_enabled || mechanical_voice_only) && plans.is_empty() {
        let planned = state.assistant.plan_event(&event, now_ms());
        records.extend(planned.skipped.into_iter().map(|reason| AssistantDispatch {
            rule_name: "规则限流".to_owned(),
            text: String::new(),
            status: "skipped".to_owned(),
            detail: reason,
        }));
        plans = planned.plans;
    }
    records.extend(early_records);
    let ai_configured = !config.ai_base_url.trim().is_empty() && !config.ai_model.trim().is_empty();
    // 礼物答谢：机械规则先出模板文案，AI 可用时改由 AI 现场写一句感谢再发，
    // 避免观众连续送礼时反复看到同一句「老板大气」；AI 失败/正忙时静默保留模板。
    if event.event_type == protocol::AssistantEventType::Gift {
        if let Some(index) = plans.iter().position(|plan| plan.rule_id == "preset-gift") {
            if (config.ai_enabled || ai_voice_only) && ai_configured {
                if let Ok((plan, _)) = state.assistant.reply_gift_with_ai(&event).await {
                    plans[index] = plan;
                }
            }
        }
    }
    if (config.ai_enabled || ai_voice_only)
        && ai_configured
        && plans.is_empty()
        && event.event_type == protocol::AssistantEventType::Chat
    {
        match state.assistant.reply_with_ai(&event).await {
            Ok((plan, _)) => plans.push(plan),
            Err(error) => records.push(AssistantDispatch {
                rule_name: "AI 回复".to_owned(),
                text: String::new(),
                status: "error".to_owned(),
                detail: error,
            }),
        }
    }

    for plan in plans {
        records.push(dispatch_assistant_reply(
            plan,
            DispatchContext {
                tab_id,
                simulated,
                config: &config,
                settings: &settings,
                state: &state,
                bridge: &bridge,
                app: &app,
                mechanical_voice_only,
                ai_voice_only,
            },
        ));
    }
    Ok(AssistantProcessResult {
        records,
        token_used: state.assistant.tokens(),
    })
}

struct DispatchContext<'a> {
    tab_id: i32,
    simulated: bool,
    mechanical_voice_only: bool,
    ai_voice_only: bool,
    config: &'a AssistantConfig,
    settings: &'a AppSettings,
    state: &'a AppState,
    bridge: &'a BridgeService,
    app: &'a AppHandle,
}

fn dispatch_assistant_reply(plan: ReplyPlan, context: DispatchContext<'_>) -> AssistantDispatch {
    let DispatchContext {
        tab_id,
        simulated,
        mechanical_voice_only,
        ai_voice_only,
        config,
        settings,
        state,
        bridge,
        app,
    } = context;
    let is_ai = plan.rule_id == "ai";
    let voice_enabled = if is_ai {
        config.ai_tts_enabled
    } else {
        config.mechanical_tts_enabled
    };
    if voice_enabled {
        let _ = app.emit("assistant-tts", plan.text.clone());
    }
    let voice_only = if is_ai {
        ai_voice_only
    } else {
        mechanical_voice_only
    };
    if voice_only {
        let source = if is_ai { "AI 回复" } else { "机械回复" };
        return AssistantDispatch {
            rule_name: plan.rule_name,
            text: plan.text,
            status: "info".to_owned(),
            detail: format!("{source}开关已关闭，仅语音播报，未发送公屏"),
        };
    }
    if simulated && !settings.rehearsal {
        return AssistantDispatch {
            rule_name: plan.rule_name,
            text: plan.text,
            status: "skipped".to_owned(),
            detail: "模拟事件禁止真实公屏发送".to_owned(),
        };
    }
    if settings.rehearsal {
        return AssistantDispatch {
            rule_name: plan.rule_name,
            text: plan.text,
            status: "rehearsal".to_owned(),
            detail: "演练完成，未发送公屏".to_owned(),
        };
    }
    match bridge.enqueue(tab_id, plan.text.clone()) {
        Ok(command) => {
            state.assistant.note_sent(&plan.text, now_ms());
            AssistantDispatch {
                rule_name: plan.rule_name,
                text: plan.text,
                status: "queued".to_owned(),
                detail: format!("已进入发送队列：{}", command.id),
            }
        }
        Err(error) => AssistantDispatch {
            rule_name: plan.rule_name,
            text: plan.text,
            status: "error".to_owned(),
            detail: error,
        },
    }
}

fn validate_event(event: &LiveEvent) -> Result<(), String> {
    if event.nick.trim().is_empty() || event.nick.chars().count() > 100 {
        return Err("用户昵称不能为空，且不能超过 100 个字符".to_owned());
    }
    if event.content.as_ref().is_some_and(|text| text.len() > 2000) {
        return Err("弹幕内容过长".to_owned());
    }
    Ok(())
}

/// 点歌失败时给观众的公屏回话：按失败原因换一句话，避免静默
fn song_fallback_text(event: &AssistantEvent, error: &str) -> String {
    let nick = event
        .user
        .as_ref()
        .map(|user| user.nickname.as_str())
        .unwrap_or("你");
    let content = event.content.as_deref().unwrap_or_default().trim();
    let query: String = content
        .strip_prefix("点歌")
        .unwrap_or_default()
        .trim_start_matches([' ', ':', '：', '，', ','])
        .trim()
        .chars()
        .take(30)
        .collect();
    if error.contains("没有搜到") {
        format!("{nick} 点的《{query}》没搜到，换个歌名或者带上歌手名再试试~")
    } else if error.contains("队列已满") {
        format!("点歌队列已经排满啦，{nick} 稍等一会儿再来点吧~")
    } else if error.contains("正在播放或已在队列中") {
        format!("这首已经在歌单里啦，{nick} 耐心等等哦~")
    } else if error.contains("点歌格式") {
        format!("{nick}，点歌格式是「点歌 歌名」，例如：点歌 晴天~")
    } else {
        format!("{nick} 的点歌没成功（{error}），等会儿再试试~")
    }
}

async fn song_plan_from_event(
    event: &AssistantEvent,
    config: &AssistantConfig,
    state: &AppState,
    app: &AppHandle,
) -> Result<Option<ReplyPlan>, String> {
    if !config.song_enabled || event.event_type != protocol::AssistantEventType::Chat {
        return Ok(None);
    }
    let content = event.content.as_deref().unwrap_or_default().trim();
    let Some(rest) = content.strip_prefix(&config.song_prefix) else {
        return Ok(None);
    };
    let query = rest.trim_start_matches([' ', ':', '：', '，', ',']).trim();
    if query.is_empty() || query.chars().count() > 100 {
        return Err("点歌格式：点歌 歌名（不超过 100 字）".to_owned());
    }
    let user = event
        .user
        .as_ref()
        .ok_or_else(|| "无法识别点歌用户".to_owned())?;
    let mut song = state.songs.search_qq(query).await?;
    song.requester_id = user.id.clone();
    song.requested_by = user.nickname.clone();
    let snapshot = state.songs.add_song(song.clone(), now_ms())?;
    if snapshot.elapsed_ms == 0 {
        start_song_playback(app, state, &snapshot)?;
    }
    state.assistant.reserve_external(&user.id)?;
    let position = if snapshot
        .current
        .as_ref()
        .is_some_and(|current| current.id == song.id)
    {
        0
    } else {
        snapshot.queue.len()
    };
    Ok(Some(ReplyPlan {
        rule_id: "song-request".to_owned(),
        rule_name: "弹幕点歌".to_owned(),
        text: if position == 0 {
            format!(
                "已为 {} 点歌：{} - {}，正在播放",
                user.nickname, song.title, song.artist
            )
        } else {
            format!(
                "已为 {} 点歌：{} - {}，队列第 {} 位",
                user.nickname, song.title, song.artist, position
            )
        },
        user_id: user.id.clone(),
        event_id: event.id.clone(),
    }))
}

fn event_user_id_for_memory(event: &AssistantEvent) -> String {
    event
        .user
        .as_ref()
        .map(|user| {
            if user.id.is_empty() || user.id == "0" {
                user.nickname.clone()
            } else {
                user.id.clone()
            }
        })
        .unwrap_or_else(|| "anonymous".to_owned())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn live2d_saved_state(state: &AppState) -> serde_json::Value {
    state
        .repository
        .load_json_setting("live2d_state")
        .ok()
        .flatten()
        .unwrap_or_else(|| serde_json::json!({}))
}

fn build_live2d_ui_state(state: &AppState, bridge: &BridgeService) -> live2d::Live2dUiState {
    let saved = live2d_saved_state(state);
    let root = state
        .live2d_root
        .read()
        .map(|root| root.to_string_lossy().into_owned())
        .unwrap_or_default();
    let models = live2d::scan_models(std::path::Path::new(&root));
    live2d::Live2dUiState {
        root,
        bridge_base: bridge.info().address,
        current_model_id: saved
            .get("currentModelId")
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .to_owned(),
        linkage: saved
            .get("linkage")
            .cloned()
            .unwrap_or_else(live2d::default_linkage),
        models,
    }
}

#[tauri::command]
fn get_live2d_state(
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
) -> live2d::Live2dUiState {
    build_live2d_ui_state(&state, &bridge)
}

#[tauri::command]
fn save_live2d_state(
    current_model_id: String,
    linkage: serde_json::Value,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut saved = live2d_saved_state(&state);
    saved["currentModelId"] = serde_json::Value::String(current_model_id);
    saved["linkage"] = linkage;
    state
        .repository
        .save_json_setting("live2d_state", &saved)
        .map_err(|error| error.to_string())
}

/// 模拟弹幕服务的运行状态（前端「运行日志」页的开关读它）
#[tauri::command]
fn mock_state(service: State<mock::MockService>) -> mock::MockState {
    service.state()
}

/// 启动模拟弹幕服务
#[tauri::command]
fn mock_start(
    app: AppHandle,
    service: State<mock::MockService>,
    port: Option<u16>,
) -> Result<mock::MockState, String> {
    service.start(&app, port)
}

/// 停止模拟弹幕服务
#[tauri::command]
fn mock_stop(service: State<mock::MockService>) -> mock::MockState {
    service.stop()
}

/// 皮套窗口缩放比例约束：Some(宽/高) 锁比例，None 自定义（自由缩放）
#[tauri::command]
fn set_avatar_aspect(aspect: Option<f64>) {
    #[cfg(windows)]
    {
        avatar_frame::set_aspect(aspect);
    }
    #[cfg(not(windows))]
    {
        let _ = aspect;
    }
}

/// 打开皮套窗口：窗口不再随软件启动预创建，首次调用时才按需创建
/// （透明无边框、置顶、跳过任务栏，与旧 tauri.conf.json 配置一致），
/// 创建时挂上缩放约束子类；重复调用只是显示并聚焦已有窗口。
/// 必须是 async：同步 command 跑在主线程上，而 build() 会等主线程的事件循环
/// 处理建窗消息——同步写法就是主线程等自己，整个应用卡死（webview 白屏无响应）
#[tauri::command]
async fn open_avatar_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("avatar") {
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }
    let window = tauri::WebviewWindowBuilder::new(
        &app,
        "avatar",
        tauri::WebviewUrl::App("/?view=avatar".into()),
    )
    .title("LiveAgentLink 皮套窗口")
    .inner_size(768.0, 432.0)
    .min_inner_size(280.0, 360.0)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .maximizable(false)
    // 透明窗口不要 DWM 阴影：阴影内缩环带不由 webview 覆盖，会以窗口默认背景
    // 色（白）露出，就是用户看到的「白边」；关掉阴影后客户区铺满整个窗口
    .shadow(false)
    // WebView2 144+ 运行时创建的透明窗口默认背景会合成出不透明白底：
    // 显式指定 alpha=0 的透明背景（Windows 上 alpha 必须为 0 才生效）
    .background_color(tauri::webview::Color(0, 0, 0, 0))
    .build()
    .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        avatar_frame::attach(hwnd.0 as isize);
    }
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

/// 关闭皮套窗口：直接销毁，不经过 CloseRequested（也不依赖 JS 的窗口关闭权限）
#[tauri::command]
async fn close_avatar_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("avatar") {
        let _ = window.destroy();
    }
}

#[tauri::command]
fn set_live2d_root(
    path: String,
    state: State<'_, AppState>,
    bridge: State<'_, BridgeService>,
) -> Result<live2d::Live2dUiState, String> {
    let root = std::path::PathBuf::from(path.trim());
    if !root.is_dir() {
        return Err("目录不存在，请填写 Live2D 模型根目录的完整路径".to_owned());
    }
    *state
        .live2d_root
        .write()
        .map_err(|error| error.to_string())? = root.clone();
    let mut saved = live2d_saved_state(&state);
    saved["root"] = serde_json::Value::String(root.to_string_lossy().into_owned());
    state
        .repository
        .save_json_setting("live2d_state", &saved)
        .map_err(|error| error.to_string())?;
    Ok(build_live2d_ui_state(&state, &bridge))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 关闭 WebView2 的遮挡/后台节流：
    // 皮套窗口被其他窗口遮住或主窗口最小化时，渲染仍会冻结（RAF 停止），
    // 皮套窗口需要始终流畅渲染与口型同步，所以必须禁用这些节流。
    // 需在首个 WebView2 环境创建前设置。
    #[cfg(windows)]
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling",
    );
    tauri::Builder::default()
        .setup(|app| {
            let database_path = app.path().app_data_dir()?.join("live-agent-link.db");
            let repository = Repository::open(&database_path).map_err(std::io::Error::other)?;
            let rules = repository.load_rules().map_err(std::io::Error::other)?;
            let settings = repository.load_settings().map_err(std::io::Error::other)?;
            let bridge_token = repository.bridge_token().map_err(std::io::Error::other)?;
            let assistant_config_raw = repository
                .load_json_setting("assistant_config")
                .map_err(std::io::Error::other)?;
            // 旧版「暖场总开关」迁移：开启过的用户等价于打开机械暖场（回复 + 语音）
            let legacy_warmup_on = assistant_config_raw
                .as_ref()
                .and_then(|value| value.get("warmupEnabled"))
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            let assistant_config = assistant_config_raw
                .and_then(|value| serde_json::from_value::<AssistantConfig>(value).ok())
                .unwrap_or_default();
            let mut assistant_rules = assistant_config.rules;
            if assistant_rules.is_empty() {
                assistant_rules = assistant::default_rules();
            } else {
                // 旧配置补齐新增的内置规则（按 id 去重），保证升级/点赞规则可见可编辑；
                // 点赞/升级是新引入的内置规则，统一默认打开（用户手动关闭后会在配置里持久化，
                // 此处只兜底修复引入初期被默认关闭的旧存档）
                for preset in assistant::default_rules() {
                    if let Some(existing) =
                        assistant_rules.iter_mut().find(|rule| rule.id == preset.id)
                    {
                        if matches!(
                            preset.scope,
                            assistant::RuleScope::Like | assistant::RuleScope::LevelUp
                        ) {
                            existing.enabled = true;
                        }
                        // 礼物答谢旧版只有一句「老板大气」的固定模板，升级为带数量的多模板；
                        // 用户自己改过文案的不覆盖
                        if preset.id == "preset-gift"
                            && existing.replies
                                == vec!["感谢 {nickname} 送出的{gift}，老板大气！".to_owned()]
                        {
                            existing.replies = preset.replies.clone();
                        }
                    } else {
                        assistant_rules.push(preset);
                    }
                }
            }
            let assistant_config = AssistantConfig {
                rules: assistant_rules,
                warmup_mechanical_enabled: if legacy_warmup_on {
                    true
                } else {
                    assistant_config.warmup_mechanical_enabled
                },
                warmup_mechanical_tts_enabled: if legacy_warmup_on {
                    true
                } else {
                    assistant_config.warmup_mechanical_tts_enabled
                },
                ..assistant_config
            };
            let tts = TtsService::new().map_err(std::io::Error::other)?;
            // 本机长期记忆：启动时恢复上次配置的 API Key（用户系统上线前按机器维度保存）
            let assistant_api_key = repository
                .load_json_setting("assistant_api_key")
                .map_err(std::io::Error::other)?
                .and_then(|value| value.as_str().map(str::to_owned))
                .unwrap_or_default();
            let live2d_saved = repository
                .load_json_setting("live2d_state")
                .map_err(std::io::Error::other)?;
            let live2d_root: live2d::SharedLive2dRoot =
                std::sync::Arc::new(std::sync::RwLock::new(
                    live2d_saved
                        .as_ref()
                        .and_then(|value| value.get("root"))
                        .and_then(|value| value.as_str())
                        .map(std::path::PathBuf::from)
                        .filter(|path| path.is_dir())
                        .or_else(live2d::default_root)
                        .unwrap_or_else(|| std::path::PathBuf::from("live2D")),
                ));
            let sing_root = app.path().app_data_dir()?.join("sing-cache");
            std::fs::create_dir_all(&sing_root).map_err(std::io::Error::other)?;
            let bridge = BridgeService::new(
                app.handle().clone(),
                bridge_token,
                live2d_root.clone(),
                sing_root,
            )
            .start()
            .map_err(std::io::Error::other)?;
            bridge
                .set_room_url(&assistant_config.room_url)
                .map_err(std::io::Error::other)?;
            let audience = repository
                .load_json_setting("assistant_audience")
                .map_err(std::io::Error::other)?
                .and_then(|value| {
                    serde_json::from_value::<std::collections::HashMap<String, AudienceRecord>>(
                        value,
                    )
                    .ok()
                })
                .unwrap_or_default();
            let startup_danmaku_source = assistant_config.danmaku_source.clone();
            let startup_room_url = assistant_config.room_url.clone();
            let danmaku_device_id = match repository.load_json_setting("danmaku_device_id") {
                Ok(Some(serde_json::Value::String(id))) if !id.is_empty() => id,
                _ => {
                    let id = format!(
                        "{}",
                        1_000_000_000_000_000_000u64
                            + rand::random::<u64>() % 8_000_000_000_000_000_000u64
                    );
                    let _ = repository.save_json_setting(
                        "danmaku_device_id",
                        &serde_json::Value::String(id.clone()),
                    );
                    id
                }
            };
            let assistant_engine = AssistantEngine::new(assistant_config);
            assistant_engine.set_api_key(assistant_api_key);
            app.manage(AppState {
                repository,
                engine: RuleEngine::new(rules),
                settings: RwLock::new(settings),
                assistant: assistant_engine,
                warmup: WarmupEngine::default(),
                audience: AudienceEngine::new(audience),
                songs: SongManager::new().map_err(std::io::Error::other)?,
                games: GameEngine::default(),
                tts,
                live2d_root,
                danmaku: danmaku::DanmakuHandle::default(),
                danmaku_device_id,
            });
            app.manage(bridge);
            // 上次被强杀时留下的 mock 进程会占着端口，启动先兜底清掉
            mock::cleanup_orphan();
            app.manage(mock::MockService::default());
            // 直连模式：启动时就拉起弹幕直连客户端（未绑定房间则保持停止）
            if startup_danmaku_source == "direct" && !startup_room_url.trim().is_empty() {
                if let Some(state) = app.try_state::<AppState>() {
                    let handle = state.danmaku.clone();
                    let app_handle = app.handle().clone();
                    let bridge = app.state::<BridgeService>().inner().clone();
                    let device_id = state.danmaku_device_id.clone();
                    tauri::async_runtime::spawn(async move {
                        handle
                            .restart(app_handle, bridge, startup_room_url, device_id)
                            .await;
                    });
                }
            }
            // 主窗口关闭时同时销毁皮套窗口：只剩皮套窗口时 Tauri 不会退出应用，
            // 进程挂着不退，端口与子进程（mock）也一直被占用
            {
                let app_handle = app.handle().clone();
                if let Some(main_window) = app.get_webview_window("main") {
                    main_window.on_window_event(move |event| {
                        if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                            if let Some(avatar) = app_handle.get_webview_window("avatar") {
                                let _ = avatar.destroy();
                            }
                        }
                    });
                }
            }
            // 皮套窗口不再随启动预创建/自动显示：由「显示皮套窗口」按钮按需拉起（open_avatar_window）
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_rules,
            save_rule,
            delete_rule,
            get_settings,
            update_settings,
            simulate_event,
            speak_text,
            get_assistant_config,
            save_assistant_config,
            set_assistant_api_key,
            get_assistant_api_key,
            generate_warmup_lines,
            get_bridge_info,
            queue_assistant_reply,
            process_assistant_event,
            test_assistant_ai,
            tick_assistant,
            list_audience,
            list_audience_page,
            remove_audience,
            clear_audience,
            request_song,
            skip_song,
            song_snapshot,
            song_lyrics,
            song_cover,
            check_sing_engine,
            prepare_sing_audio,
            start_story,
            tick_games,
            start_draw,
            stop_games,
            game_snapshot,
            get_live2d_state,
            save_live2d_state,
            set_live2d_root,
            set_avatar_aspect,
            open_avatar_window,
            close_avatar_window,
            mock_state,
            mock_start,
            mock_stop
        ])
        .build(tauri::generate_context!())
        .expect("error while building LiveAgentLink")
        .run(|app_handle, event| {
            // 退出时把 mock 子进程一起收掉，别留孤儿 node
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(service) = app_handle.try_state::<mock::MockService>() {
                    service.stop();
                }
            }
        });
}
