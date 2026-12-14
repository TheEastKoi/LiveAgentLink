import test from "node:test";
import assert from "node:assert/strict";

import { createDefaultAssistantConfig } from "../src/live-assistant/types.ts";
import { giftTriggerMatches } from "../src/avatar/behaviors/runtime.ts";

test("createDefaultAssistantConfig 包含 Phase 3-5 多语种/无版权曲库/副歌快唱默认值", () => {
  const cfg = createDefaultAssistantConfig();
  assert.equal(cfg.multilingualAutoReply, false);
  assert.equal(cfg.bilingualSubtitle, false);
  assert.equal(cfg.localePreset, "zh");
  assert.equal(cfg.musicProviderMode, "qq");
  assert.equal(cfg.chorusHighlightEnabled, false);
  assert.equal(cfg.chorusDefaultDurationMs, 25000);
  assert.equal(cfg.warmupAutoMinigame, false);
});

test("giftTriggerMatches 统一匹配多平台（TikTok / B站 / 小红书 / 抖音）礼物名称", () => {
  assert.equal(giftTriggerMatches("Rose,玫瑰,小红薯", "rose"), true);
  assert.equal(giftTriggerMatches("Galaxy*,银河*", "Galaxy Burst"), true);
  assert.equal(giftTriggerMatches("小心心,Rose", "小辣条"), false);
  assert.equal(giftTriggerMatches("*", "Super Fan"), true);
});
