use std::sync::OnceLock;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use edge_tts_rust::{EdgeTtsClient, SpeakOptions};
use futures_util::StreamExt;
use serde::Serialize;

use crate::domain::AppSettings;

fn shared_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .pool_max_idle_per_host(8)
                .tcp_keepalive(Duration::from_secs(30))
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn breeze_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .pool_max_idle_per_host(8)
                .tcp_keepalive(Duration::from_secs(30))
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn breeze_request_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn clean_tts_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') || trimmed.starts_with("```") {
        crate::interaction::parse_generation(trimmed, 0, true).text
    } else {
        trimmed.to_owned()
    }
}

#[derive(Clone)]
pub struct TtsService {
    client: EdgeTtsClient,
}

pub fn resolve_edge_voice_for_text(
    text: &str,
    settings: &AppSettings,
    voice_override: Option<String>,
) -> String {
    if let Some(explicit) = voice_override
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
    {
        return explicit;
    }
    if settings.auto_lang_voice {
        return crate::language::resolve_voice_for_lang(
            text,
            &settings.voice,
            &settings.voice_by_lang,
        );
    }
    settings.voice.clone()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAudio {
    pub text: String,
    pub audio_base64: String,
    pub playback_rate: f64,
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

    /// 合成语音；voice_override 非空时覆盖全局音色
    /// （edge 供应商 = 音色名；breeze 供应商 = 该风格的音色描述/指令）
    pub async fn synthesize(
        &self,
        text: String,
        settings: AppSettings,
        voice_override: Option<String>,
    ) -> Result<SpeechAudio, String> {
        let text = clean_tts_text(&text);
        if text.is_empty() {
            return Err("播报内容不能为空".to_owned());
        }
        if text.chars().count() > 500 {
            return Err("单次播报内容不能超过 500 个字符".to_owned());
        }
        if settings.tts_provider == "breeze" {
            if settings.breeze_hosted {
                return hosted_synthesize(text, &settings, voice_override).await;
            }
            return breeze_synthesize(text, &settings, voice_override).await;
        }
        let voice = resolve_edge_voice_for_text(&text, &settings, voice_override);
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
            playback_rate: 1.0,
            mime_type: "audio/mpeg".to_owned(),
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAudioChunk {
    pub audio_base64: String,
    pub playback_rate: f64,
}

fn breeze_playback_rate(rate: i32) -> f64 {
    (1.0 + f64::from(rate) / 100.0).clamp(0.5, 1.5)
}

async fn breeze_response(
    text: String,
    settings: &AppSettings,
    voice_override: Option<String>,
) -> Result<reqwest::Response, String> {
    let base = settings.breeze_base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请填写 Breeze 接口地址".to_owned());
    }
    let mode = settings.breeze_mode.trim();
    let instruction = voice_override
        .map(|voice| voice.trim().to_owned())
        .filter(|voice| !voice.is_empty())
        .unwrap_or_else(|| settings.breeze_instruction.trim().to_owned());
    let ref_audio_bytes = match mode {
        "clone" | "direction" => {
            let path = settings.breeze_ref_audio.trim();
            if path.is_empty() {
                return Err("该音色模式需要参考音频（语音设置里选择）".to_owned());
            }
            if settings.breeze_ref_text.trim().is_empty() {
                return Err("该音色模式需要参考音频的文字稿".to_owned());
            }
            Some(
                tokio::fs::read(path)
                    .await
                    .map_err(|error| format!("读取参考音频失败：{error}"))?,
            )
        }
        _ => None,
    };
    if mode != "clone" && instruction.is_empty() {
        return Err("请在语音设置中填写音色描述（或改用克隆模式）".to_owned());
    }

    let is_local = base.contains("127.0.0.1") || base.contains("localhost");
    let client = if is_local {
        breeze_http_client()?
    } else {
        shared_http_client()?
    };

    for attempt in 0..6 {
        let mut form = reqwest::multipart::Form::new().text("text", text.clone());
        if let Some(audio) = &ref_audio_bytes {
            let part = reqwest::multipart::Part::bytes(audio.clone())
                .file_name("reference.wav")
                .mime_str("audio/wav")
                .map_err(|error| error.to_string())?;
            form = form
                .part("ref_audio", part)
                .text("ref_text", settings.breeze_ref_text.trim().to_owned());
        }
        if !instruction.is_empty() {
            form = form
                .text("instruction", instruction.clone())
                .text("cfg_scale", settings.breeze_cfg_scale.to_string());
        }
        let mut request = client
            .post(format!("{base}/v1/audio/speech"))
            .timeout(Duration::from_secs(120))
            .multipart(form);
        if !settings.breeze_api_key.trim().is_empty() {
            request = request.bearer_auth(settings.breeze_api_key.trim());
        }
        let response = request
            .send()
            .await
            .map_err(|error| format!("Breeze 请求失败：{error}"))?;
        let status = response.status();
        if status == reqwest::StatusCode::CONFLICT && attempt < 5 {
            drop(response);
            tokio::time::sleep(Duration::from_millis(700)).await;
            continue;
        }
        if !status.is_success() {
            let body = response
                .bytes()
                .await
                .map_err(|error| format!("读取 Breeze 响应失败：{error}"))?;
            return Err(format!(
                "Breeze 返回 {status}:{}",
                String::from_utf8_lossy(&body)
                    .chars()
                    .take(180)
                    .collect::<String>()
            ));
        }
        return Ok(response);
    }
    Err("Breeze 合成繁忙（409 Conflict），请稍后重试".to_owned())
}

/// Breeze TTS 2（本地或托管 API）合成：
/// POST {base}/v1/audio/speech（multipart），响应为 24kHz s16le 单声道 PCM 流，
/// 包 WAV 头后走统一 SpeechAudio 契约。支持三种音色模式（design/clone/direction）。
async fn breeze_synthesize(
    text: String,
    settings: &AppSettings,
    voice_override: Option<String>,
) -> Result<SpeechAudio, String> {
    let _guard = breeze_request_lock().lock().await;
    let response = breeze_response(text.clone(), settings, voice_override).await?;
    let body = response
        .bytes()
        .await
        .map_err(|error| format!("读取 Breeze 响应失败：{error}"))?;
    if body.len() < 1000 {
        return Err("Breeze 返回的音频为空或过小".to_owned());
    }
    Ok(SpeechAudio {
        text,
        audio_base64: STANDARD.encode(pcm_to_wav(&body, 24_000, 1)),
        playback_rate: breeze_playback_rate(settings.rate),
        mime_type: "audio/wav".to_owned(),
    })
}

pub async fn breeze_synthesize_streaming<F>(
    text: String,
    settings: &AppSettings,
    voice_override: Option<String>,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(SpeechAudioChunk) -> Result<(), String>,
{
    let text = clean_tts_text(&text);
    if text.is_empty() {
        return Err("播报内容不能为空".to_owned());
    }
    if text.chars().count() > 500 {
        return Err("单次播报内容不能超过 500 个字符".to_owned());
    }
    let _guard = breeze_request_lock().lock().await;
    let response = breeze_response(text, settings, voice_override).await?;
    let mut stream = response.bytes_stream();
    let mut pending = Vec::new();
    let mut total_bytes = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("读取 Breeze 音频流失败：{error}"))?;
        pending.extend_from_slice(&chunk);
        let ready_len = pending.len() - pending.len() % 2;
        if ready_len == 0 {
            continue;
        }
        let audio: Vec<u8> = pending.drain(..ready_len).collect();
        total_bytes += audio.len();
        on_chunk(SpeechAudioChunk {
            audio_base64: STANDARD.encode(audio),
            playback_rate: breeze_playback_rate(settings.rate),
        })?;
    }
    if !pending.is_empty() {
        return Err("Breeze 返回了不完整的 PCM 样本".to_owned());
    }
    if total_bytes < 1000 {
        return Err("Breeze 返回的音频为空或过小".to_owned());
    }
    Ok(())
}

/// Breeze 托管 API（api.breeze.blue，ElevenLabs 兼容协议）：
/// POST /v1/text-to-speech/{voice_id}，JSON body，xi-api-key 头，直接返回 mp3。
async fn hosted_synthesize(
    text: String,
    settings: &AppSettings,
    voice_override: Option<String>,
) -> Result<SpeechAudio, String> {
    let base = settings.breeze_base_url.trim().trim_end_matches('/');
    let voice_id = settings.breeze_voice_id.trim();
    if voice_id.is_empty() {
        return Err("请先在音色库里选择音色".to_owned());
    }
    let api_key = settings.breeze_api_key.trim();
    if api_key.is_empty() {
        return Err("托管 API 需要 API Key".to_owned());
    }
    // 分风格音色字段在托管模式下作为语气指令（可选）
    let instruction = voice_override
        .map(|voice| voice.trim().to_owned())
        .filter(|voice| !voice.is_empty())
        .unwrap_or_else(|| settings.breeze_instruction.trim().to_owned());
    let mut body = serde_json::json!({
        "text": text,
        "model_id": "breeze-tts-2",
        "output_format": "mp3_24000_128",
    });
    if !instruction.is_empty() {
        body["instructions"] = serde_json::json!(instruction);
        body["voice_settings"] = serde_json::json!({
            "guidance_scale": settings.breeze_cfg_scale,
        });
    }
    let client = shared_http_client()?;
    let response = client
        .post(format!("{base}/v1/text-to-speech/{voice_id}"))
        .timeout(Duration::from_secs(120))
        .header("xi-api-key", api_key)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Breeze 托管 API 请求失败：{error}"))?;
    let status = response.status();
    let audio = response
        .bytes()
        .await
        .map_err(|error| format!("读取 Breeze 响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!(
            "Breeze 托管 API 返回 {status}:{}",
            String::from_utf8_lossy(&audio)
                .chars()
                .take(180)
                .collect::<String>()
        ));
    }
    if audio.len() < 200 {
        return Err("Breeze 托管 API 返回的音频为空或过小".to_owned());
    }
    Ok(SpeechAudio {
        text,
        audio_base64: STANDARD.encode(&audio),
        playback_rate: breeze_playback_rate(settings.rate),
        mime_type: "audio/mpeg".to_owned(),
    })
}

