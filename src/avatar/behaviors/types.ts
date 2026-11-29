import type { ActingPlan } from "../acting/types";

/**
 * 行为插件（阶段三/四）：把「直播事件 → 一段可编排的表演」从硬编码的
 * 礼物动作映射里抽出来，统一成可编辑的触发器 + 步骤列表。
 *
 * 阶段三只做礼物竖切，阶段四扩展关键词/进场/关注/定时，并提供导入导出。
 * 所有步骤最终都走 PluginContext 的三个出口：perform / burst / subtitle。
 */

/** 触发条件类型 */
export type TriggerKind = "gift" | "keyword" | "enter" | "follow" | "timer";

export type BehaviorStepKind = "perform" | "dance" | "burst" | "subtitle" | "song";

export interface BehaviorStep {
  id: string;
  kind: BehaviorStepKind;
  /** perform：交给统一回复队列的播报文本；subtitle：字幕文本 */
  text?: string;
  /** perform：情绪基线（neutral/happy/...） */
  emotion?: string;
  /** perform：表情文件名（去后缀，空为不触发） */
  expression?: string | null;
  /** perform：动作文件名（空为不触发） */
  motion?: string | null;
  /** perform：0~1 表演强度 */
  intensity?: number;
  /** perform：语义微表情计划（可选） */
  acting?: ActingPlan | null;
  /** burst：内置粒子效果 id（见 AVATAR_EFFECTS） */
  effect?: string;
  /** burst：持续毫秒 */
  durationMs?: number;
  /** dance：视频舞蹈 id 或名称 */
  danceId?: string;
  /** song：固定歌名；留空时从命中消息里取关键词之后的剩余内容 */
  songName?: string;
  songMode?: "listen" | "sing";
  /** 该步骤相对上一步的延迟毫秒 */
  delayMs?: number;
}

export interface BehaviorTrigger {
  id: string;
  kind: TriggerKind;
  /** 面板上显示的名称 */
  label: string;
  /**
   * 匹配串：
   * gift = 礼物名（逗号分隔多个，支持 * 通配）；
   * keyword = 弹幕关键词（逗号分隔，命中任意一个）；
   * enter/follow/timer = 忽略。
   */
  match: string;
  enabled: boolean;
  /** 同一触发器两次执行的最小间隔（秒） */
  cooldownSec: number;
  /** timer 专用：固定间隔（秒） */
  intervalSec: number;
  steps: BehaviorStep[];
}

export interface BehaviorSettings {
  enabled: boolean;
  triggers: BehaviorTrigger[];
  /** 是否已完成旧「礼物互动」映射迁移；避免用户清空触发器后被反复迁移 */
  migrated?: boolean;
}

/** 一次待匹配的直播事件 */
export interface BehaviorEvent {
  /** gift / keyword(弹幕) / enter / follow */
  kind: Exclude<TriggerKind, "timer">;
  giftName?: string;
  /** 礼物数量与价值，用于分级爆发强度与氛围增益 */
  count?: number;
  diamondCount?: number;
  text?: string;
  /** 点歌等需要观众身份的步骤用 */
  userName?: string;
  userId?: string;
  /** 用来做去重的稳定标识（平台事件 id；缺省时按内容哈希并带 TTL） */
  eventId?: string;
}

export type GiftTier = "small" | "medium" | "large";

export function computeGiftTier(count = 1, diamondCount = 0): {
  tier: GiftTier;
  burstScale: number;
  durationMs: number;
  moodEnergy: number;
} {
  const safeCount = Math.max(1, Number.isFinite(count) ? count : 1);
  const score = Math.max(safeCount, Number.isFinite(diamondCount) ? diamondCount : 0);
  if (score >= 100 || safeCount >= 10) {
    return { tier: "large", burstScale: 1.6, durationMs: 4200, moodEnergy: 0.35 };
  }
  if (score >= 10 || safeCount >= 3) {
    return { tier: "medium", burstScale: 1.25, durationMs: 3000, moodEnergy: 0.18 };
  }
  return { tier: "small", burstScale: 1, durationMs: 2200, moodEnergy: 0.08 };
}

/** 步骤执行时可用的上下文（消息原文、观众身份） */
export interface BehaviorStepContext {
  text?: string;
  userName?: string;
  userId?: string;
}

  /** 触发器执行时的宿主出口（由 host.ts 实现） */
