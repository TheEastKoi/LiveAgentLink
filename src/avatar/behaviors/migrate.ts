import type { AvatarDecoration } from "../link";
import { createBehaviorStep, createBehaviorTrigger, type BehaviorTrigger } from "./types";

interface LegacyGiftMapping {
  gift?: string;
  actionType?: "motion" | "expression";
  action?: string;
}

/**
 * 阶段三迁移：把旧的「礼物互动」插件编排（礼物 → 动作/表情）转成行为触发器。
 * 同一礼物名合并成一个触发器，每个映射变成一个无文本的 perform 步骤；
 * 旧插件配置本身保留，不做破坏性删除，确认新面板可用后再由用户手动移除。
 */
export function migrateGiftMappings(decorations: AvatarDecoration[]): BehaviorTrigger[] {
  const triggers: BehaviorTrigger[] = [];
  const byGift = new Map<string, BehaviorTrigger>();
  for (const decor of decorations) {
    if (decor.kind !== "plugin" || decor.pluginId !== "gift" || !decor.enabled) continue;
    const mappings = (decor.pluginConfig?.mappings ?? []) as LegacyGiftMapping[];
    if (!Array.isArray(mappings)) continue;
    for (const mapping of mappings) {
      const gift = String(mapping.gift ?? "").trim();
      const action = String(mapping.action ?? "").trim();
      if (!gift || !action) continue;
      let trigger = byGift.get(gift.toLowerCase());
      if (!trigger) {
        trigger = createBehaviorTrigger("gift");
        trigger.label = `礼物 · ${gift}`;
        trigger.match = gift;
        trigger.steps = [];
        byGift.set(gift.toLowerCase(), trigger);
        triggers.push(trigger);
      }
      const step = createBehaviorStep("perform");
      if (mapping.actionType === "motion") step.motion = action;
      else step.expression = action;
      trigger.steps.push(step);
    }
  }
  return triggers;
}
