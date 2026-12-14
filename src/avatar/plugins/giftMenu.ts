import type { UiIconName } from "../../components/UiIcon.vue";
import type { BehaviorStep, BehaviorTrigger, TriggerKind } from "../behaviors/types";
import type { GiftComboState, LivePlatform } from "./feed";

export interface GiftMenuConfig {
  title: string;
  showTriggers: boolean;
  maxItems: number;
  showKeywords: boolean;
  compact: boolean;
}

export interface GiftMenuItem {
  id: string;
  kind: TriggerKind;
  icon: string;
  iconKey: UiIconName;
  triggerText: string;
  rawMatch: string;
  summary: string;
  matchTokens: string[];
  minCombo: number;
}

export interface ActiveMenuCombo {
  count: number;
  user: string;
  isHot: boolean;
}

export function normalizeGiftMenuConfig(raw: Record<string, unknown> | undefined): GiftMenuConfig {
  const cfg = raw ?? {};
  const maxNum = Number(cfg.maxItems);
  return {
    title: typeof cfg.title === "string" && cfg.title.trim() ? cfg.title.trim().slice(0, 24) : "礼物互动",
    showTriggers: cfg.showTriggers !== false,
    maxItems: Number.isFinite(maxNum) ? Math.min(12, Math.max(3, Math.round(maxNum))) : 7,
    showKeywords: cfg.showKeywords !== false,
    compact: cfg.compact === true,
  };
}

function pickIcon(trigger: BehaviorTrigger): string {
  const text = `${trigger.label} ${trigger.match}`.toLowerCase();
  if (text.includes("玫瑰") || text.includes("rose") || text.includes("鲜花")) return "🌹";
  if (text.includes("心") || text.includes("heart")) return "❤️";
  if (text.includes("火箭") || text.includes("rocket")) return "🚀";
  if (text.includes("蛋糕") || text.includes("cake")) return "🎂";
  if (text.includes("啤酒") || text.includes("beer")) return "🍺";
  if (text.includes("赞") || text.includes("like")) return "👍";
  if (trigger.steps.some((s) => s.kind === "flame_burst")) return "🔥";
  if (trigger.steps.some((s) => s.kind === "dance")) return "💃";
  if (trigger.steps.some((s) => s.kind === "camera_fx")) return "📸";
  if (trigger.steps.some((s) => s.kind === "song")) return "🎵";
  if (trigger.steps.some((s) => s.kind === "throw")) return "🎯";
  if (trigger.steps.some((s) => s.kind === "prop")) return "👑";
  if (trigger.steps.some((s) => s.kind === "sfx")) return "🔊";
  if (trigger.steps.some((s) => s.kind === "burst")) return "🎉";
  return "✨";
}

function pickIconKey(trigger: BehaviorTrigger): UiIconName {
  const text = `${trigger.label} ${trigger.match}`.toLowerCase();
  if (text.includes("心") || text.includes("heart")) return "heart";
  if (text.includes("赞") || text.includes("like")) return "thumbs-up";
  if (trigger.steps.some((s) => s.kind === "flame_burst")) return "flame";
  if (trigger.steps.some((s) => s.kind === "dance")) return "dance";
  if (trigger.steps.some((s) => s.kind === "camera_fx")) return "camera";
  if (trigger.steps.some((s) => s.kind === "song")) return "music";
  if (trigger.steps.some((s) => s.kind === "throw")) return "target";
  if (trigger.steps.some((s) => s.kind === "prop")) return "crown";
  if (trigger.steps.some((s) => s.kind === "sfx")) return "volume";
  if (trigger.steps.some((s) => s.kind === "vitality")) return "bolt";
  if (trigger.steps.some((s) => s.kind === "plugin_fx" || s.kind === "burst")) return "sparkles";
  return trigger.kind === "gift" ? "gift" : "sparkles";
}