export interface BehaviorHost {
  perform(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  dance(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  burst(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  subtitle(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  song(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
}

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  gift: "礼物",
  keyword: "弹幕关键词",
  enter: "观众进场",
  follow: "新增关注",
  timer: "定时",
};

export const STEP_LABELS: Record<BehaviorStepKind, string> = {
  perform: "表演",
  dance: "视频舞蹈",
  burst: "粒子特效",
  subtitle: "字幕",
  song: "点歌",
};

export const DEFAULT_BEHAVIOR_SETTINGS: BehaviorSettings = {
  enabled: true,
  triggers: [],
  migrated: false,
};

let seq = 0;
/** 本地唯一 id：时间戳 + 递增序号，避免同一毫秒内批量创建时撞车 */
export function behaviorId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export function createBehaviorStep(kind: BehaviorStepKind): BehaviorStep {
  const step: BehaviorStep = { id: behaviorId("step"), kind };
  if (kind === "perform") {
    step.text = "";
    step.emotion = "neutral";
    step.expression = null;
    step.motion = null;
    step.intensity = 0.6;
    step.acting = null;
  } else if (kind === "dance") {
    step.danceId = "";
  } else if (kind === "burst") {
    step.effect = "confetti";
    step.durationMs = 2400;
  } else if (kind === "song") {
    step.songName = "";
  } else {
    step.text = "";
  }
  return step;
}

export function createBehaviorTrigger(kind: TriggerKind): BehaviorTrigger {
  return {
    id: behaviorId("trigger"),
    kind,
    label: TRIGGER_LABELS[kind],
    match: "",
    enabled: true,
    cooldownSec: kind === "gift" ? 5 : 8,
    intervalSec: kind === "timer" ? 600 : 0,
    steps: [createBehaviorStep("perform")],
  };
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num * 10) / 10));
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeActing(raw: unknown): ActingPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<ActingPlan>;
  const gaze = typeof value.gaze === "string" ? value.gaze : "center";
  const gesture = typeof value.gesture === "string" ? value.gesture : "none";
  const beats = Array.isArray(value.beats)
    ? value.beats
        .filter((beat) => beat && typeof beat === "object")
        .slice(0, 12)
        .map((beat) => ({
          at: clampNum((beat as { at?: unknown }).at, 0, 1, 0.5),
          action: typeof (beat as { action?: unknown }).action === "string" ? (beat as { action: ActingPlan["beats"][number]["action"] }).action : "nod",
          strength: clampNum((beat as { strength?: unknown }).strength, 0, 1, 0.6),
        }))
    : [];
  return { gaze: gaze as ActingPlan["gaze"], gesture: gesture as ActingPlan["gesture"], beats };
}

export function normalizeBehaviorStep(raw: unknown): BehaviorStep | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BehaviorStep>;
  const kind: BehaviorStepKind =
    value.kind === "dance" || value.kind === "burst" || value.kind === "subtitle" || value.kind === "song"
      ? value.kind
      : "perform";
  const step: BehaviorStep = {
    id: typeof value.id === "string" && value.id ? value.id : behaviorId("step"),
    kind,
    delayMs: clampNum(value.delayMs, 0, 60000, 0),
  };
  if (kind === "perform") {
    step.text = cleanText(value.text).slice(0, 400);
    step.emotion = typeof value.emotion === "string" && value.emotion ? value.emotion : "neutral";
    step.expression = typeof value.expression === "string" && value.expression ? value.expression : null;
    step.motion = typeof value.motion === "string" && value.motion ? value.motion : null;
    step.intensity = clampNum(value.intensity, 0, 1, 0.6);
    step.acting = normalizeActing(value.acting);
  } else if (kind === "dance") {
    step.danceId = cleanText(value.danceId).trim().slice(0, 80);
  } else if (kind === "burst") {
    step.effect = typeof value.effect === "string" && value.effect ? value.effect : "confetti";
    step.durationMs = clampNum(value.durationMs, 400, 15000, 2400);
  } else if (kind === "song") {
    step.songName = cleanText(value.songName).slice(0, 100);
    step.songMode = value.songMode === "sing" ? "sing" : value.songMode === "listen" ? "listen" : undefined;
  } else {
    step.text = cleanText(value.text).slice(0, 200);
  }
  return step;
}

export function normalizeBehaviorTrigger(raw: unknown): BehaviorTrigger | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BehaviorTrigger>;
  const kind: TriggerKind =
    value.kind === "keyword" || value.kind === "enter" || value.kind === "follow" || value.kind === "timer"
      ? value.kind
      : "gift";
  const steps = Array.isArray(value.steps)
    ? value.steps.map(normalizeBehaviorStep).filter((step): step is BehaviorStep => !!step).slice(0, 12)
    : [];
  return {
    id: typeof value.id === "string" && value.id ? value.id : behaviorId("trigger"),
    kind,
    label: typeof value.label === "string" && value.label ? value.label.slice(0, 24) : TRIGGER_LABELS[kind],
    match: cleanText(value.match).slice(0, 120),
    enabled: value.enabled !== false,
    cooldownSec: clampNum(value.cooldownSec, 0, 600, kind === "gift" ? 5 : 8),
    intervalSec: clampNum(value.intervalSec, 0, 86400, kind === "timer" ? 600 : 0),
    steps: steps.length ? steps : [createBehaviorStep("perform")],
  };
}

export function normalizeBehaviorSettings(raw: unknown): BehaviorSettings {
  const value = (raw ?? {}) as Partial<BehaviorSettings>;
  const triggers = Array.isArray(value.triggers)
    ? value.triggers.map(normalizeBehaviorTrigger).filter((trigger): trigger is BehaviorTrigger => !!trigger).slice(0, 50)
    : [];
  return {
    enabled: value.enabled !== false,
    triggers,
    migrated: value.migrated === true,
  };
}
