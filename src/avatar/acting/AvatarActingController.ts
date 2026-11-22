import type { AvatarLive2DModel } from "../live2d";
import { emotionBaseline, allChannels } from "./emotions";
import { GestureLayer } from "./gestures";
import { IdleLayer } from "./idle";
import { buildActingProfile, denormalize, readModelParameters, readParameter, toModelOffset } from "./parameters";
import type {
  ActingChannel,
  ActingController,
  ActingFrameInput,
  ActingModelProfile,
  ActingPlan,
  ActingSettings,
  ChannelValues,
  GazeIntent,
} from "./types";

const GAZE_DIRECTIONS: Record<GazeIntent, { gazeX: number; gazeY: number }> = {
  audience: { gazeX: 0, gazeY: 0.05 },
  center: { gazeX: 0, gazeY: 0 },
  left: { gazeX: -0.8, gazeY: 0 },
  right: { gazeX: 0.8, gazeY: 0 },
  up: { gazeX: 0, gazeY: -0.5 },
  down: { gazeX: 0, gazeY: 0.5 },
  away: { gazeX: -0.6, gazeY: 0.15 },
};

/** 平滑系数：越接近 1 越跟手，越小越滞后 */
const SMOOTH_FACTOR = 0.12;

/** 本地固定展示时长（无 TTS 时） */
const STATIC_PLAN_DURATION_MS = 4000;

export class AvatarActingController implements ActingController {
  private model: AvatarLive2DModel | null = null;
  private profile: ActingModelProfile | null = null;
  private modelId: string | null = null;
  private overrides: Partial<Record<ActingChannel, string>> = {};
  private settings: ActingSettings;
  private idle: IdleLayer;
  private gestures = new GestureLayer();

  // 当前计划状态
  private currentTaskId: string | null = null;
  private currentPlan: ActingPlan | null = null;
  private currentEmotion = "neutral";
  private currentIntensity = 0;
  private planStartMs = 0;
  private planDurationMs = STATIC_PLAN_DURATION_MS;
  private firedBeats = new Set<number>();

  // 平滑后的通道值
  private smoothed: ChannelValues = {};

  constructor(settings: ActingSettings = defaultSettings()) {
    this.settings = settings;
    this.idle = new IdleLayer(0);
  }

  setModel(model: AvatarLive2DModel, profile: ActingModelProfile): void {
    this.model = model;
    this.profile = profile;
    this.smoothed = {};
  }

  applyPlan(taskId: string, plan: ActingPlan, emotion: string, intensity: number): void {
    this.currentTaskId = taskId;
    this.currentPlan = plan;
    this.currentEmotion = emotion;
    this.currentIntensity = intensity;
    this.planStartMs = performance.now();
    this.planDurationMs = STATIC_PLAN_DURATION_MS;
    this.firedBeats.clear();
    this.gestures.startPlan(taskId, this.planStartMs);
    this.gestures.trigger(plan.gesture, intensity, this.planStartMs);
  }

  setSpeechDuration(taskId: string, durationMs: number): void {
    if (taskId !== this.currentTaskId || !this.currentPlan) return;
    this.planDurationMs = Math.max(durationMs, STATIC_PLAN_DURATION_MS);
  }

  setSpeechProgress(taskId: string, progress: number): void {
    if (taskId !== this.currentTaskId || !this.currentPlan) return;
    this.gestures.syncBeats(
      this.currentPlan.beats,
      progress,
      performance.now(),
      this.firedBeats,
    );
  }

  setSpeechState(
    taskId: string | null,
    state: "idle" | "speaking" | "singing",
    progress?: number,
  ): void {
    if (taskId !== null && taskId !== this.currentTaskId) return;
    if (state === "speaking" && this.currentPlan) {
      // 语音进度触发节拍；进度未知时不处理
      if (progress !== undefined) {
        this.gestures.syncBeats(
          this.currentPlan.beats,
          progress,
          performance.now(),
          this.firedBeats,
        );
      }
    }
  }

