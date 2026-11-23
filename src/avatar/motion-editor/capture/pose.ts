/**
 * 视频动捕（身体/手臂）：用 MediaPipe Pose Landmarker 逐帧提取 33 个关键点，
 * 换算成身体摆动、肩膀倾斜、大臂抬升、手肘弯曲等原始特征时间序列。
 * 特征 → 参数的映射由 capture/mapping.ts 负责，这里只产出特征原始量。
 * MediaPipe 运行时与模型放在 public/mediapipe，运行时按 URL 动态加载，不打进主包。
 */
import { CAPTURE_FPS, clamp, type CaptureSample } from "./face";
import { POSE, SKELETON_CONNECTIONS, extractPoseFeatures, visible, type PosePoint } from "./pose-math";

export interface PoseCaptureResult {
  duration: number;
  frames: number;
  /** 特征 key（bodyX/armL/...）→ 归一化时间样本。 */
  features: Record<string, CaptureSample[]>;
}

interface PoseCaptureOptions {
  fps?: number;
  onProgress?: (ratio: number) => void;
  /** 骨架预览：每帧提取后回调，附带当前视频帧与 33 个关键点（未检出时为 undefined）。 */
  onPreview?: (video: HTMLVideoElement, landmarks: PosePoint[] | undefined) => void;
}

const WASM_BASE = "/mediapipe/wasm";
const MODEL_URL = "/mediapipe/models/pose_landmarker.task";
const BUNDLE_URL = "/mediapipe/vision_bundle.js";

interface PoseLandmarkerLike {
  detectForVideo: (
    video: HTMLVideoElement,
    timestamp: number,
  ) => { poseLandmarks?: PosePoint[][] };
  close: () => void;
}

export async function capturePoseFromVideo(
  video: HTMLVideoElement,
  options: PoseCaptureOptions = {},
): Promise<PoseCaptureResult> {
  const fps = options.fps ?? CAPTURE_FPS;
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("视频没有可用的时长，换一个文件试试");
  }

  const bundle = (await import(/* @vite-ignore */ BUNDLE_URL)) as {
    FilesetResolver: {
      forVisionTasks: (path: string) => Promise<unknown>;
    };
    PoseLandmarker: {
      createFromOptions: (fileset: unknown, options: unknown) => Promise<PoseLandmarkerLike>;
    };
  };
  const fileset = await bundle.FilesetResolver.forVisionTasks(WASM_BASE);
  const create = (delegate: "GPU" | "CPU") =>
    bundle.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
    });
  // 部分 WebView2 环境的 WebGL 不可用，GPU delegate 初始化会失败，退回 CPU。
  let landmarker: PoseLandmarkerLike;
  try {
    landmarker = await create("GPU");
  } catch {
    landmarker = await create("CPU");
  }

  const features: Record<string, CaptureSample[]> = {};
  const lastValue: Record<string, number> = {};
  const push = (key: string, t: number, value: number | null) => {
    // 关键点不可见：沿用上一帧，不新增样本；平滑与惯性在转换层统一施加。
    if (value === null) return;
    lastValue[key] = value;
    (features[key] ??= []).push({ t, value });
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
      const landmarks = result.poseLandmarks?.[0];
      options.onPreview?.(video, landmarks);
      if (landmarks) {
        // landmarks 用对象索引取点，extractPoseFeatures 需要数组：先按索引对齐。
        const points: PosePoint[] = [];
        for (let index = 0; index <= POSE.rightWrist; index += 1) {
          points.push(landmarks[index]);
        }
        const frameFeatures = extractPoseFeatures(points);
        for (const [key, value] of Object.entries(frameFeatures)) {
          push(key, t, value);
        }
      }
      options.onProgress?.((frame + 1) / (total + 1));
    }
  } finally {
    landmarker.close();
  }

  return { duration, frames: total + 1, features };
}

/**
 * 把当前视频帧 + 骨架关键点画到预览画布上。
 * 可见关键点画亮色、不可见（被遮挡/出画）画暗色，方便判断提取质量。
 */
export function drawPosePreview(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  landmarks: PosePoint[] | undefined,
): void {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(video, 0, 0, width, height);
  if (!landmarks) {
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.font = "13px sans-serif";
    ctx.fillText("未检测到人体", 10, 20);
    return;
  }
  const toX = (point: PosePoint) => point.x * width;
  const toY = (point: PosePoint) => point.y * height;

  ctx.lineWidth = 2;
  for (const [from, to] of SKELETON_CONNECTIONS) {
    const a = landmarks[from];
    const b = landmarks[to];
    if (!a || !b) continue;
    ctx.strokeStyle = visible(a) && visible(b) ? "rgba(80,220,160,0.95)" : "rgba(120,120,120,0.5)";
    ctx.beginPath();
    ctx.moveTo(toX(a), toY(a));
    ctx.lineTo(toX(b), toY(b));
    ctx.stroke();
  }
  for (const point of landmarks) {
    if (!point) continue;
    ctx.fillStyle = visible(point) ? "rgba(123,110,246,0.95)" : "rgba(120,120,120,0.5)";
    ctx.beginPath();
    ctx.arc(toX(point), toY(point), 3, 0, Math.PI * 2);
    ctx.fill();
  }
}
