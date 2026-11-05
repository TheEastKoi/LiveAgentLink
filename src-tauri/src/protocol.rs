use std::{
    io::Read,
    sync::atomic::{AtomicU64, Ordering},
};

use flate2::read::GzDecoder;
use prost::Message as ProstMessage;
use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, ProstMessage)]
struct Image {
    #[prost(string, repeated, tag = "1")]
    url_list: Vec<String>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct TextContent {
    #[prost(string, tag = "2")]
    default_pattern: String,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct FollowInfo {
    #[prost(uint64, tag = "3")]
    follow_status: u64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct PayGrade {
    #[prost(uint64, tag = "6")]
    level: u64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct FansClubData {
    #[prost(string, tag = "1")]
    club_name: String,
    #[prost(uint32, tag = "2")]
    level: u32,
    #[prost(uint32, tag = "3")]
    user_fans_club_status: u32,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct FansClub {
    #[prost(message, optional, tag = "1")]
    data: Option<FansClubData>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct User {
    #[prost(uint64, tag = "1")]
    id: u64,
    #[prost(string, tag = "3")]
    nickname: String,
    #[prost(uint64, tag = "6")]
    level: u64,
    #[prost(message, optional, tag = "9")]
    avatar_thumb: Option<Image>,
    #[prost(message, optional, tag = "22")]
    follow_info: Option<FollowInfo>,
    #[prost(message, optional, tag = "23")]
    pay_grade: Option<PayGrade>,
    #[prost(message, optional, tag = "24")]
    fans_club: Option<FansClub>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct Common {
    #[prost(string, tag = "1")]
    method: String,
    #[prost(uint64, tag = "2")]
    msg_id: u64,
    #[prost(uint64, tag = "3")]
    room_id: u64,
    #[prost(uint64, tag = "4")]
    create_time: u64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct PushFrame {
    #[prost(string, tag = "6")]
    payload_encoding: String,
    #[prost(string, tag = "7")]
    payload_type: String,
    #[prost(bytes = "vec", tag = "8")]
    payload: Vec<u8>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct WireMessage {
    #[prost(string, tag = "1")]
    method: String,
    #[prost(bytes = "vec", tag = "2")]
    payload: Vec<u8>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct WireResponse {
    #[prost(message, repeated, tag = "1")]
    messages: Vec<WireMessage>,
    #[prost(string, tag = "2")]
    cursor: String,
    #[prost(bool, tag = "9")]
    need_ack: bool,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ChatMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(message, optional, tag = "2")]
    user: Option<User>,
    #[prost(string, tag = "3")]
    content: String,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct EmojiChatMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(message, optional, tag = "2")]
    user: Option<User>,
    #[prost(message, optional, tag = "4")]
    emoji_content: Option<TextContent>,
    #[prost(string, tag = "5")]
    default_content: String,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct GiftStruct {
    #[prost(message, optional, tag = "1")]
    image: Option<Image>,
    #[prost(string, tag = "2")]
    describe: String,
    #[prost(uint64, tag = "5")]
    id: u64,
    #[prost(uint64, tag = "12")]
    diamond_count: u64,
    #[prost(string, tag = "16")]
    name: String,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct GiftMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(uint64, tag = "2")]
    gift_id: u64,
    #[prost(uint64, tag = "5")]
    repeat_count: u64,
    #[prost(uint64, tag = "6")]
    combo_count: u64,
    #[prost(message, optional, tag = "7")]
    user: Option<User>,
    #[prost(uint32, tag = "9")]
    repeat_end: u32,
    #[prost(uint64, tag = "11")]
    group_count: u64,
    #[prost(message, optional, tag = "12")]
    gift: Option<GiftStruct>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct MemberMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(message, optional, tag = "2")]
    user: Option<User>,
    #[prost(uint64, tag = "3")]
    member_count: u64,
    #[prost(string, tag = "11")]
    action_description: String,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct LikeMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(uint64, tag = "2")]
    count: u64,
    #[prost(uint64, tag = "3")]
    total: u64,
    #[prost(message, optional, tag = "5")]
    user: Option<User>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct SocialMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(message, optional, tag = "2")]
    user: Option<User>,
    #[prost(uint64, tag = "4")]
    action: u64,
    #[prost(uint64, tag = "6")]
    follow_count: u64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct RoomUserSeqMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(int64, tag = "3")]
    total: i64,
    #[prost(int64, tag = "7")]
    total_user: i64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct RoomStatsMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(string, tag = "4")]
    display_long: String,
    #[prost(uint64, tag = "9")]
    total: u64,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct ControlMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(uint32, tag = "2")]
    status: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssistantEventType {
    Chat,
    Gift,
    Member,
    Follow,
    Like,
    Stats,
    Control,
    Share,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantUser {
    pub id: String,
    pub nickname: String,
    pub avatar: String,
    pub level: u64,
    pub follow_status: u64,
    pub fans_club: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GiftInfo {
    pub id: String,
    pub name: String,
    pub count: u64,
    pub completed: bool,
    pub diamond_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemberInfo {
    pub count: u64,
    pub action_description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LikeInfo {
    pub count: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsInfo {
    pub online: u64,
    pub cumulative: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantEvent {
    pub id: String,
    #[serde(rename = "type")]
    pub event_type: AssistantEventType,
    pub method: String,
    pub ts: i64,
    pub room_id: String,
    pub user: Option<AssistantUser>,
    pub content: Option<String>,
    pub can_reply: bool,
    pub gift: Option<GiftInfo>,
    pub member: Option<MemberInfo>,
    pub like: Option<LikeInfo>,
    pub stats: Option<StatsInfo>,
    pub control_status: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodeResult {
    pub events: Vec<AssistantEvent>,
    pub unknown: Vec<String>,
    pub payload_type: String,
    pub cursor: String,
    pub need_ack: bool,
}

static FALLBACK_SEQ: AtomicU64 = AtomicU64::new(1);

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn timestamp(value: u64) -> i64 {
    if value > 1_000_000_000_000 {
        value as i64
    } else if value > 1_000_000_000 {
        (value * 1000) as i64
    } else {
        now_ms()
    }
}

fn base(method: &str, common: Option<&Common>) -> (String, i64, String) {
    let msg_id = common.map(|item| item.msg_id).unwrap_or_default();
    let id = if msg_id > 0 {
        format!("{method}:{msg_id}")
    } else {
        format!(
            "{method}:anon:{}",
            FALLBACK_SEQ.fetch_add(1, Ordering::Relaxed)
        )
    };
    (
        id,
        timestamp(common.map(|item| item.create_time).unwrap_or_default()),
        common
            .map(|item| item.room_id.to_string())
            .unwrap_or_default(),
    )
}

fn normalize_user(user: Option<&User>) -> Option<AssistantUser> {
    let user = user?;
    if user.id == 0 && user.nickname.trim().is_empty() {
        return None;
    }
    let fans_club = user
        .fans_club
        .as_ref()
        .and_then(|club| club.data.as_ref())
        .filter(|club| !club.club_name.is_empty())
        .map(|club| format!("{} · {}", club.club_name, club.level));
    Some(AssistantUser {
        id: user.id.to_string(),
        nickname: if user.nickname.trim().is_empty() {
            "观众".to_owned()
        } else {
            user.nickname.trim().to_owned()
        },
        avatar: user
            .avatar_thumb
            .as_ref()
            .and_then(|image| image.url_list.iter().find(|url| !url.is_empty()).cloned())
            .unwrap_or_default(),
        level: user.level,
        follow_status: user
            .follow_info
            .as_ref()
            .map(|info| info.follow_status)
            .unwrap_or_default(),
        fans_club,
    })
}

fn event(
    method: &str,
    common: Option<&Common>,
    event_type: AssistantEventType,
    user: Option<AssistantUser>,
) -> AssistantEvent {
    let (id, ts, room_id) = base(method, common);
    AssistantEvent {
        id,
        event_type,
        method: method.to_owned(),
        ts,
        room_id,
        user,
        content: None,
        can_reply: true,
        gift: None,
        member: None,
        like: None,
        stats: None,
        control_status: None,
    }
}

fn gift_name(id: u64, gift: Option<&GiftStruct>) -> String {
    let raw = gift
        .map(|item| {
            if item.name.is_empty() {
                item.describe.as_str()
            } else {
                item.name.as_str()
            }
        })
        .unwrap_or_default();
    if !raw.is_empty() && raw != "礼物" {
        return raw.to_owned();
    }
    match id {
        164 => "抖音",
        165 => "棒棒糖",
        463 => "小心心",
        511 => "抖音1号",
        785 => "比心",
        789 => "嘉年华",
        2001 => "玫瑰",
        2002 => "大啤酒",
        2006 => "鲜花",
        _ => "礼物",
    }
    .to_owned()
}

fn parse_count_text(text: &str) -> u64 {
    let mut number = String::new();
    for character in text.chars() {
        if character.is_ascii_digit() || character == '.' {
            number.push(character);
        } else if !number.is_empty() {
            break;
        }
    }
    let base = number.parse::<f64>().unwrap_or_default();
    let unit = if text.contains('亿') {
        100_000_000.0
    } else if text.contains('万') {
        10_000.0
    } else {
        1.0
    };
    (base * unit).max(0.0).round() as u64
}

fn maybe_decompress(payload: &[u8]) -> Result<Vec<u8>, String> {
    if payload.starts_with(&[0x1f, 0x8b]) {
        let mut output = Vec::new();
        GzDecoder::new(payload)
            .read_to_end(&mut output)
            .map_err(|error| format!("gzip 解压失败：{error}"))?;
        Ok(output)
    } else {
        Ok(payload.to_vec())
    }
}

pub fn decode_frame(input: &[u8]) -> Result<DecodeResult, String> {
    let frame = PushFrame::decode(input).map_err(|error| format!("PushFrame 解码失败：{error}"))?;
    let mut result = DecodeResult {
        events: Vec::new(),
        unknown: Vec::new(),
        payload_type: frame.payload_type,
        cursor: String::new(),
        need_ack: false,
    };
    if frame.payload.is_empty() {
        return Ok(result);
    }
    let payload = maybe_decompress(&frame.payload)?;
    let response = WireResponse::decode(payload.as_slice())
        .map_err(|error| format!("Response 解码失败：{error}"))?;
    result.cursor = response.cursor;
    result.need_ack = response.need_ack;

    for message in response.messages {
        let method = message.method;
        let body = match maybe_decompress(&message.payload) {
            Ok(body) => body,
            Err(_) => {
                result.unknown.push(method);
                continue;
            }
        };
        let common: fn(&Option<Common>) -> Option<&Common> = |value| value.as_ref();
        let decoded = match method.as_str() {
            "WebcastChatMessage" => ChatMessage::decode(body.as_slice()).ok().map(|data| {
                let mut output = event(
                    &method,
                    common(&data.common),
                    AssistantEventType::Chat,
                    normalize_user(data.user.as_ref()),
                );
                output.content = Some(data.content.trim().to_owned());
                output
            }),
            "WebcastEmojiChatMessage" => {
                EmojiChatMessage::decode(body.as_slice()).ok().map(|data| {
                    let mut output = event(
                        &method,
                        common(&data.common),
                        AssistantEventType::Chat,
                        normalize_user(data.user.as_ref()),
                    );
                    output.content = Some(
                        data.emoji_content
                            .map(|content| content.default_pattern)
                            .filter(|content| !content.is_empty())
                            .unwrap_or_else(|| {
                                if data.default_content.is_empty() {
                                    "[表情]".to_owned()
                                } else {
                                    data.default_content
                                }
                            }),
                    );
                    output
                })
            }
            "WebcastGiftMessage" => GiftMessage::decode(body.as_slice()).ok().map(|data| {
                let mut output = event(
                    &method,
                    common(&data.common),
                    AssistantEventType::Gift,
                    normalize_user(data.user.as_ref()),
                );
                let gift_id = if data.gift_id > 0 {
                    data.gift_id
                } else {
                    data.gift.as_ref().map(|gift| gift.id).unwrap_or_default()
                };
                let count = data
                    .repeat_count
                    .max(data.combo_count)
                    .max(data.group_count)
                    .max(1);
                let completed = data.repeat_end != 0;
                output.can_reply = completed || count <= 1;
                output.gift = Some(GiftInfo {
                    id: gift_id.to_string(),
                    name: gift_name(gift_id, data.gift.as_ref()),
                    count,
                    completed,
                    diamond_count: data
                        .gift
                        .as_ref()
                        .map(|gift| gift.diamond_count)
                        .unwrap_or_default(),
                });
                output
            }),
            "WebcastMemberMessage" => MemberMessage::decode(body.as_slice()).ok().map(|data| {
                let mut output = event(
                    &method,
                    common(&data.common),
                    AssistantEventType::Member,
                    normalize_user(data.user.as_ref()),
                );
                output.member = Some(MemberInfo {
                    count: data.member_count,
                    action_description: data.action_description,
                });
                output
            }),
            "WebcastLikeMessage" => LikeMessage::decode(body.as_slice()).ok().map(|data| {
                let mut output = event(
                    &method,
                    common(&data.common),
                    AssistantEventType::Like,
                    normalize_user(data.user.as_ref()),
                );
                output.like = Some(LikeInfo {
                    count: data.count,
                    total: data.total,
                });
                output
            }),
            "WebcastSocialMessage" => SocialMessage::decode(body.as_slice()).ok().map(|data| {
                event(
                    &method,
                    common(&data.common),
                    if data.action == 1 || data.follow_count > 0 {
                        AssistantEventType::Follow
                    } else {
                        AssistantEventType::Share
                    },
                    normalize_user(data.user.as_ref()),
                )
            }),
            "WebcastRoomUserSeqMessage" => {
                RoomUserSeqMessage::decode(body.as_slice())
                    .ok()
                    .map(|data| {
                        let mut output = event(
                            &method,
                            common(&data.common),
                            AssistantEventType::Stats,
                            None,
                        );
                        output.stats = Some(StatsInfo {
                            online: data.total.max(0) as u64,
                            cumulative: data.total_user.max(0) as u64,
                            text: String::new(),
                        });
                        output
                    })
            }
            "WebcastRoomStatsMessage" => {
                RoomStatsMessage::decode(body.as_slice()).ok().map(|data| {
                    let mut output = event(
                        &method,
                        common(&data.common),
                        AssistantEventType::Stats,
                        None,
                    );
                    let online = if data.total > 0 {
                        data.total
                    } else {
                        parse_count_text(&data.display_long)
                    };
                    output.stats = Some(StatsInfo {
                        online,
                        cumulative: 0,
                        text: data.display_long,
                    });
                    output
                })
            }
            "WebcastControlMessage" => ControlMessage::decode(body.as_slice()).ok().map(|data| {
                let mut output = event(
                    &method,
                    common(&data.common),
                    AssistantEventType::Control,
                    None,
                );
                output.control_status = Some(data.status);
                output
            }),
            _ => None,
        };
        if let Some(decoded) = decoded {
            result.events.push(decoded);
        } else {
            result.unknown.push(method);
        }
    }
    Ok(result)
}

pub fn room_id_from_url(url: &str) -> String {
    let bytes = url.as_bytes();
    let needle = "room_id=";
    bytes
        .windows(needle.len())
        .position(|window| window == needle.as_bytes())
        .map(|start| {
            url[start + needle.len()..]
                .chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    use super::*;

    fn frame(messages: Vec<WireMessage>, gzip: bool) -> Vec<u8> {
        let payload = WireResponse {
            messages,
            cursor: "cursor-1".to_owned(),
            need_ack: true,
        }
        .encode_to_vec();
        let payload = if gzip {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(&payload).unwrap();
            encoder.finish().unwrap()
        } else {
            payload
        };
        PushFrame {
            payload_encoding: String::new(),
            payload_type: "pb".to_owned(),
            payload,
        }
        .encode_to_vec()
    }

    fn common() -> Option<Common> {
        Some(Common {
            method: String::new(),
            msg_id: 42,
            room_id: 12345,
            create_time: 1_700_000_000,
        })
    }

    #[test]
    fn decodes_gzip_chat_and_normalizes_user() {
        let chat = ChatMessage {
            common: common(),
            user: Some(User {
                id: 99,
                nickname: "小明".to_owned(),
                level: 7,
                avatar_thumb: Some(Image {
                    url_list: vec!["https://image".to_owned()],
                }),
                follow_info: Some(FollowInfo { follow_status: 1 }),
                pay_grade: None,
                fans_club: None,
            }),
            content: " 你好主播 ".to_owned(),
        };
        let input = frame(
            vec![WireMessage {
                method: "WebcastChatMessage".to_owned(),
                payload: chat.encode_to_vec(),
            }],
            true,
        );
        let result = decode_frame(&input).unwrap();
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.events[0].id, "WebcastChatMessage:42");
        assert_eq!(result.events[0].content.as_deref(), Some("你好主播"));
        assert_eq!(result.events[0].user.as_ref().unwrap().follow_status, 1);
        assert!(result.need_ack);
    }

    #[test]
    fn gift_combo_waits_for_final_frame() {
        let gift = GiftMessage {
            common: common(),
            gift_id: 463,
            repeat_count: 3,
            combo_count: 3,
            user: None,
            repeat_end: 0,
            group_count: 0,
            gift: None,
        };
        let input = frame(
            vec![WireMessage {
                method: "WebcastGiftMessage".to_owned(),
                payload: gift.encode_to_vec(),
            }],
            false,
        );
        let result = decode_frame(&input).unwrap();
        let event = &result.events[0];
        assert_eq!(event.gift.as_ref().unwrap().name, "小心心");
        assert_eq!(event.gift.as_ref().unwrap().count, 3);
        assert!(!event.can_reply);
    }

    #[test]
    fn unknown_method_is_reported_without_stopping_other_messages() {
        let input = frame(
            vec![WireMessage {
                method: "WebcastNewMessage".to_owned(),
                payload: vec![1, 2],
            }],
            false,
        );
        let result = decode_frame(&input).unwrap();
        assert!(result.events.is_empty());
        assert_eq!(result.unknown, vec!["WebcastNewMessage"]);
    }

    #[test]
    fn extracts_room_id_from_socket_url() {
        assert_eq!(
            room_id_from_url("wss://example/ws?a=1&room_id=12345&x=0"),
            "12345"
        );
        assert_eq!(room_id_from_url("wss://example/ws"), "");
    }
}
