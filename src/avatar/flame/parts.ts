import type { AvatarLive2DModel } from "../live2d";
import type {
  FlameBodyGroupId,
  FlameEffectConfig,
  FlamePinPoint,
  Live2dPartInfo,
  ProjectedFlamePin,
} from "./types";

interface CubismIdLike {
  getString?: () => { s?: string } | string;
}

export interface CubismModelRuntime {
  getPartCount(): number;
  getPartId(partIndex: number): CubismIdLike;
  getPartParentPartIndices(): Int32Array | ArrayLike<number>;
  getDrawableCount(): number;
  getDrawableId(drawableIndex: number): CubismIdLike;
  getDrawableRenderOrders(): Int32Array | ArrayLike<number>;
  getDrawableParentPartIndex(drawableIndex: number): number;
  getDrawableVertexCount(drawableIndex: number): number;
  getDrawableVertexIndexCount(drawableIndex: number): number;
  getDrawableVertexPositions(drawableIndex: number): Float32Array;
  getDrawableVertexIndices(drawableIndex: number): Uint16Array;
  getDrawableOpacity(drawableIndex: number): number;
  getDrawableDynamicFlagIsVisible(drawableIndex: number): boolean;
  setOverrideColorForPartScreenColors?: (partIndex: number, value: boolean) => void;
  setPartScreenColorByRGBA?: (
    partIndex: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ) => void;
}

export function cubismIdToString(handle: CubismIdLike | string | null | undefined): string {
  if (!handle) return "";
  if (typeof handle === "string") return handle;
  const str = handle.getString?.();
  if (typeof str === "string") return str;
  if (str && typeof str.s === "string") return str.s;
  return "";
}

const GENERIC_CONTAINER_RE =
  /^(?:文件夹|组|图层组?|新建画布|Part\d*|ArtMesh.*|按键|表情|动作|\s|[-_0-9().()]+)+$/i;

const BODY_GROUP_RULES: Array<{ group: FlameBodyGroupId; pattern: RegExp }> = [
  {
    group: "eyes",
    pattern: /(眼|瞳|眉|睫|泪|eye|brow|lash|pupil|iris|まぶた|目)/i,
  },
  {
    group: "tail",
    pattern: /(尾|羽|翼|翅|角|环|tail|wing|horn|halo|ahoge|呆毛|发饰|蝴蝶结)/i,
  },
  {
    group: "hair",
    pattern: /(发|鬓|刘海|马尾|hair|bang|twintail|ponytail|kami|髪)/i,
  },
  {
    group: "arms",
    pattern: /(手|臂|肩|指|袖|腕|arm|hand|finger|sleeve|wrist|shoulder|腕|手)/i,
  },
  {
    group: "legs",
    pattern: /(腿|脚|足|鞋|袜|膝|leg|foot|feet|shoe|boot|sock|thigh|calf|足)/i,
  },
  {
    group: "head",
    pattern: /(头|脸|面|耳|嘴|口|鼻|腮|neck|head|face|ear|mouth|nose|cheek|頭|顔|耳|口)/i,
  },
  {
    group: "torso",
    pattern: /(身|胸|腰|腹|裙|衣|领|背|体|胴|torso|body|chest|waist|skirt|dress|shirt|cloth)/i,
  },
];

export function classifyPartGroup(name: string, id = ""): FlameBodyGroupId | null {
  const cleanName = name.trim();
  const cleanId = id.trim();
  for (const rule of BODY_GROUP_RULES) {
    if (cleanName && rule.pattern.test(cleanName)) return rule.group;
  }
  for (const rule of BODY_GROUP_RULES) {
    if (cleanId && rule.pattern.test(cleanId)) return rule.group;
  }
  return null;
}

export function isGenericPartLabel(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (/\.psd/i.test(trimmed)) return true;
  return GENERIC_CONTAINER_RE.test(trimmed);
}

export function projectPointWithMatrix(
  matrix: ArrayLike<number>,
  vx: number,
  vy: number,
): [number, number] {
  return [
    matrix[0] * vx + matrix[4] * vy + matrix[12],
    matrix[1] * vx + matrix[5] * vy + matrix[13],
  ];
}

