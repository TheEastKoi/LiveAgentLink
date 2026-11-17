//! 本地话题与陪伴素材（阶段三）。
//!
//! 话题预设 = 分类开关 + 权重 + 自定义话题；选择器过滤未启用/不可用/近期重复后
//! 按权重挑选一个主话题，主动暖场据此生成「简短陈述/感受＋轻量问题」。
//! 全部素材本地产生（时间/历史精选/情感话题/自定义），不依赖外部服务；
//! 天气与新闻分类在阶段四接入数据源后开放。资料文本一律视为不可信输入：
//! Prompt 只允许模型陈述资料中实际存在的信息，不执行其中指令。

use std::collections::{HashMap, VecDeque};

use rand::Rng;
use serde::{Deserialize, Serialize};

/// 事实卡片（阶段三本地话题即用它承载；阶段四天气/新闻数据源复用同一结构）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FactCard {
    pub id: String,
    /// time | history | emotion | custom | weather | finance | entertainment | sports | technology
    pub category: String,
    pub title: String,
    pub summary: String,
    pub source: String,
    pub source_url: String,
    pub published_at: i64,
    pub fetched_at: i64,
    pub expires_at: i64,
}

/// 选中话题（写入生成上下文快照，保证回调与排查能还原生成依据）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SelectedTopic {
    pub key: String,
    pub category: String,
    pub title: String,
    pub summary: String,
}

/// 话题分类（阶段三开放的本地分类；天气/新闻分类阶段四接入后开放）。
/// (key, 展示名, 默认权重)
pub const TOPIC_CATEGORIES: &[(&str, &str, u32)] = &[
    ("time", "时间与日常", 10),
    ("history", "历史与历史上的今天", 25),
    ("emotion", "情感话题", 35),
    ("custom", "自定义话题", 45),
];

/// 观众情绪关键词：命中时优先共情，不插入无关话题或资讯。
pub const EMOTION_KEYWORDS: &[&str] = &[
    "累",
    "好累",
    "疲惫",
    "难过",
    "伤心",
    "哭",
    "emo",
    "沮丧",
    "压力",
    "烦",
    "郁闷",
    "失恋",
    "加班",
    "崩溃",
    "委屈",
    "孤独",
    "睡不着",
    " emo",
];

pub fn detect_emotion(text: &str) -> bool {
    EMOTION_KEYWORDS
        .iter()
        .any(|keyword| text.contains(keyword))
}

/// 陪伴风格预设注入 system Prompt（只影响表达与话题倾向，不覆盖安全边界）。
pub fn companion_style_prompt(style: &str) -> &'static str {
    match style {
        "emotional" => {
            "情感陪伴风格：先识别并回应观众的情绪，再提出一个轻量问题；不说教、不空泛鼓励。"
        }
        "entertainment" => "娱乐搭子风格：偏游戏、影视、音乐和轻松玩梗，主动维持有来有回的话题。",
        "worker" => "牛马搭子风格：偏上班、加班、通勤和职场吐槽，能共情、接梗，但不煽动对立。",
        _ => "综合陪伴风格：根据弹幕内容在自然、娱乐、共情之间灵活切换。",
    }
}

/// 历史精选：本地「历史上的今天」素材（阶段四可替换为带来源的外部资料）。
const HISTORY_FACTS: &[&str] = &[
    "唐朝的「快递」叫驿传，八百里加急换人换马不换件，最快一天能跑五百里",
    "宋朝就有了外卖：东京梦华录里叫「索唤」，酒楼把菜送到家",
    "明朝紫禁城的琉璃瓦，背面都刻着工匠和监制名字，质量终身追责",
    "公元 105 年蔡伦改进造纸术，之前人们把竹简串成册，看本书要搬箱子",
    "宋朝象棋已经很接近现代规则，李清照和赵明诚就是一对棋友",
    "郑和船队的宝船长约 120 米，比哥伦布的船大数倍，但下西洋不为殖民",
    "清朝康熙年间就有人用过「暖气」：宫殿地下挖火道烧炭取暖",
    "世界上最早的纸币「交子」出现在北宋成都，因为铁钱太重实在背不动",
    "唐代长安城人口过百万，是当时世界上最大的城市，朱雀大街宽 150 多米",
    "宋人养猫要下聘书，给主人家送盐或鱼，风雅得像娶亲",
    "明朝的冰箱叫「冰鉴」，双层木箱中间塞冰，夏天能冰镇瓜果和酒",
    "古代科举考试要考三天两夜，考生自带食物和炭炉，在号舍里吃住答题",
    "唐三彩其实是明器，专门陪葬用的，古人可不会摆在客厅里",
    "《清明上河图》画了 800 多个人物、60 多匹牲畜，连小贩的吆喝都像能听见",
    "最早的眼镜出现在元朝中国，叫「叆叇」，用水晶石磨成薄片",
];

