import { inject, reactive, type InjectionKey } from "vue";
import { emit } from "@tauri-apps/api/event";

import { currentLinkage } from "../link";
import { computeGiftTier } from "../behaviors/types";
import { pluginContext } from "./context";

/**
 * 功能插件数据总线：直播事件（弹幕/礼物/AI 回复）→ 插件画布组件。
 * 主窗口维护 mainFeed（预览直接注入）；皮套窗口是独立 webview，
 * 通过 "avatar-plugin-data" 事件同步一份本地副本，两端的插件组件用同一 inject key 读取。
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
  kind: "ai" | "tts";
  ts: number;
}

export interface PluginFeed {
  danmaku: DanmakuItem[];
  gifts: GiftItem[];
  subtitles: SubtitleItem[];
}

export type FeedChannel = keyof PluginFeed;

/** 各通道上限：超出丢弃最旧，防止长时间直播撑爆内存与推送量 */
const FEED_CAPS: Record<FeedChannel, number> = {
  danmaku: 50,
  gifts: 20,
  subtitles: 5,
};

export function createFeed(): PluginFeed {
  return reactive<PluginFeed>({ danmaku: [], gifts: [], subtitles: [] });
}

/** 主窗口（装扮台预览）使用的全局数据源 */
export const mainFeed = createFeed();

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

export async function pushSubtitle(text: string, kind: SubtitleItem["kind"] = "ai"): Promise<void> {
  if (!text.trim()) return;
  const item: SubtitleItem = { id: nextId(), text, kind, ts: Date.now() };
  append(mainFeed, "subtitles", item);
  await emit("avatar-plugin-data", { channel: "subtitles", item });
}

/* ---------- 皮套窗口：接收广播，写入本地副本 ---------- */

export function applyRemoteItem(feed: PluginFeed, channel: FeedChannel, item: unknown): void {
  if (!item || typeof item !== "object") return;
  append(feed, channel, item as never);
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
    await pluginContext.burst("confetti", tier.durationMs);
  }
}
