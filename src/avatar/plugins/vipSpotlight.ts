import type { AvatarDecoration } from "../link";

export interface VipContributor {
  userId: string;
  nickname: string;
  avatar: string;
  diamonds: number;
  giftCount: number;
}

export interface VipSpotlightCard {
  userId: string;
  nickname: string;
  avatar: string;
  giftName: string;
  count: number;
  diamonds: number;
  expiresAt: number;
}

export interface VipWelcomeBanner {
  nickname: string;
  streak: number;
  title: string;
  expiresAt: number;
}

export interface VipSpotlightSnapshot {
  top3: VipContributor[];
  spotlightCard: VipSpotlightCard | null;
  welcomeBanner: VipWelcomeBanner | null;
  updatedAt: number;
}

export interface VipSpotlightConfig {
  title: string;
  minSpotlightDiamonds: number;
  cardHoldSec: number;
  showReturningFan: boolean;
}

export function defaultVipSpotlightConfig(): VipSpotlightConfig {
  return {
    title: "本场 VIP 荣耀榜",
    minSpotlightDiamonds: 50,
    cardHoldSec: 6,
    showReturningFan: true,
  };
}

export function normalizeVipSpotlightConfig(raw: Record<string, unknown> | undefined): VipSpotlightConfig {
  const d = defaultVipSpotlightConfig();
  const cfg = raw ?? {};
  const num = (k: string, fallback: number, min: number, max: number) => {
    const v = Number(cfg[k]);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  };
  return {
    title: typeof cfg.title === "string" && cfg.title.trim() ? cfg.title.trim().slice(0, 24) : d.title,
    minSpotlightDiamonds: Math.round(num("minSpotlightDiamonds", d.minSpotlightDiamonds, 1, 10000)),
    cardHoldSec: Math.round(num("cardHoldSec", d.cardHoldSec, 2, 20)),
    showReturningFan: cfg.showReturningFan !== false,
  };
}

export interface VipSpotlightCallbacks {
  onStateChanged?: (snap: VipSpotlightSnapshot) => void;
}

/**
 * VIP 荣耀位 & 头像飞入致谢卡片引擎：
 * - 维护本场钻石 Top 3 贡献皇冠榜；
 * - 达到高额阈值的大礼物展示居中飞入头像致谢卡；
 * - 老粉进场时识别连续打卡天数（streak>=2）并弹出回归徽章。
 */
export class VipSpotlightEngine {
  private config: VipSpotlightConfig = defaultVipSpotlightConfig();
  private contributors = new Map<string, VipContributor>();
  private spotlightCard: VipSpotlightCard | null = null;
  private welcomeBanner: VipWelcomeBanner | null = null;
  private readonly callbacks: VipSpotlightCallbacks;

  constructor(callbacks: VipSpotlightCallbacks = {}, initial?: Record<string, unknown>) {
    this.callbacks = callbacks;
    if (initial) this.config = normalizeVipSpotlightConfig(initial);
  }

  configure(raw: Record<string, unknown> | undefined): void {
    this.config = normalizeVipSpotlightConfig(raw);
    this.emitChange(Date.now());
  }

  getConfig(): VipSpotlightConfig {
    return this.config;
  }

  recordGift(
    input: {
      userId?: string;
      nickname?: string;
      avatar?: string;
      giftName: string;
      count?: number;
      diamonds?: number;
    },
    now = Date.now(),
  ): VipSpotlightSnapshot {
    const userId = (input.userId ?? "").trim() || `anon-${(input.nickname ?? "vip").trim()}`;
    const nickname = (input.nickname ?? "").trim() || "神秘老板";
    const avatar = (input.avatar ?? "").trim();
    const count = Math.max(1, Math.round(Number(input.count ?? 1) || 1));
    const unitDiamonds = Math.max(1, Math.round(Number(input.diamonds ?? 1) || 1));
    const totalDiamonds = unitDiamonds * count;

    const existing = this.contributors.get(userId);
    if (existing) {
      existing.nickname = nickname;
      if (avatar) existing.avatar = avatar;
      existing.diamonds += totalDiamonds;
      existing.giftCount += count;
    } else {
      this.contributors.set(userId, {
        userId,
        nickname,
        avatar,
        diamonds: totalDiamonds,
        giftCount: count,
      });
    }

    if (totalDiamonds >= this.config.minSpotlightDiamonds) {
      this.spotlightCard = {
        userId,
        nickname,
        avatar,
        giftName: input.giftName,
        count,
        diamonds: totalDiamonds,
        expiresAt: now + this.config.cardHoldSec * 1000,
      };
    }

    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }

