import { computeGiftTier, type BehaviorSettings } from "./types";
import { giftTriggerMatches } from "./runtime";

/**
 * 0.1 秒瞬时预反应引擎：
 * 在后端 LLM 回复队列生成（1.2~2.5s）之前，前端先在 <20ms 内给出视觉惊呼、
 * 连击升调提示音与眼神切向观众，彻底消除高优礼物/关注事件的冷场间隙。
 */

export interface PreReactDispatch {
  emotion: string;
  sfxId?: string;
  sfxVolume?: number;
  comboKey: string;
  comboPitchStep: number;
  intensity: number;
}

export interface PreReactionEventInput {
  kind: "gift" | "follow";
  giftName?: string;
  count?: number;
  diamondCount?: number;
  userId?: string;
  userName?: string;
}

export interface PreReactionEngineOptions {
  sfxThrottleMs?: number;
  actingThrottleMs?: number;
  comboWindowMs?: number;
  onDispatch: (payload: PreReactDispatch) => void | Promise<void>;
}

interface ComboState {
  count: number;
  lastAt: number;
}

export class PreReactionEngine {
  private readonly combos = new Map<string, ComboState>();
  private lastSfxAt = 0;
  private lastActingAt = 0;
  private readonly sfxThrottleMs: number;
  private readonly actingThrottleMs: number;
  private readonly comboWindowMs: number;
  private readonly onDispatch: PreReactionEngineOptions["onDispatch"];

  constructor(options: PreReactionEngineOptions) {
    this.sfxThrottleMs = options.sfxThrottleMs ?? 80;
    this.actingThrottleMs = options.actingThrottleMs ?? 1200;
    this.comboWindowMs = options.comboWindowMs ?? 4000;
    this.onDispatch = options.onDispatch;
  }

  /**
   * 评估并立即触发预反应；若对应礼物行为触发器已自行配置了 sfx 步骤，
   * 则跳过默认预反应音效，避免同一瞬间重叠双份音效。
   */
  trigger(
    event: PreReactionEventInput,
    behaviors?: BehaviorSettings | null,
    now = Date.now(),
  ): { triggered: boolean; playedSfx: boolean; comboCount: number } {
    if (event.kind === "gift") {
      const giftName = (event.giftName ?? "").trim();
      if (!giftName) return { triggered: false, playedSfx: false, comboCount: 0 };
      const comboKey = `pre:${(event.userId || event.userName || "anon").trim()}:${giftName.toLowerCase()}`;
      const prev = this.combos.get(comboKey);
      const increment = Math.max(1, Number(event.count ?? 1) || 1);
      const count = prev && now - prev.lastAt <= this.comboWindowMs ? prev.count + increment : increment;
      this.combos.set(comboKey, { count, lastAt: now });
      if (this.combos.size > 120) {
        const oldest = this.combos.keys().next().value;
        if (oldest && oldest !== comboKey) this.combos.delete(oldest);
      }

      const tier = computeGiftTier(count, (event.diamondCount ?? 0) * count);
      const customSfxHandled = hasCustomSfxForGift(behaviors, giftName);
      const allowSfx = !customSfxHandled && now - this.lastSfxAt >= this.sfxThrottleMs;
      const allowActing = now - this.lastActingAt >= this.actingThrottleMs;

      if (!allowSfx && !allowActing) {
        return { triggered: false, playedSfx: false, comboCount: count };
      }
      if (allowSfx) this.lastSfxAt = now;
      if (allowActing) this.lastActingAt = now;

      const sfxId = tier.tier === "large" ? "anime_wow" : "coin_combo";
      void this.onDispatch({
        emotion: tier.tier === "large" ? "surprised" : "happy",
        sfxId: allowSfx ? sfxId : undefined,
        sfxVolume: tier.tier === "large" ? 0.85 : 0.65,
        comboKey,
        comboPitchStep: 0.06,
        intensity: tier.tier === "large" ? 0.92 : tier.tier === "medium" ? 0.78 : 0.66,
      });
      return { triggered: true, playedSfx: allowSfx, comboCount: count };
    }

    if (event.kind === "follow") {
      const allowActing = now - this.lastActingAt >= this.actingThrottleMs;
      if (!allowActing) return { triggered: false, playedSfx: false, comboCount: 0 };
      this.lastActingAt = now;
      void this.onDispatch({
        emotion: "happy",
        comboKey: "pre:follow",
        comboPitchStep: 0,
        intensity: 0.72,
      });
      return { triggered: true, playedSfx: false, comboCount: 1 };
    }

    return { triggered: false, playedSfx: false, comboCount: 0 };
  }

  reset(): void {
    this.combos.clear();
    this.lastSfxAt = 0;
    this.lastActingAt = 0;
  }
}

export function hasCustomSfxForGift(
  behaviors: BehaviorSettings | null | undefined,
  giftName: string,
): boolean {
  if (!behaviors?.enabled) return false;
  return behaviors.triggers.some(
    (trigger) =>
      trigger.enabled &&
      trigger.kind === "gift" &&
      giftTriggerMatches(trigger.match, giftName) &&
      trigger.steps.some((step) => step.kind === "sfx"),
  );
}
