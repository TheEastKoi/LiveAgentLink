// 人物火焰特效核心回归：全身轮廓默认配置、局部权重与形态参数归一化、装扮字段兼容、垂直分区权重与剪影测量
import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizeDecorations } from "../src/avatar/link.ts";
import { AVATAR_EFFECTS } from "../src/avatar/effects.ts";
import {
  computeFlameZoneGain,
  defaultFlameConfig,
  FLAME_PRESETS,
  FLAME_ZONE_PRESETS,
  hexToRgb01,
  measureSilhouetteVerticalBounds,
  normalizeFlameConfig,
} from "../src/avatar/flame/types.ts";

test("AVATAR_EFFECTS 已注册人物火焰预设，且默认配置为全身紫魂焰环绕", () => {
  const flamePreset = AVATAR_EFFECTS.find((item) => item.id === "flame");
  assert.ok(flamePreset, "AVATAR_EFFECTS 中缺少 flame");
  assert.equal(flamePreset.label, "人物火焰");

  const def = defaultFlameConfig();
  assert.equal(def.layerMode, "wrap");
  assert.equal(def.preset, "purple");
  assert.equal(def.primaryColor, FLAME_PRESETS[0].primaryColor);
  assert.equal(def.flameHeight, 1.0);
  assert.equal(def.sharpness, 0.78);
  assert.equal(def.detail, 1.0);
  assert.equal(def.zoneTop, 1.0);
  assert.equal(def.zoneMid, 1.0);
  assert.equal(def.zoneBottom, 1.0);
  assert.equal(FLAME_ZONE_PRESETS.length, 4);
});

test("normalizeFlameConfig 校验边界值、局部权重与旧配置字段兼容", () => {
  const normalized = normalizeFlameConfig({
    // 旧版遗留字段应被安全忽略
    mode: "parts",
    bodyGroups: ["eyes", "arms"],
    partIds: ["Part131"],
    pins: [{ id: "old", drawableId: "ArtMesh0" }],
    partGlow: 0.9,
    layerMode: "front",
    preset: "fire",
    primaryColor: "not-a-color",
    outerColor: "#AABBCC",
    coreColor: "#fff4cc",
    intensity: 99,
    spread: -1,
    flameHeight: 8,
    sharpness: 5,
    detail: 0.01,
    speed: 10,
    rimGlow: -2,
    embers: 5,
    zoneTop: -0.5,
    zoneMid: 1.234,
    zoneBottom: 4.5,
  });

  assert.equal(normalized.layerMode, "front");
  assert.equal(normalized.preset, "fire");
  assert.equal(normalized.primaryColor, "#ff6a1a");
  assert.equal(normalized.outerColor, "#aabbcc");
  assert.equal(normalized.coreColor, "#fff4cc");
  assert.equal(normalized.intensity, 2.0);
  assert.equal(normalized.spread, 0.3);
  assert.equal(normalized.flameHeight, 2.0);
  assert.equal(normalized.sharpness, 1.0);
  assert.equal(normalized.detail, 0.3);
  assert.equal(normalized.speed, 2.5);
  assert.equal(normalized.rimGlow, 0);
  assert.equal(normalized.embers, 1.5);
  assert.equal(normalized.zoneTop, 0);
  assert.equal(normalized.zoneMid, 1.23);
  assert.equal(normalized.zoneBottom, 1.8);
  assert.equal("mode" in normalized, false);
  assert.equal("pins" in normalized, false);

  // 缺省 sharpness/detail 的旧配置回退默认值
  const legacyDefaults = normalizeFlameConfig({ preset: "fire" });
  assert.equal(legacyDefaults.sharpness, 0.78);
  assert.equal(legacyDefaults.detail, 1.0);
  const clampedLowSharp = normalizeFlameConfig({ sharpness: 0.05, detail: 9.9 });
  assert.equal(clampedLowSharp.sharpness, 0.2);
  assert.equal(clampedLowSharp.detail, 1.5);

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
      flameConfig: { zoneTop: 0.35, zoneMid: 1.0, zoneBottom: 1.4, flameHeight: 1.3 },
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
  assert.equal(list[0].flameConfig?.zoneTop, 0.35);
  assert.equal(list[0].flameConfig?.zoneBottom, 1.4);
  assert.equal(list[0].flameConfig?.flameHeight, 1.3);

  assert.equal(list[1].x, 10);
  assert.equal(list[1].width, 60);
  assert.equal(list[1].flameConfig, undefined);
});

test("computeFlameZoneGain 在头顶/躯干/脚底区间平滑插值并在越界时安全夹紧", () => {
  const bottomV = 0.1;
  const topV = 0.9;
  const zoneTop = 0.2;
  const zoneMid = 1.0;
  const zoneBottom = 1.6;

  // 头顶与头顶上方夹紧到 zoneTop
  assert.ok(Math.abs(computeFlameZoneGain(0.9, bottomV, topV, zoneTop, zoneMid, zoneBottom) - 0.2) < 1e-6);
  assert.ok(Math.abs(computeFlameZoneGain(0.99, bottomV, topV, zoneTop, zoneMid, zoneBottom) - 0.2) < 1e-6);

  // 躯干中段（h=0.48 -> v = 0.9 - 0.48 * 0.8 = 0.516）接近 zoneMid
  assert.ok(Math.abs(computeFlameZoneGain(0.516, bottomV, topV, zoneTop, zoneMid, zoneBottom) - 1.0) < 1e-6);

  // 脚底与脚底下方夹紧到 zoneBottom
  assert.ok(Math.abs(computeFlameZoneGain(0.1, bottomV, topV, zoneTop, zoneMid, zoneBottom) - 1.6) < 1e-6);
  assert.ok(Math.abs(computeFlameZoneGain(0.01, bottomV, topV, zoneTop, zoneMid, zoneBottom) - 1.6) < 1e-6);

  // 头肩过渡区单调递增
  const gUpper = computeFlameZoneGain(0.74, bottomV, topV, zoneTop, zoneMid, zoneBottom);
  const gShoulder = computeFlameZoneGain(0.62, bottomV, topV, zoneTop, zoneMid, zoneBottom);
  assert.ok(gUpper > zoneTop && gShoulder > gUpper && gShoulder < zoneMid);
});

test("measureSilhouetteVerticalBounds 正确提取 WebGL V 垂直边界并过滤单像素噪点", () => {
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // 第 2 行放 1 个孤立噪点（低于 rowThreshold=2），应被忽略
  rgba[(2 * w + 5) * 4 + 3] = 255;

  // 第 10..89 行放主体像素（每行 10 个不透明像素）
  for (let y = 10; y <= 89; y += 1) {
    for (let x = 40; x < 50; x += 1) {
      rgba[(y * w + x) * 4 + 3] = 255;
    }
  }

  const measured = measureSilhouetteVerticalBounds(rgba, w, h);
  assert.equal(measured.found, true);
  // topV = 1 - 10/100 = 0.9, bottomV = 1 - 90/100 = 0.1
  assert.ok(Math.abs(measured.topV - 0.9) < 1e-6);
  assert.ok(Math.abs(measured.bottomV - 0.1) < 1e-6);

  // 空画布回退默认值
  const empty = measureSilhouetteVerticalBounds(new Uint8ClampedArray(w * h * 4), w, h);
  assert.equal(empty.found, false);
  assert.equal(empty.bottomV, 0.05);
  assert.equal(empty.topV, 0.95);
});
