import { currentLinkage } from "../link";
import { pluginContext } from "../plugins/context";
import { pushGiftCombo } from "../plugins/feed";
import { createBehaviorHost } from "./host";
import { PreReactionEngine, type PreReactionEventInput } from "./prereact";
import { BehaviorRuntime, giftTriggerMatches } from "./runtime";
import type { BehaviorEvent, BehaviorSettings } from "./types";

export * from "./types";
export * from "./pluginMapping";
export * from "./aiChoreographer";
export { createBehaviorHost } from "./host";
export { migrateGiftMappings } from "./migrate";
export { PreReactionEngine, hasCustomSfxForGift } from "./prereact";
export { BehaviorRuntime } from "./runtime";

let singleton: BehaviorRuntime | null = null;
let settingsSource: (() => BehaviorSettings) | null = null;

function activeBehaviors(): BehaviorSettings {
  return settingsSource ? settingsSource() : currentLinkage().behaviors;
}

/** 主窗口共享的行为运行时：设置从当前 linkage 实时读取，表演交给统一宿主 */
export function behaviorRuntime(): BehaviorRuntime {
  if (!singleton) {
    singleton = new BehaviorRuntime(activeBehaviors, createBehaviorHost(), {
      onGiftCombo(notice) {
        void pushGiftCombo({
          key: notice.key,
          giftName: notice.giftName,
          user: notice.user,
          count: notice.count,
          totalDiamonds: notice.totalDiamonds,
          triggerIds: notice.triggerIds,
          ended: notice.ended,
          updatedAt: Date.now(),
        });
      },
    });
  }
  return singleton;
}

/** 0.1s 瞬时预反应引擎：高优事件到达瞬间即触发短音效 + 眼神切换，消除 AI 生成前冷场 */
export const preReactionEngine = new PreReactionEngine({
  onDispatch(payload) {
    void pluginContext.preReact(payload);
  },
});

export function triggerPreReaction(event: PreReactionEventInput): void {
  preReactionEngine.trigger(event, activeBehaviors());
}

/**
 * 主窗口把「正在编辑的草稿」接进来：面板改动后无需等持久化，模拟立即生效。
 * 皮套窗口/预览没有草稿，仍回落到持久化的 linkage。
 */
export function setBehaviorSettingsSource(source: () => BehaviorSettings): void {
  settingsSource = source;
  syncBehaviorTimers();
}

/** 直播事件 → 行为触发器（真实事件与模拟事件共用） */
export function dispatchBehaviorEvent(event: BehaviorEvent): void {
  behaviorRuntime().handleEvent(event);
}

/** 设置保存后重建定时触发器 */
export function syncBehaviorTimers(): void {
  behaviorRuntime().sync();
}

/**
 * 该礼物是否已被行为插件接管。
 * 命中时旧礼物插件的固定编排让位，避免同一礼物触发两次表演。
 */
export function hasGiftBehavior(giftName: string): boolean {
  const settings = activeBehaviors();
  if (!settings.enabled) return false;
  return settings.triggers.some(
    (trigger) =>
      trigger.enabled && trigger.kind === "gift" && giftTriggerMatches(trigger.match, giftName),
  );
}
