import type { AvatarDecoration } from "../link";

export type PollBattleMode = "poll" | "battle";

export interface PollOptionState {
  id: string;
  label: string;
  votes: number;
  ratio: number;
}

export interface PollBattleSnapshot {
  active: boolean;
  finished: boolean;
  mode: PollBattleMode;
  title: string;
  options: PollOptionState[];
  totalVotes: number;
  remainingSec: number;
  durationSec: number;
  winnerId: string;
  winnerLabel: string;
  updatedAt: number;
}

export interface PollBattleConfig {
  mode: PollBattleMode;
  title: string;
  optionsText: string;
  leftLabel: string;
  rightLabel: string;
  leftKeywords: string;
  rightKeywords: string;
  durationSec: number;
  allowVoteSwitch: boolean;
  battleStepPerGift: number;
}

export interface PollBattleCallbacks {
  onStateChanged?: (snap: PollBattleSnapshot) => void;
  onFinished?: (snap: PollBattleSnapshot) => void;
}

export const MAX_POLL_OPTIONS = 8;

export function defaultPollBattleConfig(): PollBattleConfig {
  return {
    mode: "poll",
    title: "下一支舞跳什么？",
    optionsText: "极乐净土\n科目三\n爱你",
    leftLabel: "天使阵营",
    rightLabel: "恶魔阵营",
    leftKeywords: "玫瑰,小心心,荧光棒,天使",
    rightKeywords: "火箭,跑车,番茄,恶魔",
    durationSec: 45,
    allowVoteSwitch: false,
    battleStepPerGift: 5,
  };
}

export function normalizePollBattleConfig(raw: Record<string, unknown> | undefined): PollBattleConfig {
  const d = defaultPollBattleConfig();
  const cfg = raw ?? {};
  const mode: PollBattleMode = cfg.mode === "battle" ? "battle" : "poll";
  const num = (k: string, fallback: number, min: number, max: number) => {
    const v = Number(cfg[k]);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  };
  const str = (k: string, fallback: string, maxLen = 80) =>
    typeof cfg[k] === "string" && cfg[k].trim() ? (cfg[k] as string).trim().slice(0, maxLen) : fallback;
  return {
    mode,
    title: str("title", d.title, 36),
    optionsText: typeof cfg.optionsText === "string" && cfg.optionsText.trim() ? cfg.optionsText.trim() : d.optionsText,
    leftLabel: str("leftLabel", d.leftLabel, 20),
    rightLabel: str("rightLabel", d.rightLabel, 20),
    leftKeywords: str("leftKeywords", d.leftKeywords, 120),
    rightKeywords: str("rightKeywords", d.rightKeywords, 120),
    durationSec: Math.round(num("durationSec", d.durationSec, 10, 300)),
    allowVoteSwitch: cfg.allowVoteSwitch === true,
    battleStepPerGift: Math.round(num("battleStepPerGift", d.battleStepPerGift, 1, 100)),
  };
}