  update(input: ActingFrameInput): void {
    if (!this.model || !this.profile) return;

    // 1. 情绪基线
    const baseline = emotionBaseline(this.currentEmotion);
    const intensity = this.settings.enabled ? this.settings.intensity * this.currentIntensity : 0;

    // 2. 语义动作 / 节拍
    const gestureValues = this.gestures.sample(input.nowMs);

    // 3. 待机生命感
    const idleValues = this.settings.idleLifeEnabled
      ? this.idle.sample(input.nowMs, {
          blink: this.settings.channels.blink,
          gaze: this.settings.channels.gaze,
          breath: this.settings.channels.breath,
          head: this.settings.channels.head,
        })
      : ({} as ChannelValues);

    // 4. 注视目标
    const gazeTarget = this.currentPlan
      ? GAZE_DIRECTIONS[this.currentPlan.gaze] ?? GAZE_DIRECTIONS.audience
      : GAZE_DIRECTIONS.audience;

    // 5. 按通道合并（只计算被开启且有来源的通道）
    const target: ChannelValues = {};
    for (const channel of allChannels()) {
      if (!this.isChannelEnabled(channel)) continue;
      const hasActing = this.settings.enabled;
      const hasIdle = this.settings.idleLifeEnabled && idleValues[channel] !== undefined;
      const hasGaze =
        (channel === "gazeX" || channel === "gazeY") && this.currentPlan;
      if (!hasActing && !hasIdle && !hasGaze) continue;

      const base = baseline[channel] ?? 0;
      const gesture = gestureValues[channel] ?? 0;
      const idle = idleValues[channel] ?? 0;

      let value = base * intensity + idle;
      if (channel === "gazeX" || channel === "gazeY") {
        // 注视目标作为情绪基线的补充，不被 idle 完全覆盖
        const gazeBase = gazeTarget[channel] * intensity;
        value = gazeBase + idle + gesture;
      } else {
        value = value + gesture;
      }
      target[channel] = value;
    }

    // 6. 平滑并写入模型（未激活的通道不覆盖，避免把 motion/expression 刷回默认值）
    for (const channel of allChannels()) {
      const binding = this.profile.bindings[channel];
      if (!binding || !(channel in target)) continue;
      const desired = target[channel] ?? 0;
      const current = this.smoothed[channel] ?? 0;
      const next = current + (desired - current) * SMOOTH_FACTOR;
      this.smoothed[channel] = next;

      const targetValue =
        binding.mode === "additive"
          ? readParameter(this.model, binding.parameterId) + toModelOffset(binding, next)
          : denormalize(binding, next);
      this.model.setParameterRaw(binding.parameterId, targetValue);
    }

    // 7. 计划过期后自然淡出（回中立由 baseline=neutral + intensity 衰减完成）
    if (this.currentPlan && input.nowMs - this.planStartMs > this.planDurationMs + 1000) {
      this.currentIntensity = Math.max(0, this.currentIntensity - 0.02);
      if (this.currentIntensity <= 0.001) {
        this.currentEmotion = "neutral";
        this.currentPlan = null;
        this.currentTaskId = null;
      }
    }
  }

  reset(): void {
    this.gestures.reset();
    this.idle.reset();
    this.currentPlan = null;
    this.currentTaskId = null;
    this.currentEmotion = "neutral";
    this.currentIntensity = 0;
    this.firedBeats.clear();
  }

  dispose(): void {
    this.reset();
    this.model = null;
    this.profile = null;
  }

  updateSettings(settings: ActingSettings): void {
    this.settings = settings;
  }

  /** 扫描当前模型并重建 profile（overrides 为每皮肤手动绑定） */
  rebuildProfile(
    modelId: string,
    model: AvatarLive2DModel,
    overrides: Partial<Record<ActingChannel, string>> = {},
  ): void {
    this.modelId = modelId;
    this.overrides = overrides;
    this.setModel(model, buildActingProfile(modelId, model, overrides));
  }

  /** 换绑后原地重建，不重新加载模型 */
  applyBindings(overrides: Partial<Record<ActingChannel, string>>): void {
    if (!this.model || !this.modelId) {
      this.overrides = overrides;
      return;
    }
    this.rebuildProfile(this.modelId, this.model, overrides);
  }

  /** 当前模型的全部参数 id，供绑定面板下拉 */
  parameterIds(): string[] {
    if (!this.model) return [];
    return readModelParameters(this.model).map((param) => param.id);
  }

  /** 当前已绑定通道数，用于 UI 展示能力状态 */
  boundChannelsCount(): number {
    return Object.keys(this.profile?.bindings ?? {}).length;
  }

  private isChannelEnabled(channel: ActingChannel): boolean {
    const map: Partial<Record<ActingChannel, keyof ActingSettings["channels"]>> = {
      mouthForm: "mouthForm",
      gazeX: "gaze",
      gazeY: "gaze",
      eyeOpenL: "blink",
      eyeOpenR: "blink",
      browY_L: "brows",
      browY_R: "brows",
      browAngle_L: "brows",
      browAngle_R: "brows",
      browForm_L: "brows",
      browForm_R: "brows",
      headYaw: "head",
      headPitch: "head",
      headRoll: "head",
      bodyYaw: "body",
      bodyRoll: "body",
      breath: "breath",
    };
    const key = map[channel];
    if (!key) return false;
    return this.settings.channels[key];
  }
}

export function defaultSettings(): ActingSettings {
  return {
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
}
