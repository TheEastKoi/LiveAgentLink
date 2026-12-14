import {
  computeGiftTier,
  type BehaviorEvent,
  type BehaviorHost,
  type BehaviorSettings,
  type BehaviorStep,
  type BehaviorStepContext,
  type BehaviorTrigger,
} from "./types";

/** 去重集合上限与无 eventId 回退键的 TTL（毫秒） */
const SEEN_EVENT_CAP = 400;
const FALLBACK_SEEN_TTL_MS = 60_000;
const COMBO_WINDOW_MS = 5_000;
const COMBO_SETTLE_MS = 2_500;

export type BehaviorTrack = "visual" | "avatar" | "speech";

function isSpeechStep(step: BehaviorStep): boolean {
  return step.kind === "song" || (step.kind === "perform" && Boolean(step.text?.trim()));
}

function trackOfTrigger(trigger: BehaviorTrigger): BehaviorTrack {
  const hasSpeech = trigger.steps.some(isSpeechStep);
  if (hasSpeech) return "speech";
  const hasAvatar = trigger.steps.some(
    (step) => step.kind === "perform" || step.kind === "dance",
  );
  if (hasAvatar) return "avatar";
  return "visual";
}

/** 匹配表达式只按中英文逗号/顿号拆分，token 内部保留空格与 `*`，如 `火箭,火箭筒*`。 */
function tokensOf(match: string): string[] {
  return match
    .split(/[,，、]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function wildcardMatch(pattern: string, value: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return pattern === value;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

/**
 * 单个礼物匹配项是否命中礼物名。
 * 单独的 `*` 表示「所有礼物」；多 token 里的 `*` 视为误写（如「火箭筒 *」），忽略掉避免全匹配。
 */
export function giftTriggerMatches(match: string, giftName: string): boolean {
  const name = giftName.trim().toLowerCase();
  if (!name) return false;
  const all = tokensOf(match);
  const tokens = all.length > 1 ? all.filter((token) => token !== "*") : all;
  return tokens.length > 0 && tokens.some((token) => wildcardMatch(token, name));
}

export interface GiftComboNotice {
  key: string;
  giftName: string;
  user: string;
  userId?: string;
  count: number;
  totalDiamonds: number;
  triggerIds: string[];
  ended: boolean;
}

export interface BehaviorRuntimeOptions {
  comboWindowMs?: number;
  comboSettleMs?: number;
  onGiftCombo?: (notice: GiftComboNotice) => void;
}

interface GiftComboEntry {
  key: string;
  giftName: string;
  userName: string;
  userId?: string;
  count: number;
  totalDiamonds: number;
  lastAt: number;
  firedThresholds: Set<string>;
  deferredSpeech: Map<string, { trigger: BehaviorTrigger; context: BehaviorStepContext }>;
  settleTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * 行为运行时：只做「事件 → 触发器 → 步骤」的匹配、连击阶梯与聚合排序，不碰渲染。
 * 真正的表演动作由注入的 BehaviorHost 执行。
 */
export class BehaviorRuntime {
  private readonly settings: () => BehaviorSettings;
  private readonly host: BehaviorHost;
  private readonly options: BehaviorRuntimeOptions;
  private readonly lastFired = new Map<string, number>();
  private readonly seenEvents = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly giftCombos = new Map<string, GiftComboEntry>();
  private readonly likeAccumulators = new Map<string, number>();
  private readonly chatWindowTimestamps = new Map<string, number[]>();
  private readonly tracks: Record<BehaviorTrack, Promise<void>> = {
    visual: Promise.resolve(),
    avatar: Promise.resolve(),
    speech: Promise.resolve(),
  };

  constructor(
    settings: () => BehaviorSettings,
    host: BehaviorHost,
    options: BehaviorRuntimeOptions = {},
  ) {
    this.settings = settings;
    this.host = host;
    this.options = options;
  }

  /** 启动定时触发器；已启动时先清空旧定时器 */
  start(): void {
    this.stop();
    this.syncTimers();
  }

  stop(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    for (const entry of this.giftCombos.values()) {
      if (entry.settleTimer) clearTimeout(entry.settleTimer);
    }
    this.giftCombos.clear();
  }

  /** 配置变更后重建定时器（其他类型的触发器按事件即时匹配，无需重建） */
  sync(): void {
    this.stop();
    const settings = this.settings();
    if (!settings.enabled) return;
    this.syncTimers();
  }

  /** 直播事件入口：同步匹配所有启用触发器，按轨道并行排队执行 */
  handleEvent(event: BehaviorEvent): void {
    const settings = this.settings();
    if (!settings.enabled) return;
    const now = Date.now();
    const { key, hasExplicitId } = eventKeyOf(event);
    if (key) {
      const seenAt = this.seenEvents.get(key);
      if (seenAt !== undefined && (hasExplicitId || now - seenAt < FALLBACK_SEEN_TTL_MS)) {
        return;
      }
      this.seenEvents.set(key, now);
      if (this.seenEvents.size > SEEN_EVENT_CAP) {
        const oldest = this.seenEvents.keys().next().value;
        if (oldest) this.seenEvents.delete(oldest);
      }
    }

    if (event.kind === "gift") {
      this.handleGiftEvent(settings.triggers, event, now);
      return;
    }

    if (event.kind === "like") {
      this.handleLikeEvent(settings.triggers, event);
      return;
    }

    if (event.kind === "keyword") {
      this.handleChatTriggers(settings.triggers, event, now);
      return;
    }

    for (const trigger of settings.triggers) {
      if (!trigger.enabled) continue;
      if (!this.matchesSimple(trigger, event)) continue;
      void this.execute(trigger, false, {
        text: event.text,
        userName: event.userName,
        userId: event.userId,
        goalName: event.goalName,
      });
    }
  }

  /** 面板上的「演示」按钮：跳过冷却，但仍串行执行，避免同一触发器重入 */
  simulate(triggerId: string): Promise<void> {
    const settings = this.settings();
    if (!settings.enabled) return Promise.resolve();
    const trigger = settings.triggers.find((item) => item.id === triggerId);
    if (!trigger) return Promise.resolve();
    return this.execute(trigger, true, sampleContextForTrigger(trigger));
  }

  /** AI 编排弹窗内的直接「试播」：无需先保存到 triggers 列表即可试演单条触发器 */
  simulateTrigger(trigger: BehaviorTrigger): Promise<void> {
    return this.execute(trigger, true, sampleContextForTrigger(trigger));
  }

  private handleGiftEvent(triggers: BehaviorTrigger[], event: BehaviorEvent, now: number): void {
    const giftName = (event.giftName ?? "").trim();
    if (!giftName) return;
    const countIncrement = Math.max(1, Number.isFinite(event.count) ? Number(event.count) : 1);
    const diamondsIncrement = Math.max(0, Number.isFinite(event.diamondCount) ? Number(event.diamondCount) : 0);
    const comboKey = `${(event.userId || event.userName || "anon").trim()}:${giftName.toLowerCase()}`;
    const comboWindowMs = this.options.comboWindowMs ?? COMBO_WINDOW_MS;
    const settleMs = this.options.comboSettleMs ?? COMBO_SETTLE_MS;

    let entry = this.giftCombos.get(comboKey);
    if (!entry || now - entry.lastAt > comboWindowMs) {
      if (entry?.settleTimer) clearTimeout(entry.settleTimer);
      entry = {
        key: comboKey,
        giftName,
        userName: event.userName?.trim() || "观众",
        userId: event.userId,
        count: 0,
        totalDiamonds: 0,
        lastAt: now,
        firedThresholds: new Set<string>(),
        deferredSpeech: new Map(),
        settleTimer: null,
      };
      this.giftCombos.set(comboKey, entry);
      if (this.giftCombos.size > 200) {
        const oldestKey = this.giftCombos.keys().next().value;
        if (oldestKey && oldestKey !== comboKey) {
          const stale = this.giftCombos.get(oldestKey);
          if (stale?.settleTimer) clearTimeout(stale.settleTimer);
          this.giftCombos.delete(oldestKey);
        }
      }
    }

    entry.count += countIncrement;
    entry.totalDiamonds += diamondsIncrement * countIncrement;
    entry.lastAt = now;
    if (event.userName?.trim()) entry.userName = event.userName.trim();

    const giftTier = computeGiftTier(entry.count, entry.totalDiamonds);
    const context: BehaviorStepContext = {
      text: event.text,
      userName: entry.userName,
      userId: entry.userId,
      giftName,
      count: entry.count,
      diamondCount: entry.totalDiamonds,
      comboCount: entry.count,
      comboKey,
      giftTier,
    };

    const matchedIds: string[] = [];
    for (const trigger of triggers) {
      if (!trigger.enabled || trigger.kind !== "gift") continue;
      if (!giftTriggerMatches(trigger.match, giftName)) continue;

      const minCombo = Math.max(1, trigger.minCombo ?? 1);
      if (minCombo > 1) {
        if (entry.count < minCombo || entry.firedThresholds.has(trigger.id)) {
          continue;
        }
        entry.firedThresholds.add(trigger.id);
        matchedIds.push(trigger.id);
        this.scheduleTriggerWithComboOptions(trigger, true, context, entry);
      } else {
        matchedIds.push(trigger.id);
        this.scheduleTriggerWithComboOptions(trigger, false, context, entry);
      }
    }

    this.options.onGiftCombo?.({
      key: comboKey,
      giftName,
      user: entry.userName,
      userId: entry.userId,
      count: entry.count,
      totalDiamonds: entry.totalDiamonds,
      triggerIds: matchedIds,
      ended: false,
    });

    if (entry.settleTimer) clearTimeout(entry.settleTimer);
    const settledEntry = entry;
    entry.settleTimer = setTimeout(() => {
      this.flushGiftComboEntry(settledEntry);
    }, settleMs);
  }

  private scheduleTriggerWithComboOptions(
    trigger: BehaviorTrigger,
    force: boolean,
    context: BehaviorStepContext,
    entry: GiftComboEntry,
  ): void {
    if (!trigger.deferSpeechOnCombo) {
      void this.execute(trigger, force, context);
      return;
    }

    // 分离视听与语音：连击过程中立即刷新 SFX/粒子/无文本表演；语音步骤挂入汇总结算器
    const instantSteps = trigger.steps.filter((step) => !isSpeechStep(step));
    const speechSteps = trigger.steps.filter(isSpeechStep);

    if (instantSteps.length > 0) {
      const instantTrigger: BehaviorTrigger = { ...trigger, steps: instantSteps };
      void this.execute(instantTrigger, force, context);
    }
    if (speechSteps.length > 0) {
      entry.deferredSpeech.set(trigger.id, {
        trigger: { ...trigger, steps: speechSteps },
        context: { ...context },
      });
    }
  }

  private flushGiftComboEntry(entry: GiftComboEntry): void {
    entry.settleTimer = null;
    for (const pending of entry.deferredSpeech.values()) {
      void this.execute(pending.trigger, true, {
        ...pending.context,
        count: entry.count,
        comboCount: entry.count,
        diamondCount: entry.totalDiamonds,
        giftTier: computeGiftTier(entry.count, entry.totalDiamonds),
      });
    }
    entry.deferredSpeech.clear();
    this.options.onGiftCombo?.({
      key: entry.key,
      giftName: entry.giftName,
      user: entry.userName,
      userId: entry.userId,
      count: entry.count,
      totalDiamonds: entry.totalDiamonds,
      triggerIds: [],
      ended: true,
    });
  }

  private handleLikeEvent(triggers: BehaviorTrigger[], event: BehaviorEvent): void {
    const delta = Math.max(1, Number.isFinite(event.likeCount) ? Number(event.likeCount) : 1);
    for (const trigger of triggers) {
      if (!trigger.enabled || trigger.kind !== "like_milestone") continue;
      const threshold = Math.max(1, trigger.threshold ?? 100);
      const prev = this.likeAccumulators.get(trigger.id) ?? 0;
      const next = prev + delta;
      this.likeAccumulators.set(trigger.id, next);
      if (Math.floor(next / threshold) > Math.floor(prev / threshold)) {
        void this.execute(trigger, false, {
          userName: event.userName,
          userId: event.userId,
          likeTotal: next,
        });
      }
    }
  }

  private handleChatTriggers(triggers: BehaviorTrigger[], event: BehaviorEvent, now: number): void {
    const text = (event.text ?? "").toLowerCase();
    for (const trigger of triggers) {
      if (!trigger.enabled) continue;
      if (trigger.kind === "keyword") {
        if (!text) continue;
        const tokens = tokensOf(trigger.match);
        if (tokens.length > 0 && tokens.some((token) => text.includes(token))) {
          void this.execute(trigger, false, {
            text: event.text,
            userName: event.userName,
            userId: event.userId,
          });
        }
      } else if (trigger.kind === "chat_surge") {
        const threshold = Math.max(2, trigger.threshold ?? 8);
        const windowMs = Math.max(3, trigger.windowSec ?? 10) * 1000;
        const list = this.chatWindowTimestamps.get(trigger.id) ?? [];
        const pruned = list.filter((ts) => now - ts <= windowMs);
        pruned.push(now);
        this.chatWindowTimestamps.set(trigger.id, pruned);
        if (pruned.length >= threshold) {
          void this.execute(trigger, false, {
            chatRate: pruned.length,
            userName: event.userName,
            userId: event.userId,
          });
        }
      }
    }
  }

  private syncTimers(): void {
    for (const trigger of this.settings().triggers) {
      if (!trigger.enabled || trigger.kind !== "timer") continue;
      const interval = Math.max(1, trigger.intervalSec) * 1000;
      const timer = setInterval(() => {
        void this.execute(trigger, false, {});
      }, interval);
      this.timers.set(trigger.id, timer);
    }
  }

  private matchesSimple(trigger: BehaviorTrigger, event: BehaviorEvent): boolean {
    if (trigger.kind === "goal_reached" && event.kind === "goal_reached") {
      const filter = trigger.match.trim().toLowerCase();
      if (!filter || filter === "*") return true;
      const goalTarget = `${event.goalMode ?? ""} ${event.goalName ?? ""}`.toLowerCase();
      return tokensOf(filter).some((token) => goalTarget.includes(token));
    }
    return trigger.kind === event.kind;
  }

  /**
   * 执行一个触发器：冷却判定 → 分轨道串行链（visual / avatar / speech 并行互不阻塞）。
   * 同一触发器内的所有步骤仍严格按顺序依次执行。
   */
  private execute(trigger: BehaviorTrigger, force: boolean, context: BehaviorStepContext): Promise<void> {
    const now = Date.now();
    const last = this.lastFired.get(trigger.id) ?? 0;
    if (!force && now - last < Math.max(0, trigger.cooldownSec) * 1000) {
      return Promise.resolve();
    }
    this.lastFired.set(trigger.id, now);
    const track = trackOfTrigger(trigger);
    this.tracks[track] = this.tracks[track]
      .then(() => this.runSteps(trigger, context))
      .catch(() => undefined);
    return this.tracks[track];
  }

  private async runSteps(trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void> {
    for (const step of trigger.steps) {
      const delay = Math.max(0, step.delayMs ?? 0);
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
      const handler = this.host[step.kind] as
        | ((s: BehaviorStep, t: BehaviorTrigger, c: BehaviorStepContext) => Promise<void>)
        | undefined;
      if (typeof handler === "function") {
        await handler(step, trigger, context);
      }
    }
  }
}

function eventKeyOf(event: BehaviorEvent): { key: string; hasExplicitId: boolean } {
  if (event.eventId) return { key: event.eventId, hasExplicitId: true };
  if (event.kind === "gift" && event.giftName) {
    return { key: `gift:${event.giftName.trim().toLowerCase()}`, hasExplicitId: false };
  }
  if (event.kind === "keyword" && event.text) {
    return { key: `kw:${event.text.trim().slice(0, 80)}`, hasExplicitId: false };
  }
  return { key: "", hasExplicitId: false };
}

function sampleContextForTrigger(trigger: BehaviorTrigger): BehaviorStepContext {
  return {
    text: trigger.kind === "keyword" ? `${tokensOf(trigger.match)[0] || "你好"} 测试弹幕` : "测试互动",
    userName: "测试观众",
    giftName: trigger.kind === "gift" ? (tokensOf(trigger.match)[0] || "玫瑰").replace(/\*/g, "") : undefined,
    count: trigger.minCombo ?? 1,
    comboCount: trigger.minCombo ?? 1,
    likeTotal: trigger.threshold ?? 100,
    chatRate: trigger.threshold ?? 8,
    goalName: trigger.match || "全民充能",
    giftTier:
      trigger.kind === "gift"
        ? computeGiftTier(trigger.minCombo ?? 1, (trigger.minCombo ?? 1) * 10)
        : undefined,
  };
}
