// AI 拟人层纯逻辑回归：情绪基线、参数映射、待机与节拍
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emotionBaseline,
  builtinEmotionBaseline,
  listEmotionOptions,
  setCustomEmotions,
  allChannels,
} from "../src/avatar/acting/emotions.ts";
import {
  buildActingProfile,
  denormalize,
  toModelOffset,
  readModelParameters,
} from "../src/avatar/acting/parameters.ts";
import { IdleLayer, SaccadeGazeState } from "../src/avatar/acting/idle.ts";
import { GestureLayer } from "../src/avatar/acting/gestures.ts";
import { SessionMood } from "../src/avatar/acting/mood.ts";
import { AvatarActingController, defaultSettings } from "../src/avatar/acting/AvatarActingController.ts";
import {
  encodeGestureAction,
  encodeMotionAction,
  resolveInitialAiAllow,
  splitAllowedActions,
  syncAiAllowWithOptions,
} from "../src/avatar/acting/allowlist.ts";
import { computeGazeTarget, normalizeGazeFollowConfig } from "../src/avatar/plugins/gazeFollow.ts";

const EMOTIONS = [
  "neutral",
  "gentle",
  "happy",
  "excited",
  "moved",
  "surprised",
  "calm",
  "shy",
  "pout",
  "apologetic",
  "curious",
];

function fakeModel(ids, { min = -1, max = 1, def = 0 } = {}) {
  const n = ids.length;
  return {
    model: {
      getModel: () => ({
        parameters: {
          ids,
          count: n,
          minimumValues: Array.from({ length: n }, () => min),
          maximumValues: Array.from({ length: n }, () => max),
          defaultValues: Array.from({ length: n }, () => def),
        },
      }),
    },
  };
}

test("七种情绪的通道目标都是有限值且在 -1~1 内", () => {
  const channels = allChannels();
  assert.equal(channels.length > 10, true);
  for (const emotion of EMOTIONS) {
    const baseline = emotionBaseline(emotion);
    for (const channel of channels) {
      const value = baseline[channel];
      if (value === undefined) continue;
      assert.equal(Number.isFinite(value), true, `${emotion}.${channel} 非有限值`);
      assert.ok(
        value >= -1 && value <= 1,
        `${emotion}.${channel} 越界: ${value}`,
      );
    }
  }
});

test("未知情绪回退到 neutral", () => {
  assert.deepEqual(emotionBaseline("不存在"), emotionBaseline("neutral"));
});

test("整数 0 对应参数默认值，超界被 clamp", () => {
  const binding = { parameterId: "ParamAngleX", min: -30, max: 30, defaultValue: 5, scale: 1, mode: "additive" };
  assert.equal(denormalize(binding, 0), 5);
  assert.equal(denormalize(binding, 1), 30);
  assert.equal(denormalize(binding, -1), -30);
  assert.equal(denormalize(binding, 9), 30);
  assert.equal(denormalize(binding, -9), -30);
  // additive 偏移不带默认值
  assert.equal(toModelOffset(binding, 0.5), 30);
  assert.equal(toModelOffset(binding, -0.5), -30);
});

test("参数扫描只绑定模型真实存在的参数，并区分 override/additive", () => {
  const model = fakeModel(["ParamMouthForm", "ParamAngleX", "ParamEyeLOpen"]);
  const profile = buildActingProfile("m1", model);
  assert.equal(profile.modelId, "m1");
  assert.equal(profile.bindings.mouthForm.parameterId, "ParamMouthForm");
  assert.equal(profile.bindings.mouthForm.mode, "override");
  assert.equal(profile.bindings.headYaw.parameterId, "ParamAngleX");
  assert.equal(profile.bindings.headYaw.mode, "additive");
  // 模型没有的参数不应绑定
  assert.equal(profile.bindings.breath, undefined);
  assert.equal(profile.bindings.gazeX, undefined);
});

test("手动绑定优先于标准 id", () => {
  const model = fakeModel(["ParamMouthForm", "CustomSmile"]);
  const profile = buildActingProfile("m1", model, { mouthForm: "CustomSmile" });
  assert.equal(profile.bindings.mouthForm.parameterId, "CustomSmile");
});

