import { test } from "node:test";
import assert from "node:assert/strict";

import { parseAiMotionPlan, referenceMotionForMode, referenceMotionJson } from "../src/avatar/motion-editor/core/ai-motion.ts";

const parameters = [
  { id: "ParamAngleZ", name: "歪头", group: "", category: "head", description: "", min: -30, max: 30 },
  { id: "ParamBodyAngleX", name: "转身", group: "", category: "body", description: "", min: -10, max: 10 },
];

test("AI 动作可解析代码围栏及额外说明中的 JSON", () => {
  const plan = parseAiMotionPlan(`结果如下：\n\`\`\`json\n${JSON.stringify({
    name: "挥手",
    summary: "测试",
    duration: 8,
    loop: true,
    curves: [{ id: "ParamAngleZ", keys: [{ t: 0, value: 0 }, { t: 1, value: 0 }] }],
  })}\n\`\`\``, parameters);
  assert.equal(plan.name, "挥手");
  assert.equal(plan.duration, 8);
  assert.equal(plan.loop, true);
  assert.equal(plan.curves.length, 1);
});

test("未知参数被忽略并产生提示，合法曲线仍可使用", () => {
  const plan = parseAiMotionPlan(JSON.stringify({ curves: [
    { id: "InventedLeg", keys: [{ t: 0, value: 0 }, { t: 1, value: 1 }] },
    { id: "ParamAngleZ", keys: [{ t: 0, value: 0 }, { t: 1, value: 20 }] },
  ] }), parameters);
  assert.deepEqual(plan.curves.map((curve) => curve.id), ["ParamAngleZ"]);
  assert.match(plan.warnings[0], /1 个/);
});

test("全部参数未知或没有曲线时拒绝替换草稿", () => {
  assert.throws(() => parseAiMotionPlan(JSON.stringify({ curves: [
    { id: "InventedLeg", keys: [{ t: 0, value: 0 }, { t: 1, value: 1 }] },
  ] }), parameters), /不支持/);
  assert.throws(() => parseAiMotionPlan(JSON.stringify({ curves: [] }), parameters), /没有生成曲线/);
  assert.throws(() => parseAiMotionPlan("not-json", parameters), /动作 JSON/);
});

test("关键帧会排序去重、钳制范围和数值并补齐首尾", () => {
  const plan = parseAiMotionPlan(JSON.stringify({
    duration: 100,
    interpolation: "linear",
    curves: [{ id: "ParamAngleZ", keys: [
      { t: 0.8, value: 999 },
      { t: 0.2, value: -999 },
      { t: 0.8, value: 10 },
    ] }],
  }), parameters);
  assert.equal(plan.duration, 60);
  assert.equal(plan.interpolation, "linear");
  assert.deepEqual(plan.curves[0].keys, [
    { t: 0, value: -30 },
    { t: 0.2, value: -30 },
    { t: 0.8, value: 30 },
    { t: 1, value: 30 },
  ]);
});

test("当前草稿参考每条曲线最多保留 21 帧", () => {
  const curves = [{
    id: "ParamAngleZ",
    keys: Array.from({ length: 160 }, (_, index) => ({ t: index / 159, value: index })),
  }];
  const reference = JSON.parse(referenceMotionJson(curves, 6));
  assert.equal(reference.duration, 6);
  assert.equal(reference.curves[0].keys.length, 21);
  assert.deepEqual(reference.curves[0].keys[0], { t: 0, value: 0 });
  assert.deepEqual(reference.curves[0].keys.at(-1), { t: 1, value: 159 });
  assert.equal(referenceMotionJson([], 6), "");
});

test("只有修改当前模式携带旧时间轴，新建动作始终使用空参考", () => {
  const curves = [{ id: "ParamAngleZ", keys: [{ t: 0, value: 0 }, { t: 1, value: 12 }] }];
  assert.equal(referenceMotionForMode("create", curves, 6), "");
  const reference = JSON.parse(referenceMotionForMode("modify", curves, 6));
  assert.equal(reference.duration, 6);
  assert.deepEqual(reference.curves, curves);
});


test("异常长关键帧输入仍保留归一化末帧", () => {
  const plan = parseAiMotionPlan(JSON.stringify({ curves: [{
    id: "ParamAngleZ",
    keys: Array.from({ length: 200 }, (_, index) => ({ t: 0.2 + index * 0.001, value: 0 })),
  }] }), parameters);
  const keys = plan.curves[0].keys;
  assert.ok(keys.length <= 160);
  assert.equal(keys[0].t, 0);
  assert.equal(keys.at(-1).t, 1);
});
