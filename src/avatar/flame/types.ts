export type FlameRenderMode = "silhouette" | "parts" | "both";
export type FlameLayerMode = "wrap" | "behind" | "front";
export type FlamePresetId = "purple" | "fire" | "blue" | "cyan" | "pink" | "gold" | "custom";
export type FlameBodyGroupId = "head" | "hair" | "eyes" | "torso" | "arms" | "legs" | "tail";

export interface FlamePinPoint {
  id: string;
  label: string;
  drawableId: string;
  triangle: [number, number, number];
  barycentric: [number, number, number];
  scale: number;
  depth: "auto" | "front" | "behind";
  fallbackX: number;
  fallbackY: number;
}

export interface FlameEffectConfig {
  mode: FlameRenderMode;
  layerMode: FlameLayerMode;
  preset: FlamePresetId;
  primaryColor: string;
  outerColor: string;
  coreColor: string;
  intensity: number;
  spread: number;
  speed: number;
  rimGlow: number;
  embers: number;
  partGlow: number;
  bodyGroups: FlameBodyGroupId[];
  partIds: string[];
  pins: FlamePinPoint[];
}

export interface Live2dPartInfo {
  id: string;
  name: string;
  displayLabel: string;
  parentId: string;
  drawableCount: number;
  group: FlameBodyGroupId | null;
}

export interface ProjectedFlamePin {
  id: string;
  label: string;
  x: number;
  y: number;
  visible: boolean;
  scaleFactor: number;
}

export interface FlamePresetDef {
  id: Exclude<FlamePresetId, "custom">;
  label: string;
  primaryColor: string;
  outerColor: string;
  coreColor: string;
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

export const FLAME_BODY_GROUPS: Array<{ id: FlameBodyGroupId; label: string }> = [
  { id: "head", label: "头部" },
  { id: "hair", label: "头发" },
  { id: "eyes", label: "双眼" },
  { id: "torso", label: "上身躯干" },
  { id: "arms", label: "手臂双手" },
  { id: "legs", label: "下身双腿" },
  { id: "tail", label: "尾巴配饰" },
];

const VALID_BODY_GROUPS = new Set<FlameBodyGroupId>(FLAME_BODY_GROUPS.map((g) => g.id));
const VALID_PRESETS = new Set<FlamePresetId>([...FLAME_PRESETS.map((p) => p.id), "custom"]);

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function normalizeHex(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim().toLowerCase()
    : fallback;
}

export function defaultFlameConfig(): FlameEffectConfig {
  const preset = FLAME_PRESETS[0];
  return {
    mode: "silhouette",
    layerMode: "wrap",
    preset: "purple",
    primaryColor: preset.primaryColor,
    outerColor: preset.outerColor,
    coreColor: preset.coreColor,
    intensity: 1.15,
    spread: 1.0,
    speed: 1.0,
    rimGlow: 0.85,
    embers: 0.8,
    partGlow: 0.2,
    bodyGroups: [],
    partIds: [],
    pins: [],
  };
}

function normalizePin(raw: unknown, index: number): FlamePinPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<FlamePinPoint>;
  const drawableId = typeof item.drawableId === "string" ? item.drawableId.trim() : "";
  if (!drawableId) return null;
  const tri = Array.isArray(item.triangle) && item.triangle.length === 3 ? item.triangle : [0, 0, 0];
  const bary =
    Array.isArray(item.barycentric) && item.barycentric.length === 3 ? item.barycentric : [1, 0, 0];
  const b0 = Number.isFinite(Number(bary[0])) ? Number(bary[0]) : 1;
  const b1 = Number.isFinite(Number(bary[1])) ? Number(bary[1]) : 0;
  const b2 = Number.isFinite(Number(bary[2])) ? Number(bary[2]) : 0;
  const bSum = b0 + b1 + b2;
  const normBary: [number, number, number] =
    Math.abs(bSum) > 1e-6 ? [b0 / bSum, b1 / bSum, b2 / bSum] : [1, 0, 0];

  const depth = item.depth === "front" || item.depth === "behind" ? item.depth : "auto";
  return {
    id: typeof item.id === "string" && item.id ? item.id : `pin-${index + 1}`,
    label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : `挂点 ${index + 1}`,
    drawableId,
    triangle: [
      Math.max(0, Math.floor(Number(tri[0]) || 0)),
      Math.max(0, Math.floor(Number(tri[1]) || 0)),
      Math.max(0, Math.floor(Number(tri[2]) || 0)),
    ],
    barycentric: normBary,
    scale: Math.round(clampNum(item.scale, 0.4, 2.2, 1.0) * 100) / 100,
    depth,
    fallbackX: clampNum(item.fallbackX, 0, 1, 0.5),
    fallbackY: clampNum(item.fallbackY, 0, 1, 0.5),
  };
}

export function normalizeFlameConfig(raw: unknown): FlameEffectConfig {
  const base = defaultFlameConfig();
  if (!raw || typeof raw !== "object") return base;
  const item = raw as Partial<FlameEffectConfig>;

  const mode: FlameRenderMode =
    item.mode === "parts" || item.mode === "both" ? item.mode : "silhouette";
  const layerMode: FlameLayerMode =
    item.layerMode === "behind" || item.layerMode === "front" ? item.layerMode : "wrap";
  const preset: FlamePresetId =
    typeof item.preset === "string" && VALID_PRESETS.has(item.preset as FlamePresetId)
      ? (item.preset as FlamePresetId)
      : "purple";
  const matchedPreset = FLAME_PRESETS.find((p) => p.id === preset);

  const bodyGroups = Array.isArray(item.bodyGroups)
    ? Array.from(
        new Set(
          item.bodyGroups.filter(
            (g): g is FlameBodyGroupId => typeof g === "string" && VALID_BODY_GROUPS.has(g as FlameBodyGroupId),
          ),
        ),
      )
    : [];

  const partIds = Array.isArray(item.partIds)
    ? Array.from(
        new Set(item.partIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)),
      )
    : [];

  const pins = Array.isArray(item.pins)
    ? item.pins
        .map((pin, idx) => normalizePin(pin, idx))
        .filter((pin): pin is FlamePinPoint => pin !== null)
        .slice(0, 16)
    : [];

  return {
    mode,
    layerMode,
    preset,
    primaryColor: normalizeHex(item.primaryColor, matchedPreset?.primaryColor ?? base.primaryColor),
    outerColor: normalizeHex(item.outerColor, matchedPreset?.outerColor ?? base.outerColor),
    coreColor: normalizeHex(item.coreColor, matchedPreset?.coreColor ?? base.coreColor),
    intensity: Math.round(clampNum(item.intensity, 0.2, 2.0, base.intensity) * 100) / 100,
    spread: Math.round(clampNum(item.spread, 0.3, 2.2, base.spread) * 100) / 100,
    speed: Math.round(clampNum(item.speed, 0.3, 2.5, base.speed) * 100) / 100,
    rimGlow: Math.round(clampNum(item.rimGlow, 0, 1.5, base.rimGlow) * 100) / 100,
    embers: Math.round(clampNum(item.embers, 0, 1.5, base.embers) * 100) / 100,
    partGlow: Math.round(clampNum(item.partGlow, 0, 1.0, base.partGlow) * 100) / 100,
    bodyGroups,
    partIds,
    pins,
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
