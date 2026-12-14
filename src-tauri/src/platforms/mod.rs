//! 多平台统一直播协议适配层（Phase 5）：
//! - `PlatformAdapter` trait 统一抽象连接/断开/发送公屏；
//! - `HighFreqEventAggregator` 以 500ms 滑动窗口聚合同用户高频点赞与流式礼物连击，防止冲垮回复队列；
//! - `PlatformManager` 统一纳管抖音 / TikTok / B站 / 小红书，并全部吐出标准 `AssistantEvent`。

pub mod bilibili;
pub mod douyin;
pub mod tiktok;
pub mod xiaohongshu;

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use flate2::read::ZlibDecoder;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

use crate::bridge::{BridgeService, DecodedFrame};
use crate::danmaku::DanmakuHandle;
use crate::protocol::{AssistantEvent, AssistantEventType, GiftComboInfo, GiftInfo, PlatformKind};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomTarget {
    pub platform: PlatformKind,
    pub raw_input: String,
    pub room_id: String,
    pub handle: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterStatus {
    pub platform: PlatformKind,
    pub connected: bool,
    pub state: String,
    pub detail: String,
    pub room_id: String,
}

impl Default for AdapterStatus {
    fn default() -> Self {
        Self {
            platform: PlatformKind::Douyin,
            connected: false,
            state: "disconnected".to_owned(),
            detail: String::new(),
            room_id: String::new(),
        }
    }
}

#[allow(dead_code)]
pub trait PlatformAdapter: Send + Sync {
    fn platform(&self) -> PlatformKind;
    fn connect<'a>(
        &'a mut self,
        target: RoomTarget,
        tx: mpsc::Sender<AssistantEvent>,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;
    fn disconnect<'a>(&'a mut self) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>>;
    fn send_public_chat<'a>(
        &'a self,
        _text: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
        Box::pin(async { Err("当前平台暂不支持自动发送公屏".to_owned()) })
    }
}

pub fn detect_platform_from_url(input: &str) -> PlatformKind {
    let lower = input.trim().to_lowercase();
    if lower.contains("tiktok.com") || lower.starts_with('@') {
        PlatformKind::TikTok
    } else if lower.contains("bilibili.com") || lower.contains("b23.tv") {
        PlatformKind::Bilibili
    } else if lower.contains("xiaohongshu.com") || lower.contains("xhslink.com") {
        PlatformKind::Xiaohongshu
    } else {
        PlatformKind::Douyin
    }
}

pub fn parse_room_target(platform: PlatformKind, input: &str) -> Result<RoomTarget, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("房间地址或房间号不能为空".to_owned());
    }
    match platform {
        PlatformKind::Douyin => Ok(RoomTarget {
            platform,
            raw_input: trimmed.to_owned(),
            room_id: trimmed.to_owned(),
            handle: None,
        }),
        PlatformKind::TikTok => tiktok::parse_tiktok_target(trimmed),
        PlatformKind::Bilibili => bilibili::parse_bilibili_target(trimmed),
        PlatformKind::Xiaohongshu => xiaohongshu::parse_xiaohongshu_target(trimmed),
        PlatformKind::Mock => Ok(RoomTarget {
            platform,
            raw_input: trimmed.to_owned(),
            room_id: trimmed.to_owned(),
            handle: None,
        }),
    }
}

#[derive(Debug)]
struct PendingLike {
    latest: AssistantEvent,
    count_sum: u64,
    first_seen_at: i64,
}

#[derive(Debug)]
struct PendingCombo {
    latest: AssistantEvent,
    first_seen_at: i64,
}

/// 500ms 高频事件滑动聚合器：
/// - 合并同一个房间内同一个用户的高频 `Like` 点赞；
/// - 合并中间帧的 `GiftCombo`（未结束的连击不频繁入队），`repeat_end == true` 时立即冲刷并转为标准 `Gift`+`GiftCombo` 脉冲。
#[derive(Debug, Default)]
pub struct HighFreqEventAggregator {
    window_ms: i64,
    likes: HashMap<String, PendingLike>,
    combos: HashMap<String, PendingCombo>,
}

impl HighFreqEventAggregator {
    pub fn new(window_ms: i64) -> Self {
        Self {
            window_ms: window_ms.max(100),
            likes: HashMap::new(),
            combos: HashMap::new(),
        }
    }

