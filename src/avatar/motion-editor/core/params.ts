// 可编排参数与面向用户的部位说明。
//
// motion 之后还有 drag / eyeBlink / breath / physics / lipsync / pose 求值。
// 已知物理输出不应放进手动编排列表，否则用户打了关键帧也会被物理系统覆盖。
import type { Motion3Curve } from "./motion3.ts";

export interface EditableParam {
  id: string;
  name: string;
  group: string;
}

export type MotionParamCategory = "head" | "face" | "body" | "arms" | "legs" | "advanced";

export interface MotionParamGroup {
  id: MotionParamCategory;
  label: string;
  icon: string;
  description: string;
  params: EditableParam[];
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

/** 当前模型及常见 VTube 模型中由物理系统写回的输出参数。 */
const PHYSICS_OUTPUTS = new Set([
  "LArm",
  "RArm",
  "LForearm",
  "RForearm",
  "LWrist",
  "RWrist",
  "LEGAngleZ2",
  "Param33",
]);

const FRIENDLY_NAMES: Record<string, string> = {
  ParamAngleX: "头部左右转动",
  ParamAngleY: "头部抬头 / 低头",
  ParamAngleZ: "头部左右歪头",
  ParamBodyAngleX: "身体左右转动",
  ParamBodyAngleY: "身体前后摆动",
  ParamBodyAngleZ: "身体左右倾斜",
  ParamBreath: "呼吸起伏",
  ParamEyeBallX: "视线左右移动",
  ParamEyeBallY: "视线上下移动",
  ParamMouthOpenY: "嘴巴张开 / 闭合",
  ParamMouthForm: "嘴型变化",
  ParamEyeLOpen: "左眼开合",
  ParamEyeROpen: "右眼开合",
  ParamBrowLY: "左眉上下",
  ParamBrowRY: "右眉上下",
  ParamBrowLAngle: "左眉角度",
  ParamBrowRAngle: "右眉角度",
  PositionX: "整体左右移动",
  PositionY: "整体上下移动",
  PositionZ: "整体前后 / 重心变化",
  HipAngleX: "盆骨左右摆动",
  HipAngleY: "盆骨前后摆动",
  HipAngleZ: "盆骨扭转",
  ShoulderX: "肩膀左右移动",
  ShoulderY: "肩膀上下移动",
  ShoulderZ: "肩膀倾斜",
  Param36: "右臂大臂旋转",
  Param39: "右臂大臂透视",
  Param41: "右臂小臂弯曲",
  Param42: "右手腕转动",
  Param62: "左臂大臂旋转",
  Param59: "左臂大臂透视",
  Param60: "左臂小臂弯曲",
  Param61: "左手腕转动",
};

const PARAM_DESCRIPTIONS: Record<string, string> = {
  ParamAngleX: "让头转向左侧或右侧，正负方向以实时预览为准。",
  ParamAngleY: "让头抬头或低头，可配合视线参数使用。",
  ParamAngleZ: "让头向左或向右倾斜，适合点头和摇摆动作。",
  ParamBodyAngleX: "转动上半身，常用于挥臂、冲拳和侧身。",
  ParamBodyAngleY: "让身体前后摆动，不同模型的可动幅度可能不同。",
  ParamBodyAngleZ: "让身体向两侧倾斜，配合胯部可形成重心切换。",
  PositionX: "移动整个模型的水平位置，不是单独移动某条腿。",
  PositionY: "改变整体高度，可用于小幅度弹跳和重心起伏。",
  PositionZ: "改变整体前后或透视重心，具体效果取决于模型制作方式。",
  HipAngleX: "驱动盆骨及双腿联动，不代表独立控制左腿或右腿。",
  HipAngleY: "驱动盆骨前后联动，建议先小幅度试播。",
  HipAngleZ: "扭转盆骨并带动下半身，适合摆胯和踏步配合。",
  Param36: "右侧大臂的编辑器输入；先做小幅旋转，避免图层穿插。",
  Param39: "调整右侧大臂透视，适合配合抬臂和挥手。",
  Param41: "控制右侧小臂，方向与范围以当前模型为准。",
  Param42: "控制右侧手腕，不建议使用过大的旋转值。",
  Param62: "左侧大臂的编辑器输入；先做小幅旋转，避免图层穿插。",
  Param59: "调整左侧大臂透视，适合配合抬臂和挥手。",
  Param60: "控制左侧小臂，方向与范围以当前模型为准。",
  Param61: "控制左侧手腕，不建议使用过大的旋转值。",
};

interface CdiParameter {
  Id?: string;
  Name?: string;
  GroupId?: string;
}

interface CdiGroup {
  Id?: string;
  Name?: string;
}

function readCdi(cdi: unknown): { params: CdiParameter[]; groupName: Map<string, string> } {
  const params = cdi && typeof cdi === "object" && Array.isArray((cdi as { Parameters?: CdiParameter[] }).Parameters)
    ? ((cdi as { Parameters: CdiParameter[] }).Parameters ?? [])
    : [];
  const groups = cdi && typeof cdi === "object" && Array.isArray((cdi as { ParameterGroups?: CdiGroup[] }).ParameterGroups)
    ? ((cdi as { ParameterGroups: CdiGroup[] }).ParameterGroups ?? [])
    : [];
  const groupName = new Map<string, string>();
  for (const group of groups) {
    if (group.Id) groupName.set(group.Id, group.Name ?? group.Id);
  }
  return { params, groupName };
}

/** 模型作者自定义的手臂输入；排除开关、物理和明显辅助项。 */
function isManualLimbParam(id: string, name: string): boolean {
  const text = `${id} ${name}`;
  if (!/大臂|小臂|手腕|手臂|forearm|upperarm|wrist/i.test(text)) return false;
  if (/物理|开关|无缝|physics|switch|output/i.test(text)) return false;
  return !PHYSICS_OUTPUTS.has(id);
}

/**
 * 从 cdi3.json 中挑出可编排参数：标准控制器、身体轴，以及明确命名的手臂输入。
 * cdi3 缺失时退回标准命名列表，保证编辑器仍可用。
 */
export function collectEditableParams(cdi: unknown): EditableParam[] {
  const { params, groupName } = readCdi(cdi);
  const result: EditableParam[] = [];
  const seen = new Set<string>();
  for (const param of params) {
    const id = param.Id ?? "";
    if (!id || seen.has(id) || PHYSICS_OUTPUTS.has(id) || /^Divider/i.test(id) || /^Paramshuiyin/i.test(id)) continue;
    const name = param.Name ?? id;
    const group = param.GroupId ? (groupName.get(param.GroupId) ?? "") : "";
    const editable = STANDARD_EDITABLE.includes(id) || EDITABLE_GROUPS.has(group) || isManualLimbParam(id, name);
    if (!editable) continue;
    seen.add(id);
    result.push({ id, name, group });
  }
  if (result.length === 0) return STANDARD_EDITABLE.map((id) => ({ id, name: id, group: "" }));
  return result;
}

/** 过滤掉 .moc3 里没有任何关键帧绑定（keyCounts === 0）的无效参数，避免点选后人物纹丝不动。 */
export function filterBoundEditableParams(
  params: EditableParam[],
  runtime?: { ids?: ArrayLike<string>; keyCounts?: ArrayLike<number> } | null,
): EditableParam[] {
  const ids = runtime?.ids;
  const keyCounts = runtime?.keyCounts;
  if (!ids || !keyCounts) return params;
  const count = Math.min(ids.length, keyCounts.length);
  if (count <= 0) return params;
  const bound = new Map<string, number>();
  for (let i = 0; i < count; i += 1) {
    const id = ids[i];
    if (typeof id === "string") bound.set(id, keyCounts[i] ?? 0);
  }
  const filtered = params.filter((param) => (bound.get(param.id) ?? 0) > 0);
  return filtered.length > 0 ? filtered : params;
}

/** 模型的全部参数，供动捕映射使用；这里保留物理与高级目标。 */
export function collectAllParams(cdi: unknown): EditableParam[] {
  const { params, groupName } = readCdi(cdi);
  const result: EditableParam[] = [];
  const seen = new Set<string>();
  for (const param of params) {
    const id = param.Id ?? "";
    if (!id || seen.has(id)) continue;
    if (/^Divider/i.test(id) || /^Paramshuiyin/i.test(id)) continue;
    seen.add(id);
    result.push({ id, name: param.Name ?? id, group: param.GroupId ? (groupName.get(param.GroupId) ?? "") : "" });
  }
  return result;
}

export function motionParamCategory(param: EditableParam): MotionParamCategory {
  const text = `${param.id} ${param.name} ${param.group}`;
  if (/大臂|小臂|手腕|手臂|手指|forearm|upperarm|wrist|hand/i.test(text)) return "arms";
  if (/盆骨|胯|双腿|腿部|\bhip|\bleg/i.test(text)) return "legs";
  if (/^ParamAngle[XYZ]$/.test(param.id) || /头部|\bAngle[XYZ]bs/i.test(text)) return "head";
  if (/眼|眉|嘴|脸|eye|brow|mouth|jaw|pupil/i.test(text)) return "face";
  if (/身体|胸腔|肩|呼吸|整体|BodyAngle|Shoulder|Breath|Position/i.test(text)) return "body";
  return "advanced";
}

export function motionParamLabel(param: EditableParam): string {
  return FRIENDLY_NAMES[param.id] ?? param.name ?? param.id;
}

export function describeMotionParam(param: EditableParam): string {
  if (PARAM_DESCRIPTIONS[param.id]) return PARAM_DESCRIPTIONS[param.id];
  const category = motionParamCategory(param);
  if (category === "arms") return `控制${motionParamLabel(param)}；先小幅度试播，确认方向和图层效果。`;
  if (category === "legs") return "控制盆骨或双腿联动，不代表模型具有独立左右腿骨骼。";
  if (category === "head") return "控制头部姿态；正负方向请以右侧实时预览为准。";
  if (category === "face") return "控制面部局部变化；直播时部分参数可能同时受口型或眨眼驱动。";
  if (category === "body") return "控制身体、肩膀或整体重心，适合与手臂和胯部动作配合。";
  return "模型作者自定义参数，效果取决于模型制作方式；建议先小幅度测试。";
}

const CATEGORY_META: Array<Omit<MotionParamGroup, "params">> = [
  { id: "head", label: "头部与视线", icon: "头", description: "转头、抬头低头、歪头与头部姿态" },
  { id: "face", label: "面部与表情", icon: "脸", description: "眼睛、眉毛、眼珠和嘴部变化" },
  { id: "body", label: "身体与肩膀", icon: "身", description: "胸腹、肩膀、呼吸和整体重心" },
  { id: "arms", label: "手臂与手腕", icon: "臂", description: "左右大臂、小臂和手腕；优先使用编辑器输入" },
  { id: "legs", label: "胯部与腿部", icon: "腿", description: "盆骨、摆胯与双腿联动，不等于独立腿骨" },
  { id: "advanced", label: "高级与自定义", icon: "调", description: "模型作者的辅助参数，建议小幅度测试" },
];

export function groupMotionParams(params: EditableParam[]): MotionParamGroup[] {
  return CATEGORY_META.map((meta) => ({
    ...meta,
    params: params.filter((param) => motionParamCategory(param) === meta.id),
  })).filter((group) => group.params.length > 0);
}

/** 已导出曲线中是否混入了明显不可编辑的物理参数。 */
export function findUneditableCurves(curves: Motion3Curve[]): string[] {
  return curves.map((curve) => curve.id).filter((id) => {
    if (STANDARD_EDITABLE.includes(id) || FRIENDLY_NAMES[id]) return false;
    return !/^(Param)?(Angle|BodyAngle|Breath|EyeBall|Mouth|Eye[LR]Open|Brow)/.test(id);
  });
}

export { PHYSICS_OUTPUTS, STANDARD_EDITABLE };
