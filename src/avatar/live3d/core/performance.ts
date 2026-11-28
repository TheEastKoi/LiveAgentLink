export type CameraTransition = "smooth" | "linear" | "cut";

export interface Live3dCameraKey {
  id: string;
  time: number;
  label: string;
  azimuth: number;
  elevation: number;
  distance: number;
  target: [number, number, number];
  fov: number;
  roll: number;
  transition: CameraTransition;
}

export interface Live3dPerformance {
  version: 1;
  name: string;
  summary: string;
  duration: number;
  loop: boolean;
  motion: string;
  camera: { keys: Live3dCameraKey[] };
}

export interface CameraPreset {
  id: string;
  label: string;
  azimuth: number;
  elevation: number;
  distance: number;
  target: [number, number, number];
  fov: number;
}

export const CAMERA_PRESETS: CameraPreset[] = [
  { id: "front", label: "正面全身", azimuth: 0, elevation: 8, distance: 3.4, target: [0, 1, 0], fov: 35 },
  { id: "left", label: "左前向中心", azimuth: -38, elevation: 8, distance: 3.2, target: [0, 1, 0], fov: 35 },
  { id: "right", label: "右前向中心", azimuth: 38, elevation: 8, distance: 3.2, target: [0, 1, 0], fov: 35 },
  { id: "high", label: "俯视", azimuth: 0, elevation: 38, distance: 3.3, target: [0, 0.95, 0], fov: 38 },
  { id: "low", label: "仰视", azimuth: 0, elevation: -18, distance: 2.8, target: [0, 1.15, 0], fov: 40 },
  { id: "close", label: "面部特写", azimuth: 0, elevation: 4, distance: 1.05, target: [0, 1.55, 0], fov: 28 },
  { id: "half", label: "半身推近", azimuth: 20, elevation: 8, distance: 2.05, target: [0, 1.25, 0], fov: 32 },
  { id: "wide", label: "拉远", azimuth: -20, elevation: 12, distance: 5.2, target: [0, 0.95, 0], fov: 38 },
  { id: "side", label: "侧面", azimuth: 90, elevation: 6, distance: 3.4, target: [0, 1, 0], fov: 35 },
  { id: "back", label: "背面环绕", azimuth: 180, elevation: 8, distance: 3.5, target: [0, 1, 0], fov: 35 },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown, fallback: number) => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
};
const rounded = (value: number) => Math.round(value * 1000) / 1000;

export function defaultCameraKey(time = 0, id = "camera-front"): Live3dCameraKey {
  return cameraKeyFromPreset("front", time, id);
}

export function cameraKeyFromPreset(presetId: string, time = 0, id = `camera-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`): Live3dCameraKey {
  const preset = CAMERA_PRESETS.find((item) => item.id === presetId) ?? CAMERA_PRESETS[0];
  return {
    id,
    time,
    label: preset.label,
    azimuth: preset.azimuth,
    elevation: preset.elevation,
    distance: preset.distance,
    target: [...preset.target],
    fov: preset.fov,
    roll: 0,
    transition: "smooth",
  };
}

export function createDefaultPerformance(motion = ""): Live3dPerformance {
  return {
    version: 1,
    name: "未命名 Live3D 表演",
    summary: "选择现成动作，再添加镜头关键帧。",
    duration: 8,
    loop: false,
    motion,
    camera: { keys: [defaultCameraKey()] },
  };
}

function normalizeKey(raw: unknown, index: number, duration: number): Live3dCameraKey {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Live3dCameraKey>;
  const fallback = defaultCameraKey(0, `camera-${index + 1}`);
  const target = Array.isArray(value.target) ? value.target : fallback.target;
  const transition: CameraTransition = value.transition === "linear" || value.transition === "cut" ? value.transition : "smooth";
  return {
    id: typeof value.id === "string" && value.id ? value.id.slice(0, 80) : `camera-${Date.now()}-${index}`,
    time: rounded(clamp(finite(value.time, index === 0 ? 0 : duration), 0, duration)),
    label: typeof value.label === "string" && value.label.trim() ? value.label.trim().slice(0, 40) : `镜头 ${index + 1}`,
    azimuth: rounded(clamp(finite(value.azimuth, fallback.azimuth), -360, 360)),
    elevation: rounded(clamp(finite(value.elevation, fallback.elevation), -60, 75)),
    distance: rounded(clamp(finite(value.distance, fallback.distance), 0.6, 12)),
    target: [
      rounded(clamp(finite(target[0], 0), -10, 10)),
      rounded(clamp(finite(target[1], 1), -10, 10)),
      rounded(clamp(finite(target[2], 0), -10, 10)),
    ],
    fov: rounded(clamp(finite(value.fov, fallback.fov), 18, 70)),
    roll: rounded(clamp(finite(value.roll, 0), -30, 30)),
    transition,
  };
}

