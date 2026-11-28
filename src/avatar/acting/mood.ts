import type { ChannelValues } from "./types";

export interface MoodSample {
  energy: number;
  valence: number;
  headActivity: number;
  smileBias: number;
}

const ENERGY_HALF_LIFE_MS = 90_000;
const VALENCE_HALF_LIFE_MS = 120_000;

/**
 * 直播场内情绪累积器：礼物、连击、热烈弹幕推高房间氛围，
 * 无新刺激时按指数半衰期缓慢回落到平静状态。
 */
export class SessionMood {
  private energy = 0;
  private valence = 0;
  private updatedAtMs = 0;

  private decayTo(nowMs: number): void {
    if (this.updatedAtMs <= 0) {
      this.updatedAtMs = nowMs;
      return;
    }
    const dt = Math.max(0, nowMs - this.updatedAtMs);
    if (dt === 0) return;
    this.energy *= Math.pow(0.5, dt / ENERGY_HALF_LIFE_MS);
    this.valence *= Math.pow(0.5, dt / VALENCE_HALF_LIFE_MS);
    if (this.energy < 0.002) this.energy = 0;
    if (Math.abs(this.valence) < 0.002) this.valence = 0;
    this.updatedAtMs = nowMs;
  }

  boost(energyDelta: number, valenceDelta = 0, nowMs = performance.now()): void {
    this.decayTo(nowMs);
    this.energy = Math.min(1, Math.max(0, this.energy + energyDelta));
    this.valence = Math.min(1, Math.max(-1, this.valence + valenceDelta));
  }

  sample(nowMs = performance.now()): MoodSample {
    this.decayTo(nowMs);
    return {
      energy: this.energy,
      valence: this.valence,
      headActivity: 1 + this.energy * 0.45,
      smileBias: Math.max(-0.15, Math.min(0.25, this.valence * 0.25 + this.energy * 0.12)),
    };
  }

  baselineOffsets(nowMs = performance.now()): ChannelValues {
    const { energy, valence } = this.sample(nowMs);
    if (energy < 0.01 && Math.abs(valence) < 0.01) return {};
    return {
      mouthForm: Math.max(-0.12, Math.min(0.22, valence * 0.18 + energy * 0.08)),
      breath: energy * 0.15,
      eyeOpenL: energy * 0.06,
      eyeOpenR: energy * 0.06,
    };
  }

  reset(): void {
    this.energy = 0;
    this.valence = 0;
    this.updatedAtMs = 0;
  }
}
