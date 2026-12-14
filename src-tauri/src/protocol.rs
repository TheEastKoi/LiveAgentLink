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
    #[prost(int64, optional, tag = "2")]
    log_id: Option<i64>,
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
    #[prost(string, tag = "5")]
    internal_ext: String,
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
    #[prost(message, optional, tag = "21")]
    icon: Option<Image>,
}

#[derive(Clone, PartialEq, ProstMessage)]
struct GiftMessage {
    #[prost(message, optional, tag = "1")]
    common: Option<Common>,
    #[prost(uint64, tag = "2")]
    gift_id: u64,
    #[prost(uint64, tag = "4")]
    group_count: u64,
    #[prost(uint64, tag = "5")]
    repeat_count: u64,
    #[prost(uint64, tag = "6")]
    combo_count: u64,
    #[prost(message, optional, tag = "7")]
    user: Option<User>,
    #[prost(uint32, tag = "9")]
    repeat_end: u32,
    // 注意：tag 11 是 group_id（抖音的组合/队伍 id，接近时间戳大小的随机数），
    // 不是「组队数量」；tag 12 是 incomeTaskgifts（varint），真正的 GiftStruct 在 tag 15
    #[prost(uint64, tag = "11")]
    group_id: u64,
    #[prost(uint64, tag = "12")]
    income_taskgifts: u64,
    #[prost(message, optional, tag = "15")]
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformKind {
    #[default]
    Douyin,
    #[serde(rename = "tiktok")]
    TikTok,
    Bilibili,
    Xiaohongshu,
    Mock,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssistantEventType {
    Chat,
    Gift,
    GiftCombo,
    Member,
    Follow,
    Like,
    Stats,
    Control,
    Share,
    Subscribe,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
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
    #[serde(default)]
    pub icon_url: String,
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
pub struct GiftComboInfo {
    pub id: String,
    pub name: String,
    pub repeat_count: u64,
    pub repeat_end: bool,
    pub diamond_value: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeInfo {
    pub tier: String,
    pub months: u32,
    pub label: String,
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
    #[serde(default)]
    pub platform: PlatformKind,
    pub user: Option<AssistantUser>,
    pub content: Option<String>,
    pub can_reply: bool,
    pub gift: Option<GiftInfo>,
    #[serde(default)]
    pub combo: Option<GiftComboInfo>,
    pub member: Option<MemberInfo>,
    pub like: Option<LikeInfo>,
    pub stats: Option<StatsInfo>,
    #[serde(default)]
    pub subscribe: Option<SubscribeInfo>,
    pub control_status: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodeResult {
    pub events: Vec<AssistantEvent>,
    pub unknown: Vec<String>,
    pub payload_type: String,
    pub cursor: String,
    pub internal_ext: String,
    pub log_id: Option<i64>,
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

/// 把用户昵称转换成适合 TTS 朗读的形式。
///
/// 规则：
/// 1. 去掉 emoji 和符号（TTS 读不出或读错），字母/汉字/数字保留；
/// 2. 中英文、数字切换处插入空格断词，避免粘连误读（如 `Alex大鱼` → `Alex 大鱼`）；
/// 3. 系统生成的「用户 + 长数字」匿名昵称（读数字无意义且冗长）→ 「这位观众」；
/// 4. 有效字符超过 8 个 → 截断并加「等」，控制播报时长。
pub fn tts_nickname(raw: &str) -> String {
    fn class(character: char) -> u8 {
        if character.is_ascii_alphabetic() {
            1
        } else if character.is_ascii_digit() {
            2
        } else {
            0 // CJK 及其他字母文字
        }
    }
    let normalized: String = raw
        .chars()
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect();
    let compact: String = normalized.split_whitespace().collect::<Vec<_>>().join("");
    if compact.is_empty() {
        return "这位观众".to_owned();
    }
    let digits = compact.trim_start_matches("用户");
    if !digits.is_empty()
        && digits.len() < compact.len()
        && digits.chars().all(|character| character.is_ascii_digit())
        && digits.chars().count() >= 5
    {
        return "这位观众".to_owned();
    }
    const SEPARATOR: u8 = 3;
    let mut output = String::new();
    let mut previous: Option<u8> = None;
    let mut count = 0usize;
    for character in raw.chars() {
        let current = if character.is_alphanumeric() {
            class(character)
        } else {
            SEPARATOR
        };
        if current == SEPARATOR {
            previous = Some(SEPARATOR);
            continue;
        }
        if previous.is_some_and(|value| value != current) {
            output.push(' ');
        }
        previous = Some(current);
        count += 1;
        if count > 8 {
            output.push_str(" 等");
            break;
        }
        output.push(character);
    }
    let output = output.trim();
    if output.is_empty() {
        "这位观众".to_owned()
    } else {
        output.to_owned()
    }
}

/// 把弹幕内容清理成适合 TTS 朗读的文本。
///
/// 规则：
/// 1. 去掉方括号表情码（抖音小表情是 `[捂脸]`/`【比心】` 这种形式，整组丢弃，不读表情名）；
/// 2. 去掉 emoji 和符号（保留汉字/字母/数字与常用标点，URL 这类 ASCII 文本可正常读）；
/// 3. 同一字符连续出现超过 3 次时截断为 3 个（防 "666666"、刷屏复读拉长播报）；
/// 4. 清理后为空（整句都是表情）时返回空串，调用方应跳过播报。
pub fn tts_content(raw: &str) -> String {
    fn readable(character: char) -> bool {
        character.is_alphanumeric()
            || character.is_ascii_punctuation()
            || character == ' '
            || matches!(
                character,
                '，' | '。'
                    | '！'
                    | '？'
                    | '、'
                    | '；'
                    | '：'
                    | '…'
                    | '—'
                    | '～'
                    | '「'
                    | '」'
                    | '『'
                    | '』'
                    | '（'
                    | '）'
                    | '《'
                    | '》'
                    | '·'
            )
    }
    // 第一遍：整组丢掉方括号表情码（`[捂脸]`、`【比心】`），里面的表情名不读出来。
    // 判定：括号内容 1~8 个字符、不含字母/数字/空格，视为表情码；否则原样保留
    // （ readable() 后续仍会丢掉括号本身，但内容会正常朗读）。
    let mut stage1 = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut index = 0usize;
    while index < chars.len() {
        let open = chars[index];
        let close = if open == '[' {
            Some(']')
        } else if open == '【' {
            Some('】')
        } else {
            None
        };
        if let Some(close) = close {
            let mut end = index + 1;
            while end < chars.len() && chars[end] != close && end - index <= 9 {
                end += 1;
            }
            let inner = &chars[index + 1..end];
            let is_emoji_code = end < chars.len()
                && chars[end] == close
                && !inner.is_empty()
                && inner.len() <= 8
                && inner
                    .iter()
                    .all(|character| !character.is_ascii_alphanumeric() && *character != ' ');
            if is_emoji_code {
                index = end + 1;
                continue;
            }
        }
        stage1.push(open);
        index += 1;
    }
    let mut output = String::new();
    let mut previous: Option<char> = None;
    let mut run = 0usize;
    for character in stage1.chars() {
        if !readable(character) {
            previous = None;
            run = 0;
            continue;
        }
        if previous == Some(character) {
            run += 1;
            if run > 2 {
                continue;
            }
        } else {
            previous = Some(character);
            run = 0;
        }
        output.push(character);
    }
    output.split_whitespace().collect::<Vec<_>>().join(" ")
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
        platform: PlatformKind::Douyin,
        user,
        content: None,
        can_reply: true,
        gift: None,
        combo: None,
        member: None,
        like: None,
        stats: None,
        subscribe: None,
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

/// 应用层心跳帧：WebcastPushFrame{payload_type:"hb"}（网页端同款，10 秒一次）
pub fn encode_hb_frame() -> Vec<u8> {
    PushFrame {
        log_id: None,
        payload_encoding: String::new(),
        payload_type: "hb".to_owned(),
        payload: Vec::new(),
    }
    .encode_to_vec()
}

/// 应用层 ack 帧：服务端在 Response.need_ack 时要求回执。
/// 与网页端/Go 参考库一致：payload 回传 Response 下发的 internal_ext，并带上帧的 log_id。
pub fn encode_ack_frame(internal_ext: &str, log_id: Option<i64>) -> Vec<u8> {
    PushFrame {
        log_id,
        payload_encoding: String::new(),
        payload_type: "ack".to_owned(),
        payload: internal_ext.as_bytes().to_vec(),
    }
    .encode_to_vec()
}

pub fn decode_frame(input: &[u8]) -> Result<DecodeResult, String> {
    let frame = PushFrame::decode(input).map_err(|error| format!("PushFrame 解码失败：{error}"))?;
    let mut result = DecodeResult {
        events: Vec::new(),
        unknown: Vec::new(),
        payload_type: frame.payload_type,
        cursor: String::new(),
        internal_ext: String::new(),
        log_id: frame.log_id,
        need_ack: false,
    };
    if frame.payload.is_empty() {
        return Ok(result);
    }
    let payload = maybe_decompress(&frame.payload)?;
    let response = WireResponse::decode(payload.as_slice())
        .map_err(|error| format!("Response 解码失败：{error}"))?;
    result.cursor = response.cursor;
    result.internal_ext = response.internal_ext;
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
            "WebcastGiftMessage" => match GiftMessage::decode(body.as_slice()) {
                Ok(data) => {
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
                        .clamp(1, 9999);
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
                        icon_url: data
                            .gift
                            .as_ref()
                            .and_then(|gift| {
                                gift.image
                                    .as_ref()
                                    .or(gift.icon.as_ref())
                                    .and_then(|image| {
                                        image.url_list.iter().find(|url| !url.is_empty()).cloned()
                                    })
                            })
                            .unwrap_or_default(),
                    });
                    Some(output)
                }
                Err(error) => {
                    eprintln!("[protocol] WebcastGiftMessage decode failed: {error}");
                    None
                }
            },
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
            internal_ext: "internal_src:dim".to_owned(),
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
            log_id: Some(7),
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
    fn internal_ext_and_log_id_roundtrip_and_ack_payload() {
        let input = frame(Vec::new(), false);
        let result = decode_frame(&input).unwrap();
        assert_eq!(result.internal_ext, "internal_src:dim");
        assert_eq!(result.log_id, Some(7));

        // 与 Go 参考库一致：ack 帧 payload = internal_ext，log_id 回传
        let ack = encode_ack_frame(&result.internal_ext, result.log_id);
        let decoded = PushFrame::decode(ack.as_slice()).unwrap();
        assert_eq!(decoded.payload_type, "ack");
        assert_eq!(decoded.payload, b"internal_src:dim");
        assert_eq!(decoded.log_id, Some(7));
    }

    #[test]
    fn gift_combo_waits_for_final_frame() {
        let gift = GiftMessage {
            common: common(),
            gift_id: 463,
            group_count: 0,
            repeat_count: 3,
            combo_count: 3,
            user: None,
            repeat_end: 0,
            group_id: 0,
            income_taskgifts: 0,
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
    fn gift_message_with_income_taskgifts_tag12_and_gift_struct_tag15_decodes() {
        let gift = GiftMessage {
            common: common(),
            gift_id: 999,
            group_count: 2,
            repeat_count: 1,
            combo_count: 1,
            user: Some(User {
                id: 42,
                nickname: "小老板".to_owned(),
                level: 10,
                avatar_thumb: None,
                follow_info: None,
                pay_grade: None,
                fans_club: None,
            }),
            repeat_end: 1,
            group_id: 1794682836,
            income_taskgifts: 5,
            gift: Some(GiftStruct {
                image: None,
                describe: "送出火箭".to_owned(),
                id: 999,
                diamond_count: 10001,
                name: "火箭".to_owned(),
                icon: Some(Image {
                    url_list: vec!["https://example.com/rocket.png".to_owned()],
                }),
            }),
        };
        let input = frame(
            vec![WireMessage {
                method: "WebcastGiftMessage".to_owned(),
                payload: gift.encode_to_vec(),
            }],
            true,
        );
        let result = decode_frame(&input).unwrap();
        assert!(result.unknown.is_empty());
        assert_eq!(result.events.len(), 1);
        let ev = &result.events[0];
        assert_eq!(ev.event_type, AssistantEventType::Gift);
        let info = ev.gift.as_ref().expect("gift info decoded");
        assert_eq!(info.id, "999");
        assert_eq!(info.name, "火箭");
        assert_eq!(info.count, 2);
        assert_eq!(info.diamond_count, 10001);
        assert_eq!(info.icon_url, "https://example.com/rocket.png");
        assert!(info.completed);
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

    #[test]
    fn tts_nickname_handles_mixed_scripts() {
        assert_eq!(tts_nickname("Alex大鱼"), "Alex 大鱼");
        assert_eq!(tts_nickname("版本不操心v2"), "版本不操心 v 2");
        assert_eq!(tts_nickname("用户520快乐"), "用户 520 快乐");
        assert_eq!(tts_nickname("Big🐟Fish!!"), "Big Fish");
    }

    #[test]
    fn tts_nickname_handles_anonymous_and_long_names() {
        assert_eq!(tts_nickname("用户9710801669204"), "这位观众");
        assert_eq!(tts_nickname(""), "这位观众");
        assert_eq!(tts_nickname("🎉🎉"), "这位观众");
        assert_eq!(
            tts_nickname("这是一个特别特别长的昵称"),
            "这是一个特别特别 等"
        );
        assert_eq!(tts_nickname("鑫鹏"), "鑫鹏");
    }

    #[test]
    fn tts_content_strips_emojis_and_symbols() {
        assert_eq!(tts_content("外星人👽👽👽"), "外星人");
        assert_eq!(tts_content("好👍的🎉"), "好的");
        assert_eq!(tts_content("👽👽👽"), "");
        assert_eq!(tts_content("来看★直播™"), "来看直播");
    }

    #[test]
    fn tts_content_caps_repeated_characters() {
        assert_eq!(tts_content("哈哈哈哈哈哈哈哈"), "哈哈哈");
        assert_eq!(tts_content("66666666"), "666");
        assert_eq!(tts_content("真的吗？？？？？"), "真的吗？？？");
    }

    #[test]
    fn tts_content_keeps_punctuation_and_urls() {
        assert_eq!(tts_content("主播好，几点下播？!"), "主播好，几点下播？!");
        assert_eq!(
            tts_content("网址 www.baidu.com/abc"),
            "网址 www.baidu.com/abc"
        );
    }

    #[test]
    fn tts_content_strips_bracket_emoji_codes() {
        // 抖音小表情是 [捂脸] 这种表情码，整组丢弃，不读表情名
        assert_eq!(
            tts_content("隔壁阿伟有钢化[捂脸][捂脸][捂脸][捂脸]"),
            "隔壁阿伟有钢化"
        );
        assert_eq!(tts_content("主播好[比心]【玫瑰】"), "主播好");
        assert_eq!(tts_content("[捂脸][笑哭]"), "");
        // 方括号里是带字母/数字/空格或超长的内容时不当作表情码，原样保留（括号本就可读）
        assert_eq!(tts_content("坐标[33,44]"), "坐标[33,44]");
        assert_eq!(
            tts_content("这有个[超长超长的括号内容]哦"),
            "这有个[超长超长的括号内容]哦"
        );
    }
}