/// 查询托管 API 音色库（ElevenLabs 兼容 GET /v1/voices）。
pub async fn list_hosted_voices(settings: &AppSettings) -> Result<Vec<(String, String)>, String> {
    let base = settings.breeze_base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请填写 Breeze 接口地址".to_owned());
    }
    let api_key = settings.breeze_api_key.trim();
    if api_key.is_empty() {
        return Err("托管 API 需要 API Key".to_owned());
    }
    let client = shared_http_client()?;
    let response = client
        .get(format!("{base}/v1/voices"))
        .timeout(Duration::from_secs(20))
        .header("xi-api-key", api_key)
        .send()
        .await
        .map_err(|error| format!("请求音色库失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response
            .text()
            .await
            .unwrap_or_else(|error| format!("读取响应失败：{error}"));
        return Err(format!(
            "Breeze 返回 {status}:{}",
            body.chars().take(180).collect::<String>()
        ));
    }
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("音色库返回不是 JSON：{error}"))?;
    let voices: Vec<(String, String)> = data["voices"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item["voice_id"].as_str()?.to_owned();
                    let name = item["name"].as_str().unwrap_or(&id).to_owned();
                    Some((id, name))
                })
                .collect()
        })
        .unwrap_or_default();
    if voices.is_empty() {
        return Err("音色库为空（检查 API Key 与账户）".to_owned());
    }
    Ok(voices)
}

