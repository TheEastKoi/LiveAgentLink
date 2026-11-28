// AI 拟人层纯逻辑回归：情绪基线、参数映射、待机与节拍
import { test } from "node:test";
import assert from "node:assert/strict";
import { emotionBaseline, allChannels } from "../src/avatar/acting/emotions.ts";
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