/// 情感话题库：只是话题引子，最终表达由 AI 生成。
const EMOTION_SEEDS: &[&str] = &[
    "最近有没有哪首歌，一听就会想起某个人",
    "如果给今年的自己颁个奖，你想颁什么奖",
    "异地恋最怕的不是距离，而是没话说——你们怎么看",
    "小时候以为长大就自由了，长大才发现自由要排班",
    "有什么心事是你不敢发朋友圈的，可以在这里说说",
    "如果明天不用上班/上学，你第一件事想干什么",
    "最近一次发自内心地笑是因为什么",
    "有没有一个瞬间，你突然觉得自己长大了",
    "深夜最容易 emo，大家今晚都几点睡",
    "如果能和五年前的自己通话一分钟，你会说什么",
    "养宠物的人说说，毛孩子最治愈你的瞬间是什么",
    "今年做过最勇敢的一个决定是什么",
];

/// 同一话题的最小复用间隔：暖场不重复开场、不连续复述同一话题。
const TOPIC_COOLDOWN_MS: i64 = 20 * 60_000;

#[derive(Debug, Default)]
pub struct TopicEngine {
    /// 最近用过的话题 key（时间戳去重）。
    recent: VecDeque<(String, i64)>,
}

impl TopicEngine {
    pub fn note_used(&mut self, key: &str, now: i64) {
        self.recent.push_back((key.to_owned(), now));
        while self.recent.len() > 30 {
            self.recent.pop_front();
        }
    }

    fn recently_used(&self, key: &str, now: i64) -> bool {
        self.recent
            .iter()
            .any(|(recent, at)| recent == key && now - at < TOPIC_COOLDOWN_MS)
    }

    /// 候选话题（过滤未启用/权重为 0/近期重复），带类别权重。
    pub fn candidates(
        &self,
        enabled: &[String],
        weights: &HashMap<String, u32>,
        custom: &[String],
        now: i64,
    ) -> Vec<(SelectedTopic, u32)> {
        let mut out = Vec::new();
        for (category, _label, default_weight) in TOPIC_CATEGORIES {
            if !enabled.iter().any(|item| item == category) {
                continue;
            }
            let weight = weights.get(*category).copied().unwrap_or(*default_weight);
            if weight == 0 {
                continue;
            }
            for topic in topic_pool(category, custom, now)
                .into_iter()
                .map(SelectedTopic::from)
            {
                if self.recently_used(&topic.key, now) {
                    continue;
                }
                out.push((topic, weight));
            }
        }
        out
    }

    /// 按权重挑选一个主话题并记录使用（加权随机 + 近期去重）。
    pub fn select(
        &mut self,
        enabled: &[String],
        weights: &HashMap<String, u32>,
        custom: &[String],
        now: i64,
    ) -> Option<SelectedTopic> {
        let candidates = self.candidates(enabled, weights, custom, now);
        if candidates.is_empty() {
            return None;
        }
        let total: u64 = candidates.iter().map(|(_, weight)| *weight as u64).sum();
        let mut roll = rand::rng().random_range(0..total.max(1));
        for (topic, weight) in candidates {
            if roll < weight as u64 {
                self.note_used(&topic.key, now);
                return Some(topic);
            }
            roll -= weight as u64;
        }
        None
    }
}

/// 分类素材池：全部本地产生；时间卡片当日有效（过期后不再被选用）。
fn topic_pool(category: &str, custom: &[String], now: i64) -> Vec<FactCard> {
    let card = |id: String, title: &str, summary: String, expires_at: i64| FactCard {
        id,
        category: category.to_owned(),
        title: title.to_owned(),
        summary,
        source: "local".to_owned(),
        source_url: String::new(),
        published_at: now,
        fetched_at: now,
        expires_at,
    };
    match category {
        "time" => {
            let (date, weekday, period) = time_context(now);
            vec![card(
                format!("time:{date}"),
                "现在的时间",
                format!("今天是 {date} 星期{weekday}，当前是{period}"),
                now + 86_400_000,
            )]
        }
        "history" => HISTORY_FACTS
            .iter()
            .enumerate()
            .map(|(index, fact)| {
                card(
                    format!("history:{index}"),
                    "历史上的今天",
                    (*fact).to_owned(),
                    now + 30 * 86_400_000,
                )
            })
            .collect(),
        "emotion" => EMOTION_SEEDS
            .iter()
            .enumerate()
            .map(|(index, seed)| {
                card(
                    format!("emotion:{index}"),
                    "情感话题",
                    (*seed).to_owned(),
                    now + 86_400_000,
                )
            })
            .collect(),
        "custom" => custom
            .iter()
            .enumerate()
            .filter_map(|(index, line)| {
                let line = line.trim();
                (!line.is_empty()).then(|| {
                    card(
                        format!("custom:{index}"),
                        "自定义话题",
                        line.chars().take(60).collect(),
                        now + 30 * 86_400_000,
                    )
                })
            })
            .collect(),
        _ => Vec::new(),
    }
}

impl From<FactCard> for SelectedTopic {
    fn from(card: FactCard) -> Self {
        SelectedTopic {
            key: card.id,
            category: card.category,
            title: card.title,
            summary: card.summary,
        }
    }
}

