import type { FlameStatePayload } from "../flame/override";
import {
  FLAME_PRESETS,
  defaultFlameConfig,
  normalizeFlameConfig,
  type FlameEffectConfig,
  type FlamePresetId,
} from "../flame/types";
import type { AvatarDecoration } from "../link";
import type { GoalRuntimeState } from "./feed";

export type GoalBarMode = "charge" | "countdown";

export function defaultGoalBarFeverFlameConfig(
  presetId: Exclude<FlamePresetId, "custom"> = "purple",
): FlameEffectConfig {
  const base = defaultFlameConfig();
  const matched = FLAME_PRESETS.find((p) => p.id === presetId) ?? FLAME_PRESETS[0];
  return {
    ...base,
    layerMode: "behind",
    preset: matched.id,
    primaryColor: matched.primaryColor,
    outerColor: matched.outerColor,
    coreColor: matched.coreColor,
    intensity: 1.25,
    sharpness: 0.68,
    rimGlow: 0,
    embers: 0.55,
    zoneTop: 0.35,
    zoneMid: 1.0,
    zoneBottom: 1.25,
  };
}

export interface GoalBarConfig {
  mode: GoalBarMode;
  title: string;
  chargeTarget: number;
  likePoints: number;
  chatPoints: number;
  giftPointMultiplier: number;
  feverDurationSec: number;
  feverFlamePreset: Exclude<FlamePresetId, "custom">;
  feverFlameEnabled: boolean;
  feverFlameConfig: FlameEffectConfig;
  feverFlameOpacity: number;
  feverDanceId: string;
  autoPlayDance: boolean;
  coupleFlame: boolean;
  countdownInitialSec: number;
  countdownMaxSec: number;
  countdownAddPerLike: number;
  countdownAddPerChat: number;
  countdownAddPerGiftUnit: number;
  expiredText: string;
}

export function defaultGoalBarConfig(): GoalBarConfig {
  return {
    mode: "charge",
    title: "全民充能觉醒",
    chargeTarget: 500,
    likePoints: 1,
    chatPoints: 3,
    giftPointMultiplier: 5,
    feverDurationSec: 60,
    feverFlamePreset: "purple",
    feverFlameEnabled: true,
    feverFlameConfig: defaultGoalBarFeverFlameConfig("purple"),
    feverFlameOpacity: 90,
    feverDanceId: "",
    autoPlayDance: true,
    coupleFlame: true,
    countdownInitialSec: 120,
    countdownMaxSec: 300,
    countdownAddPerLike: 1,
    countdownAddPerChat: 2,
    countdownAddPerGiftUnit: 8,
    expiredText: "能量耗尽啦！快点赞/送礼叫醒主播～",
  };
}

const VALID_PRESETS = new Set<string>(FLAME_PRESETS.map((p) => p.id));

function intClamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback;
}

export function normalizeGoalBarConfig(raw: Record<string, unknown> | undefined): GoalBarConfig {
  const base = defaultGoalBarConfig();
  const cfg = raw ?? {};
  const mode: GoalBarMode = cfg.mode === "countdown" ? "countdown" : "charge";
  const preset =
    typeof cfg.feverFlamePreset === "string" && VALID_PRESETS.has(cfg.feverFlamePreset)
      ? (cfg.feverFlamePreset as Exclude<FlamePresetId, "custom">)
      : base.feverFlamePreset;
  const hasFlameConfig = Boolean(cfg.feverFlameConfig && typeof cfg.feverFlameConfig === "object");
  const feverFlameConfig = hasFlameConfig
    ? normalizeFlameConfig(cfg.feverFlameConfig)
    : defaultGoalBarFeverFlameConfig(preset);
  const resolvedPreset =
    hasFlameConfig && feverFlameConfig.preset !== "custom" ? feverFlameConfig.preset : preset;
  return {
    mode,
    title: typeof cfg.title === "string" && cfg.title.trim() ? cfg.title.trim().slice(0, 24) : mode === "countdown" ? "别让我睡着" : base.title,
    chargeTarget: intClamp(cfg.chargeTarget, 10, 100000, base.chargeTarget),
    likePoints: intClamp(cfg.likePoints, 0, 100, base.likePoints),
    chatPoints: intClamp(cfg.chatPoints, 0, 100, base.chatPoints),
    giftPointMultiplier: intClamp(cfg.giftPointMultiplier, 1, 500, base.giftPointMultiplier),
    feverDurationSec: intClamp(cfg.feverDurationSec, 5, 180, base.feverDurationSec),
    feverFlamePreset: resolvedPreset,
    feverFlameEnabled: cfg.feverFlameEnabled !== false,
    feverFlameConfig,
    feverFlameOpacity: intClamp(cfg.feverFlameOpacity, 0, 100, base.feverFlameOpacity),
    feverDanceId: typeof cfg.feverDanceId === "string" ? cfg.feverDanceId.trim().slice(0, 80) : "",
    autoPlayDance: cfg.autoPlayDance !== false,
    coupleFlame: cfg.coupleFlame !== false,
    countdownInitialSec: intClamp(cfg.countdownInitialSec, 15, 3600, base.countdownInitialSec),
    countdownMaxSec: intClamp(cfg.countdownMaxSec, 30, 7200, base.countdownMaxSec),
    countdownAddPerLike: intClamp(cfg.countdownAddPerLike, 0, 30, base.countdownAddPerLike),
    countdownAddPerChat: intClamp(cfg.countdownAddPerChat, 0, 60, base.countdownAddPerChat),
    countdownAddPerGiftUnit: intClamp(cfg.countdownAddPerGiftUnit, 0, 300, base.countdownAddPerGiftUnit),
    expiredText:
      typeof cfg.expiredText === "string" && cfg.expiredText.trim()
        ? cfg.expiredText.trim().slice(0, 80)
        : base.expiredText,
  };
}

