use std::collections::HashMap;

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
    /// TTS 供应商：edge=Edge-TTS（默认）/ breeze=Breeze TTS 2（本地或托管 API）
    pub tts_provider: String,
    /// Breeze 部署方式：false=本地 breeze_infer 服务 / true=托管 API（api.breeze.blue，ElevenLabs 兼容协议）
    pub breeze_hosted: bool,
    /// 托管 API 音色库选中的 voice_id（本地模式不用）
    pub breeze_voice_id: String,
    /// Breeze 接口地址：本地 http://127.0.0.1:7860 或托管 API
    pub breeze_base_url: String,
    /// Breeze 托管 API Key（本地部署留空）
    pub breeze_api_key: String,
    /// 音色模式：design=描述生成 / clone=声音克隆 / direction=克隆+指令
    pub breeze_mode: String,
    /// 全局音色描述（自然语言）；分风格音色字段在 breeze 下同样作描述用
    pub breeze_instruction: String,
    /// 参考音频文字稿（clone/direction 必填，逐字准确）
    pub breeze_ref_text: String,
    /// 参考音频文件路径（app_data 内，经 save_breeze_ref_audio 写入）
    pub breeze_ref_audio: String,
    /// 指令强度（1-10，design/direction 生效）
    pub breeze_cfg_scale: f64,
    /// 本地 Breeze 推理代码目录（breeze-tts，留空则自动探测）
    #[serde(default)]
    pub breeze_repo_dir: String,
    /// 本地 Breeze 模型权重目录（breeze-tts-2，留空则自动探测）
    #[serde(default)]
    pub breeze_model_dir: String,
    /// 本地 Breeze 启动是否启用 --fast-backbone-decode --fast-depth-decoder 加速预热（默认关闭以适配 12GB 显存）
    #[serde(default)]
    pub breeze_fast_mode: bool,
    /// 多语种自动切音色开关（Edge-TTS 按文本语种切换）
    #[serde(default)]
    pub auto_lang_voice: bool,
    /// 按语种码覆盖默认音色（如 {"en": "en-US-AvaNeural", "ja": "ja-JP-NanamiNeural"}）
    #[serde(default)]
    pub voice_by_lang: HashMap<String, String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            rehearsal: true,
            voice: "zh-CN-XiaoxiaoNeural".to_owned(),
            rate: 0,
            volume: 0,
            tts_provider: "edge".to_owned(),
            breeze_hosted: false,
            breeze_voice_id: String::new(),
            breeze_base_url: "http://127.0.0.1:7860".to_owned(),
            breeze_api_key: String::new(),
            breeze_mode: "design".to_owned(),
            breeze_instruction: String::new(),
            breeze_ref_text: String::new(),
            breeze_ref_audio: String::new(),
            breeze_cfg_scale: 4.0,
            breeze_repo_dir: String::new(),
            breeze_model_dir: String::new(),
            breeze_fast_mode: false,
            auto_lang_voice: false,
            voice_by_lang: HashMap::new(),
        }
    }
}

impl AppSettings {
    pub fn validate(&self) -> Result<(), String> {
        if self.tts_provider == "breeze" {
            if !(-50..=50).contains(&self.rate) {
                return Err("语速必须在 -50 到 50 之间".to_owned());
            }
            if self.breeze_base_url.trim().is_empty() {
                return Err("请填写 Breeze 接口地址".to_owned());
            }
            if self.breeze_hosted {
                if self.breeze_api_key.trim().is_empty() {
                    return Err("托管 API 需要 API Key".to_owned());
                }
                if !self.breeze_instruction.trim().is_empty()
                    && !(1.0..=10.0).contains(&self.breeze_cfg_scale)
                {
                    return Err("cfg 强度必须在 1 到 10 之间".to_owned());
                }
                return Ok(());
            }
            if self.breeze_mode != "design" && self.breeze_ref_text.trim().is_empty() {
                return Err("声音克隆模式需要参考音频的文字稿".to_owned());
            }
            if (self.breeze_mode == "clone" || self.breeze_mode == "direction")
                && self.breeze_ref_audio.trim().is_empty()
            {
                return Err("声音克隆模式需要参考音频".to_owned());
            }
            if self.breeze_mode != "clone" && self.breeze_instruction.trim().is_empty() {
                return Err("请在语音设置中填写音色描述（或选择克隆模式）".to_owned());
            }
            if !(1.0..=10.0).contains(&self.breeze_cfg_scale) {
                return Err("cfg 强度必须在 1 到 10 之间".to_owned());
            }
            return Ok(());
        }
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
