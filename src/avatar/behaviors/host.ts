import { emit } from "@tauri-apps/api/event";

import { api } from "../../api";
import { assistantConfig } from "../../live-assistant/config-store";
import { triggerExpression, triggerMotion } from "../link";
import { pushSubtitle } from "../plugins/feed";
import {
  behaviorId,
  type BehaviorHost,
  type BehaviorStep,
  type BehaviorStepContext,
  type BehaviorTrigger,
} from "./types";

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.6;
  return Math.min(1, Math.max(0, value));
}

function performanceOf(step: BehaviorStep) {
  return {
    emotion: step.emotion || "neutral",
    expression: step.expression ?? null,
    motion: step.motion ?? null,
    intensity: clamp01(step.intensity ?? 0.6),
    acting: step.acting ?? null,
  };
}

/** 关键词触发器里第一个匹配词，用来从弹幕里剥掉「点歌」这类命令前缀 */
function matchTokenOf(trigger: BehaviorTrigger): string {
  return (trigger.match.split(/[,，、]+/)[0] ?? "").trim();
}

/** 从弹幕原文里取出点歌关键词：优先用步骤里写死的歌名，否则剥掉前缀取剩余部分 */
function songQueryOf(step: BehaviorStep, trigger: BehaviorTrigger, context: BehaviorStepContext): string {
  const explicit = (step.songName ?? "").trim();
  if (explicit) return explicit;
  const text = (context.text ?? "").trim();
  if (!text) return "";
  const token = matchTokenOf(trigger);
  let rest = text;
  if (token && rest.toLowerCase().startsWith(token.toLowerCase())) {
    rest = rest.slice(token.length);
  }
  return rest.replace(/^[\s:：,，、]+/, "").trim();
}

/**
 * 行为运行时的宿主出口，对应方案里的 PluginContext.perform / burst / subtitle / song：
 * - perform 有文本：进统一回复队列（主播原文 + 表演），文本/TTS/皮套共用 taskId；
 * - perform 无文本：直接驱动皮套，不占播报队列（礼物/进场需要即时反馈）；
 * - burst：广播一次性粒子，两个窗口各自挂临时 canvas；
 * - subtitle：写入插件字幕数据源；
 * - song：搜索并加入点歌队列，再用统一队列播报确认文案。
 */
export function createBehaviorHost(): BehaviorHost {
  return {
    async perform(step) {
      const text = (step.text ?? "").trim();
      const performance = performanceOf(step);
      if (text) {
        await api.enqueueHostMessage({
          text,
          insertMode: "next",
          outputPolicy: { publicScreen: false, subtitle: true, tts: true, avatar: true },
          performanceChoice: "manual",
          performance,
        });
        return;
      }
      const taskId = behaviorId("behavior");
      if (performance.acting) {
        await emit("avatar-acting-plan", { taskId, acting: performance.acting });
      }
      if (performance.expression) {
        await triggerExpression(performance.expression, true, true);
      }
      if (performance.motion) {
        await triggerMotion(performance.motion);
      }
    },
    async burst(step) {
      await emit("avatar-effect-burst", {
        effect: step.effect || "confetti",
        durationMs: step.durationMs ?? 2400,
      });
    },
    async subtitle(step) {
      await pushSubtitle(step.text ?? "", "ai");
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
        // add_song 只在队列为空时立刻开播，此时新歌在 current；否则追加在队尾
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
        // 搜不到时别只说「失败」：让 AI 报出可能想点的歌，观众可以照着再点一次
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
  };
}