function feverFlameSignature(cfg: GoalBarConfig): string {
  return JSON.stringify({
    enabled: cfg.feverFlameEnabled,
    opacity: cfg.feverFlameOpacity,
    config: cfg.feverFlameConfig,
  });
}

export interface GoalBarCallbacks {
  onFeverStart?: (config: GoalBarConfig, state: GoalRuntimeState) => void;
  onFeverEnd?: (config: GoalBarConfig, state: GoalRuntimeState) => void;
  onFeverFlameUpdated?: (config: GoalBarConfig, remainingMs: number) => void;
  onFeverReset?: (config: GoalBarConfig) => void;
  onCountdownExpired?: (config: GoalBarConfig, state: GoalRuntimeState) => void;
  onStateChanged?: (state: GoalRuntimeState, config: GoalBarConfig) => void;
}

/**
 * 全民充能条 & 倒计时状态机（纯逻辑可测）：
 * - charge 模式：点赞(+1)/弹幕(+3)/礼物(+N×倍率) 推高能量，满 100% 自动进入限时 Fever Time；
 * - countdown 模式：每秒消耗时间，互动回血加秒，归零触发惩罚/睡着提示。
 */
export class GoalBarEngine {
  private config: GoalBarConfig = defaultGoalBarConfig();
  private callbacks: GoalBarCallbacks;
  private chargeValue = 0;
  private feverUntil = 0;
  private countdownRemainingSec = this.config.countdownInitialSec;
  private countdownLastTickAt = 0;
  private expired = false;
  private lastContributor = "";
  private lastDeltaText = "";
  private updatedAt = 0;

  constructor(callbacks: GoalBarCallbacks = {}, initialConfig?: Record<string, unknown>) {
    this.callbacks = callbacks;
    if (initialConfig) {
      this.config = normalizeGoalBarConfig(initialConfig);
      this.countdownRemainingSec = this.config.countdownInitialSec;
    }
  }

  configure(raw: Record<string, unknown> | undefined, now = Date.now()): void {
    const prev = this.config;
    const prevMode = prev.mode;
    const next = normalizeGoalBarConfig(raw);
    this.config = next;
    if (prevMode !== next.mode) {
      this.reset(now);
      return;
    }
    this.countdownRemainingSec = Math.min(next.countdownMaxSec, this.countdownRemainingSec);
    this.updatedAt = now;
    this.callbacks.onStateChanged?.(this.snapshot(now), this.config);
    if (
      this.config.mode === "charge" &&
      this.feverUntil > now &&
      feverFlameSignature(prev) !== feverFlameSignature(next)
    ) {
      this.callbacks.onFeverFlameUpdated?.(this.config, Math.max(500, this.feverUntil - now));
    }
  }

  getConfig(): GoalBarConfig {
    return this.config;
  }

  recordLike(count = 1, user = "观众", now = Date.now()): GoalRuntimeState {
    const safeCount = Math.max(1, Number.isFinite(count) ? Math.round(count) : 1);
    if (this.config.mode === "countdown") {
      return this.addCountdownSeconds(
        safeCount * this.config.countdownAddPerLike,
        user,
        `+${safeCount * this.config.countdownAddPerLike}s`,
        now,
      );
    }
    return this.addChargePoints(safeCount * this.config.likePoints, user, `+${safeCount * this.config.likePoints}`, now);
  }

