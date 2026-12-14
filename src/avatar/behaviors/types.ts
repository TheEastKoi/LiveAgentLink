import type { ActingPlan } from "../acting/types";
import { CAMERA_FX_ACTIONS, normalizeCameraAction, type CameraFxAction } from "../camera/fx";
import { FLAME_PRESETS, type FlamePresetId } from "../flame/types";
import {
  normalizeThrowableAssetId,
  type ThrowableAssetId,
  type ThrowableMode,
} from "../physics/throwable";
import { normalizePropPresetId, resolvePropPreset, type PropPresetId } from "../props/types";

/**
 * 行为插件：把「直播事件 → 一段可编排的表演」统一成可编辑的触发器 + 多感官步骤列表。
 * Phase 1 扩展：sfx（连击升调音效）、camera_fx（震屏推镜滤镜）、flame_burst（限时火焰爆发），
 * 以及 gift 连击阶梯（minCombo / deferSpeechOnCombo）与聚合触发器（like_milestone / chat_surge / goal_reached）。
 */

/** 触发条件类型 */
export type TriggerKind =
  | "gift"
  | "keyword"
  | "enter"
  | "follow"
  | "timer"
  | "like_milestone"
  | "chat_surge"
  | "goal_reached";

export type VitalityStepAction =
  | "boost"
  | "revive"
  | "awaken"
  | "normal"
  | "sleepy"
  | "hyper"
  | "shy"
  | "pout"
  | "hungry"
  | "dizzy"
  | "cozy"
  | "proud"
  | "focused";
export type PluginFxAction = "goal_charge" | "goal_fever" | "vip_spotlight" | "dance_vip";

export const VITALITY_STEP_OPTIONS: { id: VitalityStepAction; label: string }[] = [
  { id: "boost", label: "恢复活力" },
  { id: "revive", label: "满血复活" },
  { id: "awaken", label: "满格觉醒" },
  { id: "normal", label: "日常待机" },
  { id: "sleepy", label: "困倦瞌睡" },
  { id: "hyper", label: "元气亢奋" },
  { id: "shy", label: "害羞脸红" },
  { id: "pout", label: "委屈嘟嘴" },
  { id: "hungry", label: "馋嘴求投喂" },
  { id: "dizzy", label: "晕头转向" },
  { id: "cozy", label: "慵懒治愈" },
  { id: "proud", label: "得意臭屁" },
  { id: "focused", label: "专注倾听" },
];

export const PLUGIN_FX_OPTIONS: { id: PluginFxAction; label: string; pluginId: string }[] = [
  { id: "goal_charge", label: "充能条加速", pluginId: "goal-bar" },
  { id: "goal_fever", label: "全民狂热时刻", pluginId: "goal-bar" },
  { id: "vip_spotlight", label: "VIP 飞卡致谢", pluginId: "vip-spotlight" },
  { id: "dance_vip", label: "点舞 VIP 插队", pluginId: "dance-queue" },
];

