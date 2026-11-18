use base64::{engine::general_purpose::STANDARD, Engine as _};
use edge_tts_rust::{EdgeTtsClient, SpeakOptions};
use serde::Serialize;

use crate::domain::AppSettings;

#[derive(Clone)]
pub struct TtsService {
    client: EdgeTtsClient,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAudio {
    pub text: String,
    pub audio_base64: String,
    pub mime_type: String,
}

impl TtsService {
    pub fn new() -> Result<Self, String> {
        let client = EdgeTtsClient::builder()
            .ws_warmup(false)
            .default_output_format("audio-24khz-48kbitrate-mono-mp3")
            .build()
            .map_err(|error| format!("初始化 TTS 失败：{error}"))?;
        Ok(Self { client })
    }

    /// 合成语音；voice_override 非空时覆盖全局音色（陪伴风格的独立 TTS 音色）
    pub async fn synthesize(
        &self,
        text: String,
        settings: AppSettings,
        voice_override: Option<String>,
    ) -> Result<SpeechAudio, String> {
        let text = text.trim().to_owned();
        if text.is_empty() {
            return Err("播报内容不能为空".to_owned());
        }
        if text.chars().count() > 500 {
            return Err("单次播报内容不能超过 500 个字符".to_owned());
        }
        let voice = voice_override
            .map(|voice| voice.trim().to_owned())
            .filter(|voice| !voice.is_empty())
            .unwrap_or_else(|| settings.voice.clone());
        let options = SpeakOptions {
            voice,
            rate: format!("{:+}%", settings.rate),
            volume: format!("{:+}%", settings.volume),
            output_format: "audio-24khz-48kbitrate-mono-mp3".to_owned(),
            ..SpeakOptions::default()
        };
        let result = self
            .client
            .synthesize(text.clone(), options)
            .await
            .map_err(|error| format!("Edge-TTS 合成失败：{error}"))?;
        if result.audio.is_empty() {
            return Err("Edge-TTS 返回了空音频".to_owned());
        }
        Ok(SpeechAudio {
            text,
            audio_base64: STANDARD.encode(result.audio),
            mime_type: "audio/mpeg".to_owned(),
        })
    }
}