  recordChat(user = "观众", now = Date.now()): GoalRuntimeState {
    if (this.config.mode === "countdown") {
      return this.addCountdownSeconds(this.config.countdownAddPerChat, user, `+${this.config.countdownAddPerChat}s`, now);
    }
    return this.addChargePoints(this.config.chatPoints, user, `+${this.config.chatPoints}`, now);
  }

  recordGift(count = 1, diamondCount = 0, user = "老板", now = Date.now()): GoalRuntimeState {
    const safeCount = Math.max(1, Number.isFinite(count) ? Math.round(count) : 1);
    const unitScore = Math.max(
      safeCount,
      Number.isFinite(diamondCount) && diamondCount > 0 ? Math.round(diamondCount) * safeCount : safeCount,
    );
    if (this.config.mode === "countdown") {
      const addSec = unitScore * this.config.countdownAddPerGiftUnit;
      return this.addCountdownSeconds(addSec, user, `+${addSec}s`, now);
    }
    const pts = unitScore * this.config.giftPointMultiplier;
    return this.addChargePoints(pts, user, `+${pts}`, now);
  }

  addManualProgress(ratioDelta: number, label = "主播充能", now = Date.now()): GoalRuntimeState {
    if (this.config.mode === "countdown") {
      const deltaSec = Math.round(this.config.countdownInitialSec * ratioDelta);
      return this.addCountdownSeconds(deltaSec, label, `${deltaSec >= 0 ? "+" : ""}${deltaSec}s`, now);
    }
    const pts = Math.round(this.config.chargeTarget * ratioDelta);
    return this.addChargePoints(pts, label, `+${pts}`, now);
  }

  triggerFeverNow(now = Date.now()): GoalRuntimeState {
    this.chargeValue = this.config.chargeTarget;
    this.lastContributor = "高能狂热";
    this.lastDeltaText = "FEVER!";
    return this.enterFever(now);
  }

