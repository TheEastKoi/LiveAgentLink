import type { VitalityStatus } from "../vitality";
import {
  emotionToBubble,
  normalizePropPresetId,
  resolvePropPreset,
  type PropActivatePayload,
  type PropPresetId,
  type PropSlot,
} from "./types";

export interface ActivePropRenderItem {
  id: string;
  propId: PropPresetId;
  slot: PropSlot;
  emoji: string;
  label: string;
  opacity: number;
  scale: number;
  progress: number;
}

interface ActivePropEntry {
  id: string;
  propId: PropPresetId;
  slot: PropSlot;
  emoji: string;
  label: string;
  startedAt: number;
  durationMs: number;
}

const EMOTION_BUBBLE_COOLDOWN_MS = 3500;
const SLEEPY_REFRESH_INTERVAL_MS = 4000;

const VITALITY_STATUS_BUBBLE: Partial<Record<VitalityStatus, PropPresetId>> = {
  sleepy: "sleepy",
  awakened: "crown",
  hyper: "sparkle",
  shy: "heart",
  pout: "anger",
  hungry: "hungry",
  dizzy: "dizzy_stars",
  cozy: "cozy",
  proud: "proud",
  focused: "focused",
};

export class PropsController {
  private readonly slots = new Map<PropSlot, ActivePropEntry>();
  private seq = 0;
  private lastEmotionBubbleAt = 0;
  private sleepyActive = false;
  private lastSleepyAt = 0;
  private vitalityMoodStatus: VitalityStatus | null = null;
  private lastVitalityPropId: PropPresetId | null = null;
  private lastVitalityBubbleAt = 0;

  activate(
    payload: PropActivatePayload,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): ActivePropEntry | null {
    const preset = resolvePropPreset(normalizePropPresetId(payload.propId));
    if (payload.toggle && this.slots.get(preset.slot)?.propId === preset.id) {
      this.slots.delete(preset.slot);
      return null;
    }
    const durationMs = Math.min(300_000, Math.max(800, Number(payload.durationMs ?? preset.defaultDurationMs) || preset.defaultDurationMs));
    this.seq += 1;
    const entry: ActivePropEntry = {
      id: `prop-${this.seq}`,
      propId: preset.id,
      slot: preset.slot,
      emoji: preset.emoji,
      label: preset.label,
      startedAt: now,
      durationMs,
    };
    this.slots.set(preset.slot, entry);
    return entry;
  }

  /** 根据 AI 情绪波动自动弹出对应漫画气泡（带防刷屏冷却） */
  notifyEmotion(
    emotion: string,
    intensity = 0.6,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): PropPresetId | null {
    if (intensity < 0.45) return null;
    const bubble = emotionToBubble(emotion);
    if (!bubble) return null;
    if (now - this.lastEmotionBubbleAt < EMOTION_BUBBLE_COOLDOWN_MS) return null;
    this.lastEmotionBubbleAt = now;
    this.activate({ propId: bubble, durationMs: 3600 }, now);
    return bubble;
  }

  setSleepy(
    sleepy: boolean,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): void {
    this.sleepyActive = sleepy;
    if (sleepy && now - this.lastSleepyAt >= SLEEPY_REFRESH_INTERVAL_MS) {
      this.lastSleepyAt = now;
      this.activate({ propId: "sleepy", durationMs: 5200 }, now);
    } else if (!sleepy) {
      const currentBubble = this.slots.get("bubble");
      if (currentBubble?.propId === "sleepy") {
        this.slots.delete("bubble");
      }
    }
  }

  /** 根据活体状态同步常驻状态气泡/头饰（切换时先精确清理上一个活体状态对应的槽位，绝不串态） */
  setVitalityStatus(
    status: VitalityStatus,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): void {
    this.sleepyActive = status === "sleepy";
    const desiredProp = VITALITY_STATUS_BUBBLE[status] ?? null;

    // 切换或退出状态时，先清理上一个活体状态挂上的贴纸/气泡（跨 bubble / halo / crown 槽位均可彻底清掉）
    if (this.lastVitalityPropId && this.lastVitalityPropId !== desiredProp) {
      const prevSlot = resolvePropPreset(this.lastVitalityPropId).slot;
      if (this.slots.get(prevSlot)?.propId === this.lastVitalityPropId) {
        this.slots.delete(prevSlot);
      }
      this.lastVitalityPropId = null;
    }

    if (!desiredProp) {
      this.vitalityMoodStatus = null;
      return;
    }

    const changed = this.vitalityMoodStatus !== status;
    this.vitalityMoodStatus = status;
    this.lastVitalityPropId = desiredProp;
    if (changed || now - this.lastVitalityBubbleAt >= SLEEPY_REFRESH_INTERVAL_MS) {
      this.lastVitalityBubbleAt = now;
      if (status === "sleepy") {
        this.lastSleepyAt = now;
      }
      this.activate({ propId: desiredProp, durationMs: 5200 }, now);
    }
  }

  sample(
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): ActivePropRenderItem[] {
    if (this.vitalityMoodStatus) {
      const desiredProp = VITALITY_STATUS_BUBBLE[this.vitalityMoodStatus];
      if (desiredProp && now - this.lastVitalityBubbleAt >= SLEEPY_REFRESH_INTERVAL_MS) {
        this.lastVitalityBubbleAt = now;
        this.activate({ propId: desiredProp, durationMs: 5200 }, now);
      }
    } else if (this.sleepyActive && now - this.lastSleepyAt >= SLEEPY_REFRESH_INTERVAL_MS) {
      this.lastSleepyAt = now;
      this.activate({ propId: "sleepy", durationMs: 5200 }, now);
    }

    const out: ActivePropRenderItem[] = [];
    for (const [slot, entry] of this.slots) {
      const elapsed = Math.max(0, now - entry.startedAt);
      if (elapsed >= entry.durationMs) {
        this.slots.delete(slot);
        continue;
      }
      const progress = elapsed / entry.durationMs;
      const fadeIn = Math.min(1, elapsed / 180);
      const fadeOut = Math.min(1, (entry.durationMs - elapsed) / 360);
      const opacity = Math.max(0, Math.min(fadeIn, fadeOut));
      const pop = elapsed < 260 ? 0.75 + Math.sin((elapsed / 260) * Math.PI * 0.65) * 0.35 : 1;
      out.push({
        id: entry.id,
        propId: entry.propId,
        slot: entry.slot,
        emoji: entry.emoji,
        label: entry.label,
        opacity,
        scale: pop,
        progress,
      });
    }
    return out;
  }

  reset(): void {
    this.slots.clear();
    this.lastEmotionBubbleAt = 0;
    this.sleepyActive = false;
    this.lastSleepyAt = 0;
    this.vitalityMoodStatus = null;
    this.lastVitalityPropId = null;
    this.lastVitalityBubbleAt = 0;
  }
}
