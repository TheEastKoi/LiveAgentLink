<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../../api";
import { loadLive2dState, modelFileUrl } from "../link";
import type { Live2dModelInfo, Live2dUiState } from "../../types";
import type { AvatarLive2DModel } from "../live2d";
import { collectAllParams, collectEditableParams, type EditableParam } from "./core/params";
import { captureFaceFromVideo, CAPTURE_FPS, decimate, type CaptureSample } from "./capture/face";
import { capturePoseFromVideo, drawPosePreview } from "./capture/pose";
import { inertiaSamples, smoothSamples } from "./capture/filter";
import {
  exportCaptureTemplate,
  featureDef,
  importCaptureTemplate,
  loadCaptureSettings,
  mapFeatureValue,
  missingTargets,
  saveCaptureSettings,
  type CaptureSettings,
} from "./capture/mapping";
import {
  keyframesToSegments,
  parseMotion3,
  sampleCurve,
  segmentsToKeyframes,
  serializeMotion3,
  type Motion3Curve,
  type Motion3Document,
  type Motion3SegmentKind,
} from "./core/motion3";

interface EditKey {
  t: number;
  value: number;
}

interface EditCurve {
  id: string;
  name: string;
  keys: EditKey[];
}

const state = ref<Live2dUiState | null>(null);
const modelId = ref("");
const params = ref<EditableParam[]>([]);
const allParams = ref<EditableParam[]>([]);
const captureSettings = ref<CaptureSettings>({ filter: { minCutoff: 1.2, beta: 0.8 }, mappings: [] });
const mappingVisible = ref(false);
const motions = ref<string[]>([]);
const search = ref("");
const curves = ref<EditCurve[]>([]);
const selectedId = ref("");
const selection = ref<number[]>([]);
/** 关键帧剪贴板：dt 为相对首个选中帧的时间偏移，粘贴时对齐播放头。 */
const keyClipboard = ref<Array<{ dt: number; value: number }>>([]);
/** 框选进行中的选区显示（归一化时间坐标）。 */
const boxSelect = ref<{ curveId: string; left: number; width: number } | null>(null);
const duration = ref(6);
const fps = ref(60);
const loop = ref(false);
const interpolation = ref<Motion3SegmentKind>("bezier");
const playhead = ref(0);
const playing = ref(false);
const actionName = ref("神之动作");
const videoInput = ref<HTMLInputElement>();
const templateInput = ref<HTMLInputElement>();
const captureCanvas = ref<HTMLCanvasElement>();
const capturePreview = ref(false);
const captureBusy = ref(false);
const captureProgress = ref(0);
const modelHost = ref<HTMLDivElement>();
const error = ref("");

let player: AvatarLive2DModel | null = null;
let previewAspect = 0.5;
let previewResizeObserver: ResizeObserver | null = null;
let previewVisibilityObserver: IntersectionObserver | null = null;
const previewVisible = ref(true);
let loadToken = 0;
let playbackTimer = 0;
let lastTick = 0;

function stopPlaybackTimer(): void {
  if (playbackTimer) window.clearInterval(playbackTimer);
  playbackTimer = 0;
  lastTick = 0;
}

function startPlaybackTimer(): void {
  stopPlaybackTimer();
  if (!playing.value || !previewVisible.value) return;
  lastTick = performance.now();
  // WebView2 在窗口恢复后可能不再交付此前注册的 RAF；固定 30Hz 定时器更可靠，
  // 同时用真实时间差推进，避免定时器抖动导致舞蹈速度忽快忽慢。
  playbackTimer = window.setInterval(tick, 1000 / 30);
}

const modelInfo = computed<Live2dModelInfo | undefined>(() =>
  state.value?.models.find((item) => item.id === modelId.value),
);

const filteredParams = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  if (!keyword) return params.value;
  return params.value.filter(
    (param) =>
      param.id.toLowerCase().includes(keyword) || param.name.toLowerCase().includes(keyword),
  );
});

const selectedCurve = computed(() => curves.value.find((curve) => curve.id === selectedId.value));

// 映射与滤波配置按皮肤持久化；切换皮肤后 loadEditor 会整组替换，这里只负责落盘。
watch(
  captureSettings,
  (value) => {
    if (modelId.value) saveCaptureSettings(modelId.value, value);
  },
  { deep: true },
);

// 编辑器不跑空闲动画循环；拖动播放头或改关键帧后，主动提交一帧真实预览。
// 页面隐藏时既不做 WebGL 重绘，也不跑高频时间轴，回来后从当前位置继续。
watch(
  [playhead, curves],
  () => {
    if (previewVisible.value) player?.update();
  },
  { deep: true },
);

