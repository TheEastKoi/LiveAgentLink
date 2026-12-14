import type { VRM } from "@pixiv/three-vrm";
import type { Object3D, PerspectiveCamera } from "three";

import { SessionMood } from "../../acting/mood";
import type { ActingCueKind, ActingImpulseInput, ActingPlan, ActingSettings } from "../../acting/types";

export type VrmEmotionKey = "happy" | "angry" | "sad" | "relaxed" | "surprised";
export type VrmVisemeKey = "aa" | "ih" | "ou" | "ee" | "oh";

const VRM_EMOTIONS: VrmEmotionKey[] = ["happy", "angry", "sad", "relaxed", "surprised"];
const VRM_VISEMES: VrmVisemeKey[] = ["aa", "ih", "ou", "ee", "oh"];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

/** 语义情绪 → VRM 1.0 预设表情权重映射（0~1） */
export function mapEmotionToVrmWeights(
  emotion: string,
  intensity = 0.6,
): Record<VrmEmotionKey, number> {
  const s = clamp01(intensity);
  const w: Record<VrmEmotionKey, number> = {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
  };
  switch (emotion) {
    case "happy":
      w.happy = 0.85 * s;
      break;
    case "excited":
      w.happy = 0.95 * s;
      w.surprised = 0.25 * s;
      break;
    case "gentle":
      w.relaxed = 0.7 * s;
      w.happy = 0.35 * s;
      break;
    case "moved":
      w.happy = 0.45 * s;
      w.relaxed = 0.45 * s;
      break;
    case "calm":
      w.relaxed = 0.65 * s;
      break;
    case "surprised":
      w.surprised = 0.95 * s;
      break;
    case "shy":
      w.happy = 0.45 * s;
      w.relaxed = 0.5 * s;
      break;
    case "pout":
      w.angry = 0.55 * s;
      w.sad = 0.2 * s;
      break;
    case "apologetic":
      w.sad = 0.55 * s;
      w.relaxed = 0.25 * s;
      break;
    case "curious":
      w.surprised = 0.35 * s;
      w.happy = 0.25 * s;
      break;
    case "neutral":
    default:
      break;
  }
  return w;
}

/** 实时音量与元音嘴型 → VRM 五元音混音权重（aa/ih/ou/ee/oh） */
export function mapMouthToVisemes(open: number, form = 0): Record<VrmVisemeKey, number> {
  const amp = clamp01(open);
  const f = Math.min(1, Math.max(-1, Number.isFinite(form) ? form : 0));
  if (amp < 0.01) {
    return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  }
  if (f < -0.15) {
    const round = Math.min(1, (-f - 0.15) / 0.85);
    return {
      aa: amp * (0.45 - round * 0.2),
      ih: 0,
      ou: amp * (0.45 * round),
      ee: 0,
      oh: amp * (0.55 * round + 0.15),
    };
  }
  if (f > 0.15) {
    const spread = Math.min(1, (f - 0.15) / 0.85);
    return {
      aa: amp * (0.6 - spread * 0.22),
      ih: amp * (0.45 * spread),
      ou: 0,
      ee: amp * (0.55 * spread),
      oh: 0,
    };
  }
  return {
    aa: amp * 0.88,
    ih: amp * 0.08,
    ou: 0,
    ee: amp * 0.08,
    oh: amp * 0.18,
  };
}

/** Live3D 拟人表演控制器：眨眼、呼吸、视线跟随、表情融合与多音素口型 */
export class Live3DActingBridge {
  private mood = new SessionMood();
  private enabled = false;
  private idleLifeEnabled = true;
  private settingsIntensity = 0.6;

  private emotion = "neutral";
  private emotionIntensity = 0;
  private emotionUntilMs = 0;
  private activeCue: { kind: ActingCueKind; untilMs: number } | null = null;
  private activePlan: ActingPlan | null = null;
  private activeImpulse: { angleX: number; angleY: number; bodyX: number; startedAt: number; durationMs: number } | null = null;
  private beatLevel = 0;
  private sleepyFactor = 0;

