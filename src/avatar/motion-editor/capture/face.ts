/**
 * 视频动捕（人脸）：用 MediaPipe FaceLandmarker 逐帧读取人脸，输出特征原始量时间序列
 * （头部三轴角度为弧度，眼/嘴/眉为 0~1 或 -1~1）。
 * 特征 → 参数的映射由 capture/mapping.ts 负责，这里只产出特征原始量。
 * MediaPipe 运行时与模型放在 public/mediapipe，运行时按 URL 动态加载，不打进主包。
 */
export interface CaptureSample {
  t: number;
  value: number;
}

export interface CaptureResult {
  duration: number;
  frames: number;
  /** 特征 key（headX/eyeL/...）→ 归一化时间样本。 */
  curves: Record<string, CaptureSample[]>;
}

interface CaptureOptions {
  fps?: number;
  onProgress?: (ratio: number) => void;
}

const WASM_BASE = "/mediapipe/wasm";
const MODEL_URL = "/mediapipe/models/face_landmarker.task";
const BUNDLE_URL = "/mediapipe/vision_bundle.js";
const MAX_KEYS = 240;

/** 动捕采样帧率：滤波器按固定 dt 设计，导出供转换层使用。 */
export const CAPTURE_FPS = 15;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 均匀抽稀到 max 个点，首尾必保留。 */
export function decimate(samples: CaptureSample[], max = MAX_KEYS): CaptureSample[] {
  if (samples.length <= max) {
    return samples;
  }
  const step = (samples.length - 1) / (max - 1);
  const result: CaptureSample[] = [];
  for (let index = 0; index < max; index += 1) {
    result.push(samples[Math.round(index * step)]);
  }
  return result;
}

function blend(blendshapes: { categories: Array<{ categoryName: string; score: number }> }[] | undefined): Record<string, number> {
  const map: Record<string, number> = {};
  for (const shape of blendshapes ?? []) {
    for (const category of shape.categories) {
      map[category.categoryName] = category.score;
    }
  }
  return map;
}

function headAngles(matrix: ArrayLike<number> | undefined): { yaw: number; pitch: number; roll: number } {
  if (!matrix || matrix.length < 16) {
    return { yaw: 0, pitch: 0, roll: 0 };
  }
  // 列主序：R[row][col] = m[col * 4 + row]
  const yaw = Math.atan2(matrix[8], matrix[10]);
  const pitch = Math.asin(clamp(-matrix[9], -1, 1));
  const roll = Math.atan2(matrix[4], matrix[5]);
  return { yaw, pitch, roll };
}

export async function captureFaceFromVideo(
  video: HTMLVideoElement,
  options: CaptureOptions = {},
): Promise<CaptureResult> {
  const fps = options.fps ?? CAPTURE_FPS;
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("视频没有可用的时长，换一个文件试试");
  }

  const bundle = (await import(/* @vite-ignore */ BUNDLE_URL)) as {
    FilesetResolver: {
      forVisionTasks: (path: string) => Promise<unknown>;
    };
    FaceLandmarker: {
      createFromOptions: (fileset: unknown, options: unknown) => Promise<{
        detectForVideo: (
          video: HTMLVideoElement,
          timestamp: number,
        ) => {
          faceBlendshapes?: { categories: Array<{ categoryName: string; score: number }> }[];
          facialTransformationMatrixes?: { data: number[] }[];
        };
        close: () => void;
      }>;
    };
  };
  const fileset = await bundle.FilesetResolver.forVisionTasks(WASM_BASE);
  const create = (delegate: "GPU" | "CPU") =>
    bundle.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  // 部分 WebView2 环境的 WebGL 不可用，GPU delegate 初始化会失败，退回 CPU。
  let landmarker: Awaited<ReturnType<typeof create>>;
  try {
    landmarker = await create("GPU");
  } catch {
    landmarker = await create("CPU");
  }

  const curves: Record<string, CaptureSample[]> = {};
  const push = (id: string, t: number, value: number) => {
    (curves[id] ??= []).push({ t, value });
  };

  const total = Math.max(1, Math.floor(duration * fps));
  try {
    for (let frame = 0; frame <= total; frame += 1) {
      const time = Math.min(duration - 0.001, frame / fps);
      await new Promise<void>((resolve) => {
        const onSeeked = () => {
          video.removeEventListener("seeked", onSeeked);
          resolve();
        };
        video.addEventListener("seeked", onSeeked);
        video.currentTime = time;
      });
      const result = landmarker.detectForVideo(video, performance.now());
      const t = clamp(time / duration, 0, 1);
      const shapes = blend(result.faceBlendshapes);
      const head = headAngles(result.facialTransformationMatrixes?.[0]?.data);
      const eyeL = 1 - (shapes.eyeBlinkLeft ?? 0);
      const eyeR = 1 - (shapes.eyeBlinkRight ?? 0);
      const mouthOpen = clamp(shapes.jawOpen ?? 0, 0, 1);
      const mouthForm = clamp((shapes.mouthSmileLeft ?? 0) - (shapes.mouthFrownLeft ?? 0), -1, 1);
      const browL = clamp((shapes.browInnerUp ?? 0) * 0.6 + (shapes.browOuterUpLeft ?? 0) * 0.4, 0, 1);
      const browR = clamp((shapes.browInnerUp ?? 0) * 0.6 + (shapes.browOuterUpRight ?? 0) * 0.4, 0, 1);
      // 原始量直出：平滑（One Euro）与惯性在转换层按映射设置统一施加。
      push("headX", t, head.yaw);
      push("headY", t, head.pitch);
      push("headZ", t, head.roll);
      push("eyeL", t, clamp(eyeL, 0, 1));
      push("eyeR", t, clamp(eyeR, 0, 1));
      push("mouthOpen", t, mouthOpen);
      push("mouthForm", t, mouthForm);
      push("browL", t, browL);
      push("browR", t, browR);
      push("squintL", t, clamp(shapes.eyeSquintLeft ?? 0, 0, 1));
      push("squintR", t, clamp(shapes.eyeSquintRight ?? 0, 0, 1));
      push("cheekPuff", t, clamp(shapes.cheekPuff ?? 0, 0, 1));
      push("tongueOut", t, clamp(shapes.tongueOut ?? 0, 0, 1));
      options.onProgress?.((frame + 1) / (total + 1));
    }
  } finally {
    landmarker.close();
  }

  return { duration, frames: total + 1, curves };
}