watch(previewVisible, (visible) => {
  stopPlaybackTimer();
  if (!visible) return;
  fitPreview();
  if (playing.value) startPlaybackTimer();
});

/**
 * 把一路动捕结果按当前映射配置换算成参数曲线：
 * One Euro 平滑 → 可选弹簧惯性 → 抽稀 → 增益/方向/钳制。
 * 目标参数不在模型里的特征自动跳过。
 */
function curvesFromCapture(capture: {
  duration: number;
  curves: Record<string, CaptureSample[]>;
}): EditCurve[] {
  const known = new Set(allParams.value.map((param) => param.id));
  const dt = 1 / CAPTURE_FPS;
  const byTarget = new Map<string, EditKey[]>();
  for (const mapping of captureSettings.value.mappings) {
    if (!mapping.enabled || !mapping.target || !known.has(mapping.target)) continue;
    const def = featureDef(mapping.key);
    const samples = capture.curves[mapping.key];
    if (!def || !samples?.length) continue;
    const shaped = inertiaSamples(smoothSamples(samples, dt, captureSettings.value.filter), dt, mapping.inertia);
    const keys = decimate(shaped).map((sample) => ({
      t: sample.t,
      value: mapFeatureValue(mapping, sample.value, def.clamp),
    }));
    byTarget.set(mapping.target, [...(byTarget.get(mapping.target) ?? []), ...keys]);
  }
  return [...byTarget.entries()].map(([id, keys]) => ({
    id,
    name: allParams.value.find((param) => param.id === id)?.name || id,
    keys: keys.sort((a, b) => a.t - b.t),
  }));
}

/** 合并多路动捕的转换结果：同一目标参数的曲线合并关键帧。 */
function mergeCurves(groups: EditCurve[][]): EditCurve[] {
  const byId = new Map<string, EditCurve>();
  for (const curves of groups) {
    for (const curve of curves) {
      const existing = byId.get(curve.id);
      if (existing) {
        existing.keys = [...existing.keys, ...curve.keys].sort((a, b) => a.t - b.t);
      } else {
        byId.set(curve.id, { ...curve, keys: [...curve.keys] });
      }
    }
  }
  return [...byId.values()];
}

function segmentsOf(curve: EditCurve): Motion3Curve {
  return {
    target: "Parameter",
    id: curve.id,
    // 时间轴使用归一化时间，motion3.json 的 Segments 使用秒。
    segments: keyframesToSegments(
      curve.keys.map((key) => ({ ...key, t: key.t * duration.value })),
      interpolation.value,
    ),
  };
}

function valueAt(curve: EditCurve, t: number): number {
  return sampleCurve(segmentsOf(curve), t * duration.value);
}

function addCurve(param: EditableParam): void {
  if (curves.value.some((curve) => curve.id === param.id)) {
    selectedId.value = param.id;
    return;
  }
  curves.value.push({
    id: param.id,
    name: param.name || param.id,
    keys: [
      { t: 0, value: 0 },
      { t: 1, value: 0 },
    ],
  });
  selectedId.value = param.id;
  selection.value = [];
}

function removeCurve(id: string): void {
  curves.value = curves.value.filter((curve) => curve.id !== id);
  if (selectedId.value === id) {
    selectedId.value = "";
    selection.value = [];
  }
}

function laneRatio(event: PointerEvent | MouseEvent, lane: HTMLElement): number {
  const rect = lane.getBoundingClientRect();
  const ratio = rect.width <= 0 ? 0 : (event.clientX - rect.left) / rect.width;
  return Math.min(1, Math.max(0, ratio));
}

function isKeySelected(index: number): boolean {
  return selection.value.includes(index);
}

function addKeyAt(ratio: number, curve: EditCurve): void {
  const key = { t: ratio, value: valueAt(curve, ratio) };
  const keys = [...curve.keys, key].sort((a, b) => a.t - b.t);
  curve.keys = keys;
  selectedId.value = curve.id;
  selection.value = [keys.indexOf(key)];
}

function onLaneDoubleClick(event: MouseEvent, curve: EditCurve): void {
  const lane = event.currentTarget as HTMLElement;
  addKeyAt(laneRatio(event, lane), curve);
}

/**
 * 轨道空白处按下：位移超过阈值进入框选，否则视为单击 seek。
 * 关键帧上的 pointerdown 已 stopPropagation，不会走到这里。
 */
