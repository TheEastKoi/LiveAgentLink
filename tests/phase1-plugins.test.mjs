import test from "node:test";
import assert from "node:assert/strict";

import { createBehaviorStep, createBehaviorTrigger } from "../src/avatar/behaviors/types.ts";
import { normalizeDecorations } from "../src/avatar/link.ts";
import { detectLivePlatform } from "../src/avatar/plugins/feed.ts";
import {
  extractGiftMenuItems,
  matchComboForItem,
  normalizeGiftMenuConfig,
  pickDisplayGiftName,
} from "../src/avatar/plugins/giftMenu.ts";
import { GoalBarEngine, normalizeGoalBarConfig } from "../src/avatar/plugins/goalBar.ts";

test("giftMenu 从行为触发器抽取条目并精确高亮当前礼物连击", () => {
  const giftTrig = Object.assign(createBehaviorTrigger("gift"), {
    id: "t-rose",
    label: "送玫瑰",
    match: "玫瑰,Rose",
    steps: [createBehaviorStep("flame_burst"), createBehaviorStep("sfx")],
  });
  const tier10Trig = Object.assign(createBehaviorTrigger("gift"), {
    id: "t-rose-10",
    label: "十连暴击",
    match: "玫瑰",
    minCombo: 10,
    steps: [createBehaviorStep("camera_fx")],
  });
  const disabledTrig = Object.assign(createBehaviorTrigger("keyword"), {
    id: "t-off",
    enabled: false,
    match: "关掉的",
  });

  const items = extractGiftMenuItems([disabledTrig, giftTrig, tier10Trig], {
    maxItems: 6,
    showKeywords: true,
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].icon, "🌹");
  assert.equal(items[0].summary, "火焰觉醒 + 连击音效");
  assert.equal(items[1].triggerText, "玫瑰 ×10");

  const combos = {
    "u1:玫瑰": {
      key: "u1:玫瑰",
      giftName: "玫瑰",
      user: "Alice",
      count: 4,
      totalDiamonds: 4,
      triggerIds: ["t-rose"],
      ended: false,
      updatedAt: 5000,
    },
  };
  // 数量为 4：匹配普通玫瑰，不匹配满 10 连击阶梯
  const hit1 = matchComboForItem(items[0], combos, 5500, 3500);
  assert.equal(hit1?.count, 4);
  assert.equal(hit1?.isHot, true);
  assert.equal(matchComboForItem(items[1], combos, 5500, 3500), null);

  // 超出 3.5s 高亮窗口后自动熄灭
  assert.equal(matchComboForItem(items[0], combos, 10_000, 3500), null);
});

test("GoalBarEngine 充能模式 10 次互动达 100% 自动进入狂热并结束后归零", () => {
  const events = [];
  const engine = new GoalBarEngine(
    {
      onFeverStart: (cfg, state) => events.push(`fever:start:${cfg.feverFlamePreset}:${state.feverRemainingSec}`),
      onFeverEnd: () => events.push("fever:end"),
    },
    {
      mode: "charge",
      title: "觉醒条",
      chargeTarget: 100,
      likePoints: 1,
      chatPoints: 5,
      giftPointMultiplier: 10,
      feverDurationSec: 30,
      feverFlamePreset: "purple",
    },
  );

  // 连续 9 次 1 币礼物 → 90%，未到狂热
  for (let i = 0; i < 9; i += 1) {
    engine.recordGift(1, 1, "Alice", 1000 + i * 100);
  }
  let snap = engine.snapshot(2000);
  assert.equal(snap.feverActive, false);
  assert.equal(snap.ratio, 0.9);

  // 第 10 次送礼拉满 100% → 自动进入 Fever Time
  snap = engine.recordGift(1, 1, "Alice", 2100);
  assert.equal(snap.feverActive, true);
  assert.equal(snap.ratio, 1);
  assert.deepEqual(events, ["fever:start:purple:30"]);

  // 30 秒后结束狂热并重置充能条
  snap = engine.tick(2100 + 30_500);
  assert.equal(snap.feverActive, false);
  assert.equal(snap.current, 0);
  assert.deepEqual(events, ["fever:start:purple:30", "fever:end"]);
});

test("GoalBarEngine 续命倒计时模式归零触发到期回调，收到互动后加秒复活", () => {
  let expiredCount = 0;
  const engine = new GoalBarEngine(
    {
      onCountdownExpired: () => {
        expiredCount += 1;
      },
    },
    {
      mode: "countdown",
      countdownInitialSec: 15,
      countdownMaxSec: 60,
      countdownAddPerLike: 2,
      countdownAddPerGiftUnit: 10,
    },
  );

  engine.reset(1000);
  engine.tick(17_000);
  const dead = engine.snapshot(17_000);
  assert.equal(dead.expired, true);
  assert.equal(dead.countdownRemainingSec, 0);
  assert.equal(expiredCount, 1);

  // 送礼续命 10 秒：立刻复活
  const revived = engine.recordGift(1, 1, "Bob", 17_500);
  assert.equal(revived.expired, false);
  assert.equal(revived.countdownRemainingSec, 10);
});