test("待机层的眨眼有最小间隔且输出有限", () => {
  const idle = new IdleLayer(7);
  const channels = { blink: true, gaze: true, breath: true, head: true };
  const blinkStarts = [];
  let prev = 0;
  for (let ms = 0; ms <= 40_000; ms += 40) {
    const values = idle.sample(ms, channels);
    for (const [key, value] of Object.entries(values)) {
      assert.equal(Number.isFinite(value), true, `${key} 在 ${ms}ms 非有限值`);
    }
    const open = values.eyeOpenL ?? 0;
    if (prev === 0 && open < 0) blinkStarts.push(ms);
    prev = open;
  }
  assert.ok(blinkStarts.length >= 3, `40 秒内应眨眼多次，实际 ${blinkStarts.length}`);
  for (let i = 1; i < blinkStarts.length; i += 1) {
    assert.ok(
      blinkStarts[i] - blinkStarts[i - 1] >= 1900,
      `两次眨眼间隔应 >= 2s，实际 ${blinkStarts[i] - blinkStarts[i - 1]}ms`,
    );
  }
});

test("节拍按进度触发且同一条只触发一次", () => {
  const layer = new GestureLayer();
  layer.startPlan("t1", 0);
  const beats = [
    { at: 0.2, action: "nod", strength: 0.6 },
    { at: 0.6, action: "blink", strength: 0.5 },
  ];
  const fired = new Set();
  layer.syncBeats(beats, 0.1, 0, fired);
  assert.equal(fired.size, 0, "进度未到不应触发");
  layer.syncBeats(beats, 0.3, 100, fired);
  assert.equal(fired.size, 1);
  layer.syncBeats(beats, 0.3, 200, fired);
  assert.equal(fired.size, 1, "重复进度不应重复触发");
  layer.syncBeats(beats, 1, 300, fired);
  assert.equal(fired.size, 2);
  // 动作播完后必须回中立
  const later = layer.sample(300 + 2000);
  for (const [key, value] of Object.entries(later)) {
    assert.ok(Math.abs(value) < 0.01, `${key} 未回中立: ${value}`);
  }
});

test("参数数量为 0 的模型不产生绑定也不会抛错", () => {
  assert.deepEqual(readModelParameters(fakeModel([])), []);
  const profile = buildActingProfile("empty", fakeModel([]));
  assert.deepEqual(profile.bindings, {});
});

test("待机层双眼同步眨眼，且 body 通道可独立关闭", () => {
  const idle = new IdleLayer(3);
  let sawBlink = false;
  for (let ms = 0; ms <= 15_000; ms += 33) {
    const values = idle.sample(ms, { blink: true, gaze: false, breath: false, head: true, body: false });
    assert.equal(values.eyeOpenL, values.eyeOpenR, `第 ${ms}ms 左右眼眨眼应完全同步`);
    if ((values.eyeOpenL ?? 0) < -0.1) sawBlink = true;
    assert.equal(values.bodyYaw, undefined, "关闭 body 通道后不应产生 bodyYaw");
    assert.equal(values.bodyRoll, undefined, "关闭 body 通道后不应产生 bodyRoll");
    assert.notEqual(values.headYaw, undefined, "开启 head 通道后应保留 headYaw");
  }
  assert.equal(sawBlink, true, "15 秒内应至少触发一次同步眨眼");
});

test("摇头动作在周期内包含正负双向摆动并平滑回零", () => {
  const layer = new GestureLayer();
  layer.startPlan("shake-test", 0);
  layer.trigger("shake", 0.8, 0);
  let minYaw = 0;
  let maxYaw = 0;
  for (let ms = 0; ms <= 900; ms += 20) {
    const yaw = layer.sample(ms).headYaw ?? 0;
    if (yaw < minYaw) minYaw = yaw;
    if (yaw > maxYaw) maxYaw = yaw;
  }
  assert.ok(maxYaw > 0.1, `摇头应向正方向摆动，实际 max=${maxYaw}`);
  assert.ok(minYaw < -0.1, `摇头应向负方向摆动，实际 min=${minYaw}`);
  const endYaw = layer.sample(1100).headYaw ?? 0;
  assert.ok(Math.abs(endYaw) < 0.01, `摇头结束后应归零，实际 ${endYaw}`);
});

