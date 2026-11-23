// 可编排参数白名单。
//
// 为什么需要白名单：motion 之后还有 drag / eyeBlink / breath / physics / lipsync / pose
// 在求值，物理类参数（头发、裙子、尾巴、胸、饰品）每帧都会被 physics 覆盖，
// 写进 motion 也不会生效；把它们的曲线放进编辑器只会制造"改了没反应"的假象。
// 因此编辑器只允许编辑「控制器」类输入参数，其余由物理与表情系统自然产生。
import type { Motion3Curve } from "./motion3.ts";

export interface EditableParam {
  id: string;
  name: string;
  group: string;
}

/** 标准命名下可直接编排的控制器参数。 */
const STANDARD_EDITABLE = [
  "ParamAngleX",
  "ParamAngleY",
  "ParamAngleZ",
  "ParamBodyAngleX",
  "ParamBodyAngleY",
  "ParamBodyAngleZ",
  "ParamBreath",
  "ParamEyeBallX",
  "ParamEyeBallY",
  "ParamMouthOpenY",
  "ParamMouthForm",
  "ParamEyeLOpen",
  "ParamEyeROpen",
  "ParamBrowLY",
  "ParamBrowRY",
  "ParamBrowLAngle",
  "ParamBrowRAngle",
];

/** 允许编辑的分组名（不同模型可能是中文或英文）。 */
const EDITABLE_GROUPS = new Set([
  "控制器",
  "身体轴",
  "眼睛",
  "嘴",
  "Controller",
  "Body",
  "BodyAxis",
  "Eyes",
  "Mouth",
]);

interface CdiParameter {
  Id?: string;
  Name?: string;
  GroupId?: string;
}

interface CdiGroup {
  Id?: string;
  Name?: string;
}

/**
 * 从 cdi3.json 中挑出可编排参数：命中标准命名，或所在分组属于控制器/身体轴/眼睛/嘴。
 * cdi3 缺失时退回标准命名列表，保证编辑器仍可用。
 */
export function collectEditableParams(cdi: unknown): EditableParam[] {
  const params: CdiParameter[] =
    cdi && typeof cdi === "object" && Array.isArray((cdi as { Parameters?: CdiParameter[] }).Parameters)
      ? ((cdi as { Parameters: CdiParameter[] }).Parameters ?? [])
      : [];
  const groups: CdiGroup[] =
    cdi && typeof cdi === "object" && Array.isArray((cdi as { ParameterGroups?: CdiGroup[] }).ParameterGroups)
      ? ((cdi as { ParameterGroups: CdiGroup[] }).ParameterGroups ?? [])
      : [];
  const groupName = new Map<string, string>();
  for (const group of groups) {
    if (group.Id) {
      groupName.set(group.Id, group.Name ?? group.Id);
    }
  }

  const result: EditableParam[] = [];
  const seen = new Set<string>();
  for (const param of params) {
    const id = param.Id ?? "";
    if (!id || seen.has(id)) {
      continue;
    }
    const group = param.GroupId ? (groupName.get(param.GroupId) ?? "") : "";
    const editable = STANDARD_EDITABLE.includes(id) || EDITABLE_GROUPS.has(group);
    if (!editable) {
      continue;
    }
    seen.add(id);
    result.push({ id, name: param.Name ?? id, group });
  }

  if (result.length === 0) {
    return STANDARD_EDITABLE.map((id) => ({ id, name: id, group: "" }));
  }
  return result;
}

/**
 * 模型的全部参数（过滤分隔符/水印这类非参数项）。
 * 用于动捕映射的目标候选：手臂等参数不在左侧可编排白名单里，但仍可作为映射目标。
 */
export function collectAllParams(cdi: unknown): EditableParam[] {
  const params: CdiParameter[] =
    cdi && typeof cdi === "object" && Array.isArray((cdi as { Parameters?: CdiParameter[] }).Parameters)
      ? ((cdi as { Parameters: CdiParameter[] }).Parameters ?? [])
      : [];
  const groups: CdiGroup[] =
    cdi && typeof cdi === "object" && Array.isArray((cdi as { ParameterGroups?: CdiGroup[] }).ParameterGroups)
      ? ((cdi as { ParameterGroups: CdiGroup[] }).ParameterGroups ?? [])
      : [];
  const groupName = new Map<string, string>();
  for (const group of groups) {
    if (group.Id) {
      groupName.set(group.Id, group.Name ?? group.Id);
    }
  }

  const result: EditableParam[] = [];
  const seen = new Set<string>();
  for (const param of params) {
    const id = param.Id ?? "";
    if (!id || seen.has(id)) continue;
    // Divider*/Paramshuiyin* 是模型作者放的分隔线与水印开关，不是可驱动参数。
    if (/^Divider/i.test(id) || /^Paramshuiyin/i.test(id)) continue;
    seen.add(id);
    result.push({ id, name: param.Name ?? id, group: param.GroupId ? (groupName.get(param.GroupId) ?? "") : "" });
  }
  return result;
}

/** 已导出曲线中是否混入了不可编辑参数（用于导出前校验与提示）。 */
export function findUneditableCurves(curves: Motion3Curve[]): string[] {
  const allowed = new Set(STANDARD_EDITABLE);
  return curves
    .map((curve) => curve.id)
    .filter((id) => {
      if (allowed.has(id)) {
        return false;
      }
      // 允许模型自定义但语义等同控制器的命名，例如 ParamAngleX2 / AngleX
      return !/^(Param)?(Angle|BodyAngle|Breath|EyeBall|Mouth|Eye[LR]Open|Brow)/.test(id);
    });
}

export { STANDARD_EDITABLE };