    pub fn push(&mut self, event: AssistantEvent, now: i64) -> Vec<AssistantEvent> {
        let mut ready = self.flush_expired(now);
        match event.event_type {
            AssistantEventType::Like => {
                let uid = event
                    .user
                    .as_ref()
                    .map(|u| u.id.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("anon");
                let key = format!("{}:{uid}", event.room_id);
                let delta = event.like.as_ref().map(|l| l.count.max(1)).unwrap_or(1);
                if let Some(entry) = self.likes.get_mut(&key) {
                    entry.count_sum = entry.count_sum.saturating_add(delta);
                    entry.latest = event;
                } else {
                    self.likes.insert(
                        key,
                        PendingLike {
                            latest: event,
                            count_sum: delta,
                            first_seen_at: now,
                        },
                    );
                }
            }
            AssistantEventType::GiftCombo => {
                let uid = event.user.as_ref().map(|u| u.id.as_str()).unwrap_or("anon");
                let gid = event
                    .combo
                    .as_ref()
                    .map(|c| c.id.as_str())
                    .unwrap_or("combo");
                let key = format!("{}:{uid}:{gid}", event.room_id);
                let is_end = event.combo.as_ref().is_some_and(|c| c.repeat_end);
                if is_end {
                    self.combos.remove(&key);
                    ready.push(Self::finalize_combo(event));
                } else {
                    self.combos.insert(
                        key,
                        PendingCombo {
                            latest: event,
                            first_seen_at: now,
                        },
                    );
                }
            }
            _ => ready.push(event),
        }
        ready
    }

    pub fn flush_expired(&mut self, now: i64) -> Vec<AssistantEvent> {
        let mut out = Vec::new();
        let expired_likes: Vec<String> = self
            .likes
            .iter()
            .filter(|(_, entry)| now - entry.first_seen_at >= self.window_ms)
            .map(|(k, _)| k.clone())
            .collect();
        for key in expired_likes {
            if let Some(mut entry) = self.likes.remove(&key) {
                if let Some(like) = entry.latest.like.as_mut() {
                    like.count = entry.count_sum;
                }
                out.push(entry.latest);
            }
        }
        let expired_combos: Vec<String> = self
            .combos
            .iter()
            .filter(|(_, entry)| now - entry.first_seen_at >= self.window_ms)
            .map(|(k, _)| k.clone())
            .collect();
        for key in expired_combos {
            if let Some(entry) = self.combos.remove(&key) {
                out.push(Self::finalize_combo(entry.latest));
            }
        }
        out
    }

    fn finalize_combo(mut event: AssistantEvent) -> AssistantEvent {
        if event.gift.is_none() {
            if let Some(GiftComboInfo {
                id,
                name,
                repeat_count,
                repeat_end,
                diamond_value,
            }) = event.combo.clone()
            {
                event.gift = Some(GiftInfo {
                    id,
                    name,
                    count: repeat_count.max(1),
                    completed: repeat_end,
                    diamond_count: diamond_value,
                    icon_url: String::new(),
                });
            }
        }
        event
    }
}

#[derive(Default)]
struct ManagerInner {
    status: AdapterStatus,
    abort: Option<tokio::sync::oneshot::Sender<()>>,
    aggregator: Option<HighFreqEventAggregator>,
}

#[derive(Clone, Default)]
pub struct PlatformManager {
    inner: Arc<Mutex<ManagerInner>>,
}

impl PlatformManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(ManagerInner {
                status: AdapterStatus::default(),
                abort: None,
                aggregator: Some(HighFreqEventAggregator::new(500)),
            })),
        }
    }

    pub fn status(&self) -> AdapterStatus {
        self.inner
            .lock()
            .expect("platform lock poisoned")
            .status
            .clone()
    }

    pub fn disconnect_sync(&self) -> AdapterStatus {
        let mut s = self.inner.lock().expect("platform lock poisoned");
        if let Some(tx) = s.abort.take() {
            let _ = tx.send(());
        }
        s.status.connected = false;
        s.status.state = "disconnected".to_owned();
        s.status.detail.clear();
        s.status.clone()
    }

    pub fn emit_events_through_aggregator(
        &self,
        app: &AppHandle,
        bridge: &BridgeService,
        events: Vec<AssistantEvent>,
        now: i64,
    ) {
        let ready = {
            let mut s = self.inner.lock().expect("platform lock poisoned");
            let agg = s
                .aggregator
                .get_or_insert_with(|| HighFreqEventAggregator::new(500));
            let mut out = Vec::new();
            for ev in events {
                out.extend(agg.push(ev, now));
            }
            out.extend(agg.flush_expired(now));
            out
        };
        if ready.is_empty() {
            return;
        }
        let room_id = ready[0].room_id.clone();
        let tab_id = bridge.latest_tab_id();
        let _ = app.emit(
            "assistant-events",
            DecodedFrame {
                events: ready,
                unknown: Vec::new(),
                page_url: format!("platform://{room_id}"),
                title: "LiveAgentLink Multi-Platform".to_owned(),
                socket_url: format!("platform://{room_id}"),
                tab_id,
            },
        );
    }

    pub async fn connect_room(
        &self,
        platform: PlatformKind,
        room_input: String,
        app: AppHandle,
        bridge: BridgeService,
        danmaku: DanmakuHandle,
        device_id: String,
    ) -> Result<AdapterStatus, String> {
        self.disconnect_sync();
        if platform == PlatformKind::Douyin {
            let bound = bridge.set_room_url(&room_input)?;
            danmaku
                .restart(app.clone(), bridge.clone(), room_input.clone(), device_id)
                .await;
            let mut s = self.inner.lock().expect("platform lock poisoned");
            s.status = AdapterStatus {
                platform: PlatformKind::Douyin,
                connected: true,
                state: "connected".to_owned(),
                detail: "抖音适配器已连接".to_owned(),
                room_id: bound,
            };
            return Ok(s.status.clone());
        }

        let target = parse_room_target(platform, &room_input)?;
        let (abort_tx, abort_rx) = tokio::sync::oneshot::channel::<()>();
        {
            let mut s = self.inner.lock().expect("platform lock poisoned");
            s.abort = Some(abort_tx);
            s.status = AdapterStatus {
                platform,
                connected: platform != PlatformKind::Bilibili,
                state: if platform == PlatformKind::Bilibili {
                    "connecting".to_owned()
                } else {
                    "listening_bridge".to_owned()
                },
                detail: match platform {
                    PlatformKind::TikTok => {
                        format!(
                            "TikTok 扩展/旁路监听就绪 (@{})",
                            target
                                .handle
                                .clone()
                                .unwrap_or_else(|| target.room_id.clone())
                        )
                    }
                    PlatformKind::Xiaohongshu => {
                        format!("小红书控制台扩展监听就绪 ({})", target.room_id)
                    }
                    PlatformKind::Bilibili => format!("正在直连 B站房间 {}", target.room_id),
                    _ => "就绪".to_owned(),
                },
                room_id: target.room_id.clone(),
            };
        }

        if platform == PlatformKind::Bilibili {
            let mgr = self.clone();
            let room_str = target.room_id.clone();
            tauri::async_runtime::spawn(async move {
                bilibili::run_bilibili_room_loop(mgr, room_str, app, bridge, abort_rx).await;
            });
        } else {
            drop(abort_rx);
        }

        Ok(self.status())
    }
}

