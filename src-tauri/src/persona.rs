//! 限时 AI 人格 Buff 管理器（PersonaModifier）。
//! 支持礼物或导播台激活限时人设修饰（傲娇 / 说唱 / 猫娘 / 中英海归 / 毒舌），到期自动失效。

use std::sync::RwLock;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaPreset {
    pub id: String,
    pub label: String,
    pub prompt_patch: String,
    pub tts_override: Option<String>,
    pub default_duration_sec: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaModifier {
    pub id: String,
    pub label: String,
    pub prompt_patch: String,
    pub tts_override: Option<String>,
    pub started_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaModifierSnapshot {
    pub presets: Vec<PersonaPreset>,
    pub active: Vec<PersonaModifier>,
}

pub fn builtin_persona_presets() -> Vec<PersonaPreset> {
    vec![
        PersonaPreset {
            id: "tsundere".to_owned(),
            label: "傲娇模式".to_owned(),
            prompt_patch: "【当前限时状态：傲娇模式】嘴硬心软、口是心非地夸奖观众，常用“才、才不是特意谢谢你呢！哼~”之类的傲娇口吻。".to_owned(),
            tts_override: None,
            default_duration_sec: 120,
        },
        PersonaPreset {
            id: "rapper".to_owned(),
            label: "押韵说唱".to_owned(),
            prompt_patch: "【当前限时状态：说唱模版】必须用紧凑押韵的节奏回复，每句末尾尽量押韵，带一点帅气嘻哈感（Skrr / Yo）。".to_owned(),
            tts_override: None,
            default_duration_sec: 120,
        },
        PersonaPreset {
            id: "neko".to_owned(),
            label: "猫娘模式".to_owned(),
            prompt_patch: "【当前限时状态：猫娘模式】每句话自然地以「喵~」或软萌语气收尾，偶尔带一点撒娇求投喂感。".to_owned(),
            tts_override: None,
            default_duration_sec: 120,
        },
        PersonaPreset {
            id: "bilingual_flex".to_owned(),
            label: "中英海归梗".to_owned(),
            prompt_patch: "【当前限时状态：中英海归模式】用轻松幽默的中英夹杂口语回复，自然混入 1~2 个日常英语短语或 Singlish 语气词。".to_owned(),
            tts_override: None,
            default_duration_sec: 120,
        },
        PersonaPreset {
            id: "roast".to_owned(),
            label: "毒舌锐评".to_owned(),
            prompt_patch: "【当前限时状态：毒舌吐槽但友善】可以适当机智反呛弹幕的调侃，但保持幽默好笑，绝不人身攻击或越过平台底线。".to_owned(),
            tts_override: None,
            default_duration_sec: 120,
        },
    ]
}

#[derive(Debug, Default)]
pub struct PersonaModifierStore {
    active: RwLock<Vec<PersonaModifier>>,
}

impl PersonaModifierStore {
    pub fn activate_preset(
        &self,
        preset_id: &str,
        duration_sec: Option<u64>,
        now: i64,
    ) -> Result<PersonaModifier, String> {
        let preset = builtin_persona_presets()
            .into_iter()
            .find(|p| p.id == preset_id)
            .ok_or_else(|| format!("未找到人格 Buff 预设：{preset_id}"))?;
        let secs = duration_sec
            .unwrap_or(preset.default_duration_sec)
            .clamp(15, 1800);
        let modifier = PersonaModifier {
            id: preset.id,
            label: preset.label,
            prompt_patch: preset.prompt_patch,
            tts_override: preset.tts_override,
            started_at: now,
            expires_at: now + (secs as i64) * 1000,
        };
        self.upsert(modifier.clone(), now);
        Ok(modifier)
    }

    #[allow(dead_code)]
    pub fn activate_custom(
        &self,
        id: String,
        label: String,
        prompt_patch: String,
        tts_override: Option<String>,
        duration_sec: u64,
        now: i64,
    ) -> PersonaModifier {
        let secs = duration_sec.clamp(15, 1800);
        let modifier = PersonaModifier {
            id,
            label,
            prompt_patch,
            tts_override,
            started_at: now,
            expires_at: now + (secs as i64) * 1000,
        };
        self.upsert(modifier.clone(), now);
        modifier
    }

    fn upsert(&self, modifier: PersonaModifier, now: i64) {
        let mut list = self.active.write().expect("persona lock poisoned");
        list.retain(|item| item.expires_at > now && item.id != modifier.id);
        list.push(modifier);
    }

    pub fn active(&self, now: i64) -> Vec<PersonaModifier> {
        let mut list = self.active.write().expect("persona lock poisoned");
        list.retain(|item| item.expires_at > now);
        list.clone()
    }

    pub fn clear(&self) {
        self.active.write().expect("persona lock poisoned").clear();
    }

    pub fn snapshot(&self, now: i64) -> PersonaModifierSnapshot {
        PersonaModifierSnapshot {
            presets: builtin_persona_presets(),
            active: self.active(now),
        }
    }

    pub fn prompt_injection(&self, now: i64) -> Option<String> {
        let items = self.active(now);
        if items.is_empty() {
            return None;
        }
        let patches: Vec<String> = items
            .into_iter()
            .map(|item| item.prompt_patch)
            .filter(|s| !s.trim().is_empty())
            .collect();
        if patches.is_empty() {
            None
        } else {
            Some(patches.join("\n"))
        }
    }

    pub fn active_tts_override(&self, now: i64) -> Option<String> {
        self.active(now)
            .into_iter()
            .rev()
            .find_map(|item| item.tts_override.filter(|v| !v.trim().is_empty()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persona_modifier_activates_and_expires() {
        let store = PersonaModifierStore::default();
        let m = store.activate_preset("tsundere", Some(60), 1_000).unwrap();
        assert_eq!(m.id, "tsundere");
        assert_eq!(store.active(10_000).len(), 1);
        assert!(store.prompt_injection(10_000).unwrap().contains("傲娇"));
        // 过期后自动清理
        assert_eq!(store.active(65_000).len(), 0);
        assert!(store.prompt_injection(65_000).is_none());
    }
}