  private mouthOpenTarget = 0;
  private mouthFormTarget = 0;
  private mouthAtMs = 0;
  private mouthOpenSmoothed = 0;
  private mouthFormSmoothed = 0;

  private blinkStartMs = -1000;
  private blinkDurationMs = 140;
  private nextBlinkMs = 0;
  private inBlink = false;

  private saccadeTargetX = 0;
  private saccadeTargetY = 0;
  private saccadeX = 0;
  private saccadeY = 0;
  private nextSaccadeMs = 0;

  private exprSmoothed: Record<VrmEmotionKey, number> = {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
  };

  updateSettings(settings: ActingSettings): void {
    this.enabled = settings.enabled;
    this.idleLifeEnabled = settings.idleLifeEnabled;
    this.settingsIntensity = clamp01(settings.intensity);
  }

  setMouth(open: number, form = 0, nowMs = performance.now()): void {
    this.mouthOpenTarget = clamp01(open);
    this.mouthFormTarget = Math.min(1, Math.max(-1, Number.isFinite(form) ? form : 0));
    this.mouthAtMs = nowMs;
  }

  applyCue(kind: ActingCueKind, durationMs = 2400, nowMs = performance.now()): void {
    this.activeCue = { kind, untilMs: nowMs + Math.max(400, durationMs) };
  }

  applyPlan(
    plan: ActingPlan | null,
    emotion: string,
    intensity = 0.6,
    durationMs = 4500,
    nowMs = performance.now(),
  ): void {
    this.activeCue = null;
    this.activePlan = plan;
    this.emotion = emotion || "neutral";
    this.emotionIntensity = clamp01(intensity);
    this.emotionUntilMs = nowMs + Math.max(1500, durationMs);
    if (emotion === "happy" || emotion === "excited" || emotion === "moved") {
      this.mood.boost(0.08 * this.emotionIntensity, 0.08 * this.emotionIntensity, nowMs);
    }
  }

  boostMood(energyDelta: number, valenceDelta = 0, nowMs = performance.now()): void {
    this.mood.boost(energyDelta, valenceDelta, nowMs);
  }

  applyImpulse(impulse: ActingImpulseInput, nowMs = performance.now()): void {
    const clampAxis = (v: number | undefined) => Math.max(-1, Math.min(1, Number.isFinite(v) ? Number(v) : 0));
    this.activeImpulse = {
      angleX: clampAxis(impulse.angleX),
      angleY: clampAxis(impulse.angleY),
      bodyX: clampAxis(impulse.bodyX),
      startedAt: nowMs,
      durationMs: Math.max(220, Math.min(2000, impulse.durationMs ?? 560)),
    };
  }

  setBeatLevel(level: number): void {
    this.beatLevel = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  }

  setSleepyFactor(factor: number): void {
    this.sleepyFactor = Math.max(0, Math.min(1, Number.isFinite(factor) ? factor : 0));
  }

  reset(): void {
    this.emotion = "neutral";
    this.emotionIntensity = 0;
    this.emotionUntilMs = 0;
    this.activeCue = null;
    this.activePlan = null;
    this.activeImpulse = null;
    this.beatLevel = 0;
    this.sleepyFactor = 0;
    this.mouthOpenTarget = 0;
    this.mouthOpenSmoothed = 0;
    this.mouthFormTarget = 0;
    this.mouthFormSmoothed = 0;
    for (const key of VRM_EMOTIONS) this.exprSmoothed[key] = 0;
    this.mood.reset();
  }

