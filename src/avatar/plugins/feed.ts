import { inject, reactive, type InjectionKey } from "vue";
import { emit } from "@tauri-apps/api/event";

import { currentLinkage } from "../link";
import { computeGiftTier, type BehaviorTrigger } from "../behaviors/types";
import { pluginContext } from "./context";
import type { DanceQueueSnapshot } from "./danceQueue";
import type { PollBattleSnapshot } from "./pollBattle";
import type { VipSpotlightSnapshot } from "./vipSpotlight";

export type { PollBattleSnapshot, VipSpotlightSnapshot };

/**
 * 功能插件数据总线：直播事件（弹幕/礼物/AI 回复）与交互状态（触发器清单/连击/充能条）→ 插件画布组件。
 * 主窗口维护 mainFeed（预览直接注入）；皮套窗口是独立 webview，
 * 通过 Tauri 事件同步一份本地副本，两端的插件组件用同一 inject key 读取。
 */

export interface DanmakuItem {
  id: string;
  user: string;
  text: string;
  ts: number;
}

export interface GiftItem {
  id: string;
  user: string;
  giftName: string;
  count: number;
  ts: number;
}

export interface SubtitleItem {
  id: string;
  text: string;
  translation?: string;
  kind: "ai" | "tts";
  ts: number;
}

export interface GiftComboState {
  key: string;
  giftName: string;
  user: string;
  count: number;
  totalDiamonds: number;
  triggerIds: string[];
  ended: boolean;
  updatedAt: number;
}

export interface GoalRuntimeState {
  mode: "charge" | "countdown";
  title: string;
  current: number;
  target: number;
  ratio: number;
  feverActive: boolean;
  feverRemainingSec: number;
  feverDurationSec: number;
  countdownRemainingSec: number;
  countdownMaxSec: number;
  expired: boolean;
  lastContributor: string;
  lastDeltaText: string;
  updatedAt: number;
}

export type LivePlatform = "douyin" | "tiktok" | "bilibili" | "xiaohongshu";

export function detectLivePlatform(params: {
  roomUrl?: string;
  platformInput?: string;
  selectedPlatform?: string;
  connectedPlatform?: string;
  connectedState?: string;
}): LivePlatform {
  const isValid = (p: unknown): p is LivePlatform =>
    p === "douyin" || p === "tiktok" || p === "bilibili" || p === "xiaohongshu";

  if (
    params.connectedState &&
    params.connectedState !== "disconnected" &&
    isValid(params.connectedPlatform)
  ) {
    return params.connectedPlatform;
  }

  const matchUrlPlatform = (candidate: unknown): LivePlatform | null => {
    const raw = String(candidate ?? "").trim().toLowerCase();
    if (!raw) return null;
    if (raw.includes("tiktok.com") || raw.startsWith("@")) return "tiktok";
    if (raw.includes("bilibili.com") || raw.includes("b23.tv")) return "bilibili";
    if (raw.includes("xiaohongshu.com") || raw.includes("xhslink.com")) return "xiaohongshu";
    if (raw.includes("douyin.com")) return "douyin";
    return null;
  };

  const fromInput = matchUrlPlatform(params.platformInput);
  if (fromInput) return fromInput;

  if (isValid(params.selectedPlatform) && params.selectedPlatform !== "douyin") {
    return params.selectedPlatform;
  }

  const fromRoomUrl = matchUrlPlatform(params.roomUrl);
  if (fromRoomUrl) return fromRoomUrl;

  if (isValid(params.selectedPlatform)) {
    return params.selectedPlatform;
  }
  return "douyin";
}

export interface PluginFeed {
  platform: LivePlatform;
  danmaku: DanmakuItem[];
  gifts: GiftItem[];
  subtitles: SubtitleItem[];
  triggers: BehaviorTrigger[];
  giftCombos: Record<string, GiftComboState>;
  goalState: GoalRuntimeState | null;
  danceQueue: DanceQueueSnapshot | null;
  pollBattle: PollBattleSnapshot | null;
  vipSpotlight: VipSpotlightSnapshot | null;
}

export type FeedChannel = "danmaku" | "gifts" | "subtitles";

/** 各通道上限：超出丢弃最旧，防止长时间直播撑爆内存与推送量 */
const FEED_CAPS: Record<FeedChannel, number> = {
  danmaku: 50,
  gifts: 20,
  subtitles: 5,
};

export function createFeed(): PluginFeed {
  return reactive<PluginFeed>({
    platform: "douyin",
    danmaku: [],
    gifts: [],
    subtitles: [],
    triggers: [],
    giftCombos: {},
    goalState: null,
    danceQueue: null,
    pollBattle: null,
    vipSpotlight: null,
  });
}

/** 主窗口（装扮台预览）使用的全局数据源（挂在 globalThis 上防止 Vite HMR 热重载清空触发器状态） */
const MAIN_FEED_GLOBAL_KEY = "__liveAgentLinkMainFeed__";
const globalStore = globalThis as Record<string, unknown>;
export const mainFeed: PluginFeed =
  (globalStore[MAIN_FEED_GLOBAL_KEY] as PluginFeed | undefined) ??
  ((globalStore[MAIN_FEED_GLOBAL_KEY] = createFeed()) as PluginFeed);
