import type { DouyinGiftCatalogItem } from "../../api";
import { BUILTIN_SFX_LIST, SFX_PRESET_IDS } from "../audio/sfx";
import { CAMERA_FX_ACTIONS, normalizeCameraAction } from "../camera/fx";
import { AVATAR_EFFECTS } from "../effects";
import { FLAME_PRESETS } from "../flame/types";
import type { AvatarDecoration } from "../link";
import { normalizeThrowableAssetId, THROWABLE_ASSETS } from "../physics/throwable";
import type { LivePlatform } from "../plugins/feed";
import { normalizePropPresetId, PROP_PRESETS } from "../props/types";
import { ALL_CHOREOGRAPHABLE_KINDS } from "./pluginMapping";
import {
  createBehaviorStep,
  normalizeBehaviorStep,
  normalizeBehaviorTrigger,
  PLUGIN_FX_OPTIONS,
  TRIGGER_LABELS,
  VITALITY_STEP_OPTIONS,
  type BehaviorStep,
  type BehaviorTrigger,
  type PluginFxAction,
  type TriggerKind,
  type VitalityStepAction,
} from "./types";

export interface DanceResourceItem {
  id: string;
  name: string;
}

export interface GiftChoreographyResourceCatalog {
  platform: LivePlatform;
  sfx: { id: string; label: string }[];
  cameraFx: { id: string; label: string }[];
  flamePresets: { id: string; label: string }[];
  throwables: { id: string; label: string }[];
  props: { id: string; label: string }[];
  bursts: { id: string; label: string }[];
  expressions: string[];
  motions: string[];
  dances: DanceResourceItem[];
  enabledPlugins: string[];
  vitalityActions: { id: VitalityStepAction; label: string }[];
  pluginFxActions: { id: PluginFxAction; label: string }[];
}

export interface ChoreographedGiftPlan {
  summary: string;
  triggers: BehaviorTrigger[];
  diamondMap: Record<string, number>;
  warnings: string[];
}

export interface ChoreographedBehaviorPlan extends ChoreographedGiftPlan {
  categories: TriggerKind[];
}

const DEFAULT_DOUYIN_GIFT_LADDER: DouyinGiftCatalogItem[] = [
  { id: "dy-1", name: "小心心", diamondCount: 1, iconUrl: "" },
  { id: "dy-2", name: "玫瑰", diamondCount: 1, iconUrl: "" },
  { id: "dy-3", name: "棒棒糖", diamondCount: 9, iconUrl: "" },
  { id: "dy-4", name: "大啤酒", diamondCount: 19, iconUrl: "" },
  { id: "dy-5", name: "墨镜", diamondCount: 99, iconUrl: "" },
  { id: "dy-6", name: "跑车", diamondCount: 1200, iconUrl: "" },
  { id: "dy-7", name: "火箭", diamondCount: 10001, iconUrl: "" },
  { id: "dy-8", name: "嘉年华", diamondCount: 30000, iconUrl: "" },
];

const DEFAULT_TIKTOK_GIFT_LADDER: DouyinGiftCatalogItem[] = [
  { id: "tt-1", name: "Heart", diamondCount: 1, iconUrl: "" },
  { id: "tt-2", name: "Rose", diamondCount: 1, iconUrl: "" },
  { id: "tt-3", name: "Finger Heart", diamondCount: 5, iconUrl: "" },
  { id: "tt-4", name: "Doughnut", diamondCount: 30, iconUrl: "" },
  { id: "tt-5", name: "Sunglasses", diamondCount: 199, iconUrl: "" },
  { id: "tt-6", name: "Galaxy", diamondCount: 1000, iconUrl: "" },
  { id: "tt-7", name: "Sports Car", diamondCount: 4999, iconUrl: "" },
  { id: "tt-8", name: "Lion", diamondCount: 29999, iconUrl: "" },
];

const DOUYIN_PREFERRED_ORDER = [
  "小心心",
  "玫瑰",
  "棒棒糖",
  "大啤酒",
  "啤酒",
  "蛋糕",
  "墨镜",
  "跑车",
  "火箭",
  "嘉年华",
];

const TIKTOK_PREFERRED_ORDER = [
  "Heart",
  "Rose",
  "Finger Heart",
  "Doughnut",
  "Perfume",
  "Hand Heart",
  "Sunglasses",
  "Corgi",
  "Galaxy",
  "Sports Car",
  "Lion",
];