export function summarizeStep(step: BehaviorStep): string {
  switch (step.kind) {
    case "sfx":
      return "连击音效";
    case "camera_fx":
      return step.cameraAction === "shake"
        ? "震屏"
        : step.cameraAction === "zoom_punch"
          ? "推脸特写"
          : step.cameraAction === "disco"
            ? "霓虹律动"
            : step.cameraAction === "glitch"
              ? "故障特效"
              : "镜头高光";
    case "flame_burst":
      return "火焰觉醒";
    case "dance":
      return "跳热舞";
    case "burst":
      if (step.effect === "fireworks") return "放烟花";
      if (step.effect === "confetti") return "撒礼花";
      return "特效爆发";
    case "song":
      return "点歌";
    case "subtitle":
      return "上屏字幕";
    case "throw":
      return step.throwMode === "feed"
        ? "投喂美食"
        : step.throwMode === "kiss"
          ? "甜蜜飞吻"
          : "物理砸脸";
    case "prop":
      return "佩戴限时贴纸";
    case "vitality":
      if (step.vitalityAction === "awaken") return "活体觉醒";
      if (step.vitalityAction === "revive") return "满血复活";
      if (step.vitalityAction === "normal") return "恢复日常待机";
      if (step.vitalityAction === "sleepy") return "困倦卖萌";
      if (step.vitalityAction === "hyper") return "元气亢奋";
      if (step.vitalityAction === "shy") return "害羞脸红";
      if (step.vitalityAction === "pout") return "委屈嘟嘴";
      if (step.vitalityAction === "hungry") return "馋嘴求投喂";
      if (step.vitalityAction === "dizzy") return "晕头转向";
      if (step.vitalityAction === "cozy") return "慵懒治愈";
      if (step.vitalityAction === "proud") return "得意臭屁";
      if (step.vitalityAction === "focused") return "专注倾听";
      return `活力+${step.vitalityAmount ?? 20}`;
    case "plugin_fx":
      if (step.pluginFxAction === "goal_fever") return "全民狂热";
      if (step.pluginFxAction === "vip_spotlight") return "VIP飞卡致谢";
      if (step.pluginFxAction === "dance_vip") return "VIP插队热舞";
      return `充能+${step.pluginFxAmount ?? 25}%`;
    case "perform":
    default:
      if (step.motion) return step.motion;
      if (step.expression) return `${step.expression}表情`;
      if (step.text?.trim()) return "专属语音回应";
      return "互动反应";
  }
}

export function summarizeSteps(steps: BehaviorStep[]): string {
  const parts: string[] = [];
  for (const step of steps) {
    const label = summarizeStep(step);
    if (!parts.includes(label)) parts.push(label);
    if (parts.length >= 2) break;
  }
  return parts.join(" + ") || "惊喜反应";
}

