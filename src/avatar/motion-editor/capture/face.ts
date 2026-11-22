/**
 * 视频动捕：用 MediaPipe FaceLandmarker 逐帧读取人脸，映射成 Live2D 控制器参数曲线。
 *
 * 只做「素材 → 关键帧」这一步，不碰渲染：输出归一化时间的关键帧，交给编辑器换算成 motion3。
 * MediaPipe 运行时与模型放在 public/mediapipe，运行时按 URL 动态加载，不打进主包。
 */
export interface CaptureSample {
  t: number;
  value: number;
}

export interface CaptureResult {
  duration: number;
  frames: number;
  curves: Record<string, CaptureSample[]>;
}

interface CaptureOptions {
  fps?: number;
  onProgress?: (ratio: number) => void;
}

const WASM_BASE = "/mediapipe/wasm";
const MODEL_URL = "/mediapipe/models/face_landmarker.task";
const BUNDLE_URL = "/mediapipe/vision_bundle.mjs";

const HEAD_SCALE = 30;
const MAX_KEYS = 240;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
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

/** 均匀抽稀，保留首尾。 */
function decimate(samples: CaptureSample[]): CaptureSample[] {
  if (samples.length <= MAX_KEYS) {
    return samples;
  }
  const step = samples.length / MAX_KEYS;
  const result: CaptureSample[] = [];
  for (let index = 0; index < MAX_KEYS; index += 1) {
    result.push(samples[Math.min(samples.length - 1, Math.floor(index * step))]);
  }
  const last = samples[samples.length - 1];
  if (result[result.length - 1] !== last) {
    result.push(last);
  }
  return result;
}

/** 指数平滑，抑制逐帧抖动。 */
class Smooth {
  private value: number | null = null;

  constructor(private readonly alpha = 0.45) {}

  push(next: number): number {
    this.value = this.value === null ? next : this.value + (next - this.value) * this.alpha;
    return this.value;
  }
}

export async function captureFaceFromVideo(
  video: HTMLVideoElement,
  options: CaptureOptions = {},
): Promise<CaptureResult> {
  const fps = options.fps ?? 15;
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
  const smooth = {
    yaw: new Smooth(),
    pitch: new Smooth(),
    roll: new Smooth(),
    eyeL: new Smooth(),
    eyeR: new Smooth(),
    mouthOpen: new Smooth(),
    mouthForm: new Smooth(),
    browL: new Smooth(),
    browR: new Smooth(),
  };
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
      push("ParamAngleX", t, clamp(smooth.yaw.push(head.yaw) * HEAD_SCALE, -30, 30));
      push("ParamAngleY", t, clamp(smooth.pitch.push(head.pitch) * HEAD_SCALE, -30, 30));
      push("ParamAngleZ", t, clamp(smooth.roll.push(head.roll) * HEAD_SCALE, -30, 30));
      push("ParamEyeLOpen", t, smooth.eyeL.push(eyeL));
      push("ParamEyeROpen", t, smooth.eyeR.push(eyeR));
      push("ParamMouthOpenY", t, smooth.mouthOpen.push(mouthOpen));
      push("ParamMouthForm", t, smooth.mouthForm.push(mouthForm));
      push("ParamBrowLY", t, smooth.browL.push(browL));
      push("ParamBrowRY", t, smooth.browR.push(browR));
      options.onProgress?.((frame + 1) / (total + 1));
    }
  } finally {
    landmarker.close();
  }

  for (const id of Object.keys(curves)) {
    curves[id] = decimate(curves[id]);
  }
  return { duration, frames: total + 1, curves };
}
