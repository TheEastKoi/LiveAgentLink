import type { AvatarDecoration } from "../link";

export interface DanceQueueItem {
  id: string;
  danceId: string;
  danceName: string;
  requestedBy: string;
  priority: boolean;
  addedAt: number;
}

export interface DanceQueueSnapshot {
  current: DanceQueueItem | null;
  queue: DanceQueueItem[];
  totalPlayed: number;
}

export interface DanceQueueConfig {
  title: string;
  maxRows: number;
  vipDiamondThreshold: number;
  allowPriorityJump: boolean;
  allowChatRequest: boolean;
}

export function defaultDanceQueueConfig(): DanceQueueConfig {
  return {
    title: "舞台点舞队列",
    maxRows: 4,
    vipDiamondThreshold: 50,
    allowPriorityJump: true,
    allowChatRequest: false,
  };
}

export function normalizeDanceQueueConfig(raw: Record<string, unknown> | undefined): DanceQueueConfig {
  const base = defaultDanceQueueConfig();
  const cfg = raw ?? {};
  const maxRowsNum = Number(cfg.maxRows);
  const vipNum = Number(cfg.vipDiamondThreshold);
  return {
    title: typeof cfg.title === "string" && cfg.title.trim() ? cfg.title.trim().slice(0, 24) : base.title,
    maxRows: Number.isFinite(maxRowsNum) ? Math.min(8, Math.max(2, Math.round(maxRowsNum))) : base.maxRows,
    vipDiamondThreshold: Number.isFinite(vipNum) ? Math.min(100_000, Math.max(1, Math.round(vipNum))) : base.vipDiamondThreshold,
    allowPriorityJump: cfg.allowPriorityJump !== false,
    allowChatRequest: cfg.allowChatRequest === true,
  };
}

export interface DanceQueueCallbacks {
  onStartDance?: (item: DanceQueueItem) => void;
  onStopDance?: () => void;
  onStateChanged?: (snapshot: DanceQueueSnapshot) => void;
}

export interface DanceEnqueueRequest {
  danceId: string;
  danceName?: string;
  requestedBy?: string;
  priority?: boolean;
}

const MAX_QUEUE_LEN = 12;
const CHAT_REQUEST_COOLDOWN_MS = 6_000;
const DANCE_CHAT_RE = /^(?:点舞|排舞|点支舞|点个舞|想看(?:跳舞)?)\s*[：:\s]*(.+)$/i;

/** 从观众弹幕中提取点舞关键词（如「点舞 恋爱条件」「点舞 KDA」「排舞 傻狗摇」）；未命中返回空串 */
export function extractDanceRequestQuery(text: string): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "";
  const match = trimmed.match(DANCE_CHAT_RE);
  if (!match) return "";
  return match[1].trim().slice(0, 60);
}

/**
 * 舞蹈点播队列状态机：
 * - 支持 FIFO 排队与高额礼物 VIP 插队；
 * - 通过唯一 taskId 去重，保证双渲染窗口同时回传 ended 事件时绝不连跳两支舞。
 */
export class DanceQueueEngine {
  private config: DanceQueueConfig = defaultDanceQueueConfig();
  private current: DanceQueueItem | null = null;
  private queue: DanceQueueItem[] = [];
  private totalPlayed = 0;
  private seq = 0;
  private readonly callbacks: DanceQueueCallbacks;

  constructor(callbacks: DanceQueueCallbacks = {}, initialConfig?: Record<string, unknown>) {
    this.callbacks = callbacks;
    if (initialConfig) {
      this.config = normalizeDanceQueueConfig(initialConfig);
    }
  }

  configure(raw: Record<string, unknown> | undefined): void {
    this.config = normalizeDanceQueueConfig(raw);
    this.emitChange();
  }

  getConfig(): DanceQueueConfig {
    return this.config;
  }

  enqueue(req: DanceEnqueueRequest, now = Date.now()): DanceQueueItem | null {
    const danceId = (req.danceId ?? "").trim();
    if (!danceId) return null;
    if (this.queue.length >= MAX_QUEUE_LEN) return null;

    this.seq += 1;
    const item: DanceQueueItem = {
      id: `dq-${now.toString(36)}-${this.seq}`,
      danceId,
      danceName: (req.danceName ?? "").trim() || danceId,
      requestedBy: (req.requestedBy ?? "").trim() || "观众",
      priority: Boolean(req.priority),
      addedAt: now,
    };

    if (!this.current) {
      this.current = item;
      this.callbacks.onStartDance?.(item);
      this.emitChange();
      return item;
    }

    if (item.priority && this.config.allowPriorityJump) {
      const insertAt = this.queue.findIndex((entry) => !entry.priority);
      if (insertAt >= 0) {
        this.queue.splice(insertAt, 0, item);
      } else {
        this.queue.push(item);
      }
    } else {
      this.queue.push(item);
    }
    this.emitChange();
    return item;
  }