pub(crate) fn decompress_zlib(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = ZlibDecoder::new(bytes);
    let mut out = Vec::new();
    std::io::Read::read_to_end(&mut decoder, &mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::LikeInfo;

    #[test]
    fn high_freq_aggregator_merges_likes_within_500ms_window() {
        let mut agg = HighFreqEventAggregator::new(500);
        let mk_like = |n: u64, ts: i64| AssistantEvent {
            id: format!("l-{ts}"),
            event_type: AssistantEventType::Like,
            method: "like".to_owned(),
            ts,
            room_id: "r1".to_owned(),
            platform: PlatformKind::TikTok,
            user: Some(crate::protocol::AssistantUser {
                id: "u1".to_owned(),
                nickname: "Alice".to_owned(),
                ..Default::default()
            }),
            content: None,
            can_reply: false,
            gift: None,
            combo: None,
            member: None,
            like: Some(LikeInfo { count: n, total: n }),
            stats: None,
            subscribe: None,
            control_status: None,
        };
        assert!(agg.push(mk_like(5, 1000), 1000).is_empty());
        assert!(agg.push(mk_like(7, 1200), 1200).is_empty());
        let flushed = agg.flush_expired(1550);
        assert_eq!(flushed.len(), 1);
        assert_eq!(flushed[0].like.as_ref().unwrap().count, 12);
    }

    #[test]
    fn detects_platforms_by_url() {
        assert_eq!(
            detect_platform_from_url("https://www.tiktok.com/@sakura/live"),
            PlatformKind::TikTok
        );
        assert_eq!(
            detect_platform_from_url("https://live.bilibili.com/21452505"),
            PlatformKind::Bilibili
        );
        assert_eq!(
            detect_platform_from_url("https://www.xiaohongshu.com/live/123"),
            PlatformKind::Xiaohongshu
        );
        assert_eq!(
            detect_platform_from_url("https://live.douyin.com/123456"),
            PlatformKind::Douyin
        );
    }
}
