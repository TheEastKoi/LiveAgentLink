import type { AvatarLive2DModel } from "../live2d";
import type { VitalityStatus } from "../vitality";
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
  ActingImpulseInput,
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
  if (channel === "earL" || channel === "earR") {
    return hasActiveGesture ? 0.05 : 0.07; // 兽耳灵动快响应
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
  return hasActiveGesture ? 0.13 : 0.22; // 主动动作平滑过渡，待机与基线保持自然惯性阻尼感
}

function expSmoothingAlpha(dtSec: number, tauSec: number): number {
  return 1 - Math.exp(-Math.max(0.001, dtSec) / Math.max(0.01, tauSec));
}

function isTransientTaskId(taskId: string | null | undefined): boolean {
  return Boolean(taskId && (taskId.startsWith("prereact-") || taskId.startsWith("plugin-")));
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
  private lastSpeechState: "idle" | "speaking" | "singing" = "idle";

  // 生成前预表现状态（listening / thinking）
  private activeCue: { kind: ActingCueKind; untilMs: number } | null = null;
  private activeImpulse: {
    angleX: number;
    angleY: number;
    bodyX: number;
    startedAt: number;
    durationMs: number;
    eyeCloseUntilMs: number;
    chewUntilMs: number;
  } | null = null;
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

  /** 施加瞬时物理冲击（砸脸后仰 / 惊吓闭眼 / 投喂咀嚼），支持多次连砸叠加 */
  applyImpulse(impulse: ActingImpulseInput, nowMs = performance.now()): void {
    const clampAxis = (v: number | undefined) =>
      Math.max(-1, Math.min(1, Number.isFinite(v) ? Number(v) : 0));
    const prevAngleX =
      this.activeImpulse && nowMs - this.activeImpulse.startedAt < this.activeImpulse.durationMs
        ? this.activeImpulse.angleX * 0.35
        : 0;
    const durationMs = Math.max(220, Math.min(2000, impulse.durationMs ?? 560));
    const eyeCloseMs = Math.max(0, Math.min(1200, impulse.eyeCloseMs ?? 0));
    const chewMs = Math.max(0, Math.min(2500, impulse.chewMs ?? 0));
    this.activeImpulse = {
      angleX: Math.max(-1, Math.min(1, prevAngleX + clampAxis(impulse.angleX))),
      angleY: clampAxis(impulse.angleY),
      bodyX: clampAxis(impulse.bodyX),
      startedAt: nowMs,
      durationMs,
      eyeCloseUntilMs: Math.max(this.activeImpulse?.eyeCloseUntilMs ?? 0, eyeCloseMs > 0 ? nowMs + eyeCloseMs : 0),
      chewUntilMs: Math.max(this.activeImpulse?.chewUntilMs ?? 0, chewMs > 0 ? nowMs + chewMs : 0),
    };
  }

  /** 供头饰贴纸层跟随的当前归一化头部姿态 */
  currentHeadPose(): { yaw: number; pitch: number; roll: number } {
    return {
      yaw: this.smoothed.headYaw ?? 0,
      pitch: this.smoothed.headPitch ?? 0,
      roll: this.smoothed.headRoll ?? 0,
    };
  }

  /** 投喂咀嚼期间输出周期性张嘴幅度（0~0.72），平时返回 0 */
  currentChewMouth(nowMs = performance.now()): number {
    if (!this.activeImpulse || nowMs >= this.activeImpulse.chewUntilMs) return 0;
    const remaining = this.activeImpulse.chewUntilMs - nowMs;
    const fade = Math.min(1, remaining / 180);
    const wave = 0.5 - 0.5 * Math.cos((nowMs / 1000) * 18);
    return Math.round(wave * 0.72 * fade * 1000) / 1000;
  }

  /** 馋嘴求投喂等活体状态下的柔和嘴部微动作（仅在未说话/未唱歌/未咀嚼时叠加） */
  currentVitalityMouth(
    nowMs = performance.now(),
    status: VitalityStatus = "normal",
    intensity = 0,
  ): number {
    if (status !== "hungry" || intensity <= 0.02) return 0;
    const wave = 0.5 + 0.5 * Math.sin((nowMs / 1000) * 3.4);
    const val = (0.1 + wave * 0.24) * Math.min(1, Math.max(0.3, intensity));
    return Math.round(val * 1000) / 1000;
  }

  applyPlan(taskId: string, plan: ActingPlan, emotion: string, intensity: number): void {
    const now = performance.now();
    // 音画对齐保护：AI 正式语音播报期间，不让高频瞬时音效/手势(prereact-/plugin-)顶掉正在跟读节拍的主表演计划，
    // 仅叠加一个轻快微冲量，保持语音 beats 与表情基线连贯。
    const hasProtectedSpeechPlan =
      Boolean(this.currentPlan && this.currentTaskId && !isTransientTaskId(this.currentTaskId) && !this.demoActive) &&
      this.lastSpeechState === "speaking" &&
      now - this.planStartMs <= this.planDurationMs + 800;
    if (hasProtectedSpeechPlan && isTransientTaskId(taskId)) {
      this.applyImpulse(
        {
          angleY: -0.08 * Math.max(0.3, Math.min(1, intensity)),
          bodyX: 0.08 * (Math.random() > 0.5 ? 1 : -1),
          durationMs: 360,
        },
        now,
      );
      if (emotion === "happy" || emotion === "excited" || emotion === "moved") {
        this.mood.boost(0.05 * intensity, 0.05 * intensity, now);
      }
      return;
    }

    this.activeCue = null;
    this.currentTaskId = taskId;
    this.currentPlan = plan;
    this.currentEmotion = emotion;
    this.currentIntensity = intensity;
    this.demoActive = taskId.startsWith("demo-");
    this.planStartMs = now;
    this.planDurationMs = STATIC_PLAN_DURATION_MS;
    this.firedBeats.clear();
    this.gestures.startPlan(taskId, this.planStartMs);
    const effectiveSettingsIntensity = this.demoActive
      ? Math.max(0.9, this.settings.intensity)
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
    this.lastSpeechState = input.speech;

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
      ? Math.max(0.9, this.settings.intensity)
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
        prosodyValues.headPitch = Math.sin(t * 3.2) * 0.045 * energyScale - mouthEnergy * 0.035;
        prosodyValues.headRoll = Math.sin(t * 2.1 + 0.7) * 0.08 * energyScale;
        prosodyValues.headYaw = Math.sin(t * 1.4) * 0.06 * energyScale;
        prosodyValues.earL = Math.sin(t * 4.4) * 0.16 * energyScale + mouthEnergy * 0.14;
        prosodyValues.earR = Math.sin(t * 4.4 + 0.4) * 0.16 * energyScale + mouthEnergy * 0.14;
      } else if (input.speech === "singing") {
        const t = input.nowMs / 1000;
        const swayScale = Math.max(0.45, this.settings.intensity);
        prosodyValues.headRoll = Math.sin(t * 2.6) * 0.24 * swayScale;
        prosodyValues.bodyRoll = Math.sin(t * 2.6 - 0.35) * 0.2 * swayScale;
        prosodyValues.headPitch = Math.cos(t * 5.2) * 0.09 * swayScale;
        prosodyValues.earL = Math.sin(t * 2.6 + 0.5) * 0.32 * swayScale;
        prosodyValues.earR = Math.sin(t * 2.6 - 0.5) * 0.32 * swayScale;
      }
    }

    // 3. 待机生命感（主动说话/表演/打瞌睡时按比例缩减自发微动作）
    const sleepyFactor = Math.max(0, Math.min(1, input.sleepyFactor ?? 0));
    const beatLevel = Math.max(0, Math.min(1, input.beatLevel ?? 0));
    const earsEnabled = this.settings.channels.ears !== false;
    const baseIdleActivityScale = input.speech !== "idle" || this.currentPlan !== null ? 0.25 : 1;
    const idleActivityScale = baseIdleActivityScale * (1 - sleepyFactor * 0.65);
    const idleValues = this.settings.idleLifeEnabled
      ? this.idle.sample(input.nowMs, {
          blink: this.settings.channels.blink,
          gaze: this.settings.channels.gaze,
          breath: this.settings.channels.breath,
          head: this.settings.channels.head,
          body: this.settings.channels.body,
          brows: this.settings.channels.brows,
          mouthForm: this.settings.channels.mouthForm,
          ears: earsEnabled,
          activityScale: idleActivityScale,
        })
      : ({} as ChannelValues);

    // 3.5 瞬时物理受击/投喂阻尼、音频节拍点头与困倦垂眼通道
    const impulseValues: ChannelValues = {};
    if (this.activeImpulse) {
      const imp = this.activeImpulse;
      const elapsed = Math.max(0, input.nowMs - imp.startedAt);
      const activeMotion = elapsed < imp.durationMs;
      const activeClose = input.nowMs < imp.eyeCloseUntilMs;
      const activeChew = input.nowMs < imp.chewUntilMs;
      if (activeMotion) {
        const u = elapsed / imp.durationMs;
        const env = Math.exp(-3.8 * u) * Math.sin(Math.min(1, u * 4.5) * Math.PI * 0.5 + (1 - Math.min(1, u * 4.5)) * 0);
        const wave = Math.sin(u * Math.PI) * Math.exp(-2.4 * u);
        impulseValues.headYaw = imp.angleX * wave * 0.9;
        impulseValues.headPitch = imp.angleY * wave * 0.85;
        impulseValues.headRoll = imp.angleX * wave * 0.55;
        impulseValues.bodyYaw = imp.bodyX * wave * 0.65;
        impulseValues.bodyRoll = imp.bodyX * env * 0.45;
      }
      if (activeClose) {
        impulseValues.eyeOpenL = -0.95;
        impulseValues.eyeOpenR = -0.95;
      }
      if (activeChew) {
        const chewWave = 0.5 + 0.5 * Math.sin((input.nowMs / 1000) * 18);
        impulseValues.mouthForm = 0.35 * chewWave;
        impulseValues.headPitch = (impulseValues.headPitch ?? 0) + 0.08 * chewWave;
      }
      if (!activeMotion && !activeClose && !activeChew) {
        this.activeImpulse = null;
      }
    }

    const beatValues: ChannelValues = {};
    if (beatLevel > 0.02) {
      const t = input.nowMs / 1000;
      const weight = (input.speech !== "idle" ? 0.45 : 1) * (1 - sleepyFactor * 0.6);
      beatValues.headPitch = Math.sin(t * 7.2) * 0.14 * beatLevel * weight - beatLevel * 0.08 * weight;
      beatValues.bodyRoll = Math.sin(t * 3.6) * 0.12 * beatLevel * weight;
      beatValues.earL = beatLevel * 0.28 * weight;
      beatValues.earR = beatLevel * 0.28 * weight;
    }

    const sleepyValues: ChannelValues = {};
    const vStatus: VitalityStatus =
      input.vitalityStatus ?? (sleepyFactor > 0.02 ? "sleepy" : "normal");
    const vScale = Math.max(
      sleepyFactor,
      Math.min(1, Math.max(0, input.vitalityIntensity ?? (vStatus === "normal" ? 0 : 0.85))),
    );
    const tVit = input.nowMs / 1000;
    if (vStatus === "sleepy" || (vStatus === "normal" && sleepyFactor > 0.02)) {
      const s = sleepyFactor > 0.02 ? sleepyFactor : vScale;
      sleepyValues.eyeOpenL = -0.58 * s;
      sleepyValues.eyeOpenR = -0.58 * s;
      sleepyValues.headPitch = -0.22 * s + Math.sin(tVit * 0.9) * 0.05 * s;
    } else if (vStatus === "awakened" && vScale > 0.02) {
      sleepyValues.headPitch = 0.16 * vScale + Math.sin(tVit * 2.1) * 0.05 * vScale;
      sleepyValues.browY_L = 0.25 * vScale;
      sleepyValues.browY_R = 0.25 * vScale;
      sleepyValues.mouthForm = 0.36 * vScale;
      sleepyValues.earL = 0.4 * vScale;
      sleepyValues.earR = 0.4 * vScale;
    } else if (vStatus === "hyper" && vScale > 0.02) {
      sleepyValues.headPitch = Math.sin(tVit * 5.8) * 0.22 * vScale + 0.1 * vScale;
      sleepyValues.bodyRoll = Math.sin(tVit * 2.9) * 0.16 * vScale;
      sleepyValues.earL = 0.45 * vScale + Math.sin(tVit * 6.4) * 0.22 * vScale;
      sleepyValues.earR = 0.45 * vScale + Math.sin(tVit * 6.4 + 0.3) * 0.22 * vScale;
      sleepyValues.mouthForm = 0.38 * vScale;
      sleepyValues.browY_L = 0.25 * vScale;
      sleepyValues.browY_R = 0.25 * vScale;
    } else if (vStatus === "shy" && vScale > 0.02) {
      sleepyValues.headPitch = -0.24 * vScale;
      sleepyValues.headYaw = -0.28 * vScale + Math.sin(tVit * 1.1) * 0.06 * vScale;
      sleepyValues.headRoll = 0.16 * vScale;
      sleepyValues.gazeX = -0.52 * vScale;
      sleepyValues.gazeY = -0.32 * vScale;
      sleepyValues.earL = -0.34 * vScale;
      sleepyValues.earR = -0.34 * vScale;
      sleepyValues.mouthForm = -0.18 * vScale;
    } else if (vStatus === "pout" && vScale > 0.02) {
      sleepyValues.headYaw = 0.34 * vScale;
      sleepyValues.headRoll = -0.18 * vScale;
      sleepyValues.browY_L = -0.3 * vScale;
      sleepyValues.browY_R = -0.3 * vScale;
      sleepyValues.browAngle_L = -0.48 * vScale;
      sleepyValues.browAngle_R = -0.48 * vScale;
      sleepyValues.mouthForm = -0.48 * vScale;
      sleepyValues.earL = -0.28 * vScale;
      sleepyValues.earR = -0.28 * vScale;
    } else if (vStatus === "hungry" && vScale > 0.02) {
      sleepyValues.headPitch = 0.24 * vScale + Math.sin(tVit * 2.8) * 0.1 * vScale;
      sleepyValues.headRoll = Math.sin(tVit * 1.9) * 0.18 * vScale;
      sleepyValues.browY_L = 0.34 * vScale;
      sleepyValues.browY_R = 0.34 * vScale;
      sleepyValues.earL = 0.3 * vScale + Math.sin(tVit * 3.2) * 0.18 * vScale;
      sleepyValues.earR = 0.3 * vScale + Math.sin(tVit * 3.2) * 0.18 * vScale;
      sleepyValues.mouthForm = -0.26 * vScale;
    } else if (vStatus === "dizzy" && vScale > 0.02) {
      sleepyValues.headYaw = Math.cos(tVit * 4.2) * 0.48 * vScale;
      sleepyValues.headRoll = Math.sin(tVit * 4.2) * 0.38 * vScale;
      sleepyValues.headPitch = Math.sin(tVit * 2.1) * 0.2 * vScale;
      sleepyValues.eyeOpenL = -0.45 * vScale;
      sleepyValues.eyeOpenR = -0.45 * vScale;
      sleepyValues.gazeX = Math.sin(tVit * 5.0) * 0.75 * vScale;
    } else if (vStatus === "cozy" && vScale > 0.02) {
      sleepyValues.headRoll = Math.sin(tVit * 0.95) * 0.2 * vScale;
      sleepyValues.bodyRoll = Math.sin(tVit * 0.95 - 0.3) * 0.16 * vScale;
      sleepyValues.eyeOpenL = -0.48 * vScale;
      sleepyValues.eyeOpenR = -0.48 * vScale;
      sleepyValues.mouthForm = 0.5 * vScale;
    } else if (vStatus === "proud" && vScale > 0.02) {
      sleepyValues.headPitch = 0.34 * vScale;
      sleepyValues.headRoll = -0.16 * vScale;
      sleepyValues.browY_L = 0.44 * vScale;
      sleepyValues.browY_R = 0.26 * vScale;
      sleepyValues.mouthForm = 0.56 * vScale;
      sleepyValues.earL = 0.42 * vScale;
      sleepyValues.earR = 0.42 * vScale;
    } else if (vStatus === "focused" && vScale > 0.02) {
      sleepyValues.headPitch = -0.18 * vScale;
      sleepyValues.browY_L = -0.2 * vScale;
      sleepyValues.browY_R = -0.2 * vScale;
      sleepyValues.earL = 0.36 * vScale;
      sleepyValues.earR = 0.36 * vScale;
      sleepyValues.gazeX = 0;
      sleepyValues.gazeY = 0.22 * vScale;
    }

    // 惊讶高强度时暂时抑制自动闭眼眨眼，避免违和
    if (this.currentEmotion === "surprised" && intensity > 0.35) {
      idleValues.eyeOpenL = 0;
      idleValues.eyeOpenR = 0;
    }

    // 4. 注视目标（支持「眼神跟随」插件 + 生成前思考/倾听线索）
    const cueActive = this.activeCue !== null;
    const gazeFollow = input.gazeFollow ?? null;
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
      const hasImpulse = impulseValues[channel] !== undefined;
      const hasBeat = beatValues[channel] !== undefined;
      const hasSleepy = sleepyValues[channel] !== undefined;
      const hasMouthForm =
        channel === "mouthForm" && input.speech !== "idle" && input.mouthForm !== undefined;
      const hasGaze =
        actingEnabled &&
        (channel === "gazeX" || channel === "gazeY") &&
        (this.currentPlan !== null || cueActive);
      const hasGazeFollow =
        gazeFollow !== null &&
        (channel === "gazeX" ||
          channel === "gazeY" ||
          ((channel === "headYaw" || channel === "headPitch" || channel === "headRoll") &&
            gazeFollow.headStrength > 0.001) ||
          ((channel === "earL" || channel === "earR") && gazeFollow.earStrength > 0.001));
      if (
        !planActive &&
        !hasGesture &&
        !hasIdle &&
        !hasGaze &&
        !hasGazeFollow &&
        !hasProsody &&
        !hasImpulse &&
        !hasBeat &&
        !hasSleepy &&
        !hasMouthForm
      ) {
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
      const impulseDelta = impulseValues[channel] ?? 0;
      const beatDelta = beatValues[channel] ?? 0;
      const sleepyDelta = sleepyValues[channel] ?? 0;
      const moodDelta = moodBase[channel] ?? 0;

      let value = base * intensity + moodDelta + idle + prosody + impulseDelta + beatDelta + sleepyDelta;
      if (channel === "gazeX" || channel === "gazeY") {
        const gazeWeight = this.currentPlan ? intensity : cueActive ? 0.5 : 0;
        const gazeBase = gazeTarget[channel] * gazeWeight;
        if (gazeFollow) {
          const axis = channel === "gazeX" ? gazeFollow.x : gazeFollow.y;
          const mouseGaze = Math.max(-1, Math.min(1, axis * gazeFollow.eyeStrength));
          const hasExplicitPlanGaze =
            (this.currentPlan !== null && this.currentPlan.gaze !== "audience") || cueActive;
          value = Math.max(
            -1,
            Math.min(
              1,
              (hasExplicitPlanGaze ? mouseGaze * 0.65 + gazeBase * 0.35 : mouseGaze) +
                gesture +
                sleepyDelta,
            ),
          );
        } else {
          value = Math.max(-1, Math.min(1, gazeBase + idle + gesture + sleepyDelta));
        }
      } else if (channel === "mouthForm" && input.speech !== "idle" && input.mouthForm !== undefined) {
        value = value + gesture + input.mouthForm * 0.45;
      } else {
        value = value + gesture;
      }

      if (gazeFollow) {
        if (channel === "headYaw") value += gazeFollow.x * 0.42 * gazeFollow.headStrength;
        else if (channel === "headPitch") value += gazeFollow.y * 0.34 * gazeFollow.headStrength;
        else if (channel === "headRoll") value += gazeFollow.x * 0.14 * gazeFollow.headStrength;
        else if (channel === "earL") {
          value += (-gazeFollow.x * 0.24 + gazeFollow.y * 0.18) * gazeFollow.earStrength;
        } else if (channel === "earR") {
          value += (gazeFollow.x * 0.24 + gazeFollow.y * 0.18) * gazeFollow.earStrength;
        }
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

      if (binding.extraBindings?.length) {
        for (const extra of binding.extraBindings) {
          const segBinding = {
            parameterId: extra.parameterId,
            min: extra.min,
            max: extra.max,
            defaultValue: extra.defaultValue,
            scale: binding.scale,
            mode: binding.mode,
          };
          const segRaw =
            binding.mode === "additive"
              ? readParameter(this.model, extra.parameterId) +
                toModelOffset(segBinding, next * extra.weight)
              : denormalize(segBinding, next * extra.weight);
          const segTarget = Math.min(extra.max, Math.max(extra.min, segRaw));
          this.model.setParameterRaw(extra.parameterId, segTarget);
        }
      }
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
    this.activeImpulse = null;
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
      earL: "ears",
      earR: "ears",
      breath: "breath",
    };
    const key = map[channel];
    if (!key) return false;
    return this.settings.channels[key] !== false;
  }
}

export function defaultSettings(): ActingSettings {
  return {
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
}
