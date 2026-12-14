/**
 * 角色活体状态槽（Vitality / Awakening Meter）：
 * - 基础能量驱动 3 档状态：sleepy (<15 犯困) / normal (15..97 日常) / awakened (>=98 觉醒)；
 * - 支持额外 8 种可切换、自动轮换并限时回落的表现态：
 *   hyper(亢奋) / shy(害羞) / pout(委屈嘟嘴) / hungry(馋嘴求投喂) / dizzy(晕眩) / cozy(慵懒治愈) / proud(得意) / focused(专注)。
 */

export type VitalityStatus =
  | "sleepy"
  | "normal"
  | "awakened"
  | "hyper"
  | "shy"
  | "pout"
  | "hungry"
  | "dizzy"
  | "cozy"
  | "proud"
  | "focused";

export type VitalityInteractionKind = "like" | "chat" | "gift" | "feed" | "follow";

export interface VitalityStateMeta {
  id: VitalityStatus;
  label: string;
  desc: string;
  defaultDurationMs: number;
  accentColor: string;
  defaultEnergy: number;
}

export const VITALITY_STATE_CATALOG: VitalityStateMeta[] = [
  { id: "normal", label: "日常待机", desc: "自然呼吸巡航状态", defaultDurationMs: 0, accentColor: "#4f6bed", defaultEnergy: 70 },
  { id: "awakened", label: "满格觉醒", desc: "能量全满高光觉醒", defaultDurationMs: 0, accentColor: "#d97706", defaultEnergy: 100 },
  { id: "sleepy", label: "犯困瞌睡", desc: "垂眼低头 + 💤气泡", defaultDurationMs: 0, accentColor: "#64748b", defaultEnergy: 8 },
  { id: "hyper", label: "元气亢奋", desc: "高频弹跳 + 双耳高竖 + ✨", defaultDurationMs: 28_000, accentColor: "#ec4899", defaultEnergy: 90 },
  { id: "shy", label: "害羞脸红", desc: "低头回避眼神 + 抿嘴 + 💕", defaultDurationMs: 24_000, accentColor: "#f43f5e", defaultEnergy: 68 },
  { id: "pout", label: "委屈嘟嘴", desc: "皱眉偏头气鼓鼓 + 💢", defaultDurationMs: 24_000, accentColor: "#e11d48", defaultEnergy: 52 },
  { id: "hungry", label: "馋嘴求投喂", desc: "抬头凑近渴望投喂 + 🍰", defaultDurationMs: 28_000, accentColor: "#ea580c", defaultEnergy: 48 },
  { id: "dizzy", label: "晕头转向", desc: "小幅度晃头画圈 + 💫", defaultDurationMs: 16_000, accentColor: "#8b5cf6", defaultEnergy: 48 },
  { id: "cozy", label: "慵懒治愈", desc: "舒缓轻摆微闭眼 + ☕", defaultDurationMs: 32_000, accentColor: "#0d9488", defaultEnergy: 65 },
  { id: "proud", label: "得意臭屁", desc: "昂头自信挑眉 + 😎", defaultDurationMs: 24_000, accentColor: "#ca8a04", defaultEnergy: 84 },
  { id: "focused", label: "专注倾听", desc: "微微前倾凝神盯屏 + 🎧", defaultDurationMs: 28_000, accentColor: "#0284c7", defaultEnergy: 76 },
];

export const EXPRESSIVE_MOOD_POOL: readonly VitalityStatus[] = [
  "hyper",
  "shy",
  "pout",
  "hungry",
  "dizzy",
  "cozy",
  "proud",
  "focused",
];

export const VITALITY_STATUS_META_MAP: Record<VitalityStatus, VitalityStateMeta> = Object.fromEntries(
  VITALITY_STATE_CATALOG.map((item) => [item.id, item]),
) as Record<VitalityStatus, VitalityStateMeta>;