  recordMember(
    input: { nickname?: string; streak?: number; title?: string },
    now = Date.now(),
  ): VipWelcomeBanner | null {
    if (!this.config.showReturningFan) return null;
    const streak = Math.round(Number(input.streak ?? 0) || 0);
    if (streak < 2) return null;
    this.welcomeBanner = {
      nickname: (input.nickname ?? "").trim() || "老朋友",
      streak,
      title: (input.title ?? "").trim() || "常驻粉",
      expiresAt: now + 4500,
    };
    this.emitChange(now);
    return this.welcomeBanner;
  }

  tick(now = Date.now()): boolean {
    let changed = false;
    if (this.spotlightCard && now >= this.spotlightCard.expiresAt) {
      this.spotlightCard = null;
      changed = true;
    }
    if (this.welcomeBanner && now >= this.welcomeBanner.expiresAt) {
      this.welcomeBanner = null;
      changed = true;
    }
    if (changed) this.emitChange(now);
    return changed;
  }

  clear(now = Date.now()): void {
    this.contributors.clear();
    this.spotlightCard = null;
    this.welcomeBanner = null;
    this.emitChange(now);
  }

  snapshot(now = Date.now()): VipSpotlightSnapshot {
    const top3 = Array.from(this.contributors.values())
      .sort((a, b) => b.diamonds - a.diamonds || b.giftCount - a.giftCount)
      .slice(0, 3)
      .map((item) => ({ ...item }));
    return {
      top3,
      spotlightCard:
        this.spotlightCard && now < this.spotlightCard.expiresAt ? { ...this.spotlightCard } : null,
      welcomeBanner:
        this.welcomeBanner && now < this.welcomeBanner.expiresAt ? { ...this.welcomeBanner } : null,
      updatedAt: now,
    };
  }

  private emitChange(now: number): void {
    this.callbacks.onStateChanged?.(this.snapshot(now));
  }
}

export interface VipSpotlightHostHooks {
  pushState: (snap: VipSpotlightSnapshot | null) => void;
}

class VipSpotlightManager {
  private active = false;
  private hooks: VipSpotlightHostHooks | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly engine = new VipSpotlightEngine({
    onStateChanged: (snap) => {
      if (this.active) this.hooks?.pushState(snap);
    },
  });

  configureHost(hooks: VipSpotlightHostHooks): void {
    this.hooks = hooks;
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (this.active) this.engine.tick(Date.now());
      }, 1000);
    }
  }

  syncDecorations(decorations: AvatarDecoration[]): void {
    const decor = decorations.find(
      (item) => item.kind === "plugin" && item.pluginId === "vip-spotlight" && item.enabled,
    );
    if (!decor) {
      this.active = false;
      this.hooks?.pushState(null);
      return;
    }
    this.active = true;
    this.engine.configure(decor.pluginConfig);
  }

  isActive(): boolean {
    return this.active;
  }

  recordGift(input: {
    userId?: string;
    nickname?: string;
    avatar?: string;
    giftName: string;
    count?: number;
    diamonds?: number;
  }): void {
    if (!this.active) return;
    this.engine.recordGift(input, Date.now());
  }

  recordMember(input: { nickname?: string; streak?: number; title?: string }): void {
    if (!this.active) return;
    this.engine.recordMember(input, Date.now());
  }

  clear(): void {
    this.engine.clear(Date.now());
  }

  snapshot(): VipSpotlightSnapshot {
    return this.engine.snapshot(Date.now());
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const vipSpotlightManager = new VipSpotlightManager();
