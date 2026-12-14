import { api } from "../../api";
import { assistantConfig } from "../../live-assistant/config-store";
import { normalizeDanceList } from "../dance/types";
import { live2dStore, triggerDance } from "../link";
import { pluginContext } from "../plugins/context";
import { danceQueueManager } from "../plugins/danceQueue";
import { pushSubtitle } from "../plugins/feed";
import { goalBarManager } from "../plugins/goalBar";
import { vipSpotlightManager } from "../plugins/vipSpotlight";
import { vitalityManager } from "../vitality";
import {
  formatBehaviorTemplate,
  type BehaviorHost,
  type BehaviorStep,
  type BehaviorStepContext,
  type BehaviorTrigger,
} from "./types";

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.6;
  return Math.min(1, Math.max(0, value));
}

function reportConversion(actionKind: string, actionLabel: string): void {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    void api.recordConversionTrigger(actionKind, actionLabel).catch(() => undefined);
  }
}

function performanceOf(step: BehaviorStep, context: BehaviorStepContext) {
  const baseIntensity = clamp01(step.intensity ?? 0.6);
  const tierBoost =
    context.giftTier?.tier === "large" ? 0.25 : context.giftTier?.tier === "medium" ? 0.12 : 0;
  return {
    emotion: step.emotion || "neutral",
    expression: step.expression ?? null,
    motion: step.motion ?? null,
    intensity: clamp01(baseIntensity + tierBoost),
    acting: step.acting ?? null,
  };
}

