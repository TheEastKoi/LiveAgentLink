// 动捕滤波：One Euro 平滑与弹簧-阻尼惯性的纯逻辑回归
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OneEuroFilter,
  SpringFollow,
  inertiaParams,
  inertiaSamples,
  smoothSamples,
} from "../src/avatar/motion-editor/capture/filter.ts";

const DT = 1 / 15;

function variance(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

test("OneEuroFilter：常量信号原样通过", () => {
  const filter = new OneEuroFilter(1.2, 0.8, DT);
  const outputs = Array.from({ length: 30 }, () => filter.next(0.4));
  for (const value of outputs) assert.ok(Math.abs(value - 0.4) < 1e-9);
});

test("OneEuroFilter：叠加高频噪声后方差显著下降", () => {
  const raw = Array.from({ length: 120 }, (_, index) => 0.5 + (index % 2 === 0 ? 0.2 : -0.2));
  const smoothed = smoothSamples(
    raw.map((value, index) => ({ t: index / 119, value })),
    DT,
    { minCutoff: 1.2, beta: 0.8 },
  ).map((sample) => sample.value);
  assert.ok(variance(smoothed) < variance(raw) * 0.2);
});

test("OneEuroFilter：阶跃信号最终跟上目标（低滞后）", () => {
  const filter = new OneEuroFilter(2.5, 2, DT);
  let value = 0;
  for (let index = 0; index < 45; index += 1) value = filter.next(1);
  assert.ok(value > 0.95, `45 帧后仍未跟上：${value}`);
});

test("SpringFollow：从静止追随阶跃，过冲后回落到目标附近", () => {
  const spring = new SpringFollow(180, 12, DT);
  assert.equal(spring.next(0), 0); // 首帧直通
  let value = 0;
  let peak = 0;
  for (let index = 0; index < 60; index += 1) {
    value = spring.next(index < 10 ? 0 : 1);
    peak = Math.max(peak, value);
  }
  assert.ok(Math.abs(value - 1) < 0.05, `未收敛到目标：${value}`);
  assert.ok(peak > 1.05 && peak < 1.3, `过冲不符合预期：${peak}`);
});

test("inertiaParams：强度 0 无弹簧，强度越大参数越大", () => {
  assert.deepEqual(inertiaParams(0), { stiffness: 0, damping: 0 });
  assert.ok(inertiaParams(0.5).stiffness < inertiaParams(1).stiffness);
});

test("inertiaSamples：强度 0 原样返回，强度 1 产生过冲且收敛", () => {
  const samples = Array.from({ length: 60 }, (_, index) => ({ t: index / 59, value: index < 10 ? 0 : 1 }));
  assert.equal(inertiaSamples(samples, DT, 0), samples);
  const shaped = inertiaSamples(samples, DT, 1);
  assert.equal(shaped.length, samples.length);
  const peak = Math.max(...shaped.map((sample) => sample.value));
  assert.ok(peak > 1.05 && peak < 1.3, `过冲不符合预期：${peak}`);
  assert.ok(Math.abs(shaped[shaped.length - 1].value - 1) < 0.1);
});

test("smoothSamples：样本数量与时间不变", () => {
  const samples = Array.from({ length: 90 }, (_, index) => ({ t: index / 89, value: Math.sin(index / 5) }));
  const smoothed = smoothSamples(samples, DT, { minCutoff: 1, beta: 1 });
  assert.equal(smoothed.length, samples.length);
  assert.deepEqual(smoothed.map((sample) => sample.t), samples.map((sample) => sample.t));
});
