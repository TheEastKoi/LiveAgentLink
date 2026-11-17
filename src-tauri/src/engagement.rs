use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::{
    assistant::AssistantConfig,
    protocol::{AssistantEvent, AssistantEventType},
};

const WARMUP_LINES: &[&str] = &[
    "欢迎刚进来的朋友，点点关注不迷路～",
    "直播间现在有点安静，大家想聊点什么，评论区告诉我呀",
    "新进来的朋友扣个 1，让我看到你～",
    "人少也有人少的快乐，来陪主播聊两句吧",
    "有问题直接打在公屏上，我看到就回你～",
    "今天想听我聊点什么？评论区点单～",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmupTrigger {
    pub text: String,
    pub reason: String,
}

#[derive(Debug)]
struct WarmupState {
    last_chat_at: i64,
    last_warmup_at: i64,
    times: VecDeque<i64>,
    recent_chats: VecDeque<String>,
    /// 循环播报：当前播到暖场语池的第几条（启用机械暖场后按顺序循环，关闭即停）
    loop_index: usize,
}

impl Default for WarmupState {
    fn default() -> Self {
        Self {
            last_chat_at: now_ms(),
            last_warmup_at: 0,
            times: VecDeque::new(),
            recent_chats: VecDeque::new(),
            loop_index: 0,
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

    /// 最近 30 条弹幕内容，作为 AI 暖场的直播内容上下文
    pub fn recent_chats(&self) -> Vec<String> {
        self.state
            .lock()
            .expect("warmup lock poisoned")
            .recent_chats
            .iter()
            .cloned()
            .collect()
    }

    pub fn tick(&self, config: &AssistantConfig, online: u64, now: i64) -> Option<WarmupTrigger> {
        // 机械暖场与 AI 暖场互斥，至少一路启用才会调度
        if !config.warmup_mechanical_enabled && !config.warmup_ai_enabled {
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
        // 机械暖场固定为循环播报：有自定义暖场语时按顺序循环自定义列表
        // （配合 AI 生成的多条暖场词），播完一轮从头再来；没有自定义时才循环内置话术。
        // 功能关闭后调度器自然停止，循环随之停止
        let custom: Vec<String> = config
            .warmup_presets
            .iter()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        let mut pool = custom.clone();
        pool.extend(WARMUP_LINES.iter().map(|line| line.to_string()));
        let cycle_pool = if custom.is_empty() { &pool } else { &custom };
        let index = state.loop_index % cycle_pool.len();
        state.loop_index += 1;
        let text = cycle_pool[index].clone();
        state.last_warmup_at = now;
        state.times.push_back(now);
        Some(WarmupTrigger {
            text,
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

    /// 按抖音 ID 删除观众记录，返回删除条数
    pub fn remove(&self, user_ids: &[String]) -> usize {
        let mut records = self.records.write().expect("audience lock poisoned");
        let mut removed = 0;
        for id in user_ids {
            if records.remove(id).is_some() {
                removed += 1;
            }
        }
        removed
    }

    pub fn clear(&self) {
        self.records
            .write()
            .expect("audience lock poisoned")
            .clear();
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
        if source == "follow" {
            if record.followed {
                return Some(AudienceUpdate {
                    record: record.clone(),
                    gained: 0,
                    level_up: false,
                });
            }
            record.followed = true;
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
            _ => amount,
        };
        let gained = (allowed + bonus) * if record.streak >= 2 { 6 } else { 5 } / 5;
        let before = level_for_points(record.points).0;
        record.points += gained;
        let (level, title) = level_for_points(record.points);
        record.level = level;
        record.title = title.to_owned();
        let memory = match event.event_type {
            AssistantEventType::Chat => event
                .content
                .as_ref()
                .map(|text| format!("说过：{}", text.chars().take(40).collect::<String>())),
            AssistantEventType::Gift => event
                .gift
                .as_ref()
                .map(|gift| format!("送过 {} ×{}", gift.name, gift.count)),
            AssistantEventType::Follow => Some("关注了主播".to_owned()),
            AssistantEventType::Like => event
                .like
                .as_ref()
                .map(|like| format!("点赞 {} 次", like.total)),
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

    pub fn memory_reply(&self, event: &AssistantEvent) -> Option<String> {
        let content = event.content.as_deref().unwrap_or_default();
        if !content.contains("还记得我") && !content.contains("上次") {
            return None;
        }
        let user = event.user.as_ref()?;
        let records = self.records.read().expect("audience lock poisoned");
        let record = records
            .get(&user.id)
            .or_else(|| records.get(&user.nickname))?;
        let memories: Vec<_> = record.memories.iter().cloned().collect();
        if memories.is_empty() {
            return Some(format!("@{} 记得你呀，欢迎回来～", record.nickname));
        }
        Some(format!(
            "@{} 记得你，{}。欢迎回来～",
            record.nickname,
            memories.join("；")
        ))
    }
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
            member: None,
            like: None,
            stats: None,
            control_status: None,
        }
    }

    #[test]
    fn warmup_requires_idle_time_and_has_hourly_limit() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig {
            warmup_mechanical_enabled: true,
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
            warmup_mechanical_enabled: true,
            warmup_low_viewer_sec: 45,
            ..AssistantConfig::default()
        };
        assert!(engine.tick(&config, 5, now_ms() + 46_000).is_some());
    }

    #[test]
    fn mechanical_warmup_cycles_in_order_by_default() {
        let engine = WarmupEngine::default();
        let config = AssistantConfig {
            warmup_mechanical_enabled: true,
            warmup_presets: vec![
                "第一句".to_owned(),
                "第二句".to_owned(),
                "第三句".to_owned(),
            ],
            warmup_idle_sec: 10,
            warmup_min_interval_sec: 10,
            ..AssistantConfig::default()
        };
        let base = now_ms();
        // 机械暖场默认按自定义暖场语顺序循环，播完一轮从头再来
        assert_eq!(
            engine.tick(&config, 20, base + 11_000).unwrap().text,
            "第一句"
        );
        assert_eq!(
            engine.tick(&config, 20, base + 22_000).unwrap().text,
            "第二句"
        );
        assert_eq!(
            engine.tick(&config, 20, base + 33_000).unwrap().text,
            "第三句"
        );
        assert_eq!(
            engine.tick(&config, 20, base + 44_000).unwrap().text,
            "第一句"
        );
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
}