export function barycentricInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): [number, number, number] | null {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const denom = v0x * v1y - v1x * v0y;
  if (Math.abs(denom) < 1e-8) return null;
  const inv = 1 / denom;
  const b1 = (v2x * v1y - v1x * v2y) * inv;
  const b2 = (v0x * v2y - v2x * v0y) * inv;
  const b0 = 1 - b1 - b2;
  if (b0 >= -1e-4 && b1 >= -1e-4 && b2 >= -1e-4) {
    return [b0, b1, b2];
  }
  return null;
}

function getCubismModel(model: AvatarLive2DModel | null | undefined): CubismModelRuntime | null {
  if (!model?.model) return null;
  return model.model as unknown as CubismModelRuntime;
}

/**
 * 从当前 Live2D 模型抽取可视化部位树（支持 cdi3.json 中文命名与父子继承分组）。
 */
export function extractLive2dParts(model: AvatarLive2DModel | null | undefined): Live2dPartInfo[] {
  const cubism = getCubismModel(model);
  if (!cubism || !model) return [];

  const partCount = cubism.getPartCount();
  if (partCount <= 0) return [];
  const parentIndices = cubism.getPartParentPartIndices();
  const ids: string[] = new Array(partCount);
  const rawNames: string[] = new Array(partCount);
  const directDrawables = new Int32Array(partCount);

  for (let i = 0; i < partCount; i += 1) {
    const id = cubismIdToString(cubism.getPartId(i)) || `Part#${i}`;
    ids[i] = id;
    rawNames[i] = (model.getPartName?.(id) || id).trim() || id;
  }

  const drawableCount = cubism.getDrawableCount();
  for (let d = 0; d < drawableCount; d += 1) {
    const pIdx = cubism.getDrawableParentPartIndex(d);
    if (pIdx >= 0 && pIdx < partCount) {
      directDrawables[pIdx] += 1;
    }
  }

  // 递归累加子部件 Drawable 数
  const totalDrawables = new Int32Array(directDrawables);
  const children: number[][] = Array.from({ length: partCount }, () => []);
  for (let i = 0; i < partCount; i += 1) {
    const p = parentIndices[i];
    if (p >= 0 && p < partCount && p !== i) {
      children[p].push(i);
    }
  }
  const visited = new Uint8Array(partCount);
  const dfsCount = (idx: number): number => {
    if (visited[idx]) return totalDrawables[idx];
    visited[idx] = 1;
    let sum = directDrawables[idx];
    for (const child of children[idx]) {
      sum += dfsCount(child);
    }
    totalDrawables[idx] = sum;
    return sum;
  };
  for (let i = 0; i < partCount; i += 1) dfsCount(i);

  // 为重名部件加后缀区分（例如多个「左眼」或「手臂→」）
  const visibleParts: Array<{
    index: number;
    id: string;
    name: string;
    parentId: string;
    drawableCount: number;
    group: FlameBodyGroupId | null;
  }> = [];

  for (let i = 0; i < partCount; i += 1) {
    if (totalDrawables[i] <= 0) continue;
    if (/\.psd/i.test(rawNames[i])) continue;
    // 跳过没有独立含义且有父级/纯工程占位目录（保留具体命名部位或叶子部件）
    if (directDrawables[i] === 0 && isGenericPartLabel(rawNames[i])) continue;

    // 继承祖先分类
    let group = classifyPartGroup(rawNames[i], ids[i]);
    let cursor = parentIndices[i];
    let guard = 0;
    while (!group && cursor >= 0 && cursor < partCount && guard < 16) {
      group = classifyPartGroup(rawNames[cursor], ids[cursor]);
      cursor = parentIndices[cursor];
      guard += 1;
    }

    const parentIdx = parentIndices[i];
    const parentId = parentIdx >= 0 && parentIdx < partCount ? ids[parentIdx] : "";
    visibleParts.push({
      index: i,
      id: ids[i],
      name: rawNames[i],
      parentId,
      drawableCount: totalDrawables[i],
      group,
    });
  }

  const nameCounts = new Map<string, number>();
  for (const part of visibleParts) {
    nameCounts.set(part.name, (nameCounts.get(part.name) ?? 0) + 1);
  }
  const seenCounts = new Map<string, number>();

  return visibleParts.map((part) => {
    const total = nameCounts.get(part.name) ?? 1;
    let displayLabel = part.name;
    if (total > 1) {
      const seq = (seenCounts.get(part.name) ?? 0) + 1;
      seenCounts.set(part.name, seq);
      displayLabel = `${part.name} #${seq}`;
    }
    return {
      id: part.id,
      name: part.name,
      displayLabel,
      parentId: part.parentId,
      drawableCount: part.drawableCount,
      group: part.group,
    };
  });
}

