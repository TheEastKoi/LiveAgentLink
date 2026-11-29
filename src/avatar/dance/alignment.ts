import type {
  DanceAnchorBox,
  DanceCalibration,
  DanceChromaConfig,
  DanceKeyMode,
} from "./types";

export interface DancePlacementRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DanceFlameSource {
  element: HTMLCanvasElement | HTMLVideoElement;
  rect: DancePlacementRect;
}

export interface MeasuredCharacterBounds {
  found: boolean;
  centerX: number;
  footY: number;
  headY: number;
  charHeight: number;
}

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [0, 255, 0];
}

export function rgbToCbCr(r: number, g: number, b: number): [number, number] {
  const cb = (-0.168736 * r - 0.331264 * g + 0.5 * b) / 255 + 0.5;
  const cr = (0.5 * r - 0.418688 * g - 0.081312 * b) / 255 + 0.5;
  return [cb, cr];
}

/**
 * 判断像素是否属于背景幕布：与 ChromaVideoRenderer 的片元着色器共用同一色度判定，
 * 彩色幕布（绿幕/蓝幕）按 YCbCr 色度平面距离，中性纯色背景（白/灰/黑）回落 RGB 距离。
 */
export function isChromaKeyPixel(
  r: number,
  g: number,
  b: number,
  chroma: DanceChromaConfig,
): boolean {
  const [kr, kg, kb] = parseHexRgb(chroma.color);
  const [keyCb, keyCr] = rgbToCbCr(kr, kg, kb);
  const keySat = Math.hypot(keyCb - 0.5, keyCr - 0.5);
  if (keySat >= 0.06) {
    const [cb, cr] = rgbToCbCr(r, g, b);
    const dist = Math.hypot(cb - keyCb, cr - keyCr);
    return dist <= chroma.similarity + chroma.smoothness * 0.45;
  }
  const rgbDist = Math.hypot((r - kr) / 255, (g - kg) / 255, (b - kb) / 255) / Math.sqrt(3);
  return rgbDist <= chroma.similarity + chroma.smoothness * 0.45;
}

/**
 * 基于人物躯干上段（头肩胸）与脚底区间的水平中点中位数计算人体中轴线，
 * 避免鲸鱼尾/披风/侧边道具拉偏中心。
 */
export function computeBodyCenterX(
  rowMinX: Int32Array,
  rowMaxX: Int32Array,
  minY: number,
  maxY: number,
  fallbackMidX: number,
): number {
  const spanY = maxY - minY + 1;
  if (spanY <= 0) return fallbackMidX;
  const headTop = minY + Math.floor(spanY * 0.04);
  const torsoBottom = minY + Math.floor(spanY * 0.36);
  const footTop = maxY - Math.floor(spanY * 0.12);
  const mids: number[] = [];

  for (let y = minY; y <= maxY; y += 1) {
    if (rowMaxX[y] < rowMinX[y]) continue;
    if ((y >= headTop && y <= torsoBottom) || y >= footTop) {
      mids.push((rowMinX[y] + rowMaxX[y] + 1) * 0.5);
    }
  }
  if (!mids.length) {
    for (let y = minY; y <= maxY; y += 1) {
      if (rowMaxX[y] >= rowMinX[y]) {
        mids.push((rowMinX[y] + rowMaxX[y] + 1) * 0.5);
      }
    }
  }
  if (!mids.length) return fallbackMidX;
  mids.sort((a, b) => a - b);
  return mids[Math.floor(mids.length / 2)];
}

/**
 * 从 RGBA 像素缓冲区测量角色有效包围盒（人物水平中轴、脚底纵坐标、站立高度占比）。
 * 行/列覆盖阈值可自动忽略 AI 视频边角 1~2px 噪点与压缩杂边。
 */
