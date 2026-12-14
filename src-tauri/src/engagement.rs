use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::{
    assistant::AssistantConfig,
    protocol::{AssistantEvent, AssistantEventType},
};

/// 暖场触发结果：只带触发原因，正文一律由统一生成器产出（不再返回固定话术）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmupTrigger {
    pub reason: String,
}

#[derive(Debug)]
struct WarmupState {
    last_chat_at: i64,
    last_warmup_at: i64,
    times: VecDeque<i64>,
    recent_chats: VecDeque<String>,
}

impl Default for WarmupState {
    fn default() -> Self {
        Self {
            last_chat_at: now_ms(),
            last_warmup_at: 0,
            times: VecDeque::new(),
            recent_chats: VecDeque::new(),
        }
    }
}

#[derive(Debug, Default)]
pub struct WarmupEngine {
    state: std::sync::Mutex<WarmupState>,
}

impl WarmupEngine {
    pub fn on_event(&self, event: &AssistantEvent, now: i64) {
        if event.event_type == AssistantEventType::Chat {
            let mut state = self.state.lock().expect("warmup lock poisoned");
            state.last_chat_at = now;
            if let Some(content) = event.content.as_deref() {
                let content = content.trim();
                if !content.is_empty() {
                    state
                        .recent_chats
                        .push_back(content.chars().take(60).collect());
                    while state.recent_chats.len() > 30 {
                        state.recent_chats.pop_front();
                    }
                }
            }
        }
    }

    /// 最近 30 条弹幕内容，作为生成暖场话术的直播内容上下文
    pub fn recent_chats(&self) -> Vec<String> {
        self.state
            .lock()
            .expect("warmup lock poisoned")
            .recent_chats
            .iter()
            .cloned()
            .collect()
    }

