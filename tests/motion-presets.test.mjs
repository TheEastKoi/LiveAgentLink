import { test } from "node:test";
import assert from "node:assert/strict";

import { createParameterPreset } from "../src/avatar/motion-editor/core/presets.ts";

test("部位默认预设会立即产生变化并回到模型默认值", () => {
  const keys = createParameterPreset({
    id: "ParamAngleZ",
    category: "head",
    min: -30,
    max: 30,
    defaultValue: 0,
  });
  assert.deepEqual(keys.map((key) => key.t), [0, 0.25, 0.5, 0.75, 1]);
  assert.equal(keys[0].value, 0);
  assert.equal(keys.at(-1).value, 0);
  assert.ok(keys[1].value > 0);
  assert.ok(keys[3].value < 0);
  assert.ok(keys.every((key) => key.value >= -30 && key.value <= 30));
});

test("默认值位于最小值时向有效一侧运动，不生成半条平线", () => {
  const keys = createParameterPreset({
    id: "ParamMouthOpenY",
    category: "face",
    min: 0,
    max: 1,
    defaultValue: 0,
  });
  assert.deepEqual(keys.map((key) => key.value), [0, 0.2, 0, 0.2, 0]);
});

test("单次动作与静止预设保留默认值并遵守范围", () => {
  const parameter = {
    id: "Param36",
    category: "arms",
    min: -2,
    max: 3,
    defaultValue: 2.8,
  };
  assert.deepEqual(createParameterPreset(parameter, "pulse"), [
    { t: 0, value: 2.8 },
    { t: 0.5, value: 1.05 },
    { t: 1, value: 2.8 },
  ]);
  assert.deepEqual(createParameterPreset(parameter, "static"), [
    { t: 0, value: 2.8 },
    { t: 1, value: 2.8 },
  ]);
});

test("固定参数和缺失范围也能生成合法关键帧", () => {
  assert.deepEqual(createParameterPreset({
    id: "Fixed",
    category: "advanced",
    min: 1,
    max: 1,
    defaultValue: 1,
  }), [{ t: 0, value: 1 }, { t: 1, value: 1 }]);
  const fallback = createParameterPreset({ id: "Custom", category: "advanced" });
  assert.equal(fallback.length, 5);
  assert.ok(fallback.every((key) => Number.isFinite(key.value)));
});
