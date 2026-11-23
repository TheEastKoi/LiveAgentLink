/**
 * 姿态特征计算的纯函数：从 Pose Landmarker 的 33 个关键点提取
 * 身体摆动、肩膀倾斜、大臂抬升、手肘弯曲等原始特征值。
 * 不依赖 MediaPipe 运行时，可独立单测。
 *
 * 约定：归一化图像坐标，x 向右、y 向下；visibility 低于阈值时调用方应跳过该帧。
 */

export interface PosePoint {
  x: number;
  y: number;
  visibility?: number;
}

/** BlazePose 33 关键点里用到的索引。 */
export const POSE = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
} as const;

/** 骨架预览的连接线（两两关键点索引），覆盖躯干与双臂。 */
export const SKELETON_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [POSE.leftShoulder, POSE.rightShoulder],
  [POSE.leftShoulder, POSE.leftHip],
  [POSE.rightShoulder, POSE.rightHip],
  [POSE.leftHip, POSE.rightHip],
  [POSE.leftShoulder, POSE.leftElbow],
  [POSE.leftElbow, POSE.leftWrist],
  [POSE.rightShoulder, POSE.rightElbow],
  [POSE.rightElbow, POSE.rightWrist],
];

const VISIBILITY_MIN = 0.5;

export function visible(point: PosePoint | undefined): point is PosePoint {
  return !!point && (point.visibility ?? 1) >= VISIBILITY_MIN;
}

/** 两点均可见才计算，否则返回 null（调用方沿用上一帧的值）。 */
function bothVisible(a: PosePoint | undefined, b: PosePoint | undefined): boolean {
  return visible(a) && visible(b);
}

/**
 * 大臂抬升角：肘相对肩的向量偏离「自然下垂」（图像下方）的角度，单位度。
 * 0 = 手臂下垂；向该侧抬到水平约 ±90；越过头顶可到 ±150。
 * 正/负号表示抬起方向，配合映射里的「反向」开关校准。
 */
export function armRaiseDeg(shoulder: PosePoint, elbow: PosePoint): number {
  const dx = elbow.x - shoulder.x;
  const dy = elbow.y - shoulder.y;
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/**
 * 手肘弯曲度：肩→肘 与 腕→肘 的夹角偏离 180°（完全伸直）的角度，单位度。
 * 0 = 伸直；曲肘约 30~140；三点共线且腕与肩重叠方向时接近 0。
 */
export function elbowBendDeg(
  shoulder: PosePoint | undefined,
  elbow: PosePoint | undefined,
  wrist: PosePoint | undefined,
): number | null {
  if (!visible(shoulder) || !visible(elbow) || !visible(wrist)) return null;
  const v1x = shoulder.x - elbow.x;
  const v1y = shoulder.y - elbow.y;
  const v2x = wrist.x - elbow.x;
  const v2y = wrist.y - elbow.y;
  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 < 1e-6 || len2 < 1e-6) return null;
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
  return 180 - (Math.acos(cos) * 180) / Math.PI;
}

/**
 * 肩膀倾斜角：左右肩连线的滚动角，单位度。
 * 0 = 双肩水平；正值 = 右肩更低（图像 y 向下）。
 */
export function shoulderTiltDeg(leftShoulder: PosePoint, rightShoulder: PosePoint): number {
  return (Math.atan2(rightShoulder.y - leftShoulder.y, rightShoulder.x - leftShoulder.x) * 180) / Math.PI;
}

/**
 * 身体左右摆动：双肩中点偏离画面中心的程度，归一化到 [-1, 1]。
 * 用肩宽做归一化，人物远近/分辨率变化时幅度基本稳定。
 */
export function bodySway(leftShoulder: PosePoint, rightShoulder: PosePoint): number {
  const mid = (leftShoulder.x + rightShoulder.x) / 2;
  const span = Math.abs(rightShoulder.x - leftShoulder.x);
  const sway = span < 1e-4 ? 0 : (mid - 0.5) / span;
  return Math.min(1, Math.max(-1, sway));
}

/** 按可见性提取单帧姿态特征；不可见的特征返回 null，由调用方沿用上一帧。 */
export function extractPoseFeatures(landmarks: PosePoint[]): Record<string, number | null> {
  const p = (index: number) => landmarks[index];
  const lsh = p(POSE.leftShoulder);
  const rsh = p(POSE.rightShoulder);

  const result: Record<string, number | null> = {
    bodyX: bothVisible(lsh, rsh) ? bodySway(lsh, rsh) : null,
    bodyZ: bothVisible(lsh, rsh) ? shoulderTiltDeg(lsh, rsh) : null,
    armL: bothVisible(lsh, p(POSE.leftElbow)) ? armRaiseDeg(lsh, p(POSE.leftElbow)) : null,
    armR: bothVisible(rsh, p(POSE.rightElbow)) ? armRaiseDeg(rsh, p(POSE.rightElbow)) : null,
    forearmL: elbowBendDeg(lsh, p(POSE.leftElbow), p(POSE.leftWrist)),
    forearmR: elbowBendDeg(rsh, p(POSE.rightElbow), p(POSE.rightWrist)),
  };
  return result;
}