    /// 只负责调度：安静时长、在线人数、最小间隔与每小时上限。
    /// 触发即记账最小间隔，后续生成失败也保留该间隔，避免故障时每个 tick
    /// 重复请求 AI 服务。
    pub fn tick(&self, config: &AssistantConfig, online: u64, now: i64) -> Option<WarmupTrigger> {
        if !config.warmup_enabled {
            return None;
        }
        let mut state = self.state.lock().expect("warmup lock poisoned");
        let low = config.warmup_low_viewer_threshold > 0
            && online > 0
            && online <= config.warmup_low_viewer_threshold;
        let required = if low {
            config.warmup_low_viewer_sec
        } else {
            config.warmup_idle_sec
        }
        .max(10) as i64;
        if now - state.last_chat_at < required * 1000 {
            return None;
        }
        if state.last_warmup_at > 0
            && now - state.last_warmup_at < config.warmup_min_interval_sec as i64 * 1000
        {
            return None;
        }
        while state
            .times
            .front()
            .is_some_and(|time| now - time > 3_600_000)
        {
            state.times.pop_front();
        }
        if state.times.len() >= config.warmup_max_per_hour.max(1) as usize {
            return None;
        }
        state.last_warmup_at = now;
        state.times.push_back(now);
        Some(WarmupTrigger {
            reason: if low { "人少" } else { "无人说话" }.to_owned(),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AudienceRecord {
    pub user_id: String,
    pub nickname: String,
    pub points: u64,
    pub level: u32,
    pub title: String,
    pub day_key: String,
    pub streak: u32,
    pub followed: bool,
    pub last_seen_at: i64,
    pub memories: VecDeque<String>,
    chat_minute: i64,
    chat_points: u64,
    like_minute: i64,
    like_points: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudienceUpdate {
    pub record: AudienceRecord,
    pub gained: u64,
    pub level_up: bool,
}

#[derive(Debug, Default)]
pub struct AudienceEngine {
    records: std::sync::RwLock<HashMap<String, AudienceRecord>>,
}

impl AudienceEngine {
    pub fn new(records: HashMap<String, AudienceRecord>) -> Self {
        Self {
            records: std::sync::RwLock::new(records),
        }
    }

    pub fn list(&self) -> Vec<AudienceRecord> {
        let mut records: Vec<_> = self
            .records
            .read()
            .expect("audience lock poisoned")
            .values()
            .cloned()
            .collect();
        records.sort_by(|a, b| {
            b.points
                .cmp(&a.points)
                .then_with(|| a.nickname.cmp(&b.nickname))
        });
        records
    }

    /// 按用户 ID / map key / 昵称删除观众记录，返回被删除的主键列表与条数
    pub fn remove_returning_keys(&self, user_ids: &[String]) -> (usize, Vec<String>) {
        let targets: std::collections::HashSet<&str> = user_ids
            .iter()
            .map(|id| id.trim())
            .filter(|id| !id.is_empty())
            .collect();
        if targets.is_empty() {
            return (0, Vec::new());
        }
        let mut records = self.records.write().expect("audience lock poisoned");
        let keys_to_remove: Vec<String> = records
            .iter()
            .filter(|(key, record)| {
                targets.contains(key.as_str())
                    || (!record.user_id.is_empty() && targets.contains(record.user_id.as_str()))
                    || (!record.nickname.is_empty() && targets.contains(record.nickname.as_str()))
            })
            .map(|(key, _)| key.clone())
            .collect();
        let mut removed = 0;
        for key in &keys_to_remove {
            if records.remove(key).is_some() {
                removed += 1;
            }
        }
        (removed, keys_to_remove)
    }

    pub fn clear(&self) {
        self.records
            .write()
            .expect("audience lock poisoned")
            .clear();
    }

    #[allow(dead_code)]
    pub fn localized_title_for_level(level: u32, locale: &str) -> &'static str {
        crate::language::localized_level_title(level, locale)
    }

    /// 供小游戏/分享事件奖励额外亲密度积分
    pub fn award_bonus_points(
        &self,
        user_id: &str,
        nickname: &str,
        points: u64,
        now: i64,
    ) -> Option<AudienceUpdate> {
        let key = Self::record_key(user_id, nickname);
        if key.is_empty() || points == 0 {
            return None;
        }
        let mut records = self.records.write().expect("audience lock poisoned");
        let record = records.entry(key).or_insert_with(|| AudienceRecord {
            user_id: user_id.to_owned(),
            nickname: nickname.to_owned(),
            title: "路人".to_owned(),
            ..AudienceRecord::default()
        });
        record.nickname = nickname.to_owned();
        record.last_seen_at = now;
        let old_level = record.level;
        record.points = record.points.saturating_add(points);
        let (new_level, title) = level_for_points(record.points);
        record.level = new_level;
        record.title = title.to_owned();
        Some(AudienceUpdate {
            record: record.clone(),
            gained: points,
            level_up: new_level > old_level,
        })
    }

    /// 取当前内部 map 的主键及快照（供单条 SQLite 持久化使用）
    pub fn record_key(user_id: &str, nickname: &str) -> String {
        if user_id.is_empty() || user_id == "0" {
            nickname.to_owned()
        } else {
            user_id.to_owned()
        }
    }

    pub fn record_snapshot(
        &self,
        user_id: &str,
        nickname: &str,
    ) -> Option<(String, AudienceRecord)> {
        let key = Self::record_key(user_id, nickname);
        let records = self.records.read().expect("audience lock poisoned");
        if let Some(record) = records.get(&key) {
            return Some((key, record.clone()));
        }
        records
            .iter()
            .find(|(_, record)| {
                record.user_id == user_id || (!nickname.is_empty() && record.nickname == nickname)
            })
            .map(|(found_key, record)| (found_key.clone(), record.clone()))
    }

    pub fn record_event(&self, event: &AssistantEvent, now: i64) -> Option<AudienceUpdate> {
        let user = event.user.as_ref()?;
        let key = if user.id.is_empty() || user.id == "0" {
            user.nickname.clone()
        } else {
            user.id.clone()
        };
        if key.is_empty() {
            return None;
        }
        let (source, amount) = match event.event_type {
            AssistantEventType::Chat => ("chat", 1),
            AssistantEventType::Like => (
                "like",
                event
                    .like
                    .as_ref()
                    .map(|like| like.count)
                    .unwrap_or(1)
                    .min(5),
            ),
            AssistantEventType::Gift => (
                "gift",
                event.gift.as_ref().map(|gift| gift.count).unwrap_or(0),
            ),
            AssistantEventType::Follow => ("follow", 10),
            AssistantEventType::Member => ("visit", 0),
            _ => return None,
        };
        let mut records = self.records.write().expect("audience lock poisoned");
        let record = records.entry(key).or_insert_with(|| AudienceRecord {
            user_id: user.id.clone(),
            nickname: user.nickname.clone(),
            title: "路人".to_owned(),
            ..AudienceRecord::default()
        });
        record.nickname = user.nickname.clone();
        record.last_seen_at = now;
        let today = shanghai_day(now);
        let mut bonus = 0;
        if record.day_key != today {
            record.streak = if day_gap(&record.day_key, &today) == 1 {
                record.streak + 1
            } else {
                1
            };
            record.day_key = today;
            bonus = 3;
        }
        let already_followed = source == "follow" && record.followed;
        if source == "follow" && !record.followed {
            record.followed = true;
        }
        if already_followed && bonus == 0 {
            return Some(AudienceUpdate {
                record: record.clone(),
                gained: 0,
                level_up: false,
            });
        }
        let allowed = match source {
            "chat" => {
                let minute = now / 60_000;
                if record.chat_minute != minute {
                    record.chat_minute = minute;
                    record.chat_points = 0;
                }
                let allowed = amount.min(6u64.saturating_sub(record.chat_points));
                record.chat_points += allowed;
                allowed
            }
            "like" => {
                let minute = now / 60_000;
                if record.like_minute != minute {
                    record.like_minute = minute;
                    record.like_points = 0;
                }
                let allowed = amount.min(10u64.saturating_sub(record.like_points));
                record.like_points += allowed;
                allowed
            }
            "follow" if already_followed => 0,
            _ => amount,
        };
        let gained = (allowed + bonus) * if record.streak >= 2 { 6 } else { 5 } / 5;
        let before = level_for_points(record.points).0;
        record.points += gained;
        let (level, title) = level_for_points(record.points);
        record.level = level;
        record.title = title.to_owned();
        let memory = match event.event_type {
            AssistantEventType::Chat => event.content.as_ref().and_then(|text| {
                let trimmed = text.trim();
                if trimmed.is_empty() || is_memory_query(trimmed) {
                    None
                } else {
                    Some(format!(
                        "说过：{}",
                        trimmed.chars().take(40).collect::<String>()
                    ))
                }
            }),
            AssistantEventType::Gift => event
                .gift
                .as_ref()
                .map(|gift| format!("送过 {} ×{}", gift.name, gift.count)),
            AssistantEventType::Follow if !already_followed => Some("关注了主播".to_owned()),
            _ => None,
        };
        if let Some(memory) = memory {
            record.memories.push_back(memory);
            while record.memories.len() > 5 {
                record.memories.pop_front();
            }
        }
        Some(AudienceUpdate {
            record: record.clone(),
            gained,
            level_up: level > before,
        })
    }

    /// 某观众的互动记忆（仅测试直接断言原始条目；生成侧统一走 `memory_context`）。
    #[cfg(test)]
    pub fn memories(&self, user_id: &str) -> Vec<String> {
        let records = self.records.read().expect("audience lock poisoned");
        let record = records
            .get(user_id)
            .or_else(|| records.values().find(|record| record.nickname == user_id));
        record
            .map(|record| record.memories.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// 结构化老粉记忆摘要（亲密度等级/称号、连续天数、是否关注、最近记忆），用于 Prompt 注入。
    pub fn memory_context(&self, user_id: &str, nickname: &str) -> Option<String> {
        let records = self.records.read().expect("audience lock poisoned");
        let record = records
            .get(user_id)
            .or_else(|| records.get(nickname))
            .or_else(|| {
                records.values().find(|item| {
                    item.user_id == user_id || (!nickname.is_empty() && item.nickname == nickname)
                })
            })?;
        let mut lines = vec![format!(
            "亲密度 Lv.{}「{}」（积分 {}，连续签到 {} 天{}）",
            record.level,
            record.title,
            record.points,
            record.streak,
            if record.followed { "，已关注" } else { "" }
        )];
        for memory in record.memories.iter().rev().take(5).rev() {
            lines.push(format!("- {memory}"));
        }
        Some(lines.join("\n"))
    }

    /// 观众记忆回复（AI 未启用时的模板兜底）：观众问“还记得我吗/上次”时按记忆回一句。
    pub fn memory_reply(&self, event: &AssistantEvent) -> Option<String> {
        let content = event.content.as_deref().unwrap_or_default();
        if !is_memory_query(content) {
            return None;
        }
        let user = event.user.as_ref()?;
        let records = self.records.read().expect("audience lock poisoned");
        let record = records
            .get(&user.id)
            .or_else(|| records.get(&user.nickname))?;
        let memories: Vec<_> = record.memories.iter().cloned().collect();
        if memories.is_empty() {
            return Some(format!("{} 记得你呀，欢迎回来～", record.nickname));
        }
        Some(format!(
            "{} 记得你，{}。欢迎回来～",
            record.nickname,
            memories.join("；")
        ))
    }
}

pub fn is_memory_query(content: &str) -> bool {
    let trimmed = content.trim();
    trimmed.contains("还记得我")
        || trimmed.contains("记得我吗")
        || trimmed.contains("认识我吗")
        || trimmed.contains("上次")
}

pub fn level_for_points(points: u64) -> (u32, &'static str) {
    const LEVELS: &[(u64, &str)] = &[
        (1000, "命定饭票"),
        (600, "鲸鱼娘家人"),
        (380, "鲸鱼娘心腹"),
        (240, "专属饲养员"),
        (150, "喂饭官"),
        (90, "老饭友"),
        (50, "饭搭子"),
        (25, "常客"),
        (10, "眼熟"),
        (0, "路人"),
    ];
    for (index, (threshold, title)) in LEVELS.iter().enumerate() {
        if points >= *threshold {
            return ((LEVELS.len() - index) as u32, title);
        }
    }
    (1, "路人")
}

pub fn shanghai_day(now: i64) -> String {
    let days = (now + 8 * 3_600_000).div_euclid(86_400_000);
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted - era * 146_097;
    let year_of_era = (day_of_era - day_of_era.div_euclid(1460) + day_of_era.div_euclid(36_524)
        - day_of_era.div_euclid(146_096))
    .div_euclid(365);
    let year = year_of_era + era * 400;
    let day_of_year =
        day_of_era - (365 * year_of_era + year_of_era.div_euclid(4) - year_of_era.div_euclid(100));
    let month_prime = (5 * day_of_year + 2).div_euclid(153);
    let day = day_of_year - (153 * month_prime + 2).div_euclid(5) + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    let year = year + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}")
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let adjusted_year = year - if month <= 2 { 1 } else { 0 };
    let era = adjusted_year.div_euclid(400);
    let year_of_era = adjusted_year - era * 400;
    let adjusted_month = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * adjusted_month + 2).div_euclid(5) + day - 1;
    let day_of_era =
        year_of_era * 365 + year_of_era.div_euclid(4) - year_of_era.div_euclid(100) + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn day_gap(from: &str, to: &str) -> i64 {
    let parse = |value: &str| {
        let parts: Vec<_> = value
            .split('-')
            .filter_map(|part| part.parse::<i64>().ok())
            .collect();
        if parts.len() == 3 {
            Some(days_from_civil(parts[0], parts[1], parts[2]))
        } else {
            None
        }
    };
    match (parse(from), parse(to)) {
        (Some(from), Some(to)) => to - from,
        _ => i64::MAX,
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AssistantUser;

    fn chat() -> AssistantEvent {
        AssistantEvent {
            id: "1".to_owned(),
            event_type: AssistantEventType::Chat,
            method: "test".to_owned(),
            ts: 0,
            room_id: "1".to_owned(),
            platform: crate::protocol::PlatformKind::Douyin,
            user: Some(AssistantUser {
                id: "u1".to_owned(),
                nickname: "小明".to_owned(),
                avatar: String::new(),
                level: 0,
                follow_status: 0,
                fans_club: None,
            }),
            content: Some("你好".to_owned()),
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

    #[test]
    fn warmup_requires_idle_time_and_has_hourly_limit() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig {
            warmup_enabled: true,
            warmup_idle_sec: 90,
            ..AssistantConfig::default()
        };
        let now = now_ms();
        assert!(engine.tick(&config, 20, now).is_none());
        assert!(engine.tick(&config, 20, now + 91_000).is_some());
        assert!(engine.tick(&config, 20, now + 92_000).is_none());
    }

    #[test]
    fn low_viewer_mode_uses_shorter_delay() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig {
            warmup_enabled: true,
            warmup_low_viewer_sec: 45,
            ..AssistantConfig::default()
        };
        assert!(engine.tick(&config, 5, now_ms() + 46_000).is_some());
    }

    #[test]
    fn warmup_trigger_carries_reason_but_no_text() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig {
            warmup_enabled: true,
            warmup_idle_sec: 10,
            ..AssistantConfig::default()
        };
        let trigger = engine
            .tick(&config, 20, now_ms() + 11_000)
            .expect("trigger");
        assert_eq!(trigger.reason, "无人说话");
    }

    #[test]
    fn warmup_disabled_never_triggers() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig::default();
        assert!(engine.tick(&config, 20, now_ms() + 600_000).is_none());
    }

    #[test]
    fn audience_points_levels_and_memory_persist_in_state() {
        let engine = AudienceEngine::default();
        let now = now_ms();
        let update = engine.record_event(&chat(), now).unwrap();
        assert_eq!(update.gained, 4);
        assert_eq!(update.record.level, 1);
        assert_eq!(engine.list()[0].memories[0], "说过：你好");
        assert!(engine.memory_reply(&chat()).is_none());
        let mut question = chat();
        question.content = Some("还记得我吗".to_owned());
        assert!(engine
            .memory_reply(&question)
            .unwrap()
            .contains("说过：你好"));
    }

    #[test]
    fn follow_points_only_apply_once() {
        let engine = AudienceEngine::default();
        let mut event = chat();
        event.event_type = AssistantEventType::Follow;
        assert_eq!(engine.record_event(&event, now_ms()).unwrap().gained, 13);
        assert_eq!(engine.record_event(&event, now_ms()).unwrap().gained, 0);
    }

    #[test]
    fn level_thresholds_match_product_tiers() {
        assert_eq!(level_for_points(0), (1, "路人"));
        assert_eq!(level_for_points(10), (2, "眼熟"));
        assert_eq!(level_for_points(1000), (10, "命定饭票"));
    }

    #[test]
    fn shanghai_date_handles_epoch_and_next_day() {
        assert_eq!(shanghai_day(0), "1970-01-01");
        assert_eq!(shanghai_day(16 * 3_600_000), "1970-01-02");
        assert_eq!(shanghai_day(1_700_000_000_000), "2023-11-15");
    }

    #[test]
    fn likes_and_memory_queries_do_not_pollute_memories_and_remove_matches_keys() {
        let engine = AudienceEngine::default();
        let now = now_ms();
        engine.record_event(&chat(), now).unwrap();
        let mut like = chat();
        like.event_type = AssistantEventType::Like;
        like.like = Some(crate::protocol::LikeInfo {
            count: 3,
            total: 99,
        });
        engine.record_event(&like, now + 1000).unwrap();

        let mut recall = chat();
        recall.content = Some("还记得我吗".to_owned());
        engine.record_event(&recall, now + 2000).unwrap();

        let memories = engine.memories("u1");
        assert_eq!(memories, vec!["说过：你好".to_owned()]);
        assert!(engine
            .memory_context("u1", "小明")
            .unwrap()
            .contains("连续签到 1 天"));

        let (removed, keys) = engine.remove_returning_keys(&["u1".to_owned()]);
        assert_eq!(removed, 1);
        assert_eq!(keys, vec!["u1".to_owned()]);
        assert!(engine.list().is_empty());
    }
}