/** 关键词触发器里的全部匹配前缀，按长度降序排列（避免短词抢先剥离导致残余字符） */
function matchTokensOf(trigger: BehaviorTrigger): string[] {
  return trigger.match
    .split(/[,，、]+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
}

/** 从弹幕原文里取出点歌关键词：优先用步骤里写死的歌名，否则剥掉任一匹配别名取剩余部分 */
export function songQueryOf(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): string {
  const explicit = (step.songName ?? "").trim();
  if (explicit) return explicit;
  const text = (context.text ?? "").trim();
  if (!text) return "";
  const lower = text.toLowerCase();
  let rest = text;
  for (const token of matchTokensOf(trigger)) {
    if (lower.startsWith(token.toLowerCase())) {
      rest = text.slice(token.length);
      break;
    }
  }
  return rest.replace(/^[\s:：,，、]+/, "").trim();
}

/**
 * 行为运行时的宿主出口，统一经由 PluginContext 执行：
 * - perform / dance / burst / subtitle / song：原有表演与播报通道
 * - sfx / camera_fx / flame_burst：Phase 1 多感官瞬时表现通道
 */
export function createBehaviorHost(): BehaviorHost {
  return {
    async perform(step, _trigger, context) {
      const performance = performanceOf(step, context);
      const renderedText = formatBehaviorTemplate(step.text ?? "", context).trim();
      await pluginContext.perform(
        renderedText ? { ...performance, text: renderedText } : performance,
      );
    },
    async dance(step, trigger, context) {
      const id = (step.danceId ?? "").trim();
      if (!id) return;
      reportConversion("dance", trigger.label || id);
      if (danceQueueManager.isActive()) {
        danceQueueManager.enqueue(id, context.userName?.trim() || "观众", context.diamondCount ?? 0);
        return;
      }
      await triggerDance(id);
    },
    async burst(step, _trigger, context) {
      const tier = context.giftTier;
      const baseDuration = step.durationMs ?? 2400;
      const durationMs = tier && baseDuration === 2400 ? Math.max(baseDuration, tier.durationMs) : baseDuration;
      await pluginContext.burst(step.effect || "confetti", durationMs, tier?.burstScale ?? 1);
    },
    async subtitle(step, _trigger, context) {
      const text = formatBehaviorTemplate(step.text ?? "", context);
      if (text.trim()) {
        await pluginContext.subtitle(text, "ai");
      }
    },
    async song(step, trigger, context) {
      const query = songQueryOf(step, trigger, context);
      if (!query) return;
      if (!assistantConfig.songEnabled) {
        await pushSubtitle("点歌未开启：先在「直播互动预设 → 弹幕点歌」里打开开关", "ai");
        return;
      }
      const userName = context.userName?.trim() || "观众";
      const mode = step.songMode === "sing" ? "sing" : step.songMode === "listen" ? "listen" : undefined;
      try {
        const snapshot = await api.requestSong(
          query.slice(0, 100),
          context.userId || "local-host",
          userName,
          mode,
        );
        const position = snapshot.queue.length;
        const song = position > 0 ? snapshot.queue[position - 1] : snapshot.current;
        if (!song) return;
        const text =
          position === 0
            ? `已为 ${userName} 点歌：${song.title} - ${song.artist}，正在播放`
            : `已为 ${userName} 点歌：${song.title} - ${song.artist}，队列第 ${position} 位`;
        await api.enqueueHostMessage({
          text,
          insertMode: "next",
          outputPolicy: {
            publicScreen: assistantConfig.aiPublicScreenEnabled,
            subtitle: true,
            tts: assistantConfig.aiTtsEnabled,
            avatar: false,
          },
        });
      } catch {
        const suggestions = await api.songSuggest(query).catch(() => []);
        const text =
          suggestions.length > 0
            ? `没找到「${query}」，要不要试试：${suggestions.join("、")}？`
            : `没找到「${query}」，换个歌名再说一次吧。`;
        await api.enqueueHostMessage({
          text,
          insertMode: "next",
          outputPolicy: {
            publicScreen: assistantConfig.aiPublicScreenEnabled,
            subtitle: true,
            tts: assistantConfig.aiTtsEnabled,
            avatar: false,
          },
        });
      }
    },
    async sfx(step, trigger, context) {
      await pluginContext.playSfx(step.sfxId || "coin_combo", {
        volume: step.sfxVolume ?? 0.85,
        comboKey: context.comboKey || trigger.id,
        comboPitchStep: step.comboPitchStep ?? 0.06,
        customDataUrl: step.sfxCustomDataUrl,
      });
    },
    async camera_fx(step, trigger) {
      reportConversion("camera_fx", trigger.label || step.cameraAction || "镜头特效");
      await pluginContext.cameraFx(step.cameraAction || "zoom_punch", {
        strength: step.cameraStrength ?? 1,
        durationMs: step.durationMs,
      });
    },
    async flame_burst(step, trigger) {
      reportConversion("flame_burst", trigger.label || step.flamePreset || "火焰爆发");
      await pluginContext.flameBurst({
        preset: step.flamePreset || "fire",
        intensity: step.flameIntensity ?? 1.65,
        sharpness: step.flameSharpness ?? 0.88,
        durationMs: step.durationMs ?? 5000,
      });
    },
    async throw(step, trigger) {
      const assetId = step.throwAssetId || "tomato";
      const mode =
        step.throwMode === "feed" ? "feed" : step.throwMode === "kiss" ? "kiss" : "hit";
      const count = Math.min(12, Math.max(1, step.throwCount ?? 1));
      reportConversion("throw", trigger.label || `${assetId}:${mode}`);
      if (mode === "feed") {
        vitalityManager.recordInteraction("feed", count);
      } else if (mode === "kiss") {
        vitalityManager.recordInteraction("like", Math.max(1, count));
      }
      await pluginContext.throwItem({ assetId, mode, count });
    },
    async prop(step, trigger) {
      reportConversion("prop", trigger.label || step.propId || "头饰气泡");
      await pluginContext.equipProp({
        propId: step.propId || "crown",
        durationMs: step.durationMs,
      });
    },
    async vitality(step, trigger) {
      const action = step.vitalityAction || "boost";
      reportConversion("vitality", trigger.label || action);
      if (action === "awaken") {
        vitalityManager.setState("awakened");
      } else if (action === "revive") {
        vitalityManager.setEnergy(Math.max(75, vitalityManager.snapshot().energy + 40));
      } else if (action === "boost") {
        vitalityManager.setEnergy(
          Math.min(100, vitalityManager.snapshot().energy + (step.vitalityAmount ?? 20)),
        );
      } else {
        vitalityManager.setState(action, step.durationMs);
      }
    },
    async plugin_fx(step, trigger, context) {
      const action = step.pluginFxAction || "goal_charge";
      reportConversion("plugin_fx", trigger.label || action);
      if (action === "goal_fever") {
        goalBarManager.triggerFeverNow();
      } else if (action === "goal_charge") {
        goalBarManager.addManualProgress(
          (step.pluginFxAmount ?? 25) / 100,
          context.userName?.trim() || trigger.label || "礼物充能",
        );
      } else if (action === "vip_spotlight") {
        vipSpotlightManager.recordGift({
          userId: context.userId || context.userName || "vip",
          nickname: context.userName?.trim() || "老板",
          giftName: context.giftName || trigger.label || "豪礼",
          count: context.comboCount ?? context.count ?? 1,
          diamonds: Math.max(context.diamondCount ?? 0, 500),
        });
      } else if (action === "dance_vip") {
        const model = live2dStore.state?.models.find(
          (m) => m.id === live2dStore.state?.currentModelId,
        );
        const dances = normalizeDanceList(model?.dances ?? []);
        const danceId = (step.danceId ?? "").trim() || dances[0]?.id || "";
        if (!danceId) return;
        if (danceQueueManager.isActive()) {
          danceQueueManager.enqueue(
            danceId,
            context.userName?.trim() || "VIP观众",
            Math.max(context.diamondCount ?? 0, 500),
          );
          return;
        }
        await triggerDance(danceId);
      }
    },
  };
}
