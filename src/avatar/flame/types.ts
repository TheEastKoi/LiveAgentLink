export type FlameLayerMode = "wrap" | "behind" | "front";
export type FlamePresetId = "purple" | "fire" | "blue" | "cyan" | "pink" | "gold" | "custom";
export type FlameZonePresetId = "balanced" | "protect-face" | "lower-burn" | "upper-halo";

export interface FlameEffectConfig {
  layerMode: FlameLayerMode;
  preset: FlamePresetId;
  primaryColor: string;
  outerColor: string;
  coreColor: string;
  intensity: number;
  spread: number;
  flameHeight: number;
  sharpness: number;
  detail: number;
  speed: number;
  rimGlow: number;
  embers: number;
  zoneTop: number;
  zoneMid: number;
  zoneBottom: number;
}

export interface FlamePresetDef {
  id: Exclude<FlamePresetId, "custom">;
  label: string;
  primaryColor: string;
  outerColor: string;
  coreColor: string;
}

export interface FlameZonePresetDef {
  id: FlameZonePresetId;
  label: string;
  zoneTop: number;
  zoneMid: number;
  zoneBottom: number;
}

export const FLAME_PRESETS: FlamePresetDef[] = [
  {
    id: "purple",
    label: "紫魂焰",
    primaryColor: "#c048ff",
    outerColor: "#6d28d9",
    coreColor: "#fff2ff",
  },
  {
    id: "fire",
    label: "烈焰",
    primaryColor: "#ff6a1a",
    outerColor: "#b91c1c",
    coreColor: "#fff4cc",
  },
  {
    id: "blue",
    label: "幽蓝",
    primaryColor: "#3b82f6",
    outerColor: "#1d4ed8",
    coreColor: "#e0f2fe",
  },
  {
    id: "cyan",
    label: "青电",
    primaryColor: "#06b6d4",
    outerColor: "#0e7490",
    coreColor: "#ecfeff",
  },
  {
    id: "pink",
    label: "绯粉",
    primaryColor: "#f43f8e",
    outerColor: "#9d174d",
    coreColor: "#ffe4f1",
  },
  {
    id: "gold",
    label: "金焰",
    primaryColor: "#f59e0b",
    outerColor: "#b45309",
    coreColor: "#fef9c3",
  },
];

export const FLAME_ZONE_PRESETS: FlameZonePresetDef[] = [
  {
    id: "balanced",
    label: "全身均衡",
    zoneTop: 1.0,
    zoneMid: 1.0,
    zoneBottom: 1.0,
  },
  {
    id: "protect-face",
    label: "护脸弱头",
    zoneTop: 0.35,
    zoneMid: 1.0,
    zoneBottom: 1.25,
  },
  {
    id: "lower-burn",
    label: "下身燃火",
    zoneTop: 0.0,
    zoneMid: 0.45,
    zoneBottom: 1.5,
  },
  {
    id: "upper-halo",
    label: "上身光环",
    zoneTop: 1.2,
    zoneMid: 1.1,
    zoneBottom: 0.25,
  },
];

const VALID_PRESETS = new Set<FlamePresetId>([...FLAME_PRESETS.map((p) => p.id), "custom"]);

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeHex(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim().toLowerCase()
    : fallback;
}

export function defaultFlameConfig(): FlameEffectConfig {
  const preset = FLAME_PRESETS[0];
  return {
    layerMode: "wrap",
    preset: "purple",
    primaryColor: preset.primaryColor,
    outerColor: preset.outerColor,
    coreColor: preset.coreColor,
    intensity: 1.15,
    spread: 1.0,
    flameHeight: 1.0,
    sharpness: 0.78,
    detail: 1.0,
    speed: 1.0,
    rimGlow: 0,
    embers: 0.8,
    zoneTop: 1.0,
    zoneMid: 1.0,
    zoneBottom: 1.0,
  };
}

