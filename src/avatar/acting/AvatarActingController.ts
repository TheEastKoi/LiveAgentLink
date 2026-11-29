import type { AvatarLive2DModel } from "../live2d";
import { emotionBaseline, allChannels } from "./emotions";
import { GestureLayer } from "./gestures";
import { IdleLayer } from "./idle";
import { SessionMood } from "./mood";
import { buildActingProfile, denormalize, readModelParameters, readParameter, toModelOffset } from "./parameters";
import type {
  ActingChannel,
  ActingController,
  ActingCueKind,
  ActingFrameInput,
  ActingModelProfile,
  ActingPlan,
  ActingSettings,
  ChannelValues,
  GazeIntent,
} from "./types";

const GAZE_DIRECTIONS: Record<GazeIntent, { gazeX: number; gazeY: number }> = {
  audience: { gazeX: 0, gazeY: -0.05 },
  center: { gazeX: 0, gazeY: 0 },
  left: { gazeX: -0.8, gazeY: 0 },
  right: { gazeX: 0.8, gazeY: 0 },
  up: { gazeX: 0, gazeY: 0.5 },
  down: { gazeX: 0, gazeY: -0.5 },
  away: { gazeX: -0.6, gazeY: 0.15 },
};

/** 帧率无关指数平滑时间常数（秒）：按生理惯性分层，主动动作期间缩短阻尼保留清晰峰值 */
function channelTauSec(channel: ActingChannel, hasActiveGesture = false): number {
  if (channel === "eyeOpenL" || channel === "eyeOpenR" || channel === "gazeX" || channel === "gazeY") {
    return 0.04; // 眨眼与眼跳扫视需快响应
  }
  if (
    channel === "mouthForm" ||
    channel === "browY_L" ||
    channel === "browY_R" ||
    channel === "browAngle_L" ||
    channel === "browAngle_R" ||
    channel === "browForm_L" ||
    channel === "browForm_R"
  ) {
    return 0.08; // 眉眼与元音嘴型
  }
  return hasActiveGesture ? 0.08 : 0.22; // 主动动作快速到位，待机与基线保持惯性阻尼感
}

