//! 本地话题与陪伴素材（阶段三）+ AI 资讯主题（阶段四）。
//!
//! 统一主题列表：内置本地（builtin）/ 自定义文本（text）/ AI 资讯条目（news）
//! 逐主题开关与权重；选择器过滤停用/权重 0/近期重复后按权重挑选一个主话题，
//! 主动暖场据此生成「简短陈述/感受＋轻量问题」。builtin 素材本地产生
//! （时间/历史精选/情感话题），text 以名称内容为素材，news 由 news 收集器
//! 提供。资料文本一律视为不可信输入：
//! Prompt 只允许模型陈述资料中实际存在的信息，不执行其中指令。

use std::collections::VecDeque;

use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::assistant::TopicConfig;

/// 事实卡片（阶段三本地话题即用它承载；阶段四天气/新闻数据源复用同一结构）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FactCard {
    pub id: String,
    /// time | history | emotion | custom | news（AI 资讯收集器提供）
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

    /// 候选话题：统一主题列表（builtin/text/news），逐主题开关与权重，
    /// 过滤停用/权重 0/近期重复。素材由 `topic_cards` 按 kind 取。
    pub fn candidates(
        &self,
        topics: &[TopicConfig],
        news: &crate::news::NewsCollector,
        now: i64,
    ) -> Vec<(SelectedTopic, u32)> {
        let mut out = Vec::new();
        for topic in topics {
            if !topic.enabled || topic.weight == 0 {
                continue;
            }
            for card in topic_cards(topic, news, now) {
                if self.recently_used(&card.id, now) {
                    continue;
                }
                out.push((SelectedTopic::from(card), topic.weight));
            }
        }
        out
    }

    /// 按权重挑选一个主话题并记录使用（加权随机 + 近期去重）。
    pub fn select(
        &mut self,
        topics: &[TopicConfig],
        news: &crate::news::NewsCollector,
        now: i64,
    ) -> Option<SelectedTopic> {
        let candidates = self.candidates(topics, news, now);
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
/// 自定义话题已改为逐条目开关/权重，在 TopicEngine::candidates 中单独处理。
fn topic_pool(category: &str, now: i64) -> Vec<FactCard> {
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
        _ => Vec::new(),
    }
}

