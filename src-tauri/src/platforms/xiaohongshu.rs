//! 小红书直播适配模块：
//! - 解析 `xiaohongshu.com` / `ark.xiaohongshu.com` 房间地址；
//! - 将扩展只读采集到的标准事件归一化为 `AssistantEvent`（进场 / 弹幕 / 礼物 / 关注 / 点赞 / 分享）。

use serde::Deserialize;

use crate::protocol::{
    AssistantEvent, AssistantEventType, AssistantUser, GiftInfo, LikeInfo, MemberInfo, PlatformKind,
};

use super::RoomTarget;

pub fn parse_xiaohongshu_target(input: &str) -> Result<RoomTarget, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入小红书直播间链接或房间 ID".to_owned());
    }
    let tail = trimmed
        .rsplit('/')
        .next()
        .unwrap_or(trimmed)
        .split(['?', '#'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    let room_id = if tail.is_empty() {
        "xhs-live".to_owned()
    } else {
        format!("xhs:{tail}")
    };
    Ok(RoomTarget {
        platform: PlatformKind::Xiaohongshu,
        raw_input: trimmed.to_owned(),
        room_id,
        handle: None,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawXhsEvent {
    pub kind: String,
    pub room_id: Option<String>,
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub text: Option<String>,
    pub gift_name: Option<String>,
    pub count: Option<u64>,
    pub diamond_value: Option<u64>,
}

pub fn normalize_xiaohongshu_event(raw: RawXhsEvent, ts: i64) -> AssistantEvent {
    let room_id = raw.room_id.unwrap_or_else(|| "xhs:live".to_owned());
    let uid = raw.user_id.unwrap_or_else(|| "xhs-anon".to_owned());
    let nick = raw.nickname.unwrap_or_else(|| "薯友".to_owned());
    let event_type = match raw.kind.as_str() {
        "gift" => AssistantEventType::Gift,
        "member" => AssistantEventType::Member,
        "follow" => AssistantEventType::Follow,
        "like" => AssistantEventType::Like,
        "share" => AssistantEventType::Share,
        _ => AssistantEventType::Chat,
    };
    let count = raw.count.unwrap_or(1).max(1);
    AssistantEvent {
        id: format!("xhs:{}:{ts}:{uid}", raw.kind),
        event_type,
        method: format!("XHS:{}", raw.kind),
        ts,
        room_id,
        platform: PlatformKind::Xiaohongshu,
        user: Some(AssistantUser {
            id: uid,
            nickname: nick,
            ..Default::default()
        }),
        content: raw.text,
        can_reply: !matches!(event_type, AssistantEventType::Like),
        gift: (event_type == AssistantEventType::Gift).then(|| GiftInfo {
            id: "xhs-gift".to_owned(),
            name: raw.gift_name.unwrap_or_else(|| "小红薯".to_owned()),
            count,
            completed: true,
            diamond_count: raw.diamond_value.unwrap_or(1),
            icon_url: String::new(),
        }),
        combo: None,
        member: (event_type == AssistantEventType::Member).then(|| MemberInfo {
            count: 1,
            action_description: "来了".to_owned(),
        }),
        like: (event_type == AssistantEventType::Like).then_some(LikeInfo {
            count,
            total: count,
        }),
        stats: None,
        subscribe: None,
        control_status: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_xiaohongshu_events() {
        let t = parse_xiaohongshu_target("https://www.xiaohongshu.com/live/558899").unwrap();
        assert_eq!(t.room_id, "xhs:558899");
        let ev = normalize_xiaohongshu_event(
            RawXhsEvent {
                kind: "chat".to_owned(),
                room_id: Some(t.room_id),
                user_id: Some("x1".to_owned()),
                nickname: Some("小仙女".to_owned()),
                text: Some("皮肤好好！".to_owned()),
                gift_name: None,
                count: None,
                diamond_value: None,
            },
            7777,
        );
        assert_eq!(ev.platform, PlatformKind::Xiaohongshu);
        assert_eq!(ev.event_type, AssistantEventType::Chat);
    }
}
