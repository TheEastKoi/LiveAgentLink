import { invoke } from "@tauri-apps/api/core";

import type {
  AppSettings,
  LiveEvent,
  ProcessResult,
  SpeechAudio,
  TriggerRule,
} from "./types";

export const api = {
  listRules: () => invoke<TriggerRule[]>("list_rules"),
  saveRule: (rule: TriggerRule) => invoke<TriggerRule>("save_rule", { rule }),
  deleteRule: (ruleId: string) => invoke<void>("delete_rule", { ruleId }),
  getSettings: () => invoke<AppSettings>("get_settings"),
  updateSettings: (settings: AppSettings) =>
    invoke<void>("update_settings", { settings }),
  simulateEvent: (event: LiveEvent) =>
    invoke<ProcessResult>("simulate_event", { event }),
  speakText: (text: string) => invoke<SpeechAudio>("speak_text", { text }),
};
