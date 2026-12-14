import type { AvatarDecoration } from "../link";
import type { LivePlatform } from "../plugins/feed";
import type { BehaviorTrigger, TriggerKind } from "./types";

export interface PluginDisplayMeta {
  id: string;
  label: string;
  color: string;
  alwaysEnabled?: boolean;
}

export const PLUGIN_DISPLAY_META: Record<string, PluginDisplayMeta> = {
  gift: { id: "gift", label: "礼物互动", color: "#e878a0" },
  "goal-bar": { id: "goal-bar", label: "全民充能条", color: "#f06595" },
  "dance-queue": { id: "dance-queue", label: "舞蹈点播台", color: "#e86aa0" },
  "vip-spotlight": { id: "vip-spotlight", label: "VIP荣耀位", color: "#d97706" },
  subtitle: { id: "subtitle", label: "AI 字幕", color: "#e8a23c" },
  danmaku: { id: "danmaku", label: "弹幕字幕", color: "#5b8ce8" },
  songlist: { id: "songlist", label: "点歌台", color: "#9a6ee8" },
  clock: { id: "clock", label: "直播时间", color: "#4ab8a0" },
  "poll-battle": { id: "poll-battle", label: "投票拔河", color: "#0284c7" },
  "gaze-follow": { id: "gaze-follow", label: "眼神跟随", color: "#38bdf8" },
  stage: { id: "stage", label: "舞台演出", color: "#6c7ae0", alwaysEnabled: true },
};

export interface CategoryPluginMeta {
  kind: TriggerKind | "song";
  label: string;
  shortPluginLabel: string;
  primaryPlugins: string[];
  syncNote: string;
}

export interface BehaviorCategoryProfile extends CategoryPluginMeta {
  kind: TriggerKind;
  defaultCount: number;
  minCount: number;
  maxCount: number;
  countLabel: string;
  stylePresets: string[];
}

export const ALL_CHOREOGRAPHABLE_KINDS: TriggerKind[] = [
  "gift",
  "keyword",
  "like_milestone",
  "chat_surge",
  "goal_reached",
  "enter",
  "follow",
  "timer",
];

