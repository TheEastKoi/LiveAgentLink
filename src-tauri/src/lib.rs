mod domain;
mod engine;
mod storage;
mod tts;

use std::sync::RwLock;

use domain::{AppSettings, LiveEvent, ProcessResult, TriggerRule};
use engine::RuleEngine;
use storage::Repository;
use tauri::{Manager, State};
use tts::{SpeechAudio, TtsService};

struct AppState {
    repository: Repository,
    engine: RuleEngine,
    settings: RwLock<AppSettings>,
    tts: TtsService,
}

#[tauri::command]
fn list_rules(state: State<'_, AppState>) -> Vec<TriggerRule> {
    state.engine.list()
}

#[tauri::command]
fn save_rule(mut rule: TriggerRule, state: State<'_, AppState>) -> Result<TriggerRule, String> {
    if rule.id.trim().is_empty() {
        rule.id = uuid::Uuid::new_v4().to_string();
    }
    RuleEngine::validate(&rule)?;
    state
        .repository
        .save_rule(&rule)
        .map_err(|error| error.to_string())?;
    state.engine.upsert(rule.clone());
    Ok(rule)
}

#[tauri::command]
fn delete_rule(rule_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .repository
        .delete_rule(&rule_id)
        .map_err(|error| error.to_string())?;
    state.engine.remove(&rule_id);
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone()
}

#[tauri::command]
fn update_settings(settings: AppSettings, state: State<'_, AppState>) -> Result<(), String> {
    settings.validate()?;
    state
        .repository
        .save_settings(&settings)
        .map_err(|error| error.to_string())?;
    *state.settings.write().expect("settings lock poisoned") = settings;
    Ok(())
}

#[tauri::command]
fn simulate_event(
    mut event: LiveEvent,
    state: State<'_, AppState>,
) -> Result<ProcessResult, String> {
    validate_event(&event)?;
    if event.event_id.trim().is_empty() {
        event.event_id = uuid::Uuid::new_v4().to_string();
    }
    if event.ts == 0 {
        event.ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_millis() as i64;
    }
    let voice = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .voice
        .clone();
    Ok(state.engine.process(&event, &voice))
}

#[tauri::command]
async fn speak_text(text: String, state: State<'_, AppState>) -> Result<SpeechAudio, String> {
    let settings = state
        .settings
        .read()
        .expect("settings lock poisoned")
        .clone();
    let tts = state.tts.clone();
    tts.synthesize(text, settings).await
}

fn validate_event(event: &LiveEvent) -> Result<(), String> {
    if event.nick.trim().is_empty() || event.nick.chars().count() > 100 {
        return Err("用户昵称不能为空，且不能超过 100 个字符".to_owned());
    }
    if event.content.as_ref().is_some_and(|text| text.len() > 2000) {
        return Err("弹幕内容过长".to_owned());
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let database_path = app.path().app_data_dir()?.join("live-agent-link.db");
            let repository = Repository::open(&database_path).map_err(std::io::Error::other)?;
            let rules = repository.load_rules().map_err(std::io::Error::other)?;
            let settings = repository.load_settings().map_err(std::io::Error::other)?;
            let tts = TtsService::new().map_err(std::io::Error::other)?;
            app.manage(AppState {
                repository,
                engine: RuleEngine::new(rules),
                settings: RwLock::new(settings),
                tts,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_rules,
            save_rule,
            delete_rule,
            get_settings,
            update_settings,
            simulate_event,
            speak_text
        ])
        .run(tauri::generate_context!())
        .expect("error while running LiveAgentLink");
}