/**
 * 解析当前配置选中的 Drawable 与 Part 索引集合（支持父部件向子孙级联与未标注模型的空间高度兜底）。
 */
export function resolveSelectedDrawables(
  model: AvatarLive2DModel | null | undefined,
  config: FlameEffectConfig,
): { drawableIndices: number[]; partIndices: number[] } {
  const cubism = getCubismModel(model);
  if (!cubism || !model) return { drawableIndices: [], partIndices: [] };
  if (config.bodyGroups.length === 0 && config.partIds.length === 0) {
    return { drawableIndices: [], partIndices: [] };
  }

  const partCount = cubism.getPartCount();
  const parentIndices = cubism.getPartParentPartIndices();
  const partIndexById = new Map<string, number>();
  const partGroupByIdx: Array<FlameBodyGroupId | null> = new Array(partCount).fill(null);

  for (let i = 0; i < partCount; i += 1) {
    const id = cubismIdToString(cubism.getPartId(i));
    if (id) partIndexById.set(id, i);
    const name = (model.getPartName?.(id) || id).trim();
    partGroupByIdx[i] = classifyPartGroup(name, id);
  }

  const selectedPartSet = new Set<number>();
  for (const id of config.partIds) {
    const idx = partIndexById.get(id);
    if (idx !== undefined) selectedPartSet.add(idx);
  }

  const wantedGroups = new Set<FlameBodyGroupId>(config.bodyGroups);
  const matchedGroups = new Set<FlameBodyGroupId>();
  if (wantedGroups.size > 0) {
    for (let i = 0; i < partCount; i += 1) {
      const g = partGroupByIdx[i];
      if (g && wantedGroups.has(g)) {
        selectedPartSet.add(i);
        matchedGroups.add(g);
      }
    }
  }

  // 把选中父部件的子孙部件全部纳入（例如选中「头」会自动覆盖脸、发饰、五官）
  const partMatched = (pIdx: number): boolean => {
    let cursor = pIdx;
    let guard = 0;
    while (cursor >= 0 && cursor < partCount && guard < 24) {
      if (selectedPartSet.has(cursor)) return true;
      cursor = parentIndices[cursor];
      guard += 1;
    }
    return false;
  };

  const expandedParts = new Set<number>();
  for (let i = 0; i < partCount; i += 1) {
    if (partMatched(i)) expandedParts.add(i);
  }

  const drawableCount = cubism.getDrawableCount();
  const selectedDrawables = new Set<number>();
  for (let d = 0; d < drawableCount; d += 1) {
    const pIdx = cubism.getDrawableParentPartIndex(d);
    if (pIdx >= 0 && expandedParts.has(pIdx)) {
      selectedDrawables.add(d);
    }
  }

  // 对英文/纯编号等未命名模型，若用户勾选的身体分组未命中任何关键词，按画布垂直区间空间兜底
  const unmatchedGroups = Array.from(wantedGroups).filter((g) => !matchedGroups.has(g));
  if (unmatchedGroups.length > 0 && model.projection) {
    const m = model.projection.getArray();
    const centroidsY = new Float32Array(drawableCount).fill(NaN);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let d = 0; d < drawableCount; d += 1) {
      if (!cubism.getDrawableDynamicFlagIsVisible(d) || cubism.getDrawableOpacity(d) < 0.05) {
        continue;
      }
      const vCount = cubism.getDrawableVertexCount(d);
      if (vCount <= 0) continue;
      const verts = cubism.getDrawableVertexPositions(d);
      let sumY = 0;
      const step = Math.max(1, Math.floor(vCount / 16));
      let samples = 0;
      for (let v = 0; v < vCount; v += step) {
        const [, py] = projectPointWithMatrix(m, verts[v * 2], verts[v * 2 + 1]);
        sumY += py;
        samples += 1;
      }
      if (samples > 0) {
        const cy = sumY / samples;
        centroidsY[d] = cy;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
      }
    }
    const span = maxY - minY;
    if (span > 0.05) {
      for (let d = 0; d < drawableCount; d += 1) {
        const cy = centroidsY[d];
        if (!Number.isFinite(cy)) continue;
        const fromTop = (maxY - cy) / span; // 0 = 头顶，1 = 脚底
        for (const group of unmatchedGroups) {
          if (
            ((group === "head" || group === "hair" || group === "eyes") && fromTop <= 0.34) ||
            ((group === "torso" || group === "arms" || group === "tail") &&
              fromTop >= 0.25 &&
              fromTop <= 0.72) ||
            (group === "legs" && fromTop >= 0.62)
          ) {
            selectedDrawables.add(d);
          }
        }
      }
    }
  }

  return {
    drawableIndices: Array.from(selectedDrawables),
    partIndices: Array.from(expandedParts),
  };
}

