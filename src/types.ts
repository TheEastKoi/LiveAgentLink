export type EventType = "enter" | "follow" | "gift" | "danmu" | "timer";

export interface LiveEvent {
  eventId: string;
  eventType: EventType;
  platform: string;
  roomId: string;
  userId: string;
  nick: string;
  content: string | null;
  giftName: string | null;
  giftCount: number | null;
  ts: number;
}

export interface TriggerRule {
  id: string;
  name: string;
  enabled: boolean;
  eventType: EventType;
  keyword: string | null;
  template: string;
}

export interface TtsSpeakAction {
  kind: "tts_speak";
  text: string;
  voice: string;
}

export type LiveAction = TtsSpeakAction;

export interface ProcessResult {
  eventId: string;
  matchedRules: string[];
  actions: LiveAction[];
}

export interface AppSettings {
  enabled: boolean;
  rehearsal: boolean;
  voice: string;
  rate: number;
  volume: number;
}

export interface SpeechAudio {
  text: string;
  audioBase64: string;
  mimeType: string;
}
