/**
 * 视频动捕的「骨架/人脸特征 → Live2D 参数」映射配置。
 * 人脸与身体/手臂特征统一走「原始量 × 增益 → 钳制」管线，
 * 支持按皮肤持久化（localStorage）与模板文件导出/导入。
 */

export interface CaptureFeatureDef {
  key: string;
  label: string;
  kind: "face" | "pose";
  /** 目标参数缺失时的候补匹配（按 id 前缀）。 */
  fallbackPrefix?: string[];
  defaultTarget: string;
  defaultGain: number;
  /** 映射结果的取值范围，超出钳制。 */
  clamp: [number, number];
  /** 特征原始量的说明，展示在映射设置里。 */
  rawHint: string;
}

export const CAPTURE_FEATURES: CaptureFeatureDef[] = [
  { key: "headX", label: "头部左右", kind: "face", defaultTarget: "ParamAngleX", defaultGain: 30, clamp: [-30, 30], rawHint: "偏航角" },
  { key: "headY", label: "头部俯仰", kind: "face", defaultTarget: "ParamAngleY", defaultGain: 30, clamp: [-30, 30], rawHint: "俯仰角" },
  { key: "headZ", label: "头部倾斜", kind: "face", defaultTarget: "ParamAngleZ", defaultGain: 30, clamp: [-30, 30], rawHint: "翻滚角" },
  { key: "eyeL", label: "左眼睁开", kind: "face", defaultTarget: "ParamEyeLOpen", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "eyeR", label: "右眼睁开", kind: "face", defaultTarget: "ParamEyeROpen", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "mouthOpen", label: "嘴巴张开", kind: "face", defaultTarget: "ParamMouthOpenY", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "mouthForm", label: "嘴型微笑", kind: "face", defaultTarget: "ParamMouthForm", defaultGain: 1, clamp: [-1, 1], rawHint: "-1~1" },
  { key: "browL", label: "左眉抬起", kind: "face", defaultTarget: "ParamBrowLY", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "browR", label: "右眉抬起", kind: "face", defaultTarget: "ParamBrowRY", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "squintL", label: "左眼眯起", kind: "face", defaultTarget: "LEyeSquint", fallbackPrefix: ["LEyeSquint"], defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "squintR", label: "右眼眯起", kind: "face", defaultTarget: "REyeSquint", fallbackPrefix: ["REyeSquint"], defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "cheekPuff", label: "鼓腮", kind: "face", defaultTarget: "CheeckPuff", fallbackPrefix: ["CheeckPuff", "CheekPuff"], defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "tongueOut", label: "吐舌", kind: "face", defaultTarget: "TongueOut", defaultGain: 1, clamp: [0, 1], rawHint: "0~1" },
  { key: "bodyX", label: "身体摆动", kind: "pose", defaultTarget: "ParamBodyAngleX", defaultGain: 10, clamp: [-10, 10], rawHint: "-1~1" },
  { key: "bodyZ", label: "身体倾斜", kind: "pose", defaultTarget: "ParamBodyAngleZ", defaultGain: 10, clamp: [-10, 10], rawHint: "肩部倾角" },
  { key: "armL", label: "左大臂", kind: "pose", defaultTarget: "LArm", fallbackPrefix: ["LArm", "ParamArmL", "ArmL"], defaultGain: 0.35, clamp: [-35, 35], rawHint: "抬升角度" },
  { key: "armR", label: "右大臂", kind: "pose", defaultTarget: "RArm", fallbackPrefix: ["RArm", "ParamArmR", "ArmR"], defaultGain: 0.35, clamp: [-35, 35], rawHint: "抬升角度" },
  { key: "forearmL", label: "左小臂", kind: "pose", defaultTarget: "LForearm", fallbackPrefix: ["LForearm", "ParamForearmL"], defaultGain: 0.35, clamp: [0, 45], rawHint: "弯曲角度" },
  { key: "forearmR", label: "右小臂", kind: "pose", defaultTarget: "RForearm", fallbackPrefix: ["RForearm", "ParamForearmR"], defaultGain: 0.35, clamp: [0, 45], rawHint: "弯曲角度" },
];

export function featureDef(key: string): CaptureFeatureDef | undefined {
  return CAPTURE_FEATURES.find((item) => item.key === key);
}

export interface FeatureMapping {
  key: string;
  enabled: boolean;
  target: string;
  gain: number;
  invert: boolean;
  /** 弹簧-阻尼惯性强度 0~1，0 = 不附加惯性。 */
  inertia: number;
}

/** One Euro 滤波全局参数。 */
export interface CaptureFilterSettings {
  /** 截止频率下限（Hz），越大越跟手、越小越稳。 */
  minCutoff: number;
  /** 速度增益 beta，运动越快允许越高截止频率。 */
  beta: number;
}

export interface CaptureSettings {
  filter: CaptureFilterSettings;
  mappings: FeatureMapping[];
}