function resolveHumanPartLabel(model: AvatarLive2DModel, cubism: CubismModelRuntime, partIdx: number): string {
  const partCount = cubism.getPartCount();
  const parents = cubism.getPartParentPartIndices();
  let cursor = partIdx;
  let guard = 0;
  let fallback = "";
  while (cursor >= 0 && cursor < partCount && guard < 16) {
    const id = cubismIdToString(cubism.getPartId(cursor));
    const name = (model.getPartName?.(id) || id).trim();
    if (!fallback && name) fallback = name;
    if (name && !isGenericPartLabel(name)) return name;
    cursor = parents[cursor];
    guard += 1;
  }
  return fallback || "角色部位";
}

/**
 * 在舞台归一化坐标 (normX, normY ∈ [0,1]) 下命中 Live2D 最上层可见 ArtMesh 三角形重心坐标，
 * 找不到精确三角形时回落吸附到最近可见顶点。
 */
export function pickFlamePinAtCanvasPoint(
  model: AvatarLive2DModel | null | undefined,
  normX: number,
  normY: number,
): Omit<FlamePinPoint, "id" | "scale" | "depth"> | null {
  const cubism = getCubismModel(model);
  if (!cubism || !model?.projection) return null;

  const ndcX = normX * 2 - 1;
  const ndcY = 1 - normY * 2;
  const m = model.projection.getArray();
  const drawableCount = cubism.getDrawableCount();
  if (drawableCount <= 0) return null;
  const renderOrders = cubism.getDrawableRenderOrders();

  const sortedDrawables = Array.from({ length: drawableCount }, (_, i) => i).sort(
    (a, b) => renderOrders[b] - renderOrders[a],
  );

  let bestVertexDistSq = 0.08 * 0.08;
  let nearestFallback: Omit<FlamePinPoint, "id" | "scale" | "depth"> | null = null;

  for (const d of sortedDrawables) {
    if (!cubism.getDrawableDynamicFlagIsVisible(d) || cubism.getDrawableOpacity(d) < 0.05) {
      continue;
    }
    const vCount = cubism.getDrawableVertexCount(d);
    const iCount = cubism.getDrawableVertexIndexCount(d);
    if (vCount <= 0) continue;

    const verts = cubism.getDrawableVertexPositions(d);
    const indices = cubism.getDrawableVertexIndices(d);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const projectedX = new Float32Array(vCount);
    const projectedY = new Float32Array(vCount);

    for (let v = 0; v < vCount; v += 1) {
      const [px, py] = projectPointWithMatrix(m, verts[v * 2], verts[v * 2 + 1]);
      projectedX[v] = px;
      projectedY[v] = py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;

      const dx = px - ndcX;
      const dy = py - ndcY;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestVertexDistSq) {
        bestVertexDistSq = dSq;
        const drawableId = cubismIdToString(cubism.getDrawableId(d));
        const label = resolveHumanPartLabel(model, cubism, cubism.getDrawableParentPartIndex(d));
        nearestFallback = {
          label,
          drawableId,
          triangle: [v, v, v],
          barycentric: [1, 0, 0],
          fallbackX: Math.min(1, Math.max(0, normX)),
          fallbackY: Math.min(1, Math.max(0, normY)),
        };
      }
    }

    if (ndcX < minX || ndcX > maxX || ndcY < minY || ndcY > maxY) continue;

    for (let t = 0; t + 2 < iCount; t += 3) {
      const i0 = indices[t];
      const i1 = indices[t + 1];
      const i2 = indices[t + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const bary = barycentricInTriangle(
        ndcX,
        ndcY,
        projectedX[i0],
        projectedY[i0],
        projectedX[i1],
        projectedY[i1],
        projectedX[i2],
        projectedY[i2],
      );
      if (bary) {
        const drawableId = cubismIdToString(cubism.getDrawableId(d));
        const label = resolveHumanPartLabel(model, cubism, cubism.getDrawableParentPartIndex(d));
        return {
          label,
          drawableId,
          triangle: [i0, i1, i2],
          barycentric: bary,
          fallbackX: Math.min(1, Math.max(0, normX)),
          fallbackY: Math.min(1, Math.max(0, normY)),
        };
      }
    }
  }

  return nearestFallback;
}

