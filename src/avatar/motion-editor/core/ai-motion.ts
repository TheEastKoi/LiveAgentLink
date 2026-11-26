import type { Motion3SegmentKind } from "./motion3";
import type { MotionParamCategory } from "./params";

export interface AiMotionKey {
  t: number;
  value: number;
}

export interface AiMotionCurve {
  id: string;
  keys: AiMotionKey[];
}

export interface AiMotionParameter {
  id: string;
  name: string;
  group: string;
  category: MotionParamCategory;
  description: string;
  min?: number;
  max?: number;
  defaultValue?: number;
}

export interface AiMotionPlan {
  name: string;
  summary: string;
  duration: number;
  loop: boolean;
  interpolation: Motion3SegmentKind;
  curves: AiMotionCurve[];
  warnings: string[];
}

export interface AiMotionChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  error?: boolean;
}

export type AiMotionMode = "create" | "modify";

export interface AiMotionGeneratePayload {
  prompt: string;
  images: string[];
  attachmentNames: string[];
  mode: AiMotionMode;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function jsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI 没有返回动作 JSON，请重试或缩短描述");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new Error("AI 返回的动作 JSON 不完整，当前时间轴未被修改");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AI 动作结果必须是 JSON 对象");
  return parsed as Record<string, unknown>;
}

function finiteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/** 把 AI 输出收敛为安全、可编辑的时间轴；任何异常都不会由调用方部分提交。 */
export function parseAiMotionPlan(raw: string, parameters: AiMotionParameter[]): AiMotionPlan {
  const root = jsonObject(raw);
  const allowed = new Map(parameters.map((param) => [param.id, param]));
  const sourceCurves = Array.isArray(root.curves) ? root.curves : [];
  if (!sourceCurves.length) throw new Error("AI 没有生成曲线，当前时间轴未被修改");
  const warnings: string[] = [];
  const ignored: string[] = [];
  const curves: AiMotionCurve[] = [];
  const seen = new Set<string>();

  for (const item of sourceCurves.slice(0, 48)) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as { id?: unknown; keys?: unknown };
    const id = typeof candidate.id === "string" ? candidate.id : "";
    const parameter = allowed.get(id);
    if (!parameter || seen.has(id)) {
      if (id && !parameter) ignored.push(id);
      continue;
    }
    if (!Array.isArray(candidate.keys)) continue;
    const keys: AiMotionKey[] = [];
    // 预留首尾补帧的位置，避免恶意/异常长输入把末帧挤出数组。
    for (const itemKey of candidate.keys.slice(0, 158)) {
      if (!itemKey || typeof itemKey !== "object") continue;
      const rawKey = itemKey as { t?: unknown; value?: unknown };
      const t = finiteNumber(rawKey.t);
      const value = finiteNumber(rawKey.value);
      if (t === null || value === null) continue;
      const min = Number.isFinite(parameter.min) ? Number(parameter.min) : -1000;
      const max = Number.isFinite(parameter.max) ? Number(parameter.max) : 1000;
      keys.push({ t: clamp(t, 0, 1), value: clamp(value, Math.min(min, max), Math.max(min, max)) });
    }
    keys.sort((a, b) => a.t - b.t);
    const deduped = keys.filter((key, index) => index === 0 || Math.abs(key.t - keys[index - 1].t) > 1e-7);
    if (deduped.length < 2) continue;
    if (deduped[0].t > 0) deduped.unshift({ t: 0, value: deduped[0].value });
    if (deduped[deduped.length - 1].t < 1) deduped.push({ t: 1, value: deduped[deduped.length - 1].value });
    seen.add(id);
    curves.push({ id, keys: deduped.slice(0, 160) });
  }

  if (ignored.length) warnings.push(`已忽略 ${ignored.length} 个当前模型不支持的参数`);
  if (!curves.length) throw new Error("AI 使用了当前模型不支持的参数，当前时间轴未被修改");
  const duration = finiteNumber(root.duration);
  const interpolation = root.interpolation === "linear" || root.interpolation === "stepped" ? root.interpolation : "bezier";
  const name = typeof root.name === "string" && root.name.trim() ? root.name.trim().slice(0, 40) : "AI创建动作";
  const summary = typeof root.summary === "string" && root.summary.trim()
    ? root.summary.trim().slice(0, 600)
    : `已生成 ${curves.length} 条参数曲线，可以试播后继续修改。`;
  return {
    name,
    summary,
    duration: clamp(duration ?? 6, 0.2, 60),
    loop: root.loop === true,
    interpolation,
    curves,
    warnings,
  };
}

/** 当前草稿作为下一轮修改参考，限制体积防止长动作撑爆上下文。 */
export function referenceMotionJson(curves: AiMotionCurve[], duration: number): string {
  if (!curves.length) return "";
  return JSON.stringify({
    duration,
    curves: curves.slice(0, 40).map((curve) => ({
      id: curve.id,
      keys: curve.keys.length <= 21
        ? curve.keys
        : Array.from({ length: 21 }, (_, index) => curve.keys[Math.round((index / 20) * (curve.keys.length - 1))]),
    })),
  });
}

/** 只有明确的“修改当前”模式才能把旧时间轴发给模型。 */
export function referenceMotionForMode(
  mode: AiMotionMode,
  curves: AiMotionCurve[],
  duration: number,
): string {
  return mode === "modify" ? referenceMotionJson(curves, duration) : "";
}