export function measureCharacterBoundsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  keyMode: DanceKeyMode,
  chroma: DanceChromaConfig,
): MeasuredCharacterBounds {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { found: false, centerX: 0.5, footY: 0.9, headY: 0.15, charHeight: 0.75 };
  }

  const rowCounts = new Uint32Array(height);
  const colCounts = new Uint32Array(width);
  const rowMinX = new Int32Array(height).fill(width);
  const rowMaxX = new Int32Array(height).fill(-1);

  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowBase + x * 4;
      const a = rgba[idx + 3];
      if (a < 28) continue;
      if (keyMode === "chroma" && isChromaKeyPixel(rgba[idx], rgba[idx + 1], rgba[idx + 2], chroma)) {
        continue;
      }
      rowCounts[y] += 1;
      colCounts[x] += 1;
      if (x < rowMinX[y]) rowMinX[y] = x;
      if (x > rowMaxX[y]) rowMaxX[y] = x;
    }
  }

  const rowThreshold = Math.max(2, Math.floor(width * 0.012));
  const colThreshold = Math.max(2, Math.floor(height * 0.012));

  let minY = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    if (rowCounts[y] >= rowThreshold) {
      if (minY < 0) minY = y;
      maxY = y;
    }
  }

  let minX = -1;
  let maxX = -1;
  for (let x = 0; x < width; x += 1) {
    if (colCounts[x] >= colThreshold) {
      if (minX < 0) minX = x;
      maxX = x;
    }
  }

  if (minY < 0 || maxY <= minY || minX < 0 || maxX <= minX) {
    return { found: false, centerX: 0.5, footY: 0.9, headY: 0.15, charHeight: 0.75 };
  }

  const headY = minY / height;
  const footY = (maxY + 1) / height;
  const charHeight = Math.min(1, Math.max(0.08, footY - headY));
  const bodyCenter = computeBodyCenterX(rowMinX, rowMaxX, minY, maxY, (minX + maxX + 1) * 0.5);
  const centerX = Math.min(0.95, Math.max(0.05, bodyCenter / width));

  return { found: true, centerX, footY, headY, charHeight };
}

/**
 * 比例无关的无缝对齐映射：
 * 无论舞台当前是 16:9 / 9:16 / 1:1 / 自定义，也无论舞蹈视频是 9:16 / 3:4 / 1:1，
 * 始终以当前舞台 Live2D 角色的「脚底中心点 + 真实像素身高」为锚点反推视频框。
 */
export function computeDancePlacement(
  anchor: DanceAnchorBox,
  videoSize: { width: number; height: number },
  calibration: DanceCalibration,
): DancePlacementRect {
  const safeAnchorHeight = Math.max(10, anchor.height);
  const safeCharHeight = Math.max(0.08, calibration.charHeight);
  const safeAspect =
    videoSize.width > 0 && videoSize.height > 0 ? videoSize.width / videoSize.height : 9 / 16;

  const height = (safeAnchorHeight / safeCharHeight) * calibration.fineScale;
  const width = height * safeAspect;
  const targetX = anchor.centerX + calibration.offsetX * safeAnchorHeight;
  const targetFootY = anchor.footY + calibration.offsetY * safeAnchorHeight;

  return {
    left: targetX - calibration.centerX * width,
    top: targetFootY - calibration.footY * height,
    width,
    height,
  };
}

let probeCanvas: HTMLCanvasElement | null = null;
let probeCtx: CanvasRenderingContext2D | null = null;

function getProbeSurface(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  if (!probeCanvas) {
    probeCanvas = document.createElement("canvas");
    probeCanvas.width = 160;
    probeCanvas.height = 160;
    probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
  }
  return probeCtx ? { canvas: probeCanvas, ctx: probeCtx } : null;
}

const ALPHA_ONLY_CHROMA: DanceChromaConfig = {
  color: "#00ff00",
  similarity: 0.2,
  smoothness: 0.08,
  spill: 0.5,
};

/** 从 Live2D WebGL 画布测量此刻舞台人物真实的脚底中心与像素身高（CSS 像素）。 */
export function measureLive2dAnchorFromCanvas(
  sourceCanvas: HTMLCanvasElement | null | undefined,
  hostWidth: number,
  hostHeight: number,
  fallback: DanceAnchorBox,
): DanceAnchorBox {
  if (!sourceCanvas || hostWidth <= 0 || hostHeight <= 0) return fallback;
  const surface = getProbeSurface();
  if (!surface) return fallback;
  const { canvas, ctx } = surface;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  try {
    ctx.drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height);
  } catch {
    return fallback;
  }
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const measured = measureCharacterBoundsFromRgba(
    data,
    canvas.width,
    canvas.height,
    "alpha",
    ALPHA_ONLY_CHROMA,
  );
  if (!measured.found) return fallback;
  return {
    centerX: measured.centerX * hostWidth,
    footY: measured.footY * hostHeight,
    height: Math.max(24, measured.charHeight * hostHeight),
  };
}

export interface ReferencePoseOptions {
  width: number;
  height: number;
  bgColor: string;
  headMargin?: number;
  footMargin?: number;
  sideMargin?: number;
  /** 手动微调水平偏移（占输出宽度比例） */
  offsetX?: number;
  /** 手动微调垂直偏移（占输出高度比例） */
  offsetY?: number;
  /** 手动微调缩放倍率（默认 1） */
  scale?: number;
}