test("新增手势 doubleNod/leanIn/excitedBounce 产生有效偏移并在结束后归零", () => {
  for (const gesture of ["doubleNod", "leanIn", "excitedBounce"]) {
    const layer = new GestureLayer();
    layer.startPlan(`g-${gesture}`, 0);
    layer.trigger(gesture, 0.85, 0);
    let maxAbs = 0;
    for (let ms = 0; ms <= 1000; ms += 25) {
      const sample = layer.sample(ms);
      for (const value of Object.values(sample)) {
        assert.equal(Number.isFinite(value), true);
        maxAbs = Math.max(maxAbs, Math.abs(value));
      }
    }
    assert.ok(maxAbs > 0.05, `${gesture} 未产生有效动作幅度: ${maxAbs}`);
    const later = layer.sample(2000);
    for (const value of Object.values(later)) {
      assert.ok(Math.abs(value) < 0.01, `${gesture} 未归零: ${value}`);
    }
  }
});

test("SessionMood 按半衰期衰减并在上下界内累计", () => {
  const mood = new SessionMood();
  mood.boost(0.6, 0.5, 1000);
  const s1 = mood.sample(1000);
  assert.equal(s1.energy, 0.6);
  assert.equal(s1.valence, 0.5);
  assert.ok(s1.headActivity > 1);
  // 过界 clamp
  mood.boost(2, 2, 1000);
  const sMax = mood.sample(1000);
  assert.equal(sMax.energy, 1);
  assert.equal(sMax.valence, 1);
  // 经过一个 energy 半衰期（90s），energy 衰减到约 0.5
  const sHalf = mood.sample(1000 + 90_000);
  assert.ok(sHalf.energy > 0.45 && sHalf.energy < 0.55, `energy 半衰期偏差: ${sHalf.energy}`);
});

test("SaccadeGazeState 在注视期间保持有限值并在多次采样间切换注视点", () => {
  const gaze = new SaccadeGazeState();
  const points = [];
  for (let ms = 0; ms <= 10_000; ms += 250) {
    const pt = gaze.sample(ms, 5);
    assert.equal(Number.isFinite(pt.gazeX), true);
    assert.equal(Number.isFinite(pt.gazeY), true);
    assert.ok(Math.abs(pt.gazeX) <= 0.6 && Math.abs(pt.gazeY) <= 0.5);
    points.push(pt);
  }
  const minX = Math.min(...points.map((p) => p.gazeX));
  const maxX = Math.max(...points.map((p) => p.gazeX));
  assert.ok(maxX - minX > 0.05, `扫视范围过小: ${maxX - minX}`);
});

test("AvatarActingController applyCue 与 boostMood 正常驱动模型写入有限值", () => {
  const written = new Map();
  const base = fakeModel([
    "ParamAngleX",
    "ParamAngleY",
    "ParamAngleZ",
    "ParamEyeBallX",
    "ParamEyeBallY",
    "ParamEyeLOpen",
    "ParamEyeROpen",
    "ParamMouthForm",
    "ParamBreath",
  ]);
  base.getParameterValue = (id) => written.get(id) ?? 0;
  base.setParameterRaw = (id, v) => {
    written.set(id, v);
  };
  const settings = defaultSettings();
  settings.enabled = true;
  const controller = new AvatarActingController(settings);
  controller.rebuildProfile("m1", base);
  controller.boostMood(0.3, 0.25, 100);
  controller.applyCue("thinking", 2000, 100);
  controller.update({
    nowMs: 133,
    speech: "speaking",
    mouthOpen: 0.7,
    mouthForm: 0.4,
    motionPlaying: false,
    expressionActive: false,
  });
  assert.ok(written.size >= 4, "应至少写入多个面部与头部参数");
  for (const [id, val] of written) {
    assert.equal(Number.isFinite(val), true, `${id} 非有限值: ${val}`);
  }
});

