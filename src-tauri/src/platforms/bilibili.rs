//! B站直播 WebSocket v2 适配器：
//! - 支持解析 `live.bilibili.com/<roomId>` 与纯数字房间号；
//! - 实现标准 B站 WS 封包编码（op=7 鉴权 / op=2 心跳）与 zlib 解压拆包（op=5）；
//! - 映射 `DANMU_MSG`、`SEND_GIFT`、`GUARD_BUY`(上舰订阅)、`SUPER_CHAT_MESSAGE`(醒目留言高优礼物)、`INTERACT_WORD`、`LIKE_INFO_V3_CLICK`。

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::AppHandle;
use tokio_tungstenite::{connect_async, tungstenite::protocol::Message};

use crate::bridge::BridgeService;
use crate::protocol::{
    AssistantEvent, AssistantEventType, AssistantUser, GiftInfo, LikeInfo, MemberInfo,
    PlatformKind, SubscribeInfo,
};

use super::{decompress_zlib, PlatformManager, RoomTarget};

pub fn parse_bilibili_target(input: &str) -> Result<RoomTarget, String> {
    let trimmed = input.trim();
    let digits: String = if let Some(idx) = trimmed.find("bilibili.com/") {
        trimmed[idx + "bilibili.com/".len()..]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect()
    } else {
        trimmed.chars().filter(char::is_ascii_digit).collect()
    };
    if digits.is_empty() {
        return Err("未识别到有效的 B站房间号".to_owned());
    }
    Ok(RoomTarget {
        platform: PlatformKind::Bilibili,
        raw_input: trimmed.to_owned(),
        room_id: digits,
        handle: None,
    })
}

/// 封装 B站 WS v2 二进制数据包（16 字节大端头 + body）
pub fn encode_bili_packet(op: u32, body: &[u8]) -> Vec<u8> {
    let total_len = (16 + body.len()) as u32;
    let mut buf = Vec::with_capacity(16 + body.len());
    buf.extend_from_slice(&total_len.to_be_bytes());
    buf.extend_from_slice(&16u16.to_be_bytes()); // header len
    buf.extend_from_slice(&1u16.to_be_bytes()); // protover = 1 (plain)
    buf.extend_from_slice(&op.to_be_bytes());
    buf.extend_from_slice(&1u32.to_be_bytes()); // seq
    buf.extend_from_slice(body);
    buf
}

pub fn decode_bili_frames(packet: &[u8], room_id: &str, now_ts: i64) -> Vec<AssistantEvent> {
    let mut events = Vec::new();
    let mut offset = 0usize;
    while offset + 16 <= packet.len() {
        let pkt_len =
            u32::from_be_bytes(packet[offset..offset + 4].try_into().unwrap_or([0; 4])) as usize;
        let header_len =
            u16::from_be_bytes(packet[offset + 4..offset + 6].try_into().unwrap_or([0; 2]))
                as usize;
        let protover =
            u16::from_be_bytes(packet[offset + 6..offset + 8].try_into().unwrap_or([0; 2]));
        let op = u32::from_be_bytes(packet[offset + 8..offset + 12].try_into().unwrap_or([0; 4]));
        if pkt_len < 16 || header_len < 16 || offset + pkt_len > packet.len() {
            break;
        }
        let body = &packet[offset + header_len..offset + pkt_len];
        offset += pkt_len;

        if op != 5 {
            continue;
        }
        if protover == 2 {
            if let Ok(decompressed) = decompress_zlib(body) {
                events.extend(decode_bili_frames(&decompressed, room_id, now_ts));
            }
            continue;
        }
        if let Ok(val) = serde_json::from_slice::<Value>(body) {
            if let Some(ev) = map_bili_command(&val, room_id, now_ts) {
                events.push(ev);
            }
        }
    }
    events
}