export const BEHAVIOR_CATEGORY_PROFILES: Record<TriggerKind, BehaviorCategoryProfile> = {
  gift: {
    kind: "gift",
    label: "礼物",
    shortPluginLabel: "礼物互动",
    primaryPlugins: ["gift"],
    syncNote: "自动同步到「礼物互动」价目表与连击高亮，可联动充能条 / VIP荣耀位 / 舞蹈点播台",
    defaultCount: 6,
    minCount: 3,
    maxCount: 10,
    countLabel: "礼物档位",
    stylePresets: [
      "二次元可爱高频互动（小礼投喂+表情，中礼贴纸，大礼火焰+热舞）",
      "高燃舞台蹦迪（节奏感强、连击音效升调、全屏粒子+全民充能狂热）",
      "搞笑砸脸整活（砸番茄/枕头+敲头音效+震屏特写+困倦反差）",
      "海外 TikTok 欧美高能（轻快跟拍、Ink/Galaxy 爆发+VIP 飞卡致谢）",
    ],
  },
  keyword: {
    kind: "keyword",
    label: "弹幕关键词",
    shortPluginLabel: "礼物互动 · 弹幕",
    primaryPlugins: ["gift", "danmaku"],
    syncNote: "开启关键词上墙时同步展示于「礼物互动」菜单，由实时弹幕触发演出、点歌或点舞",
    defaultCount: 5,
    minCount: 2,
    maxCount: 8,
    countLabel: "关键词条数",
    stylePresets: [
      "甜宠玩梗互动（抱抱/贴贴/变身/跳舞口令，动作表情丰富）",
      "整活砸脸投喂（喂零食、敲头砸番茄、带搞笑音效与震屏）",
      "高燃口令氛围（打call/666/冲刺，推动充能条与霓虹粒子）",
      "轻量表情反应（克制不刷屏，仅轻音效与微表情呼应）",
    ],
  },
  like_milestone: {
    kind: "like_milestone",
    label: "点赞里程碑",
    shortPluginLabel: "充能条 · 礼物互动",
    primaryPlugins: ["gift", "goal-bar"],
    syncNote: "自动同步到「礼物互动」玩法菜单，达成赞数节点时同步推进「全民充能条」与活力回血",
    defaultCount: 3,
    minCount: 1,
    maxCount: 5,
    countLabel: "里程碑档位",
    stylePresets: [
      "阶梯递增激励（100赞回血+充能，500赞粒子特写，2000赞热舞爆发）",
      "轻量高频回血（低门槛快速恢复活体状态并持续暖场充能）",
      "大赞狂热爆发（专注千赞高潮点，触发火焰与全民狂热时刻）",
    ],
  },
  chat_surge: {
    kind: "chat_surge",
    label: "弹幕暴涨",
    shortPluginLabel: "弹幕 · 充能条",
    primaryPlugins: ["danmaku", "goal-bar"],
    syncNote: "监测短时弹幕刷屏密度，氛围高潮时联动「全民充能条」狂热与镜头火焰特效",
    defaultCount: 2,
    minCount: 1,
    maxCount: 3,
    countLabel: "密度档位",
    stylePresets: [
      "高燃炸场狂热（弹幕刷屏即推镜震屏、火焰爆发并进入全民狂热）",
      "蹦迪霓虹节奏（满屏弹幕触发 disco 闪光灯与欢呼）",
      "可爱尖叫特写（活力满格觉醒+开心表演出镜）",
    ],
  },
  goal_reached: {
    kind: "goal_reached",
    label: "充能达成",
    shortPluginLabel: "全民充能条",
    primaryPlugins: ["goal-bar", "gift"],
    syncNote: "承接「全民充能条」满格狂热 / 倒计时达成事件，并同步展示于「礼物互动」菜单",
    defaultCount: 2,
    minCount: 1,
    maxCount: 3,
    countLabel: "达成方案",
    stylePresets: [
      "终极火焰热舞大招（满格触发金色火焰+礼花粒子+热舞+觉醒台词）",
      "全场欢呼满血觉醒（全屏高光镜头+活力唤醒+VIP致谢字幕）",
      "倒计时续命反差（续命成功傲娇喘气卖萌+庆祝撒花）",
    ],
  },
  enter: {
    kind: "enter",
    label: "观众进场",
    shortPluginLabel: "VIP荣耀位 · AI字幕",
    primaryPlugins: ["vip-spotlight", "subtitle"],
    syncNote: "轻量欢迎新观众与老粉，配合「VIP荣耀位」回归提示与「AI 字幕」防刷屏呈现",
    defaultCount: 1,
    minCount: 1,
    maxCount: 2,
    countLabel: "进场方案",
    stylePresets: [
      "温柔轻量欢迎（低打扰轻音效+微笑挥手+{user}欢迎字幕）",
      "元气挥手问好（亲切元气迎宾+{user}字幕与小幅回血）",
      "高冷简短致意（极简提示音+轻微点头关注）",
    ],
  },
  follow: {
    kind: "follow",
    label: "新增关注",
    shortPluginLabel: "礼物互动 · AI字幕",
    primaryPlugins: ["gift", "subtitle"],
    syncNote: "同步展示于「礼物互动」菜单，新增关注时弹出「AI 字幕」致谢并小幅推进充能条",
    defaultCount: 1,
    minCount: 1,
    maxCount: 3,
    countLabel: "关注方案",
    stylePresets: [
      "暖心礼花感谢（叮咚音效+爱心投喂+感谢{user}字幕+充能加速）",
      "傲娇反差宠粉（害羞贴纸+{user}傲娇感谢语）",
      "高频元气比心（干净欢快、不抢麦不长停顿）",
    ],
  },
  timer: {
    kind: "timer",
    label: "定时",
    shortPluginLabel: "AI字幕 · 舞台",
    primaryPlugins: ["subtitle", "stage"],
    syncNote: "按错峰秒数循环触发，暖场话术同步输出到「AI 字幕」并带动活体困倦卖萌与头饰切换",
    defaultCount: 3,
    minCount: 1,
    maxCount: 5,
    countLabel: "定时条数",
    stylePresets: [
      "场控催赞催关（错峰提醒点关注、点赞充能与换装互动）",
      "困倦卖萌求互动（间隔切换 sleepy 状态求投喂唤醒）",
      "温柔深夜陪伴（安静换气泡贴纸与温和问候字幕）",
    ],
  },
};

export const SONG_PLUGIN_META: CategoryPluginMeta = {
  kind: "song",
  label: "弹幕点歌",
  shortPluginLabel: "点歌台",
  primaryPlugins: ["songlist", "subtitle"],
  syncNote: "直接同步到舞台「点歌台」队列，并在演唱/播放时通过「AI 字幕」展示提示",
};

export const CATEGORY_PLUGIN_META: Record<TriggerKind | "song", CategoryPluginMeta> = {
  ...BEHAVIOR_CATEGORY_PROFILES,
  song: SONG_PLUGIN_META,
};

