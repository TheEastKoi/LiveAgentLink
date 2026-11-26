// Live2D motion3.json 的纯逻辑编解码。
// 被动作编排面板与 tools/live2d-motion CLI 共用，不依赖 DOM / Tauri。
//
// Segments 编码规则（与 CubismFramework 的 CubismMotionJson.hasConsistency 对齐）：
//   [t0, v0, segType, ...]
//   前两个数是首帧的时间与数值，之后每段以类型开头：
//     0 Linear        → [0, t, v]
//     1 Bezier        → [1, c1t, c1v, c2t, c2v, t, v]
//     2 Stepped       → [2, t, v]
//     3 InverseStepped→ [3, t, v]
//   时间 t 使用秒，通常范围为 0..Meta.Duration；编辑器时间轴才归一化到 0..1。
// Meta 的三个计数必须与段内容一致，否则 Cubism 解析会拒绝：
//   TotalPointCount = CurveCount + 3 × 贝塞尔段数 + 1 × 其余段数

export const MOTION3_VERSION = 3;

export type Motion3SegmentKind = "linear" | "bezier" | "stepped" | "inverseStepped";

const SEGMENT_TYPE: Record<Motion3SegmentKind, number> = {
  linear: 0,
  bezier: 1,
  stepped: 2,
  inverseStepped: 3,
};

export interface Motion3Curve {
  target: string;
  id: string;
  fadeInTime?: number;
  fadeOutTime?: number;
  segments: number[];
}

export interface Motion3Meta {
  duration: number;
  fps: number;
  loop: boolean;
  areBeziersRestricted: boolean;
  curveCount: number;
  totalSegmentCount: number;
  totalPointCount: number;
  userDataCount: number;
  totalUserDataSize: number;
}

export interface Motion3Document {
  version: number;
  meta: Motion3Meta;
  curves: Motion3Curve[];
}

export interface Motion3Keyframe {
  /** 秒，与 motion3.json Segments 的时间单位一致。 */
  t: number;
  value: number;
}

export interface Motion3Counts {
  segments: number;
  points: number;
}

/** 按段内容统计段数与点数。段数组非法时抛错，便于导入时提示。 */
export function countSegments(segments: number[]): Motion3Counts {
  if (!Array.isArray(segments) || segments.length < 2) {
    return { segments: 0, points: 0 };
  }
  let points = 1;
  let count = 0;
  let position = 2;
  while (position < segments.length) {
    const type = segments[position];
    if (type === SEGMENT_TYPE.bezier) {
      points += 3;
      position += 7;
    } else if (
      type === SEGMENT_TYPE.linear ||
      type === SEGMENT_TYPE.stepped ||
      type === SEGMENT_TYPE.inverseStepped
    ) {
      points += 1;
      position += 3;
    } else {
      throw new Error(`Segments 中存在非法的段类型 ${type}（位置 ${position}）`);
    }
    count += 1;
  }
  if (position !== segments.length) {
    throw new Error("Segments 在段中间被截断");
  }
  return { segments: count, points };
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function requireNumbers(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length < 2) {
    throw new Error(`${label} 的 Segments 缺失或过短`);
  }
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) {
      throw new Error(`${label} 的 Segments 含非数字`);
    }
    out.push(item);
  }
  return out;
}