/// 主题素材卡：builtin → 内置素材池；text → 以名称内容为素材的单卡；
/// news → 收集器的未过期条目（每主题最多取最新 2 条，避免占满候选）。
pub fn topic_cards(
    topic: &TopicConfig,
    news: &crate::news::NewsCollector,
    now: i64,
) -> Vec<FactCard> {
    match topic.kind.as_str() {
        "builtin" => topic_pool(&topic.id, now),
        "text" => {
            let text = topic.name.trim();
            if text.is_empty() {
                Vec::new()
            } else {
                vec![FactCard {
                    id: format!("text:{}", topic.id),
                    category: "custom".to_owned(),
                    title: "自定义话题".to_owned(),
                    summary: text.chars().take(60).collect(),
                    source: "local".to_owned(),
                    source_url: String::new(),
                    published_at: now,
                    fetched_at: now,
                    expires_at: now + 30 * 86_400_000,
                }]
            }
        }
        _ => news.entries(&topic.id, now).into_iter().take(2).collect(),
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

/// 本机时间上下文（东八区）：日期、星期、时段（生成前提注入用）。
pub fn local_time_context(now_ms: i64) -> (String, &'static str, &'static str) {
    time_context(now_ms)
}

/// 本机日期（东八区）"M月D日"（收集提示词用，与 time_context 同一时钟来源）。
pub fn local_date_md(now_ms: i64) -> String {
    let (date, _, _) = time_context(now_ms);
    // date = "YYYY-MM-DD"
    let mut parts = date.split('-');
    let _year = parts.next();
    let month = parts.next().unwrap_or("1").trim_start_matches('0');
    let day = parts.next().unwrap_or("1").trim_start_matches('0');
    format!("{month}月{day}日")
}

/// days since epoch → "YYYY-MM-DD"（Howard Hinnant 民用日期算法）。
fn civil_from_days(days: i64) -> String {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    // 注意：年内天数必须用 era 内的年份（yoe），不能用完整公历年
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = era * 400 + yoe;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn topic(
        id: &str,
        name: &str,
        kind: &str,
        weight: u32,
        enabled: bool,
    ) -> crate::assistant::TopicConfig {
        crate::assistant::TopicConfig {
            id: id.to_owned(),
            name: name.to_owned(),
            keywords: Vec::new(),
            enabled,
            weight,
            kind: kind.to_owned(),
        }
    }

    #[test]
    fn candidates_unified_topics_filter_and_recent() {
        let engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let news = crate::news::NewsCollector::default();
        // 内置历史 + 文本主题
        let topics = vec![
            topic("history", "历史与历史上的今天", "builtin", 25, true),
            topic("t1", "聊聊周末去哪玩", "text", 45, true),
        ];
        let candidates = engine.candidates(&topics, &news, now);
        assert_eq!(candidates.len(), HISTORY_FACTS.len() + 1);
        assert!(candidates
            .iter()
            .all(|(item, _)| item.category != "time" && item.category != "emotion"));
        // 主题级开关/权重生效
        let off = vec![
            topic("history", "历史与历史上的今天", "builtin", 25, true),
            topic("t1", "聊聊周末去哪玩", "text", 45, false),
        ];
        assert!(engine
            .candidates(&off, &news, now)
            .iter()
            .all(|(item, _)| item.category != "custom"));
        let zero_weight = vec![topic("t1", "聊聊周末去哪玩", "text", 0, true)];
        assert!(engine.candidates(&zero_weight, &news, now).is_empty());
        // 近期用过的不再出现，冷却后恢复
        let mut used = TopicEngine::default();
        used.note_used("history:3", now);
        let filtered = used.candidates(&topics, &news, now);
        assert!(!filtered.iter().any(|(item, _)| item.key == "history:3"));
        let later = used.candidates(&topics, &news, now + TOPIC_COOLDOWN_MS + 1);
        assert!(later.iter().any(|(item, _)| item.key == "history:3"));
    }

    #[test]
    fn select_picks_from_unified_topics_and_notes_usage() {
        let mut engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let news = crate::news::NewsCollector::default();
        let topics = vec![topic("t1", "周末去哪玩", "text", 45, true)];
        let first = engine.select(&topics, &news, now).expect("有候选");
        assert_eq!(first.category, "custom");
        // 只有一个候选：选中后即进入冷却，短时间内无话题可发
        assert!(engine.select(&topics, &news, now + 1_000).is_none());
        assert!(engine
            .select(&topics, &news, now + TOPIC_COOLDOWN_MS + 1)
            .is_some());
    }

    #[test]
    fn select_returns_none_when_nothing_enabled() {
        let mut engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let news = crate::news::NewsCollector::default();
        assert!(engine.select(&[], &news, now).is_none());
        let disabled = vec![topic("time", "时间与日常", "builtin", 10, false)];
        assert!(engine.select(&disabled, &news, now).is_none());
    }

    #[test]
    fn news_topics_participate_with_own_weight() {
        let mut engine = TopicEngine::default();
        let now = 1_800_000_000_000;
        let news = crate::news::NewsCollector::default();
        news.store(
            "n1",
            crate::news::parse_collected(
                r#"[{"title":"决赛战报","summary":"BLG 3:1 夺冠"}]"#,
                "n1",
                now,
                3_600_000,
            ),
            10,
        );
        let topics = vec![topic("n1", "电竞", "news", 40, true)];
        let picked = engine.select(&topics, &news, now).expect("应选到 AI 资讯");
        assert!(picked.key.starts_with("news:n1:"));
        assert!(
            engine.select(&topics, &news, now + 1_000).is_none(),
            "刚用过的新闻不重复"
        );
        // 权重 0 不参与
        let zero = vec![topic("n1", "电竞", "news", 0, true)];
        assert!(engine
            .select(&zero, &news, now + TOPIC_COOLDOWN_MS + 1)
            .is_none());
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
    fn civil日期算法已知锚点回归() {
        // epoch 第 0 天 / 2026-01-01（第 20454 天）/ 2026-11-18（第 20775 天）
        assert_eq!(civil_from_days(0), "1970-01-01");
        assert_eq!(civil_from_days(20_454), "2026-01-01");
        assert_eq!(civil_from_days(20_775), "2026-11-18");
        assert_eq!(
            local_date_md(20_775 * 86_400_000 - 8 * 3_600_000 + 18 * 3_600_000),
            "11月18日"
        );
        assert_eq!(
            local_date_md(20_775 * 86_400_000 - 8 * 3_600_000 + 18 * 3_600_000 - 6 * 86_400_000),
            "11月12日"
        );
    }

    #[test]
    fn time_pool_carries_date_and_period() {
        let topics = topic_pool("time", 1_800_000_000_000);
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
