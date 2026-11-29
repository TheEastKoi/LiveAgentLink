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

/** 首版七种情绪与neutral的通道偏移（-1~1）。
 * 这些值只是“语义目标”，最终还要乘以 intensity 与皮肤 scale。 */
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
    breath: 0.3,
  },
  gentle: {
    mouthForm: 0.48,
    browY_L: 0.18,
    browY_R: 0.18,
    browAngle_L: -0.2,
    browAngle_R: -0.2,
    headPitch: 0.14,
    headRoll: 0.18,
    bodyRoll: 0.1,
    gazeX: 0,
    gazeY: -0.08,
    eyeOpenL: -0.14,
    eyeOpenR: -0.14,
    breath: 0.25,
  },
  happy: {
    mouthForm: 0.85,
    browY_L: 0.35,
    browY_R: 0.35,
    browAngle_L: -0.25,
    browAngle_R: -0.25,
    headPitch: 0.22,
    headRoll: 0.24,
    bodyRoll: 0.16,
    gazeX: 0,
    gazeY: 0,
    eyeOpenL: -0.1,
    eyeOpenR: -0.1,
    breath: 0.45,
  },
  excited: {
    mouthForm: 0.95,
    browY_L: 0.65,
    browY_R: 0.65,
    browAngle_L: -0.35,
    browAngle_R: -0.35,
    headPitch: 0.32,
    headRoll: -0.22,
    bodyYaw: 0.18,
    bodyRoll: -0.22,
    gazeX: 0,
    gazeY: 0.1,
    eyeOpenL: 0.35,
    eyeOpenR: 0.35,
    breath: 0.65,
  },
  moved: {
    mouthForm: 0.42,
    browY_L: 0.45,
    browY_R: 0.45,
    browAngle_L: 0.3,
    browAngle_R: 0.3,
    headPitch: 0.24,
    headRoll: 0.28,
    bodyRoll: 0.18,
    gazeX: 0,
    gazeY: -0.1,
    eyeOpenL: -0.18,
    eyeOpenR: -0.18,
    breath: 0.35,
  },
  surprised: {
    mouthForm: -0.35,
    browY_L: 0.9,
    browY_R: 0.9,
    browAngle_L: -0.45,
    browAngle_R: -0.45,
    headPitch: -0.28,
    bodyRoll: -0.12,
    gazeX: 0,
    gazeY: 0.08,
    eyeOpenL: 0.55,
    eyeOpenR: 0.55,
    breath: 0.55,
  },
  calm: {
    mouthForm: -0.05,
    browY_L: -0.18,
    browY_R: -0.18,
    browAngle_L: 0,
    browAngle_R: 0,
    headYaw: 0.08,
    headPitch: -0.1,
    headRoll: -0.08,
    gazeX: 0,
    gazeY: -0.1,
    eyeOpenL: -0.22,
    eyeOpenR: -0.22,
    breath: 0.2,
  },
  shy: {
    mouthForm: 0.52,
    browY_L: 0.28,
    browY_R: 0.28,
    browAngle_L: -0.3,
    browAngle_R: -0.3,
    headYaw: 0.34,
    headPitch: -0.28,
    headRoll: 0.3,
    bodyYaw: 0.22,
    bodyRoll: 0.18,
    gazeX: -0.45,
    gazeY: -0.22,
    eyeOpenL: -0.2,
    eyeOpenR: -0.2,
    breath: 0.4,
  },
  pout: {
    mouthForm: -0.68,
    browY_L: -0.42,
    browY_R: -0.42,
    browAngle_L: 0.45,
    browAngle_R: 0.45,
    headYaw: -0.36,
    headPitch: 0.16,
    headRoll: -0.28,
    bodyYaw: -0.22,
    bodyRoll: -0.18,
    gazeX: 0.45,
    gazeY: 0.1,
    eyeOpenL: -0.15,
    eyeOpenR: -0.15,
    breath: 0.38,
  },
  apologetic: {
    mouthForm: -0.45,
    browY_L: 0.4,
    browY_R: 0.4,
    browAngle_L: 0.5,
    browAngle_R: 0.5,
    headPitch: -0.38,
    headRoll: 0.24,
    bodyRoll: 0.16,
    gazeX: -0.18,
    gazeY: -0.35,
    eyeOpenL: -0.28,
    eyeOpenR: -0.28,
    breath: 0.25,
  },
  curious: {
    mouthForm: 0.22,
    browY_L: 0.6,
    browY_R: 0.25,
    browAngle_L: -0.25,
    browAngle_R: -0.05,
    headYaw: 0.24,
    headPitch: 0.16,
    headRoll: 0.45,
    bodyRoll: 0.24,
    gazeX: 0.28,
    gazeY: 0.16,
    eyeOpenL: 0.32,
    eyeOpenR: 0.32,
    breath: 0.38,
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
