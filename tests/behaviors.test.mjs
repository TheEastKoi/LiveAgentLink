// 行为插件运行时回归测试：匹配、去重、冷却、串行步骤与旧礼物迁移
import test from "node:test";
import assert from "node:assert/strict";

import { BehaviorRuntime } from "../src/avatar/behaviors/runtime.ts";
import {
  computeGiftTier,
  createBehaviorStep,
  createBehaviorTrigger,
  normalizeBehaviorSettings,
} from "../src/avatar/behaviors/types.ts";
import { songQueryOf } from "../src/avatar/behaviors/host.ts";
import { migrateGiftMappings } from "../src/avatar/behaviors/migrate.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 造一个宿主，记录每个步骤的类型与顺序 */
function makeHost() {
  const calls = [];
  return {
    calls,
    host: {
      async perform(step) {
        calls.push(`perform:${step.text ?? ""}`);
      },
      async burst(step) {
        calls.push(`burst:${step.effect ?? ""}`);
      },
      async subtitle(step) {
        calls.push(`subtitle:${step.text ?? ""}`);
      },
    },
  };
}

function giftTrigger(overrides = {}) {
  const trigger = createBehaviorTrigger("gift");
  trigger.match = "火箭,火箭筒 *";
  trigger.cooldownSec = 0;
  trigger.steps = [createBehaviorStep("perform")];
  return Object.assign(trigger, overrides);
}

test("礼物按逗号拆分并支持通配符", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger();
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [trigger] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "a" });
  await tick();
  runtime.handleEvent({ kind: "gift", giftName: "火箭筒 超级版", eventId: "b" });
  await tick();
  assert.equal(calls.length, 2);
  runtime.handleEvent({ kind: "gift", giftName: "小心心", eventId: "c" });
  await tick();
  assert.equal(calls.length, 2);
});

test("同一事件 id 只触发一次（真实与模拟事件共用去重）", async () => {
  const { calls, host } = makeHost();
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [giftTrigger()] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "same" });
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "same" });
  await tick();
  await tick();
  assert.equal(calls.length, 1);
});

test("冷却期内的连击礼物不重复表演", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger({ cooldownSec: 60 });
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [trigger] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "a" });
  await tick();
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "b" });
  await tick();
  assert.equal(calls.length, 1);
});

test("步骤按面板顺序串行执行，粒子在表演之前", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger();
  trigger.steps = [
    Object.assign(createBehaviorStep("burst"), { effect: "confetti" }),
    Object.assign(createBehaviorStep("perform"), { text: "感谢火箭" }),
    Object.assign(createBehaviorStep("subtitle"), { text: "谢谢老板" }),
  ];
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [trigger] }), host);
  await runtime.simulate(trigger.id);
  assert.deepEqual(calls, ["burst:confetti", "perform:感谢火箭", "subtitle:谢谢老板"]);
});

test("面板模拟跳过冷却，但同一触发器仍然串行", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger({ cooldownSec: 600 });
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [trigger] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "a" });
  await tick();
  await runtime.simulate(trigger.id);
  assert.equal(calls.length, 2);
});

test("关闭行为插件后事件与模拟都不执行", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger();
  const runtime = new BehaviorRuntime(() => ({ enabled: false, triggers: [trigger] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "火箭", eventId: "a" });
  await runtime.simulate(trigger.id);
  await tick();
  assert.equal(calls.length, 0);
});

test("normalize 限制触发器与步骤数量并补默认值", () => {
  const triggers = Array.from({ length: 60 }, () => {
    const trigger = createBehaviorTrigger("gift");
    trigger.steps = Array.from({ length: 20 }, () => createBehaviorStep("perform"));
    return trigger;
  });
  const settings = normalizeBehaviorSettings({ triggers });
  assert.equal(settings.enabled, true);
  assert.equal(settings.triggers.length, 50);
  assert.equal(settings.triggers[0].steps.length, 12);
  assert.equal(settings.migrated, false);
  assert.equal(normalizeBehaviorSettings(null).triggers.length, 0);
});

test("旧礼物插件映射按礼物合并成触发器", () => {
  const decorations = [
    {
      id: "d1",
      kind: "plugin",
      pluginId: "gift",
      enabled: true,
      pluginConfig: {
        mappings: [
          { gift: "火箭", actionType: "motion", action: "举手切默认手" },
          { gift: "火箭", actionType: "expression", action: "爱心眼" },
          { gift: "小心心", actionType: "expression", action: "脸红" },
        ],
      },
    },
  ];
  const triggers = migrateGiftMappings(decorations);
  assert.equal(triggers.length, 2);
  const rocket = triggers.find((item) => item.match === "火箭");
  assert.equal(rocket.steps.length, 2);
  assert.equal(rocket.steps[0].motion, "举手切默认手");
  assert.equal(rocket.steps[1].expression, "爱心眼");
});