export type BehaviorStepKind =
  | "perform"
  | "dance"
  | "burst"
  | "subtitle"
  | "song"
  | "sfx"
  | "camera_fx"
  | "flame_burst"
  | "throw"
  | "prop"
  | "vitality"
  | "plugin_fx";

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
  /** burst / camera_fx / flame_burst：持续毫秒 */
  durationMs?: number;
  /** dance：视频舞蹈 id 或名称 */
  danceId?: string;
  /** song：固定歌名；留空时从命中消息里取关键词之后的剩余内容 */
  songName?: string;
  songMode?: "listen" | "sing";
  /** sfx：音效 id、音量与连击升调步长 */
  sfxId?: string;
  sfxVolume?: number;
  comboPitchStep?: number;
  sfxCustomDataUrl?: string;
  /** camera_fx：镜头动作与强度 */
  cameraAction?: CameraFxAction;
  cameraStrength?: number;
  /** flame_burst：预设火焰配色、强度与锐度 */
  flamePreset?: Exclude<FlamePresetId, "custom">;
  flameIntensity?: number;
  flameSharpness?: number;
  /** throw：物理投掷物砸脸或投喂 */
  throwAssetId?: ThrowableAssetId;
  throwMode?: ThrowableMode;
  throwCount?: number;
  /** prop：限时佩戴道具或情绪气泡 */
  propId?: PropPresetId;
  /** vitality：活体状态调节 */
  vitalityAction?: VitalityStepAction;
  vitalityAmount?: number;
  /** plugin_fx：舞台插件联动效果（充能条/VIP飞卡/点舞插队） */
  pluginFxAction?: PluginFxAction;
  pluginFxAmount?: number;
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
   * goal_reached = 目标模式/名称过滤（留空匹配所有目标达成）；
   * enter/follow/timer/like_milestone/chat_surge = 忽略。
   */
  match: string;
  enabled: boolean;
  /** 同一触发器两次执行的最小间隔（秒） */
  cooldownSec: number;
  /** timer 专用：固定间隔（秒） */
  intervalSec: number;
  /** gift 专用：连击阈值阶梯（1=每次触发；10=本轮连击达10触发一次） */
  minCombo?: number;
  /** gift 专用：连击期间仅刷新视听反馈，连击结束后汇总播报一次感谢语音 */
  deferSpeechOnCombo?: boolean;
  /** like_milestone / chat_surge 专用：累计点赞步长 或 窗口内弹幕数阈值 */
  threshold?: number;
  /** chat_surge 专用：统计窗口秒数 */
  windowSec?: number;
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
  kind: "gift" | "keyword" | "enter" | "follow" | "like" | "goal_reached";
  giftName?: string;
  /** 礼物数量与价值，用于分级爆发强度与氛围增益 */
  count?: number;
  diamondCount?: number;
  /** 点赞数量（like 事件） */
  likeCount?: number;
  /** 充能条 / 倒计时目标信息（goal_reached 事件） */
  goalName?: string;
  goalMode?: "charge" | "countdown";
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

/** 步骤执行时可用的上下文（消息原文、观众身份、连击与聚合快照） */
export interface BehaviorStepContext {
  text?: string;
  userName?: string;
  userId?: string;
  giftName?: string;
  count?: number;
  diamondCount?: number;
  comboCount?: number;
  comboKey?: string;
  giftTier?: ReturnType<typeof computeGiftTier>;
  likeTotal?: number;
  chatRate?: number;
  goalName?: string;
}