test("情绪与动作演示即使在总开关关闭下也能产生清晰位移且受上下界钳制", () => {
  const realNow = performance.now;
  let now = 10_000;
  performance.now = () => now;
  try {
    const ids = [
      "ParamAngleX",
      "ParamAngleY",
      "ParamAngleZ",
      "ParamBodyAngleX",
      "ParamBodyAngleZ",
      "ParamMouthForm",
      "ParamBrowLY",
      "ParamBrowRY",
      "ParamEyeLOpen",
      "ParamEyeROpen",
      "ParamEyeBallX",
      "ParamEyeBallY",
    ];
    const values = new Map(ids.map((id) => [id, id.includes("EyeOpen") ? 1 : 0]));
    const model = {
      model: {
        getModel: () => ({
          parameters: {
            ids,
            count: ids.length,
            minimumValues: ids.map((id) =>
              id.startsWith("ParamAngle") || id.startsWith("ParamBody") ? -30 : id.includes("EyeOpen") ? 0 : -1,
            ),
            maximumValues: ids.map((id) =>
              id.startsWith("ParamAngle") || id.startsWith("ParamBody") ? 30 : id.includes("EyeOpen") ? 1.5 : 1,
            ),
            defaultValues: ids.map((id) => (id.includes("EyeOpen") ? 1 : 0)),
          },
        }),
      },
      getParameterValue: (id) => values.get(id) ?? 0,
      setParameterRaw: (id, v) => {
        values.set(id, v);
      },
    };
    const settings = defaultSettings();
    settings.enabled = false;
    settings.idleLifeEnabled = false;
    settings.intensity = 0.5;
    const controller = new AvatarActingController(settings);
    controller.rebuildProfile("m1", model);

    // 动作演示：nod 必须在 300ms 左右驱动明显低头角度，且不越界
    controller.applyPlan(`demo-${now}`, { gaze: "audience", gesture: "nod", beats: [] }, "neutral", 1);
    let minAngleY = 0;
    for (let step = 0; step < 12; step += 1) {
      now += 33;
      controller.update({ nowMs: now, speech: "idle" });
      minAngleY = Math.min(minAngleY, values.get("ParamAngleY") ?? 0);
      assert.ok((values.get("ParamAngleY") ?? 0) >= -30 && (values.get("ParamAngleY") ?? 0) <= 30);
    }
    assert.ok(minAngleY < -10, `nod 演示低头幅度过小: minAngleY=${minAngleY}`);

    // 情绪演示：happy 必须让嘴角和眉毛显著上扬
    now += 2000;
    controller.applyPlan(`demo-${now}`, { gaze: "audience", gesture: "none", beats: [] }, "happy", 1);
    for (let step = 0; step < 10; step += 1) {
      now += 33;
      controller.update({ nowMs: now, speech: "idle" });
    }
    assert.ok((values.get("ParamMouthForm") ?? 0) > 0.5, `happy 演示嘴形幅度不足: ${values.get("ParamMouthForm")}`);
    assert.ok((values.get("ParamBrowLY") ?? 0) > 0.2, `happy 演示眉毛上扬不足: ${values.get("ParamBrowLY")}`);
  } finally {
    performance.now = realNow;
  }
});

