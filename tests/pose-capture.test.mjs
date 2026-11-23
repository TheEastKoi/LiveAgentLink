// 视频动捕：姿态特征计算与「特征 → 参数」映射的纯逻辑回归
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  POSE,
  SKELETON_CONNECTIONS,
  armRaiseDeg,
  bodySway,
  elbowBendDeg,
  extractPoseFeatures,
  shoulderTiltDeg,
  visible,
} from "../src/avatar/motion-editor/capture/pose-math.ts";
import {
  defaultMappings,
  featureDef,
  loadCaptureSettings,
  mapFeatureValue,
  missingTargets,
  CAPTURE_FEATURES,
  importCaptureTemplate,
  exportCaptureTemplate,
} from "../src/avatar/motion-editor/capture/mapping.ts";
import { decimate } from "../src/avatar/motion-editor/capture/face.ts";

/** @typedef {import("../src/avatar/motion-editor/capture/pose-math.ts").PosePoint} PosePoint */

/** @param {number} x @param {number} y @param {number} [visibility] @returns {PosePoint} */
function pt(x, y, visibility = 1) {
  return { x, y, visibility };
}

/** 构造 17 个关键点的数组，只填用到的索引。 @param {Record<number, PosePoint>} partial @returns {PosePoint[]} */
function landmarks(partial) {
  const list = [];
  for (let index = 0; index <= POSE.rightWrist; index += 1) {
    list.push(partial[index] ?? pt(0, 0, 0));
  }
  return list;
}

test("SKELETON_CONNECTIONS：索引在 33 关键点范围内且无自连", () => {
  for (const [from, to] of SKELETON_CONNECTIONS) {
    assert.ok(from >= 0 && from < 33, `非法索引 ${from}`);
    assert.ok(to >= 0 && to < 33, `非法索引 ${to}`);
    assert.notEqual(from, to);
  }
  // 躯干 + 双臂的关键骨骼都应在预览里出现
  const used = new Set(SKELETON_CONNECTIONS.flat());
  for (const index of [POSE.leftShoulder, POSE.rightShoulder, POSE.leftElbow, POSE.rightElbow, POSE.leftWrist, POSE.rightWrist, POSE.leftHip, POSE.rightHip]) {
    assert.ok(used.has(index), `关键点 ${index} 未参与骨架预览`);
  }
});

test("armRaiseDeg：下垂为 0，水平抬升为 ±90", () => {
  const shoulder = pt(0.5, 0.3);
  assert.ok(Math.abs(armRaiseDeg(shoulder, pt(0.5, 0.5))) < 1e-9);
  assert.ok(Math.abs(armRaiseDeg(shoulder, pt(0.7, 0.3)) - 90) < 1e-9);
  assert.ok(Math.abs(armRaiseDeg(shoulder, pt(0.3, 0.3)) + 90) < 1e-9);
});

test("elbowBendDeg：伸直为 0，曲肘 90° 为 90", () => {
  const shoulder = pt(0.3, 0.2);
  const elbow = pt(0.3, 0.4);
  assert.ok(Math.abs(elbowBendDeg(shoulder, elbow, pt(0.3, 0.6))) < 1e-9);
  assert.ok(Math.abs(elbowBendDeg(shoulder, elbow, pt(0.5, 0.4)) - 90) < 1e-6);
});

test("elbowBendDeg：任一点不可见返回 null", () => {
  const shoulder = pt(0.3, 0.2);
  const elbow = pt(0.3, 0.4);
  assert.equal(elbowBendDeg(shoulder, { ...elbow, visibility: 0.2 }, pt(0.3, 0.6)), null);
  assert.equal(elbowBendDeg(undefined, elbow, pt(0.3, 0.6)), null);
});

test("shoulderTiltDeg：水平为 0，右肩更低为正值", () => {
  assert.ok(Math.abs(shoulderTiltDeg(pt(0.4, 0.3), pt(0.6, 0.3))) < 1e-9);
  const tilt = shoulderTiltDeg(pt(0.4, 0.3), pt(0.6, 0.35));
  assert.ok(tilt > 0 && tilt < 20, `意外的倾斜角 ${tilt}`);
});

test("bodySway：居中为 0，按肩宽归一化", () => {
  assert.ok(Math.abs(bodySway(pt(0.45, 0.3), pt(0.55, 0.3))) < 1e-9);
  assert.ok(Math.abs(bodySway(pt(0.5, 0.3), pt(0.6, 0.3)) - 0.5) < 1e-9);
  // 再大的偏移也钳制在 ±1
  assert.equal(bodySway(pt(0.9, 0.3), pt(1.0, 0.3)), 1);
});

test("visible：visibility 低于 0.5 视为不可见", () => {
  assert.equal(visible(pt(0, 0, 0.4)), false);
  assert.equal(visible(pt(0, 0, 0.6)), true);
  assert.equal(visible(undefined), false);
});