pub fn map_bili_command(val: &Value, room_id: &str, ts: i64) -> Option<AssistantEvent> {
    let cmd = val.get("cmd").and_then(Value::as_str).unwrap_or_default();
    let base_cmd = cmd.split(':').next().unwrap_or(cmd);
    match base_cmd {
        "DANMU_MSG" => {
            let info = val.get("info")?.as_array()?;
            let text = info.get(1).and_then(Value::as_str)?.trim().to_owned();
            if text.is_empty() {
                return None;
            }
            let user_arr = info.get(2).and_then(Value::as_array);
            let uid = user_arr
                .and_then(|a| a.first())
                .and_then(Value::as_u64)
                .map(|id| id.to_string())
                .unwrap_or_else(|| "bili-anon".to_owned());
            let nickname = user_arr
                .and_then(|a| a.get(1))
                .and_then(Value::as_str)
                .unwrap_or("B站水友")
                .to_owned();
            Some(AssistantEvent {
                id: format!("bili-danmu:{ts}:{uid}"),
                event_type: AssistantEventType::Chat,
                method: "DANMU_MSG".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: Some(text),
                can_reply: true,
                gift: None,
                combo: None,
                member: None,
                like: None,
                stats: None,
                subscribe: None,
                control_status: None,
            })
        }
        "SEND_GIFT" => {
            let data = val.get("data")?;
            let uid = data
                .get("uid")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                .to_string();
            let nickname = data
                .get("uname")
                .and_then(Value::as_str)
                .unwrap_or("B站老板")
                .to_owned();
            let gift_name = data
                .get("giftName")
                .and_then(Value::as_str)
                .unwrap_or("礼物")
                .to_owned();
            let count = data.get("num").and_then(Value::as_u64).unwrap_or(1).max(1);
            let total_coin = data
                .get("total_coin")
                .and_then(Value::as_u64)
                .unwrap_or(100);
            let diamonds = (total_coin / 100).max(1);
            Some(AssistantEvent {
                id: format!("bili-gift:{ts}:{uid}"),
                event_type: AssistantEventType::Gift,
                method: "SEND_GIFT".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: None,
                can_reply: true,
                gift: Some(GiftInfo {
                    id: data
                        .get("giftId")
                        .and_then(Value::as_u64)
                        .unwrap_or_default()
                        .to_string(),
                    name: gift_name,
                    count,
                    completed: true,
                    diamond_count: diamonds,
                    icon_url: String::new(),
                }),
                combo: None,
                member: None,
                like: None,
                stats: None,
                subscribe: None,
                control_status: None,
            })
        }
        "GUARD_BUY" => {
            let data = val.get("data")?;
            let uid = data
                .get("uid")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                .to_string();
            let nickname = data
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("新舰长")
                .to_owned();
            let gift_name = data
                .get("gift_name")
                .and_then(Value::as_str)
                .unwrap_or("舰长")
                .to_owned();
            let guard_level = data.get("guard_level").and_then(Value::as_u64).unwrap_or(3);
            let tier = match guard_level {
                1 => "governor",
                2 => "admiral",
                _ => "captain",
            };
            Some(AssistantEvent {
                id: format!("bili-guard:{ts}:{uid}"),
                event_type: AssistantEventType::Subscribe,
                method: "GUARD_BUY".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: Some(format!("开通了{gift_name}")),
                can_reply: true,
                gift: None,
                combo: None,
                member: None,
                like: None,
                stats: None,
                subscribe: Some(SubscribeInfo {
                    tier: tier.to_owned(),
                    months: 1,
                    label: gift_name,
                }),
                control_status: None,
            })
        }
        "SUPER_CHAT_MESSAGE" => {
            let data = val.get("data")?;
            let uid = data
                .get("uid")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                .to_string();
            let nickname = data
                .get("user_info")
                .and_then(|u| u.get("uname"))
                .and_then(Value::as_str)
                .unwrap_or("SC老板")
                .to_owned();
            let message = data
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let price = data.get("price").and_then(Value::as_u64).unwrap_or(30);
            Some(AssistantEvent {
                id: format!("bili-sc:{ts}:{uid}"),
                event_type: AssistantEventType::Gift,
                method: "SUPER_CHAT_MESSAGE".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: Some(message),
                can_reply: true,
                gift: Some(GiftInfo {
                    id: "superchat".to_owned(),
                    name: format!("醒目留言 ¥{price}"),
                    count: 1,
                    completed: true,
                    diamond_count: price * 10,
                    icon_url: String::new(),
                }),
                combo: None,
                member: None,
                like: None,
                stats: None,
                subscribe: None,
                control_status: None,
            })
        }
        "INTERACT_WORD" => {
            let data = val.get("data")?;
            let uid = data
                .get("uid")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                .to_string();
            let nickname = data
                .get("uname")
                .and_then(Value::as_str)
                .unwrap_or("路过水友")
                .to_owned();
            let msg_type = data.get("msg_type").and_then(Value::as_u64).unwrap_or(1);
            let event_type = if msg_type == 2 {
                AssistantEventType::Follow
            } else {
                AssistantEventType::Member
            };
            Some(AssistantEvent {
                id: format!("bili-iw:{ts}:{uid}"),
                event_type,
                method: "INTERACT_WORD".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: None,
                can_reply: true,
                gift: None,
                combo: None,
                member: (event_type == AssistantEventType::Member).then(|| MemberInfo {
                    count: 1,
                    action_description: "进入直播间".to_owned(),
                }),
                like: None,
                stats: None,
                subscribe: None,
                control_status: None,
            })
        }
        "LIKE_INFO_V3_CLICK" => {
            let data = val.get("data")?;
            let uid = data
                .get("uid")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                .to_string();
            let nickname = data
                .get("uname")
                .and_then(Value::as_str)
                .unwrap_or("点赞水友")
                .to_owned();
            Some(AssistantEvent {
                id: format!("bili-like:{ts}:{uid}"),
                event_type: AssistantEventType::Like,
                method: "LIKE_INFO_V3_CLICK".to_owned(),
                ts,
                room_id: room_id.to_owned(),
                platform: PlatformKind::Bilibili,
                user: Some(AssistantUser {
                    id: uid,
                    nickname,
                    ..Default::default()
                }),
                content: None,
                can_reply: false,
                gift: None,
                combo: None,
                member: None,
                like: Some(LikeInfo { count: 1, total: 1 }),
                stats: None,
                subscribe: None,
                control_status: None,
            })
        }
        _ => None,
    }
}