/** 触发器执行时的宿主出口（由 host.ts 实现） */
export interface BehaviorHost {
  perform(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  dance(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  burst(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  subtitle(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  song(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  sfx(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  camera_fx(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  flame_burst(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  throw(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  prop(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  vitality?(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
  plugin_fx?(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): Promise<void>;
}

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  gift: "礼物",
  keyword: "弹幕关键词",
  enter: "观众进场",
  follow: "新增关注",
  timer: "定时",
  like_milestone: "点赞里程碑",
  chat_surge: "弹幕暴涨",
  goal_reached: "充能达成",
};

export const STEP_LABELS: Record<BehaviorStepKind, string> = {
  perform: "表演",
  dance: "视频舞蹈",
  burst: "粒子特效",
  subtitle: "字幕",
  song: "点歌",
  sfx: "音效",
  camera_fx: "镜头特效",
  flame_burst: "火焰爆发",
  throw: "物理投掷",
  prop: "贴纸/气泡",
  vitality: "活体状态",
  plugin_fx: "插件联动",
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

/** 替换播报/字幕模板里的动态变量（{user} / {gift} / {count} / {likeTotal} / {goal}） */
export function formatBehaviorTemplate(template: string, context: BehaviorStepContext): string {
  if (!template) return "";
  const user = context.userName?.trim() || "老板";
  const gift = context.giftName?.trim() || "礼物";
  const count = String(context.comboCount ?? context.count ?? 1);
  const likeTotal = String(context.likeTotal ?? 0);
  const goal = context.goalName?.trim() || "充能目标";
  return template
    .replace(/\{user\}/g, user)
    .replace(/\{gift\}/g, gift)
    .replace(/\{count\}/g, count)
    .replace(/\{likeTotal\}/g, likeTotal)
    .replace(/\{goal\}/g, goal);
}

const VALID_FLAME_PRESETS = new Set<string>(FLAME_PRESETS.map((p) => p.id));

function normalizeFlamePreset(raw: unknown): Exclude<FlamePresetId, "custom"> {
  return typeof raw === "string" && VALID_FLAME_PRESETS.has(raw)
    ? (raw as Exclude<FlamePresetId, "custom">)
    : "fire";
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
  } else if (kind === "sfx") {
    step.sfxId = "coin_combo";
    step.sfxVolume = 0.85;
    step.comboPitchStep = 0.06;
  } else if (kind === "camera_fx") {
    step.cameraAction = "zoom_punch";
    step.cameraStrength = 1;
    step.durationMs = 3200;
  } else if (kind === "flame_burst") {
    step.flamePreset = "fire";
    step.flameIntensity = 1.65;
    step.flameSharpness = 0.88;
    step.durationMs = 5000;
  } else if (kind === "throw") {
    step.throwAssetId = "tomato";
    step.throwMode = "hit";
    step.throwCount = 1;
  } else if (kind === "prop") {
    step.propId = "crown";
    step.durationMs = 15_000;
  } else if (kind === "vitality") {
    step.vitalityAction = "boost";
    step.vitalityAmount = 20;
  } else if (kind === "plugin_fx") {
    step.pluginFxAction = "goal_charge";
    step.pluginFxAmount = 25;
    step.danceId = "";
  } else {
    step.text = "";
  }
  return step;
}

export function createBehaviorTrigger(kind: TriggerKind): BehaviorTrigger {
  const defaultCooldown =
    kind === "gift" ? 5 : kind === "like_milestone" ? 2 : kind === "chat_surge" ? 15 : kind === "goal_reached" ? 5 : 8;
  const trigger: BehaviorTrigger = {
    id: behaviorId("trigger"),
    kind,
    label: TRIGGER_LABELS[kind],
    match: "",
    enabled: true,
    cooldownSec: defaultCooldown,
    intervalSec: kind === "timer" ? 600 : 0,
    steps: [createBehaviorStep(kind === "goal_reached" ? "flame_burst" : "perform")],
  };
  if (kind === "gift") {
    trigger.minCombo = 1;
    trigger.deferSpeechOnCombo = false;
  } else if (kind === "like_milestone") {
    trigger.threshold = 100;
  } else if (kind === "chat_surge") {
    trigger.threshold = 8;
    trigger.windowSec = 10;
  }
  return trigger;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num * 10) / 10));
}

function clampNum2(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num * 100) / 100));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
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
          action:
            typeof (beat as { action?: unknown }).action === "string"
              ? (beat as { action: ActingPlan["beats"][number]["action"] }).action
              : "nod",
          strength: clampNum((beat as { strength?: unknown }).strength, 0, 1, 0.6),
        }))
    : [];
  return { gaze: gaze as ActingPlan["gaze"], gesture: gesture as ActingPlan["gesture"], beats };
}

const VALID_STEP_KINDS: ReadonlySet<string> = new Set<BehaviorStepKind>([
  "perform",
  "dance",
  "burst",
  "subtitle",
  "song",
  "sfx",
  "camera_fx",
  "flame_burst",
  "throw",
  "prop",
  "vitality",
  "plugin_fx",
]);

const VALID_VITALITY_ACTIONS = new Set<string>(VITALITY_STEP_OPTIONS.map((opt) => opt.id));
const VALID_PLUGIN_FX_ACTIONS = new Set<string>([
  "goal_charge",
  "goal_fever",
  "vip_spotlight",
  "dance_vip",
]);

export function normalizeBehaviorStep(raw: unknown): BehaviorStep | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BehaviorStep>;
  const kind: BehaviorStepKind =
    typeof value.kind === "string" && VALID_STEP_KINDS.has(value.kind)
      ? (value.kind as BehaviorStepKind)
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
  } else if (kind === "sfx") {
    step.sfxId = typeof value.sfxId === "string" && value.sfxId ? value.sfxId.slice(0, 40) : "coin_combo";
    step.sfxVolume = clampNum2(value.sfxVolume, 0, 1.5, 0.85);
    step.comboPitchStep = clampNum2(value.comboPitchStep, 0, 0.3, 0.06);
    if (
      typeof value.sfxCustomDataUrl === "string" &&
      value.sfxCustomDataUrl.startsWith("data:audio/") &&
      value.sfxCustomDataUrl.length < 1_500_000
    ) {
      step.sfxCustomDataUrl = value.sfxCustomDataUrl;
    }
  } else if (kind === "camera_fx") {
    step.cameraAction = normalizeCameraAction(value.cameraAction);
    step.cameraStrength = clampNum2(value.cameraStrength, 0.1, 1.5, 1);
    const defaultCamMs =
      CAMERA_FX_ACTIONS.find((item) => item.id === step.cameraAction)?.defaultDurationMs ?? 1400;
    step.durationMs = clampInt(value.durationMs, 200, 8000, defaultCamMs);
  } else if (kind === "flame_burst") {
    step.flamePreset = normalizeFlamePreset(value.flamePreset);
    step.flameIntensity = clampNum2(value.flameIntensity, 0.3, 2.0, 1.65);
    step.flameSharpness = clampNum2(value.flameSharpness, 0.2, 1.0, 0.88);
    step.durationMs = clampInt(value.durationMs, 500, 60000, 5000);
  } else if (kind === "throw") {
    step.throwAssetId = normalizeThrowableAssetId(value.throwAssetId);
    step.throwMode =
      value.throwMode === "feed" ? "feed" : value.throwMode === "kiss" ? "kiss" : "hit";
    step.throwCount = clampInt(value.throwCount, 1, 12, 1);
  } else if (kind === "prop") {
    step.propId = normalizePropPresetId(value.propId);
    const defaultPropMs = resolvePropPreset(step.propId).defaultDurationMs;
    step.durationMs = clampInt(value.durationMs, 800, 300_000, defaultPropMs);
  } else if (kind === "vitality") {
    step.vitalityAction =
      typeof value.vitalityAction === "string" && VALID_VITALITY_ACTIONS.has(value.vitalityAction)
        ? (value.vitalityAction as VitalityStepAction)
        : "boost";
    step.vitalityAmount = clampInt(value.vitalityAmount, 5, 100, 20);
    if (value.durationMs !== undefined) {
      step.durationMs = clampInt(value.durationMs, 3000, 120_000, 25_000);
    }
  } else if (kind === "plugin_fx") {
    step.pluginFxAction =
      typeof value.pluginFxAction === "string" && VALID_PLUGIN_FX_ACTIONS.has(value.pluginFxAction)
        ? (value.pluginFxAction as PluginFxAction)
        : "goal_charge";
    step.pluginFxAmount = clampInt(value.pluginFxAmount, 5, 100, 25);
    step.danceId = cleanText(value.danceId).trim().slice(0, 80);
  } else {
    step.text = cleanText(value.text).slice(0, 200);
  }
  return step;
}