if (!mainFeed.platform) {
  mainFeed.platform = "douyin";
}

/** 画布上的插件组件用 inject 读取宿主（主窗口 or 皮套窗口）提供的 feed */
export const pluginFeedKey: InjectionKey<PluginFeed> = Symbol("plugin-feed");

let seq = 0;
function nextId(): string {
  seq += 1;
  return `pf-${Date.now().toString(36)}-${seq.toString(36)}`;
}

/** 上限内追加一条数据 */
function append<T>(feed: PluginFeed, channel: FeedChannel, item: T): void {
  const list = feed[channel] as T[];
  list.push(item);
  const cap = FEED_CAPS[channel];
  if (list.length > cap) list.splice(0, list.length - cap);
}

/* ---------- 主窗口写入：更新本地 feed 并广播到皮套窗口 ---------- */

export async function pushDanmaku(user: string, text: string): Promise<void> {
  if (!text.trim()) return;
  const item: DanmakuItem = { id: nextId(), user: user || "观众", text, ts: Date.now() };
  append(mainFeed, "danmaku", item);
  await emit("avatar-plugin-data", { channel: "danmaku", item });
}

export async function pushGift(user: string, giftName: string, count: number): Promise<void> {
  if (!giftName.trim()) return;
  const item: GiftItem = { id: nextId(), user: user || "观众", giftName, count: Math.max(1, count || 1), ts: Date.now() };
  append(mainFeed, "gifts", item);
  await emit("avatar-plugin-data", { channel: "gifts", item });
}

export async function pushSubtitle(
  text: string,
  kind: SubtitleItem["kind"] = "ai",
  translation?: string,
): Promise<void> {
  if (!text.trim()) return;
  const cleanTrans = translation?.trim() || undefined;
  const item: SubtitleItem = {
    id: nextId(),
    text,
    ...(cleanTrans ? { translation: cleanTrans } : {}),
    kind,
    ts: Date.now(),
  };
  append(mainFeed, "subtitles", item);
  await emit("avatar-plugin-data", { channel: "subtitles", item });
}

const hasTauriIpc = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** 同步当前生效的直播平台到插件数据源（主窗口 + 皮套窗口） */
export async function syncLivePlatform(platform: LivePlatform): Promise<void> {
  mainFeed.platform = platform;
  if (!hasTauriIpc) return;
  try {
    await emit("avatar-platform-sync", platform);
  } catch {
    /* 忽略非宿主预览环境 */
  }
}

/** 同步启用的行为触发器清单到价目表插件（主窗口 + 皮套窗口） */
export async function syncBehaviorFeed(triggers: BehaviorTrigger[]): Promise<void> {
  const snapshot = triggers.map((t) => ({ ...t }));
  mainFeed.triggers = snapshot;
  await emit("avatar-behaviors-sync", snapshot);
}

/** 推送礼物连击脉冲（用于 gift-menu 对应行弹跳与 ×N 徽章） */
export async function pushGiftCombo(state: GiftComboState): Promise<void> {
  applyGiftComboToFeed(mainFeed, state);
  await emit("avatar-gift-combo", state);
}

/** 推送全民充能条 / 倒计时状态 */
export async function pushGoalState(state: GoalRuntimeState | null): Promise<void> {
  mainFeed.goalState = state ? { ...state } : null;
  await emit("avatar-goal-state", mainFeed.goalState);
}

/** 推送点舞队列状态 */
export async function pushDanceQueueState(snapshot: DanceQueueSnapshot | null): Promise<void> {
  mainFeed.danceQueue = snapshot
    ? { current: snapshot.current ? { ...snapshot.current } : null, queue: [...snapshot.queue], totalPlayed: snapshot.totalPlayed }
    : null;
  await emit("avatar-dance-queue", mainFeed.danceQueue);
}

/** 推送投票 / 阵营拔河状态 */
export async function pushPollBattleState(snapshot: PollBattleSnapshot | null): Promise<void> {
  mainFeed.pollBattle = snapshot
    ? {
        ...snapshot,
        options: snapshot.options.map((item) => ({ ...item })),
      }
    : null;
  await emit("avatar-poll-battle", mainFeed.pollBattle);
}

/** 推送 VIP 荣耀榜与头像飞卡状态 */
export async function pushVipSpotlightState(snapshot: VipSpotlightSnapshot | null): Promise<void> {
  mainFeed.vipSpotlight = snapshot
    ? {
        top3: snapshot.top3.map((item) => ({ ...item })),
        spotlightCard: snapshot.spotlightCard ? { ...snapshot.spotlightCard } : null,
        welcomeBanner: snapshot.welcomeBanner ? { ...snapshot.welcomeBanner } : null,
        updatedAt: snapshot.updatedAt,
      }
    : null;
  await emit("avatar-vip-spotlight", mainFeed.vipSpotlight);
}

/* ---------- 皮套窗口：接收广播，写入本地副本 ---------- */

