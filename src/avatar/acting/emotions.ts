import type { ActingChannel, ChannelValues, CustomEmotionPreset } from "./types";

export const BUILTIN_EMOTION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "neutral", label: "平静" },
  { value: "gentle", label: "温柔" },
  { value: "happy", label: "开心" },
  { value: "excited", label: "兴奋" },
  { value: "moved", label: "感动" },
  { value: "surprised", label: "惊讶" },
  { value: "calm", label: "冷静" },
  { value: "shy", label: "害羞" },
  { value: "pout", label: "撒娇" },
  { value: "apologetic", label: "委屈" },
  { value: "curious", label: "好奇" },
];

/** 情绪基线偏移（-1~1），包含头部/身体/眉眼/嘴形与耳朵浮动。
 * 最终输出会乘以 intensity 与皮肤 scale。 */
const EMOTION_BASELINES: Record<string, ChannelValues> = {
  neutral: {
    mouthForm: 0,
    browY_L: 0,
    browY_R: 0,
    browAngle_L: 0,
    browAngle_R: 0,
    browForm_L: 0,
    browForm_R: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    bodyYaw: 0,
    bodyRoll: 0,
    gazeX: 0,
    gazeY: 0,
    eyeOpenL: 0,
    eyeOpenR: 0,
    earL: 0,
    earR: 0,
    breath: 0.35,
  },
  gentle: {
    mouthForm: 0.65,
    browY_L: 0.28,
    browY_R: 0.28,
    browAngle_L: -0.32,
    browAngle_R: -0.32,
    headPitch: 0.06,
    headRoll: 0.22,
    bodyRoll: 0.16,
    gazeX: 0,
    gazeY: -0.08,
    eyeOpenL: -0.2,
    eyeOpenR: -0.2,
    earL: 0.32,
    earR: 0.26,
    breath: 0.32,
  },
  happy: {
    mouthForm: 0.95,
    browY_L: 0.55,
    browY_R: 0.55,
    browAngle_L: -0.38,
    browAngle_R: -0.38,
    headPitch: 0.08,
    headRoll: 0.26,
    bodyYaw: 0.14,
    bodyRoll: 0.18,
    gazeX: 0,
    gazeY: 0,
    eyeOpenL: -0.16,
    eyeOpenR: -0.16,
    earL: 0.78,
    earR: 0.78,
    breath: 0.55,
  },
  excited: {
    mouthForm: 1.0,
    browY_L: 0.85,
    browY_R: 0.85,
    browAngle_L: -0.48,
    browAngle_R: -0.48,
    headPitch: 0.1,
    headRoll: -0.24,
    bodyYaw: 0.22,
    bodyRoll: -0.22,
    gazeX: 0,
    gazeY: 0.16,
    eyeOpenL: 0.52,
    eyeOpenR: 0.52,
    earL: 0.96,
    earR: 0.96,
    breath: 0.78,
  },
  moved: {
    mouthForm: 0.58,
    browY_L: 0.65,
    browY_R: 0.65,
    browAngle_L: 0.48,
    browAngle_R: 0.48,
    headPitch: 0.08,
    headRoll: 0.26,
    bodyRoll: 0.18,
    gazeX: 0,
    gazeY: -0.14,
    eyeOpenL: -0.26,
    eyeOpenR: -0.26,
    earL: -0.34,
    earR: -0.26,
    breath: 0.45,
  },
  surprised: {
    mouthForm: -0.52,
    browY_L: 1.0,
    browY_R: 1.0,
    browAngle_L: -0.62,
    browAngle_R: -0.62,
    headPitch: -0.45,
    bodyRoll: -0.26,
    gazeX: 0,
    gazeY: 0.14,
    eyeOpenL: 0.78,
    eyeOpenR: 0.78,
    earL: 1.0,
    earR: 1.0,
    breath: 0.68,
  },
  calm: {
    mouthForm: -0.08,
    browY_L: -0.28,
    browY_R: -0.28,
    browAngle_L: 0,
    browAngle_R: 0,
    headYaw: 0.18,
    headPitch: -0.18,
    headRoll: -0.16,
    bodyYaw: 0.14,
    gazeX: 0,
    gazeY: -0.14,
    eyeOpenL: -0.32,
    eyeOpenR: -0.32,
    earL: -0.2,
    earR: -0.2,
    breath: 0.25,
  },
  shy: {
    mouthForm: 0.68,
    browY_L: 0.44,
    browY_R: 0.44,
    browAngle_L: -0.44,
    browAngle_R: -0.44,
    headYaw: 0.54,
    headPitch: -0.42,
    headRoll: 0.46,
    bodyYaw: 0.38,
    bodyRoll: 0.32,
    gazeX: -0.68,
    gazeY: -0.35,
    eyeOpenL: -0.3,
    eyeOpenR: -0.3,
    earL: -0.72,
    earR: -0.62,
    breath: 0.5,
  },
  pout: {
    mouthForm: -0.88,
    browY_L: -0.62,
    browY_R: -0.62,
    browAngle_L: 0.68,
    browAngle_R: 0.68,
    headYaw: -0.55,
    headPitch: 0.28,
    headRoll: -0.44,
    bodyYaw: -0.38,
    bodyRoll: -0.32,
    gazeX: 0.65,
    gazeY: 0.16,
    eyeOpenL: -0.22,
    eyeOpenR: -0.22,
    earL: -0.58,
    earR: 0.48,
    breath: 0.48,
  },
  apologetic: {
    mouthForm: -0.68,
    browY_L: 0.62,
    browY_R: 0.62,
    browAngle_L: 0.75,
    browAngle_R: 0.75,
    headPitch: -0.56,
    headRoll: 0.38,
    bodyRoll: 0.28,
    gazeX: -0.28,
    gazeY: -0.52,
    eyeOpenL: -0.42,
    eyeOpenR: -0.42,
    earL: -0.92,
    earR: -0.92,
    breath: 0.3,
  },
  curious: {
    mouthForm: 0.36,
    browY_L: 0.82,
    browY_R: 0.32,
    browAngle_L: -0.38,
    browAngle_R: -0.08,
    headYaw: 0.38,
    headPitch: 0.28,
    headRoll: 0.68,
    bodyRoll: 0.4,
    gazeX: 0.42,
    gazeY: 0.24,
    eyeOpenL: 0.46,
    eyeOpenR: 0.46,
    earL: 0.88,
    earR: -0.3,
    breath: 0.46,
  },
};