function splitTokens(raw: string): string[] {
  return raw
    .split(/[\n,，|]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 弹幕投票 & 阵营拔河纯逻辑引擎：
 * - poll 模式：观众发 `1`~`8` 进行实时弹幕投票，支持防刷票（allowVoteSwitch=false 时每用户只投一票）；
 * - battle 模式：礼物按关键词或价值权重推左/右阵营拔河进度条，结束时判定胜出阵营。
 */
export class PollBattleEngine {
  private config: PollBattleConfig = defaultPollBattleConfig();
  private active = false;
  private finished = false;
  private mode: PollBattleMode = "poll";
  private title = "";
  private options: Array<{ id: string; label: string; votes: number }> = [];
  private voters = new Map<string, number>();
  private startedAt = 0;
  private endsAt = 0;
  private lastWinnerId = "";
  private lastWinnerLabel = "";
  private readonly callbacks: PollBattleCallbacks;

  constructor(callbacks: PollBattleCallbacks = {}, initial?: Record<string, unknown>) {
    this.callbacks = callbacks;
    if (initial) this.config = normalizePollBattleConfig(initial);
  }

  configure(raw: Record<string, unknown> | undefined): void {
    this.config = normalizePollBattleConfig(raw);
    if (!this.active && !this.finished) {
      this.mode = this.config.mode;
      this.title = this.config.title;
      this.options = this.buildDefaultOptions(this.config);
    }
    this.emitChange(Date.now());
  }

  getConfig(): PollBattleConfig {
    return this.config;
  }

  private buildDefaultOptions(cfg: PollBattleConfig): Array<{ id: string; label: string; votes: number }> {
    if (cfg.mode === "battle") {
      return [
        { id: "left", label: cfg.leftLabel, votes: 50 },
        { id: "right", label: cfg.rightLabel, votes: 50 },
      ];
    }
    const labels = cfg.optionsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_POLL_OPTIONS);
    const finalLabels = labels.length >= 2 ? labels : ["选项 1", "选项 2"];
    return finalLabels.map((label, idx) => ({
      id: `opt-${idx + 1}`,
      label,
      votes: 0,
    }));
  }

  startPoll(
    title?: string,
    optionLabels?: string[],
    durationSec?: number,
    now = Date.now(),
  ): PollBattleSnapshot {
    const cleanLabels = (optionLabels ?? [])
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_POLL_OPTIONS);
    const opts =
      cleanLabels.length >= 2
        ? cleanLabels.map((label, idx) => ({ id: `opt-${idx + 1}`, label, votes: 0 }))
        : this.buildDefaultOptions({ ...this.config, mode: "poll" });
    this.active = true;
    this.finished = false;
    this.mode = "poll";
    this.title = (title ?? "").trim() || this.config.title;
    this.options = opts;
    this.voters.clear();
    this.lastWinnerId = "";
    this.lastWinnerLabel = "";
    const dur = Math.min(300, Math.max(10, Math.round(durationSec ?? this.config.durationSec)));
    this.startedAt = now;
    this.endsAt = now + dur * 1000;
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }

  startBattle(
    title?: string,
    leftLabel?: string,
    rightLabel?: string,
    durationSec?: number,
    now = Date.now(),
  ): PollBattleSnapshot {
    this.active = true;
    this.finished = false;
    this.mode = "battle";
    this.title = (title ?? "").trim() || this.config.title;
    this.options = [
      { id: "left", label: (leftLabel ?? "").trim() || this.config.leftLabel, votes: 50 },
      { id: "right", label: (rightLabel ?? "").trim() || this.config.rightLabel, votes: 50 },
    ];
    this.voters.clear();
    this.lastWinnerId = "";
    this.lastWinnerLabel = "";
    const dur = Math.min(300, Math.max(10, Math.round(durationSec ?? this.config.durationSec)));
    this.startedAt = now;
    this.endsAt = now + dur * 1000;
    const snap = this.snapshot(now);
    this.callbacks.onStateChanged?.(snap);
    return snap;
  }

  stop(now = Date.now()): void {
    this.active = false;
    this.finished = false;
    this.voters.clear();
    this.lastWinnerId = "";
    this.lastWinnerLabel = "";
    this.options = this.buildDefaultOptions(this.config);
    this.emitChange(now);
  }

  recordChat(userId: string, text: string, now = Date.now()): boolean {
    if (!this.active || this.mode !== "poll") return false;
    const trimmed = text.trim();
    const match = trimmed.match(/^([1-8])(?:[\s。.!！)]|$)/);
    if (!match) return false;
    const idx = Number(match[1]) - 1;
    if (idx < 0 || idx >= this.options.length) return false;

    const uid = userId || `anon-${now}`;
    const prevIdx = this.voters.get(uid);
    if (prevIdx !== undefined) {
      if (!this.config.allowVoteSwitch || prevIdx === idx) return false;
      this.options[prevIdx].votes = Math.max(0, this.options[prevIdx].votes - 1);
    }
    this.voters.set(uid, idx);
    this.options[idx].votes += 1;
    this.emitChange(now);
    return true;
  }

  recordGift(giftName: string, count = 1, diamondCount = 1, now = Date.now()): boolean {
    if (!this.active || this.mode !== "battle" || this.options.length < 2) return false;
    const lower = giftName.trim().toLowerCase();
    const leftTokens = splitTokens(this.config.leftKeywords);
    const rightTokens = splitTokens(this.config.rightKeywords);
    let sideIdx: number;
    if (leftTokens.some((tok) => lower.includes(tok))) {
      sideIdx = 0;
    } else if (rightTokens.some((tok) => lower.includes(tok))) {
      sideIdx = 1;
    } else {
      // 未匹配关键词时按奇数/偶数礼物价值动态分配
      sideIdx = Math.round(diamondCount) % 2 === 0 ? 1 : 0;
    }
    const power = Math.max(
      this.config.battleStepPerGift,
      Math.round(Math.max(1, count) * Math.max(1, Math.min(50, diamondCount || 1)) * 0.5),
    );
    this.options[sideIdx].votes += power;
    this.emitChange(now);
    return true;
  }

  tick(now = Date.now()): PollBattleSnapshot | null {
    if (!this.active) return null;
    if (now >= this.endsAt) {
      this.active = false;
      this.finished = true;
      const sorted = [...this.options].sort((a, b) => b.votes - a.votes);
      const top = sorted[0];
      this.lastWinnerId = top?.id ?? "";
      this.lastWinnerLabel = top?.label ?? "";
      const snap = this.snapshot(now);
      this.callbacks.onFinished?.(snap);
      this.callbacks.onStateChanged?.(snap);
      return snap;
    }
    return this.snapshot(now);
  }

  snapshot(now = Date.now()): PollBattleSnapshot {
    const baseOpts = this.options.length > 0 ? this.options : this.buildDefaultOptions(this.config);
    const total = baseOpts.reduce((sum, item) => sum + item.votes, 0);
    const options: PollOptionState[] = baseOpts.map((item) => ({
      id: item.id,
      label: item.label,
      votes: item.votes,
      ratio: total > 0 ? item.votes / total : 1 / Math.max(1, baseOpts.length),
    }));
    const remainingSec = this.active ? Math.max(0, Math.ceil((this.endsAt - now) / 1000)) : 0;
    const durationSec =
      this.endsAt > this.startedAt
        ? Math.max(1, Math.round((this.endsAt - this.startedAt) / 1000))
        : this.config.durationSec;
    return {
      active: this.active,
      finished: this.finished,
      mode: this.active || this.finished ? this.mode : this.config.mode,
      title: (this.title || this.config.title).trim(),
      options,
      totalVotes: total,
      remainingSec,
      durationSec,
      winnerId: this.lastWinnerId,
      winnerLabel: this.lastWinnerLabel,
      updatedAt: now,
    };
  }

  private emitChange(now: number): void {
    this.callbacks.onStateChanged?.(this.snapshot(now));
  }
}

