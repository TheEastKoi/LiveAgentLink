export interface GazeFollowConfig {
  mode: "global" | "window";
  eyeStrength: number;
  headFollow: boolean;
  headStrength: number;
  earFollow: boolean;
  invertX: boolean;
}

function num(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function normalizeGazeFollowConfig(
  raw: Record<string, unknown> | undefined,
): GazeFollowConfig {
  const cfg = raw && typeof raw === "object" ? raw : {};
  return {
    mode: cfg.mode === "window" ? "window" : "global",
    eyeStrength: num(cfg.eyeStrength, 0.2, 1.5, 1),
    headFollow: cfg.headFollow !== false,
    headStrength: num(cfg.headStrength, 0, 1, 0.45),
    earFollow: cfg.earFollow !== false,
    invertX: cfg.invertX === true,
  };
}

/**
 * 根据鼠标坐标与角色眼部参考原点，计算归一化的眼珠/随动目标 (-1~1)。
 * 屏幕坐标系 Y 向下为正，Live2D GazeY 向上为正，这里自动翻转 Y 轴。
 */
export function computeGazeTarget(
  cursorX: number,
  cursorY: number,
  originX: number,
  originY: number,
  radiusPx: number,
  invertX = false,
): { x: number; y: number } {
  const radius = Math.max(40, Number.isFinite(radiusPx) ? radiusPx : 200);
  const rawDx = ((cursorX - originX) / radius) * (invertX ? -1 : 1);
  const rawDy = (originY - cursorY) / radius;
  const clamp = (value: number) => Math.max(-1, Math.min(1, value));
  return {
    x: clamp(Math.tanh(rawDx * 1.15)),
    y: clamp(Math.tanh(rawDy * 1.15)),
  };
}
