import test from "node:test";
import assert from "node:assert/strict";

import { ComboPitchTracker, COMBO_PITCH_WINDOW_MS, MAX_COMBO_PITCH } from "../src/avatar/audio/sfx.ts";
import { CameraFxController } from "../src/avatar/camera/fx.ts";
import { FlameOverrideController } from "../src/avatar/flame/override.ts";
import { defaultFlameConfig } from "../src/avatar/flame/types.ts";
import { BehaviorRuntime } from "../src/avatar/behaviors/runtime.ts";
import {
  createBehaviorStep,
  createBehaviorTrigger,
  formatBehaviorTemplate,
  normalizeBehaviorSettings,
} from "../src/avatar/behaviors/types.ts";
import { PreReactionEngine } from "../src/avatar/behaviors/prereact.ts";

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("ComboPitchTracker 连击升调递增且封顶 1.65，超过 4 秒重置", () => {
  const tracker = new ComboPitchTracker();
  const base = 10_000;
  const r1 = tracker.next("u1:rose", 0.06, base);
  assert.equal(r1.count, 1);
  assert.equal(r1.playbackRate, 1.0);

  const r2 = tracker.next("u1:rose", 0.06, base + 300);
  assert.equal(r2.count, 2);
  assert.equal(r2.playbackRate, 1.06);

  let last = r2;
  for (let i = 0; i < 20; i += 1) {
    last = tracker.next("u1:rose", 0.06, base + 600 + i * 100);
  }
  assert.equal(last.playbackRate, MAX_COMBO_PITCH);

  const reset = tracker.next("u1:rose", 0.06, base + 2600 + COMBO_PITCH_WINDOW_MS + 10);
  assert.equal(reset.count, 1);
  assert.equal(reset.playbackRate, 1.0);
});

test("CameraFxController 生成震屏/推脸/滤镜帧并在到期后自动归零失活", () => {
  const controller = new CameraFxController();
  assert.equal(controller.sample(1000).active, false);

  controller.trigger({ action: "zoom_punch", strength: 1.2, durationMs: 1000 }, 1000);
  const peak = controller.sample(1120);
  assert.equal(peak.active, true);
  assert.ok(peak.zoomOffset > 0.2);
  assert.ok(peak.transform.includes("scale("));

  controller.trigger({ action: "flash", strength: 1, durationMs: 400 }, 1000);
  const flashFrame = controller.sample(1060);
  assert.ok(flashFrame.flashOpacity > 0.3);

  controller.trigger({ action: "bw_slow", strength: 1, durationMs: 500 }, 1000);
  const bwFrame = controller.sample(1250);
  assert.ok(bwFrame.filter.includes("grayscale("));
  assert.ok(bwFrame.vignetteOpacity > 0.2);

  const expired = controller.sample(2200);
  assert.equal(expired.active, false);
  assert.equal(expired.transform, "none");
  assert.equal(expired.filter, "none");
});

test("FlameOverrideController 支持限时火焰爆发与充能条能量实时耦合", () => {
  const ctrl = new FlameOverrideController();
  const base = defaultFlameConfig();

  // 常态无爆发无耦合：保持原样与未挂载不显示
  assert.equal(ctrl.resolveOpacity(0, false, 1000), 0);
  assert.equal(ctrl.resolveConfig(base, 1000).intensity, base.intensity);

  // 开启充能耦合：按 0.6 + 0.8 * energyRatio 缩放强度
  ctrl.updateState({ energyRatio: 1.0, feverActive: true, coupleFlame: true });
  const coupled = ctrl.resolveConfig(base, 1000);
  assert.ok(coupled.intensity > base.intensity);
  assert.ok(coupled.speed > base.speed);

  // 触发限时爆发：即使无基础火焰图层，opacity > 0，切换成预设色并大幅提强度
  ctrl.triggerBurst({ preset: "gold", intensity: 1.8, sharpness: 0.92, durationMs: 1000 }, 2000);
  const burstCfg = ctrl.resolveConfig(base, 2200);
  assert.equal(burstCfg.preset, "gold");
  assert.equal(burstCfg.intensity, 1.8);
  assert.equal(burstCfg.sharpness, 0.92);
  assert.ok(burstCfg.rimGlow <= 0.45);
  assert.ok(ctrl.resolveOpacity(0, false, 2200) > 0.9);
  assert.equal(ctrl.resolveOpacity(0, false, 3100), 0);

  // 完整火焰配置覆盖：保留 0 描边 / behind 层级 / zoneTop 与指定透明度，并支持 clear 立即清除
  ctrl.triggerBurst(
    {
      config: {
        ...base,
        preset: "cyan",
        layerMode: "behind",
        rimGlow: 0,
        zoneTop: 0.2,
      },
      opacity: 0.5,
      durationMs: 2000,
    },
    4000,
  );
  const customBurstCfg = ctrl.resolveConfig(base, 4200);
  assert.equal(customBurstCfg.preset, "cyan");
  assert.equal(customBurstCfg.layerMode, "behind");
  assert.equal(customBurstCfg.rimGlow, 0);
  assert.equal(customBurstCfg.zoneTop, 0.2);
  assert.equal(ctrl.resolveOpacity(0, false, 4200), 0.5);

  ctrl.triggerBurst({ clear: true }, 4300);
  assert.equal(ctrl.resolveOpacity(0, false, 4300), 0);
});