  reset(now = Date.now()): GoalRuntimeState {
    const wasFever = this.feverUntil > now;
    this.chargeValue = 0;
    this.feverUntil = 0;
    this.countdownRemainingSec = this.config.countdownInitialSec;
    this.countdownLastTickAt = now;
    this.expired = false;
    this.lastContributor = "";
    this.lastDeltaText = "";
    this.updatedAt = now;
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap, this.config);
    if (wasFever) {
      this.callbacks.onFeverReset?.(this.config);
    }
    return snap;
  }

  tick(now = Date.now()): GoalRuntimeState {
    if (this.config.mode === "charge") {
      if (this.feverUntil > 0 && now >= this.feverUntil) {
        this.feverUntil = 0;
        this.chargeValue = 0;
        this.lastDeltaText = "";
        this.updatedAt = now;
        const snap = this.snapshot(now);
        this.callbacks.onFeverEnd?.(this.config, snap);
        this.callbacks.onStateChanged?.(snap, this.config);
        return snap;
      }
      return this.snapshot(now);
    }

    if (this.countdownLastTickAt === 0) {
      this.countdownLastTickAt = now;
      return this.snapshot(now);
    }
    const elapsedSec = (now - this.countdownLastTickAt) / 1000;
    if (elapsedSec >= 0.25 && !this.expired) {
      this.countdownLastTickAt = now;
      this.countdownRemainingSec = Math.max(0, this.countdownRemainingSec - elapsedSec);
      this.updatedAt = now;
      if (this.countdownRemainingSec <= 0) {
        this.countdownRemainingSec = 0;
        this.expired = true;
        const snap = this.snapshot(now);
        this.callbacks.onCountdownExpired?.(this.config, snap);
        this.callbacks.onStateChanged?.(snap, this.config);
        return snap;
      }
      this.callbacks.onStateChanged?.(this.snapshot(now), this.config);
    }
    return this.snapshot(now);
  }

  snapshot(now = Date.now()): GoalRuntimeState {
    const feverActive = this.config.mode === "charge" && this.feverUntil > now;
    const feverRemainingSec = feverActive ? Math.max(0, Math.ceil((this.feverUntil - now) / 1000)) : 0;
    const ratio =
      this.config.mode === "charge"
        ? feverActive
          ? 1
          : Math.min(1, Math.max(0, this.chargeValue / Math.max(1, this.config.chargeTarget)))
        : Math.min(
            1,
            Math.max(0, this.countdownRemainingSec / Math.max(1, this.config.countdownMaxSec)),
          );
    return {
      mode: this.config.mode,
      title: this.config.title,
      current:
        this.config.mode === "charge"
          ? Math.min(this.config.chargeTarget, this.chargeValue)
          : Math.round(this.countdownRemainingSec),
      target:
        this.config.mode === "charge" ? this.config.chargeTarget : this.config.countdownMaxSec,
      ratio,
      feverActive,
      feverRemainingSec,
      feverDurationSec: this.config.feverDurationSec,
      countdownRemainingSec: Math.ceil(this.countdownRemainingSec),
      countdownMaxSec: this.config.countdownMaxSec,
      expired: this.expired,
      lastContributor: this.lastContributor,
      lastDeltaText: this.lastDeltaText,
      updatedAt: this.updatedAt || now,
    };
  }

  private addChargePoints(points: number, user: string, deltaText: string, now: number): GoalRuntimeState {
    if (points <= 0) return this.snapshot(now);
    this.lastContributor = user;
    this.lastDeltaText = deltaText;
    this.updatedAt = now;
    if (this.feverUntil > now) {
      // 狂热期间额外互动轻微续杯（最多封顶原时长的 1.25 倍）
      this.feverUntil = Math.min(
        now + this.config.feverDurationSec * 1250,
        this.feverUntil + Math.min(2000, points * 12),
      );
      const snap = this.snapshot(now);
      this.callbacks.onStateChanged?.(snap, this.config);
      return snap;
    }
    this.chargeValue += points;
    if (this.chargeValue >= this.config.chargeTarget) {
      return this.enterFever(now);
    }
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap, this.config);
    return snap;
  }

  private enterFever(now: number): GoalRuntimeState {
    this.chargeValue = this.config.chargeTarget;
    this.feverUntil = now + this.config.feverDurationSec * 1000;
    this.updatedAt = now;
    const snap = this.snapshot(now);
    this.callbacks.onFeverStart?.(this.config, snap);
    this.callbacks.onStateChanged?.(snap, this.config);
    return snap;
  }

  private addCountdownSeconds(seconds: number, user: string, deltaText: string, now: number): GoalRuntimeState {
    if (seconds === 0) return this.snapshot(now);
    this.lastContributor = user;
    this.lastDeltaText = deltaText;
    this.countdownLastTickAt = now;
    this.countdownRemainingSec = Math.min(
      this.config.countdownMaxSec,
      Math.max(0, this.countdownRemainingSec + seconds),
    );
    if (this.countdownRemainingSec > 0) {
      this.expired = false;
    }
    this.updatedAt = now;
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap, this.config);
    return snap;
  }

  private emitChange(): void {
    this.callbacks.onStateChanged?.(this.snapshot(), this.config);
  }
}

export interface GoalBarHostHooks {
  emitFlameState: (payload: FlameStatePayload) => void;
  pushState: (state: GoalRuntimeState | null) => void;
  onFeverStart: (config: GoalBarConfig, state: GoalRuntimeState) => void;
  onFeverEnd?: (config: GoalBarConfig, state: GoalRuntimeState) => void;
  onFeverFlameUpdated?: (config: GoalBarConfig, remainingMs: number) => void;
  onFeverReset?: (config: GoalBarConfig) => void;
  onCountdownExpired: (config: GoalBarConfig, state: GoalRuntimeState) => void;
}

/**
 * 狂热期间多舞蹈轮播选择器：
 * 在狂热时段内依次切换不同舞蹈，尽量避免连续两支重复同一支舞。
 */
export class FeverDanceCycler {
  private lastDanceId = "";
  private roundStarted = false;

  reset(): void {
    this.roundStarted = false;
  }

  pickNext(danceIds: string[], preferredFirstId?: string): string {
    const unique = Array.from(new Set(danceIds.map((id) => id.trim()).filter(Boolean)));
    if (unique.length === 0) return "";

    if (!this.roundStarted) {
      this.roundStarted = true;
      const pref = (preferredFirstId ?? "").trim();
      if (pref && unique.includes(pref) && (unique.length === 1 || pref !== this.lastDanceId)) {
        this.lastDanceId = pref;
        return pref;
      }
      if (unique.length === 1) {
        this.lastDanceId = unique[0];
        return unique[0];
      }
      const first = unique.find((id) => id !== this.lastDanceId) ?? unique[0];
      this.lastDanceId = first;
      return first;
    }

    if (unique.length === 1) {
      this.lastDanceId = unique[0];
      return unique[0];
    }
    const lastIdx = unique.indexOf(this.lastDanceId);
    const nextIdx = lastIdx >= 0 ? (lastIdx + 1) % unique.length : 0;
    const nextId = unique[nextIdx];
    this.lastDanceId = nextId;
    return nextId;
  }
}