export type VitalityAuraMotif =
  | "none"
  | "starburst"
  | "moon"
  | "neon"
  | "blush"
  | "storm"
  | "bokeh_warm"
  | "swirl"
  | "sunset"
  | "spotlight"
  | "reticle";

export interface VitalityVisualTheme {
  status: VitalityStatus;
  auraInner: string;
  auraOuter: string;
  accentRing: string;
  stageClass: string;
  motif: VitalityAuraMotif;
}

export const VITALITY_VISUAL_THEMES: Record<VitalityStatus, VitalityVisualTheme> = {
  normal: {
    status: "normal",
    auraInner: "rgba(99, 102, 241, 0)",
    auraOuter: "rgba(99, 102, 241, 0)",
    accentRing: "rgba(99, 102, 241, 0)",
    stageClass: "vit-normal",
    motif: "none",
  },
  awakened: {
    status: "awakened",
    auraInner: "rgba(255, 224, 102, 0.52)",
    auraOuter: "rgba(192, 132, 252, 0.24)",
    accentRing: "rgba(253, 224, 71, 0.72)",
    stageClass: "vit-awakened",
    motif: "starburst",
  },
  sleepy: {
    status: "sleepy",
    auraInner: "rgba(56, 78, 138, 0.42)",
    auraOuter: "rgba(30, 41, 82, 0.22)",
    accentRing: "rgba(147, 197, 253, 0.58)",
    stageClass: "vit-sleepy",
    motif: "moon",
  },
  hyper: {
    status: "hyper",
    auraInner: "rgba(244, 114, 182, 0.50)",
    auraOuter: "rgba(56, 189, 248, 0.26)",
    accentRing: "rgba(244, 114, 182, 0.75)",
    stageClass: "vit-hyper",
    motif: "neon",
  },
  shy: {
    status: "shy",
    auraInner: "rgba(251, 113, 133, 0.48)",
    auraOuter: "rgba(253, 164, 175, 0.22)",
    accentRing: "rgba(251, 113, 133, 0.70)",
    stageClass: "vit-shy",
    motif: "blush",
  },
  pout: {
    status: "pout",
    auraInner: "rgba(225, 29, 72, 0.46)",
    auraOuter: "rgba(136, 19, 55, 0.22)",
    accentRing: "rgba(244, 63, 94, 0.75)",
    stageClass: "vit-pout",
    motif: "storm",
  },
  hungry: {
    status: "hungry",
    auraInner: "rgba(251, 146, 60, 0.48)",
    auraOuter: "rgba(253, 224, 71, 0.22)",
    accentRing: "rgba(251, 146, 60, 0.72)",
    stageClass: "vit-hungry",
    motif: "bokeh_warm",
  },
  dizzy: {
    status: "dizzy",
    auraInner: "rgba(167, 139, 250, 0.52)",
    auraOuter: "rgba(34, 211, 238, 0.24)",
    accentRing: "rgba(167, 139, 250, 0.76)",
    stageClass: "vit-dizzy",
    motif: "swirl",
  },
  cozy: {
    status: "cozy",
    auraInner: "rgba(245, 158, 11, 0.44)",
    auraOuter: "rgba(20, 184, 166, 0.20)",
    accentRing: "rgba(251, 191, 36, 0.68)",
    stageClass: "vit-cozy",
    motif: "sunset",
  },
  proud: {
    status: "proud",
    auraInner: "rgba(250, 204, 21, 0.50)",
    auraOuter: "rgba(245, 158, 11, 0.22)",
    accentRing: "rgba(250, 204, 21, 0.78)",
    stageClass: "vit-proud",
    motif: "spotlight",
  },
  focused: {
    status: "focused",
    auraInner: "rgba(14, 165, 233, 0.48)",
    auraOuter: "rgba(37, 99, 235, 0.24)",
    accentRing: "rgba(56, 189, 248, 0.76)",
    stageClass: "vit-focused",
    motif: "reticle",
  },
};

export function resolveVitalityVisual(status: VitalityStatus): VitalityVisualTheme {
  return VITALITY_VISUAL_THEMES[status] ?? VITALITY_VISUAL_THEMES.normal;
}

