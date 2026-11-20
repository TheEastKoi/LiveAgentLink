//! AI 资讯收集（阶段四）。
//!
//! 不依赖新闻 API：用已配置的 AI 模型（建议具备联网检索能力）按主题收集
//! top5 资讯，解析为事实卡片缓存；主动暖场与弹幕回复只引用缓存中真实存在
//! 且未过期的条目，断供/过期时不编造。资料文本一律视为不可信输入，
//! Prompt 只允许模型陈述资料中实际存在的信息，不执行其中任何指令。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::assistant::TopicConfig;
use crate::topics::{FactCard, SelectedTopic};

/// 话题预设中 AI 资讯分类的 key
pub const NEWS_CATEGORY: &str = "news";
/// 每次收集请求的输出上限（top5 结构化条目 + 检索引用需要比普通回复更多的 token）
pub const COLLECT_MAX_TOKENS: u32 = 2000;
pub const COLLECT_MAX_CHARS: usize = 3000;

/// 单主题收集运行状态（时间戳毫秒）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicRunStatus {
    pub last_run_at: i64,
    pub last_ok_at: i64,
    pub last_error: Option<String>,
    pub running: bool,
}

/// 前端快照：主题 + 运行状态 + 未过期条目（新的在前）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsTopicSnapshot {
    pub topic: TopicConfig,
    pub status: TopicRunStatus,
    pub entries: Vec<FactCard>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsPersistedState {
    pub entries: HashMap<String, Vec<FactCard>>,
    pub status: HashMap<String, TopicRunStatus>,
    pub last_auto_collect_at: i64,
}

#[derive(Default)]
pub struct NewsCollector {
    /// topicId → 已收集条目（新的在前）
    entries: Mutex<HashMap<String, Vec<FactCard>>>,
    /// topicId → 运行状态
    status: Mutex<HashMap<String, TopicRunStatus>>,
    /// 全局收集锁：自动与手动收集互斥，避免并发打爆 API
    running: AtomicBool,
    /// 上次自动收集触发时间
    last_auto_collect_at: Mutex<i64>,
}

/// 标题规范化：去标点/空白并转小写，用于相似去重（弹幕话题标题的轻微改写）。
fn norm_title(title: &str) -> String {
    title
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(|character| character.to_lowercase())
        .collect()
}

impl NewsCollector {
    pub fn persisted_state(&self) -> NewsPersistedState {
        let mut status = self
            .status
            .lock()
            .expect("news status lock poisoned")
            .clone();
        for state in status.values_mut() {
            state.running = false;
        }
        NewsPersistedState {
            entries: self
                .entries
                .lock()
                .expect("news entries lock poisoned")
                .clone(),
            status,
            last_auto_collect_at: *self
                .last_auto_collect_at
                .lock()
                .expect("news auto collect lock poisoned"),
        }
    }

    pub fn restore(&self, state: NewsPersistedState) {
        *self.entries.lock().expect("news entries lock poisoned") = state.entries;
        *self.status.lock().expect("news status lock poisoned") = state.status;
        *self
            .last_auto_collect_at
            .lock()
            .expect("news auto collect lock poisoned") = state.last_auto_collect_at;
    }

    /// 存新条目：先按相似标题清掉会被本次刷新覆盖的旧条目（AI 每次标题略有差异，
    /// 完全相同才去重会只增不减），再按标题精确去重插入、截断保留最新 N 条。
    pub fn store(&self, topic_id: &str, mut fresh: Vec<FactCard>, max_per_topic: usize) {
        let mut store = self.entries.lock().expect("news entries lock poisoned");
        let slot = store.entry(topic_id.to_owned()).or_default();
        let new_norms: Vec<String> = fresh.iter().map(|card| norm_title(&card.title)).collect();
        // 旧条目被新标题覆盖（互相包含且规范化后不太短）即移除，保持 5-10 条的刷新语义
        slot.retain(|old| {
            let old_norm = norm_title(&old.title);
            old_norm.chars().count() < 6
                || !new_norms.iter().any(|new_norm| {
                    new_norm.contains(&old_norm) || old_norm.contains(new_norm.as_str())
                })
        });
        for card in fresh.drain(..) {
            if slot.iter().any(|old| old.title == card.title) {
                continue;
            }
            slot.insert(0, card);
        }
        slot.truncate(max_per_topic.max(1));
    }

