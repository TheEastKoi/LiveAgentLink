//! AI 主持轻互动小游戏引擎：
//! 1. Emoji 猜电影/动漫/热梗；
//! 2. 冷知识快问快答（Trivia，中英兼容）；
//! 3. 20 Questions / 海龟汤是非引导猜词。

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MiniGameKind {
    EmojiGuess,
    Trivia,
    TwentyQuestions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MiniGameStatus {
    #[default]
    Idle,
    Running,
    Won,
    Expired,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniGameSnapshot {
    pub status: MiniGameStatus,
    pub kind: Option<MiniGameKind>,
    pub prompt: String,
    pub hint: String,
    pub remaining_sec: u64,
    pub questions_used: u32,
    pub winner_nickname: Option<String>,
    pub revealed_answer: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MiniGameHit {
    #[allow(dead_code)]
    pub kind: MiniGameKind,
    pub user_id: String,
    pub nickname: String,
    pub answer: String,
    pub bonus_points: u64,
}

#[derive(Debug, Clone)]
struct Puzzle {
    kind: MiniGameKind,
    prompt: &'static str,
    hint: &'static str,
    answer_display: &'static str,
    accepted: &'static [&'static str],
}

fn builtin_puzzles() -> Vec<Puzzle> {
    vec![
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "🚢 🧊 💑 🎻",
            hint: "经典灾难爱情电影 / Classic movie (4/7 words)",
            answer_display: "泰坦尼克号 / Titanic",
            accepted: &["泰坦尼克", "titanic"],
        },
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "🦁 👑 🌅 🐗",
            hint: "迪士尼动物王国成长记 / Disney animation",
            answer_display: "狮子王 / The Lion King",
            accepted: &["狮子王", "lion king"],
        },
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "🧙‍♂️ ⚡ 🦉 🏰",
            hint: "魔法学院与闪电疤痕 / Boy wizard",
            answer_display: "哈利波特 / Harry Potter",
            accepted: &["哈利波特", "harry potter"],
        },
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "🍥 🦊 🥷 🍜",
            hint: "木叶村爱吃拉面的忍者 / Hokage ninja",
            answer_display: "火影忍者 / Naruto",
            accepted: &["火影", "naruto"],
        },
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "🕷️ 🕸️ 🧑‍🎓 🏙️",
            hint: "高楼间荡蛛丝的邻居英雄 / Marvel hero",
            answer_display: "蜘蛛侠 / Spider-Man",
            accepted: &["蜘蛛侠", "spiderman", "spider-man", "spider man"],
        },
        Puzzle {
            kind: MiniGameKind::EmojiGuess,
            prompt: "❄️ 👸 ⛄ 🏰",
            hint: "Let It Go 冰雪姐妹 / Disney frozen sisters",
            answer_display: "冰雪奇缘 / Frozen",
            accepted: &["冰雪奇缘", "frozen"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【冷知识抢答】哪种水果其实属于“浆果”，而草莓反而严格算不上？(香蕉/草莓/苹果)",
            hint: "黄皮弯弯的常见水果 / A yellow curved fruit!",
            answer_display: "香蕉 / Banana",
            accepted: &["香蕉", "banana"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【冷知识抢答】章鱼一共有几颗心脏？(1 / 2 / 3)",
            hint: "比人类多两颗 / More than two",
            answer_display: "3颗 / 3",
            accepted: &["3", "三"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【Trivia】Which planet in our solar system rotates clockwise (retrograde) from east to west?",
            hint: "太阳系第二颗行星 / Second planet from the Sun",
            answer_display: "金星 / Venus",
            accepted: &["金星", "venus"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【Trivia】蜂蜜放几千年也不会变质吗？回答 会 / 不会 (Does pure honey spoil?)",
            hint: "考古学家在金字塔里吃过几千年前的蜂蜜",
            answer_display: "不会 / No",
            accepted: &["不会", "no", "不会变质"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【冷知识抢答】太阳系中哪颗行星的一天比它的一年还长？(金星/火星/木星)",
            hint: "它自转超慢 / Second planet from the Sun",
            answer_display: "金星 / Venus",
            accepted: &["金星", "venus"],
        },
        Puzzle {
            kind: MiniGameKind::Trivia,
            prompt: "【Trivia】新加坡鱼尾狮雕像的英文名字叫什么？",
            hint: "Lion + Mermaid 组合词",
            answer_display: "Merlion / 鱼尾狮",
            accepted: &["merlion", "鱼尾狮"],
        },
        Puzzle {
            kind: MiniGameKind::TwentyQuestions,
            prompt: "【海龟汤 / 是非猜】我心中想好了一个「日常随身物品」，大家可以刷是非题猜它是什么，直接猜中名字就算赢！",
            hint: "每日充电、能刷直播看世界的小方块",
            answer_display: "手机 / Smartphone",
            accepted: &["手机", "phone", "smartphone", "iphone"],
        },
        Puzzle {
            kind: MiniGameKind::TwentyQuestions,
            prompt: "【20 Questions】I'm thinking of a sweet drink loved across Singapore & TikTok (with pearls!). Ask yes/no questions or guess!",
            hint: "黑色Q弹小珍珠 + 茶奶混合",
            answer_display: "珍珠奶茶 / Bubble Tea",
            accepted: &["奶茶", "珍珠奶茶", "bubble tea", "boba", "milk tea"],
        },
        Puzzle {
            kind: MiniGameKind::TwentyQuestions,
            prompt: "【是非猜词】它没有翅膀却能带你上天、每次观众送它主播都要尖叫！猜一个直播大礼物或事物：",
            hint: "倒数 3-2-1 点火发射！",
            answer_display: "火箭 / Rocket",
            accepted: &["火箭", "rocket"],
        },
    ]
}

#[derive(Debug, Default)]
struct InnerState {
    status: MiniGameStatus,
    puzzle: Option<Puzzle>,
    started_at: i64,
    ends_at: i64,
    hint_revealed: bool,
    questions_used: u32,
    winner_nickname: Option<String>,
    cursor_emoji: usize,
    cursor_trivia: usize,
    cursor_twenty: usize,
}

#[derive(Debug, Default)]
pub struct MiniGameEngine {
    inner: Mutex<InnerState>,
}

impl MiniGameEngine {
    pub fn start(&self, kind: MiniGameKind, duration_sec: u64, now: i64) -> MiniGameSnapshot {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        let list: Vec<Puzzle> = builtin_puzzles()
            .into_iter()
            .filter(|p| p.kind == kind)
            .collect();
        let idx = match kind {
            MiniGameKind::EmojiGuess => {
                let i = s.cursor_emoji % list.len();
                s.cursor_emoji += 1;
                i
            }
            MiniGameKind::Trivia => {
                let i = s.cursor_trivia % list.len();
                s.cursor_trivia += 1;
                i
            }
            MiniGameKind::TwentyQuestions => {
                let i = s.cursor_twenty % list.len();
                s.cursor_twenty += 1;
                i
            }
        };
        let dur = duration_sec.clamp(20, 300) as i64;
        s.puzzle = list.into_iter().nth(idx);
        s.status = MiniGameStatus::Running;
        s.started_at = now;
        s.ends_at = now + dur * 1000;
        s.hint_revealed = false;
        s.questions_used = 0;
        s.winner_nickname = None;
        Self::snapshot_from(&s, now)
    }

    pub fn stop(&self, now: i64) -> MiniGameSnapshot {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        s.status = MiniGameStatus::Idle;
        s.puzzle = None;
        s.hint_revealed = false;
        s.winner_nickname = None;
        Self::snapshot_from(&s, now)
    }

    pub fn next_hint(&self, now: i64) -> MiniGameSnapshot {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        if s.status == MiniGameStatus::Running {
            s.hint_revealed = true;
        }
        Self::snapshot_from(&s, now)
    }

    pub fn on_chat(
        &self,
        user_id: &str,
        nickname: &str,
        text: &str,
        now: i64,
    ) -> Option<MiniGameHit> {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        if s.status != MiniGameStatus::Running {
            return None;
        }
        if now >= s.ends_at {
            s.status = MiniGameStatus::Expired;
            return None;
        }
        let lower = text.trim().to_lowercase();
        if lower.is_empty() {
            return None;
        }
        if let Some(puzzle) = s.puzzle.clone() {
            if puzzle.accepted.iter().any(|ans| lower.contains(ans)) {
                s.status = MiniGameStatus::Won;
                s.winner_nickname = Some(nickname.to_owned());
                return Some(MiniGameHit {
                    kind: puzzle.kind,
                    user_id: user_id.to_owned(),
                    nickname: nickname.to_owned(),
                    answer: puzzle.answer_display.to_owned(),
                    bonus_points: 15,
                });
            }
            if puzzle.kind == MiniGameKind::TwentyQuestions
                && (text.contains('?') || text.contains('？') || text.contains("吗"))
            {
                s.questions_used = s.questions_used.saturating_add(1);
            }
        }
        None
    }

    pub fn tick(&self, now: i64) -> Option<String> {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        if s.status == MiniGameStatus::Running && now >= s.ends_at {
            s.status = MiniGameStatus::Expired;
            return s.puzzle.as_ref().map(|p| p.answer_display.to_owned());
        }
        None
    }

    /// 供 AI 生成回复时参考的隐藏题底（用于海龟汤/20问引导回答是/否/接近了，禁止提前剧透）
    pub fn prompt_context(&self, now: i64) -> Option<String> {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        if s.status != MiniGameStatus::Running {
            return None;
        }
        if now >= s.ends_at {
            s.status = MiniGameStatus::Expired;
            return None;
        }
        let puzzle = s.puzzle.as_ref()?;
        Some(format!(
            "当前正在进行小游戏（题目：{}）。谜底是【{}】（提示：{}）。如果观众在问是非题或猜答案，只能用是/否/靠近了引导，绝对不要直接说出谜底原词，除非观众自己猜中。",
            puzzle.prompt, puzzle.answer_display, puzzle.hint
        ))
    }

    pub fn snapshot(&self, now: i64) -> MiniGameSnapshot {
        let mut s = self.inner.lock().expect("minigame lock poisoned");
        if s.status == MiniGameStatus::Running && now >= s.ends_at {
            s.status = MiniGameStatus::Expired;
        }
        Self::snapshot_from(&s, now)
    }

    fn snapshot_from(s: &InnerState, now: i64) -> MiniGameSnapshot {
        let remaining_sec = if s.status == MiniGameStatus::Running {
            ((s.ends_at - now).max(0) as u64).div_ceil(1000)
        } else {
            0
        };
        let revealed_answer = matches!(s.status, MiniGameStatus::Won | MiniGameStatus::Expired)
            .then(|| s.puzzle.as_ref().map(|p| p.answer_display.to_owned()))
            .flatten();
        MiniGameSnapshot {
            status: s.status,
            kind: s.puzzle.as_ref().map(|p| p.kind),
            prompt: s
                .puzzle
                .as_ref()
                .map(|p| p.prompt.to_owned())
                .unwrap_or_default(),
            hint: if s.hint_revealed {
                s.puzzle
                    .as_ref()
                    .map(|p| p.hint.to_owned())
                    .unwrap_or_default()
            } else {
                String::new()
            },
            remaining_sec,
            questions_used: s.questions_used,
            winner_nickname: s.winner_nickname.clone(),
            revealed_answer,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minigame_emoji_guess_detects_winner_and_expires() {
        let engine = MiniGameEngine::default();
        let snap = engine.start(MiniGameKind::EmojiGuess, 60, 1_000);
        assert_eq!(snap.status, MiniGameStatus::Running);
        assert!(!snap.prompt.is_empty());

        let hit = engine
            .on_chat("u1", "小明", "我觉得是泰坦尼克号！", 5_000)
            .expect("should hit first puzzle answer");
        assert_eq!(hit.bonus_points, 15);
        assert_eq!(engine.snapshot(5_000).status, MiniGameStatus::Won);

        engine.start(MiniGameKind::Trivia, 20, 10_000);
        assert!(engine.tick(35_000).is_some());
        assert_eq!(engine.snapshot(35_000).status, MiniGameStatus::Expired);
    }
}