export interface ResolvedPluginBadge {
  id: string;
  label: string;
  color: string;
  enabled: boolean;
  primary: boolean;
}

function enabledPluginIds(decorations: AvatarDecoration[]): Set<string> {
  return new Set(
    decorations
      .filter((d) => d.kind === "plugin" && d.enabled && d.pluginId)
      .map((d) => String(d.pluginId)),
  );
}

function makeBadge(id: string, enabledSet: Set<string>, primary: boolean): ResolvedPluginBadge | null {
  const meta = PLUGIN_DISPLAY_META[id];
  if (!meta) return null;
  return {
    id: meta.id,
    label: meta.label,
    color: meta.color,
    enabled: Boolean(meta.alwaysEnabled) || enabledSet.has(meta.id),
    primary,
  };
}

/** 获取某个分类主要服务的舞台插件列表及当前开启状态 */
export function resolveCategoryPlugins(
  kind: TriggerKind | "song",
  decorations: AvatarDecoration[] = [],
): ResolvedPluginBadge[] {
  const enabledSet = enabledPluginIds(decorations);
  const meta = CATEGORY_PLUGIN_META[kind];
  if (!meta) return [];
  const badges: ResolvedPluginBadge[] = [];
  for (const pluginId of meta.primaryPlugins) {
    const badge = makeBadge(pluginId, enabledSet, true);
    if (badge) badges.push(badge);
  }
  return badges;
}

/** 精确识别单条触发器在当前步骤下会同步驱动哪些插件 */
export function resolveTriggerPlugins(
  trigger: BehaviorTrigger,
  decorations: AvatarDecoration[] = [],
): ResolvedPluginBadge[] {
  const enabledSet = enabledPluginIds(decorations);
  const picked = new Map<string, boolean>(); // pluginId -> isPrimary

  const add = (id: string, primary: boolean) => {
    const prev = picked.get(id);
    if (prev === undefined || (!prev && primary)) {
      picked.set(id, primary);
    }
  };

  // 分类自身直接服务的插件
  if (trigger.kind === "gift" || trigger.kind === "keyword" || trigger.kind === "like_milestone" || trigger.kind === "follow") {
    add("gift", true);
  }
  if (trigger.kind === "goal_reached") {
    add("goal-bar", true);
    add("gift", false);
  }
  if (trigger.kind === "chat_surge") {
    add("danmaku", true);
  }
  if (trigger.kind === "enter") {
    add("vip-spotlight", true);
  }

  let hasStageOnly = false;
  for (const step of trigger.steps) {
    if (step.kind === "plugin_fx") {
      if (step.pluginFxAction === "vip_spotlight") add("vip-spotlight", true);
      else if (step.pluginFxAction === "dance_vip") add("dance-queue", true);
      else add("goal-bar", true);
    } else if (step.kind === "dance") {
      add("dance-queue", true);
    } else if (step.kind === "subtitle" || (step.kind === "perform" && Boolean(step.text?.trim()))) {
      add("subtitle", trigger.kind === "enter" || trigger.kind === "timer" || trigger.kind === "follow");
    } else if (step.kind === "song") {
      add("songlist", true);
    } else {
      hasStageOnly = true;
    }
  }

  if (picked.size === 0 || (trigger.kind === "timer" && hasStageOnly)) {
    add("stage", picked.size === 0);
  }

  const out: ResolvedPluginBadge[] = [];
  for (const [id, primary] of picked.entries()) {
    const badge = makeBadge(id, enabledSet, primary);
    if (badge) out.push(badge);
  }
  return out;
}

export function summarizeTriggerCondition(
  trigger: BehaviorTrigger,
  platform: LivePlatform = "douyin",
  diamond?: number,
): string {
  switch (trigger.kind) {
    case "gift":
      return diamond !== undefined
        ? `${diamond} ${platform === "tiktok" ? "币/钻" : "钻"}`
        : trigger.minCombo && trigger.minCombo > 1
          ? `连击 ×${trigger.minCombo}`
          : "礼物触发";
    case "keyword":
      return trigger.match ? `关键词：${trigger.match}` : "任意弹幕";
    case "like_milestone":
      return `每满 ${trigger.threshold ?? 100} 赞`;
    case "chat_surge":
      return `${trigger.windowSec ?? 10}秒 ≥${trigger.threshold ?? 15}条`;
    case "goal_reached":
      return trigger.match.trim() ? `目标：${trigger.match.trim()}` : "充能满格/达成";
    case "enter":
      return "观众进场";
    case "follow":
      return "新增关注";
    case "timer":
      return `每隔 ${trigger.intervalSec ?? 180}秒`;
  }
}
