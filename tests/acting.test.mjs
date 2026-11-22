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
import { IdleLayer } from "../src/avatar/acting/idle.ts";
import { GestureLayer } from "../src/avatar/acting/gestures.ts";

const EMOTIONS = ["neutral", "gentle", "happy", "excited", "moved", "surprised", "calm"];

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