test("setCustomEmotions 支持新建与覆盖内置情绪并可恢复默认", () => {
  try {
    setCustomEmotions([
      { id: "happy", label: "超开心", channels: { mouthForm: 0.99, headRoll: 0.35 } },
      { id: "custom-wink", label: "俏皮眨眼", channels: { eyeOpenL: -0.9, mouthForm: 0.6 } },
    ]);
    assert.equal(emotionBaseline("happy").mouthForm, 0.99);
    assert.equal(emotionBaseline("custom-wink").eyeOpenL, -0.9);
    assert.ok(builtinEmotionBaseline("happy").mouthForm !== 0.99, "builtinEmotionBaseline 应始终保持内置默认值");

    const options = listEmotionOptions([
      { id: "happy", label: "超开心", channels: { mouthForm: 0.99 } },
      { id: "custom-wink", label: "俏皮眨眼", channels: { eyeOpenL: -0.9 } },
    ]);
    const happyOpt = options.find((item) => item.value === "happy");
    const customOpt = options.find((item) => item.value === "custom-wink");
    assert.equal(happyOpt?.label, "超开心");
    assert.equal(happyOpt?.overridden, true);
    assert.equal(happyOpt?.custom, false);
    assert.equal(customOpt?.label, "俏皮眨眼");
    assert.equal(customOpt?.custom, true);

    setCustomEmotions([]);
    assert.equal(emotionBaseline("happy").mouthForm, builtinEmotionBaseline("happy").mouthForm);
  } finally {
    setCustomEmotions([]);
  }
});

test("resolveInitialAiAllow / syncAiAllowWithOptions / splitAllowedActions 四块联动一致", () => {
  const options = {
    expressions: ["微笑", "兔牙"],
    emotions: ["neutral", "happy", "custom-sajiao"],
    motions: ["Idle", "Wave"],
    gestures: ["nod", "shake"],
    dances: ["幽灵舞"],
  };

  // 未配置：全部默认选中
  const unconfigured = resolveInitialAiAllow(null, options);
  assert.deepEqual(unconfigured.expressions, ["微笑", "兔牙"]);
  assert.deepEqual(unconfigured.emotions, ["neutral", "happy", "custom-sajiao"]);
  assert.deepEqual(unconfigured.actions, [
    encodeMotionAction("Idle"),
    encodeMotionAction("Wave"),
    encodeGestureAction("nod"),
    encodeGestureAction("shake"),
  ]);
  assert.deepEqual(unconfigured.dances, ["幽灵舞"]);

  // 旧版 v1（无 emotions/gestures/dances 字段）：保留原有表情与皮肤动作，补齐全部情绪、内置动作与舞蹈
  const legacyV1 = resolveInitialAiAllow({ expressions: ["微笑"], motions: ["Wave"] }, options);
  assert.deepEqual(legacyV1.expressions, ["微笑"]);
  assert.deepEqual(legacyV1.emotions, ["neutral", "happy", "custom-sajiao"]);
  assert.deepEqual(splitAllowedActions(legacyV1.actions), {
    motions: ["Wave"],
    gestures: ["nod", "shake"],
  });
  assert.deepEqual(legacyV1.dances, ["幽灵舞"]);

  // 新版 v2 显式配置（含空列表）：严格按保存值过滤并剔除失效项
  const explicitEmpty = resolveInitialAiAllow(
    { expressions: [], motions: [], emotions: [], gestures: [], dances: [] },
    options,
  );
  assert.deepEqual(explicitEmpty, { expressions: [], emotions: [], actions: [], dances: [] });

  const explicitSubset = resolveInitialAiAllow(
    {
      expressions: ["微笑", "已删除表情"],
      motions: ["Wave"],
      emotions: ["happy", "已删除情绪"],
      gestures: ["nod"],
      dances: ["幽灵舞"],
    },
    options,
  );
  assert.deepEqual(explicitSubset.expressions, ["微笑"]);
  assert.deepEqual(explicitSubset.emotions, ["happy"]);
  assert.deepEqual(splitAllowedActions(explicitSubset.actions), {
    motions: ["Wave"],
    gestures: ["nod"],
  });
  assert.deepEqual(explicitSubset.dances, ["幽灵舞"]);

  // 动作编排新增与删除条目时的增量同步：保留未勾选的旧项，只追加新增项并清理已删项
  const nextOptions = {
    expressions: ["微笑", "兔牙", "星星眼"],
    emotions: ["neutral", "happy", "custom-new"],
    motions: ["Idle", "Wave", "Jump"],
    gestures: ["nod", "shake"],
    dances: ["幽灵舞", "KDA八秒"],
  };
  const { draft: synced, changed } = syncAiAllowWithOptions(explicitSubset, options, nextOptions);
  assert.equal(changed, true);
  assert.deepEqual(synced.expressions, ["微笑", "星星眼"]);
  assert.deepEqual(synced.emotions, ["happy", "custom-new"]);
  assert.deepEqual(splitAllowedActions(synced.actions), {
    motions: ["Wave", "Jump"],
    gestures: ["nod"],
  });
  assert.deepEqual(synced.dances, ["幽灵舞", "KDA八秒"]);
});