  applyFrame(
    vrm: VRM | null,
    camera: PerspectiveCamera | null,
    lookTargetObject: Object3D | null,
    deltaSec: number,
    nowMs: number,
  ): void {
    if (!vrm) return;
    if (this.activeCue && nowMs >= this.activeCue.untilMs) {
      this.activeCue = null;
    }
    if (this.emotionIntensity > 0 && nowMs >= this.emotionUntilMs) {
      this.emotionIntensity = Math.max(0, this.emotionIntensity - deltaSec * 0.55);
      if (this.emotionIntensity <= 0.005) {
        this.emotion = "neutral";
        this.activePlan = null;
      }
    }

    const alphaSlow = 1 - Math.exp(-deltaSec / 0.18);
    const alphaFast = 1 - Math.exp(-deltaSec / 0.06);

    // 1. 口型（五元音权重融合）
    const activeMouth = nowMs - this.mouthAtMs <= 260 ? this.mouthOpenTarget : 0;
    const ease = activeMouth > this.mouthOpenSmoothed ? 0.55 : 0.22;
    this.mouthOpenSmoothed += (activeMouth - this.mouthOpenSmoothed) * ease;
    if (this.mouthOpenSmoothed < 0.005) this.mouthOpenSmoothed = 0;
    this.mouthFormSmoothed += (this.mouthFormTarget - this.mouthFormSmoothed) * 0.35;
    const visemes = mapMouthToVisemes(this.mouthOpenSmoothed, this.mouthFormSmoothed);
    if (vrm.expressionManager) {
      for (const viseme of VRM_VISEMES) {
        vrm.expressionManager.setValue(viseme, visemes[viseme]);
      }
    }

    // 2. 情绪与场内氛围表情
    const moodSample = this.mood.sample(nowMs);
    const targetEmotionWeights = this.enabled
      ? mapEmotionToVrmWeights(this.emotion, this.emotionIntensity * this.settingsIntensity)
      : { happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0 };
    if (this.enabled && moodSample.smileBias > 0.02) {
      targetEmotionWeights.happy = Math.max(targetEmotionWeights.happy, moodSample.smileBias * 0.7);
    }
    if (vrm.expressionManager) {
      for (const key of VRM_EMOTIONS) {
        this.exprSmoothed[key] += (targetEmotionWeights[key] - this.exprSmoothed[key]) * alphaSlow;
        if (this.exprSmoothed[key] < 0.002) this.exprSmoothed[key] = 0;
        vrm.expressionManager.setValue(key, this.exprSmoothed[key]);
      }

      // 3. 自动眨眼（惊讶表情时抑制闭眼；困倦时眼皮半垂）
      const rawBlink = this.idleLifeEnabled && targetEmotionWeights.surprised < 0.35
        ? this.sampleBlink(nowMs)
        : 0;
      const blinkValue = Math.min(1, Math.max(rawBlink, this.sleepyFactor * 0.58));
      vrm.expressionManager.setValue("blink", blinkValue);
    }

    // 4. 呼吸与微姿态（胸部/脊椎/头部叠加微调；动作剪辑混合后叠乘）
    if (this.idleLifeEnabled || this.activeCue) {
      const t = nowMs / 1000;
      const chest = vrm.humanoid?.getNormalizedBoneNode("upperChest")
        ?? vrm.humanoid?.getNormalizedBoneNode("chest")
        ?? vrm.humanoid?.getNormalizedBoneNode("spine");
      if (chest) {
        const breath = Math.sin(t * 1.45) * (0.015 + moodSample.energy * 0.01);
        chest.rotation.x += breath;
      }
      const head = vrm.humanoid?.getNormalizedBoneNode("head");
      if (head) {
        let cuePitch = 0;
        let cueYaw = 0;
        let cueRoll = 0;
        if (this.activeCue?.kind === "thinking") {
          cueYaw = -0.08;
          cuePitch = -0.05;
          cueRoll = 0.06;
        } else if (this.activeCue?.kind === "listening") {
          cuePitch = 0.05;
          cueRoll = 0.04;
        } else if (this.mouthOpenSmoothed > 0.08) {
          cuePitch = Math.sin(t * 5.0) * 0.025 * this.mouthOpenSmoothed;
        }
        if (this.activeImpulse) {
          const elapsed = Math.max(0, nowMs - this.activeImpulse.startedAt);
          if (elapsed < this.activeImpulse.durationMs) {
            const u = elapsed / this.activeImpulse.durationMs;
            const wave = Math.sin(u * Math.PI) * Math.exp(-2.4 * u);
            cueYaw += this.activeImpulse.angleX * wave * 0.28;
            cuePitch -= this.activeImpulse.angleY * wave * 0.24;
            cueRoll += this.activeImpulse.angleX * wave * 0.16;
          } else {
            this.activeImpulse = null;
          }
        }
        if (this.beatLevel > 0.02) {
          cuePitch += Math.sin(t * 7.2) * 0.04 * this.beatLevel;
          cueRoll += Math.sin(t * 3.6) * 0.03 * this.beatLevel;
        }
        if (this.sleepyFactor > 0.02) {
          cuePitch += 0.12 * this.sleepyFactor;
        }
        head.rotation.x += Math.sin(t * 0.55) * 0.012 + cuePitch;
        head.rotation.y += Math.sin(t * 0.37) * 0.018 + cueYaw;
        head.rotation.z += Math.cos(t * 0.43) * 0.012 + cueRoll;
      }
    }

    // 5. LookAt 视线追踪（镜头 + 扫视偏移）
    if (vrm.lookAt && camera && lookTargetObject) {
      if (this.idleLifeEnabled) {
        if (nowMs >= this.nextSaccadeMs || nowMs - this.nextSaccadeMs > 60_000) {
          this.nextSaccadeMs = nowMs + 1600 + Math.random() * 2400;
          const r = Math.random();
          if (this.activePlan?.gaze === "left") {
            this.saccadeTargetX = -0.5;
            this.saccadeTargetY = 0;
          } else if (this.activePlan?.gaze === "right") {
            this.saccadeTargetX = 0.5;
            this.saccadeTargetY = 0;
          } else if (this.activeCue?.kind === "thinking") {
            this.saccadeTargetX = -0.35;
            this.saccadeTargetY = 0.25;
          } else {
            this.saccadeTargetX = r > 0.7 ? (Math.random() - 0.5) * 0.4 : (Math.random() - 0.5) * 0.12;
            this.saccadeTargetY = (Math.random() - 0.5) * 0.12;
          }
        }
        this.saccadeX += (this.saccadeTargetX - this.saccadeX) * alphaFast;
        this.saccadeY += (this.saccadeTargetY - this.saccadeY) * alphaFast;
        lookTargetObject.position.set(
          camera.position.x + this.saccadeX,
          camera.position.y + this.saccadeY,
          camera.position.z,
        );
      } else {
        lookTargetObject.position.copy(camera.position);
      }
      vrm.lookAt.target = lookTargetObject;
    }
  }

  private sampleBlink(nowMs: number): number {
    if (!this.inBlink && (this.nextBlinkMs === 0 || nowMs - this.nextBlinkMs > 60_000)) {
      this.nextBlinkMs = nowMs + 2200 + Math.random() * 3400;
      return 0;
    }
    if (!this.inBlink && nowMs >= this.nextBlinkMs) {
      this.inBlink = true;
      this.blinkStartMs = nowMs;
      this.blinkDurationMs = 110 + Math.random() * 65;
    }
    if (this.inBlink) {
      const t = (nowMs - this.blinkStartMs) / this.blinkDurationMs;
      if (t >= 1) {
        this.inBlink = false;
        this.nextBlinkMs = nowMs + 2200 + Math.random() * 3600;
        return 0;
      }
      const phase = t < 0.35 ? t / 0.35 : (1 - t) / 0.65;
      return Math.max(0, Math.min(1, phase));
    }
    return 0;
  }
}
