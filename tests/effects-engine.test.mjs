// 粒子动效引擎回归测试：用 canvas 2D 上下文桩模拟多帧渲染
import { test } from "node:test";
import assert from "node:assert/strict";
import { startAvatarEffect, AVATAR_EFFECTS } from "../src/avatar/effects.ts";

function makeCanvasStub(onArc) {
  const calls = { draw: 0, clear: 0 };
  const ctx = new Proxy(
    { canvas: null },
    {
      get(target, prop) {
        if (prop === "canvas") return target.canvas;
        if (prop === "clearRect") return () => calls.clear++;
        if (prop === "arc") return (x, y, r) => { calls.draw++; onArc?.(r); };
        if (prop === "fill" || prop === "stroke" || prop === "moveTo" || prop === "lineTo" || prop === "fillRect" || prop === "ellipse" || prop === "bezierCurveTo") {
          return () => calls.draw++;
        }
        return () => {};
      },
      set() {
        return true;
      },
    },
  );
  const canvas = {
    width: 0,
    height: 0,
    clientWidth: 420,
    clientHeight: 560,
    getContext: () => ctx,
  };
  ctx.canvas = canvas;
  return { canvas, calls };
}

let rafQueue = [];
globalThis.requestAnimationFrame = (cb) => {
  rafQueue.push(cb);
  return rafQueue.length;
};
globalThis.cancelAnimationFrame = () => {};
globalThis.window = { devicePixelRatio: 1 };

let now = 0;
function pumpFrames(count) {
  for (let i = 0; i < count; i++) {
    now += 16.7;
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb(now);
  }
}

for (const preset of AVATAR_EFFECTS) {
  test(`动效预设 ${preset.id} 持续渲染`, () => {
    const { canvas, calls } = makeCanvasStub();
    const stop = startAvatarEffect(canvas, preset.id);
    // 特效引擎限帧 30fps（相邻 rAF 跳帧）：泵 62 帧约 30 次有效绘制（浮点节拍允许 ±1）
    pumpFrames(62);
    assert.ok(calls.draw > 0, "应有粒子绘制调用");
    assert.ok(calls.clear >= 29 && calls.clear <= 31, `限帧后约 30 次清屏，实际 ${calls.clear}`);
    assert.ok(canvas.width > 0 && canvas.height > 0, "画布缓冲应已建立");
    stop();
    rafQueue = [];
  });
}

test("未知动效 id 回退到飘雪且不抛异常", () => {
  const { canvas, calls } = makeCanvasStub();
  const stop = startAvatarEffect(canvas, "no-such-effect");
  pumpFrames(10);
  assert.ok(calls.draw > 0);
  stop();
  rafQueue = [];
});

test("粒子大小倍率放大绘制半径且每次绘制读取", () => {
  // 飘雪粒子原始半径 1.2-3.4；倍率 2 后应出现 >3.4 的半径
  const radii = [];
  const { canvas } = makeCanvasStub((radius) => radii.push(radius));
  let reads = 0;
  const stop = startAvatarEffect(canvas, "snow", () => {
    reads += 1;
    return 2;
  });
  pumpFrames(40);
  stop();
  rafQueue = [];
  assert.ok(reads > 0, "每帧应读取倍率");
  assert.ok(
    radii.some((radius) => radius > 3.4),
    `倍率 2 时应出现大于原始上限 3.4 的粒子半径，实际最大 ${Math.max(...radii)}`,
  );
});