const CHANNELS: ActingChannel[] = [
  "mouthForm",
  "gazeX",
  "gazeY",
  "eyeOpenL",
  "eyeOpenR",
  "browY_L",
  "browY_R",
  "browAngle_L",
  "browAngle_R",
  "browForm_L",
  "browForm_R",
  "headYaw",
  "headPitch",
  "headRoll",
  "bodyYaw",
  "bodyRoll",
  "earL",
  "earR",
  "breath",
];

const customEmotionsMap = new Map<string, CustomEmotionPreset>();

/** 同步用户自定义的语义情绪（可新建或覆盖内置情绪）。 */
export function setCustomEmotions(presets: readonly CustomEmotionPreset[]): void {
  customEmotionsMap.clear();
  for (const preset of presets) {
    if (preset && typeof preset.id === "string" && preset.id.trim()) {
      customEmotionsMap.set(preset.id.trim(), preset);
    }
  }
}

/** 取内置默认情绪基线（用于编辑器对比/恢复默认）。 */
export function builtinEmotionBaseline(emotion: string): ChannelValues {
  return EMOTION_BASELINES[emotion] ?? EMOTION_BASELINES.neutral;
}

/** 取某情绪的基线目标；优先使用用户自定义预设，未知情绪回退到 neutral。 */
export function emotionBaseline(emotion: string): ChannelValues {
  return customEmotionsMap.get(emotion)?.channels ?? EMOTION_BASELINES[emotion] ?? EMOTION_BASELINES.neutral;
}

/** 列出当前可用情绪（内置 + 覆盖标签 + 自定义新增）。 */
export function listEmotionOptions(
  customEmotions: readonly CustomEmotionPreset[] = [],
): Array<{ value: string; label: string; custom: boolean; overridden?: boolean }> {
  const byId = new Map<string, CustomEmotionPreset>();
  for (const item of customEmotions) {
    if (item && typeof item.id === "string" && item.id.trim()) {
      byId.set(item.id.trim(), item);
    }
  }
  const result: Array<{ value: string; label: string; custom: boolean; overridden?: boolean }> = [];
  const seen = new Set<string>();
  for (const builtin of BUILTIN_EMOTION_OPTIONS) {
    seen.add(builtin.value);
    const override = byId.get(builtin.value);
    result.push({
      value: builtin.value,
      label: override?.label?.trim() || builtin.label,
      custom: false,
      ...(override ? { overridden: true } : {}),
    });
  }
  for (const item of customEmotions) {
    const id = item?.id?.trim();
    const label = item?.label?.trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    result.push({ value: id, label, custom: true });
  }
  return result;
}

export function allChannels(): readonly ActingChannel[] {
  return CHANNELS;
}