export const DEFAULT_FILTER: CaptureFilterSettings = { minCutoff: 1.2, beta: 0.8 };

/** 按模型可用参数生成默认映射：优先标准名，其次前缀匹配，都没有则留空待用户指定。 */
export function defaultMappings(availableIds: string[]): FeatureMapping[] {
  const available = new Set(availableIds);
  return CAPTURE_FEATURES.map((def) => {
    let target = available.has(def.defaultTarget) ? def.defaultTarget : "";
    if (!target && def.fallbackPrefix) {
      target = availableIds.find((id) => def.fallbackPrefix!.some((prefix) => id.startsWith(prefix))) ?? "";
    }
    return { key: def.key, enabled: true, target, gain: def.defaultGain, invert: false, inertia: 0 };
  });
}

export function defaultSettings(availableIds: string[]): CaptureSettings {
  return { filter: { ...DEFAULT_FILTER }, mappings: defaultMappings(availableIds) };
}

/** 特征原始量 → 参数值：增益 + 方向 + 钳制。 */
export function mapFeatureValue(mapping: FeatureMapping, raw: number, clampRange: [number, number]): number {
  const value = raw * mapping.gain * (mapping.invert ? -1 : 1);
  return Math.min(clampRange[1], Math.max(clampRange[0], value));
}

/** 目标参数不在当前模型里时返回缺失的映射键，供 UI 提示。 */
export function missingTargets(mappings: FeatureMapping[], availableIds: string[]): string[] {
  const available = new Set(availableIds);
  return mappings
    .filter((mapping) => mapping.enabled && mapping.target && !available.has(mapping.target))
    .map((mapping) => mapping.key);
}

const STORAGE_PREFIX = "motion-capture-mapping:";

/** 把任意来源（持久化/模板/旧版数组）的数据规整成当前结构的设置。 */
export function normalizeSettings(saved: unknown, availableIds: string[]): CaptureSettings {
  const base = defaultSettings(availableIds);
  if (!saved || typeof saved !== "object") return base;
  const record = saved as { filter?: unknown; mappings?: unknown };
  if (record.filter && typeof record.filter === "object") {
    const filter = record.filter as { minCutoff?: unknown; beta?: unknown };
    if (typeof filter.minCutoff === "number" && Number.isFinite(filter.minCutoff) && filter.minCutoff > 0) {
      base.filter.minCutoff = filter.minCutoff;
    }
    if (typeof filter.beta === "number" && Number.isFinite(filter.beta) && filter.beta >= 0) {
      base.filter.beta = filter.beta;
    }
  }
  // 旧版格式直接是映射数组；新版是 { filter, mappings }。
  const list = Array.isArray(record.mappings) ? record.mappings : Array.isArray(saved) ? (saved as unknown[]) : null;
  if (list) {
    base.mappings = base.mappings.map((def) => {
      const hit = list.find(
        (item) => item && typeof item === "object" && (item as { key?: unknown }).key === def.key,
      ) as Partial<FeatureMapping> | undefined;
      return hit ? { ...def, ...pickMapping(hit) } : def;
    });
  }
  return base;
}

export function loadCaptureSettings(modelId: string, availableIds: string[]): CaptureSettings {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + modelId);
    if (!raw) return defaultSettings(availableIds);
    return normalizeSettings(JSON.parse(raw), availableIds);
  } catch {
    return defaultSettings(availableIds);
  }
}

export function saveCaptureSettings(modelId: string, settings: CaptureSettings): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + modelId, JSON.stringify(settings));
  } catch {
    // 存储不可用（隐私模式等）时静默降级为会话内配置
  }
}

/** 导出为模板 JSON 文本（可保存为文件、跨机器/跨模型复用）。 */
export function exportCaptureTemplate(settings: CaptureSettings): string {
  return JSON.stringify({ version: 1, ...settings }, null, 2);
}

/** 从模板文本导入；格式非法时抛错，由调用方提示。 */
export function importCaptureTemplate(text: string, availableIds: string[]): CaptureSettings {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || (!Array.isArray((parsed as { mappings?: unknown }).mappings) && !Array.isArray(parsed))) {
    throw new Error("模板格式不正确：缺少 mappings");
  }
  return normalizeSettings(parsed, availableIds);
}

function pickMapping(saved: Partial<FeatureMapping>): Partial<FeatureMapping> {
  const result: Partial<FeatureMapping> = {};
  if (typeof saved.enabled === "boolean") result.enabled = saved.enabled;
  if (typeof saved.target === "string") result.target = saved.target;
  if (typeof saved.gain === "number" && Number.isFinite(saved.gain)) result.gain = saved.gain;
  if (typeof saved.invert === "boolean") result.invert = saved.invert;
  if (typeof saved.inertia === "number" && Number.isFinite(saved.inertia)) {
    result.inertia = Math.min(1, Math.max(0, saved.inertia));
  }
  return result;
}
