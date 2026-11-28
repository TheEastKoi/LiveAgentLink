import { emit } from "@tauri-apps/api/event";
import { inject, provide, type InjectionKey } from "vue";

import { api } from "../../api";
import type { ActingPlan } from "../acting/types";
import { triggerExpression, triggerMotion } from "../link";
import { pushSubtitle } from "./feed";

/**
 * 插件通用表演出口（对应方案里的 PluginContext）：
 * 插件只描述「演什么」，具体是走统一播报队列还是直接驱动皮套由这里决定。
 */
export interface PluginPerformance {
  emotion?: string;
  expression?: string | null;
  motion?: string | null;
  /** 0~1，缺省 0.6 */
  intensity?: number;
  acting?: ActingPlan | null;
}

export interface PluginPerformOptions extends PluginPerformance {
  /** 有文本时进统一回复队列（文本/字幕/TTS/皮套共用 taskId）；留空只做表演 */
  text?: string;
}

export interface PluginContext {
  /** 一次完整表演：可带文本入队，也可只驱动表情/动作 */
  perform(options: PluginPerformOptions): Promise<void>;
  /** 一次性粒子，由两个渲染窗口各自挂临时 canvas 播放 */
  burst(effect: string, durationMs?: number): Promise<void>;
  /** 写入插件字幕数据源 */
  subtitle(text: string, source?: "ai" | "tts"): Promise<void>;
}

let taskSeed = 0;

function clamp01(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0.6;
  return Math.min(1, Math.max(0, value));
}

export function createPluginContext(): PluginContext {
  return {
    async perform(options) {
      const text = (options.text ?? "").trim();
      const performance = {
        emotion: options.emotion || "neutral",
        expression: options.expression ?? null,
        motion: options.motion ?? null,
        intensity: clamp01(options.intensity),
        acting: options.acting ?? null,
      };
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
      // 无文本：不占播报队列，礼物/进场这类需要即时反馈
      const taskId = `plugin-${Date.now()}-${++taskSeed}`;
      if (performance.acting || performance.emotion !== "neutral") {
        await emit("avatar-acting-plan", {
          taskId,
          acting: performance.acting ?? { gaze: "audience", gesture: "none", beats: [] },
          emotion: performance.emotion,
          intensity: performance.intensity,
        });
      }
      if (performance.expression) {
        // force 绕过 2.5s 限流（礼物连击不应丢），autoRevert 几秒后淡回默认表情
        await triggerExpression(performance.expression, true, true);
      }
      if (performance.motion) {
        await triggerMotion(performance.motion);
      }
    },
    async burst(effect, durationMs = 2400) {
      await emit("avatar-effect-burst", { effect: effect || "confetti", durationMs });
    },
    async subtitle(text, source = "ai") {
      await pushSubtitle(text, source);
    },
  };
}

/** 全局单例：主窗口的触发器与插件共用同一套出口 */
export const pluginContext = createPluginContext();

const pluginContextKey: InjectionKey<PluginContext> = Symbol("plugin-context");

/** 渲染窗口创建时调用，把出口提供给它挂载的插件组件 */
export function providePluginContext(): void {
  provide(pluginContextKey, pluginContext);
}

/** 插件组件内使用；未提供时回落到全局单例 */
export function usePluginContext(): PluginContext {
  return inject(pluginContextKey, pluginContext);
}
