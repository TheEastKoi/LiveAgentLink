import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cameraKeyFromPreset,
  cameraPosition,
  cameraStateToKey,
  createDefaultPerformance,
  defaultCameraKey,
  normalizeLive3dPerformance,
  sampleCamera,
  serializeLive3dPerformance,
} from "../src/avatar/live3d/core/performance.ts";
import { mapEmotionToVrmWeights, mapMouthToVisemes } from "../src/avatar/live3d/core/acting.ts";
import { motionCatalogJson, parseAiLive3dPerformance } from "../src/avatar/live3d/core/ai.ts";

test("默认表演只有正面首帧，且不共享可变 target", () => {
  const value = createDefaultPerformance("Dance");
  assert.equal(value.version, 1);
  assert.equal(value.duration, 8);
  assert.equal(value.motion, "Dance");
  assert.deepEqual(value.camera.keys.map((key) => key.time), [0]);
  const sampled = sampleCamera(value, 0);
  sampled.target[0] = 99;
  assert.equal(value.camera.keys[0].target[0], 0);
});

test("规范化会排序、钳制数值并对重复时间保留最后一帧", () => {
  const value = normalizeLive3dPerformance({
    duration: 4,
    camera: { keys: [
      { id: "late", time: 99, label: "末帧", elevation: 99, distance: -2 },
      { id: "first-old", time: 0, label: "旧首帧" },
      { id: "first-new", time: 0, label: "新首帧", azimuth: 38 },
    ] },
  });
  assert.equal(value.duration, 4);
  assert.deepEqual(value.camera.keys.map((key) => key.id), ["first-new", "late"]);
  assert.equal(value.camera.keys[0].azimuth, 38);
  assert.equal(value.camera.keys[1].time, 4);
  assert.equal(value.camera.keys[1].elevation, 75);
  assert.equal(value.camera.keys[1].distance, 0.6);
});

test("没有首帧或没有镜头时自动补正面首帧，最多保留 24 帧", () => {
  const empty = normalizeLive3dPerformance({ camera: { keys: [] } });
  assert.equal(empty.camera.keys.length, 1);
  assert.equal(empty.camera.keys[0].time, 0);
  const missingStart = normalizeLive3dPerformance({
    camera: { keys: [{ id: "one", time: 1 }] },
  });
  assert.deepEqual(missingStart.camera.keys.map((key) => key.time), [0, 1]);
  const many = normalizeLive3dPerformance({
    camera: { keys: Array.from({ length: 40 }, (_, index) => ({ id: `${index}`, time: index / 4 })) },
  });
  assert.ok(many.camera.keys.length <= 24);
});

test("smooth 与 linear 转场按下一帧的语义插值", () => {
  const first = defaultCameraKey();
  const last = cameraKeyFromPreset("wide", 4, "last");
  last.transition = "linear";
  const linear = sampleCamera({ ...createDefaultPerformance(), duration: 4, camera: { keys: [first, last] } }, 2);
  assert.equal(linear.azimuth, -10);
  assert.equal(linear.distance, 4.3);
  last.transition = "smooth";
  const smooth = sampleCamera({ ...createDefaultPerformance(), duration: 4, camera: { keys: [first, last] } }, 1);
  assert.equal(smooth.azimuth, -3.125);
});

test("cut 在到达下一关键帧前保持前一镜头", () => {
  const last = cameraKeyFromPreset("side", 4, "cut");
  last.transition = "cut";
  const value = { ...createDefaultPerformance(), duration: 4, camera: { keys: [defaultCameraKey(), last] } };
  assert.equal(sampleCamera(value, 3.99).azimuth, 0);
  assert.equal(sampleCamera(value, 4).azimuth, 90);
});

test("首尾采样和超界时间稳定，不依赖上一帧", () => {
  const last = cameraKeyFromPreset("back", 8, "back");
  const value = { ...createDefaultPerformance(), camera: { keys: [defaultCameraKey(), last] } };
  assert.equal(sampleCamera(value, -5).azimuth, 0);
  assert.equal(sampleCamera(value, 99).azimuth, 180);
  assert.equal(sampleCamera(value, Number.NaN).azimuth, 0);
});

test("相机球坐标 0 度在正前方 +Z，左右与俯仰方向正确", () => {
  const front = cameraPosition(defaultCameraKey());
  assert.ok(Math.abs(front[0]) < 1e-9);
  assert.ok(front[2] > 0);
  assert.ok(front[1] > 1);
  const right = cameraPosition({ ...defaultCameraKey(), azimuth: 90, elevation: 0 });
  assert.ok(right[0] > 0);
  assert.ok(Math.abs(right[2]) < 1e-9);
});

