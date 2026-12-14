import {
  FLAME_PRESETS,
  normalizeFlameConfig,
  type FlameEffectConfig,
  type FlamePresetId,
} from "./types";

/**
 * 人物火焰运行时叠加与能量耦合控制器：
 * 1. flame_burst 限时爆发：临时覆盖火焰配色/强度/锐度（或完整火焰配置），即使未常驻挂火焰图层也可唤醒临时火焰；
 * 2. goal-bar 充能与节拍耦合：开启 coupleFlame 后实时按充能比例动态调节火焰规模与狂热速度。
 */

export interface FlameBurstPayload {
  preset?: Exclude<FlamePresetId, "custom">;
  intensity?: number;
  sharpness?: number;
  durationMs?: number;
  /** 完整火焰配置覆盖（如全民充能条插件的狂热火焰编辑器），提供后按其全部参数渲染，不再强制拉高边缘贴光 */
  config?: Partial<FlameEffectConfig>;
  /** 爆发不透明度 0..1（缺省 1） */
  opacity?: number;
  /** 为 true 时立即终止当前爆发火焰 */
  clear?: boolean;
}

export interface FlameStatePayload {
  energyRatio: number;
  feverActive: boolean;
  coupleFlame: boolean;
  beatPulse?: number;
  /** 充能联动火焰基础配置（未提供时沿用已有配置或调用方兜底默认） */
  config?: Partial<FlameEffectConfig> | null;
  /** 充能联动火焰不透明度 0..1 */
  opacity?: number;
}

