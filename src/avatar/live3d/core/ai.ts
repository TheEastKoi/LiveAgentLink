import { normalizeLive3dPerformance, type Live3dPerformance } from "./performance";

function jsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI 没有返回表演 JSON，当前编排未修改");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new Error("AI 返回的 JSON 不完整，当前编排未修改");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI 表演结果必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

/** AI 必须选择现有动作；不能靠前端静默改成待机来假装成功。 */
export function parseAiLive3dPerformance(raw: string, motions: string[]): Live3dPerformance {
  const root = jsonObject(raw);
  const camera = root.camera && typeof root.camera === "object" ? root.camera as { keys?: unknown } : null;
  if (!camera || !Array.isArray(camera.keys) || !camera.keys.length) {
    throw new Error("AI 没有生成镜头关键帧，当前编排未修改");
  }
  if (typeof root.motion !== "string" || (root.motion && !motions.includes(root.motion))) {
    throw new Error("AI 选择了当前模型不存在的动作，当前编排未修改");
  }
  return normalizeLive3dPerformance(root);
}

export function motionCatalogJson(motions: string[]): string {
  return JSON.stringify(motions.map((name) => ({ name })));
}