export interface PollBattleHostHooks {
  pushState: (snap: PollBattleSnapshot | null) => void;
  onFinished?: (snap: PollBattleSnapshot) => void;
}

class PollBattleManager {
  private activeOnStage = false;
  private hooks: PollBattleHostHooks | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly engine = new PollBattleEngine({
    onStateChanged: (snap) => {
      if (this.activeOnStage) this.hooks?.pushState(snap);
    },
    onFinished: (snap) => {
      if (this.activeOnStage) this.hooks?.onFinished?.(snap);
    },
  });

  configureHost(hooks: PollBattleHostHooks): void {
    this.hooks = hooks;
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (this.activeOnStage) this.engine.tick(Date.now());
      }, 1000);
    }
  }

  syncDecorations(decorations: AvatarDecoration[]): void {
    const decor = decorations.find(
      (item) => item.kind === "plugin" && item.pluginId === "poll-battle" && item.enabled,
    );
    if (!decor) {
      this.activeOnStage = false;
      this.hooks?.pushState(null);
      return;
    }
    this.activeOnStage = true;
    this.engine.configure(decor.pluginConfig);
  }

  isActive(): boolean {
    return this.activeOnStage;
  }

  startPoll(title?: string, options?: string[], durationSec?: number): void {
    this.engine.startPoll(title, options, durationSec, Date.now());
  }

  startBattle(title?: string, leftLabel?: string, rightLabel?: string, durationSec?: number): void {
    this.engine.startBattle(title, leftLabel, rightLabel, durationSec, Date.now());
  }

  stop(): void {
    this.engine.stop(Date.now());
  }

  recordChat(userId: string, text: string): boolean {
    if (!this.activeOnStage) return false;
    return this.engine.recordChat(userId, text, Date.now());
  }

  recordGift(giftName: string, count = 1, diamondCount = 1): boolean {
    if (!this.activeOnStage) return false;
    return this.engine.recordGift(giftName, count, diamondCount, Date.now());
  }

  snapshot(): PollBattleSnapshot {
    return this.engine.snapshot(Date.now());
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const pollBattleManager = new PollBattleManager();
