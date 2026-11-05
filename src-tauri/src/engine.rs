use std::sync::RwLock;

use regex::Regex;

use crate::domain::{LiveAction, LiveEvent, LiveEventType, ProcessResult, TriggerRule};

pub struct RuleEngine {
    rules: RwLock<Vec<TriggerRule>>,
}

impl RuleEngine {
    pub fn new(rules: Vec<TriggerRule>) -> Self {
        Self {
            rules: RwLock::new(rules),
        }
    }

    pub fn list(&self) -> Vec<TriggerRule> {
        self.rules.read().expect("rule lock poisoned").clone()
    }

    pub fn upsert(&self, rule: TriggerRule) {
        let mut rules = self.rules.write().expect("rule lock poisoned");
        if let Some(index) = rules.iter().position(|item| item.id == rule.id) {
            rules[index] = rule;
        } else {
            rules.push(rule);
        }
    }

    pub fn remove(&self, rule_id: &str) {
        self.rules
            .write()
            .expect("rule lock poisoned")
            .retain(|rule| rule.id != rule_id);
    }

    pub fn validate(rule: &TriggerRule) -> Result<(), String> {
        if rule.name.trim().is_empty() || rule.name.chars().count() > 50 {
            return Err("规则名称不能为空，且不能超过 50 个字符".to_owned());
        }
        if rule.template.trim().is_empty() || rule.template.chars().count() > 500 {
            return Err("播报模板不能为空，且不能超过 500 个字符".to_owned());
        }
        if let Some(keyword) = &rule.keyword {
            if keyword.len() > 200 {
                return Err("关键词表达式不能超过 200 个字符".to_owned());
            }
            if !keyword.trim().is_empty() {
                Regex::new(keyword).map_err(|error| format!("关键词正则无效：{error}"))?;
            }
        }
        Ok(())
    }

    pub fn process(&self, event: &LiveEvent, default_voice: &str) -> ProcessResult {
        let rules = self.rules.read().expect("rule lock poisoned");
        let mut matched_rules = Vec::new();
        let mut actions = Vec::new();

        for rule in rules.iter().filter(|rule| rule.enabled) {
            if rule.event_type != event.event_type || !matches_keyword(rule, event) {
                continue;
            }
            let text = render_template(&rule.template, event);
            if text.trim().is_empty() {
                continue;
            }
            matched_rules.push(rule.name.clone());
            actions.push(LiveAction::TtsSpeak {
                text,
                voice: default_voice.to_owned(),
            });
        }

        ProcessResult {
            event_id: event.event_id.clone(),
            matched_rules,
            actions,
        }
    }
}

fn matches_keyword(rule: &TriggerRule, event: &LiveEvent) -> bool {
    let Some(pattern) = rule.keyword.as_deref().map(str::trim) else {
        return true;
    };
    if pattern.is_empty() {
        return true;
    }
    let target = match event.event_type {
        LiveEventType::Danmu => event.content.as_deref().unwrap_or_default(),
        LiveEventType::Gift => event.gift_name.as_deref().unwrap_or_default(),
        _ => &event.nick,
    };
    Regex::new(pattern)
        .map(|regex| regex.is_match(target))
        .unwrap_or(false)
}

fn render_template(template: &str, event: &LiveEvent) -> String {
    template
        .replace("{nick}", &event.nick)
        .replace("{content}", event.content.as_deref().unwrap_or_default())
        .replace(
            "{giftName}",
            event.gift_name.as_deref().unwrap_or("未知礼物"),
        )
        .replace("{giftCount}", &event.gift_count.unwrap_or(1).to_string())
}