test("extractPoseFeatures：不可见特征返回 null", () => {
  const frame = extractPoseFeatures(
    landmarks({
      [POSE.leftShoulder]: pt(0.45, 0.3),
      [POSE.rightShoulder]: pt(0.55, 0.3),
      [POSE.leftElbow]: pt(0.4, 0.5),
      [POSE.leftWrist]: pt(0.38, 0.7),
      // 右臂关键点不可见 → armR / forearmR 为 null
    }),
  );
  assert.equal(frame.bodyX, 0);
  assert.equal(frame.bodyZ, 0);
  assert.ok(typeof frame.armL === "number");
  assert.equal(frame.armR, null);
  assert.ok(typeof frame.forearmL === "number");
  assert.equal(frame.forearmR, null);
});

test("decimate：超上限均匀抽稀并保留首尾", () => {
  const samples = Array.from({ length: 480 }, (_, index) => ({ t: index / 479, value: index }));
  const result = decimate(samples, 240);
  assert.equal(result.length, 240);
  assert.equal(result[0].value, 0);
  assert.equal(result[result.length - 1].value, 479);
  // 单调不减
  for (let index = 1; index < result.length; index += 1) {
    assert.ok(result[index].value >= result[index - 1].value);
  }
});

test("defaultMappings：标准名优先，缺失时前缀兜底，都没有则留空", () => {
  const mappings = defaultMappings(["ParamAngleX", "ParamAngleY", "LArm2", "RArm"]);
  const byKey = new Map(mappings.map((mapping) => [mapping.key, mapping]));
  assert.equal(byKey.get("headX")?.target, "ParamAngleX");
  assert.equal(byKey.get("headZ")?.target, ""); // 模型缺 ParamAngleZ 且无兜底
  assert.equal(byKey.get("armL")?.target, "LArm2"); // 前缀兜底
  assert.equal(byKey.get("armR")?.target, "RArm");
  assert.ok((byKey.get("armL") ?? {}).enabled);
  // 每个特征定义都有默认映射项
  assert.equal(mappings.length, CAPTURE_FEATURES.length);
});

test("mapFeatureValue：增益、反向与钳制", () => {
  const def = featureDef("armL"); assert.ok(def);
  const base = { key: "armL", enabled: true, target: "LArm", invert: false };
  assert.equal(mapFeatureValue({ ...base, gain: 1 }, 90, def.clamp), 35); // 超界钳到 35
  assert.equal(mapFeatureValue({ ...base, gain: 0.2 }, 90, def.clamp), 18);
  assert.equal(mapFeatureValue({ ...base, gain: 0.2, invert: true }, 90, def.clamp), -18);
});

test("missingTargets：只报告已启用且目标不在模型里的映射", () => {
  // 目标参数齐全时无缺失；把可用列表收窄后，目标不在模型里的特征被报告。
  const mappings = defaultMappings(["ParamAngleX", "ParamAngleY"]);
  assert.deepEqual(missingTargets(mappings, ["ParamAngleX", "ParamAngleY"]), []);
  const missing = missingTargets(mappings, ["ParamAngleX"]);
  assert.ok(missing.includes("headY"));
  assert.ok(!missing.includes("headX"));
});

test("loadCaptureSettings：无存储环境退回默认设置", () => {
  // node 环境没有 localStorage，loadCaptureSettings 捕获异常后应返回默认配置。
  const settings = loadCaptureSettings("test-model", ["ParamAngleX"]);
  assert.equal(settings.mappings.length, CAPTURE_FEATURES.length);
  assert.equal(settings.mappings.find((mapping) => mapping.key === "headX")?.target, "ParamAngleX");
  assert.ok(settings.filter.minCutoff > 0);
});

test("映射模板：导出/导入 round-trip，非法文本报错", () => {
  const available = ["ParamAngleX", "LArm", "RArm", "LForearm", "RForearm", "LEyeSquint", "REyeSquint", "CheeckPuff", "TongueOut"];
  const settings = loadCaptureSettings("tpl-model", available);
  settings.filter.beta = 2.5;
  const armL = settings.mappings.find((mapping) => mapping.key === "armL");
  armL.gain = 0.5;
  armL.inertia = 0.6;

  const text = exportCaptureTemplate(settings);
  const imported = importCaptureTemplate(text, available);
  assert.equal(imported.filter.beta, 2.5);
  assert.equal(imported.mappings.find((mapping) => mapping.key === "armL")?.gain, 0.5);
  assert.equal(imported.mappings.find((mapping) => mapping.key === "armL")?.inertia, 0.6);
  // 模板里目标参数在当前模型缺失时保留原值，由 missingTargets 报告
  const narrowed = importCaptureTemplate(text, ["ParamAngleX"]);
  assert.equal(narrowed.mappings.find((mapping) => mapping.key === "armL")?.target, "LArm");
  assert.ok(missingTargets(narrowed.mappings, ["ParamAngleX"]).includes("armL"));

  assert.throws(() => importCaptureTemplate("{\"version\":1}", available), /模板格式/);
  assert.throws(() => importCaptureTemplate("not json", available));
});
