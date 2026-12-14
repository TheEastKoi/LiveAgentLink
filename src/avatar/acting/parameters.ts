import type { AvatarLive2DModel } from "../live2d";
import type { ActingChannel, ActingModelProfile, ActingParameterBinding } from "./types";

/** 标准参数 id 候选 */
const STANDARD_BINDINGS: Partial<Record<ActingChannel, string[]>> = {
  mouthForm: ["ParamMouthForm"],
  gazeX: ["ParamEyeBallX"],
  gazeY: ["ParamEyeBallY"],
  eyeOpenL: ["ParamEyeLOpen"],
  eyeOpenR: ["ParamEyeROpen"],
  browY_L: ["ParamBrowLY"],
  browY_R: ["ParamBrowRY"],
  browAngle_L: ["ParamBrowLAngle"],
  browAngle_R: ["ParamBrowRAngle"],
  browForm_L: ["ParamBrowLForm"],
  browForm_R: ["ParamBrowRForm"],
  headYaw: ["ParamAngleX"],
  headPitch: ["ParamAngleY"],
  headRoll: ["ParamAngleZ"],
  bodyYaw: ["ParamBodyAngleX"],
  bodyRoll: ["ParamBodyAngleZ"],
  earL: ["LEar1", "ParamEarL", "ParamEarLeft", "EarL", "LControl"],
  earR: ["REar1", "ParamEarR", "ParamEarRight", "EarR", "RControl"],
  breath: ["ParamBreath"],
};

/** 多节兽耳物理联动链：主参数摆动时带起二、三节耳尖柔和浮动 */
const EAR_FOLLOW_CHAINS: Record<string, Array<{ id: string; weight: number }>> = {
  LEar1: [
    { id: "LEar2", weight: 0.85 },
    { id: "LEar3", weight: 0.65 },
  ],
  REar1: [
    { id: "REar2", weight: 0.85 },
    { id: "REar3", weight: 0.65 },
  ],
};

/** 默认通道模式：头部/眼部/耳朵叠加，嘴形/眉毛覆盖 */
const DEFAULT_MODE: Partial<Record<ActingChannel, "override" | "additive">> = {
  mouthForm: "override",
  gazeX: "additive",
  gazeY: "additive",
  eyeOpenL: "override",
  eyeOpenR: "override",
  browY_L: "override",
  browY_R: "override",
  browAngle_L: "override",
  browAngle_R: "override",
  browForm_L: "override",
  browForm_R: "override",
  headYaw: "additive",
  headPitch: "additive",
  headRoll: "additive",
  bodyYaw: "additive",
  bodyRoll: "additive",
  earL: "additive",
  earR: "additive",
  breath: "override",
};

interface CoreParameter {
  id: string;
  min: number;
  max: number;
  defaultValue: number;
}

/** 从模型 Core 读取参数清单 */
export function readModelParameters(model: AvatarLive2DModel): CoreParameter[] {
  const core = model.model as unknown as {
    getModel?: () => {
      parameters?: {
        ids?: ArrayLike<string>;
        minimumValues?: ArrayLike<number>;
        maximumValues?: ArrayLike<number>;
        defaultValues?: ArrayLike<number>;
        count?: number;
      };
    };
  };
  const params = core.getModel?.().parameters;
  if (!params?.ids) return [];
  const count = params.count ?? params.ids.length;
  const out: CoreParameter[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = params.ids[i];
    if (typeof id !== "string") continue;
    out.push({
      id,
      min: params.minimumValues?.[i] ?? 0,
      max: params.maximumValues?.[i] ?? 1,
      defaultValue: params.defaultValues?.[i] ?? 0,
    });
  }
  return out;
}

/** 为标准通道自动匹配参数 */
export function buildActingProfile(
  modelId: string,
  model: AvatarLive2DModel,
  overrides?: Partial<Record<ActingChannel, string>>,
): ActingModelProfile {
  const params = readModelParameters(model);
  const byId = new Map(params.map((p) => [p.id, p]));
  const bindings: Partial<Record<ActingChannel, ActingParameterBinding>> = {};

  for (const channel of Object.keys(STANDARD_BINDINGS) as ActingChannel[]) {
    const candidateIds = [...(STANDARD_BINDINGS[channel] ?? [])];
    if (overrides?.[channel]) candidateIds.unshift(overrides[channel]);
    for (const id of candidateIds) {
      const p = byId.get(id);
      if (!p) continue;
      const chain = EAR_FOLLOW_CHAINS[p.id];
      const extraBindings = chain
        ?.map((entry) => {
          const seg = byId.get(entry.id);
          return seg
            ? {
                parameterId: seg.id,
                min: seg.min,
                max: seg.max,
                defaultValue: seg.defaultValue,
                weight: entry.weight,
              }
            : null;
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      bindings[channel] = {
        parameterId: p.id,
        min: p.min,
        max: p.max,
        defaultValue: p.defaultValue,
        scale: 1,
        mode: DEFAULT_MODE[channel] ?? "override",
        ...(extraBindings && extraBindings.length ? { extraBindings } : {}),
      };
      break;
    }
  }

  return { modelId, bindings };
}

/** 归一化值 → 模型实际值（0 对应 defaultValue） */
export function denormalize(
  binding: ActingParameterBinding,
  normalized: number,
): number {
  const offset = normalized * (binding.max - binding.min) * binding.scale;
  return Math.min(binding.max, Math.max(binding.min, binding.defaultValue + offset));
}

/** 归一化偏移 → 模型实际偏移量 */
export function toModelOffset(
  binding: ActingParameterBinding,
  normalized: number,
): number {
  return normalized * (binding.max - binding.min) * binding.scale;
}

/** 读取模型当前参数值 */
export function readParameter(model: AvatarLive2DModel, parameterId: string): number {
  const getter = (model as unknown as { getParameterValue?: (id: string) => number }).getParameterValue;
  return getter ? getter.call(model, parameterId) : 0;
}