export interface VitalityState {
  energy: number;
  moodTemp: number;
  status: VitalityStatus;
  statusLabel: string;
  sleepyFactor: number;
  stateIntensity: number;
  moodRemainingMs: number;
  enabled: boolean;
  updatedAt: number;
}

export interface VitalityCallbacks {
  onStateChanged?: (state: VitalityState) => void;
  onRevived?: (state: VitalityState) => void;
  onAwakened?: (state: VitalityState) => void;
}

export const SLEEPY_ENERGY_THRESHOLD = 15;
export const IDLE_DECAY_GRACE_MS = 120_000;
const ENERGY_DECAY_PER_SEC = 0.12;
const MOOD_DECAY_PER_SEC = 0.45;
const AWAKEN_COOLDOWN_MS = 30_000;
const AUTO_MOOD_INITIAL_MIN_MS = 10_000;
const AUTO_MOOD_INITIAL_MAX_MS = 16_000;
const AUTO_MOOD_GAP_MIN_MS = 6_000;
const AUTO_MOOD_GAP_MAX_MS = 12_000;

export class VitalityEngine {
  private energy = 75;
  private moodTemp = 20;
  private enabled = true;
  private dancing = false;
  private lastInteractionAt: number;
  private lastTickAt: number;
  private lastAwakenedAt = 0;
  private wasSleepy = false;
  private activeMood: VitalityStatus | null = null;
  private moodExpiresAt = 0;
  private nextAutoMoodAt: number;
  private recentMoods: VitalityStatus[] = [];
  private readonly callbacks: VitalityCallbacks;
  private readonly rng: () => number;

  constructor(callbacks: VitalityCallbacks = {}, now = Date.now(), rng: () => number = Math.random) {
    this.callbacks = callbacks;
    this.rng = rng;
    this.lastInteractionAt = now;
    this.lastTickAt = now;
    this.nextAutoMoodAt = now + this.randomRange(AUTO_MOOD_INITIAL_MIN_MS, AUTO_MOOD_INITIAL_MAX_MS);
  }

  private nextRand(): number {
    const raw = Number(this.rng());
    if (!Number.isFinite(raw)) return 0.5;
    return Math.min(0.999999, Math.max(0, raw));
  }

  private randomRange(min: number, max: number): number {
    return Math.round(min + (max - min) * this.nextRand());
  }

  private scheduleNextAutoMood(fromMs: number, initial = false): void {
    const gap = initial
      ? this.randomRange(AUTO_MOOD_INITIAL_MIN_MS, AUTO_MOOD_INITIAL_MAX_MS)
      : this.randomRange(AUTO_MOOD_GAP_MIN_MS, AUTO_MOOD_GAP_MAX_MS);
    this.nextAutoMoodAt = fromMs + gap;
  }

  private pushRecentMood(status: VitalityStatus): void {
    this.recentMoods = [...this.recentMoods.filter((s) => s !== status), status].slice(-2);
  }

