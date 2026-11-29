// 人物火焰特效核心回归：配置归一化、装扮字段兼容、部位智能归类、三角重心命中与投影
import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizeDecorations } from "../src/avatar/link.ts";
import { AVATAR_EFFECTS } from "../src/avatar/effects.ts";
import {
  barycentricInTriangle,
  classifyPartGroup,
  isGenericPartLabel,
  projectPointWithMatrix,
} from "../src/avatar/flame/parts.ts";
import {
  defaultFlameConfig,
  FLAME_PRESETS,
  hexToRgb01,
  normalizeFlameConfig,
} from "../src/avatar/flame/types.ts";

test("AVATAR_EFFECTS 已注册人物火焰预设，且默认配置匹配紫魂焰环绕", () => {
  const flamePreset = AVATAR_EFFECTS.find((item) => item.id === "flame");
  assert.ok(flamePreset, "AVATAR_EFFECTS 中缺少 flame");
  assert.equal(flamePreset.label, "人物火焰");

  const def = defaultFlameConfig();
  assert.equal(def.mode, "silhouette");
  assert.equal(def.layerMode, "wrap");
  assert.equal(def.preset, "purple");
  assert.equal(def.primaryColor, FLAME_PRESETS[0].primaryColor);
  assert.deepEqual(def.pins, []);
});

test("normalizeFlameConfig 校验边界值、颜色、分组、部件 ID 与最多 16 个挂点", () => {
  const manyPins = Array.from({ length: 20 }, (_, i) => ({
    id: `pin-${i + 1}`,
    label: `手 #${i + 1}`,
    drawableId: `ArtMesh${i}`,
    triangle: [0, 1, 2],
    barycentric: [2, 1, 1],
    scale: i === 0 ? 99 : 0.1,
    depth: i % 2 === 0 ? "front" : "behind",
    fallbackX: 0.5,
    fallbackY: 0.5,
  }));

  const normalized = normalizeFlameConfig({
    mode: "parts",
    layerMode: "front",
    preset: "fire",
    primaryColor: "not-a-color",
    outerColor: "#AABBCC",
    coreColor: "#fff4cc",
    intensity: 99,
    spread: -1,
    speed: 10,
    rimGlow: -2,
    embers: 5,
    partGlow: 4,
    bodyGroups: ["eyes", "invalid-group", "arms", "eyes"],
    partIds: ["Part131", "Part131", "", "Part136"],
    pins: manyPins,
  });

  assert.equal(normalized.mode, "parts");
  assert.equal(normalized.layerMode, "front");
  assert.equal(normalized.preset, "fire");
  assert.equal(normalized.primaryColor, "#ff6a1a");
  assert.equal(normalized.outerColor, "#aabbcc");
  assert.equal(normalized.coreColor, "#fff4cc");
  assert.equal(normalized.intensity, 2.0);
  assert.equal(normalized.spread, 0.3);
  assert.equal(normalized.speed, 2.5);
  assert.equal(normalized.rimGlow, 0);
  assert.equal(normalized.embers, 1.5);
  assert.equal(normalized.partGlow, 1.0);
  assert.deepEqual(normalized.bodyGroups, ["eyes", "arms"]);
  assert.deepEqual(normalized.partIds, ["Part131", "Part136"]);
  assert.equal(normalized.pins.length, 16);
  assert.equal(normalized.pins[0].scale, 2.2);
  assert.equal(normalized.pins[1].scale, 0.4);
  // 重心坐标和为 1
  const bSum = normalized.pins[0].barycentric.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(bSum - 1) < 1e-6);

  const [r, g, b] = hexToRgb01("#ff8000");
  assert.ok(Math.abs(r - 1) < 1e-3);
  assert.ok(Math.abs(g - 128 / 255) < 1e-3);
  assert.equal(b, 0);
});

test("normalizeDecorations 仅对人物火焰图层归一化 flameConfig 并锁定铺满舞台", () => {
  const list = normalizeDecorations([
    {
      id: "flame-1",
      kind: "effect",
      name: "动效 · 人物火焰",
      src: "",
      effect: "flame",
      role: "overlay",
      x: 15,
      y: 25,
      width: 40,
      height: 50,
      zIndex: 9,
      opacity: 90,
      rotation: 0,
      enabled: true,
      flameConfig: { mode: "both", bodyGroups: ["eyes", "tail"] },
    },
    {
      id: "snow-1",
      kind: "effect",
      name: "动效 · 飘雪",
      src: "",
      effect: "snow",
      role: "overlay",
      x: 10,
      y: 20,
      width: 60,
      height: 70,
      zIndex: 11,
      opacity: 100,
      rotation: 0,
      enabled: true,
    },
  ]);

  assert.equal(list.length, 2);
  assert.equal(list[0].x, 0);
  assert.equal(list[0].y, 0);
  assert.equal(list[0].width, 100);
  assert.equal(list[0].height, 100);
  assert.equal(list[0].flameConfig?.mode, "both");
  assert.deepEqual(list[0].flameConfig?.bodyGroups, ["eyes", "tail"]);

  assert.equal(list[1].x, 10);
  assert.equal(list[1].width, 60);
  assert.equal(list[1].flameConfig, undefined);
});

test("classifyPartGroup 准确识别中英日 Live2D 部位名称并过滤工程占位容器", () => {
  assert.equal(classifyPartGroup("左眼"), "eyes");
  assert.equal(classifyPartGroup("厚度头发"), "hair");
  assert.equal(classifyPartGroup("尾巴"), "tail");
  assert.equal(classifyPartGroup("手臂→"), "arms");
  assert.equal(classifyPartGroup("左腿"), "legs");
  assert.equal(classifyPartGroup("头"), "head");
  assert.equal(classifyPartGroup("胸衣"), "torso");
  assert.equal(classifyPartGroup("RightHandMesh"), "arms");
  assert.equal(classifyPartGroup("文件夹1"), null);

  assert.equal(isGenericPartLabel("文件夹1"), true);
  assert.equal(isGenericPartLabel("359大肥鱼公皮-导入.psd"), true);
  assert.equal(isGenericPartLabel("手臂→"), false);
});

test("barycentricInTriangle 与 projectPointWithMatrix 正确计算命中重心与矩阵变换", () => {
  const inside = barycentricInTriangle(0.25, 0.25, 0, 0, 1, 0, 0, 1);
  assert.ok(inside);
  assert.ok(Math.abs(inside[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(inside[1] - 0.25) < 1e-6);
  assert.ok(Math.abs(inside[2] - 0.25) < 1e-6);

  const outside = barycentricInTriangle(0.8, 0.8, 0, 0, 1, 0, 0, 1);
  assert.equal(outside, null);

  // 列主序 4x4 矩阵（scale=(2, 3), translate=(0.5, -0.25)）
  const mat = new Float32Array([
    2, 0, 0, 0,
    0, 3, 0, 0,
    0, 0, 1, 0,
    0.5, -0.25, 0, 1,
  ]);
  const [px, py] = projectPointWithMatrix(mat, 0.25, 0.5);
  assert.ok(Math.abs(px - 1.0) < 1e-6);
  assert.ok(Math.abs(py - 1.25) < 1e-6);
});
