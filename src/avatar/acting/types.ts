import type { AvatarLive2DModel } from "../live2d";

/** 语义通道：每个通道独立仲裁 */
export type ActingChannel =
  | "mouthForm"
  | "gazeX"
  | "gazeY"
  | "eyeOpenL"
  | "eyeOpenR"
  | "browY_L"
  | "browY_R"
  | "browAngle_L"
  | "browAngle_R"
  | "browForm_L"
  | "browForm_R"
  | "headYaw"
  | "headPitch"
  | "headRoll"
  | "bodyYaw"
  | "bodyRoll"
  | "breath";

/** 注视方向 */
export type GazeIntent = "audience" | "center" | "left" | "right" | "up" | "down" | "away";

/** 一次性语义动作 */
export type GestureIntent =
  | "none"
  | "nod"
  | "doubleNod"
  | "shake"
  | "tiltLeft"
  | "tiltRight"
  | "leanIn"
  | "excitedBounce"
  | "lowerHead"
  | "lookThinking";

/** 生成前预表现提示（掩盖 LLM+TTS 延迟） */
export type ActingCueKind = "listening" | "thinking";

/** 情绪固定集合 */
export type ActingEmotion =
  | "neutral"
  | "gentle"
  | "happy"
  | "excited"
  | "moved"
  | "surprised"
  | "calm"
  | "shy"
  | "pout"
  | "apologetic"
  | "curious";

/** 节拍动作 */
export type BeatAction = "nod" | "glanceLeft" | "glanceRight" | "blink" | "emphasize";

/** AI 语义表演计划（阶段二由 Rust 透传） */
export interface ActingPlan {
  gaze: GazeIntent;
  gesture: GestureIntent;
  beats: ActingBeat[];
}

export interface ActingBeat {
  /** 0~1：相对本次语音实际时长的位置 */
  at: number;
  action: BeatAction;
  /** 0~1 */
  strength: number;
}

/** 单个参数绑定 */
export interface ActingParameterBinding {
  parameterId: string;
  min: number;
  max: number;
  defaultValue: number;
  /** 皮肤幅度修正（倍率） */
  scale: number;
  /** override = 直接写目标值；additive = 在模型当前值上叠加 */
  mode: "override" | "additive";
}

/** 每个皮肤的参数映射表 */
export interface ActingModelProfile {
  modelId: string;
  bindings: Partial<Record<ActingChannel, ActingParameterBinding>>;
}

/** 全局 AI 拟人开关与通道配置（保存在 Live2dLinkage） */
export interface ActingSettings {
  enabled: boolean;
  idleLifeEnabled: boolean;
  /** 0~1 */
  intensity: number;
  channels: {
    blink: boolean;
    gaze: boolean;
    brows: boolean;
    mouthForm: boolean;
    head: boolean;
    body: boolean;
    breath: boolean;
  };
}

export const DEFAULT_ACTING_SETTINGS: ActingSettings = {
  enabled: false,
  idleLifeEnabled: true,
  intensity: 0.5,
  channels: {
    blink: true,
    gaze: true,
    brows: true,
    mouthForm: true,
    head: true,
    body: true,
    breath: true,
  },
};

/** 控制器每帧输入 */
export interface ActingFrameInput {
  nowMs: number;
  speech: "idle" | "speaking" | "singing";
  /** 0~1，仅当前 taskId 有效 */
  speechProgress?: number;
  /** 实时张嘴幅度 0~1，驱动韵律微点头 */
  mouthOpen?: number;
  /** 实时多频段元音嘴型 -1~1 */
  mouthForm?: number;
}

/** 通道目标值（归一化 -1~1 或 0~1，由参数层换算） */
export type ChannelValues = Partial<Record<ActingChannel, number>>;

/** 用户在动作编排里新建或覆盖保存的语义情绪预设 */
export interface CustomEmotionPreset {
  id: string;
  label: string;
  channels: ChannelValues;
}

/** 控制器公共接口 */
export interface ActingController {
  setModel(model: AvatarLive2DModel, profile: ActingModelProfile): void;
  applyPlan(taskId: string, plan: ActingPlan, emotion: string, intensity: number): void;
  setSpeechState(taskId: string | null, state: "idle" | "speaking" | "singing", progress?: number): void;
  setSpeechDuration(taskId: string, durationMs: number): void;
  setSpeechProgress(taskId: string, progress: number): void;
  update(input: ActingFrameInput): void;
  reset(): void;
  dispose(): void;
}