test("BehaviorSettings 序列化与规范化完整保留新步骤及触发阶梯字段", () => {
  const sfxStep = Object.assign(createBehaviorStep("sfx"), {
    sfxId: "vine_boom",
    sfxVolume: 1.1,
    comboPitchStep: 0.08,
  });
  const camStep = Object.assign(createBehaviorStep("camera_fx"), {
    cameraAction: "glitch",
    cameraStrength: 1.3,
    durationMs: 800,
  });
  const flameStep = Object.assign(createBehaviorStep("flame_burst"), {
    flamePreset: "cyan",
    flameIntensity: 1.9,
    flameSharpness: 0.91,
    durationMs: 6000,
  });

  const trigger = Object.assign(createBehaviorTrigger("gift"), {
    match: "玫瑰",
    minCombo: 10,
    deferSpeechOnCombo: true,
    steps: [sfxStep, camStep, flameStep],
  });
  const likeTrigger = Object.assign(createBehaviorTrigger("like_milestone"), {
    threshold: 250,
  });
  const surgeTrigger = Object.assign(createBehaviorTrigger("chat_surge"), {
    threshold: 12,
    windowSec: 8,
  });

  const restored = normalizeBehaviorSettings(
    JSON.parse(JSON.stringify({ enabled: true, triggers: [trigger, likeTrigger, surgeTrigger] })),
  );
  assert.equal(restored.triggers.length, 3);
  assert.equal(restored.triggers[0].minCombo, 10);
  assert.equal(restored.triggers[0].deferSpeechOnCombo, true);
  assert.equal(restored.triggers[0].steps[0].comboPitchStep, 0.08);
  assert.equal(restored.triggers[0].steps[1].cameraAction, "glitch");
  assert.equal(restored.triggers[0].steps[2].flamePreset, "cyan");
  assert.equal(restored.triggers[1].threshold, 250);
  assert.equal(restored.triggers[2].threshold, 12);
  assert.equal(restored.triggers[2].windowSec, 8);
});

