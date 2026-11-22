//! 点歌 / 让 AI 唱歌的意图解析。
//!
//! 观众不会严格按「点歌 歌名」说话：常见说法还有「来一首」「点首」「唱一首」
//! 「唱 xxx」等。这里统一解析出「要听原唱还是要 Live2D 唱」以及歌名、歌手提示。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SongMode {
    /// 听原唱（本机音乐客户端 / 应用内播放）
    Listen,
    /// 让 AI 唱（Live2D 演唱）
    Sing,
}

impl SongMode {
    pub fn as_str(self) -> &'static str {
        match self {
            SongMode::Listen => "listen",
            SongMode::Sing => "sing",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "listen" | "player" | "听" | "原唱" => Some(SongMode::Listen),
            "sing" | "唱" | "演唱" => Some(SongMode::Sing),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongIntent {
    pub mode: SongMode,
    /// 歌名（已去掉前缀与歌手提示）
    pub title: String,
    /// 「点歌 周杰伦 晴天」里的歌手提示
    pub artist: Option<String>,
}

/// 唱歌类前缀优先匹配，否则「唱」会被当成普通动词。
const SING_PREFIXES: &[&str] = &[
    "来唱一首",
    "来唱一首歌",
    "唱一首",
    "唱首歌",
    "唱个歌",
    "唱一个",
    "唱一下",
    "来唱",
    "唱",
];

const LISTEN_PREFIXES: &[&str] = &[
    "点一首",
    "点首歌",
    "点个歌",
    "点首",
    "点歌",
    "来一首",
    "来首",
    "放一首",
    "放首",
    "播一首",
    "播首",
    "听一首",
    "听首",
    "想听",
    "听听",
];

/// 解析一条弹幕。返回 `None` 表示这条消息不是在点歌。
pub fn parse_song_intent(text: &str) -> Option<SongIntent> {
    let text = text.trim().trim_start_matches('@').trim();
    if text.is_empty() {
        return None;
    }

    for prefix in SING_PREFIXES {
        if let Some(rest) = text.strip_prefix(prefix) {
            // 「唱歌真好听」这类闲聊不是点歌：「唱」后面直接跟「歌」
            if *prefix == "唱" && rest.starts_with(['歌', '得', '的']) {
                continue;
            }
            let (title, artist) = split_title_artist(rest);
            if !title.is_empty() {
                return Some(SongIntent {
                    mode: SongMode::Sing,
                    title,
                    artist,
                });
            }
        }
    }

    for prefix in LISTEN_PREFIXES {
        if let Some(rest) = text.strip_prefix(prefix) {
            let (title, artist) = split_title_artist(rest);
            if !title.is_empty() {
                return Some(SongIntent {
                    mode: SongMode::Listen,
                    title,
                    artist,
                });
            }
        }
    }

    None
}

/// 分离歌名与歌手：
/// - 「周杰伦 - 晴天」「周杰伦/晴天」按分隔符拆
/// - 「周杰伦 晴天」两个词时，先假设第一个是歌手，搜索失败时调用方会用整串重试
/// - 《晴天》去掉书名号
fn split_title_artist(raw: &str) -> (String, Option<String>) {
    let cleaned = raw
        .trim()
        .trim_start_matches([':', '：', '-', '—', ' '])
        .trim()
        .trim_matches(['。', '！', '!', '?', '？', '，', ','])
        .trim();
    if cleaned.is_empty() {
        return (String::new(), None);
    }

    let quoted = strip_brackets(cleaned);
    for separator in [" - ", " – ", " — ", "—", " -", "- ", "/", "／", "《"] {
        if let Some((left, right)) = quoted.split_once(separator) {
            let left = strip_brackets(left.trim());
            let right = strip_brackets(right.trim());
            if !left.is_empty() && !right.is_empty() {
                // 「歌手 - 歌名」是最常见的顺序；两段都保留，交给搜索兜底
                return (right, Some(left));
            }
        }
    }

    let tokens: Vec<&str> = quoted.split_whitespace().collect();
    if tokens.len() == 2 {
        return (tokens[1].to_owned(), Some(tokens[0].to_owned()));
    }

    (quoted, None)
}

fn strip_brackets(text: &str) -> String {
    text.trim()
        .trim_start_matches(['《', '「', '"', '\'', '“'])
        .trim_end_matches(['》', '」', '"', '\'', '”'])
        .trim()
        .to_owned()
}

/// 用配置里的自定义关键词解析（空列表回落到内置关键词）。
pub fn parse_song_intent_with(
    text: &str,
    listen_keywords: &[String],
    sing_keywords: &[String],
) -> Option<SongIntent> {
    let text = text.trim().trim_start_matches('@').trim();
    if text.is_empty() {
        return None;
    }
    if let Some((prefix, rest)) = match_prefix(text, sing_keywords, SING_PREFIXES) {
        if prefix != "唱" || !rest.starts_with(['歌', '得', '的']) {
            let (title, artist) = split_title_artist(rest);
            if !title.is_empty() {
                return Some(SongIntent {
                    mode: SongMode::Sing,
                    title,
                    artist,
                });
            }
        }
    }
    if let Some((_, rest)) = match_prefix(text, listen_keywords, LISTEN_PREFIXES) {
        let (title, artist) = split_title_artist(rest);
        if !title.is_empty() {
            return Some(SongIntent {
                mode: SongMode::Listen,
                title,
                artist,
            });
        }
    }
    parse_song_intent(text)
}

fn match_prefix<'a>(
    text: &'a str,
    custom: &[String],
    fallback: &[&str],
) -> Option<(String, &'a str)> {
    let mut keywords: Vec<String> = if custom.is_empty() {
        fallback.iter().map(|item| (*item).to_owned()).collect()
    } else {
        custom.to_vec()
    };
    keywords.sort_by_key(|item| std::cmp::Reverse(item.chars().count()));
    keywords
        .into_iter()
        .find_map(|keyword| text.strip_prefix(&keyword).map(|rest| (keyword, rest)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn intent(text: &str) -> SongIntent {
        parse_song_intent(text).unwrap_or_else(|| panic!("未解析出点歌意图：{text}"))
    }

    #[test]
    fn parses_listen_prefixes() {
        assert_eq!(intent("点歌 晴天").mode, SongMode::Listen);
        assert_eq!(intent("点歌 晴天").title, "晴天");
        assert_eq!(intent("来一首 晴天").mode, SongMode::Listen);
        assert_eq!(intent("点首晴天").title, "晴天");
        assert_eq!(intent("放一首 晴天").title, "晴天");
    }

    #[test]
    fn parses_sing_prefixes() {
        assert_eq!(intent("唱一首 晴天").mode, SongMode::Sing);
        assert_eq!(intent("唱 晴天").mode, SongMode::Sing);
        assert_eq!(intent("来唱一首晴天").title, "晴天");
    }

    #[test]
    fn splits_artist_hint() {
        let parsed = intent("点歌 周杰伦 晴天");
        assert_eq!(parsed.title, "晴天");
        assert_eq!(parsed.artist.as_deref(), Some("周杰伦"));

        let dashed = intent("点歌 周杰伦 - 晴天");
        assert_eq!(dashed.title, "晴天");
        assert_eq!(dashed.artist.as_deref(), Some("周杰伦"));
    }

    #[test]
    fn strips_brackets() {
        assert_eq!(intent("点歌 《晴天》").title, "晴天");
    }

    #[test]
    fn ignores_normal_chat() {
        assert!(parse_song_intent("今天天气不错").is_none());
        assert!(parse_song_intent("唱歌真好听").is_none());
    }
}
