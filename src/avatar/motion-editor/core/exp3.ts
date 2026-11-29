// Live2D exp3.json 表情文件编解码。
// 与 MotionEditor 共同服务「表情」模式，不依赖 DOM / Tauri。

export type Exp3BlendMode = "Add" | "Multiply" | "Overwrite";

export interface Exp3Parameter {
  id: string;
  value: number;
  blend: Exp3BlendMode;
}

export interface Exp3Document {
  type: "Live2D Expression";
  parameters: Exp3Parameter[];
}

const VALID_BLENDS: ReadonlySet<Exp3BlendMode> = new Set(["Add", "Multiply", "Overwrite"]);

function normalizeBlend(raw: unknown): Exp3BlendMode {
  if (typeof raw === "string" && VALID_BLENDS.has(raw as Exp3BlendMode)) {
    return raw as Exp3BlendMode;
  }
  if (raw === undefined || raw === null || raw === "") return "Add";
  throw new Error(`非法的 Blend 混合模式：${String(raw)}`);
}

/** 解析并校验 exp3.json（接受已 JSON.parse 的对象）。 */
export function parseExp3(raw: unknown): Exp3Document {
  if (!raw || typeof raw !== "object") {
    throw new Error("exp3.json 根节点不是对象");
  }
  const root = raw as Record<string, unknown>;
  if (root.Type !== undefined && root.Type !== "Live2D Expression") {
    throw new Error(`exp3.json Type 非法：${String(root.Type)}`);
  }
  const paramsRaw = root.Parameters;
  if (!Array.isArray(paramsRaw)) {
    throw new Error("exp3.json 缺少 Parameters 数组");
  }
  const seen = new Set<string>();
  const parameters: Exp3Parameter[] = [];
  for (let i = 0; i < paramsRaw.length; i += 1) {
    const entry = (paramsRaw[i] ?? {}) as Record<string, unknown>;
    const id = typeof entry.Id === "string" ? entry.Id.trim() : "";
    if (!id) throw new Error(`第 ${i + 1} 项表情参数缺少 Id`);
    const value = entry.Value;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`表情参数 ${id} 的 Value 非法`);
    }
    const blend = normalizeBlend(entry.Blend);
    if (seen.has(id)) {
      const idx = parameters.findIndex((item) => item.id === id);
      if (idx >= 0) parameters[idx] = { id, value, blend };
    } else {
      seen.add(id);
      parameters.push({ id, value, blend });
    }
  }
  return {
    type: "Live2D Expression",
    parameters,
  };
}

/** 生成可直接写盘的 exp3.json 对象。 */
export function serializeExp3(doc: Exp3Document): Record<string, unknown> {
  if (!doc.parameters.length) {
    throw new Error("至少添加一条表情参数");
  }
  const parameters = doc.parameters.map((param) => {
    const id = param.id.trim();
    if (!id) throw new Error("表情参数 Id 不能为空");
    if (!Number.isFinite(param.value)) throw new Error(`表情参数 ${id} 的数值非法`);
    return {
      Id: id,
      Value: Number(param.value.toFixed(6)),
      Blend: normalizeBlend(param.blend),
    };
  });
  return {
    Type: "Live2D Expression",
    Parameters: parameters,
  };
}