export function buildGiftChoreographyResources(params: {
  platform: LivePlatform;
  expressions?: string[];
  motions?: string[];
  dances?: DanceResourceItem[];
  decorations?: AvatarDecoration[];
}): GiftChoreographyResourceCatalog {
  const enabledPlugins = Array.from(
    new Set(
      (params.decorations ?? [])
        .filter((d) => d.kind === "plugin" && d.enabled && d.pluginId)
        .map((d) => String(d.pluginId)),
    ),
  );
  const enabledSet = new Set(enabledPlugins);
  const pluginFxActions =
    enabledPlugins.length > 0
      ? PLUGIN_FX_OPTIONS.filter((opt) => enabledSet.has(opt.pluginId) || opt.pluginId === "goal-bar")
      : PLUGIN_FX_OPTIONS;

  return {
    platform: params.platform,
    sfx: BUILTIN_SFX_LIST.map((item) => ({ id: item.id, label: item.label })),
    cameraFx: CAMERA_FX_ACTIONS.map((item) => ({ id: item.id, label: item.label })),
    flamePresets: FLAME_PRESETS.map((item) => ({ id: item.id, label: item.label })),
    throwables: THROWABLE_ASSETS.map((item) => ({ id: item.id, label: item.label })),
    props: PROP_PRESETS.map((item) => ({ id: item.id, label: item.label })),
    bursts: AVATAR_EFFECTS.filter((item) => item.id !== "flame").map((item) => ({
      id: item.id,
      label: item.label,
    })),
    expressions: [...(params.expressions ?? [])].filter(Boolean).slice(0, 40),
    motions: [...(params.motions ?? [])].filter(Boolean).slice(0, 40),
    dances: (params.dances ?? []).filter((d) => Boolean(d?.id)).slice(0, 30),
    enabledPlugins,
    vitalityActions: VITALITY_STEP_OPTIONS.map((item) => ({ id: item.id, label: item.label })),
    pluginFxActions: pluginFxActions.map((item) => ({ id: item.id, label: item.label })),
  };
}

/**
 * 从当前平台礼物库中按钻石价值梯度挑选 N 个代表性礼物（低/中/高/豪礼均衡覆盖）。
 */