  private pickNextExpressiveMood(): VitalityStatus {
    const lastOne = this.recentMoods[this.recentMoods.length - 1];
    let pool = EXPRESSIVE_MOOD_POOL.filter((s) => !this.recentMoods.includes(s));
    if (pool.length === 0) {
      pool = EXPRESSIVE_MOOD_POOL.filter((s) => s !== lastOne);
    }
    if (pool.length === 0) {
      pool = [...EXPRESSIVE_MOOD_POOL];
    }

    const weightFor = (status: VitalityStatus): number => {
      if (this.energy >= 72) {
        if (status === "hyper" || status === "proud" || status === "focused" || status === "shy") return 2;
        return 1;
      }
      if (this.energy >= 40) {
        return status === "dizzy" ? 1.5 : 2;
      }
      if (status === "hungry" || status === "pout" || status === "cozy" || status === "shy" || status === "dizzy" || status === "focused") {
        return 2;
      }
      return 1;
    };

    const weights = pool.map(weightFor);
    const total = weights.reduce((sum, w) => sum + w, 0);
    let cursor = this.nextRand() * total;
    for (let i = 0; i < pool.length; i += 1) {
      cursor -= weights[i];
      if (cursor <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  private enterAutoMood(now: number): void {
    const mood = this.pickNextExpressiveMood();
    const meta = VITALITY_STATUS_META_MAP[mood];
    const scale = 0.85 + 0.25 * this.nextRand();
    const durationMs = Math.min(34_000, Math.max(14_000, Math.round((meta?.defaultDurationMs || 24_000) * scale)));
    this.activeMood = mood;
    this.moodExpiresAt = now + durationMs;
    this.pushRecentMood(mood);
  }

  setEnabled(enabled: boolean, now = Date.now()): VitalityState {
    this.enabled = enabled;
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }

  /** 舞蹈动作期间自动关闭活体状态与挂件并暂停闲置衰减，结束时重置保护计时 */
  setDancing(dancing: boolean, now = Date.now()): VitalityState {
    if (this.dancing === dancing) return this.snapshot(now);
    this.dancing = dancing;
    this.lastInteractionAt = now;
    this.lastTickAt = now;
    if (dancing) {
      this.activeMood = null;
      this.moodExpiresAt = 0;
      if (this.energy < 65) {
        this.energy = 70;
      }
      this.wasSleepy = false;
    } else {
      this.scheduleNextAutoMood(now);
    }
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }

  setEnergy(value: number, now = Date.now()): VitalityState {
    const prevSleepy = this.wasSleepy;
    const prevEnergy = this.energy;
    this.energy = Math.min(100, Math.max(0, Math.round(value * 10) / 10));
    if (this.energy < SLEEPY_ENERGY_THRESHOLD || this.energy >= 98) {
      this.activeMood = null;
      this.moodExpiresAt = 0;
    }
    this.lastInteractionAt = now;
    this.lastTickAt = now;
    return this.finalizeTransition(prevSleepy, prevEnergy, now);
  }

  /** 手动或由触发器切换到任意活体状态（含 8 种表现态与 3 种基础态） */
  setState(status: VitalityStatus, durationMs?: number, now = Date.now()): VitalityState {
    const meta = VITALITY_STATUS_META_MAP[status] ?? VITALITY_STATUS_META_MAP.normal;
    if (status === "sleepy") {
      this.activeMood = null;
      this.moodExpiresAt = 0;
      return this.setEnergy(8, now);
    }
    if (status === "awakened") {
      this.activeMood = null;
      this.moodExpiresAt = 0;
      // 手动/触发器点亮觉醒时允许立刻响应，不吃 30s 自动满格冷却
      this.lastAwakenedAt = 0;
      const prevSleepy = this.wasSleepy;
      this.energy = 100;
      this.lastInteractionAt = now;
      this.lastTickAt = now;
      return this.finalizeTransition(prevSleepy, 80, now);
    }
    if (status === "normal") {
      this.activeMood = null;
      this.moodExpiresAt = 0;
      this.scheduleNextAutoMood(now);
      return this.setEnergy(Math.max(60, Math.min(90, this.energy < 30 ? 70 : this.energy)), now);
    }

    const prevSleepy = this.wasSleepy;
    const prevEnergy = this.energy;
    const ttl = Math.max(3_000, Math.round(durationMs || meta.defaultDurationMs || 25_000));
    this.activeMood = status;
    this.moodExpiresAt = now + ttl;
    this.pushRecentMood(status);
    this.scheduleNextAutoMood(this.moodExpiresAt);
    if (status === "hyper") {
      this.energy = Math.max(85, Math.min(96, this.energy));
      this.moodTemp = Math.max(70, this.moodTemp);
    } else if (status === "proud") {
      this.energy = Math.max(78, Math.min(95, this.energy));
    } else if (status === "hungry") {
      this.energy = Math.min(58, Math.max(36, this.energy));
    } else if (this.energy < 28) {
      this.energy = meta.defaultEnergy;
    }
    this.lastInteractionAt = now;
    this.lastTickAt = now;
    return this.finalizeTransition(prevSleepy, prevEnergy, now);
  }

  recordInteraction(kind: VitalityInteractionKind, amount = 1, now = Date.now()): VitalityState {
    const prevSleepy = this.wasSleepy;
    const prevEnergy = this.energy;
    const n = Math.max(1, Number.isFinite(amount) ? amount : 1);
    let energyGain = 4;
    let moodGain = 5;
    switch (kind) {
      case "like":
        energyGain = Math.min(12, n * 1.5);
        moodGain = Math.min(15, n * 2);
        break;
      case "chat":
        energyGain = 5;
        moodGain = 6;
        break;
      case "follow":
        energyGain = 14;
        moodGain = 15;
        break;
      case "feed":
        energyGain = 18 * Math.min(4, n);
        moodGain = 20;
        if (this.activeMood === "hungry" || this.activeMood === "pout") {
          this.activeMood = null;
          this.moodExpiresAt = 0;
        }
        break;
      case "gift":
        energyGain = Math.min(50, 12 + n * 4);
        moodGain = Math.min(45, 14 + n * 5);
        if (this.activeMood === "dizzy" || this.activeMood === "hungry") {
          this.activeMood = null;
          this.moodExpiresAt = 0;
        }
        break;
    }
    this.energy = Math.min(100, Math.round((this.energy + energyGain) * 10) / 10);
    this.moodTemp = Math.min(100, Math.round((this.moodTemp + moodGain) * 10) / 10);
    if (this.energy >= 98) {
      this.activeMood = null;
      this.moodExpiresAt = 0;
    }
    this.lastInteractionAt = now;
    this.lastTickAt = now;
    if (prevSleepy && this.energy >= SLEEPY_ENERGY_THRESHOLD) {
      this.scheduleNextAutoMood(now);
    }
    return this.finalizeTransition(prevSleepy, prevEnergy, now);
  }

  tick(now = Date.now()): VitalityState {
    if (this.dancing) {
      this.lastTickAt = now;
      return this.snapshot(now);
    }
    const prevStatus = this.snapshot(Math.max(0, this.lastTickAt)).status;
    let changed = false;
    if (this.activeMood && now >= this.moodExpiresAt) {
      this.activeMood = null;
      this.moodExpiresAt = 0;
      this.scheduleNextAutoMood(now);
      changed = true;
    }
    if (!this.enabled) {
      this.lastTickAt = now;
      const snap = this.snapshot(now);
      if (changed || snap.status !== prevStatus) {
        this.callbacks.onStateChanged?.(snap);
      }
      return snap;
    }
    const dtSec = Math.max(0, (now - this.lastTickAt) / 1000);
    this.lastTickAt = now;
    const prevEnergy = this.energy;
    const graceEndsAt = this.lastInteractionAt + IDLE_DECAY_GRACE_MS;
    if (now > graceEndsAt && dtSec > 0) {
      const effectiveDt = Math.min(dtSec, (now - graceEndsAt) / 1000);
      this.energy = Math.max(0, Math.round((this.energy - ENERGY_DECAY_PER_SEC * effectiveDt) * 10) / 10);
      this.moodTemp = Math.max(0, Math.round((this.moodTemp - MOOD_DECAY_PER_SEC * effectiveDt) * 10) / 10);
    }
    if (this.energy < SLEEPY_ENERGY_THRESHOLD) {
      if (this.activeMood !== null) {
        this.activeMood = null;
        this.moodExpiresAt = 0;
        changed = true;
      }
    } else if (this.energy < 98 && this.activeMood === null && now >= this.nextAutoMoodAt) {
      this.enterAutoMood(now);
      changed = true;
    }
    this.wasSleepy = this.energy < SLEEPY_ENERGY_THRESHOLD;
    const snap = this.snapshot(now);
    if (changed || snap.status !== prevStatus || Math.abs(prevEnergy - this.energy) >= 0.2) {
      this.callbacks.onStateChanged?.(snap);
    }
    return snap;
  }

  snapshot(now = Date.now()): VitalityState {
    if (this.dancing || (!this.enabled && !this.activeMood)) {
      return {
        energy: this.dancing ? Math.max(70, this.energy) : 75,
        moodTemp: this.moodTemp,
        status: "normal",
        statusLabel: VITALITY_STATUS_META_MAP.normal.label,
        sleepyFactor: 0,
        stateIntensity: 0,
        moodRemainingMs: 0,
        enabled: this.enabled,
        updatedAt: now,
      };
    }

    const moodAlive = this.activeMood !== null && now < this.moodExpiresAt;
    const moodRemainingMs = moodAlive ? Math.max(0, this.moodExpiresAt - now) : 0;
    const status: VitalityStatus = moodAlive
      ? (this.activeMood as VitalityStatus)
      : this.energy < SLEEPY_ENERGY_THRESHOLD
        ? "sleepy"
        : this.energy >= 98
          ? "awakened"
          : "normal";
    const sleepyFactor =
      status === "sleepy"
        ? Math.min(1, Math.max(0.25, (SLEEPY_ENERGY_THRESHOLD - this.energy) / SLEEPY_ENERGY_THRESHOLD))
        : 0;
    const stateIntensity =
      status === "normal"
        ? 0
        : status === "sleepy"
          ? sleepyFactor
          : moodAlive
            ? Math.min(1, Math.max(0.45, moodRemainingMs / 4000))
            : 1;

    return {
      energy: this.energy,
      moodTemp: this.moodTemp,
      status,
      statusLabel: (VITALITY_STATUS_META_MAP[status] ?? VITALITY_STATUS_META_MAP.normal).label,
      sleepyFactor,
      stateIntensity,
      moodRemainingMs,
      enabled: this.enabled,
      updatedAt: now,
    };
  }

  private finalizeTransition(prevSleepy: boolean, prevEnergy: number, now: number): VitalityState {
    const snap = this.snapshot(now);
    this.wasSleepy = snap.status === "sleepy";
    if (this.enabled) {
      if (prevSleepy && this.energy >= 40) {
        this.callbacks.onRevived?.(snap);
      }
      if (this.energy >= 100 && prevEnergy < 100 && now - this.lastAwakenedAt >= AWAKEN_COOLDOWN_MS) {
        this.lastAwakenedAt = now;
        this.callbacks.onAwakened?.(snap);
      }
    }
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }
}

export interface VitalityHostHooks {
  emitState: (state: VitalityState) => void;
  onRevived?: (state: VitalityState) => void;
  onAwakened?: (state: VitalityState) => void;
}

class VitalityManager {
  private engine = new VitalityEngine({
    onStateChanged: (state) => this.hooks?.emitState(state),
    onRevived: (state) => this.hooks?.onRevived?.(state),
    onAwakened: (state) => this.hooks?.onAwakened?.(state),
  });
  private hooks: VitalityHostHooks | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  configureHost(hooks: VitalityHostHooks): void {
    this.hooks = hooks;
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.engine.tick(Date.now());
      }, 1000);
    }
    hooks.emitState(this.engine.snapshot());
  }

  setEnabled(enabled: boolean): VitalityState {
    return this.engine.setEnabled(enabled);
  }

  setDancing(dancing: boolean): VitalityState {
    return this.engine.setDancing(dancing);
  }

  recordInteraction(kind: VitalityInteractionKind, amount = 1): VitalityState {
    return this.engine.recordInteraction(kind, amount);
  }

  setEnergy(value: number): VitalityState {
    return this.engine.setEnergy(value);
  }

  setState(status: VitalityStatus, durationMs?: number): VitalityState {
    return this.engine.setState(status, durationMs);
  }

  snapshot(): VitalityState {
    return this.engine.snapshot();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const vitalityManager = new VitalityManager();