export function buildDrawableIndexMap(
  model: AvatarLive2DModel | null | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  const cubism = getCubismModel(model);
  if (!cubism) return map;
  const count = cubism.getDrawableCount();
  for (let i = 0; i < count; i += 1) {
    const id = cubismIdToString(cubism.getDrawableId(i));
    if (id) map.set(id, i);
  }
  return map;
}

/**
 * 将挂点的本地三角重心坐标通过实时形变顶点与 projection 矩阵投影到舞台归一化坐标 [0,1]x[0,1]。
 */
export function projectFlamePin(
  model: AvatarLive2DModel | null | undefined,
  pin: FlamePinPoint,
  drawableIndexMap?: Map<string, number>,
): ProjectedFlamePin {
  const cubism = getCubismModel(model);
  if (!cubism || !model?.projection) {
    return {
      id: pin.id,
      label: pin.label,
      x: pin.fallbackX,
      y: pin.fallbackY,
      visible: true,
      scaleFactor: 1,
    };
  }
  const dIdx = drawableIndexMap?.get(pin.drawableId);
  if (dIdx === undefined) {
    return {
      id: pin.id,
      label: pin.label,
      x: pin.fallbackX,
      y: pin.fallbackY,
      visible: false,
      scaleFactor: 1,
    };
  }

  const visible =
    cubism.getDrawableDynamicFlagIsVisible(dIdx) && cubism.getDrawableOpacity(dIdx) >= 0.05;
  const vCount = cubism.getDrawableVertexCount(dIdx);
  const [i0, i1, i2] = pin.triangle;
  if (i0 >= vCount || i1 >= vCount || i2 >= vCount) {
    return {
      id: pin.id,
      label: pin.label,
      x: pin.fallbackX,
      y: pin.fallbackY,
      visible: false,
      scaleFactor: 1,
    };
  }

  const verts = cubism.getDrawableVertexPositions(dIdx);
  const [b0, b1, b2] = pin.barycentric;
  const lx = verts[i0 * 2] * b0 + verts[i1 * 2] * b1 + verts[i2 * 2] * b2;
  const ly = verts[i0 * 2 + 1] * b0 + verts[i1 * 2 + 1] * b1 + verts[i2 * 2 + 1] * b2;
  const m = model.projection.getArray();
  const [ndcX, ndcY] = projectPointWithMatrix(m, lx, ly);
  const scaleFactor = Math.min(2.5, Math.max(0.35, Math.hypot(m[0], m[1]) * 0.5));

  return {
    id: pin.id,
    label: pin.label,
    x: (ndcX + 1) * 0.5,
    y: (1 - ndcY) * 0.5,
    visible,
    scaleFactor,
  };
}