export function selectRepresentativeGifts(
  catalogItems: DouyinGiftCatalogItem[],
  platform: LivePlatform,
  tierCount = 6,
): DouyinGiftCatalogItem[] {
  const target = Math.min(10, Math.max(3, Math.round(tierCount)));
  const fallback = platform === "tiktok" ? DEFAULT_TIKTOK_GIFT_LADDER : DEFAULT_DOUYIN_GIFT_LADDER;
  const source = catalogItems.length > 0 ? catalogItems : fallback;
  const preferred = platform === "tiktok" ? TIKTOK_PREFERRED_ORDER : DOUYIN_PREFERRED_ORDER;

  const pool: DouyinGiftCatalogItem[] = [];
  const usedNames = new Set<string>();

  for (const name of preferred) {
    const hit = source.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (hit && !usedNames.has(hit.name.toLowerCase())) {
      pool.push(hit);
      usedNames.add(hit.name.toLowerCase());
    }
  }

  if (pool.length < target) {
    const sortedSource = [...source].sort((a, b) => a.diamondCount - b.diamondCount);
    const remaining = sortedSource.filter((item) => !usedNames.has(item.name.toLowerCase()));
    const need = target - pool.length;
    for (let i = 0; i < need && remaining.length > 0; i += 1) {
      const idx =
        need === 1 ? 0 : Math.min(remaining.length - 1, Math.round((i * (remaining.length - 1)) / (need - 1)));
      const candidate = remaining.splice(idx, 1)[0];
      if (candidate && !usedNames.has(candidate.name.toLowerCase())) {
        pool.push(candidate);
        usedNames.add(candidate.name.toLowerCase());
      }
    }
  }

  pool.sort((a, b) => a.diamondCount - b.diamondCount || a.name.localeCompare(b.name));
  if (pool.length <= target) {
    return pool;
  }

  // 从低价 1 钻到最高价豪礼按阶梯均匀采样，确保始终包含入门礼与压轴豪礼
  const sampled: DouyinGiftCatalogItem[] = [];
  const pickedIdx = new Set<number>();
  for (let i = 0; i < target; i += 1) {
    let idx = Math.round((i * (pool.length - 1)) / (target - 1));
    while (pickedIdx.has(idx) && idx + 1 < pool.length) idx += 1;
    pickedIdx.add(idx);
    sampled.push(pool[idx]);
  }
  return sampled.sort((a, b) => a.diamondCount - b.diamondCount || a.name.localeCompare(b.name));
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

/** 按资源白名单校验并修正单条动作步骤 */
function validateStepForCatalog(
  rawStep: unknown,
  catalog: GiftChoreographyResourceCatalog,
  label: string,
  warnings: string[],
): BehaviorStep | null {
  const normalized = normalizeBehaviorStep(rawStep);
  if (!normalized) return null;

  const exprSet = new Set(catalog.expressions);
  const motionSet = new Set(catalog.motions);
  const danceById = new Map(catalog.dances.map((d) => [d.id, d.id]));
  const danceByName = new Map(catalog.dances.map((d) => [d.name.toLowerCase(), d.id]));
  const burstSet = new Set(catalog.bursts.map((b) => b.id));
  const vitalitySet = new Set(catalog.vitalityActions.map((v) => v.id));
  const pluginFxSet = new Set(catalog.pluginFxActions.map((p) => p.id));
  const flameSet = new Set(catalog.flamePresets.map((f) => f.id));

  if (normalized.kind === "sfx") {
    if (!normalized.sfxId || !SFX_PRESET_IDS.has(normalized.sfxId)) {
      normalized.sfxId = "coin_combo";
    }
  } else if (normalized.kind === "camera_fx") {
    normalized.cameraAction = normalizeCameraAction(normalized.cameraAction);
  } else if (normalized.kind === "flame_burst") {
    if (!normalized.flamePreset || !flameSet.has(normalized.flamePreset)) {
      normalized.flamePreset = "fire";
    }
  } else if (normalized.kind === "throw") {
    normalized.throwAssetId = normalizeThrowableAssetId(normalized.throwAssetId);
  } else if (normalized.kind === "prop") {
    normalized.propId = normalizePropPresetId(normalized.propId);
  } else if (normalized.kind === "burst") {
    if (!normalized.effect || !burstSet.has(normalized.effect)) {
      normalized.effect = "confetti";
    }
  } else if (normalized.kind === "dance") {
    const rawDance = (normalized.danceId ?? "").trim();
    const resolved =
      danceById.get(rawDance) ??
      danceByName.get(rawDance.toLowerCase()) ??
      catalog.dances[0]?.id ??
      "";
    if (!resolved) {
      warnings.push(`「${label}」无可用舞蹈资源，已跳过舞蹈步骤`);
      return null;
    }
    normalized.danceId = resolved;
  } else if (normalized.kind === "perform") {
    if (normalized.expression && !exprSet.has(normalized.expression)) {
      normalized.expression = null;
    }
    if (normalized.motion && !motionSet.has(normalized.motion)) {
      normalized.motion = null;
    }
  } else if (normalized.kind === "subtitle") {
    if (!(normalized.text ?? "").trim()) {
      return null;
    }
  } else if (normalized.kind === "vitality") {
    if (!normalized.vitalityAction || !vitalitySet.has(normalized.vitalityAction)) {
      normalized.vitalityAction = "boost";
    }
  } else if (normalized.kind === "plugin_fx") {
    if (!normalized.pluginFxAction || !pluginFxSet.has(normalized.pluginFxAction)) {
      normalized.pluginFxAction = catalog.pluginFxActions[0]?.id ?? "goal_charge";
    }
    if (normalized.pluginFxAction === "dance_vip") {
      const rawDance = (normalized.danceId ?? "").trim();
      normalized.danceId =
        danceById.get(rawDance) ??
        danceByName.get(rawDance.toLowerCase()) ??
        catalog.dances[0]?.id ??
        "";
      if (!normalized.danceId) {
        normalized.pluginFxAction = "goal_charge";
      }
    }
  }

  return normalized;
}

/**
 * 解析并按当前模型/插件白名单校验 AI 返回的礼物编排 JSON。
 */
export function parseAndValidateAiChoreography(
  rawText: string,
  catalog: GiftChoreographyResourceCatalog,
): ChoreographedGiftPlan {
  const plan = parseAndValidateBehaviorChoreography(rawText, catalog, ["gift"]);
  return {
    summary: plan.summary,
    triggers: plan.triggers,
    diamondMap: plan.diamondMap,
    warnings: plan.warnings,
  };
}

/**
 * 通用多分类解析与场景安全护栏校验：支持 8 大类互动触发器。
 */
export function parseAndValidateBehaviorChoreography(
  rawText: string,
  catalog: GiftChoreographyResourceCatalog,
  allowedCategories: TriggerKind[],
): ChoreographedBehaviorPlan {
  const categories = Array.from(
    new Set(allowedCategories.filter((c) => ALL_CHOREOGRAPHABLE_KINDS.includes(c))),
  );
  const effectiveCategories = categories.length ? categories : (["gift"] as TriggerKind[]);
  const allowedSet = new Set<TriggerKind>(effectiveCategories);

  const cleaned = stripJsonFence(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new Error(`AI 返回内容不是有效 JSON：${String(error)}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("AI 返回格式无效：缺少根对象");
  }

  const root = parsed as { summary?: unknown; triggers?: unknown };
  if (!Array.isArray(root.triggers) || root.triggers.length === 0) {
    throw new Error("AI 未生成任何互动触发器");
  }

  const warnings: string[] = [];
  const diamondMap: Record<string, number> = {};
  const triggers: BehaviorTrigger[] = [];

  for (const rawItem of root.triggers.slice(0, 32)) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as Record<string, unknown>;

    const rawKind = typeof item.kind === "string" ? item.kind.trim() : "";
    const inferredKind =
      rawKind && ALL_CHOREOGRAPHABLE_KINDS.includes(rawKind as TriggerKind)
        ? (rawKind as TriggerKind)
        : effectiveCategories.length === 1
          ? effectiveCategories[0]
          : null;
    if (!inferredKind || !allowedSet.has(inferredKind)) {
      if (rawKind) {
        warnings.push(`跳过未在本次编排范围内的触发器类型：${rawKind}`);
      }
      continue;
    }

    const rawMatch = typeof item.match === "string" ? item.match.trim() : "";
    if ((inferredKind === "gift" || inferredKind === "keyword") && !rawMatch) {
      continue;
    }

    const displayTag =
      typeof item.label === "string" && item.label.trim()
        ? item.label.trim().slice(0, 16)
        : rawMatch || TRIGGER_LABELS[inferredKind];

    const rawSteps = Array.isArray(item.steps) ? item.steps : [];
    const validSteps: BehaviorStep[] = [];
    for (const rawStep of rawSteps.slice(0, 8)) {
      const checked = validateStepForCatalog(rawStep, catalog, displayTag, warnings);
      if (!checked) continue;

      // 观众进场场景护栏：禁止重特效与长时间独占表演，防止进场刷屏打断直播
      if (inferredKind === "enter") {
        if (
          checked.kind === "flame_burst" ||
          checked.kind === "dance" ||
          checked.kind === "camera_fx" ||
          checked.kind === "song" ||
          (checked.kind === "plugin_fx" &&
            (checked.pluginFxAction === "goal_fever" || checked.pluginFxAction === "dance_vip"))
        ) {
          warnings.push(`「${displayTag}」为高频进场事件，已自动过滤重特效步骤 ${checked.kind}`);
          continue;
        }
      }

      validSteps.push(checked);
    }

    if (!validSteps.length) {
      if (inferredKind === "enter") {
        validSteps.push(
          Object.assign(createBehaviorStep("sfx"), { sfxId: "coin_combo", sfxVolume: 0.55 }),
          Object.assign(createBehaviorStep("subtitle"), { text: "欢迎 {user} 来到直播间～" }),
        );
      } else {
        validSteps.push(createBehaviorStep("sfx"));
      }
    }

    const rawCooldown = Number(item.cooldownSec);
    let cooldownSec = Number.isFinite(rawCooldown) ? Math.max(0, Math.round(rawCooldown)) : 3;
    let intervalSec = Number.isFinite(Number(item.intervalSec)) ? Math.round(Number(item.intervalSec)) : 180;
    let threshold = Number.isFinite(Number(item.threshold)) ? Math.round(Number(item.threshold)) : 100;
    let windowSec = Number.isFinite(Number(item.windowSec)) ? Math.round(Number(item.windowSec)) : 10;

    if (inferredKind === "enter") {
      cooldownSec = Math.max(10, cooldownSec);
    } else if (inferredKind === "follow") {
      cooldownSec = Math.max(3, cooldownSec);
    } else if (inferredKind === "keyword") {
      cooldownSec = Math.max(3, cooldownSec);
    } else if (inferredKind === "like_milestone") {
      threshold = Math.min(1_000_000, Math.max(20, Number.isFinite(Number(item.threshold)) ? Math.round(Number(item.threshold)) : 100));
      cooldownSec = Math.max(5, cooldownSec);
    } else if (inferredKind === "chat_surge") {
      threshold = Math.min(200, Math.max(5, Number.isFinite(Number(item.threshold)) ? Math.round(Number(item.threshold)) : 15));
      windowSec = Math.min(60, Math.max(5, Number.isFinite(Number(item.windowSec)) ? Math.round(Number(item.windowSec)) : 10));
      cooldownSec = Math.max(15, cooldownSec);
    } else if (inferredKind === "timer") {
      intervalSec = Math.min(3600, Math.max(60, Number.isFinite(Number(item.intervalSec)) ? Math.round(Number(item.intervalSec)) : 240));
      cooldownSec = Math.max(10, cooldownSec);
    }

    const trigger = normalizeBehaviorTrigger({
      kind: inferredKind,
      label: displayTag,
      match: rawMatch,
      enabled: true,
      cooldownSec,
      intervalSec,
      minCombo: inferredKind === "gift" ? item.minCombo ?? 1 : undefined,
      deferSpeechOnCombo: inferredKind === "gift" ? item.deferSpeechOnCombo !== false : undefined,
      threshold: inferredKind === "like_milestone" || inferredKind === "chat_surge" ? threshold : undefined,
      windowSec: inferredKind === "chat_surge" ? windowSec : undefined,
      steps: validSteps,
    });
    if (!trigger) continue;

    triggers.push(trigger);
    if (inferredKind === "gift") {
      const dCount = Number(item.diamondCount);
      diamondMap[trigger.id] = Number.isFinite(dCount) && dCount >= 0 ? Math.round(dCount) : 1;
    }
  }

  if (!triggers.length) {
    throw new Error("AI 返回的互动规则经校验后为空，请重试");
  }

  const summary =
    typeof root.summary === "string" && root.summary.trim()
      ? root.summary.trim().slice(0, 48)
      : `AI 已为 ${effectiveCategories.length} 个互动场景编排 ${triggers.length} 条效果`;

  return { summary, categories: effectiveCategories, triggers, diamondMap, warnings };
}

function pickExpr(expressions: string[], keywords: string[], fallbackIndex = 0): string | null {
  for (const kw of keywords) {
    const hit = expressions.find((e) => e.toLowerCase().includes(kw));
    if (hit) return hit;
  }
  return expressions[fallbackIndex] ?? expressions[0] ?? null;
}

/**
 * 纯规则阶梯编排兜底：无需 AI Key 也能按礼物钻石价值自动调动全部资源生成 4~10 档互动效果。
 */
export function buildRuleBasedGiftChoreography(
  gifts: DouyinGiftCatalogItem[],
  catalog: GiftChoreographyResourceCatalog,
  styleHint = "",
): ChoreographedGiftPlan {
  const ordered = [...gifts].sort((a, b) => a.diamondCount - b.diamondCount);
  const hasPlugin = (id: PluginFxAction) => catalog.pluginFxActions.some((p) => p.id === id);
  const throwFeedPool: string[] = ["cake", "duck", "tomato", "rose"];
  const propPool = catalog.props.map((p) => p.id);
  const funnyStyle = /搞笑|砸|整活|bonk/i.test(styleHint);
  const triggers: BehaviorTrigger[] = [];
  const diamondMap: Record<string, number> = {};

  ordered.forEach((gift, idx) => {
    const d = Math.max(1, gift.diamondCount || 1);
    const steps: BehaviorStep[] = [];
    const lowerName = gift.name.toLowerCase();

    if (d <= 1) {
      steps.push(
        Object.assign(createBehaviorStep("sfx"), {
          sfxId: idx === 0 ? "coin_combo" : "anime_wow",
          sfxVolume: 0.78,
          comboPitchStep: 0.06,
        }),
      );
      const isHeart = lowerName.includes("心") || lowerName.includes("heart");
      const isRose = lowerName.includes("玫瑰") || lowerName.includes("rose") || lowerName.includes("鲜花");
      steps.push(
        Object.assign(createBehaviorStep("throw"), {
          throwAssetId: normalizeThrowableAssetId(
            isHeart ? "heart" : isRose ? "rose" : funnyStyle ? "tomato" : "duck",
          ),
          throwMode: funnyStyle ? "hit" : isRose ? "kiss" : "feed",
          throwCount: 1,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("vitality"), {
          vitalityAction: "boost" as const,
          vitalityAmount: 8,
        }),
      );
    } else if (d < 50) {
      steps.push(
        Object.assign(createBehaviorStep("sfx"), {
          sfxId: funnyStyle ? "bonk" : "chew",
          sfxVolume: 0.85,
          comboPitchStep: 0.05,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("throw"), {
          throwAssetId: normalizeThrowableAssetId(throwFeedPool[idx % throwFeedPool.length]),
          throwMode: funnyStyle ? "hit" : "feed",
          throwCount: 2,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("perform"), {
          emotion: "happy",
          expression: pickExpr(catalog.expressions, ["心", "笑", "smile", "happy", "泪"], idx),
          motion: catalog.motions[idx % Math.max(1, catalog.motions.length)] ?? null,
          intensity: 0.75,
          text: "",
        }),
      );
      if (hasPlugin("goal_charge")) {
        steps.push(
          Object.assign(createBehaviorStep("plugin_fx"), {
            pluginFxAction: "goal_charge" as const,
            pluginFxAmount: 15,
          }),
        );
      }
    } else if (d < 500) {
      steps.push(
        Object.assign(createBehaviorStep("sfx"), {
          sfxId: "anime_wow",
          sfxVolume: 0.9,
          comboPitchStep: 0.04,
        }),
      );
      const matchedProp =
        lowerName.includes("墨镜") || lowerName.includes("sunglasses")
          ? "sunglasses"
          : propPool[idx % Math.max(1, propPool.length)] ?? "crown";
      steps.push(
        Object.assign(createBehaviorStep("prop"), {
          propId: normalizePropPresetId(matchedProp),
          durationMs: 28_000,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("camera_fx"), {
          cameraAction: "zoom_punch" as const,
          cameraStrength: 1.0,
          durationMs: 1200,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("vitality"), {
          vitalityAction: "revive" as const,
          vitalityAmount: 40,
        }),
      );
      if (hasPlugin("goal_charge")) {
        steps.push(
          Object.assign(createBehaviorStep("plugin_fx"), {
            pluginFxAction: "goal_charge" as const,
            pluginFxAmount: 35,
          }),
        );
      }
    } else if (d < 3000) {
      steps.push(
        Object.assign(createBehaviorStep("sfx"), {
          sfxId: "vine_boom",
          sfxVolume: 0.95,
          comboPitchStep: 0.02,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("flame_burst"), {
          flamePreset: idx % 2 === 0 ? ("purple" as const) : ("blue" as const),
          flameIntensity: 1.3,
          flameSharpness: 0.7,
          durationMs: 8000,
        }),
      );
      const dance = catalog.dances[idx % Math.max(1, catalog.dances.length)];
      if (dance) {
        steps.push(
          Object.assign(createBehaviorStep("dance"), {
            danceId: dance.id,
          }),
        );
      } else {
        steps.push(
          Object.assign(createBehaviorStep("burst"), {
            effect: "confetti",
            durationMs: 3200,
          }),
        );
      }
      if (hasPlugin("vip_spotlight")) {
        steps.push(
          Object.assign(createBehaviorStep("plugin_fx"), {
            pluginFxAction: "vip_spotlight" as const,
          }),
        );
      }
    } else {
      steps.push(
        Object.assign(createBehaviorStep("sfx"), {
          sfxId: "cheer",
          sfxVolume: 1.0,
          comboPitchStep: 0,
        }),
      );
      steps.push(
        Object.assign(createBehaviorStep("flame_burst"), {
          flamePreset: "gold" as const,
          flameIntensity: 1.45,
          flameSharpness: 0.72,
          durationMs: 12_000,
        }),
      );
      const topDance = catalog.dances[(idx + 1) % Math.max(1, catalog.dances.length)] ?? catalog.dances[0];
      if (topDance && hasPlugin("dance_vip")) {
        steps.push(
          Object.assign(createBehaviorStep("plugin_fx"), {
            pluginFxAction: "dance_vip" as const,
            danceId: topDance.id,
          }),
        );
      } else if (topDance) {
        steps.push(
          Object.assign(createBehaviorStep("dance"), {
            danceId: topDance.id,
          }),
        );
      }
      steps.push(
        Object.assign(createBehaviorStep("vitality"), {
          vitalityAction: "awaken" as const,
          vitalityAmount: 100,
        }),
      );
      if (hasPlugin("goal_fever")) {
        steps.push(
          Object.assign(createBehaviorStep("plugin_fx"), {
            pluginFxAction: "goal_fever" as const,
          }),
        );
      } else {
        steps.push(
          Object.assign(createBehaviorStep("burst"), {
            effect: "confetti",
            durationMs: 4200,
          }),
        );
      }
    }

    const trigger = normalizeBehaviorTrigger({
      kind: "gift",
      label: gift.name,
      match: gift.name,
      enabled: true,
      cooldownSec: d <= 10 ? 1 : d < 500 ? 3 : 6,
      minCombo: 1,
      deferSpeechOnCombo: true,
      steps,
    });
    if (trigger) {
      triggers.push(trigger);
      diamondMap[trigger.id] = d;
    }
  });

  return {
    summary: `已按 ${catalog.platform === "tiktok" ? "TikTok" : "抖音"} 礼物价值梯度生成 ${triggers.length} 档互动方案`,
    triggers,
    diamondMap,
    warnings: [],
  };
}

/**
 * 全场景规则秒生成兜底：按所选互动分类、现有资源白名单与插件联动生成完整触发器清单。
 */
export function buildRuleBasedBehaviorChoreography(params: {
  categories: TriggerKind[];
  gifts: DouyinGiftCatalogItem[];
  catalog: GiftChoreographyResourceCatalog;
  styleHint?: string;
  counts?: Partial<Record<TriggerKind, number>>;
}): ChoreographedBehaviorPlan {
  const categories = Array.from(
    new Set(params.categories.filter((c) => ALL_CHOREOGRAPHABLE_KINDS.includes(c))),
  );
  const effectiveCategories = categories.length ? categories : (["gift"] as TriggerKind[]);
  const { catalog, styleHint = "", counts = {} } = params;
  const funnyStyle = /搞笑|砸|整活|bonk/i.test(styleHint);
  const hasPlugin = (id: PluginFxAction) => catalog.pluginFxActions.some((p) => p.id === id);

  const triggers: BehaviorTrigger[] = [];
  const diamondMap: Record<string, number> = {};

  for (const kind of effectiveCategories) {
    if (kind === "gift") {
      const giftPlan = buildRuleBasedGiftChoreography(params.gifts, catalog, styleHint);
      triggers.push(...giftPlan.triggers);
      Object.assign(diamondMap, giftPlan.diamondMap);
    } else if (kind === "keyword") {
      const targetCount = Math.min(8, Math.max(2, Math.round(counts.keyword ?? 5)));
      const specs: { label: string; match: string; cooldownSec: number; steps: BehaviorStep[] }[] = [
        {
          label: "贴贴抱抱",
          match: "抱抱,贴贴,么么哒",
          cooldownSec: 6,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.78 }),
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId("heart"), throwMode: "feed", throwCount: 1 }),
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["心", "笑", "happy", "smile"], 0),
              motion: catalog.motions[0] ?? null,
              intensity: 0.75,
              text: "",
            }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 10 }),
          ],
        },
        {
          label: "弹幕投喂",
          match: "投喂,吃点,干饭",
          cooldownSec: 6,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "chew", sfxVolume: 0.85 }),
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId("cake"), throwMode: "feed", throwCount: 1 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 12 }),
          ],
        },
        {
          label: "整活敲头",
          match: "敲头,砸,整活",
          cooldownSec: 8,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "bonk", sfxVolume: 0.9 }),
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId(funnyStyle ? "tomato" : "pillow"), throwMode: "hit", throwCount: 2 }),
            Object.assign(createBehaviorStep("camera_fx"), { cameraAction: "shake" as const, cameraStrength: 0.85, durationMs: 900 }),
          ],
        },
        {
          label: "变身墨镜",
          match: "变身,帅气,墨镜",
          cooldownSec: 12,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "vine_boom", sfxVolume: 0.8 }),
            Object.assign(createBehaviorStep("prop"), { propId: normalizePropPresetId("sunglasses"), durationMs: 24_000 }),
            Object.assign(createBehaviorStep("camera_fx"), { cameraAction: "zoom_punch" as const, cameraStrength: 0.95, durationMs: 1100 }),
          ],
        },
        {
          label: "全场打call",
          match: "666,太强了,打call",
          cooldownSec: 8,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "cheer", sfxVolume: 0.82 }),
            Object.assign(createBehaviorStep("burst"), { effect: catalog.bursts[0]?.id || "confetti", durationMs: 2600 }),
            ...(hasPlugin("goal_charge")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_charge" as const, pluginFxAmount: 12 })]
              : []),
          ],
        },
        {
          label: "来支热舞",
          match: "跳舞,来一支,才艺",
          cooldownSec: 18,
          steps: catalog.dances[0]
            ? [
                Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.85 }),
                Object.assign(createBehaviorStep("dance"), { danceId: catalog.dances[0].id }),
              ]
            : [
                Object.assign(createBehaviorStep("perform"), {
                  emotion: "happy",
                  expression: pickExpr(catalog.expressions, ["笑", "smile", "happy"], 0),
                  motion: catalog.motions[1] ?? catalog.motions[0] ?? null,
                  intensity: 0.85,
                  text: "",
                }),
                Object.assign(createBehaviorStep("burst"), { effect: "confetti", durationMs: 2800 }),
              ],
        },
        {
          label: "戴小皇冠",
          match: "皇冠,公主,女王",
          cooldownSec: 12,
          steps: [
            Object.assign(createBehaviorStep("prop"), { propId: normalizePropPresetId("crown"), durationMs: 28_000 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "谢谢 {user} 送来的小皇冠～" }),
          ],
        },
        {
          label: "比心呼应",
          match: "比心,爱你,喜欢",
          cooldownSec: 6,
          steps: [
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId("heart"), throwMode: "feed", throwCount: 1 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "收到 {user} 的比心啦！" }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "keyword", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "like_milestone") {
      const targetCount = Math.min(5, Math.max(1, Math.round(counts.like_milestone ?? 3)));
      const specs = [
        {
          label: "百赞充能",
          threshold: 100,
          cooldownSec: 6,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "coin_combo", sfxVolume: 0.8 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 15 }),
            ...(hasPlugin("goal_charge")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_charge" as const, pluginFxAmount: 18 })]
              : []),
          ],
        },
        {
          label: "五百赞撒花",
          threshold: 500,
          cooldownSec: 10,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.88 }),
            Object.assign(createBehaviorStep("burst"), { effect: catalog.bursts[0]?.id || "confetti", durationMs: 3000 }),
            Object.assign(createBehaviorStep("camera_fx"), { cameraAction: "zoom_punch" as const, cameraStrength: 0.9, durationMs: 1100 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "感谢大家点到 {likeTotal} 赞！继续冲呀～" }),
          ],
        },
        {
          label: "两千赞狂热",
          threshold: 2000,
          cooldownSec: 18,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "cheer", sfxVolume: 0.95 }),
            Object.assign(createBehaviorStep("flame_burst"), { flamePreset: "pink" as const, flameIntensity: 1.3, flameSharpness: 0.72, durationMs: 7000 }),
            ...(catalog.dances[0]
              ? [Object.assign(createBehaviorStep("dance"), { danceId: catalog.dances[0].id })]
              : []),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "revive" as const, vitalityAmount: 50 }),
          ],
        },
        {
          label: "五千赞觉醒",
          threshold: 5000,
          cooldownSec: 25,
          steps: [
            Object.assign(createBehaviorStep("flame_burst"), { flamePreset: "gold" as const, flameIntensity: 1.45, flameSharpness: 0.75, durationMs: 9000 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "awaken" as const, vitalityAmount: 100 }),
            ...(hasPlugin("goal_fever")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_fever" as const })]
              : []),
          ],
        },
        {
          label: "万赞大庆典",
          threshold: 10000,
          cooldownSec: 30,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "cheer", sfxVolume: 1.0 }),
            Object.assign(createBehaviorStep("burst"), { effect: "fireworks", durationMs: 4200 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "全员达成 {likeTotal} 赞大成就！" }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "like_milestone", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "chat_surge") {
      const targetCount = Math.min(3, Math.max(1, Math.round(counts.chat_surge ?? 2)));
      const specs = [
        {
          label: "弹幕热浪加速",
          threshold: 15,
          windowSec: 10,
          cooldownSec: 20,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.85 }),
            Object.assign(createBehaviorStep("camera_fx"), { cameraAction: "disco" as const, cameraStrength: 0.9, durationMs: 2600 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 25 }),
            ...(hasPlugin("goal_charge")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_charge" as const, pluginFxAmount: 30 })]
              : []),
          ],
        },
        {
          label: "刷屏沸腾觉醒",
          threshold: 30,
          windowSec: 10,
          cooldownSec: 35,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "cheer", sfxVolume: 0.95 }),
            Object.assign(createBehaviorStep("flame_burst"), { flamePreset: "purple" as const, flameIntensity: 1.4, flameSharpness: 0.72, durationMs: 8000 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "awaken" as const, vitalityAmount: 100 }),
            ...(hasPlugin("goal_fever")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_fever" as const })]
              : []),
          ],
        },
        {
          label: "弹幕爆表欢呼",
          threshold: 45,
          windowSec: 12,
          cooldownSec: 45,
          steps: [
            Object.assign(createBehaviorStep("burst"), { effect: "confetti", durationMs: 3600 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "弹幕刷爆屏幕啦！大家太热情了！" }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "chat_surge", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "goal_reached") {
      const targetCount = Math.min(3, Math.max(1, Math.round(counts.goal_reached ?? 2)));
      const specs = [
        {
          label: "充能满格狂热",
          match: "charge",
          cooldownSec: 10,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "cheer", sfxVolume: 1.0 }),
            Object.assign(createBehaviorStep("flame_burst"), { flamePreset: "gold" as const, flameIntensity: 1.45, flameSharpness: 0.74, durationMs: 10_000 }),
            ...(catalog.dances[0]
              ? [Object.assign(createBehaviorStep("dance"), { danceId: catalog.dances[0].id })]
              : [Object.assign(createBehaviorStep("burst"), { effect: "confetti", durationMs: 3800 })]),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "awaken" as const, vitalityAmount: 100 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "🎉 「{goal}」达成！进入全民狂热时刻！" }),
          ],
        },
        {
          label: "目标达成全员庆祝",
          match: "",
          cooldownSec: 15,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.9 }),
            Object.assign(createBehaviorStep("burst"), { effect: "fireworks", durationMs: 3600 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "revive" as const, vitalityAmount: 60 }),
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["笑", "心", "happy", "smile"], 0),
              motion: catalog.motions[0] ?? null,
              intensity: 0.9,
              text: "",
            }),
          ],
        },
        {
          label: "续命倒计时结算",
          match: "countdown",
          cooldownSec: 15,
          steps: [
            Object.assign(createBehaviorStep("camera_fx"), { cameraAction: "zoom_punch" as const, cameraStrength: 1.0, durationMs: 1200 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "⏱️ 「{goal}」时间到！感谢所有陪伴的宝宝～" }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "goal_reached", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "enter") {
      const targetCount = Math.min(2, Math.max(1, Math.round(counts.enter ?? 1)));
      // 进场欢迎正文统一交给 AI 欢迎场景现场生成，触发器只保留瞬时表演（音效/招手/活力），
      // 不再附带写死的欢迎字幕，避免「机械字幕欢迎一遍、AI 又欢迎一遍」的双重尴尬
      const specs = [
        {
          label: "轻量迎宾问候",
          cooldownSec: 12,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "coin_combo", sfxVolume: 0.55 }),
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["笑", "smile", "happy"], 0),
              motion: catalog.motions[0] ?? null,
              intensity: 0.45,
              text: "",
            }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 5 }),
          ],
        },
        {
          label: "VIP 回归微笑",
          cooldownSec: 18,
          steps: [
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId("heart"), throwMode: "feed", throwCount: 1 }),
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["笑", "smile", "happy"], 1),
              motion: catalog.motions[0] ?? null,
              intensity: 0.5,
              text: "",
            }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "enter", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "follow") {
      const targetCount = Math.min(3, Math.max(1, Math.round(counts.follow ?? 1)));
      const specs = [
        {
          label: "比心感谢关注",
          cooldownSec: 5,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "anime_wow", sfxVolume: 0.8 }),
            Object.assign(createBehaviorStep("throw"), { throwAssetId: normalizeThrowableAssetId("heart"), throwMode: "feed", throwCount: 1 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "谢谢 {user} 的关注！比心心～" }),
            ...(hasPlugin("goal_charge")
              ? [Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_charge" as const, pluginFxAmount: 15 })]
              : [Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 15 })]),
          ],
        },
        {
          label: "贴纸纪念关注",
          cooldownSec: 12,
          steps: [
            Object.assign(createBehaviorStep("prop"), { propId: normalizePropPresetId("halo"), durationMs: 20_000 }),
            Object.assign(createBehaviorStep("burst"), { effect: catalog.bursts[0]?.id || "confetti", durationMs: 2400 }),
          ],
        },
        {
          label: "语音谢关",
          cooldownSec: 10,
          steps: [
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["心", "笑", "happy", "smile"], 0),
              motion: catalog.motions[0] ?? null,
              intensity: 0.72,
              text: "谢谢 {user} 点了关注，以后常来玩呀！",
            }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "follow", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    } else if (kind === "timer") {
      const targetCount = Math.min(5, Math.max(1, Math.round(counts.timer ?? 3)));
      const specs = [
        {
          label: "定时暖场求赞",
          intervalSec: 180,
          cooldownSec: 15,
          steps: [
            Object.assign(createBehaviorStep("subtitle"), { text: "路过的宝子点点免费小赞和关注，一起帮充能条冲满呀～" }),
            Object.assign(createBehaviorStep("perform"), {
              emotion: "happy",
              expression: pickExpr(catalog.expressions, ["笑", "smile", "happy"], 0),
              motion: catalog.motions[0] ?? null,
              intensity: 0.55,
              text: "",
            }),
          ],
        },
        {
          label: "定时困倦求投喂",
          intervalSec: 360,
          cooldownSec: 20,
          steps: [
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "sleepy" as const, vitalityAmount: 10 }),
            Object.assign(createBehaviorStep("prop"), { propId: normalizePropPresetId("cat_ears"), durationMs: 28_000 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "有点犯困啦…谁来投喂一颗小心心叫醒我～" }),
          ],
        },
        {
          label: "定时换装互动",
          intervalSec: 540,
          cooldownSec: 20,
          steps: [
            Object.assign(createBehaviorStep("sfx"), { sfxId: "coin_combo", sfxVolume: 0.65 }),
            Object.assign(createBehaviorStep("prop"), { propId: normalizePropPresetId("crown"), durationMs: 32_000 }),
            Object.assign(createBehaviorStep("vitality"), { vitalityAction: "boost" as const, vitalityAmount: 10 }),
          ],
        },
        {
          label: "定时点歌提醒",
          intervalSec: 720,
          cooldownSec: 30,
          steps: [
            Object.assign(createBehaviorStep("subtitle"), { text: "想听歌的宝宝可以在弹幕扣「点歌 歌名」哦～" }),
          ],
        },
        {
          label: "定时活力充能",
          intervalSec: 900,
          cooldownSec: 30,
          steps: [
            Object.assign(createBehaviorStep("burst"), { effect: catalog.bursts[0]?.id || "confetti", durationMs: 2200 }),
            Object.assign(createBehaviorStep("subtitle"), { text: "直播继续中～大家聊聊天别走开！" }),
          ],
        },
      ];
      for (const spec of specs.slice(0, targetCount)) {
        const t = normalizeBehaviorTrigger({ kind: "timer", ...spec, enabled: true });
        if (t) triggers.push(t);
      }
    }
  }

  return {
    summary:
      effectiveCategories.length === 1
        ? `已按「${TRIGGER_LABELS[effectiveCategories[0]]}」场景规则生成 ${triggers.length} 条效果`
        : `已按全场景联动规则生成 ${effectiveCategories.length} 类共 ${triggers.length} 条效果`,
    categories: effectiveCategories,
    triggers,
    diamondMap,
    warnings: [],
  };
}