test("earL/earR 自动绑定多节兽耳链，情绪与动作能同步驱动主副耳节", () => {
  const realNow = performance.now;
  let now = 20_000;
  performance.now = () => now;
  try {
    const ids = ["LEar1", "LEar2", "LEar3", "REar1", "REar2", "REar3", "ParamAngleY"];
    const values = new Map(ids.map((id) => [id, 0]));
    const model = {
      model: {
        getModel: () => ({
          parameters: {
            ids,
            count: ids.length,
            minimumValues: ids.map(() => -30),
            maximumValues: ids.map(() => 30),
            defaultValues: ids.map(() => 0),
          },
        }),
      },
      getParameterValue: (id) => values.get(id) ?? 0,
      setParameterRaw: (id, v) => {
        values.set(id, v);
      },
    };
    const profile = buildActingProfile("whale", model);
    assert.equal(profile.bindings.earL?.parameterId, "LEar1");
    assert.equal(profile.bindings.earL?.extraBindings?.length, 2);
    assert.equal(profile.bindings.earR?.parameterId, "REar1");
    assert.equal(profile.bindings.earR?.extraBindings?.length, 2);

    const settings = defaultSettings();
    settings.idleLifeEnabled = false;
    const controller = new AvatarActingController(settings);
    controller.rebuildProfile("whale", model);
    controller.applyPlan(`demo-${now}`, { gaze: "audience", gesture: "tiltLeft", beats: [] }, "happy", 1);
    for (let step = 0; step < 8; step += 1) {
      now += 33;
      controller.update({ nowMs: now, speech: "idle" });
    }
    assert.ok(Math.abs(values.get("LEar1") ?? 0) > 1, "LEar1 应被驱动");
    assert.ok(Math.abs(values.get("LEar2") ?? 0) > 1, "LEar2 联动链应被驱动");
    assert.ok(Math.abs(values.get("LEar3") ?? 0) > 1, "LEar3 联动链应被驱动");
    assert.ok(Math.abs(values.get("REar1") ?? 0) > 1, "REar1 应被驱动");
  } finally {
    performance.now = realNow;
  }
});

test("眼神跟随输入即使在 AI 拟人总开关关闭时也能驱动视线与头耳微随动", () => {
  const ids = ["ParamEyeBallX", "ParamEyeBallY", "ParamAngleX", "ParamAngleY", "LEar1", "REar1"];
  const values = new Map(ids.map((id) => [id, 0]));
  const model = {
    model: {
      getModel: () => ({
        parameters: {
          ids,
          count: ids.length,
          minimumValues: ids.map((id) => (id.startsWith("ParamEye") ? -1 : -30)),
          maximumValues: ids.map((id) => (id.startsWith("ParamEye") ? 1 : 30)),
          defaultValues: ids.map(() => 0),
        },
      }),
    },
    getParameterValue: (id) => values.get(id) ?? 0,
    setParameterRaw: (id, v) => {
      values.set(id, v);
    },
  };
  const settings = defaultSettings();
  settings.enabled = false;
  settings.idleLifeEnabled = false;
  const controller = new AvatarActingController(settings);
  controller.rebuildProfile("whale", model);
  for (let ms = 0; ms <= 300; ms += 33) {
    controller.update({
      nowMs: 1000 + ms,
      speech: "idle",
      gazeFollow: { x: 0.8, y: 0.5, eyeStrength: 1, headStrength: 0.5, earStrength: 0.5 },
    });
  }
  assert.ok((values.get("ParamEyeBallX") ?? 0) > 0.4, `EyeBallX 应向右随动: ${values.get("ParamEyeBallX")}`);
  assert.ok((values.get("ParamEyeBallY") ?? 0) > 0.25, `EyeBallY 应向上随动: ${values.get("ParamEyeBallY")}`);
  assert.ok((values.get("ParamAngleX") ?? 0) > 2, `头部应随动偏转: ${values.get("ParamAngleX")}`);
  assert.ok(Math.abs(values.get("REar1") ?? 0) > 0.5, `耳朵应随动: ${values.get("REar1")}`);
});

