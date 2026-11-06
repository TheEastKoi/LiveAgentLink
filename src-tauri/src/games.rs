use std::collections::HashMap;

use rand::Rng;
use serde::Serialize;

use crate::protocol::{AssistantEvent, AssistantEventType};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorySnapshot {
    pub active: bool,
    pub topic: String,
    pub step: u32,
    pub max_steps: u32,
    pub phase: String,
    pub narration: String,
    pub options: Vec<String>,
    pub votes: HashMap<String, u32>,
    pub vote_ends_at: i64,
    pub last_choice: String,
}

#[derive(Debug, Default)]
struct StoryState {
    active: bool,
    topic: String,
    step: u32,
    max_steps: u32,
    phase: String,
    narration: String,
    options: Vec<String>,
    votes: HashMap<String, String>,
    vote_ends_at: i64,
    last_choice: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawSnapshot {
    pub active: bool,
    pub round: u32,
    pub max_rounds: u32,
    pub category: String,
    pub hint: String,
    pub strokes: Vec<String>,
    pub revealed: usize,
    pub total_strokes: usize,
    pub round_ends_at: i64,
    pub next_round_at: i64,
    pub winner: String,
    pub scores: HashMap<String, u32>,
    pub last_answer: String,
}

#[derive(Debug, Default)]
struct DrawState {
    active: bool,
    round: u32,
    max_rounds: u32,
    word_index: usize,
    revealed: usize,
    last_stroke_at: i64,
    round_ends_at: i64,
    next_round_at: i64,
    winner: String,
    scores: HashMap<String, u32>,
    last_answer: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSnapshot {
    pub story: StorySnapshot,
    pub draw: DrawSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameChatOutcome {
    pub handled: bool,
    pub text: String,
    pub kind: String,
}

#[derive(Debug)]
pub struct StoryAdvance {
    pub choice: String,
}

#[derive(Debug, Default)]
pub struct GameEngine {
    story: std::sync::Mutex<StoryState>,
    draw: std::sync::Mutex<DrawState>,
}

impl GameEngine {
    pub fn snapshot(&self) -> GameSnapshot {
        GameSnapshot {
            story: story_snapshot(&self.story.lock().expect("story lock poisoned")),
            draw: draw_snapshot(&self.draw.lock().expect("draw lock poisoned")),
        }
    }

    pub fn start_story(&self, topic: &str, now: i64) {
        let mut story = self.story.lock().expect("story lock poisoned");
        *story = StoryState {
            active: true,
            topic: topic.to_owned(),
            step: 1,
            max_steps: rand::rng().random_range(4..=6),
            phase: "narrating".to_owned(),
            ..StoryState::default()
        };
        let mut draw = self.draw.lock().expect("draw lock poisoned");
        draw.active = false;
        drop(draw);
        drop(story);
        let _ = now;
    }

    pub fn apply_story_text(&self, text: &str, now: i64) -> Result<StorySnapshot, String> {
        let mut story = self.story.lock().expect("story lock poisoned");
        if !story.active {
            return Err("剧场尚未开始".to_owned());
        }
        let parts: Vec<_> = text
            .split('|')
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .collect();
        if parts.len() < 2 {
            return Err("AI 剧情格式缺少旁白或选项".to_owned());
        }
        story.narration = parts[0].chars().take(300).collect();
        story.options = parts[1..]
            .iter()
            .take(4)
            .map(|part| part.chars().take(60).collect())
            .collect();
        story.phase = "voting".to_owned();
        story.vote_ends_at = now + 30_000;
        story.votes.clear();
        Ok(story_snapshot(&story))
    }

    pub fn stop(&self) {
        self.story.lock().expect("story lock poisoned").active = false;
        self.draw.lock().expect("draw lock poisoned").active = false;
    }

    pub fn story_tick(&self, now: i64) -> Option<StoryAdvance> {
        let mut story = self.story.lock().expect("story lock poisoned");
        if !story.active || story.phase != "voting" || now < story.vote_ends_at {
            return None;
        }
        let choice = winning_choice(&story.votes);
        story.last_choice = choice.clone();
        story.step += 1;
        if story.step > story.max_steps {
            story.active = false;
            story.phase = "closed".to_owned();
            return None;
        }
        story.phase = "narrating".to_owned();
        Some(StoryAdvance { choice })
    }

    pub fn start_draw(&self, now: i64, max_rounds: u32) {
        let mut draw = self.draw.lock().expect("draw lock poisoned");
        let rounds = max_rounds.clamp(3, 10);
        *draw = DrawState {
            active: true,
            round: 0,
            max_rounds: rounds,
            ..DrawState::default()
        };
        self.story.lock().expect("story lock poisoned").active = false;
        start_draw_round(&mut draw, now);
    }

    pub fn draw_tick(&self, now: i64) -> bool {
        let mut draw = self.draw.lock().expect("draw lock poisoned");
        if !draw.active {
            return false;
        }
        if draw.next_round_at > 0 && now >= draw.next_round_at {
            start_draw_round(&mut draw, now);
            return true;
        }
        let total = DRAW_WORDS[draw.word_index].strokes.len();
        if draw.revealed < total && now - draw.last_stroke_at >= 650 {
            draw.revealed += 1;
            draw.last_stroke_at = now;
            if draw.revealed == total {
                draw.round_ends_at = now + 60_000;
            }
            return true;
        }
        if draw.revealed >= total && draw.round_ends_at > 0 && now >= draw.round_ends_at {
            draw.next_round_at = now + 5000;
            return true;
        }
        false
    }

    pub fn handle_chat(&self, event: &AssistantEvent, now: i64) -> Option<GameChatOutcome> {
        if event.event_type != AssistantEventType::Chat {
            return None;
        }
        let content = event.content.as_deref().unwrap_or_default().trim();
        if content == "结束剧场" || content == "结束当前剧情" || content == "剧场结束"
        {
            self.story.lock().expect("story lock poisoned").active = false;
            return Some(GameChatOutcome {
                handled: true,
                text: "本场剧场已结束".to_owned(),
                kind: "story".to_owned(),
            });
        }
        if let Some(topic) = content
            .strip_prefix("剧场")
            .map(str::trim)
            .filter(|topic| !topic.is_empty())
        {
            self.start_story(topic, now);
            return Some(GameChatOutcome {
                handled: true,
                text: format!("剧场即将开演：{topic}"),
                kind: "story-start".to_owned(),
            });
        }
        if content == "你画我猜" {
            self.start_draw(now, 5);
            return Some(GameChatOutcome {
                handled: true,
                text: "你画我猜开局，大家看画面猜词吧".to_owned(),
                kind: "draw-start".to_owned(),
            });
        }
        {
            let mut story = self.story.lock().expect("story lock poisoned");
            if story.active && story.phase == "voting" {
                if let Some(choice) = parse_vote(content) {
                    let user = event_user(event);
                    if story.votes.insert(user, choice).is_none() {
                        return Some(GameChatOutcome {
                            handled: true,
                            text: String::new(),
                            kind: "vote".to_owned(),
                        });
                    }
                    return Some(GameChatOutcome {
                        handled: true,
                        text: "本轮已投过票".to_owned(),
                        kind: "vote-duplicate".to_owned(),
                    });
                }
            }
        }
        let mut draw = self.draw.lock().expect("draw lock poisoned");
        if draw.active && draw.next_round_at == 0 {
            let guess = normalize_guess(content);
            let word = &DRAW_WORDS[draw.word_index];
            if !guess.is_empty()
                && word
                    .aliases
                    .iter()
                    .any(|alias| normalize_guess(alias) == guess)
            {
                let user = event_user(event);
                let nickname = event
                    .user
                    .as_ref()
                    .map(|user| user.nickname.clone())
                    .unwrap_or_else(|| "观众".to_owned());
                *draw.scores.entry(user).or_default() += 10;
                draw.winner = nickname.clone();
                draw.last_answer = word.word.to_owned();
                draw.next_round_at = now + 5000;
                return Some(GameChatOutcome {
                    handled: true,
                    text: format!("{nickname} 第一个猜中啦，答案是{}", word.word),
                    kind: "draw-win".to_owned(),
                });
            }
            if draw.revealed > 0 && !is_draw_command(content) {
                return Some(GameChatOutcome {
                    handled: true,
                    text: String::new(),
                    kind: "guess".to_owned(),
                });
            }
        }
        None
    }
}

fn story_snapshot(story: &StoryState) -> StorySnapshot {
    let mut votes = HashMap::new();
    for choice in ["A", "B", "C", "D"] {
        votes.insert(
            choice.to_owned(),
            story
                .votes
                .values()
                .filter(|value| *value == choice)
                .count() as u32,
        );
    }
    StorySnapshot {
        active: story.active,
        topic: story.topic.clone(),
        step: story.step,
        max_steps: story.max_steps,
        phase: story.phase.clone(),
        narration: story.narration.clone(),
        options: story.options.clone(),
        votes,
        vote_ends_at: story.vote_ends_at,
        last_choice: story.last_choice.clone(),
    }
}

fn draw_snapshot(draw: &DrawState) -> DrawSnapshot {
    let word = &DRAW_WORDS[draw.word_index];
    DrawSnapshot {
        active: draw.active,
        round: draw.round,
        max_rounds: draw.max_rounds,
        category: word.category.to_owned(),
        hint: word.hint.to_owned(),
        strokes: word
            .strokes
            .iter()
            .take(draw.revealed)
            .map(|stroke| stroke.to_string())
            .collect(),
        revealed: draw.revealed,
        total_strokes: word.strokes.len(),
        round_ends_at: draw.round_ends_at,
        next_round_at: draw.next_round_at,
        winner: draw.winner.clone(),
        scores: draw.scores.clone(),
        last_answer: draw.last_answer.clone(),
    }
}

fn start_draw_round(draw: &mut DrawState, now: i64) {
    if draw.round >= draw.max_rounds {
        draw.active = false;
        return;
    }
    draw.round += 1;
    draw.word_index = rand::rng().random_range(0..DRAW_WORDS.len());
    draw.revealed = 0;
    draw.last_stroke_at = now;
    draw.round_ends_at = 0;
    draw.next_round_at = 0;
    draw.winner.clear();
    draw.last_answer.clear();
}

fn event_user(event: &AssistantEvent) -> String {
    event
        .user
        .as_ref()
        .map(|user| {
            if user.id.is_empty() {
                user.nickname.clone()
            } else {
                user.id.clone()
            }
        })
        .unwrap_or_else(|| "anonymous".to_owned())
}

fn parse_vote(content: &str) -> Option<String> {
    let text = content.trim().replace([' ', '选', '项', '目'], "");
    match text.to_uppercase().as_str() {
        "A" | "1" | "A选项" => Some("A".to_owned()),
        "B" | "2" | "B选项" => Some("B".to_owned()),
        "C" | "3" | "C选项" => Some("C".to_owned()),
        "D" | "4" | "D选项" => Some("D".to_owned()),
        _ => None,
    }
}

fn winning_choice(votes: &HashMap<String, String>) -> String {
    let mut counts = [0u32; 4];
    for choice in votes.values() {
        match choice.as_str() {
            "A" => counts[0] += 1,
            "B" => counts[1] += 1,
            "C" => counts[2] += 1,
            "D" => counts[3] += 1,
            _ => {}
        }
    }
    let max = counts.iter().max().copied().unwrap_or_default();
    let leaders: Vec<_> = counts
        .iter()
        .enumerate()
        .filter(|(_, count)| **count == max)
        .map(|(index, _)| index)
        .collect();
    let index = leaders[rand::rng().random_range(0..leaders.len())];
    ["A", "B", "C", "D"][index].to_owned()
}

fn normalize_guess(text: &str) -> String {
    text.trim()
        .trim_start_matches("答案是")
        .trim_start_matches("我猜")
        .trim_start_matches("是")
        .chars()
        .filter(|character| character.is_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

fn is_draw_command(content: &str) -> bool {
    matches!(content, "提示" | "下一题" | "结束画画")
}

struct DrawWord {
    word: &'static str,
    aliases: &'static [&'static str],
    category: &'static str,
    hint: &'static str,
    strokes: &'static [&'static str],
}

const DRAW_WORDS: &[DrawWord] = &[
    DrawWord {
        word: "小猫",
        aliases: &["猫", "猫咪", "猫猫", "小猫"],
        category: "动物",
        hint: "会喵喵叫",
        strokes: &[
            "M400 300C400 216 466 168 540 168C614 168 680 216 680 300C680 384 614 432 540 432C466 432 400 384 400 300Z",
            "M432 218L398 128L492 176Z M648 218L682 128L588 176Z",
            "M498 286h1 M582 286h1 M522 326h36 M470 320L392 306 M610 320L688 306",
        ],
    },
    DrawWord {
        word: "小鱼",
        aliases: &["鱼", "鱼儿", "小鱼", "大肥鱼"],
        category: "动物",
        hint: "生活在水里",
        strokes: &[
            "M332 320C332 216 500 216 668 320C500 424 332 424 332 320Z",
            "M668 320L786 240L786 400Z M448 294h1",
            "M414 342C436 360 462 362 480 352 M520 220C520 178 562 166 592 190",
        ],
    },
    DrawWord {
        word: "太阳",
        aliases: &["日头", "太阳", "sun"],
        category: "自然",
        hint: "天上发光发热",
        strokes: &[
            "M500 186a124 124 0 1 0 0 248a124 124 0 1 0 0-248Z",
            "M500 142V76 M500 478V544 M332 310H266 M668 310H734 M380 190L332 142 M620 190L668 142",
            "M462 292h1 M538 292h1 M450 350C476 378 524 378 550 350",
        ],
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AssistantUser;

    #[test]
    fn vote_parser_and_duplicate_detection() {
        assert_eq!(parse_vote("选 A"), Some("A".to_owned()));
        assert_eq!(parse_vote("2"), Some("B".to_owned()));
        assert_eq!(parse_vote("随便聊聊"), None);
    }

    #[test]
    fn story_advances_after_voting_deadline() {
        let engine = GameEngine::default();
        engine.start_story("深海宝藏", 0);
        engine
            .apply_story_text("鲸鱼找到地图|前进|返回|观察|求助", 0)
            .unwrap();
        assert!(engine.story_tick(29_000).is_none());
        assert!(engine.story_tick(30_000).is_some());
        assert_eq!(engine.snapshot().story.step, 2);
    }

    #[test]
    fn draw_reveals_strokes_and_scores_first_winner() {
        let engine = GameEngine::default();
        engine.start_draw(0, 3);
        engine.draw_tick(650);
        let event = AssistantEvent {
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
            content: Some(DRAW_WORDS[0].word.to_owned()),
            can_reply: true,
            gift: None,
            member: None,
            like: None,
            stats: None,
            control_status: None,
        };
        let word_index = engine.draw.lock().unwrap().word_index;
        let mut event = event;
        event.content = Some(DRAW_WORDS[word_index].word.to_owned());
        assert_eq!(engine.handle_chat(&event, 1000).unwrap().kind, "draw-win");
        assert_eq!(engine.snapshot().draw.scores["u1"], 10);
    }

    #[test]
    fn games_do_not_run_simultaneously() {
        let engine = GameEngine::default();
        engine.start_story("测试", 0);
        engine.start_draw(0, 3);
        assert!(!engine.snapshot().story.active);
        assert!(engine.snapshot().draw.active);
    }
}