export interface ReferencePoseResult {
  dataUrl: string;
  centerX: number;
  footY: number;
  charHeight: number;
}

/**
 * 渲染标准舞蹈底图 PNG 并返回角色在底图中的精确归一化坐标：
 * 以人体头肩胸脚中轴为对称中心定位（不让鲸鱼尾/单侧装饰把整个人拉偏），
 * 同时保证左右尾巴不超出安全区。
 */
export function renderReferencePoseWithMetrics(
  sourceCanvas: HTMLCanvasElement,
  options: ReferencePoseOptions,
): ReferencePoseResult {
  const width = Math.max(256, Math.round(options.width));
  const height = Math.max(256, Math.round(options.height));
  const headMargin = options.headMargin ?? 0.14;
  const footMargin = options.footMargin ?? 0.09;
  const sideMargin = options.sideMargin ?? 0.14;
  const userOffsetX = options.offsetX ?? 0;
  const userOffsetY = options.offsetY ?? 0;
  const userScale = Math.min(2.5, Math.max(0.3, options.scale ?? 1));

  // 先在中等分辨率测量源画布紧凑像素区域与人体中轴
  const probeW = Math.min(512, Math.max(128, sourceCanvas.width));
  const probeH = Math.min(512, Math.max(128, sourceCanvas.height));
  const probe = document.createElement("canvas");
  probe.width = probeW;
  probe.height = probeH;
  const pCtx = probe.getContext("2d", { willReadFrequently: true });
  if (!pCtx) throw new Error("无法创建底图测量画布");
  pCtx.drawImage(sourceCanvas, 0, 0, probeW, probeH);
  const img = pCtx.getImageData(0, 0, probeW, probeH);

  let minX = probeW;
  let minY = probeH;
  let maxX = -1;
  let maxY = -1;
  const rowMinX = new Int32Array(probeH).fill(probeW);
  const rowMaxX = new Int32Array(probeH).fill(-1);
  for (let y = 0; y < probeH; y += 1) {
    for (let x = 0; x < probeW; x += 1) {
      if (img.data[(y * probeW + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < rowMinX[y]) rowMinX[y] = x;
        if (x > rowMaxX[y]) rowMaxX[y] = x;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) {
    throw new Error("当前画布中未检测到角色图像，请先等待皮肤加载完成");
  }

  const bodyMidProbe = computeBodyCenterX(rowMinX, rowMaxX, minY, maxY, (minX + maxX + 1) * 0.5);
  const bodyRatioX = (bodyMidProbe - minX) / Math.max(1, maxX - minX + 1);
  const maxHalfSpan = Math.max(bodyMidProbe - minX, maxX + 1 - bodyMidProbe);

  const sx = (minX / probeW) * sourceCanvas.width;
  const sy = (minY / probeH) * sourceCanvas.height;
  const sw = ((maxX - minX + 1) / probeW) * sourceCanvas.width;
  const sh = ((maxY - minY + 1) / probeH) * sourceCanvas.height;
  const srcHalfSpan = (maxHalfSpan / probeW) * sourceCanvas.width;

  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const oCtx = out.getContext("2d");
  if (!oCtx) throw new Error("无法创建底图输出画布");
  oCtx.fillStyle = options.bgColor;
  oCtx.fillRect(0, 0, width, height);

  const availHalfW = width * (0.5 - sideMargin * 0.5);
  const availH = height * (1 - headMargin - footMargin);
  const baseScale = Math.min(availHalfW / Math.max(1, srcHalfSpan), availH / Math.max(1, sh));
  const scale = baseScale * userScale;
  const dw = sw * scale;
  const dh = sh * scale;
  const bodyCenterScaled = dw * bodyRatioX;
  const dx = width * 0.5 - bodyCenterScaled + userOffsetX * width;
  const dy = height * (1 - footMargin) - dh + userOffsetY * height;

  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = "high";
  oCtx.drawImage(sourceCanvas, sx, sy, sw, sh, dx, dy, dw, dh);
  return {
    dataUrl: out.toDataURL("image/png"),
    centerX: 0.5 + userOffsetX,
    footY: 1 - footMargin + userOffsetY,
    charHeight: dh / height,
  };
}

export function renderReferencePosePng(
  sourceCanvas: HTMLCanvasElement,
  options: ReferencePoseOptions,
): string {
  return renderReferencePoseWithMetrics(sourceCanvas, options).dataUrl;
}
