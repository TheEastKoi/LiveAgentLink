// 视频舞蹈核心算法回归：比例无关对齐、透明/绿幕包围盒测量、白名单同步与触发器步骤
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeDancePlacement,
  isChromaKeyPixel,
  measureCharacterBoundsFromRgba,
} from "../src/avatar/dance/alignment.ts";
import { buildDancePrompt, normalizeDanceAsset } from "../src/avatar/dance/types.ts";
import {
  encodeGestureAction,
  encodeMotionAction,
  resolveInitialAiAllow,
  splitAllowedActions,
  syncAiAllowWithOptions,
} from "../src/avatar/acting/allowlist.ts";
import { createBehaviorStep, normalizeBehaviorStep, normalizeBehaviorTrigger } from "../src/avatar/behaviors/types.ts";

test("computeDancePlacement 在横屏/竖屏/方形直播窗口与不同视频比例下保持人物脚底与身高严格无缝对齐", () => {
  const cal = {
    centerX: 0.48,
    footY: 0.9,
    charHeight: 0.72,
    fineScale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  const stages = [
    { name: "16:9 横屏", anchor: { centerX: 384, footY: 400, height: 320 } },
    { name: "9:16 竖屏", anchor: { centerX: 202.5, footY: 660, height: 504 } },
    { name: "1:1 方形", anchor: { centerX: 256, footY: 460, height: 360 } },
  ];
  const videos = [
    { name: "9:16 竖屏舞", width: 720, height: 1280 },
    { name: "3:4 竖图舞", width: 900, height: 1200 },
    { name: "1:1 方形舞", width: 1024, height: 1024 },
  ];

  for (const stage of stages) {
    for (const video of videos) {
      const rect = computeDancePlacement(stage.anchor, video, cal);
      // 视频里人物在屏幕上占据的像素高度必须严格等于当前 Live2D 身高
      const renderedCharHeight = rect.height * cal.charHeight;
      assert.ok(
        Math.abs(renderedCharHeight - stage.anchor.height) < 1e-6,
        `${stage.name} × ${video.name} 身高不匹配`,
      );
      // 视频里人物脚底点 (centerX, footY) 必须精确落在 Live2D 脚底锚点
      const renderedFootX = rect.left + rect.width * cal.centerX;
      const renderedFootY = rect.top + rect.height * cal.footY;
      assert.ok(Math.abs(renderedFootX - stage.anchor.centerX) < 1e-6);
      assert.ok(Math.abs(renderedFootY - stage.anchor.footY) < 1e-6);
    }
  }
});

test("measureCharacterBoundsFromRgba 同时支持 Alpha 透明通道与绿幕抠像测量，并抗边角噪点", () => {
  const width = 40;
  const height = 50;
  const greenChroma = { color: "#00ff00", similarity: 0.24, smoothness: 0.08, spill: 0.6 };

  // 构造带纯绿幕背景的 RGBA 缓冲：主体位于 x=[14..25], y=[8..42]
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const inBody = x >= 14 && x <= 25 && y >= 8 && y <= 42;
      if (inBody) {
        // 蓝白二次元服装配色（绝不能被绿幕误杀）
        rgba[idx] = 80;
        rgba[idx + 1] = 135;
        rgba[idx + 2] = 245;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 255;
      }
    }
  }
  // 故意加一个左上角 1px 噪点
  rgba[0] = 255;
  rgba[1] = 0;
  rgba[2] = 0;
  rgba[3] = 255;

  assert.equal(isChromaKeyPixel(0, 255, 0, greenChroma), true);
  assert.equal(isChromaKeyPixel(80, 135, 245, greenChroma), false);

  const bounds = measureCharacterBoundsFromRgba(rgba, width, height, "chroma", greenChroma);
  assert.equal(bounds.found, true);
  assert.ok(Math.abs(bounds.headY - 8 / height) < 0.03);
  assert.ok(Math.abs(bounds.footY - 43 / height) < 0.03);
  assert.ok(Math.abs(bounds.centerX - 0.5) < 0.03);

  // alpha 模式测量
  const alphaBuf = new Uint8ClampedArray(width * height * 4);
  for (let y = 10; y <= 44; y += 1) {
    for (let x = 10; x <= 29; x += 1) {
      const idx = (y * width + x) * 4;
      alphaBuf[idx] = 255;
      alphaBuf[idx + 1] = 255;
      alphaBuf[idx + 2] = 255;
      alphaBuf[idx + 3] = 240;
    }
  }
  const alphaBounds = measureCharacterBoundsFromRgba(alphaBuf, width, height, "alpha", greenChroma);
  assert.equal(alphaBounds.found, true);
  assert.ok(Math.abs(alphaBounds.footY - 45 / height) < 0.02);

  // 非对称鲸鱼尾右侧大幅伸出时，centerX 必须锚定头肩脚中轴而非外接框中点
  const tailWidth = 80;
  const tailHeight = 80;
  const tailBuf = new Uint8ClampedArray(tailWidth * tailHeight * 4);
  for (let y = 10; y <= 70; y += 1) {
    // 躯干居于图像正中 x=[36..44]（中心 x=40 -> 0.5）
    for (let x = 36; x <= 44; x += 1) {
      const idx = (y * tailWidth + x) * 4;
      tailBuf[idx] = 200;
      tailBuf[idx + 1] = 220;
      tailBuf[idx + 2] = 255;
      tailBuf[idx + 3] = 255;
    }
    // 宽大鲸鱼尾在腰部右侧甩到 x=74（y=[42..58]）
    if (y >= 42 && y <= 58) {
      for (let x = 45; x <= 74; x += 1) {
        const idx = (y * tailWidth + x) * 4;
        tailBuf[idx] = 60;
        tailBuf[idx + 1] = 100;
        tailBuf[idx + 2] = 210;
        tailBuf[idx + 3] = 255;
      }
    }
  }
  const tailBounds = measureCharacterBoundsFromRgba(tailBuf, tailWidth, tailHeight, "alpha", greenChroma);
  assert.equal(tailBounds.found, true);
  assert.ok(
    Math.abs(tailBounds.centerX - 0.5) < 0.03,
    `非对称尾巴不应拉偏人物中轴，实际 centerX=${tailBounds.centerX}`,
  );
});