function tokensOf(match: string): string[] {
  return match
    .split(/[,，、]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

const DOUYIN_TO_TIKTOK: Record<string, string> = {
  小心心: "Heart",
  比心: "Finger Heart",
  玫瑰: "Rose",
  鲜花: "Rose",
  大啤酒: "Beer",
  啤酒: "Beer",
  棒棒糖: "Lollipop",
  墨镜: "Sunglasses",
  跑车: "Sports Car",
  火箭: "Galaxy",
  嘉年华: "Galaxy",
  蛋糕: "Doughnut",
};

const TIKTOK_TO_DOUYIN: Record<string, string> = {
  heart: "小心心",
  "heart me": "小心心",
  "finger heart": "比心",
  "hand heart": "比心",
  rose: "玫瑰",
  beer: "大啤酒",
  lollipop: "棒棒糖",
  sunglasses: "墨镜",
  "sports car": "跑车",
  galaxy: "嘉年华",
  rocket: "火箭",
  doughnut: "蛋糕",
};

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 从多别名触发词（如 "玫瑰,Rose,鲜花"）里按当前直播平台挑选单个礼物名称。
 */
export function pickDisplayGiftName(
  rawMatch: string,
  fallbackLabel: string,
  platform: LivePlatform = "douyin",
  officialGiftNames?: Set<string>,
): string {
  const tokens = rawMatch
    .split(/[,，、]+/)
    .map((item) => item.trim())
    .filter((item) => item && item !== "*");
  if (!tokens.length) {
    return fallbackLabel.trim() || "礼物";
  }

  if (platform === "tiktok") {
    const latin = tokens.filter((t) => !CJK_RE.test(t));
    if (latin.length > 0) {
      if (officialGiftNames && officialGiftNames.size > 0) {
        const officialHit = latin.find((t) => officialGiftNames.has(t.toLowerCase()));
        if (officialHit) return officialHit;
      }
      return latin[0];
    }
    const first = tokens[0];
    return DOUYIN_TO_TIKTOK[first] ?? DOUYIN_TO_TIKTOK[first.toLowerCase()] ?? first;
  }

  const cjk = tokens.filter((t) => CJK_RE.test(t));
  if (cjk.length > 0) {
    if (officialGiftNames && officialGiftNames.size > 0) {
      const officialHit = cjk.find((t) => officialGiftNames.has(t.toLowerCase()));
      if (officialHit) return officialHit;
    }
    return cjk[0];
  }
  const first = tokens[0];
  return TIKTOK_TO_DOUYIN[first.toLowerCase()] ?? first;
}

export function extractGiftMenuItems(
  triggers: BehaviorTrigger[],
  rawConfig?: Record<string, unknown>,
  platform: LivePlatform = "douyin",
  officialGiftNames?: Set<string>,
): GiftMenuItem[] {
  const cfg = normalizeGiftMenuConfig(rawConfig);
  const allowed = new Set<TriggerKind>(["gift", "like_milestone", "goal_reached"]);
  if (cfg.showKeywords) {
    allowed.add("keyword");
    allowed.add("follow");
  }

  const prioritized = [...triggers]
    .filter((trigger) => trigger.enabled && allowed.has(trigger.kind))
    .sort((a, b) => {
      const rank = (k: TriggerKind) => (k === "gift" ? 0 : k === "like_milestone" ? 1 : k === "goal_reached" ? 2 : 3);
      return rank(a.kind) - rank(b.kind);
    });

  return prioritized.slice(0, cfg.maxItems).map((trigger) => {
    const minCombo = Math.max(1, trigger.minCombo ?? 1);
    let triggerText = trigger.match.trim() || trigger.label.trim();
    if (trigger.kind === "gift") {
      const displayName = pickDisplayGiftName(
        trigger.match,
        trigger.label,
        platform,
        officialGiftNames,
      );
      triggerText = minCombo > 1 ? `${displayName} ×${minCombo}` : displayName;
    } else if (trigger.kind === "like_milestone") {
      triggerText = `每满 ${trigger.threshold ?? 100} 赞`;
    } else if (trigger.kind === "goal_reached") {
      triggerText = trigger.label || "充能达成";
    } else if (trigger.kind === "follow") {
      triggerText = trigger.label || "关注主播";
    }
    return {
      id: trigger.id,
      kind: trigger.kind,
      icon: pickIcon(trigger),
      iconKey: pickIconKey(trigger),
      triggerText,
      rawMatch: trigger.match,
      summary: summarizeSteps(trigger.steps),
      matchTokens: tokensOf(trigger.match),
      minCombo,
    };
  });
}

export function matchComboForItem(
  item: GiftMenuItem,
  combos: Record<string, GiftComboState> | undefined,
  now = Date.now(),
  highlightWindowMs = 3500,
): ActiveMenuCombo | null {
  if (!combos || item.kind !== "gift") return null;
  let best: GiftComboState | null = null;
  for (const combo of Object.values(combos)) {
    if (now - combo.updatedAt > highlightWindowMs) continue;
    const giftLower = combo.giftName.trim().toLowerCase();
    const hitByTriggerId = combo.triggerIds.includes(item.id);
    const hitByToken =
      item.matchTokens.includes("*") ||
      item.matchTokens.some((tok) => giftLower === tok || (tok.endsWith("*") && giftLower.startsWith(tok.slice(0, -1))));
    if (!hitByTriggerId && !hitByToken) continue;
    if (combo.count < item.minCombo) continue;
    if (!best || combo.updatedAt > best.updatedAt) {
      best = combo;
    }
  }
  if (!best) return null;
  return {
    count: best.count,
    user: best.user,
    isHot: now - best.updatedAt <= highlightWindowMs,
  };
}