const VALID_TRIGGER_KINDS: ReadonlySet<string> = new Set<TriggerKind>([
  "gift",
  "keyword",
  "enter",
  "follow",
  "timer",
  "like_milestone",
  "chat_surge",
  "goal_reached",
]);

export function normalizeBehaviorTrigger(raw: unknown): BehaviorTrigger | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BehaviorTrigger>;
  const kind: TriggerKind =
    typeof value.kind === "string" && VALID_TRIGGER_KINDS.has(value.kind)
      ? (value.kind as TriggerKind)
      : "gift";
  const steps = Array.isArray(value.steps)
    ? value.steps.map(normalizeBehaviorStep).filter((step): step is BehaviorStep => !!step).slice(0, 12)
    : [];
  const trigger: BehaviorTrigger = {
    id: typeof value.id === "string" && value.id ? value.id : behaviorId("trigger"),
    kind,
    label: typeof value.label === "string" && value.label ? value.label.slice(0, 24) : TRIGGER_LABELS[kind],
    match: cleanText(value.match).slice(0, 120),
    enabled: value.enabled !== false,
    cooldownSec: clampNum(value.cooldownSec, 0, 600, kind === "gift" ? 5 : 8),
    intervalSec: clampNum(value.intervalSec, 0, 86400, kind === "timer" ? 600 : 0),
    steps: steps.length ? steps : [createBehaviorStep("perform")],
  };
  if (kind === "gift") {
    trigger.minCombo = clampInt(value.minCombo, 1, 9999, 1);
    trigger.deferSpeechOnCombo = value.deferSpeechOnCombo === true;
  } else if (kind === "like_milestone") {
    trigger.threshold = clampInt(value.threshold, 1, 1_000_000, 100);
  } else if (kind === "chat_surge") {
    trigger.threshold = clampInt(value.threshold, 2, 200, 8);
    trigger.windowSec = clampInt(value.windowSec, 3, 120, 10);
  }
  return trigger;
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
