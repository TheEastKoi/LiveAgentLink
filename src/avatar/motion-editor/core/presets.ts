import type { MotionParamCategory } from "./params";

export type MotionPresetKind = "swing" | "pulse" | "static";

export interface MotionPresetKey {
  t: number;
  value: number;
}

export interface MotionPresetParameter {
  id: string;
  category: MotionParamCategory;
  min?: number;
  max?: number;
  defaultValue?: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const rounded = (value: number) => Number(value.toFixed(4));

function finite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 给空轨道一组立即可见的安全关键帧。
 * 幅度只占模型实际范围的一小部分，并以模型默认值为起点和终点，避免回不到初始姿态。
 */
export function createParameterPreset(
  parameter: MotionPresetParameter,
  kind: MotionPresetKind = "swing",
): MotionPresetKey[] {
  const min = finite(parameter.min) ? parameter.min : -30;
  const max = finite(parameter.max) ? parameter.max : 30;
  const lower = Math.min(min, max);
  const upper = Math.max(min, max);
  const span = Math.max(0, upper - lower);
  const base = clamp(finite(parameter.defaultValue) ? parameter.defaultValue : 0, lower, upper);

  if (kind === "static" || span <= 1e-7) {
    return [{ t: 0, value: rounded(base) }, { t: 1, value: rounded(base) }];
  }

  const positiveRoom = Math.max(0, upper - base);
  const negativeRoom = Math.max(0, base - lower);

  if (kind === "pulse") {
    const direction = positiveRoom >= negativeRoom ? 1 : -1;
    const room = direction > 0 ? positiveRoom : negativeRoom;
    const value = base + direction * Math.min(room, span * 0.35);
    return [
      { t: 0, value: rounded(base) },
      { t: 0.5, value: rounded(value) },
      { t: 1, value: rounded(base) },
    ];
  }

  const ratio =
    parameter.category === "legs"
      ? 0.12
      : parameter.category === "arms"
        ? 0.16
        : parameter.category === "head" || parameter.category === "body"
          ? 0.38
          : 0.2;
  const positive = Math.min(positiveRoom, span * ratio);
  const negative = Math.min(negativeRoom, span * ratio);
  const positivePeak = rounded(base + positive);
  const negativePeak = rounded(base - negative);
  const initial = rounded(base);

  // 默认值贴近边界时（例如嘴巴 0..1），在同侧做两次往复，避免半条曲线被钳成平的。
  if (positive <= 1e-7 && negative <= 1e-7) {
    return [{ t: 0, value: initial }, { t: 1, value: initial }];
  }
  return [
    { t: 0, value: initial },
    { t: 0.25, value: positive > 1e-7 ? positivePeak : negativePeak },
    { t: 0.5, value: initial },
    { t: 0.75, value: negative > 1e-7 ? negativePeak : positivePeak },
    { t: 1, value: initial },
  ];
}