  onEnded(taskId?: string, danceId?: string): boolean {
    if (!this.current) return false;
    if (taskId) {
      if (taskId !== this.current.id) return false;
    } else if (danceId && danceId !== this.current.danceId) {
      return false;
    }
    this.advance();
    return true;
  }

  skip(): void {
    if (!this.current) return;
    this.advance();
  }

  clear(): void {
    const hadAny = Boolean(this.current || this.queue.length);
    this.current = null;
    this.queue.length = 0;
    if (hadAny) {
      this.callbacks.onStopDance?.();
      this.emitChange();
    }
  }

  snapshot(): DanceQueueSnapshot {
    return {
      current: this.current ? { ...this.current } : null,
      queue: this.queue.map((item) => ({ ...item })),
      totalPlayed: this.totalPlayed,
    };
  }

  private advance(): void {
    this.totalPlayed += 1;
    const next = this.queue.shift() ?? null;
    this.current = next;
    if (next) {
      this.callbacks.onStartDance?.(next);
    }
    this.emitChange();
  }

  private emitChange(): void {
    this.callbacks.onStateChanged?.(this.snapshot());
  }
}

export interface DanceQueueHostHooks {
  startDance: (danceId: string, taskId: string) => void;
  stopDance: () => void;
  pushState: (snapshot: DanceQueueSnapshot | null) => void;
  resolveDanceName?: (danceIdOrName: string) => { id: string; name: string } | null;
}

class DanceQueueManager {
  private active = false;
  private hooks: DanceQueueHostHooks | null = null;
  private lastChatEnqueueAt = 0;
  private readonly engine = new DanceQueueEngine({
    onStartDance: (item) => this.hooks?.startDance(item.danceId, item.id),
    onStopDance: () => this.hooks?.stopDance(),
    onStateChanged: (snap) => {
      if (this.active) this.hooks?.pushState(snap);
    },
  });

  configureHost(hooks: DanceQueueHostHooks): void {
    this.hooks = hooks;
  }

  syncDecorations(decorations: AvatarDecoration[]): void {
    const found = decorations.find(
      (decor) => decor.kind === "plugin" && decor.pluginId === "dance-queue" && decor.enabled,
    );
    if (!found) {
      this.active = false;
      this.hooks?.pushState(null);
      return;
    }
    this.active = true;
    this.engine.configure(found.pluginConfig);
  }

  isActive(): boolean {
    return this.active;
  }

  allowsChatRequest(): boolean {
    return this.active && this.engine.getConfig().allowChatRequest;
  }

  enqueue(danceIdOrName: string, requestedBy = "观众", diamondCount = 0): DanceQueueItem | null {
    const resolved = this.hooks?.resolveDanceName?.(danceIdOrName);
    const danceId = resolved?.id ?? danceIdOrName;
    const danceName = resolved?.name ?? danceIdOrName;
    const priority = diamondCount >= this.engine.getConfig().vipDiamondThreshold;
    return this.engine.enqueue({ danceId, danceName, requestedBy, priority });
  }

  /** 观众弹幕直接点舞入队（如「点舞 恋爱条件」）：仅当点舞队列与弹幕点舞均开启且命中已导入舞蹈时才入队，带 6s 冷却 */
  tryEnqueueFromChat(text: string, requestedBy = "观众", now = Date.now()): DanceQueueItem | null {
    if (!this.active || !this.engine.getConfig().allowChatRequest) return null;
    const query = extractDanceRequestQuery(text);
    if (!query) return null;
    if (now - this.lastChatEnqueueAt < CHAT_REQUEST_COOLDOWN_MS) return null;
    const resolved = this.hooks?.resolveDanceName?.(query);
    if (!resolved) return null;
    this.lastChatEnqueueAt = now;
    return this.engine.enqueue({
      danceId: resolved.id,
      danceName: resolved.name,
      requestedBy: requestedBy.trim() || "观众",
      priority: false,
    }, now);
  }

  onDanceEnded(payload: { taskId?: string; danceId?: string }): void {
    if (!this.active) return;
    this.engine.onEnded(payload.taskId, payload.danceId);
  }

  skip(): void {
    this.engine.skip();
  }

  clear(): void {
    this.engine.clear();
  }

  snapshot(): DanceQueueSnapshot {
    return this.engine.snapshot();
  }
}

export const danceQueueManager = new DanceQueueManager();
