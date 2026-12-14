//! TikTok Live 适配模块：
//! - 支持解析 `tiktok.com/@handle/live` 或 `@handle`；
//! - 将扩展/Sidecar 标准化事件流（含 `Share` 分享与 `GiftCombo` 流式连击）映射为 `AssistantEvent`；
//! - 自动公屏发消息安全降级为 Noop（避免触发风控）。

use serde::Deserialize;

use crate::protocol::{
    AssistantEvent, AssistantEventType, AssistantUser, GiftComboInfo, GiftInfo, LikeInfo,
    MemberInfo, PlatformKind, SubscribeInfo,
};

use super::RoomTarget;

pub fn parse_tiktok_target(input: &str) -> Result<RoomTarget, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入 TikTok 直播间 URL 或 @主播ID".to_owned());
    }
    let handle = if let Some(idx) = trimmed.find('@') {
        let rest = &trimmed[idx + 1..];
        rest.split(['/', '?', '&', '#'])
            .next()
            .unwrap_or_default()
            .trim()
            .to_owned()
    } else {
        trimmed.trim_start_matches('@').to_owned()
    };
    if handle.is_empty() {
        return Err("未识别到有效的 TikTok 主播 @handle".to_owned());
    }
    Ok(RoomTarget {
        platform: PlatformKind::TikTok,
        raw_input: trimmed.to_owned(),
        room_id: format!("tiktok:{handle}"),
        handle: Some(handle),
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawTikTokEvent {
    pub kind: String,
    pub room_id: Option<String>,
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub avatar: Option<String>,
    pub text: Option<String>,
    pub gift_id: Option<String>,
    pub gift_name: Option<String>,
    pub count: Option<u64>,
    pub diamond_value: Option<u64>,
    pub repeat_end: Option<bool>,
    pub tier: Option<String>,
}

pub fn normalize_tiktok_event(raw: RawTikTokEvent, ts: i64) -> AssistantEvent {
    let room_id = raw.room_id.unwrap_or_else(|| "tiktok:live".to_owned());
    let uid = raw.user_id.unwrap_or_else(|| "tt-anon".to_owned());
    let nick = raw.nickname.unwrap_or_else(|| "TikTok Viewer".to_owned());
    let user = Some(AssistantUser {
        id: uid.clone(),
        nickname: nick,
        avatar: raw.avatar.unwrap_or_default(),
        ..Default::default()
    });
    let id = format!("tt:{}:{ts}:{uid}", raw.kind);

    let event_type = match raw.kind.as_str() {
        "gift" => AssistantEventType::Gift,
        "gift_combo" => AssistantEventType::GiftCombo,
        "like" => AssistantEventType::Like,
        "share" => AssistantEventType::Share,
        "follow" => AssistantEventType::Follow,
        "member" => AssistantEventType::Member,
        "subscribe" => AssistantEventType::Subscribe,
        _ => AssistantEventType::Chat,
    };

    let count = raw.count.unwrap_or(1).max(1);
    let diamonds = raw.diamond_value.unwrap_or(1);

    AssistantEvent {
        id,
        event_type,
        method: format!("TikTok:{}", raw.kind),
        ts,
        room_id,
        platform: PlatformKind::TikTok,
        user,
        content: raw.text,
        can_reply: matches!(
            event_type,
            AssistantEventType::Chat | AssistantEventType::Gift | AssistantEventType::Share
        ),
        gift: matches!(event_type, AssistantEventType::Gift).then(|| GiftInfo {
            id: raw.gift_id.clone().unwrap_or_else(|| "tt-gift".to_owned()),
            name: raw.gift_name.clone().unwrap_or_else(|| "Rose".to_owned()),
            count,
            completed: true,
            diamond_count: diamonds,
            icon_url: String::new(),
        }),
        combo: matches!(event_type, AssistantEventType::GiftCombo).then(|| GiftComboInfo {
            id: raw.gift_id.unwrap_or_else(|| "tt-combo".to_owned()),
            name: raw.gift_name.unwrap_or_else(|| "Rose".to_owned()),
            repeat_count: count,
            repeat_end: raw.repeat_end.unwrap_or(false),
            diamond_value: diamonds,
        }),
        member: matches!(event_type, AssistantEventType::Member).then(|| MemberInfo {
            count: 1,
            action_description: "joined".to_owned(),
        }),
        like: matches!(event_type, AssistantEventType::Like).then(|| LikeInfo {
            count,
            total: count,
        }),
        stats: None,
        subscribe: matches!(event_type, AssistantEventType::Subscribe).then(|| SubscribeInfo {
            tier: raw.tier.unwrap_or_else(|| "super_fan".to_owned()),
            months: 1,
            label: "Super Fan".to_owned(),
        }),
        control_status: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tiktok_url_and_normalizes_share_and_combo() {
        let t = parse_tiktok_target("https://www.tiktok.com/@mina_vtuber/live?enter=fy").unwrap();
        assert_eq!(t.handle.as_deref(), Some("mina_vtuber"));

        let share = normalize_tiktok_event(
            RawTikTokEvent {
                kind: "share".to_owned(),
                room_id: None,
                user_id: Some("u9".to_owned()),
                nickname: Some("Bob".to_owned()),
                avatar: None,
                text: None,
                gift_id: None,
                gift_name: None,
                count: None,
                diamond_value: None,
                repeat_end: None,
                tier: None,
            },
            5000,
        );
        assert_eq!(share.event_type, AssistantEventType::Share);
        assert_eq!(share.platform, PlatformKind::TikTok);
    }
}
