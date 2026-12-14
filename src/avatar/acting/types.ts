import type { AvatarLive2DModel } from "../live2d";
import type { VitalityStatus } from "../vitality";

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
  | "earL"
  | "earR"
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
  /** 联动附带参数（例如兽耳多节物理链 LEar1 -> LEar2/LEar3） */
  extraBindings?: Array<{
    parameterId: string;
    min: number;
    max: number;
    defaultValue: number;
    weight: number;
  }>;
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
    ears: boolean;
    breath: boolean;
  };
}

export const DEFAULT_ACTING_SETTINGS: ActingSettings = {
  enabled: false,
  idleLifeEnabled: true,
  intensity: 0.78,
  channels: {
    blink: true,
    gaze: true,
    brows: true,
    mouthForm: true,
    head: true,
    body: true,
    ears: true,
    breath: true,
  },
};

/** 眼神跟随鼠标输入（由「眼神跟随」插件在每帧注入） */
export interface GazeFollowInput {
  /** -1~1，右为正 */
  x: number;
  /** -1~1，上为正 */
  y: number;
  eyeStrength: number;
  headStrength: number;
  earStrength: number;
}

/** 瞬时物理受击/投喂冲击（砸脸后仰、惊吓闭眼、投喂咀嚼） */
export interface ActingImpulseInput {
  /** 头部左右偏转（-1~1） */
  angleX?: number;
  /** 头部俯仰（-1~1，正向上仰） */
  angleY?: number;
  /** 身体侧倾（-1~1） */
  bodyX?: number;
  /** 受击短暂闭眼毫秒 */
  eyeCloseMs?: number;
  /** 投喂咀嚼毫秒 */
  chewMs?: number;
  /** 冲击阻尼持续毫秒 */
  durationMs?: number;
}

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
  /** 眼神跟随输入（开启「眼神跟随」插件时每帧传入） */
  gazeFollow?: GazeFollowInput | null;
  /** 音频节拍能量（0~1），驱动待机踩点微点头 */
  beatLevel?: number;
  /** 困倦系数（0~1），活力不足时触发垂眼打瞌睡 */
  sleepyFactor?: number;
  /** 当前活体状态（含 8 种表现态与 3 种基础态） */
  vitalityStatus?: VitalityStatus;
  /** 当前活体状态强度（0~1） */
  vitalityIntensity?: number;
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