test("AI 可接受代码围栏并原样选择白名单动作", () => {
  const raw = `\`\`\`json\n${JSON.stringify({
    name: "测试", duration: 6, motion: "Dance", camera: { keys: [{ time: 0, azimuth: 38 }] },
  })}\n\`\`\``;
  const value = parseAiLive3dPerformance(raw, ["Idle", "Dance"]);
  assert.equal(value.motion, "Dance");
  assert.equal(value.camera.keys[0].azimuth, 38);
  assert.deepEqual(JSON.parse(motionCatalogJson(["Idle", "Dance"])), [{ name: "Idle" }, { name: "Dance" }]);
});

test("非法 AI JSON、缺镜头和未知动作必须报错", () => {
  assert.throws(() => parseAiLive3dPerformance("不是 JSON", ["Dance"]), /JSON/);
  assert.throws(() => parseAiLive3dPerformance('{"motion":"Dance"}', ["Dance"]), /镜头/);
  assert.throws(() => parseAiLive3dPerformance('{"motion":"Invented","camera":{"keys":[{"time":0}]}}', ["Dance"]), /不存在/);
});

test("序列化 round-trip 保留镜头和动作，并产生新对象", () => {
  const value = createDefaultPerformance("Dance");
  value.camera.keys.push(cameraKeyFromPreset("right", 2));
  const restored = JSON.parse(serializeLive3dPerformance(value));
  assert.deepEqual(restored, normalizeLive3dPerformance(value));
  assert.notEqual(restored.camera.keys[0].target, value.camera.keys[0].target);
});

test("原创 Demo 是带必需人形骨骼及 Idle/Dance 的真实 VRM 1.0 GLB", () => {
  const bytes = readFileSync("live3D/Demo/LiveAgentLinkDemo.vrm");
  assert.equal(bytes.toString("ascii", 0, 4), "glTF");
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const jsonLength = bytes.readUInt32LE(12);
  assert.equal(bytes.toString("ascii", 16, 20), "JSON");
  const document = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));
  const vrm = document.extensions.VRMC_vrm;
  assert.equal(vrm.specVersion, "1.0");
  const required = [
    "hips", "spine", "chest", "neck", "head",
    "leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand",
    "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot",
  ];
  for (const bone of required) assert.ok(Number.isInteger(vrm.humanoid.humanBones[bone]?.node), bone);
  assert.deepEqual(document.animations.map((clip) => clip.name), ["Idle", "Dance"]);
  assert.ok(document.buffers[0].byteLength > 0);
});

test("cameraStateToKey 与 cameraPosition 可准确互转前向与侧向镜头", () => {
  const sampleKey = { ...defaultCameraKey(), azimuth: 45, elevation: 15, distance: 3.2, target: [0.1, 1.2, -0.2] };
  const pos = cameraPosition(sampleKey);
  const back = cameraStateToKey(pos, sampleKey.target, 35, 2.5, "采样", "cam-1");
  assert.ok(Math.abs(back.azimuth - 45) < 0.1, `azimuth 偏差: ${back.azimuth}`);
  assert.ok(Math.abs(back.elevation - 15) < 0.1, `elevation 偏差: ${back.elevation}`);
  assert.ok(Math.abs(back.distance - 3.2) < 0.05, `distance 偏差: ${back.distance}`);
  assert.equal(back.time, 2.5);
  assert.equal(back.id, "cam-1");
});

test("mapEmotionToVrmWeights 与 mapMouthToVisemes 输出落在 0~1 内并区分元音", () => {
  for (const emotion of ["neutral", "happy", "excited", "shy", "pout", "apologetic", "curious", "surprised"]) {
    const weights = mapEmotionToVrmWeights(emotion, 0.8);
    for (const [k, v] of Object.entries(weights)) {
      assert.ok(v >= 0 && v <= 1, `${emotion}.${k} 越界: ${v}`);
    }
  }
  assert.ok(mapEmotionToVrmWeights("happy", 0.8).happy > 0.5);
  assert.ok(mapEmotionToVrmWeights("surprised", 0.8).surprised > 0.6);

  const closed = mapMouthToVisemes(0, 0);
  assert.deepEqual(closed, { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  const round = mapMouthToVisemes(0.8, -0.8);
  assert.ok(round.ou > 0.2 && round.oh > 0.2 && round.ee === 0);
  const spread = mapMouthToVisemes(0.8, 0.8);
  assert.ok(spread.ee > 0.2 && spread.ih > 0.2 && spread.ou === 0);
});