/** 解析并校验 motion3.json（接受已 JSON.parse 的对象）。 */
export function parseMotion3(raw: unknown): Motion3Document {
  if (!raw || typeof raw !== "object") {
    throw new Error("motion3.json 根节点不是对象");
  }
  const root = raw as Record<string, unknown>;
  const metaRaw = (root.Meta ?? {}) as Record<string, unknown>;
  const curvesRaw = root.Curves;
  if (!Array.isArray(curvesRaw)) {
    throw new Error("motion3.json 缺少 Curves 数组");
  }
  const curves: Motion3Curve[] = curvesRaw.map((entry, index) => {
    const curve = (entry ?? {}) as Record<string, unknown>;
    const id = typeof curve.Id === "string" ? curve.Id : "";
    if (!id) {
      throw new Error(`第 ${index + 1} 条曲线缺少 Id`);
    }
    return {
      target: typeof curve.Target === "string" ? curve.Target : "Parameter",
      id,
      fadeInTime: typeof curve.FadeInTime === "number" ? curve.FadeInTime : undefined,
      fadeOutTime: typeof curve.FadeOutTime === "number" ? curve.FadeOutTime : undefined,
      segments: requireNumbers(curve.Segments, id),
    };
  });

  const computed = curves.reduce(
    (acc, curve) => {
      const counts = countSegments(curve.segments);
      acc.segments += counts.segments;
      acc.points += counts.points;
      return acc;
    },
    { segments: 0, points: 0 },
  );

  const meta: Motion3Meta = {
    duration: Math.max(0, num(metaRaw.Duration, 0)),
    fps: Math.max(1, num(metaRaw.Fps, 30)),
    loop: metaRaw.Loop === true,
    areBeziersRestricted: metaRaw.AreBeziersRestricted === true,
    curveCount: curves.length,
    totalSegmentCount: computed.segments,
    totalPointCount: computed.points,
    userDataCount: Math.max(0, num(metaRaw.UserDataCount, 0)),
    totalUserDataSize: Math.max(0, num(metaRaw.TotalUserDataSize, 0)),
  };

  const declaredSegments = metaRaw.TotalSegmentCount;
  const declaredPoints = metaRaw.TotalPointCount;
  if (typeof declaredSegments === "number" && declaredSegments !== meta.totalSegmentCount) {
    throw new Error(
      `TotalSegmentCount 不一致：文件写 ${declaredSegments}，实际 ${meta.totalSegmentCount}`,
    );
  }
  if (typeof declaredPoints === "number" && declaredPoints !== meta.totalPointCount) {
    throw new Error(`TotalPointCount 不一致：文件写 ${declaredPoints}，实际 ${meta.totalPointCount}`);
  }

  return {
    version: num(root.Version, MOTION3_VERSION),
    meta,
    curves,
  };
}

/** 生成可直接写盘的 motion3.json 对象；三个计数由段内容重新计算。 */
export function serializeMotion3(document: Motion3Document): Record<string, unknown> {
  const curves = document.curves.map((curve) => {
    const counts = countSegments(curve.segments);
    if (counts.segments === 0) {
      throw new Error(`曲线 ${curve.id} 没有关键帧`);
    }
    const entry: Record<string, unknown> = {
      Target: curve.target || "Parameter",
      Id: curve.id,
      Segments: curve.segments.map((value) => Number(value.toFixed(6))),
    };
    if (typeof curve.fadeInTime === "number") {
      entry.FadeInTime = Number(curve.fadeInTime.toFixed(6));
    }
    if (typeof curve.fadeOutTime === "number") {
      entry.FadeOutTime = Number(curve.fadeOutTime.toFixed(6));
    }
    return entry;
  });
  const computed = document.curves.reduce(
    (acc, curve) => {
      const counts = countSegments(curve.segments);
      acc.segments += counts.segments;
      acc.points += counts.points;
      return acc;
    },
    { segments: 0, points: 0 },
  );
  return {
    Version: MOTION3_VERSION,
    Meta: {
      Duration: Number(Math.max(0, document.meta.duration).toFixed(3)),
      Fps: Math.max(1, Math.round(document.meta.fps)),
      Loop: document.meta.loop === true,
      AreBeziersRestricted: document.meta.areBeziersRestricted === true,
      UserDataCount: document.meta.userDataCount ?? 0,
      TotalUserDataSize: document.meta.totalUserDataSize ?? 0,
      CurveCount: curves.length,
      TotalSegmentCount: computed.segments,
      TotalPointCount: computed.points,
    },
    Curves: curves,
  };
}