test("停用的旧礼物插件不参与迁移", () => {
  const decorations = [
    {
      id: "d1",
      kind: "plugin",
      pluginId: "gift",
      enabled: false,
      pluginConfig: { mappings: [{ gift: "火箭", actionType: "motion", action: "挥手" }] },
    },
  ];
  assert.equal(migrateGiftMappings(decorations).length, 0);
});

test("导出再导入的配置保持触发器与步骤内容", () => {
  const settings = {
    enabled: true,
    triggers: [
      {
        id: "t1",
        kind: "keyword",
        label: "点歌",
        match: "点歌",
        enabled: true,
        cooldownSec: 5,
        intervalSec: 0,
        steps: [
          { id: "s1", kind: "song", songName: "", songMode: "listen", delayMs: 0 },
          { id: "s2", kind: "subtitle", text: "点歌中", delayMs: 0 },
        ],
      },
    ],
  };
  const restored = normalizeBehaviorSettings(JSON.parse(JSON.stringify(settings)));
  assert.equal(restored.triggers.length, 1);
  const trigger = restored.triggers[0];
  assert.equal(trigger.match, "点歌");
  assert.equal(trigger.steps.length, 2);
  assert.equal(trigger.steps[0].songMode, "listen");
  assert.equal(trigger.steps[1].text, "点歌中");
  assert.equal(trigger.cooldownSec, 5);
});

test("computeGiftTier 按数量与价值分级", () => {
  assert.equal(computeGiftTier(1, 1).tier, "small");
  assert.equal(computeGiftTier(3, 1).tier, "medium");
  assert.equal(computeGiftTier(1, 19).tier, "medium");
  assert.equal(computeGiftTier(10, 1).tier, "large");
  assert.equal(computeGiftTier(1, 199).tier, "large");
});

test("visual/avatar/speech 不同轨道并行互不阻塞", async () => {
  let releaseVisual = () => {};
  const visualGate = new Promise((resolve) => {
    releaseVisual = resolve;
  });
  const calls = [];
  const host = {
    async perform(step) {
      calls.push(`perform:${step.text ?? ""}`);
    },
    async burst(step) {
      calls.push(`burst:${step.effect ?? ""}`);
      await visualGate;
    },
    async subtitle(step) {
      calls.push(`subtitle:${step.text ?? ""}`);
    },
    async song() {},
  };
  const visualOnly = giftTrigger({ id: "v", match: "花", steps: [Object.assign(createBehaviorStep("burst"), { effect: "hearts" })] });
  const avatarOnly = Object.assign(createBehaviorTrigger("enter"), {
    id: "a",
    cooldownSec: 0,
    steps: [Object.assign(createBehaviorStep("perform"), { text: "" })],
  });
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [visualOnly, avatarOnly] }), host);
  runtime.handleEvent({ kind: "gift", giftName: "花", eventId: "g1" });
  await tick();
  // visual 轨道阻塞中，avatar 轨道仍能立即执行
  runtime.handleEvent({ kind: "enter", eventId: "e1" });
  await tick();
  assert.equal(calls.includes("perform:"), true);
  releaseVisual();
});

test("无 eventId 的回退去重在超过 60s TTL 后可再次触发", async () => {
  const { calls, host } = makeHost();
  const trigger = giftTrigger({ cooldownSec: 0 });
  const runtime = new BehaviorRuntime(() => ({ enabled: true, triggers: [trigger] }), host);
  const realNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;
  try {
    runtime.handleEvent({ kind: "gift", giftName: "火箭" });
    await tick();
    fakeNow += 5000;
    runtime.handleEvent({ kind: "gift", giftName: "火箭" });
    await tick();
    assert.equal(calls.length, 1);
    fakeNow += 61_000;
    runtime.handleEvent({ kind: "gift", giftName: "火箭" });
    await tick();
    assert.equal(calls.length, 2);
  } finally {
    Date.now = realNow;
  }
});

test("songQueryOf 按最长匹配别名剥离前缀，避免短别名抢先截断", () => {
  const trigger = Object.assign(createBehaviorTrigger("keyword"), { match: "唱,唱一首" });
  const step = createBehaviorStep("song");
  assert.equal(songQueryOf(step, trigger, { text: "唱一首 稻香" }), "稻香");
  assert.equal(songQueryOf(step, trigger, { text: "唱 青花瓷" }), "青花瓷");
});