/// s16le PCM → WAV 头封装（浏览器/前端按 dataURL 直接播放）
fn pcm_to_wav(pcm: &[u8], sample_rate: u32, channels: u16) -> Vec<u8> {
    let data_len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * channels as u32 * 2).to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcm封装wav头字段正确() {
        let pcm = vec![0i16; 240]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<u8>>();
        let wav = pcm_to_wav(&pcm, 24_000, 1);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u32::from_le_bytes(wav[16..20].try_into().unwrap()), 16);
        assert_eq!(
            u16::from_le_bytes(wav[20..22].try_into().unwrap()),
            1,
            "PCM 格式"
        );
        assert_eq!(
            u16::from_le_bytes(wav[22..24].try_into().unwrap()),
            1,
            "单声道"
        );
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 24_000);
        assert_eq!(
            u32::from_le_bytes(wav[28..32].try_into().unwrap()),
            48_000,
            "字节率"
        );
        assert_eq!(
            u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize,
            pcm.len()
        );
        assert_eq!(wav.len(), 44 + pcm.len());
    }

    #[test]
    fn 设置校验按供应商分支() {
        let mut settings = AppSettings::default();
        assert!(settings.validate().is_ok());
        settings.tts_provider = "breeze".to_owned();
        assert!(settings.validate().is_err(), "design 模式缺音色描述应报错");
        settings.breeze_instruction = "温柔清晰的女声".to_owned();
        assert!(settings.validate().is_ok());
        settings.breeze_mode = "clone".to_owned();
        assert!(settings.validate().is_err(), "clone 缺参考音频应报错");
        settings.breeze_ref_audio = "/tmp/ref.wav".to_owned();
        settings.breeze_ref_text = "这是参考音频的逐字稿。".to_owned();
        assert!(settings.validate().is_ok());
        settings.breeze_cfg_scale = 20.0;
        assert!(settings.validate().is_err(), "cfg 超界应报错");
        settings.breeze_cfg_scale = 4.0;
        settings.rate = 51;
        assert!(settings.validate().is_err(), "Breeze 语速超界应报错");
    }

    #[test]
    fn breeze播放倍率映射正确() {
        assert_eq!(breeze_playback_rate(0), 1.0);
        assert_eq!(breeze_playback_rate(20), 1.2);
        assert_eq!(breeze_playback_rate(50), 1.5);
        assert_eq!(breeze_playback_rate(-50), 0.5);
        assert_eq!(breeze_playback_rate(100), 1.5);
    }

    #[test]
    fn 多语种开启后自动按文本语种切换音色() {
        let mut settings = AppSettings {
            auto_lang_voice: false,
            ..Default::default()
        };
        assert_eq!(
            resolve_edge_voice_for_text("Hello friend", &settings, None),
            "zh-CN-XiaoxiaoNeural"
        );
        settings.auto_lang_voice = true;
        assert_eq!(
            resolve_edge_voice_for_text("Hello friend", &settings, None),
            "en-US-AvaNeural"
        );
        assert_eq!(
            resolve_edge_voice_for_text(
                "Hello friend",
                &settings,
                Some("zh-CN-YunxiNeural".to_owned())
            ),
            "zh-CN-YunxiNeural"
        );
    }
}
