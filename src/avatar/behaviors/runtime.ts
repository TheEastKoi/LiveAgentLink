import type {
  BehaviorEvent,
  BehaviorHost,
  BehaviorSettings,
  BehaviorStepContext,
  BehaviorTrigger,
} from "./types";

/** 去重集合上限与无 eventId 回退键的 TTL（毫秒） */
const SEEN_EVENT_CAP = 400;
const FALLBACK_SEEN_TTL_MS = 60_000;

export type BehaviorTrack = "visual" | "avatar" | "speech";

function trackOfTrigger(trigger: BehaviorTrigger): BehaviorTrack {
  const hasSpeech = trigger.steps.some(
    (step) => step.kind === "song" || (step.kind === "perform" && Boolean(step.text?.trim())),
  );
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

/**
 * 行为运行时：只做「事件 → 触发器 → 步骤」的匹配与排序，不碰渲染。
 * 真正的表演动作由注入的 BehaviorHost 执行（统一回复队列 / 粒子 / 字幕）。
 */
export class BehaviorRuntime {
  private readonly settings: () => BehaviorSettings;
  private readonly host: BehaviorHost;
  private readonly lastFired = new Map<string, number>();
  private readonly seenEvents = new Map<string, number>();
  private readonly timers = new Map<string, number>();
  private readonly tracks: Record<BehaviorTrack, Promise<void>> = {
    visual: Promise.resolve(),
    avatar: Promise.resolve(),
    speech: Promise.resolve(),
  };

  constructor(settings: () => BehaviorSettings, host: BehaviorHost) {
    this.settings = settings;
    this.host = host;
  }

  /** 启动定时触发器；已启动时先清空旧定时器 */
  start(): void {
    this.stop();
    this.syncTimers();
  }

  stop(): void {
    for (const timer of this.timers.values()) window.clearInterval(timer);
    this.timers.clear();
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
    for (const trigger of settings.triggers) {
      if (!trigger.enabled) continue;
      if (!this.matches(trigger, event)) continue;
      void this.execute(trigger, false, {
        text: event.text,
        userName: event.userName,
        userId: event.userId,
      });
    }
  }

  /** 面板上的「演示」按钮：跳过冷却，但仍串行执行，避免同一触发器重入 */
  simulate(triggerId: string): Promise<void> {
    const settings = this.settings();
    if (!settings.enabled) return Promise.resolve();
    const trigger = settings.triggers.find((item) => item.id === triggerId);
    if (!trigger) return Promise.resolve();
    return this.execute(trigger, true, {});
  }

  private syncTimers(): void {
    for (const trigger of this.settings().triggers) {
      if (!trigger.enabled || trigger.kind !== "timer") continue;
      const interval = Math.max(1, trigger.intervalSec) * 1000;
      const timer = window.setInterval(() => {
        void this.execute(trigger, false, {});
      }, interval);
      this.timers.set(trigger.id, timer);
    }
  }

  private matches(trigger: BehaviorTrigger, event: BehaviorEvent): boolean {
    if (trigger.kind === "timer") return false;
    if (trigger.kind !== event.kind) return false;
    if (trigger.kind === "gift") {
      return giftTriggerMatches(trigger.match, event.giftName ?? "");
    }
    if (trigger.kind === "keyword") {
      const text = (event.text ?? "").toLowerCase();
      if (!text) return false;
      const tokens = tokensOf(trigger.match);
      return tokens.length === 0 ? false : tokens.some((token) => text.includes(token));
    }
    // enter / follow：只按事件类型匹配
    return true;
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
      if (delay > 0) await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
      await this.host[step.kind](step, trigger, context);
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