interface ActiveFlameBurst {
  preset: Exclude<FlamePresetId, "custom">;
  intensity: number;
  sharpness: number;
  config?: FlameEffectConfig;
  opacity: number;
  startedAt: number;
  durationMs: number;
  fadeOutMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class FlameOverrideController {
  private burst: ActiveFlameBurst | null = null;
  private state: FlameStatePayload = {
    energyRatio: 0,
    feverActive: false,
    coupleFlame: false,
    beatPulse: 0,
  };
  private coupledConfig: FlameEffectConfig | null = null;
  private coupledOpacity = 1;

  clearBurst(): void {
    this.burst = null;
  }

  triggerBurst(payload: FlameBurstPayload, now = nowMs()): void {
    if (payload.clear === true) {
      this.clearBurst();
      return;
    }
    const presetName = payload.preset && FLAME_PRESETS.some((item) => item.id === payload.preset)
      ? payload.preset
      : "fire";
    const config =
      payload.config && typeof payload.config === "object"
        ? normalizeFlameConfig(payload.config)
        : undefined;
    const rawIntensity = Number(payload.intensity ?? config?.intensity ?? 1.65);
    const intensity = clamp(Number.isFinite(rawIntensity) ? rawIntensity : 1.65, 0.2, 2.0);
    const rawSharpness = Number(payload.sharpness ?? config?.sharpness ?? 0.88);
    const sharpness = clamp(Number.isFinite(rawSharpness) ? rawSharpness : 0.88, 0.2, 1.0);
    const rawDuration = Number(payload.durationMs ?? 5000);
    const durationMs = clamp(Number.isFinite(rawDuration) ? rawDuration : 5000, 500, 180000);
    const rawOpacity = Number(payload.opacity);
    const opacity =
      payload.opacity !== undefined && Number.isFinite(rawOpacity) ? clamp(rawOpacity, 0, 1) : 1;
    const fadeOutMs = Math.min(450, Math.round(durationMs * 0.25));
    this.burst = {
      preset: presetName,
      intensity,
      sharpness,
      config,
      opacity,
      startedAt: now,
      durationMs,
      fadeOutMs,
    };
  }

  updateState(patch: Partial<FlameStatePayload>): void {
    this.state = {
      energyRatio: clamp(patch.energyRatio ?? this.state.energyRatio, 0, 1),
      feverActive: patch.feverActive ?? this.state.feverActive,
      coupleFlame: patch.coupleFlame ?? this.state.coupleFlame,
      beatPulse: clamp(patch.beatPulse ?? this.state.beatPulse ?? 0, 0, 1),
    };
    if (patch.config !== undefined) {
      this.coupledConfig =
        patch.config && typeof patch.config === "object"
          ? normalizeFlameConfig(patch.config)
          : null;
    }
    if (patch.opacity !== undefined) {
      const rawOpacity = Number(patch.opacity);
      this.coupledOpacity = Number.isFinite(rawOpacity) ? clamp(rawOpacity, 0, 1) : 1;
    }
  }

  getCoupledBaseConfig(fallback: FlameEffectConfig): FlameEffectConfig {
    return this.coupledConfig ? { ...this.coupledConfig } : fallback;
  }

  isBurstActive(now = nowMs()): boolean {
    if (!this.burst) return false;
    if (now - this.burst.startedAt >= this.burst.durationMs) {
      this.burst = null;
      return false;
    }
    return true;
  }

  resolveConfig(base: FlameEffectConfig, now = nowMs()): FlameEffectConfig {
    if (this.isBurstActive(now) && this.burst) {
      if (this.burst.config) {
        return { ...this.burst.config };
      }
      const preset = FLAME_PRESETS.find((item) => item.id === this.burst!.preset) ?? FLAME_PRESETS[1];
      return {
        ...base,
        preset: preset.id,
        primaryColor: preset.primaryColor,
        outerColor: preset.outerColor,
        coreColor: preset.coreColor,
        intensity: this.burst.intensity,
        sharpness: this.burst.sharpness,
        rimGlow: clamp(Math.min(base.rimGlow, 0.45), 0, 1.5),
        embers: Math.max(base.embers, 0.75),
        speed: this.state.feverActive ? clamp(base.speed * 1.25, 0.3, 2.5) : base.speed,
      };
    }

    if (!this.state.coupleFlame) {
      return base;
    }

    const energy = clamp(this.state.energyRatio, 0, 1);
    const beat = clamp(this.state.beatPulse ?? 0, 0, 1);
    const feverBoost = this.state.feverActive ? 0.2 : 0;
    const round2 = (v: number) => Math.round(v * 100) / 100;
    return {
      ...base,
      intensity: round2(clamp(base.intensity * (0.28 + 1.22 * energy + feverBoost + beat * 0.25), 0.2, 2.0)),
      flameHeight: round2(clamp(base.flameHeight * (0.55 + 0.75 * energy + (this.state.feverActive ? 0.12 : 0)), 0.2, 2.5)),
      spread: round2(clamp(base.spread * (0.65 + 0.55 * energy + (this.state.feverActive ? 0.1 : 0)), 0.2, 2.5)),
      speed: round2(clamp(base.speed * (0.75 + 0.6 * energy + (this.state.feverActive ? 0.25 : 0)), 0.3, 2.5)),
      embers: round2(clamp(base.embers * (0.2 + 1.1 * energy + (this.state.feverActive ? 0.25 : 0)), 0, 1.5)),
    };
  }

  /** 当场景无常驻火焰图层时，根据充能进度平滑唤醒背景火焰透明度（0% 关闭，随进度渐变增强至狂热） */
  resolveCoupledAmbientOpacity(): number {
    if (!this.state.coupleFlame || this.state.energyRatio <= 0.04) return 0;
    const energy = clamp(this.state.energyRatio, 0, 1);
    return clamp((0.18 + 0.74 * energy) * this.coupledOpacity, 0, 0.92);
  }

  resolveOpacity(baseOpacity: number, hasBaseDecor: boolean, now = nowMs()): number {
    if (this.isBurstActive(now) && this.burst) {
      const elapsed = Math.max(0, now - this.burst.startedAt);
      const remaining = Math.max(0, this.burst.durationMs - elapsed);
      const fadeIn = Math.min(1, elapsed / 120);
      const fadeOut = remaining < this.burst.fadeOutMs
        ? Math.max(0, remaining / Math.max(1, this.burst.fadeOutMs))
        : 1;
      const burstOpacity = clamp(Math.min(fadeIn, fadeOut) * this.burst.opacity, 0, 1);
      return hasBaseDecor ? Math.max(clamp(baseOpacity, 0, 1), burstOpacity) : burstOpacity;
    }
    if (!hasBaseDecor) return 0;
    const baseClamped = clamp(baseOpacity, 0, 1);
    if (!this.state.coupleFlame) return baseClamped;
    const energy = clamp(this.state.energyRatio, 0, 1);
    const scale = this.state.feverActive ? 1.0 : 0.22 + 0.78 * energy;
    return clamp(baseClamped * scale, 0, 1);
  }

  reset(): void {
    this.burst = null;
    this.state = {
      energyRatio: 0,
      feverActive: false,
      coupleFlame: false,
      beatPulse: 0,
    };
    this.coupledConfig = null;
    this.coupledOpacity = 1;
  }
}