test("BehaviorRuntime 连击阶梯 + deferSpeechOnCombo + 聚合触发器正确运作", async () => {
  const calls = [];
  const comboNotices = [];
  const host = {
    async perform(step, _trigger, ctx) {
      calls.push(`perform:${formatBehaviorTemplate(step.text || "", ctx)}`);
    },
    async dance(step) {
      calls.push(`dance:${step.danceId}`);
    },
    async burst(step) {
      calls.push(`burst:${step.effect}`);
    },
    async subtitle(step, _trigger, ctx) {
      calls.push(`subtitle:${formatBehaviorTemplate(step.text || "", ctx)}`);
    },
    async song() {},
    async sfx(step, _trigger, ctx) {
      calls.push(`sfx:${step.sfxId}:${ctx.comboCount}`);
    },
    async camera_fx(step) {
      calls.push(`cam:${step.cameraAction}`);
    },
    async flame_burst(step) {
      calls.push(`flame:${step.flamePreset}`);
    },
  };

  // 基础礼物：每次必响音效，但语音感谢等到连击结算后仅说一次（含最终连击数）
  const baseGift = Object.assign(createBehaviorTrigger("gift"), {
    id: "g-base",
    match: "玫瑰",
    cooldownSec: 0,
    minCombo: 1,
    deferSpeechOnCombo: true,
    steps: [
      createBehaviorStep("sfx"),
      Object.assign(createBehaviorStep("perform"), { text: "谢谢{user}的{gift}×{count}" }),
    ],
  });
  // 第 3 连击阶梯：满 3 个触发相机+火焰觉醒（一轮连击只触发一次）
  const tier3Gift = Object.assign(createBehaviorTrigger("gift"), {
    id: "g-tier3",
    match: "玫瑰",
    cooldownSec: 0,
    minCombo: 3,
    steps: [createBehaviorStep("camera_fx"), createBehaviorStep("flame_burst")],
  });
  const likeMilestone = Object.assign(createBehaviorTrigger("like_milestone"), {
    id: "like-10",
    threshold: 10,
    cooldownSec: 0,
    steps: [Object.assign(createBehaviorStep("subtitle"), { text: "点赞冲破{likeTotal}!" })],
  });
  const chatSurge = Object.assign(createBehaviorTrigger("chat_surge"), {
    id: "surge-3",
    threshold: 3,
    windowSec: 10,
    cooldownSec: 60,
    steps: [createBehaviorStep("burst")],
  });
  const goalTrigger = Object.assign(createBehaviorTrigger("goal_reached"), {
    id: "goal-1",
    cooldownSec: 0,
    steps: [createBehaviorStep("flame_burst")],
  });

  const runtime = new BehaviorRuntime(
    () => ({ enabled: true, triggers: [baseGift, tier3Gift, likeMilestone, chatSurge, goalTrigger] }),
    host,
    {
      comboWindowMs: 5000,
      comboSettleMs: 60,
      onGiftCombo: (n) => comboNotices.push(n),
    },
  );

  // 连发 3 次玫瑰
  runtime.handleEvent({ kind: "gift", giftName: "玫瑰", count: 1, userId: "u1", userName: "Alice", eventId: "g1" });
  runtime.handleEvent({ kind: "gift", giftName: "玫瑰", count: 1, userId: "u1", userName: "Alice", eventId: "g2" });
  runtime.handleEvent({ kind: "gift", giftName: "玫瑰", count: 1, userId: "u1", userName: "Alice", eventId: "g3" });
  await tick(15);

  // 连击尚未结算：3 次即时音效已触发、第 3 连击镜头+火焰触发，语音 0 次
  assert.equal(calls.filter((c) => c.startsWith("sfx:")).length, 3);
  assert.equal(calls.filter((c) => c.startsWith("cam:")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("flame:")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("perform:")).length, 0);

  // 等待结算窗口结束：汇总只触发 ONE 次感谢语音，且 count === 3
  await tick(90);
  const speeches = calls.filter((c) => c.startsWith("perform:"));
  assert.deepEqual(speeches, ["perform:谢谢Alice的玫瑰×3"]);
  assert.equal(comboNotices.at(-1)?.ended, true);

  // 点赞累计里程碑测试（每满 10 赞触发）
  runtime.handleEvent({ kind: "like", likeCount: 6, eventId: "l1" });
  await tick(10);
  assert.equal(calls.some((c) => c.startsWith("subtitle:")), false);
  runtime.handleEvent({ kind: "like", likeCount: 5, eventId: "l2" });
  await tick(10);
  assert.equal(calls.includes("subtitle:点赞冲破11!"), true);

  // 弹幕暴涨触发（窗口内满 3 条弹幕）
  runtime.handleEvent({ kind: "keyword", text: "666", eventId: "c1" });
  runtime.handleEvent({ kind: "keyword", text: "777", eventId: "c2" });
  runtime.handleEvent({ kind: "keyword", text: "888", eventId: "c3" });
  await tick(10);
  assert.equal(calls.includes("burst:confetti"), true);

  // 充能达成触发
  runtime.handleEvent({ kind: "goal_reached", goalName: "狂热", goalMode: "charge", eventId: "go1" });
  await tick(10);
  assert.equal(calls.filter((c) => c.startsWith("flame:")).length, 2);

  runtime.stop();
});

test("PreReactionEngine 实现 <100ms 预反应、动作节流与自定义音效去重", () => {
  const dispatched = [];
  const engine = new PreReactionEngine({
    sfxThrottleMs: 50,
    actingThrottleMs: 1000,
    onDispatch: (p) => {
      dispatched.push(p);
    },
  });

  // 默认情况：播放预反应音效 + 开心预表情
  const r1 = engine.trigger({ kind: "gift", giftName: "小心心", userId: "u1" }, { enabled: true, triggers: [] }, 1000);
  assert.equal(r1.triggered, true);
  assert.equal(r1.playedSfx, true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].sfxId, "coin_combo");

  // 100ms 内二次连击：仍在 acting 节流期内，只补播升调音效
  const r2 = engine.trigger({ kind: "gift", giftName: "小心心", userId: "u1" }, { enabled: true, triggers: [] }, 1100);
  assert.equal(r2.playedSfx, true);
  assert.equal(r2.comboCount, 2);

  // 当行为触发器已自带 sfx 时，跳过预反应默认音效防止双响
  const customSfxTrigger = Object.assign(createBehaviorTrigger("gift"), {
    match: "玫瑰",
    steps: [createBehaviorStep("sfx")],
  });
  const r3 = engine.trigger(
    { kind: "gift", giftName: "玫瑰", userId: "u2" },
    { enabled: true, triggers: [customSfxTrigger] },
    3000,
  );
  assert.equal(r3.playedSfx, false);
  assert.equal(dispatched.at(-1)?.sfxId, undefined);
});