test("待机层启用 ears/brows/mouthForm 时会产生丰富的非零微表情与自发小动作", () => {
  const idle = new IdleLayer(11);
  let maxEar = 0;
  let maxBrow = 0;
  let maxMouth = 0;
  for (let ms = 0; ms <= 20_000; ms += 100) {
    const out = idle.sample(ms, {
      blink: true,
      gaze: true,
      breath: true,
      head: true,
      body: true,
      brows: true,
      mouthForm: true,
      ears: true,
    });
    maxEar = Math.max(maxEar, Math.abs(out.earL ?? 0), Math.abs(out.earR ?? 0));
    maxBrow = Math.max(maxBrow, Math.abs(out.browY_L ?? 0));
    maxMouth = Math.max(maxMouth, Math.abs(out.mouthForm ?? 0));
  }
  assert.ok(maxEar > 0.25, `待机耳朵浮动过小: ${maxEar}`);
  assert.ok(maxBrow > 0.1, `待机眉毛微动过小: ${maxBrow}`);
  assert.ok(maxMouth > 0.1, `待机微微笑意过小: ${maxMouth}`);
});

test("眼神跟随插件工具函数正确翻转 Y 轴、支持镜像并归一化配置", () => {
  const upRight = computeGazeTarget(400, 100, 200, 200, 200, false);
  assert.ok(upRight.x > 0.5 && upRight.y > 0.5, `右上光标应产生正 X 正 Y: ${JSON.stringify(upRight)}`);
  const mirrored = computeGazeTarget(400, 100, 200, 200, 200, true);
  assert.ok(mirrored.x < -0.5 && mirrored.y > 0.5);
  const cfg = normalizeGazeFollowConfig({ mode: "window", eyeStrength: 9, headStrength: -1, invertX: true });
  assert.equal(cfg.mode, "window");
  assert.equal(cfg.eyeStrength, 1.5);
  assert.equal(cfg.headStrength, 0);
  assert.equal(cfg.invertX, true);
});

test("SaccadeGazeState 待机视线以直视前方镜头为主，偶尔短暂向左右轻瞥并快速回正", () => {
  const gaze = new SaccadeGazeState();
  const points = [];
  for (let ms = 0; ms <= 30_000; ms += 100) {
    points.push({ ms, ...gaze.sample(ms, 5) });
  }
  const centeredCount = points.filter(
    (p) => Math.abs(p.gazeX) <= 0.08 && Math.abs(p.gazeY) <= 0.08,
  ).length;
  const centerRatio = centeredCount / points.length;
  assert.ok(centerRatio >= 0.7, `直视镜头占比应 >= 70%，实际 ${(centerRatio * 100).toFixed(1)}%`);

  const xs = points.map((p) => p.gazeX);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const maxAbsX = Math.max(...xs.map((x) => Math.abs(x)));
  assert.ok(maxX - minX > 0.15, `待机扫视应包含左右轻瞥，实际跨度 ${(maxX - minX).toFixed(3)}`);
  assert.ok(maxAbsX >= 0.14, `轻瞥幅度不足，实际 maxAbsX=${maxAbsX.toFixed(3)}`);

  let offCenterRun = 0;
  let maxOffCenterMs = 0;
  for (const p of points) {
    if (Math.abs(p.gazeX) > 0.1) {
      offCenterRun += 100;
      maxOffCenterMs = Math.max(maxOffCenterMs, offCenterRun);
    } else {
      offCenterRun = 0;
    }
  }
  assert.ok(
    maxOffCenterMs <= 2000,
    `单次偏离镜头时长应 <= 2000ms，实际 ${maxOffCenterMs}ms`,
  );
});