test("normalizeDanceAsset 与 buildDancePrompt 正确收敛参数并生成含幕布色的防废片提示词", () => {
  const asset = normalizeDanceAsset({
    id: "ghost-1",
    name: "  幽灵舞  ",
    videoRel: "Dances\\ghost.mp4",
    keyMode: "chroma",
    chroma: { color: "#00FF00", similarity: 2, smoothness: 0.08, spill: 0.6 },
    trimStartSec: 1.5,
    trimEndSec: 1.2,
    loopCount: 0,
    volume: 1.4,
    calibration: { charHeight: 0.01, fineScale: 10 },
  });
  assert.ok(asset);
  assert.equal(asset.name, "幽灵舞");
  assert.equal(asset.videoRel, "Dances/ghost.mp4");
  assert.equal(asset.chroma.similarity, 0.65);
  assert.equal(asset.trimEndSec, 0, "无效结束点应自动清零");
  assert.equal(asset.volume, 1);
  assert.equal(asset.calibration.charHeight, 0.08);
  assert.equal(asset.calibration.fineScale, 2.5);
  assert.equal(asset.choreography.introMs, 900);

  const customIntro = normalizeDanceAsset({
    id: "ghost-2",
    videoRel: "Dances/ghost.mp4",
    choreography: { introMs: 9000 },
  });
  assert.equal(customIntro?.choreography.introMs, 3000);

  const prompt = buildDancePrompt("ghost-sheet", "#00ff00");
  assert.match(prompt, /#00FF00/);
  assert.match(prompt, /static/i);
});

test("allowlist 与 behaviors 完整支持视频舞蹈编码、增量同步与 avatar 轨道执行", () => {
  const opts = {
    expressions: ["微笑"],
    emotions: ["neutral", "happy"],
    motions: ["Idle"],
    gestures: ["nod"],
    dances: ["幽灵舞"],
  };
  const init = resolveInitialAiAllow(null, opts);
  assert.deepEqual(init.dances, ["幽灵舞"]);
  assert.deepEqual(splitAllowedActions(init.actions), {
    motions: ["Idle"],
    gestures: ["nod"],
  });

  const nextOpts = {
    ...opts,
    dances: ["幽灵舞", "企鹅舞"],
  };
  const { draft, changed } = syncAiAllowWithOptions(
    {
      expressions: ["微笑"],
      emotions: ["happy"],
      actions: [encodeMotionAction("Idle"), encodeGestureAction("nod")],
      dances: ["幽灵舞"],
    },
    opts,
    nextOpts,
  );
  assert.equal(changed, true);
  assert.deepEqual(draft.dances, ["幽灵舞", "企鹅舞"]);

  const blankDanceStep = createBehaviorStep("dance");
  assert.equal(blankDanceStep.kind, "dance");
  const normalized = normalizeBehaviorStep({ kind: "dance", danceId: "ghost-1", delayMs: 200 });
  assert.equal(normalized?.kind, "dance");
  assert.equal(normalized?.danceId, "ghost-1");

  const trigger = normalizeBehaviorTrigger({
    kind: "gift",
    match: "幽灵派对",
    steps: [{ kind: "dance", danceId: "ghost-1" }],
  });
  assert.equal(trigger?.steps[0]?.kind, "dance");
});
