import test from "node:test";
import assert from "node:assert/strict";

import {
  computeMicMouthLevel,
  DEFAULT_DIRECTOR_HOTKEYS,
  normalizeDirectorHotkeys,
  PushToTalkController,
} from "../src/avatar/director/ptt.ts";

test("computeMicMouthLevel 过滤底噪并线性钳制在 0..1", () => {
  const silence = new Float32Array([0.004, -0.005, 0.002, -0.001]);
  assert.equal(computeMicMouthLevel(silence), 0);

  const normalSpeech = new Float32Array([0.12, -0.12, 0.12, -0.12]);
  const lv = computeMicMouthLevel(normalSpeech);
  assert.ok(lv > 0.3 && lv <= 1);

  const loud = new Float32Array([0.9, -0.9, 0.85, -0.85]);
  assert.equal(computeMicMouthLevel(loud), 1);
});

test("normalizeDirectorHotkeys 与 PushToTalkController 接管/交还周期完整", async () => {
  const keys = normalizeDirectorHotkeys({ ptt: "F7", panic: "" });
  assert.equal(keys.ptt, "F7");
  assert.equal(keys.panic, DEFAULT_DIRECTOR_HOTKEYS.panic);

  let started = 0;
  let handedBack = 0;
  const ptt = new PushToTalkController({
    handbackDelayMs: 25,
    onStart: () => {
      started += 1;
    },
    onHandback: () => {
      handedBack += 1;
    },
  });

  await ptt.press();
  assert.equal(ptt.isActive(), true);
  assert.equal(started, 1);

  ptt.release();
  assert.equal(ptt.isActive(), false);
  assert.equal(ptt.isHandingBack(), true);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ptt.isHandingBack(), false);
  assert.equal(handedBack, 1);
  ptt.dispose();
});