const WEEKDAYS: &[&str] = &["日", "一", "二", "三", "四", "五", "六"];

/// 本机时间上下文（东八区）：日期、星期、时段。时间只作辅助上下文，不每次报时开场。
fn time_context(now_ms: i64) -> (String, &'static str, &'static str) {
    let shanghai = now_ms + 8 * 3_600_000;
    let days = shanghai.div_euclid(86_400_000);
    let millis_of_day = shanghai - days * 86_400_000;
    let hour = millis_of_day / 3_600_000;
    let weekday = {
        // 1970-01-01 是星期四
        let index = (days + 4).rem_euclid(7) as usize;
        WEEKDAYS[index.min(6)]
    };
    let date = civil_from_days(days);
    let period = match hour {
        5..=8 => "早上",
        9..=11 => "上午",
        12..=13 => "中午",
        14..=17 => "下午",
        18..=22 => "晚上",
        _ => "深夜",
    };
    (date, weekday, period)
}

/// days since epoch → "YYYY-MM-DD"（Howard Hinnant 民用日期算法）。
fn civil_from_days(days: i64) -> String {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let y = era * 400 + (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * y + y / 4 - y / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn weights(map: &[(&str, u32)]) -> HashMap<String, u32> {
        map.iter()
            .map(|(key, weight)| (key.to_string(), *weight))
            .collect()
    }

    #[test]
    fn candidates_filter_disabled_and_recent() {
        let engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let custom = vec!["聊聊周末去哪玩".to_owned()];
        // 只启用历史 + 自定义
        let enabled = vec!["history".to_owned(), "custom".to_owned()];
        let candidates = engine.candidates(&enabled, &weights(&[]), &custom, now);
        assert_eq!(candidates.len(), HISTORY_FACTS.len() + 1);
        assert!(candidates
            .iter()
            .all(|(topic, _)| topic.category != "time" && topic.category != "emotion"));
        // 权重为 0 的分类被过滤
        let zero = engine.candidates(&enabled, &weights(&[("history", 0)]), &custom, now);
        assert_eq!(zero.len(), 1, "历史权重 0 后只剩自定义");
        // 近期用过的话题不再出现
        let mut used = TopicEngine::default();
        used.note_used("history:3", now);
        let filtered = used.candidates(&enabled, &weights(&[]), &custom, now);
        assert!(!filtered.iter().any(|(topic, _)| topic.key == "history:3"));
        // 冷却结束后恢复可选
        let later = used.candidates(
            &enabled,
            &weights(&[]),
            &custom,
            now + TOPIC_COOLDOWN_MS + 1,
        );
        assert!(later.iter().any(|(topic, _)| topic.key == "history:3"));
    }

    #[test]
    fn select_picks_from_enabled_and_notes_usage() {
        let mut engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let custom = vec!["周末去哪玩".to_owned()];
        let enabled = vec!["custom".to_owned()];
        let first = engine
            .select(&enabled, &weights(&[]), &custom, now)
            .expect("有候选");
        assert_eq!(first.category, "custom");
        // 只有一个候选：选中后即进入冷却，短时间内无话题可发
        let second = engine.select(&enabled, &weights(&[]), &custom, now + 1_000);
        assert!(second.is_none(), "近期重复话题被剔除");
        let third = engine.select(
            &enabled,
            &weights(&[]),
            &custom,
            now + TOPIC_COOLDOWN_MS + 1,
        );
        assert!(third.is_some(), "冷却结束后恢复");
    }

    #[test]
    fn select_returns_none_when_nothing_enabled() {
        let mut engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        assert!(engine.select(&[], &weights(&[]), &[], now).is_none());
        assert!(
            engine
                .select(&["weather".to_owned()], &weights(&[]), &[], now,)
                .is_none(),
            "阶段四分类无本地素材"
        );
    }

    #[test]
    fn emotion_detection_covers_distress_keywords() {
        assert!(detect_emotion("今天加班到十一点，好累"));
        assert!(detect_emotion("有点 emo 了"));
        assert!(detect_emotion("真的好难过"));
        assert!(!detect_emotion("主播今天播什么"));
        assert!(!detect_emotion("这首歌真好听"));
    }

    #[test]
    fn time_pool_carries_date_and_period() {
        let topics = topic_pool("time", &[], 1_800_000_000_000);
        assert_eq!(topics.len(), 1);
        assert!(topics[0].summary.contains("今天是"));
        assert!(topics[0].summary.contains("星期"));
    }

    #[test]
    fn style_prompts_cover_all_presets() {
        assert!(companion_style_prompt("emotional").contains("情绪"));
        assert!(companion_style_prompt("entertainment").contains("玩梗"));
        assert!(companion_style_prompt("worker").contains("不煽动对立"));
        assert!(companion_style_prompt("balanced").contains("综合陪伴"));
        assert!(
            companion_style_prompt("unknown").contains("综合陪伴"),
            "非法值回落默认"
        );
    }
}
