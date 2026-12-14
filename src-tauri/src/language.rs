//! 多语种识别、Edge-TTS 语种音色路由与多语言亲密度称号模板。

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectedLang {
    Zh,
    En,
    Ja,
    MsId,
    Es,
    Unknown,
}

pub fn lang_code(lang: DetectedLang) -> &'static str {
    match lang {
        DetectedLang::Zh => "zh",
        DetectedLang::En => "en",
        DetectedLang::Ja => "ja",
        DetectedLang::MsId => "ms",
        DetectedLang::Es => "es",
        DetectedLang::Unknown => "unknown",
    }
}

pub fn detect_language(text: &str) -> DetectedLang {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return DetectedLang::Unknown;
    }

    let mut cjk = 0usize;
    let mut kana = 0usize;
    let mut latin = 0usize;
    let mut spanish_markers = 0usize;

    for ch in trimmed.chars() {
        let u = ch as u32;
        if (0x3040..=0x30FF).contains(&u) {
            kana += 1;
        } else if (0x4E00..=0x9FFF).contains(&u) {
            cjk += 1;
        } else if ch.is_ascii_alphabetic() {
            latin += 1;
        } else if matches!(
            ch,
            'á' | 'é'
                | 'í'
                | 'ó'
                | 'ú'
                | 'ñ'
                | 'ü'
                | '¿'
                | '¡'
                | 'Á'
                | 'É'
                | 'Í'
                | 'Ó'
                | 'Ú'
                | 'Ñ'
        ) {
            spanish_markers += 1;
            latin += 1;
        }
    }

    if kana > 0 {
        return DetectedLang::Ja;
    }
    if cjk > 0 && cjk * 2 >= latin {
        return DetectedLang::Zh;
    }
    if cjk > 0 {
        return DetectedLang::Zh;
    }
    if spanish_markers > 0 {
        return DetectedLang::Es;
    }
    if latin > 0 {
        let lower = format!(" {} ", trimmed.to_lowercase());
        if [
            " apa ",
            " terima kasih ",
            " selamat ",
            " lah ",
            " makan ",
            " boleh ",
            " bagus ",
            " saya ",
        ]
        .iter()
        .any(|tok| lower.contains(tok))
        {
            return DetectedLang::MsId;
        }
        if [
            " hola ",
            " gracias ",
            " por favor ",
            " amigo ",
            " bueno ",
            " como estas ",
        ]
        .iter()
        .any(|tok| lower.contains(tok))
        {
            return DetectedLang::Es;
        }
        return DetectedLang::En;
    }
    DetectedLang::Unknown
}

pub fn default_edge_voice_for_lang(lang: DetectedLang) -> Option<&'static str> {
    match lang {
        DetectedLang::Zh => Some("zh-CN-XiaoxiaoNeural"),
        DetectedLang::En => Some("en-US-AvaNeural"),
        DetectedLang::Ja => Some("ja-JP-NanamiNeural"),
        DetectedLang::MsId => Some("ms-MY-YasminNeural"),
        DetectedLang::Es => Some("es-ES-ElviraNeural"),
        DetectedLang::Unknown => None,
    }
}

pub fn resolve_voice_for_lang(
    text: &str,
    default_voice: &str,
    custom_map: &HashMap<String, String>,
) -> String {
    let lang = detect_language(text);
    let code = lang_code(lang);
    if let Some(mapped) = custom_map
        .get(code)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return mapped.to_owned();
    }
    if let Some(builtin) = default_edge_voice_for_lang(lang) {
        if lang != DetectedLang::Zh {
            return builtin.to_owned();
        }
    }
    default_voice.to_owned()
}

#[allow(dead_code)]
pub fn localized_level_title(level: u32, locale: &str) -> &'static str {
    match locale {
        "en" => match level {
            0..=1 => "Passerby",
            2..=3 => "Acquainted",
            4..=6 => "Regular",
            7..=10 => "True Fan",
            11..=15 => "Confidant",
            _ => "VIP Patron",
        },
        "sg_bilingual" => match level {
            0..=1 => "路人 Passerby",
            2..=3 => "熟面孔 Familiar",
            4..=6 => "常驻好友 Bestie",
            7..=10 => "铁粉 Supporter",
            11..=15 => "铁瓷儿 Confidant",
            _ => "头号榜一 MVP",
        },
        _ => match level {
            0..=1 => "路人",
            2..=3 => "脸熟",
            4..=6 => "常驻朋友",
            7..=10 => "铁粉",
            11..=15 => "铁瓷儿",
            _ => "命定饭票",
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_languages_and_maps_voices() {
        assert_eq!(detect_language("谢谢老板送的玫瑰！"), DetectedLang::Zh);
        assert_eq!(
            detect_language("Thank you so much for the galaxy!"),
            DetectedLang::En
        );
        assert_eq!(detect_language("かわいい！ありがとう"), DetectedLang::Ja);
        assert_eq!(
            detect_language("terima kasih banyak lah"),
            DetectedLang::MsId
        );
        assert_eq!(detect_language("¡Hola amigos! Gracias"), DetectedLang::Es);

        let custom = HashMap::from([("en".to_owned(), "en-GB-SoniaNeural".to_owned())]);
        assert_eq!(
            resolve_voice_for_lang("Hello world!", "zh-CN-XiaoxiaoNeural", &custom),
            "en-GB-SoniaNeural"
        );
        assert_eq!(
            resolve_voice_for_lang("你好呀", "zh-CN-XiaoyiNeural", &custom),
            "zh-CN-XiaoyiNeural"
        );
    }
}