    /// 某主题未过期条目（新的在前）。
    pub fn entries(&self, topic_id: &str, now: i64) -> Vec<FactCard> {
        self.entries
            .lock()
            .expect("news entries lock poisoned")
            .get(topic_id)
            .map(|cards| {
                cards
                    .iter()
                    .filter(|card| card.expires_at > now)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    /// 弹幕文本命中某启用主题的关键词时，返回引用素材：
    /// news → 该主题最新未过期条目；text → 主题内容本身；builtin 不参与命中。
    /// 情绪类弹幕由调用方过滤（优先共情，不插资讯）。
    pub fn match_entry_for_text(
        &self,
        topics: &[TopicConfig],
        text: &str,
        now: i64,
    ) -> Option<SelectedTopic> {
        let haystack = text.to_lowercase();
        for topic in topics
            .iter()
            .filter(|topic| topic.enabled && topic.kind != "builtin")
        {
            let hit = topic.keywords.iter().any(|keyword| {
                let keyword = keyword.trim().to_lowercase();
                !keyword.is_empty() && haystack.contains(&keyword)
            });
            if !hit {
                continue;
            }
            if topic.kind == "text" {
                let content = topic.name.trim();
                if !content.is_empty() {
                    return Some(SelectedTopic {
                        key: format!("text:{}", topic.id),
                        category: "custom".to_owned(),
                        title: "自定义话题".to_owned(),
                        summary: content.chars().take(60).collect(),
                    });
                }
            } else if let Some(card) = self.entries(&topic.id, now).first() {
                return Some(SelectedTopic::from(card.clone()));
            }
        }
        None
    }

    pub fn delete_entry(&self, topic_id: &str, entry_id: &str) {
        let mut store = self.entries.lock().expect("news entries lock poisoned");
        if let Some(cards) = store.get_mut(topic_id) {
            cards.retain(|card| card.id != entry_id);
        }
    }

    pub fn snapshot(&self, topics: &[TopicConfig], now: i64) -> Vec<NewsTopicSnapshot> {
        let status = self.status.lock().expect("news status lock poisoned");
        topics
            .iter()
            .map(|topic| NewsTopicSnapshot {
                status: status.get(&topic.id).cloned().unwrap_or_default(),
                entries: self.entries(&topic.id, now),
                topic: topic.clone(),
            })
            .collect()
    }

    pub fn note_run_start(&self, topic_id: &str) {
        let mut status = self.status.lock().expect("news status lock poisoned");
        let slot = status.entry(topic_id.to_owned()).or_default();
        slot.running = true;
        slot.last_run_at = now_ms();
        slot.last_error = None;
    }

    pub fn note_run_result(&self, topic_id: &str, result: Result<(), String>) {
        let mut status = self.status.lock().expect("news status lock poisoned");
        let slot = status.entry(topic_id.to_owned()).or_default();
        slot.running = false;
        match result {
            Ok(()) => slot.last_ok_at = now_ms(),
            Err(error) => slot.last_error = Some(error),
        }
    }

    /// 自动收集是否到点（running 期间不重入；无启用主题不触发）。
    pub fn auto_collect_due(&self, auto_collect: bool, interval_min: u64, now: i64) -> bool {
        if !auto_collect || interval_min == 0 {
            return false;
        }
        if self.running.load(Ordering::SeqCst) {
            return false;
        }
        let last = *self
            .last_auto_collect_at
            .lock()
            .expect("news auto collect lock poisoned");
        now - last >= (interval_min as i64) * 60_000
    }

    /// 尝试取得全局收集锁（自动/手动共用，防重入）。
    pub fn begin_run(&self) -> bool {
        if self.running.swap(true, Ordering::SeqCst) {
            return false;
        }
        *self
            .last_auto_collect_at
            .lock()
            .expect("news auto collect lock poisoned") = now_ms();
        true
    }

    pub fn end_run(&self) {
        self.running.store(false, Ordering::SeqCst);
    }
}

/// 毫秒时间戳 → "YYYY-MM-DD HH:MM"（东八区，与 topics 的 time_context 口径一致）。
fn format_local_time(now_ms: i64) -> String {
    let shanghai = now_ms + 8 * 3_600_000;
    let days = shanghai.div_euclid(86_400_000);
    let millis_of_day = shanghai - days * 86_400_000;
    let hour = millis_of_day / 3_600_000;
    let minute = (millis_of_day % 3_600_000) / 60_000;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    // 年内天数必须用 era 内的年份（yoe），不能用完整公历年（否则得到乱码日期）
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = era * 400 + yoe;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02} {hour:02}:{minute:02}")
}

/// 收集请求的 messages：明确要求先检索、只收当前时间近 7 天的内容、
/// 当前时间取自系统时钟（公共唯一来源，不使用模型的内部日期）、只输出确知信息、严格 JSON 数组。
pub fn build_collect_messages(topic: &TopicConfig, now: i64) -> Vec<Value> {
    let keywords = topic.keywords.join("、");
    let time = format_local_time(now);
    let (date, weekday, _period) = crate::topics::local_time_context(now);
    let today_md = crate::topics::local_date_md(now);
    let week_ago_md = crate::topics::local_date_md(now - 6 * 86_400_000);
    vec![
        json!({
            "role": "system",
            "content": format!(
                "你是直播间的资讯收集助手。请通过联网检索整理指定主题最值得在直播间讨论的 top5 资讯。\n时效红线（必须严格遵守）：当前时间是 {date} 星期{weekday}（北京时间），「最近 7 天」的日期窗口是 {week_ago_md} 至 {today_md}（含当天）。只输出发生在这个日期窗口内的事件；窗口之外的旧闻一律不要输出，更不允许把旧事件标注成「今天/近期」。持续发酵的热点若确在窗口内有新进展，可以收录并写明进展日期。\n只输出真实可确认的信息；绝对不要编造时间、比分、数字、排名或引语；无法确认日期的事项宁可少报也不要编造。\n严格只输出一个 JSON 数组，不要输出任何其他内容。每个元素字段：\"title\"（标题，不超过 20 字）、\"summary\"（摘要，40-80 字，包含关键事实如对阵双方、比分、日期）、\"publishedAt\"（事件发生日期，必须写窗口内的真实日期，格式「M月D日」，如 \"11月17日\"；禁止写「今天/近期」这类模糊词）、\"source\"（信息来源，如官方公告、赛事官网、权威媒体报道；不确定写\"AI 检索整理\"）。"
            )
        }),
        json!({
            "role": "user",
            "content": format!(
                "当前时间：{time}（北京时间，以此为准；近 7 天 = {week_ago_md} 至 {today_md}）\n主题：{}\n关键词：{}\n\n请给出该主题最近 7 天内值得在直播间聊起来的 top5 资讯。",
                topic.name, keywords
            )
        }),
    ]
}

/// 今天 00:00（东八区，UTC 毫秒）与当前公历年。
/// 年份用 epoch_of_ym 反推（估算 + 校正），不依赖易错的逆算法；
/// 时间永远取自系统时钟（now 参数），不使用模型的内部日期。
fn local_day_start_and_year(now: i64) -> (i64, i64) {
    let shanghai = now + 8 * 3_600_000;
    let days = shanghai.div_euclid(86_400_000);
    let millis_of_day = shanghai - days * 86_400_000;
    let day_start = now - millis_of_day;
    let local = day_start + 8 * 3_600_000;
    let mut year = 1970 + days / 365;
    while epoch_of_ym(year + 1, 1).is_some_and(|next| next <= local) {
        year += 1;
    }
    while epoch_of_ym(year, 1).is_some_and(|start| start > local) {
        year -= 1;
    }
    (day_start, year)
}

/// M月D日（按当前公历年）距今整天数（今天 = 0）。
fn md_age_days(month: i64, day: i64, day_start: i64, year: i64) -> Option<i64> {
    let approx = epoch_of_ym(year, month)? + (day - 1) * 86_400_000;
    Some((day_start - approx) / 86_400_000)
}

/// 解析出的 publishedAt 若明确早于 14 天前（或晚于 1 天后），视为过期旧闻丢弃。
/// 支持「YYYY年M月」「M月D日」两种显式日期；「今天/昨天/近期」等模糊表述走矛盾检测。
fn published_too_old(published: &str, now: i64) -> bool {
    let (day_start, year) = local_day_start_and_year(now);
    if let Some((y, m)) = regex_free_year_month(published) {
        // YYYY年M月：取该月 1 号，早于 45 天前丢弃
        if let Some(approx) = epoch_of_ym(y, m) {
            return day_start - approx > 45 * 86_400_000;
        }
        return false;
    }
    if let Some((m, d)) = regex_free_month_day(published) {
        // M月D日：按当前年份估算，早于 14 天前或晚于 1 天后丢弃
        if let Some(age) = md_age_days(m, d, day_start, year) {
            return !(0..=14).contains(&age);
        }
    }
    false
}

/// 「旧闻冒充今天」矛盾检测：publishedAt 是模糊表述（今天/近期/空），
/// 但摘要开头（前 24 字）出现了近 7 天窗口之外的显式日期（如「（今天）9月10日…」）。
fn stale_masked_as_recent(published: &str, summary: &str, now: i64) -> bool {
    if !published.trim().is_empty()
        && (regex_free_year_month(published).is_some() || regex_free_month_day(published).is_some())
    {
        return false;
    }
    let head: String = summary.chars().take(24).collect();
    let (day_start, year) = local_day_start_and_year(now);
    let age = regex_free_year_month(&head)
        .and_then(|(y, m)| epoch_of_ym(y, m).map(|approx| (day_start - approx) / 86_400_000))
        .or_else(|| {
            regex_free_month_day(&head).and_then(|(m, d)| md_age_days(m, d, day_start, year))
        });
    matches!(age, Some(age) if !(0..=7).contains(&age))
}

/// 简易提取「YYYY年M月」，无正则依赖。
fn regex_free_year_month(text: &str) -> Option<(i64, i64)> {
    let chars: Vec<char> = text.chars().collect();
    let at = chars.windows(5).position(|window| {
        window[4] == '年'
            && window[..4]
                .iter()
                .all(|character| character.is_ascii_digit())
    })?;
    let year: i64 = chars[at..at + 4].iter().collect::<String>().parse().ok()?;
    let rest: String = chars[at + 5..].iter().collect();
    let month_digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if month_digits.is_empty() {
        return None;
    }
    let month: i64 = month_digits.parse().ok()?;
    if (1..=12).contains(&month) {
        Some((year, month))
    } else {
        None
    }
}

/// 简易提取「M月D日」。
fn regex_free_month_day(text: &str) -> Option<(i64, i64)> {
    let month_digits: String = text.chars().take_while(|c| c.is_ascii_digit()).collect();
    if month_digits.is_empty() {
        return None;
    }
    let month: i64 = month_digits.parse().ok()?;
    let after_month: String = text[month_digits.len()..].to_owned();
    let after_month = after_month.strip_prefix('月')?;
    let day_digits: String = after_month
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if day_digits.is_empty() || !after_month[day_digits.len()..].starts_with('日') {
        return None;
    }
    let day: i64 = day_digits.parse().ok()?;
    if (1..=31).contains(&month) && (1..=31).contains(&day) {
        Some((month, day))
    } else {
        None
    }
}

/// 年/月 → 该月 1 号 00:00（东八区）的毫秒时间戳（民用日期逆算法）。
fn epoch_of_ym(year: i64, month: i64) -> Option<i64> {
    let (y, m) = if month <= 2 {
        (year - 1, month + 12)
    } else {
        (year, month)
    };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5; // d = 1 → + d - 1 为 0
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400_000 - 8 * 3_600_000)
}

/// 容错解析 AI 返回：支持 ```json 代码块、裸数组或 {"items": [...]} 包装；
/// 整体 JSON 解析失败（如输出被 max_tokens 截断）时抢救文本中完整的 {...} 条目；
/// 只保留有标题的条目；发生时间描述并入摘要前缀；条目按有效期过期。
pub fn parse_collected(raw: &str, topic_id: &str, now: i64, ttl_ms: i64) -> Vec<FactCard> {
    let body = raw
        .trim()
        .strip_prefix("```")
        .map(|inner| {
            let inner = inner.strip_prefix("json").unwrap_or(inner);
            inner.strip_suffix("```").unwrap_or(inner).trim()
        })
        .unwrap_or(raw.trim());
    let take_str = |value: &Value, key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_owned()
    };
    let card_from_item = |(index, item): (usize, &Value)| -> Option<FactCard> {
        let title: String = take_str(item, "title").chars().take(40).collect();
        if title.is_empty() {
            return None;
        }
        let summary = take_str(item, "summary")
            .chars()
            .take(160)
            .collect::<String>();
        let published = take_str(item, "publishedAt")
            .chars()
            .take(20)
            .collect::<String>();
        // 时效红线：显式标注了过期日期的旧闻直接丢弃（模糊的「近期/今天」不过滤）
        if published_too_old(&published, now) {
            return None;
        }
        // 矛盾检测：标注「今天/近期」但摘要开头是窗口外的显式日期 → 旧闻冒充今天
        if stale_masked_as_recent(&published, &summary, now) {
            return None;
        }
        let source = take_str(item, "source")
            .chars()
            .take(30)
            .collect::<String>();
        let summary = if published.is_empty() {
            summary
        } else {
            format!("（{published}）{summary}")
        };
        Some(FactCard {
            id: format!("news:{topic_id}:{now}:{index}"),
            category: NEWS_CATEGORY.to_owned(),
            title,
            summary,
            source: if source.is_empty() {
                "AI 检索整理".to_owned()
            } else {
                source
            },
            source_url: String::new(),
            published_at: now,
            fetched_at: now,
            expires_at: now + ttl_ms.max(60_000),
        })
    };
    if let Ok(items) = serde_json::from_str::<Vec<Value>>(body) {
        return items
            .iter()
            .enumerate()
            .filter_map(card_from_item)
            .collect();
    }
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(items) = ["items", "news", "list", "data"]
            .iter()
            .find_map(|key| value.get(key).and_then(Value::as_array))
        {
            return items
                .iter()
                .enumerate()
                .filter_map(card_from_item)
                .collect();
        }
    }
    // 截断抢救：扫描文本中完整的 {...} 对象（输出被 max_tokens 截断时前几条的 JSON 仍完整）
    let mut salvaged = Vec::new();
    let mut depth = 0i32;
    let mut start = None;
    for (position, character) in body.char_indices() {
        match character {
            '{' => {
                if depth == 0 {
                    start = Some(position);
                }
                depth += 1;
            }
            '}' => {
                depth -= 1;
                if depth == 0 {
                    if let Some(at) = start.take() {
                        if let Ok(item) = serde_json::from_str::<Value>(&body[at..=position]) {
                            salvaged.push(item);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    salvaged
        .iter()
        .enumerate()
        .filter_map(card_from_item)
        .collect()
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

    fn topic() -> TopicConfig {
        TopicConfig {
            id: "t1".to_owned(),
            name: "测试主题".to_owned(),
            keywords: vec!["英雄联盟".to_owned(), "LOL".to_owned()],
            enabled: true,
            weight: 40,
            kind: "news".to_owned(),
        }
    }

    #[test]
    fn 解析裸数组并裁剪字段() {
        let raw = r#"[{"title":"BLG 3:1 夺冠","summary":"凌晨决赛 BLG 让一追三","publishedAt":"今天凌晨","source":"赛事官网"},{"title":"","summary":"无标题丢弃"}]"#;
        let cards = parse_collected(raw, "t1", 1000, 60_000);
        assert_eq!(cards.len(), 1);
        let card = &cards[0];
        assert_eq!(card.category, "news");
        assert!(card.summary.starts_with("（今天凌晨）"));
        assert_eq!(card.source, "赛事官网");
        assert_eq!(card.expires_at, 1000 + 60_000);
    }

    #[test]
    fn 解析代码块与对象包装() {
        let raw = "```json\n{\"items\":[{\"title\":\"a\",\"summary\":\"b\"}]}\n```";
        let cards = parse_collected(raw, "t1", 0, 60_000);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].source, "AI 检索整理");
        assert!(parse_collected("不是 JSON", "t1", 0, 60_000).is_empty());
    }

    #[test]
    fn 存储按相似标题覆盖旧条目() {
        let collector = NewsCollector::default();
        let mk = |title: &str, now: i64| FactCard {
            id: format!("news:t1:{now}:0"),
            category: NEWS_CATEGORY.to_owned(),
            title: title.to_owned(),
            summary: String::new(),
            source: String::new(),
            source_url: String::new(),
            published_at: now,
            fetched_at: now,
            expires_at: now + 1000,
        };
        collector.store("t1", vec![mk("BLG 夺得 S15 全球总决赛冠军", 1)], 10);
        collector.store("t1", vec![mk("BLG夺得S15全球总决赛冠军！", 2)], 10);
        let entries = collector.entries("t1", 0);
        assert_eq!(entries.len(), 1, "标题轻微差异的重复资讯应覆盖而非堆积");
        assert_eq!(entries[0].title, "BLG夺得S15全球总决赛冠军！");
        // 不同事件不受影响，正常累积到上限
        collector.store("t1", vec![mk("TES 官宣新教练组", 3)], 10);
        collector.store("t1", vec![mk("LPL 夏季赛开赛", 4)], 10);
        assert_eq!(collector.entries("t1", 0).len(), 3);
    }

    #[test]
    fn 显式过期日期的条目被丢弃() {
        // 固定“当前时间”为 2026-11-18 12:00（东八区）
        let now = epoch_of_ym(2026, 11).unwrap() + 17 * 86_400_000 + 12 * 3_600_000;
        assert!(published_too_old("2025年11月", now), "一年前的旧闻丢弃");
        assert!(published_too_old("2025年11月决赛 BLG 夺冠", now));
        assert!(published_too_old("11月1日", now), "17 天前丢弃");
        assert!(published_too_old("12月2日", now), "未来日期丢弃");
        assert!(!published_too_old("11月17日", now), "昨天保留");
        assert!(!published_too_old("今天", now));
        assert!(!published_too_old("昨天凌晨", now));
        assert!(!published_too_old("近期", now), "模糊表述不过滤");
        assert!(!published_too_old("", now));
        // 解析层整体生效
        let raw = r#"[
            {"title":"旧闻","summary":"s","publishedAt":"2025年11月"},
            {"title":"新闻","summary":"s","publishedAt":"11月17日"}
        ]"#;
        let cards = parse_collected(raw, "t1", now, 3_600_000);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "新闻");
        // 「旧闻冒充今天」：标注今天、摘要开头是 9 月 10 日 → 丢弃
        let masked = r#"[{"title":"赛程","summary":"9月10日官方公布全球总决赛赛程：11月17日开赛","publishedAt":"今天"}]"#;
        assert!(parse_collected(masked, "t1", now, 3_600_000).is_empty());
        // 标注今天且摘要开头确为昨天 → 保留
        let fresh = r#"[{"title":"战报","summary":"11月17日晚决赛战罢，BLG 3:1 夺冠","publishedAt":"今天"}]"#;
        assert_eq!(parse_collected(fresh, "t1", now, 3_600_000).len(), 1);
    }

    #[test]
    fn 截断的数组仍抢救出完整条目() {
        // 模拟 max_tokens 截断：第 3 条只写了一半
        let raw =
            r#"[{"title":"新闻一","summary":"a"},{"title":"新闻二","summary":"b"},{"title":"新"#;
        let cards = parse_collected(raw, "t1", 0, 60_000);
        assert_eq!(cards.len(), 2, "被截断时应抢救出完整条目");
        assert_eq!(cards[0].title, "新闻一");
    }

    #[test]
    fn 本地时间与收集提示词日期准确() {
        // 锚点：2026-11-18 18:30（东八区）= UTC 10:30，防止 civil 日期算法回归出乱码
        let now = 1_794_997_800_000;
        assert_eq!(format_local_time(now), "2026-11-18 18:30");
        let (date, weekday, _period) = crate::topics::local_time_context(now);
        assert_eq!(date, "2026-11-18");
        assert_eq!(weekday, "三");
        let messages = build_collect_messages(&topic(), now);
        let system = messages[0]["content"].as_str().unwrap();
        let user = messages[1]["content"].as_str().unwrap();
        assert!(
            system.contains("2026-11-18"),
            "system 应包含准确日期: {system}"
        );
        assert!(
            system.contains("11月12日 至 11月18日"),
            "7 天窗口日期应准确: {system}"
        );
        assert!(
            user.contains("2026-11-18 18:30"),
            "user 应包含准确时间: {user}"
        );
    }

    #[test]
    fn 收集提示词带当前时间并要求近七天() {
        let messages = build_collect_messages(&topic(), 1_800_000_000_000);
        let system = messages[0]["content"].as_str().unwrap();
        let user = messages[1]["content"].as_str().unwrap();
        assert!(system.contains("最近 7 天"), "system 要求时效");
        assert!(system.contains("旧闻"), "禁止旧闻");
        assert!(user.contains("当前时间"), "user 带当前时间");
        assert!(user.contains("最近 7 天"));
    }

    #[test]
    fn 存储按标题去重并截断() {
        let collector = NewsCollector::default();
        let mk = |title: &str, now: i64| FactCard {
            id: format!("news:t1:{now}:0"),
            category: NEWS_CATEGORY.to_owned(),
            title: title.to_owned(),
            summary: String::new(),
            source: String::new(),
            source_url: String::new(),
            published_at: now,
            fetched_at: now,
            expires_at: now + 1000,
        };
        collector.store("t1", vec![mk("旧闻", 1)], 3);
        collector.store("t1", vec![mk("新事", 2), mk("旧闻", 3), mk("三事", 4)], 3);
        let entries = collector.entries("t1", 0);
        let titles: Vec<&str> = entries.iter().map(|card| card.title.as_str()).collect();
        assert_eq!(titles, vec!["三事", "新事", "旧闻"]);
        assert!(collector.entries("t1", 2000).is_empty(), "过期条目不返回");
    }

    #[test]
    fn 关键词命中返回最新条目() {
        let collector = NewsCollector::default();
        let raw = r#"[{"title":"战报一","summary":"s"},{"title":"战报二","summary":"s"}]"#;
        collector.store("t1", parse_collected(raw, "t1", 0, 100_000), 10);
        let hit = collector
            .match_entry_for_text(&[topic()], "今晚LOL比赛看了吗", 50)
            .expect("应命中关键词");
        assert_eq!(hit.title, "战报二");
        assert!(collector
            .match_entry_for_text(&[topic()], "今晚吃饭了吗", 50)
            .is_none());
    }

    #[test]
    fn 自动收集调度判断() {
        let collector = NewsCollector::default();
        assert!(!collector.auto_collect_due(true, 30, 0), "尚未到点");
        assert!(collector.auto_collect_due(true, 30, 31 * 60_000));
        assert!(!collector.auto_collect_due(false, 30, 31 * 60_000));
        assert!(!collector.auto_collect_due(true, 0, 31 * 60_000));
        assert!(collector.begin_run());
        assert!(
            !collector.auto_collect_due(true, 30, 31 * 60_000),
            "收集中不重入"
        );
        collector.end_run();
    }

    #[test]
    fn 快照包含状态与未过期条目() {
        let collector = NewsCollector::default();
        collector.store(
            "t1",
            parse_collected(r#"[{"title":"a"}]"#, "t1", 0, 100_000),
            10,
        );
        collector.note_run_start("t1");
        collector.note_run_result("t1", Ok(()));
        let snapshots = collector.snapshot(&[topic()], 50);
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].entries.len(), 1);
        assert!(snapshots[0].status.last_ok_at > 0);
        assert!(!snapshots[0].status.running);
    }

    #[test]
    fn 资讯缓存序列化后可在重启时恢复() {
        let collector = NewsCollector::default();
        collector.store(
            "t1",
            parse_collected(
                r#"[{"title":"保留这条资讯","summary":"重启后仍在"}]"#,
                "t1",
                0,
                100_000,
            ),
            10,
        );
        collector.note_run_start("t1");
        let saved = collector.persisted_state();
        assert!(!saved.status["t1"].running, "运行中标记不能持久化");
        let restored = NewsCollector::default();
        restored.restore(serde_json::from_value(serde_json::to_value(saved).unwrap()).unwrap());
        let entries = restored.entries("t1", 50);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].title, "保留这条资讯");
    }
}
