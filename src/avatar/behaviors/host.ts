import { emit } from "@tauri-apps/api/event";

import { api } from "../../api";
import { triggerExpression, triggerMotion } from "../link";
import { pushSubtitle } from "../plugins/feed";
import {
  behaviorId,
  type BehaviorHost,
  type BehaviorStep,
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

/**
 * 行为运行时的宿主出口，对应方案里的 PluginContext.perform / burst / subtitle：
 * - perform 有文本：进统一回复队列（主播原文 + 表演），文本/TTS/皮套共用 taskId；
 * - perform 无文本：直接驱动皮套，不占播报队列（礼物/进场需要即时反馈）；
 * - burst：广播一次性粒子，两个窗口各自挂临时 canvas；
 * - subtitle：写入插件字幕数据源。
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
  };
}