/** 把关键帧（秒）编码成 Segments。贝塞尔用 1/3、2/3 处的水平切线近似。 */
export function keyframesToSegments(
  keyframes: Motion3Keyframe[],
  kind: Motion3SegmentKind = "linear",
): number[] {
  if (keyframes.length === 0) {
    return [];
  }
  const sorted = [...keyframes]
    .map((frame) => ({ t: Math.max(0, frame.t), value: frame.value }))
    .sort((a, b) => a.t - b.t);
  const first = sorted[0];
  const segments: number[] = [first.t, first.value];
  for (let index = 1; index < sorted.length; index += 1) {
    const prev = sorted[index - 1];
    const next = sorted[index];
    if (Math.abs(next.t - prev.t) < 1e-6) {
      // 同一时间只保留后一帧，避免零长度段
      segments[segments.length - 1] = next.value;
      continue;
    }
    if (kind === "bezier") {
      const third = (next.t - prev.t) / 3;
      segments.push(
        SEGMENT_TYPE.bezier,
        prev.t + third,
        prev.value,
        next.t - third,
        next.value,
        next.t,
        next.value,
      );
    } else {
      segments.push(SEGMENT_TYPE[kind], next.t, next.value);
    }
  }
  return segments;
}

/** 从 Segments 还原关键帧（贝塞尔只取终点，控制点用于回放前的可视化可另取）。 */
export function segmentsToKeyframes(segments: number[]): Motion3Keyframe[] {
  if (segments.length < 2) {
    return [];
  }
  const frames: Motion3Keyframe[] = [{ t: segments[0], value: segments[1] }];
  let position = 2;
  while (position < segments.length) {
    const type = segments[position];
    if (type === SEGMENT_TYPE.bezier) {
      frames.push({ t: segments[position + 5], value: segments[position + 6] });
      position += 7;
    } else {
      frames.push({ t: segments[position + 1], value: segments[position + 2] });
      position += 3;
    }
  }
  return frames;
}

/** 关键帧时间戳（毫秒）转归一化时间，便于时间轴用毫秒编辑。 */
export function msToNormalized(ms: number, durationMs: number): number {
  if (!Number.isFinite(ms) || durationMs <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, ms / durationMs));
}

/** 采样某条曲线在秒时间 t 处的值（线性/贝塞尔/阶跃），超出范围取端点。 */
export function sampleCurve(curve: Motion3Curve, t: number): number {
  const segments = curve.segments;
  if (segments.length < 2) {
    return 0;
  }
  const time = Math.max(0, t);
  let currentT = segments[0];
  let currentV = segments[1];
  if (time <= currentT) {
    return currentV;
  }
  let position = 2;
  while (position < segments.length) {
    const type = segments[position];
    if (type === SEGMENT_TYPE.bezier) {
      const c1t = segments[position + 1];
      const c1v = segments[position + 2];
      const c2t = segments[position + 3];
      const c2v = segments[position + 4];
      const endT = segments[position + 5];
      const endV = segments[position + 6];
      if (time <= endT) {
        const ratio = solveBezierTime(currentT, c1t, c2t, endT, time);
        return bezierValue(currentV, c1v, c2v, endV, ratio);
      }
      currentT = endT;
      currentV = endV;
      position += 7;
    } else {
      const endT = segments[position + 1];
      const endV = segments[position + 2];
      if (time <= endT) {
        if (type === SEGMENT_TYPE.stepped) {
          return currentV;
        }
        const span = endT - currentT;
        const ratio = span <= 0 ? 1 : (time - currentT) / span;
        if (type === SEGMENT_TYPE.inverseStepped) {
          return ratio >= 1 ? endV : currentV;
        }
        return currentV + (endV - currentV) * ratio;
      }
      currentT = endT;
      currentV = endV;
      position += 3;
    }
  }
  return currentV;
}

function bezierValue(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const inverse = 1 - t;
  return (
    inverse * inverse * inverse * p0 +
    3 * inverse * inverse * t * p1 +
    3 * inverse * t * t * p2 +
    t * t * t * p3
  );
}

/** 贝塞尔横轴求参数：x(u) 单调时用二分法解出 u。 */
function solveBezierTime(t0: number, c1: number, c2: number, t1: number, target: number): number {
  let low = 0;
  let high = 1;
  for (let index = 0; index < 24; index += 1) {
    const mid = (low + high) / 2;
    if (bezierValue(t0, c1, c2, t1, mid) < target) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return (low + high) / 2;
}