export function applyRemoteItem(feed: PluginFeed, channel: FeedChannel, item: unknown): void {
  if (!item || typeof item !== "object") return;
  append(feed, channel, item as never);
}

export function applyRemotePlatform(feed: PluginFeed, platform: unknown): void {
  if (
    platform === "douyin" ||
    platform === "tiktok" ||
    platform === "bilibili" ||
    platform === "xiaohongshu"
  ) {
    feed.platform = platform;
  }
}

export function applyRemoteBehaviors(feed: PluginFeed, triggers: unknown): void {
  if (!Array.isArray(triggers)) return;
  feed.triggers = triggers.filter((item): item is BehaviorTrigger => !!item && typeof item === "object");
}

export function applyGiftComboToFeed(feed: PluginFeed, state: unknown): void {
  if (!state || typeof state !== "object") return;
  const combo = state as GiftComboState;
  if (!combo.key) return;
  feed.giftCombos[combo.key] = { ...combo };
  const keys = Object.keys(feed.giftCombos);
  if (keys.length > 40) {
    const now = Date.now();
    for (const k of keys) {
      if (now - feed.giftCombos[k].updatedAt > 15_000) {
        delete feed.giftCombos[k];
      }
    }
  }
}

export function applyRemoteGoalState(feed: PluginFeed, state: unknown): void {
  if (state === null) {
    feed.goalState = null;
    return;
  }
  if (!state || typeof state !== "object") return;
  feed.goalState = { ...(state as GoalRuntimeState) };
}

export function applyRemoteDanceQueueState(feed: PluginFeed, snapshot: unknown): void {
  if (snapshot === null) {
    feed.danceQueue = null;
    return;
  }
  if (!snapshot || typeof snapshot !== "object") return;
  const s = snapshot as DanceQueueSnapshot;
  feed.danceQueue = {
    current: s.current ? { ...s.current } : null,
    queue: Array.isArray(s.queue) ? s.queue.map((item) => ({ ...item })) : [],
    totalPlayed: Number(s.totalPlayed ?? 0) || 0,
  };
}

export function applyRemotePollBattleState(feed: PluginFeed, snapshot: unknown): void {
  if (snapshot === null) {
    feed.pollBattle = null;
    return;
  }
  if (!snapshot || typeof snapshot !== "object") return;
  const s = snapshot as PollBattleSnapshot;
  feed.pollBattle = {
    ...s,
    options: Array.isArray(s.options) ? s.options.map((item) => ({ ...item })) : [],
  };
}

export function applyRemoteVipSpotlightState(feed: PluginFeed, snapshot: unknown): void {
  if (snapshot === null) {
    feed.vipSpotlight = null;
    return;
  }
  if (!snapshot || typeof snapshot !== "object") return;
  const s = snapshot as VipSpotlightSnapshot;
  feed.vipSpotlight = {
    top3: Array.isArray(s.top3) ? s.top3.map((item) => ({ ...item })) : [],
    spotlightCard: s.spotlightCard ? { ...s.spotlightCard } : null,
    welcomeBanner: s.welcomeBanner ? { ...s.welcomeBanner } : null,
    updatedAt: Number(s.updatedAt ?? 0) || 0,
  };
}

/* ---------- 礼物互动编排：礼物事件 → 已配置的动作/表情 ---------- */

export interface GiftMapping {
  gift: string;
  actionType: "motion" | "expression";
  action: string;
  /** 礼物图标：内置 emoji 预设，或上传图片压成的 data:image/png;base64 */
  icon?: string;
  /** 皮套窗口里图标后显示的文字（描述）；留空时按「显示礼物名称」开关回落到 gift */
  desc?: string;
}

/**
 * 收到礼物时执行编排：遍历画布上所有已启用的「礼物互动」插件，
 * 命中礼物名（忽略大小写与首尾空格）的映射依次触发动作/表情。
 */
export async function dispatchGiftChoreography(
  giftName: string,
  count = 1,
  diamondCount = 0,
): Promise<void> {
  const name = giftName.trim().toLowerCase();
  if (!name) return;
  const tier = computeGiftTier(count, diamondCount);
  void emit("avatar-mood-boost", { energy: tier.moodEnergy, valence: tier.moodEnergy });
  const decorations = currentLinkage().decorations;
  for (const decor of decorations) {
    if (decor.kind !== "plugin" || decor.pluginId !== "gift" || !decor.enabled) continue;
    const mappings = (decor.pluginConfig?.mappings ?? []) as GiftMapping[];
    for (const mapping of mappings) {
      if (!mapping.action || mapping.gift?.trim().toLowerCase() !== name) continue;
      // 统一走插件出口：无文本只做表演，与触发器共用同一套限流与回落规则
      await pluginContext.perform(
        mapping.actionType === "motion"
          ? { motion: mapping.action, intensity: tier.tier === "large" ? 0.95 : 0.7 }
          : { expression: mapping.action, intensity: tier.tier === "large" ? 0.95 : 0.7 },
      );
    }
  }
  if (tier.tier !== "small") {
    await pluginContext.burst("confetti", tier.durationMs, tier.burstScale);
  }
}