function onLanePointerDown(event: PointerEvent, curve: EditCurve): void {
  const lane = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  const startRatio = laneRatio(event, lane);
  let endRatio = startRatio;
  let boxing = false;
  const move = (moveEvent: PointerEvent) => {
    if (!boxing && Math.abs(moveEvent.clientX - startX) > 4) {
      boxing = true;
    }
    if (boxing) {
      endRatio = laneRatio(moveEvent, lane);
      boxSelect.value = {
        curveId: curve.id,
        left: Math.min(startRatio, endRatio),
        width: Math.abs(endRatio - startRatio),
      };
    }
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!boxing) {
      playhead.value = startRatio;
      selectedId.value = curve.id;
      selection.value = [];
      return;
    }
    const lo = Math.min(startRatio, endRatio);
    const hi = Math.max(startRatio, endRatio);
    selectedId.value = curve.id;
    selection.value = curve.keys.flatMap((key, index) => (key.t >= lo && key.t <= hi ? [index] : []));
    boxSelect.value = null;
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/** 拖动关键帧：落在选区内则整组移动，否则单选该帧单独移动。 */
function startDrag(event: PointerEvent, curve: EditCurve, index: number): void {
  event.stopPropagation();
  selectedId.value = curve.id;
  const indices = isKeySelected(index) ? [...selection.value] : [index];
  if (!isKeySelected(index)) selection.value = [index];
  const lane = (event.currentTarget as HTMLElement).parentElement as HTMLElement;
  if (!lane) return;
  const origin = new Map(indices.map((i) => [i, curve.keys[i]?.t ?? 0]));
  let startRatio: number | null = null;
  const move = (moveEvent: PointerEvent) => {
    const ratio = laneRatio(moveEvent, lane);
    if (startRatio === null) startRatio = ratio;
    const delta = ratio - startRatio;
    for (const i of indices) {
      const key = curve.keys[i];
      if (key) key.t = Math.min(1, Math.max(0, (origin.get(i) ?? 0) + delta));
    }
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    // 拖动可能让关键帧互相越过，抬手时统一重排并保留选中集合
    const moved = new Set(indices.map((i) => curve.keys[i]).filter((key) => key !== undefined));
    curve.keys = [...curve.keys].sort((a, b) => a.t - b.t);
    selection.value = curve.keys.flatMap((key, i) => (moved.has(key) ? [i] : []));
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function removeSelectedKeys(): void {
  const curve = selectedCurve.value;
  if (!curve || !selection.value.length) return;
  if (curve.keys.length - selection.value.length < 2) {
    ElMessage.warning("每条曲线至少保留两个关键帧");
    return;
  }
  const drop = new Set(selection.value);
  curve.keys = curve.keys.filter((_, index) => !drop.has(index));
  selection.value = [];
}

function copySelectedKeys(): void {
  const curve = selectedCurve.value;
  if (!curve || !selection.value.length) {
    ElMessage.warning("先选中要复制的关键帧");
    return;
  }
  const keys = selection.value
    .map((index) => curve.keys[index])
    .filter((key) => key !== undefined)
    .sort((a, b) => a.t - b.t);
  const base = keys[0].t;
  keyClipboard.value = keys.map((key) => ({ dt: key.t - base, value: key.value }));
  ElMessage.success(`已复制 ${keys.length} 个关键帧`);
}

/** 把剪贴板内容粘贴到当前选中曲线，首个帧对齐播放头。 */
function pasteKeys(): void {
  const curve = selectedCurve.value;
  if (!curve || !keyClipboard.value.length) return;
  const base = playhead.value;
  const additions = keyClipboard.value.map((item) => ({
    t: Math.min(1, Math.max(0, base + item.dt)),
    value: item.value,
  }));
  curve.keys = [...curve.keys, ...additions].sort((a, b) => a.t - b.t);
  const added = new Set(additions);
  selection.value = curve.keys.flatMap((key, i) => (added.has(key) ? [i] : []));
}

function currentKey(): EditKey | null {
  const curve = selectedCurve.value;
  if (!curve || selection.value.length !== 1) return null;
  return curve.keys[selection.value[0]] ?? null;
}

function updateKeyValue(value: number): void {
  const key = currentKey();
  if (key) key.value = value;
}

function updateKeyTime(value: number): void {
  const curve = selectedCurve.value;
  const key = currentKey();
  if (!curve || !key) return;
  key.t = Math.min(1, Math.max(0, value));
  // 时间编辑可能越过相邻关键帧，重排并保持选中
  curve.keys = [...curve.keys].sort((a, b) => a.t - b.t);
  selection.value = [curve.keys.indexOf(key)];
}

function applyPreview(): void {
  if (!player) return;
  for (const curve of curves.value) {
    player.setParameterRaw(curve.id, valueAt(curve, playhead.value));
  }
}

function tick(): void {
  if (!playing.value || !previewVisible.value) return;
  const now = performance.now();
  const delta = lastTick ? (now - lastTick) / 1000 : 0;
  lastTick = now;
  const span = Math.max(0.1, duration.value);
  playhead.value += delta / span;
  if (playhead.value >= 1) {
    if (loop.value) {
      playhead.value %= 1;
    } else {
      playhead.value = 1;
      playing.value = false;
      stopPlaybackTimer();
    }
  }
}

function togglePlay(): void {
  playing.value = !playing.value;
  if (playing.value) {
    if (playhead.value >= 1) playhead.value = 0;
    startPlaybackTimer();
  } else {
    stopPlaybackTimer();
  }
}

async function loadEditor(modelKey: string): Promise<void> {
  modelId.value = modelKey;
  curves.value = [];
  selectedId.value = "";
  params.value = [];
  motions.value = [];
  error.value = "";
  const info = state.value?.models.find((item) => item.id === modelKey);
  if (!info || !state.value) return;
  try {
    const data = await api.readMotionEditorModel(modelKey);
    params.value = collectEditableParams(data.cdi);
    allParams.value = collectAllParams(data.cdi);
    motions.value = data.motions;
    captureSettings.value = loadCaptureSettings(modelKey, allParams.value.map((param) => param.id));
  } catch (loadError) {
    error.value = String(loadError);
  }
  await loadPreview(info);
}

/** 定位/尺寸变化必须拿到真实新帧，不能受 30 FPS 限帧影响。 */
function renderPreviewNow(): void {
  if (!player) return;
  const unthrottled = (player as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate;
  if (unthrottled) unthrottled();
  else player.update();
}

/** 按预览区真实尺寸渲染，避免默认 300×150 画布被 CSS 放大后整人发糊。 */
function fitPreview(): void {
  const mount = modelHost.value;
  const canvas = mount?.querySelector<HTMLCanvasElement>("canvas.motion-canvas");
  if (!mount || !canvas || !player) return;
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const width = Math.round(mount.clientWidth * dpr);
  const height = Math.round(mount.clientHeight * dpr);
  if (width <= 0 || height <= 0) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    player.resize();
  }
  player.scale = Math.min(1, ((width / height) * 0.98) / previewAspect);
  player.x = width / 2;
  player.y = 0;
  // centerModel 要逐像素扫描画面；先强制出零位帧，避免 resize 后扫到空白画布。
  renderPreviewNow();
  player.centerModel();
  // centerModel 只负责定位；再提交一次，把定位后的完整图层立即画回画布。
  renderPreviewNow();
}

async function loadPreview(info: Live2dModelInfo): Promise<void> {
  const mount = modelHost.value;
  if (!mount || !state.value) return;
  const token = ++loadToken;
  destroyPreview();
  const live2d = await import("../live2d");
  const source = await live2d.prepareModelSource(state.value, info);
  // 编排画布最多只有几百 CSS 像素高，2048 贴图已足够清晰，避免 8K 原图拖垮整个客户端。
  source.textureMaxDimension = 2048;
  if (token !== loadToken) return;
  const canvas = document.createElement("canvas");
  canvas.className = "motion-canvas";
  mount.appendChild(canvas);
  try {
    const next = new live2d.AvatarLive2DModel(
      canvas,
      {
        autoAnimate: false,
        autoInteraction: false,
        tapInteraction: false,
        randomMotion: false,
        enableLipsync: false,
        zoomEnabled: false,
        enablePan: false,
        doubleClickReset: false,
        cubismCorePath: "live2dcubismcore.min.js",
      },
      source,
    );
    await next.load("");
    if (token !== loadToken) {
      next.destroy();
      canvas.remove();
      return;
    }
    // 保留模型自身的 draw order，并启用遮罩缓冲，避免五官、头发和尾巴越层。
    live2d.enableHighPrecisionMask(next);
    live2d.preserveHiDpiBacking(next);
    // 上游 updateCamera 会在旧矩阵上重复缩放/平移；手动逐帧预览必须先从单位矩阵算起，
    // 否则每次 applyPreview 都会让角色持续漂移，最终飞出画布，看起来像“人物不动了”。
    const baseCameraUpdate = next.updateCamera.bind(next);
    next.updateCamera = () => {
      next.viewMatrix.loadIdentity();
      baseCameraUpdate();
    };
    const cubismModel = next.model;
    if (cubismModel) {
      const baseModelUpdate = cubismModel.update.bind(cubismModel);
      cubismModel.update = () => {
        applyPreview();
        baseModelUpdate();
      };
    }
    player = next;
    previewVisible.value = true;
    previewAspect = live2d.modelAspect(next);
    // 首帧先完整绘制并居中，再限制后续手动预览帧率，避免高刷屏反复全量重绘。
    fitPreview();
    live2d.limitFrameRate(next, 30);
    previewResizeObserver = new ResizeObserver(() => {
      fitPreview();
      // 尺寸变化必须立即得到新帧，不能被限帧窗口吞掉。
      live2d.renderNow(next);
    });
    previewResizeObserver.observe(mount);
    previewVisibilityObserver = new IntersectionObserver(([entry]) => {
      previewVisible.value = entry?.isIntersecting ?? false;
    });
    previewVisibilityObserver.observe(mount);
  } catch (loadError) {
    canvas.remove();
    console.error("Live2D 模型加载失败", loadError);
    error.value = `模型加载失败：${String(loadError)}`;
  }
}

function destroyPreview(): void {
  previewResizeObserver?.disconnect();
  previewResizeObserver = null;
  previewVisibilityObserver?.disconnect();
  previewVisibilityObserver = null;
  previewVisible.value = false;
  player?.destroy();
  player = null;
  const mount = modelHost.value;
  if (mount) mount.querySelectorAll("canvas").forEach((canvas) => canvas.remove());
}

async function importMotion(name: string): Promise<void> {
  const info = modelInfo.value;
  if (!info || !state.value) return;
  const url = modelFileUrl(state.value, info, `Animation/${name}.motion3.json`);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const doc = parseMotion3(await response.json());
    curves.value = doc.curves.map((curve) => ({
      id: curve.id,
      name: curve.id,
      // 文件中的秒时间转成时间轴使用的归一化时间，避免末帧全部落到 100% 之外。
      keys: segmentsToKeyframes(curve.segments).map((key) => ({
        ...key,
        t: doc.meta.duration > 0 ? key.t / doc.meta.duration : 0,
      })),
    }));
    duration.value = doc.meta.duration;
    fps.value = doc.meta.fps;
    loop.value = doc.meta.loop;
    actionName.value = name;
    selectedId.value = curves.value[0]?.id ?? "";
    selection.value = [];
    // 动作载入会触发参数提交；同步重建零位，避免预览沿用上一次的偏移画面。
    fitPreview();
    ElMessage.success(`已载入动作 ${name}（${curves.value.length} 条曲线）`);
  } catch (importError) {
    ElMessage.error(`载入动作失败：${String(importError)}`);
  }
}

async function exportMotion(): Promise<void> {
  if (!modelId.value) return;
  if (!curves.value.length) {
    ElMessage.warning("至少添加一条参数曲线");
    return;
  }
  const name = actionName.value.trim();
  if (!name) {
    ElMessage.warning("请填写动作名");
    return;
  }
  const document: Motion3Document = {
    version: 3,
    meta: {
      duration: duration.value,
      fps: fps.value,
      loop: loop.value,
      areBeziersRestricted: false,
      curveCount: curves.value.length,
      totalSegmentCount: 0,
      totalPointCount: 0,
      userDataCount: 0,
      totalUserDataSize: 0,
    },
    curves: curves.value.map((curve) => ({
      target: "Parameter",
      id: curve.id,
      segments: keyframesToSegments(
        curve.keys.map((key) => ({ ...key, t: key.t * duration.value })),
        interpolation.value,
      ),
    })),
  };
  try {
    const json = JSON.stringify(serializeMotion3(document));
    const path = await api.saveMotion3(modelId.value, name, json);
    // 皮肤页的模型列表/动作列表来自 get_live2d_state（每次调用都会重新扫描），
    // 强制刷新一次让新动作立刻出现在动作列表，不用再去点「重新扫描」。
    state.value = (await loadLive2dState(true)) ?? state.value;
    const data = await api.readMotionEditorModel(modelId.value);
    motions.value = data.motions;
    ElMessage.success(`已导出 ${path}，动作列表已刷新`);
  } catch (exportError) {
    ElMessage.error(`导出失败：${String(exportError)}`);
  }
}

async function onVideoPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  captureBusy.value = true;
  captureProgress.value = 0;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("视频解码失败"));
    });
    video.width = video.videoWidth;
    video.height = video.videoHeight;

    // 第一遍：人脸（0~55%）；第二遍：身体/手臂（55~100%）。姿态模型缺失/失败不阻塞人脸结果。
    const face = await captureFaceFromVideo(video, {
      onProgress: (ratio) => {
        captureProgress.value = ratio * 0.55;
      },
    });
    let poseCapture: { duration: number; curves: Record<string, CaptureSample[]> } | null = null;
    let poseNote = "";
    try {
      const canvas = captureCanvas.value;
      if (canvas) {
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 360;
        capturePreview.value = true;
      }
      const pose = await capturePoseFromVideo(video, {
        onProgress: (ratio) => {
          captureProgress.value = 0.55 + ratio * 0.45;
        },
        onPreview: (frameVideo, landmarks) => {
          const ctx = captureCanvas.value?.getContext("2d");
          if (ctx) drawPosePreview(ctx, frameVideo, landmarks);
        },
      });
      poseCapture = { duration: pose.duration, curves: pose.features };
    } catch (poseError) {
      poseNote = `；身体/手臂识别跳过（${String(poseError)}）`;
    } finally {
      capturePreview.value = false;
    }

    const next = mergeCurves(
      [curvesFromCapture(face), ...(poseCapture ? [curvesFromCapture(poseCapture)] : [])],
    );
    if (!next.length) {
      ElMessage.warning("没有识别到可用的参数，换一段正脸、上半身的视频试试");
      return;
    }
    curves.value = next;
    selectedId.value = next[0]?.id ?? "";
    selection.value = [];
    duration.value = Math.max(0.2, Math.round(face.duration * 100) / 100);
    playhead.value = 0;
    actionName.value = `${actionName.value || "视频"}动作`;
    const missing = missingTargets(
      captureSettings.value.mappings,
      allParams.value.map((param) => param.id),
    );
    const missingNote = missing.length
      ? `；${missing.map((key) => featureDef(key)?.label ?? key).join("/")} 未映射目标参数`
      : "";
    ElMessage.success(`已提取 ${next.length} 条曲线${poseNote}${missingNote}`);
  } catch (captureError) {
    ElMessage.error(`视频动捕失败：${String(captureError)}`);
  } finally {
    URL.revokeObjectURL(url);
    captureBusy.value = false;
    captureProgress.value = 0;
  }
}