pub async fn run_bilibili_room_loop(
    manager: PlatformManager,
    short_or_real_room: String,
    app: AppHandle,
    bridge: BridgeService,
    mut abort: tokio::sync::oneshot::Receiver<()>,
) {
    let real_room = resolve_real_bili_room(&short_or_real_room)
        .await
        .unwrap_or_else(|| short_or_real_room.clone());
    let Ok((ws_stream, _)) = connect_async("wss://broadcastlv.chat.bilibili.com:2245/sub").await
    else {
        let mut s = manager.inner.lock().expect("platform lock poisoned");
        s.status.connected = false;
        s.status.state = "error".to_owned();
        s.status.detail = "B站 WebSocket 连接失败，可改用浏览器扩展桥".to_owned();
        return;
    };

    let (mut write, mut read) = ws_stream.split();
    let room_num: u64 = real_room.parse().unwrap_or(0);
    let auth_body = json!({
        "uid": 0,
        "roomid": room_num,
        "protover": 2,
        "platform": "web",
        "type": 2
    })
    .to_string();
    if write
        .send(Message::Binary(
            encode_bili_packet(7, auth_body.as_bytes()).into(),
        ))
        .await
        .is_err()
    {
        return;
    }

    {
        let mut s = manager.inner.lock().expect("platform lock poisoned");
        s.status.connected = true;
        s.status.state = "connected".to_owned();
        s.status.detail = format!("已直连 B站房间 {real_room}");
    }

    let mut hb = tokio::time::interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = &mut abort => break,
            _ = hb.tick() => {
                if write.send(Message::Binary(encode_bili_packet(2, b"[object Object]").into())).await.is_err() {
                    break;
                }
            }
            msg = read.next() => {
                match msg {
                    Some(Ok(Message::Binary(bytes))) => {
                        let now = chrono_ms();
                        let events = decode_bili_frames(&bytes, &real_room, now);
                        manager.emit_events_through_aggregator(&app, &bridge, events, now);
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}

async fn resolve_real_bili_room(room_id: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let resp = client
        .get(format!(
            "https://api.live.bilibili.com/room/v1/Room/room_init?id={room_id}"
        ))
        .send()
        .await
        .ok()?
        .json::<Value>()
        .await
        .ok()?;
    resp.get("data")?
        .get("room_id")?
        .as_u64()
        .map(|n| n.to_string())
}

fn chrono_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_bili_guard_buy_and_super_chat_packets() {
        let guard_json = serde_json::to_vec(&json!({
            "cmd": "GUARD_BUY",
            "data": { "uid": 7788, "username": "大舰长", "guard_level": 3, "gift_name": "舰长" }
        }))
        .unwrap();
        let pkt = encode_bili_packet(5, &guard_json);
        let events = decode_bili_frames(&pkt, "21452505", 9000);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, AssistantEventType::Subscribe);
        assert_eq!(events[0].subscribe.as_ref().unwrap().tier, "captain");

        let sc_json = serde_json::to_vec(&json!({
            "cmd": "SUPER_CHAT_MESSAGE",
            "data": { "uid": 99, "price": 50, "message": "跳极乐净土!", "user_info": { "uname": "金主" } }
        }))
        .unwrap();
        let sc_ev =
            map_bili_command(&serde_json::from_slice(&sc_json).unwrap(), "21452505", 9100).unwrap();
        assert_eq!(sc_ev.event_type, AssistantEventType::Gift);
        assert_eq!(sc_ev.gift.as_ref().unwrap().diamond_count, 500);
        assert_eq!(sc_ev.content.as_deref(), Some("跳极乐净土!"));
    }
}