test("GoalBarConfig 兼容旧版预设迁移并支持狂热火焰细调与实时热更新", () => {
  const migrated = normalizeGoalBarConfig({ feverFlamePreset: "fire" });
  assert.equal(migrated.feverFlameEnabled, true);
  assert.equal(migrated.feverFlameConfig.preset, "fire");
  assert.equal(migrated.feverFlameConfig.layerMode, "behind");
  assert.ok(migrated.feverFlameConfig.rimGlow <= 0.3);

  const customCfg = normalizeGoalBarConfig({
    feverFlameEnabled: false,
    feverFlameOpacity: 65,
    feverFlameConfig: {
      ...migrated.feverFlameConfig,
      rimGlow: 0,
      embers: 0,
      zoneTop: 0,
    },
  });
  assert.equal(customCfg.feverFlameEnabled, false);
  assert.equal(customCfg.feverFlameOpacity, 65);
  assert.equal(customCfg.feverFlameConfig.rimGlow, 0);
  assert.equal(customCfg.feverFlameConfig.embers, 0);
  assert.equal(customCfg.feverFlameConfig.zoneTop, 0);

  const flameEvents = [];
  const engine = new GoalBarEngine(
    {
      onFeverFlameUpdated: (cfg, remainingMs) => {
        flameEvents.push(`update:${cfg.feverFlameConfig.rimGlow}:${remainingMs}`);
      },
      onFeverReset: () => {
        flameEvents.push("reset");
      },
    },
    { mode: "charge", chargeTarget: 100, feverDurationSec: 20 },
  );

  engine.triggerFeverNow(1000);
  engine.configure(
    {
      mode: "charge",
      chargeTarget: 100,
      feverDurationSec: 20,
      feverFlameConfig: {
        ...migrated.feverFlameConfig,
        rimGlow: 0,
      },
    },
    1500,
  );
  engine.reset(2000);
  assert.deepEqual(flameEvents, ["update:0:19500", "reset"]);
});

test("detectLivePlatform 按直播弹幕助手链接与适配器状态识别平台", () => {
  assert.equal(detectLivePlatform({ roomUrl: "https://live.douyin.com/123456" }), "douyin");
  assert.equal(detectLivePlatform({ roomUrl: "https://www.tiktok.com/@anchor/live" }), "tiktok");
  assert.equal(detectLivePlatform({ platformInput: "@anchor" }), "tiktok");
  assert.equal(
    detectLivePlatform({
      roomUrl: "https://live.douyin.com/123456",
      selectedPlatform: "tiktok",
    }),
    "tiktok",
  );
  assert.equal(
    detectLivePlatform({
      roomUrl: "https://live.douyin.com/123456",
      connectedPlatform: "tiktok",
      connectedState: "connected",
    }),
    "tiktok",
  );
});

test("pickDisplayGiftName 与 extractGiftMenuItems 按平台只保留单个礼物名并保持连击匹配", () => {
  const douyinOfficial = new Set(["小心心", "玫瑰", "大啤酒", "嘉年华"]);
  const tiktokOfficial = new Set(["heart", "rose", "sunglasses", "sports car", "galaxy"]);

  assert.equal(pickDisplayGiftName("玫瑰,Rose,鲜花", "", "douyin", douyinOfficial), "玫瑰");
  assert.equal(pickDisplayGiftName("玫瑰,Rose,鲜花", "", "tiktok", tiktokOfficial), "Rose");
  assert.equal(pickDisplayGiftName("火箭,嘉年华,Rocket,Galaxy", "", "douyin", douyinOfficial), "嘉年华");
  assert.equal(pickDisplayGiftName("火箭,嘉年华,Rocket,Galaxy", "", "tiktok", tiktokOfficial), "Galaxy");
  assert.equal(pickDisplayGiftName("小心心,Heart", "", "douyin", douyinOfficial), "小心心");
  assert.equal(pickDisplayGiftName("小心心,Heart", "", "tiktok", tiktokOfficial), "Heart");
  assert.equal(pickDisplayGiftName("小心心", "", "tiktok", tiktokOfficial), "Heart");
  assert.equal(pickDisplayGiftName("Rose", "", "douyin", douyinOfficial), "玫瑰");

  const trig = Object.assign(createBehaviorTrigger("gift"), {
    id: "t-rocket",
    label: "大礼物",
    match: "火箭,嘉年华,Rocket,Galaxy",
    steps: [createBehaviorStep("flame_burst")],
  });

  const douyinItems = extractGiftMenuItems([trig], { maxItems: 6 }, "douyin", douyinOfficial);
  assert.equal(douyinItems[0].triggerText, "嘉年华");

  const tiktokItems = extractGiftMenuItems([trig], { maxItems: 6 }, "tiktok", tiktokOfficial);
  assert.equal(tiktokItems[0].triggerText, "Galaxy");

  const comboHit = matchComboForItem(
    tiktokItems[0],
    {
      "u1:嘉年华": {
        key: "u1:嘉年华",
        giftName: "嘉年华",
        user: "Alice",
        count: 2,
        totalDiamonds: 60000,
        triggerIds: ["t-rocket"],
        ended: false,
        updatedAt: 5000,
      },
    },
    5500,
    3500,
  );
  assert.equal(comboHit?.count, 2);
});

test("normalizeDecorations 将旧版 gift-menu 自动归一为统一 gift 插件并保留配置", () => {
  const normalized = normalizeDecorations([
    {
      id: "plug-legacy",
      src: "",
      kind: "plugin",
      pluginId: "gift-menu",
      pluginConfig: { title: "互动玩法菜单", maxItems: 8 },
      skinId: "dark-neon",
      role: "overlay",
      x: 4,
      y: 14,
      width: 32,
      height: 28,
      zIndex: 12,
      opacity: 100,
      rotation: 0,
      enabled: true,
    },
  ]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].pluginId, "gift");

  const defaultCfg = normalizeGiftMenuConfig({});
  assert.equal(defaultCfg.title, "礼物互动");
  assert.equal(defaultCfg.showTriggers, true);

  const disabledTriggerCfg = normalizeGiftMenuConfig({ showTriggers: false });
  assert.equal(disabledTriggerCfg.showTriggers, false);
});