function exportMappingTemplate(): void {
  const blob = new Blob([exportCaptureTemplate(captureSettings.value)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `motion-capture-mapping-${modelId.value.split("/").pop() || "model"}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function importMappingTemplate(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const settings = importCaptureTemplate(await file.text(), allParams.value.map((param) => param.id));
    captureSettings.value = settings;
    const missing = missingTargets(settings.mappings, allParams.value.map((param) => param.id));
    ElMessage.success(
      missing.length
        ? `模板已导入；${missing.map((key) => featureDef(key)?.label ?? key).join("/")} 的目标参数不在当前模型中`
        : "模板已导入",
    );
  } catch (importError) {
    ElMessage.error(`模板导入失败：${String(importError)}`);
  }
}

onMounted(async () => {
  try {
    state.value = await api.getLive2dState();
    if (state.value.models.length) {
      await loadEditor(state.value.currentModelId || state.value.models[0].id);
    }
  } catch (loadError) {
    error.value = String(loadError);
  }
});

onBeforeUnmount(() => {
  stopPlaybackTimer();
  destroyPreview();
});
</script>

<template>
  <section class="panel motion-editor">
    <div class="panel-header">
      <div class="panel-title">动作编排</div>
      <div class="motion-toolbar">
        <el-select v-model="modelId" size="small" style="width: 160px" @change="loadEditor">
          <el-option v-for="item in state?.models ?? []" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
        <el-select
          v-if="motions.length"
          placeholder="载入现有动作"
          size="small"
          style="width: 150px"
          @change="importMotion"
        >
          <el-option v-for="name in motions" :key="name" :label="name" :value="name" />
        </el-select>
        <el-input v-model="actionName" size="small" style="width: 140px" placeholder="动作名" />
        <el-input-number v-model="duration" :min="0.2" :max="60" :step="0.5" size="small" controls-position="right" style="width: 110px" />
        <span class="motion-unit">秒</span>
        <el-select v-model="interpolation" size="small" style="width: 96px">
          <el-option label="平滑" value="bezier" />
          <el-option label="线性" value="linear" />
          <el-option label="阶跃" value="stepped" />
        </el-select>
        <el-switch v-model="loop" size="small" active-text="循环" />
        <el-button size="small" :loading="captureBusy" @click="videoInput?.click()">
          {{ captureBusy ? `识别中 ${Math.round(captureProgress * 100)}%` : "视频动捕" }}
        </el-button>
        <input ref="videoInput" type="file" accept="video/*" class="motion-file-input" @change="onVideoPicked" />
        <el-button size="small" @click="mappingVisible = true">动捕映射</el-button>
        <el-button type="primary" size="small" @click="exportMotion">导出动作</el-button>
      </div>
    </div>
    <div class="motion-body">
      <aside class="motion-params">
        <el-input v-model="search" size="small" placeholder="搜索参数" clearable />
        <div class="motion-param-list">
          <button
            v-for="param in filteredParams"
            :key="param.id"
            class="motion-param"
            :class="{ active: curves.some((curve) => curve.id === param.id) }"
            @click="addCurve(param)"
          >
            <span class="motion-param-name">{{ param.name || param.id }}</span>
            <span class="motion-param-id">{{ param.id }}</span>
          </button>
          <p v-if="!filteredParams.length" class="motion-empty">没有匹配的可编排参数</p>
        </div>
      </aside>
      <div class="motion-stage">
        <div ref="modelHost" class="motion-canvas-host"></div>
        <canvas v-show="capturePreview" ref="captureCanvas" class="motion-capture-preview"></canvas>
        <p v-if="error" class="motion-error">{{ error }}</p>
      </div>
    </div>
    <div class="motion-timeline">
      <div class="motion-transport">
        <el-button size="small" @click="togglePlay">{{ playing ? "暂停" : "播放" }}</el-button>
        <span class="motion-time">{{ (playhead * duration).toFixed(2) }}s / {{ duration.toFixed(2) }}s</span>
        <el-button size="small" :disabled="!selectedCurve" @click="addKeyAt(playhead, selectedCurve!)">添加关键帧</el-button>
        <el-button size="small" :disabled="!selection.length" @click="removeSelectedKeys">删除</el-button>
        <el-button size="small" :disabled="!selection.length" @click="copySelectedKeys">复制</el-button>
        <el-button size="small" :disabled="!keyClipboard.length || !selectedCurve" @click="pasteKeys">粘贴</el-button>
        <span v-if="selection.length > 1" class="motion-unit">已选 {{ selection.length }} 帧</span>
        <template v-if="currentKey()">
          <span class="motion-unit">时间</span>
          <el-input-number :model-value="Number(currentKey()!.t.toFixed(3))" :min="0" :max="1" :step="0.01" size="small" controls-position="right" style="width: 100px" @update:model-value="updateKeyTime" />
          <span class="motion-unit">值</span>
          <el-input-number :model-value="Number(currentKey()!.value.toFixed(3))" :step="1" size="small" controls-position="right" style="width: 110px" @update:model-value="updateKeyValue" />
        </template>
      </div>
      <div class="motion-tracks">
        <div v-for="curve in curves" :key="curve.id" class="motion-track">
          <button class="motion-track-name" :class="{ active: selectedId === curve.id }" @click="selectedId = curve.id; selection = []">
            {{ curve.name }}
            <i class="motion-track-del" @click.stop="removeCurve(curve.id)">×</i>
          </button>
          <div class="motion-lane" @pointerdown="onLanePointerDown($event, curve)" @dblclick="onLaneDoubleClick($event, curve)">
            <span class="motion-playhead" :style="{ left: `${playhead * 100}%` }"></span>
            <div
              v-if="boxSelect && boxSelect.curveId === curve.id"
              class="motion-select-box"
              :style="{ left: `${boxSelect.left * 100}%`, width: `${boxSelect.width * 100}%` }"
            ></div>
            <i
              v-for="(key, index) in curve.keys"
              :key="index"
              class="motion-key"
              :class="{ active: selectedId === curve.id && isKeySelected(index) }"
              :style="{ left: `${key.t * 100}%` }"
              @pointerdown="startDrag($event, curve, index)"
            ></i>
          </div>
        </div>
        <p v-if="!curves.length" class="motion-empty motion-empty-wide">左侧点一个参数开始编排；双击轨道添加关键帧，拖动框选批量操作</p>
      </div>
    </div>
    <el-dialog v-model="mappingVisible" title="动捕映射" width="680px">
      <p class="motion-hint">
        视频动捕先跑人脸再跑身体/手臂；人脸上半身入镜、正对镜头效果最好。配置按皮肤自动保存，也可导出为模板跨模型复用。
      </p>
      <div class="motion-filter">
        <span class="motion-filter-label">One Euro 平滑</span>
        <span class="motion-filter-name">稳定性</span>
        <el-slider v-model="captureSettings.filter.minCutoff" :min="0.5" :max="3" :step="0.1" size="small" class="motion-filter-slider" />
        <span class="motion-filter-name">响应</span>
        <el-slider v-model="captureSettings.filter.beta" :min="0" :max="5" :step="0.1" size="small" class="motion-filter-slider" />
        <el-button size="small" @click="exportMappingTemplate">导出模板</el-button>
        <el-button size="small" @click="templateInput?.click()">导入模板</el-button>
        <input ref="templateInput" type="file" accept="application/json,.json" class="motion-file-input" @change="importMappingTemplate" />
      </div>
      <div class="motion-mapping">
        <div v-for="mapping in captureSettings.mappings" :key="mapping.key" class="motion-mapping-row">
          <el-switch v-model="mapping.enabled" size="small" />
          <span class="motion-mapping-label">{{ featureDef(mapping.key)?.label ?? mapping.key }}</span>
          <span class="motion-mapping-raw">{{ featureDef(mapping.key)?.rawHint }}</span>
          <el-select
            v-model="mapping.target"
            size="small"
            filterable
            clearable
            placeholder="目标参数"
            class="motion-mapping-target"
          >
            <el-option v-for="param in allParams" :key="param.id" :label="`${param.name || param.id}（${param.id}）`" :value="param.id" />
          </el-select>
          <el-input-number v-model="mapping.gain" :min="0" :max="100" :step="0.05" size="small" controls-position="right" class="motion-mapping-gain" />
          <el-switch v-model="mapping.invert" size="small" active-text="反向" />
          <el-slider
            v-model="mapping.inertia"
            :min="0"
            :max="1"
            :step="0.05"
            size="small"
            class="motion-mapping-inertia"
            title="惯性：0 无，1 最强"
          />
        </div>
      </div>
    </el-dialog>
  </section>
</template>

<style scoped>
.motion-editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.motion-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.motion-file-input {
  display: none;
}
.motion-unit {
  color: #6b7690;
  font-size: 12px;
}
.motion-body {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 14px;
  height: clamp(480px, 58vh, 720px);
  min-height: 480px;
}
.motion-params {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.motion-param-list {
  overflow: auto;
  flex: 1;
  min-height: 0;
  border: 1px solid #eef1f7;
  border-radius: 10px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.motion-param {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.motion-param:hover {
  background: #f6f7fb;
}
.motion-param.active {
  border-color: #d9d5fb;
  background: #f5f3ff;
}
.motion-param-name {
  color: #2b3345;
  font-size: 12px;
}
.motion-param-id {
  color: #98a2b5;
  font-size: 11px;
}
.motion-stage {
  position: relative;
  border: 1px solid #eef1f7;
  border-radius: 12px;
  background: #f7f8fc;
  overflow: hidden;
  min-height: 0;
}
.motion-canvas-host {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.motion-canvas-host :deep(canvas) {
  width: 100% !important;
  height: 100% !important;
  object-fit: contain;
}
.motion-capture-preview {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #10131c;
}
.motion-error {
  position: absolute;
  left: 12px;
  bottom: 10px;
  margin: 0;
  color: #e05656;
  font-size: 12px;
}
.motion-timeline {
  border: 1px solid #eef1f7;
  border-radius: 12px;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.motion-transport {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.motion-time {
  color: #5b6478;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.motion-tracks {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.motion-track {
  display: grid;
  grid-template-columns: 170px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}
.motion-track-name {
  position: relative;
  padding: 5px 22px 5px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: #f6f7fb;
  color: #2b3345;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.motion-track-name.active {
  border-color: #d9d5fb;
  background: #f5f3ff;
}
.motion-track-del {
  position: absolute;
  right: 6px;
  top: 3px;
  font-style: normal;
  color: #c2c8d6;
}
.motion-track-del:hover {
  color: #e05656;
}
.motion-lane {
  position: relative;
  height: 30px;
  border-radius: 8px;
  background: #f7f8fc;
  border: 1px solid #eef1f7;
  cursor: crosshair;
  overflow: hidden;
}
.motion-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #7b6ef6;
  pointer-events: none;
}
.motion-select-box {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgba(123, 110, 246, 0.15);
  border: 1px solid rgba(123, 110, 246, 0.5);
  border-radius: 4px;
  pointer-events: none;
}
.motion-key {
  position: absolute;
  top: 50%;
  width: 9px;
  height: 9px;
  margin-left: -4.5px;
  margin-top: -4.5px;
  border-radius: 50%;
  background: #fff;
  border: 2px solid #7b6ef6;
  cursor: grab;
}
.motion-key.active {
  background: #7b6ef6;
}
.motion-empty {
  margin: 4px 2px;
  color: #98a2b5;
  font-size: 12px;
}
.motion-empty-wide {
  grid-column: 1 / -1;
}
.motion-hint {
  margin: 0 0 10px;
  color: #6b7690;
  font-size: 12px;
  line-height: 1.6;
}
.motion-mapping {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 50vh;
  overflow: auto;
}
.motion-mapping-row {
  display: grid;
  grid-template-columns: 40px 80px 64px minmax(0, 1fr) 104px 64px 90px;
  gap: 8px;
  align-items: center;
}
.motion-filter {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.motion-filter-label {
  color: #2b3345;
  font-size: 12px;
  font-weight: 600;
}
.motion-filter-name {
  color: #6b7690;
  font-size: 12px;
}
.motion-filter-slider {
  width: 140px;
}
.motion-mapping-label {
  color: #2b3345;
  font-size: 12px;
}
.motion-mapping-raw {
  color: #98a2b5;
  font-size: 11px;
}
.motion-mapping-target {
  width: 100%;
}
.motion-mapping-gain {
  width: 104px;
}
.motion-mapping-inertia {
  width: 90px;
}
@media (max-width: 980px) {
  .motion-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