function expSmoothingAlpha(dtSec: number, tauSec: number): number {
  return 1 - Math.exp(-Math.max(0.001, dtSec) / Math.max(0.01, tauSec));
}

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
  private mood = new SessionMood();

  // 当前计划状态
  private currentTaskId: string | null = null;
  private currentPlan: ActingPlan | null = null;
  private currentEmotion = "neutral";
  private currentIntensity = 0;
  private demoActive = false;
  private planStartMs = 0;
  private planDurationMs = STATIC_PLAN_DURATION_MS;
  private firedBeats = new Set<number>();

  // 生成前预表现状态（listening / thinking）
  private activeCue: { kind: ActingCueKind; untilMs: number } | null = null;
  private lastUpdateMs = 0;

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
    this.lastUpdateMs = 0;
  }

  applyCue(kind: ActingCueKind, durationMs = 2600, nowMs = performance.now()): void {
    this.activeCue = { kind, untilMs: nowMs + Math.max(400, durationMs) };
    if (kind === "thinking") {
      this.gestures.trigger("lookThinking", 0.55, nowMs);
    } else {
      this.gestures.trigger("leanIn", 0.45, nowMs);
    }
  }

  boostMood(energyDelta: number, valenceDelta = 0, nowMs = performance.now()): void {
    this.mood.boost(energyDelta, valenceDelta, nowMs);
  }

  applyPlan(taskId: string, plan: ActingPlan, emotion: string, intensity: number): void {
    this.activeCue = null;
    this.currentTaskId = taskId;
    this.currentPlan = plan;
    this.currentEmotion = emotion;
    this.currentIntensity = intensity;
    this.demoActive = taskId.startsWith("demo-");
    this.planStartMs = performance.now();
    this.planDurationMs = STATIC_PLAN_DURATION_MS;
    this.firedBeats.clear();
    this.gestures.startPlan(taskId, this.planStartMs);
    const effectiveSettingsIntensity = this.demoActive
      ? Math.max(0.75, this.settings.intensity)
      : this.settings.intensity;
    const gestureStrength = Math.min(1, intensity * effectiveSettingsIntensity);
    this.gestures.trigger(plan.gesture, gestureStrength, this.planStartMs);
    if (emotion === "happy" || emotion === "excited" || emotion === "moved") {
      this.mood.boost(0.08 * intensity, 0.08 * intensity, this.planStartMs);
    } else if (emotion === "shy" || emotion === "gentle") {
      this.mood.boost(0.04 * intensity, 0.06 * intensity, this.planStartMs);
    }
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

    const dtSec =
      this.lastUpdateMs > 0
        ? Math.min(0.12, Math.max(0.004, (input.nowMs - this.lastUpdateMs) / 1000))
        : 1 / 30;
    this.lastUpdateMs = input.nowMs;

    if (this.activeCue && input.nowMs >= this.activeCue.untilMs) {
      this.activeCue = null;
    }

    // 1. 情绪基线 + 场内氛围底噪（主动触发的演示 demo 保持保底强度与可用性）
    const actingEnabled = this.settings.enabled || this.demoActive;
    const effectiveSettingsIntensity = this.demoActive
      ? Math.max(0.75, this.settings.intensity)
      : this.settings.intensity;
    const baseline = emotionBaseline(this.currentEmotion);
    const moodBase = this.settings.enabled ? this.mood.baselineOffsets(input.nowMs) : {};
    const moodSample = this.mood.sample(input.nowMs);
    const intensity = actingEnabled ? effectiveSettingsIntensity * this.currentIntensity : 0;

    // 2. 语义动作 / 节拍 / 语音韵律伴随微动 / 演唱摇曳
    const gestureValues = this.gestures.sample(input.nowMs);
    const prosodyValues: ChannelValues = {};
    if (this.settings.enabled || this.settings.idleLifeEnabled) {
      if (input.speech === "speaking") {
        const mouthEnergy = Math.max(0, Math.min(1, input.mouthOpen ?? 0));
        const t = input.nowMs / 1000;
        const energyScale = (0.35 + mouthEnergy * 0.65) * Math.max(0.3, this.settings.intensity);
        prosodyValues.headPitch = Math.sin(t * 5.2) * 0.06 * energyScale - mouthEnergy * 0.05;
        prosodyValues.headRoll = Math.sin(t * 2.1 + 0.7) * 0.06 * energyScale;
        prosodyValues.headYaw = Math.sin(t * 1.4) * 0.04 * energyScale;
      } else if (input.speech === "singing") {
        const t = input.nowMs / 1000;
        const swayScale = Math.max(0.4, this.settings.intensity);
        prosodyValues.headRoll = Math.sin(t * 2.6) * 0.18 * swayScale;
        prosodyValues.bodyRoll = Math.sin(t * 2.6 - 0.35) * 0.14 * swayScale;
        prosodyValues.headPitch = Math.cos(t * 5.2) * 0.06 * swayScale;
      }
    }

    // 3. 待机生命感
    const idleValues = this.settings.idleLifeEnabled
      ? this.idle.sample(input.nowMs, {
          blink: this.settings.channels.blink,
          gaze: this.settings.channels.gaze,
          breath: this.settings.channels.breath,
          head: this.settings.channels.head,
          body: this.settings.channels.body,
        })
      : ({} as ChannelValues);

    // 惊讶高强度时暂时抑制自动闭眼眨眼，避免违和
    if (this.currentEmotion === "surprised" && intensity > 0.35) {
      idleValues.eyeOpenL = 0;
      idleValues.eyeOpenR = 0;
    }

    // 4. 注视目标（支持生成前思考/倾听线索）
    const cueActive = this.activeCue !== null;
    const gazeTarget = this.currentPlan
      ? GAZE_DIRECTIONS[this.currentPlan.gaze] ?? GAZE_DIRECTIONS.audience
      : this.activeCue?.kind === "thinking"
        ? { gazeX: -0.35, gazeY: 0.2 }
        : GAZE_DIRECTIONS.audience;

    // 5. 按通道合并（只计算被开启且有来源的通道）
    const target: ChannelValues = {};
    for (const channel of allChannels()) {
      if (!this.isChannelEnabled(channel)) continue;
      const planActive =
        actingEnabled &&
        (this.currentPlan !== null ||
          this.currentIntensity > 0.001 ||
          cueActive ||
          moodBase[channel] !== undefined ||
          Math.abs(this.smoothed[channel] ?? 0) > 0.005);
      const hasGesture =
        (actingEnabled || cueActive) && gestureValues[channel] !== undefined;
      const hasIdle = this.settings.idleLifeEnabled && idleValues[channel] !== undefined;
      const hasProsody = prosodyValues[channel] !== undefined;
      const hasMouthForm =
        channel === "mouthForm" && input.speech !== "idle" && input.mouthForm !== undefined;
      const hasGaze =
        actingEnabled &&
        (channel === "gazeX" || channel === "gazeY") &&
        (this.currentPlan !== null || cueActive);
      if (!planActive && !hasGesture && !hasIdle && !hasGaze && !hasProsody && !hasMouthForm) {
        continue;
      }

      const base = baseline[channel] ?? 0;
      const gesture = actingEnabled || cueActive ? (gestureValues[channel] ?? 0) : 0;
      const idleScale =
        channel === "headYaw" || channel === "headPitch" || channel === "headRoll"
          ? moodSample.headActivity
          : 1;
      const idle = (idleValues[channel] ?? 0) * idleScale;
      const prosody = prosodyValues[channel] ?? 0;
      const moodDelta = moodBase[channel] ?? 0;

      let value = base * intensity + moodDelta + idle + prosody;
      if (channel === "gazeX" || channel === "gazeY") {
        // 注视目标作为情绪基线的补充，不被 idle 完全覆盖
        const gazeWeight = this.currentPlan ? intensity : cueActive ? 0.5 : 0;
        const gazeBase = gazeTarget[channel] * gazeWeight;
        value = gazeBase + idle + gesture;
      } else if (channel === "mouthForm" && input.speech !== "idle" && input.mouthForm !== undefined) {
        value = value + gesture + input.mouthForm * 0.45;
      } else {
        value = value + gesture;
      }
      target[channel] = value;
    }

    // 6. 帧率无关指数平滑并写入模型（未激活的通道不覆盖，避免把 motion/expression 刷回默认值）
    for (const channel of allChannels()) {
      const binding = this.profile.bindings[channel];
      if (!binding || !(channel in target)) continue;
      const desired = target[channel] ?? 0;
      const current = this.smoothed[channel] ?? 0;
      const alpha = expSmoothingAlpha(
        dtSec,
        channelTauSec(channel, gestureValues[channel] !== undefined),
      );
      const next = current + (desired - current) * alpha;
      this.smoothed[channel] = next;

      const rawValue =
        binding.mode === "additive"
          ? readParameter(this.model, binding.parameterId) + toModelOffset(binding, next)
          : denormalize(binding, next);
      const targetValue = Math.min(binding.max, Math.max(binding.min, rawValue));
      this.model.setParameterRaw(binding.parameterId, targetValue);
    }

    // 7. 计划过期后自然淡出（回中立由 baseline=neutral + intensity 衰减完成）
    if (this.currentPlan && input.nowMs - this.planStartMs > this.planDurationMs + 1000) {
      this.currentIntensity = Math.max(0, this.currentIntensity - dtSec * 0.6);
      if (this.currentIntensity <= 0.001) {
        this.currentEmotion = "neutral";
        this.currentPlan = null;
        this.currentTaskId = null;
        this.demoActive = false;
      }
    }
  }

  reset(): void {
    this.gestures.reset();
    this.idle.reset();
    this.activeCue = null;
    this.currentPlan = null;
    this.currentTaskId = null;
    this.currentEmotion = "neutral";
    this.currentIntensity = 0;
    this.demoActive = false;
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