export function normalizeFlameConfig(raw: unknown): FlameEffectConfig {
  const base = defaultFlameConfig();
  if (!raw || typeof raw !== "object") return base;
  const item = raw as Partial<FlameEffectConfig>;

  const layerMode: FlameLayerMode =
    item.layerMode === "behind" || item.layerMode === "front" ? item.layerMode : "wrap";
  const preset: FlamePresetId =
    typeof item.preset === "string" && VALID_PRESETS.has(item.preset as FlamePresetId)
      ? (item.preset as FlamePresetId)
      : "purple";
  const matchedPreset = FLAME_PRESETS.find((p) => p.id === preset);

  return {
    layerMode,
    preset,
    primaryColor: normalizeHex(item.primaryColor, matchedPreset?.primaryColor ?? base.primaryColor),
    outerColor: normalizeHex(item.outerColor, matchedPreset?.outerColor ?? base.outerColor),
    coreColor: normalizeHex(item.coreColor, matchedPreset?.coreColor ?? base.coreColor),
    intensity: round2(clampNum(item.intensity, 0.2, 2.0, base.intensity)),
    spread: round2(clampNum(item.spread, 0.3, 2.2, base.spread)),
    flameHeight: round2(clampNum(item.flameHeight, 0.3, 2.0, base.flameHeight)),
    sharpness: round2(clampNum(item.sharpness, 0.2, 1.0, base.sharpness)),
    detail: round2(clampNum(item.detail, 0.3, 1.5, base.detail)),
    speed: round2(clampNum(item.speed, 0.3, 2.5, base.speed)),
    rimGlow: round2(clampNum(item.rimGlow, 0, 1.5, base.rimGlow)),
    embers: round2(clampNum(item.embers, 0, 1.5, base.embers)),
    zoneTop: round2(clampNum(item.zoneTop, 0, 1.8, base.zoneTop)),
    zoneMid: round2(clampNum(item.zoneMid, 0, 1.8, base.zoneMid)),
    zoneBottom: round2(clampNum(item.zoneBottom, 0, 1.8, base.zoneBottom)),
  };
}

export function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16) / 255,
      Number.parseInt(clean.slice(2, 4), 16) / 255,
      Number.parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }
  return [0.75, 0.28, 1.0];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 与片元着色器对齐的三段式垂直局部火焰权重（头部 / 躯干 / 下身）。
 * v 为 WebGL UV 纵坐标（0=画布底部，1=画布顶部）。
 */
export function computeFlameZoneGain(
  v: number,
  bottomV: number,
  topV: number,
  zoneTop: number,
  zoneMid: number,
  zoneBottom: number,
): number {
  const span = Math.max(0.08, topV - bottomV);
  const h = Math.min(1, Math.max(0, (topV - v) / span));
  const topToMid = smoothstep(0.14, 0.48, h);
  const midToBot = smoothstep(0.48, 0.84, h);
  const g1 = zoneTop + (zoneMid - zoneTop) * topToMid;
  return g1 + (zoneBottom - g1) * midToBot;
}

/**
 * 从 RGBA 剪影缓冲测量人物垂直边界，并转换为 WebGL UV 纵坐标（UNPACK_FLIP_Y_WEBGL = 1）。
 */
export function measureSilhouetteVerticalBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { found: boolean; bottomV: number; topV: number } {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { found: false, bottomV: 0.05, topV: 0.95 };
  }
  const rowThreshold = Math.max(2, Math.floor(width * 0.02));
  let minY = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    let rowCount = 0;
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (rgba[rowBase + x * 4 + 3] >= 28) {
        rowCount += 1;
      }
    }
    if (rowCount >= rowThreshold) {
      if (minY < 0) minY = y;
      maxY = y;
    }
  }
  if (minY < 0 || maxY <= minY) {
    return { found: false, bottomV: 0.05, topV: 0.95 };
  }
  return {
    found: true,
    bottomV: 1 - (maxY + 1) / height,
    topV: 1 - minY / height,
  };
}