/** 将文件或 AI 数据收敛为唯一内部结构；返回全新对象，不修改输入。 */
export function normalizeLive3dPerformance(raw: unknown): Live3dPerformance {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fallback = createDefaultPerformance();
  const duration = rounded(clamp(finite(value.duration, fallback.duration), 0.2, 120));
  const camera = value.camera && typeof value.camera === "object" ? value.camera as { keys?: unknown } : {};
  const source = Array.isArray(camera.keys) ? camera.keys.slice(0, 24) : [];
  const keys = source.map((key, index) => normalizeKey(key, index, duration));
  keys.sort((left, right) => left.time - right.time);
  // 同一时间只保留最后一帧，避免求值结果依赖数组原始顺序。
  const deduped = keys.filter((key, index) => index === keys.length - 1 || Math.abs(key.time - keys[index + 1].time) > 1e-6);
  if (!deduped.length || deduped[0].time > 0) deduped.unshift(defaultCameraKey());
  if (deduped.length > 24) deduped.splice(24);
  return {
    version: 1,
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 60) : fallback.name,
    summary: typeof value.summary === "string" ? value.summary.trim().slice(0, 600) : "",
    duration,
    loop: value.loop === true,
    motion: typeof value.motion === "string" ? value.motion.slice(0, 240) : "",
    camera: { keys: deduped },
  };
}

export function serializeLive3dPerformance(value: Live3dPerformance): string {
  return `${JSON.stringify(normalizeLive3dPerformance(value), null, 2)}\n`;
}

export function sampleCamera(value: Live3dPerformance, time: number): Live3dCameraKey {
  const document = normalizeLive3dPerformance(value);
  const keys = document.camera.keys;
  const t = clamp(finite(time, 0), 0, document.duration);
  if (t <= keys[0].time) return { ...keys[0], target: [...keys[0].target] };
  const last = keys[keys.length - 1];
  if (t >= last.time) return { ...last, target: [...last.target] };
  let nextIndex = keys.findIndex((key) => key.time > t);
  if (nextIndex < 1) nextIndex = 1;
  const next = keys[nextIndex];
  const previous = keys[nextIndex - 1];
  if (next.transition === "cut") return { ...previous, target: [...previous.target] };
  const span = Math.max(0.0001, next.time - previous.time);
  const linear = clamp((t - previous.time) / span, 0, 1);
  const ratio = next.transition === "smooth" ? linear * linear * (3 - 2 * linear) : linear;
  const mix = (a: number, b: number) => rounded(a + (b - a) * ratio);
  return {
    ...next,
    time: t,
    azimuth: mix(previous.azimuth, next.azimuth),
    elevation: mix(previous.elevation, next.elevation),
    distance: mix(previous.distance, next.distance),
    target: [
      mix(previous.target[0], next.target[0]),
      mix(previous.target[1], next.target[1]),
      mix(previous.target[2], next.target[2]),
    ],
    fov: mix(previous.fov, next.fov),
    roll: mix(previous.roll, next.roll),
  };
}

/** 相机球坐标：0° 位于模型正前方 +Z，不依赖上一帧状态。 */
export function cameraPosition(key: Live3dCameraKey): [number, number, number] {
  const azimuth = key.azimuth * Math.PI / 180;
  const elevation = key.elevation * Math.PI / 180;
  const horizontal = Math.cos(elevation) * key.distance;
  return [
    key.target[0] + Math.sin(azimuth) * horizontal,
    key.target[1] + Math.sin(elevation) * key.distance,
    key.target[2] + Math.cos(azimuth) * horizontal,
  ];
}

/** 相机笛卡尔坐标 + 注视点 → 球坐标关键帧（OrbitControls 交互采样用） */
export function cameraStateToKey(
  position: [number, number, number],
  target: [number, number, number],
  fov: number,
  time: number,
  label = "交互采样",
  id = `camera-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
): Live3dCameraKey {
  const dx = position[0] - target[0];
  const dy = position[1] - target[1];
  const dz = position[2] - target[2];
  const rawDistance = Math.hypot(dx, dy, dz);
  const distance = clamp(rawDistance || 3.4, 0.6, 12);
  const sinEl = rawDistance > 1e-6 ? clamp(dy / rawDistance, -1, 1) : 0;
  const elevation = clamp((Math.asin(sinEl) * 180) / Math.PI, -60, 75);
  const azimuth = clamp((Math.atan2(dx, dz) * 180) / Math.PI, -360, 360);
  return {
    id,
    time: rounded(Math.max(0, finite(time, 0))),
    label,
    azimuth: rounded(azimuth),
    elevation: rounded(elevation),
    distance: rounded(distance),
    target: [
      rounded(clamp(finite(target[0], 0), -10, 10)),
      rounded(clamp(finite(target[1], 1), -10, 10)),
      rounded(clamp(finite(target[2], 0), -10, 10)),
    ],
    fov: rounded(clamp(finite(fov, 35), 18, 70)),
    roll: 0,
    transition: "smooth",
  };
}
