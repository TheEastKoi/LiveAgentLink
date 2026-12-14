import type { DanceAsset } from "./avatar/dance/types";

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
  /** TTS 供应商：edge=Edge-TTS / breeze=Breeze TTS 2 */
  ttsProvider: string;
  /** Breeze 部署方式：false=本地服务 / true=托管 API（音色库） */
  breezeHosted: boolean;
  /** 托管 API 音色库选中的 voice_id */
  breezeVoiceId: string;
  breezeBaseUrl: string;
  breezeApiKey: string;
  /** 音色模式：design=描述生成 / clone=声音克隆 / direction=克隆+指令 */
  breezeMode: string;
  breezeInstruction: string;
  breezeRefText: string;
  breezeRefAudio: string;
  breezeCfgScale: number;
  breezeRepoDir?: string;
  breezeModelDir?: string;
  breezeFastMode?: boolean;
}

/** 本地 Breeze TTS 2 服务检测与运行状态 */
export interface BreezeLocalStatus {
  repoDir: string;
  modelDir: string;
  repoFound: boolean;
  pythonFound: boolean;
  modelFound: boolean;
  readyToStart: boolean;
  running: boolean;
  managedByApp: boolean;
  starting: boolean;
  healthy: boolean;
  pid: number | null;
  baseUrl: string;
  lastLogs: string[];
  error: string | null;
  autoDetected: boolean;
}

export interface SpeechAudio {
  text: string;
  audioBase64: string;
  playbackRate: number;
  mimeType: string;
}

export interface SpeechAudioChunk {
  audioBase64: string;
  playbackRate: number;
}

/** Breeze 托管 API 音色库条目 */
export interface BreezeVoiceInfo {
  voiceId: string;
  name: string;
}

export interface Live2dModelInfo {
  id: string;
  name: string;
  modelFile: string;
  icon: string | null;
  motions: string[];
  expressions: string[];
  dances?: DanceAsset[];
}

export interface Live2dUiState {
  root: string;
  bridgeBase: string;
  currentModelId: string;
  linkage: unknown;
  models: Live2dModelInfo[];
}

/** Live3D 模型文件条目；与 Live2D 模型目录 ID 不通用。 */
export interface Live3dModelInfo {
  id: string;
  name: string;
  modelFile: string;
  motions: string[];
  performances: string[];
}

/** Live3D 独立持久化状态；active 只决定直播窗口渲染模式。 */
export interface Live3dUiState {
  root: string;
  bridgeBase: string;
  currentModelId: string;
  active: boolean;
  models: Live3dModelInfo[];
}
