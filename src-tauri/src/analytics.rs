//! 单场互动转化归因引擎（60 秒窗口）：
//! - 当行为触发器、热舞、小游戏或人格 Buff 触发时开启 60 秒观察窗口；
//! - 统计窗口内产生的点赞、弹幕、关注与钻石贡献增量；
//! - 产出“吸睛 TOP 玩法”“最佳转化动作”及“冷场时段”供赛后复盘。

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const WINDOW_MS: i64 = 60_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionRecord {
    pub id: String,
    pub action_kind: String,
    pub action_label: String,
    pub triggered_at: i64,
    pub window_end_at: i64,
    pub likes_delta: i64,
    pub chats_delta: i64,
    pub follows_delta: i64,
    pub diamonds_delta: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionAttributionStat {
    pub action_kind: String,
    pub action_label: String,
    pub trigger_count: u64,
    pub likes_delta: i64,
    pub chats_delta: i64,
    pub follows_delta: i64,
    pub diamonds_delta: i64,
    pub score: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColdSlotStat {
    pub slot_label: String,
    pub interaction_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsSummary {
    pub total_triggers: u64,
    pub total_attributed_diamonds: i64,
    pub top_actions: Vec<ActionAttributionStat>,
    pub best_gift_action: Option<ActionAttributionStat>,
    pub coldest_slots: Vec<ColdSlotStat>,
    pub recent_records: Vec<ConversionRecord>,
}

#[derive(Debug, Default)]
struct InnerState {
    active_windows: VecDeque<ConversionRecord>,
    in_memory_done: Vec<ConversionRecord>,
    /// 每 10 分钟桶（bucket_idx = ts / 600_000）的互动频次，用于识别最冷场时段
    slot_activity: HashMap<i64, u64>,
    seq: u64,
}

#[derive(Debug, Default)]
pub struct AnalyticsEngine {
    inner: Mutex<InnerState>,
}

fn format_slot_beijing(bucket_10min: i64) -> String {
    let total_mins = (bucket_10min * 10) + 8 * 60;
    let day_mins = total_mins.rem_euclid(1440);
    let h = day_mins / 60;
    let m = day_mins % 60;
    let end_mins = (day_mins + 10) % 1440;
    format!("{h:02}:{m:02}-{:02}:{:02}", end_mins / 60, end_mins % 60)
}

impl AnalyticsEngine {
    pub fn record_trigger(
        &self,
        action_kind: &str,
        action_label: &str,
        now: i64,
    ) -> ConversionRecord {
        let mut s = self.inner.lock().expect("analytics lock poisoned");
        s.seq += 1;
        let rec = ConversionRecord {
            id: format!("conv-{now}-{}", s.seq),
            action_kind: action_kind.trim().to_owned(),
            action_label: action_label.trim().to_owned(),
            triggered_at: now,
            window_end_at: now + WINDOW_MS,
            likes_delta: 0,
            chats_delta: 0,
            follows_delta: 0,
            diamonds_delta: 0,
        };
        s.active_windows.push_back(rec.clone());
        while s.active_windows.len() > 120 {
            if let Some(old) = s.active_windows.pop_front() {
                s.in_memory_done.push(old);
            }
        }
        rec
    }

    pub fn record_event_outcome(
        &self,
        likes: i64,
        chats: i64,
        follows: i64,
        diamonds: i64,
        now: i64,
    ) {
        let mut s = self.inner.lock().expect("analytics lock poisoned");
        let bucket = now / 600_000;
        let count = s.slot_activity.entry(bucket).or_insert(0);
        *count = count.saturating_add(1);
        for item in &mut s.active_windows {
            if now >= item.triggered_at && now <= item.window_end_at {
                item.likes_delta += likes;
                item.chats_delta += chats;
                item.follows_delta += follows;
                item.diamonds_delta += diamonds;
            }
        }
    }

    pub fn drain_finalized(&self, now: i64) -> Vec<ConversionRecord> {
        let mut s = self.inner.lock().expect("analytics lock poisoned");
        let mut finalized = Vec::new();
        while s
            .active_windows
            .front()
            .is_some_and(|item| now >= item.window_end_at)
        {
            if let Some(done) = s.active_windows.pop_front() {
                s.in_memory_done.push(done.clone());
                finalized.push(done);
            }
        }
        if s.in_memory_done.len() > 500 {
            let excess = s.in_memory_done.len() - 500;
            s.in_memory_done.drain(0..excess);
        }
        finalized
    }

    pub fn clear(&self) {
        let mut s = self.inner.lock().expect("analytics lock poisoned");
        s.active_windows.clear();
        s.in_memory_done.clear();
        s.slot_activity.clear();
    }

    pub fn summarize(&self, persisted: &[ConversionRecord]) -> AnalyticsSummary {
        let s = self.inner.lock().expect("analytics lock poisoned");
        let mut by_id: HashMap<String, ConversionRecord> = HashMap::new();
        for rec in persisted {
            by_id.insert(rec.id.clone(), rec.clone());
        }
        for rec in &s.in_memory_done {
            by_id.entry(rec.id.clone()).or_insert_with(|| rec.clone());
        }
        for rec in &s.active_windows {
            by_id.insert(rec.id.clone(), rec.clone());
        }

        let mut all: Vec<ConversionRecord> = by_id.into_values().collect();
        all.sort_by_key(|a| std::cmp::Reverse(a.triggered_at));

        let mut grouped: HashMap<(String, String), ActionAttributionStat> = HashMap::new();
        let mut total_attributed_diamonds = 0i64;
        for rec in &all {
            total_attributed_diamonds += rec.diamonds_delta;
            let key = (rec.action_kind.clone(), rec.action_label.clone());
            let entry = grouped.entry(key).or_insert_with(|| ActionAttributionStat {
                action_kind: rec.action_kind.clone(),
                action_label: rec.action_label.clone(),
                trigger_count: 0,
                likes_delta: 0,
                chats_delta: 0,
                follows_delta: 0,
                diamonds_delta: 0,
                score: 0,
            });
            entry.trigger_count += 1;
            entry.likes_delta += rec.likes_delta;
            entry.chats_delta += rec.chats_delta;
            entry.follows_delta += rec.follows_delta;
            entry.diamonds_delta += rec.diamonds_delta;
            entry.score = entry.diamonds_delta * 10
                + entry.follows_delta * 8
                + entry.chats_delta * 3
                + entry.likes_delta;
        }

        let mut top_actions: Vec<ActionAttributionStat> = grouped.into_values().collect();
        top_actions.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.trigger_count.cmp(&a.trigger_count))
        });
        let best_gift_action = top_actions
            .iter()
            .filter(|a| a.diamonds_delta > 0)
            .max_by_key(|a| a.diamonds_delta)
            .cloned();

        let mut coldest: Vec<(i64, u64)> = s.slot_activity.iter().map(|(&b, &c)| (b, c)).collect();
        coldest.sort_by_key(|item| item.1);
        let coldest_slots = coldest
            .into_iter()
            .take(3)
            .map(|(bucket, count)| ColdSlotStat {
                slot_label: format_slot_beijing(bucket),
                interaction_count: count,
            })
            .collect();

        AnalyticsSummary {
            total_triggers: all.len() as u64,
            total_attributed_diamonds,
            top_actions: top_actions.into_iter().take(5).collect(),
            best_gift_action,
            coldest_slots,
            recent_records: all.into_iter().take(20).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analytics_attributes_60s_window_and_summarizes_top_actions() {
        let engine = AnalyticsEngine::default();
        engine.record_trigger("throw", "番茄砸脸", 1_000);
        engine.record_event_outcome(5, 2, 1, 50, 15_000);
        engine.record_event_outcome(10, 4, 0, 100, 90_000); // 超出第一个 60s 窗口

        let done = engine.drain_finalized(70_000);
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].likes_delta, 5);
        assert_eq!(done[0].diamonds_delta, 50);

        let summary = engine.summarize(&done);
        assert_eq!(summary.total_triggers, 1);
        assert_eq!(summary.top_actions[0].action_label, "番茄砸脸");
        assert_eq!(
            summary.best_gift_action.as_ref().unwrap().diamonds_delta,
            50
        );
    }
}