/** 主窗口单例管理器：持有活跃 goal-bar 状态、定时滴答与跨窗口广播。 */
class GoalBarManager {
  private engine: GoalBarEngine | null = null;
  private active = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private hooks: GoalBarHostHooks | null = null;
  private getDefaultDanceId: (() => string) | null = null;

  configureHost(hooks: GoalBarHostHooks, getDefaultDanceId?: () => string): void {
    this.hooks = hooks;
    this.getDefaultDanceId = getDefaultDanceId ?? null;
  }

  private ensureEngine(): GoalBarEngine {
    if (!this.engine) {
      this.engine = new GoalBarEngine({
        onStateChanged: (state, config) => {
          this.hooks?.pushState(state);
          this.hooks?.emitFlameState({
            energyRatio: state.ratio,
            feverActive: state.feverActive,
            coupleFlame: config.coupleFlame,
            config: config.feverFlameConfig,
            opacity: config.feverFlameOpacity / 100,
          });
        },
        onFeverStart: (config, state) => {
          const resolvedDance = config.feverDanceId || this.getDefaultDanceId?.() || "";
          this.hooks?.onFeverStart({ ...config, feverDanceId: resolvedDance }, state);
        },
        onFeverEnd: (config, state) => {
          this.hooks?.onFeverEnd?.(config, state);
        },
        onFeverFlameUpdated: (config, remainingMs) => {
          this.hooks?.onFeverFlameUpdated?.(config, remainingMs);
        },
        onFeverReset: (config) => {
          this.hooks?.onFeverReset?.(config);
        },
        onCountdownExpired: (config, state) => {
          this.hooks?.onCountdownExpired(config, state);
        },
      });
    }
    return this.engine;
  }

  syncDecorations(decorations: AvatarDecoration[], getDefaultDanceId?: () => string): void {
    if (getDefaultDanceId) this.getDefaultDanceId = getDefaultDanceId;
    const found = decorations.find(
      (decor) => decor.kind === "plugin" && decor.pluginId === "goal-bar" && decor.enabled,
    );
    if (!found) {
      this.active = false;
      if (this.tickTimer) {
        clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
      this.hooks?.pushState(null);
      this.hooks?.emitFlameState({
        energyRatio: 0,
        feverActive: false,
        coupleFlame: false,
        config: null,
        opacity: 1,
      });
      return;
    }
    this.active = true;
    const engine = this.ensureEngine();
    engine.configure(found.pluginConfig);
    if (!this.tickTimer) {
      this.tickTimer = setInterval(() => {
        if (!this.active) return;
        this.engine?.tick(Date.now());
      }, 250);
    }
  }

  recordLike(count = 1, user = "观众"): void {
    if (!this.active) return;
    this.ensureEngine().recordLike(count, user);
  }

  recordChat(user = "观众"): void {
    if (!this.active) return;
    this.ensureEngine().recordChat(user);
  }

  recordGift(count = 1, diamondCount = 0, user = "老板"): void {
    if (!this.active) return;
    this.ensureEngine().recordGift(count, diamondCount, user);
  }

  addManualProgress(delta: number, label = "主播充能"): void {
    if (!this.active) return;
    this.ensureEngine().addManualProgress(delta, label);
  }

  triggerFeverNow(): void {
    if (!this.active) return;
    this.ensureEngine().triggerFeverNow();
  }

  reset(): void {
    if (!this.active) return;
    this.ensureEngine().reset();
  }

  isActive(): boolean {
    return this.active;
  }

  isFeverActive(now = Date.now()): boolean {
    return this.active && Boolean(this.engine?.snapshot(now).feverActive);
  }

  feverRemainingMs(now = Date.now()): number {
    if (!this.active || !this.engine) return 0;
    const snap = this.engine.snapshot(now);
    return snap.feverActive ? Math.max(0, snap.feverRemainingSec * 1000) : 0;
  }

  getConfig(): GoalBarConfig | null {
    return this.active && this.engine ? this.engine.getConfig() : null;
  }
}

export const goalBarManager = new GoalBarManager();
