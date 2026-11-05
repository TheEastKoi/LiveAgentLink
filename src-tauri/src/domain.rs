use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveEventType {
    Enter,
    Follow,
    Gift,
    Danmu,
    Timer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveEvent {
    pub event_id: String,
    pub event_type: LiveEventType,
    pub platform: String,
    pub room_id: String,
    pub user_id: String,
    pub nick: String,
    pub content: Option<String>,
    pub gift_name: Option<String>,
    pub gift_count: Option<u32>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub event_type: LiveEventType,
    pub keyword: Option<String>,
    pub template: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LiveAction {
    TtsSpeak { text: String, voice: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessResult {
    pub event_id: String,
    pub matched_rules: Vec<String>,
    pub actions: Vec<LiveAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub enabled: bool,
    pub rehearsal: bool,
    pub voice: String,
    pub rate: i32,
    pub volume: i32,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            rehearsal: true,
            voice: "zh-CN-XiaoxiaoNeural".to_owned(),
            rate: 0,
            volume: 0,
        }
    }
}

impl AppSettings {
    pub fn validate(&self) -> Result<(), String> {
        if self.voice.trim().is_empty() || self.voice.len() > 100 {
            return Err("请选择有效的 TTS 音色".to_owned());
        }
        if !(-50..=50).contains(&self.rate) {
            return Err("语速必须在 -50 到 50 之间".to_owned());
        }
        if !(-50..=50).contains(&self.volume) {
            return Err("音量必须在 -50 到 50 之间".to_owned());
        }
        Ok(())
    }
}
