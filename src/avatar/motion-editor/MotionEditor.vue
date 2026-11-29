<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { emit } from "@tauri-apps/api/event";
import { ElMessage } from "element-plus";

import { api } from "../../api";
import { loadLive2dState, modelFileUrl, stemOf } from "../link";
import type { Live2dModelInfo, Live2dUiState } from "../../types";
import type { AvatarLive2DModel } from "../live2d";
import type { ActingChannel, ActingModelProfile, ChannelValues, CustomEmotionPreset } from "../acting/types";
import { builtinEmotionBaseline, emotionBaseline, listEmotionOptions } from "../acting/emotions";
import { buildActingProfile, denormalize } from "../acting/parameters";
import {
  parseExp3,
  serializeExp3,
  type Exp3BlendMode,
  type Exp3Parameter,
} from "./core/exp3";
import {
  collectAllParams,
  collectEditableParams,
  describeMotionParam,
  filterBoundEditableParams,
  motionParamCategory,
  motionParamLabel,
  type EditableParam,
} from "./core/params";
import ParameterPalette from "./ParameterPalette.vue";
import AiMotionDialog from "./AiMotionDialog.vue";
import DanceStudio from "./DanceStudio.vue";
import {
  parseAiMotionPlan,
  referenceMotionForMode,
  type AiMotionChatMessage,
  type AiMotionGeneratePayload,
  type AiMotionParameter,
} from "./core/ai-motion";
import { createParameterPreset, type MotionPresetKind } from "./core/presets";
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

export type EditorAssetMode = "expression" | "emotion" | "motion" | "dance";

const props = withDefaults(
  defineProps<{
    mode?: EditorAssetMode;
    preferredModelId?: string;
    customEmotions?: CustomEmotionPreset[];
  }>(),
  {
    mode: "motion",
    preferredModelId: "",
    customEmotions: () => [],
  },
);

const editorEmit = defineEmits<{
  "update:mode": [mode: EditorAssetMode];
  "save-custom-emotions": [presets: CustomEmotionPreset[]];
}>();

const editorMode = ref<EditorAssetMode>(props.mode);

const EMOTION_CHANNEL_FIELDS: ReadonlyArray<{ channel: ActingChannel; label: string; group: string }> = [
  { channel: "mouthForm", label: "嘴型变化（微笑/撅嘴）", group: "面部与情绪" },
  { channel: "eyeOpenL", label: "左眼开合", group: "面部与情绪" },
  { channel: "eyeOpenR", label: "右眼开合", group: "面部与情绪" },
  { channel: "browY_L", label: "左眉上下", group: "面部与情绪" },
  { channel: "browY_R", label: "右眉上下", group: "面部与情绪" },
  { channel: "browAngle_L", label: "左眉角度", group: "面部与情绪" },
  { channel: "browAngle_R", label: "右眉角度", group: "面部与情绪" },
  { channel: "gazeX", label: "视线左右", group: "视线" },
  { channel: "gazeY", label: "视线上下", group: "视线" },
  { channel: "headYaw", label: "头部左右转向", group: "头部与身体" },
  { channel: "headPitch", label: "头部抬头 / 低头", group: "头部与身体" },
  { channel: "headRoll", label: "头部左右歪头", group: "头部与身体" },
  { channel: "bodyYaw", label: "身体左右转向", group: "头部与身体" },
  { channel: "bodyRoll", label: "身体左右倾斜", group: "头部与身体" },
  { channel: "breath", label: "呼吸强度", group: "头部与身体" },
];

const state = ref<Live2dUiState | null>(null);
const modelId = ref("");
const params = ref<EditableParam[]>([]);
const allParams = ref<EditableParam[]>([]);
const expressionParams = ref<EditableParam[]>([]);
const captureSettings = ref<CaptureSettings>({ filter: { minCutoff: 1.2, beta: 0.8 }, mappings: [] });
const mappingVisible = ref(false);
const motions = ref<string[]>([]);
const expressions = ref<Array<{ name: string; rel: string }>>([]);
const exprName = ref("自定义表情");
const exprCurves = ref<Exp3Parameter[]>([]);
const selectedExprId = ref("");
const emotionEditId = ref("");
const emotionLabel = ref("新情绪");
const emotionChannels = ref<ChannelValues>({ mouthForm: 0.6, browY_L: 0.25, browY_R: 0.25, headRoll: 0.18 });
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
const aiVisible = ref(false);
const aiBusy = ref(false);
const aiMessages = ref<AiMotionChatMessage[]>([]);
const aiDraftReady = ref(false);
const modelHost = ref<HTMLDivElement>();
const error = ref("");
const previewReadyTick = ref(0);

let player: AvatarLive2DModel | null = null;
let actingProfileCache: ActingModelProfile | null = null;
let resetHotkeyFn: ((model: AvatarLive2DModel) => void) | null = null;
let previewAspect = 0.5;
let previewResizeObserver: ResizeObserver | null = null;
let previewVisibilityObserver: IntersectionObserver | null = null;
const previewVisible = ref(true);
let loadToken = 0;
let playbackTimer = 0;
let lastTick = 0;

const emotionPresetOptions = computed(() => listEmotionOptions(props.customEmotions));

function switchEditorMode(mode: EditorAssetMode): void {
  if (editorMode.value === mode) return;
  editorMode.value = mode;
  editorEmit("update:mode", mode);
}

watch(
  () => props.mode,
  (next) => {
    if (next && next !== editorMode.value) editorMode.value = next;
  },
);

watch(
  () => props.preferredModelId,
  (next) => {
    if (next && next !== modelId.value && state.value?.models.some((item) => item.id === next)) {
      void loadEditor(next);
    }
  },
);

watch(editorMode, () => {
  playing.value = false;
  stopPlaybackTimer();
  player?.resetParameters();
  if (player) resetHotkeyFn?.(player);
  renderPreviewNow();
});

function stopPlaybackTimer(): void {
  if (playbackTimer) window.clearInterval(playbackTimer);
  playbackTimer = 0;
  lastTick = 0;
}

function startPlaybackTimer(): void {
  stopPlaybackTimer();
  if (!playing.value) return;
  lastTick = performance.now();
  // WebView2 在窗口恢复后可能不再交付此前注册的 RAF；固定 30Hz 定时器更可靠，
  // 同时用真实时间差推进，避免定时器抖动导致舞蹈速度忽快忽慢。
  playbackTimer = window.setInterval(tick, 1000 / 30);
}

const modelInfo = computed<Live2dModelInfo | undefined>(() =>
  state.value?.models.find((item) => item.id === modelId.value),
);

const selectedCurve = computed(() => curves.value.find((curve) => curve.id === selectedId.value));

// 映射与滤波配置按皮肤持久化；切换皮肤后 loadEditor 会整组替换，这里只负责落盘。
watch(
  captureSettings,
  (value) => {
    if (modelId.value) saveCaptureSettings(modelId.value, value);
  },
  { deep: true },
);

// 编辑器不跑空闲动画循环；播放、拖动播放头、改关键帧或调整表情/情绪参数时，主动提交真实预览帧。
watch(
  [playhead, curves, exprCurves, emotionChannels],
  () => {
    renderPreviewNow();
  },
  { deep: true },
);

watch(previewVisible, (visible) => {
  if (!visible) return;
  fitPreview();
  if (playing.value && !playbackTimer) startPlaybackTimer();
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

const presetKind = ref<MotionPresetKind>("swing");

function playPresetFromStart(): void {
  playhead.value = 0;
  playing.value = true;
  startPlaybackTimer();
}

function addCurve(param: EditableParam): void {
  if (editorMode.value === "expression") {
    addExpressionParam(param);
    return;
  }
  if (curves.value.some((curve) => curve.id === param.id)) {
    selectedId.value = param.id;
    selection.value = [];
    if (!playing.value) playPresetFromStart();
    return;
  }
  const runtime = aiParameterCatalog().find((item) => item.id === param.id);
  curves.value.push({
    id: param.id,
    name: motionParamLabel(param),
    keys: createParameterPreset({
      id: param.id,
      category: motionParamCategory(param),
      min: runtime?.min,
      max: runtime?.max,
      defaultValue: runtime?.defaultValue,
    }, "swing"),
  });
  selectedId.value = param.id;
  selection.value = [];
  presetKind.value = "swing";
  playPresetFromStart();
}

function runtimeParamBounds(id: string): { min: number; max: number; defaultValue: number } {
  const runtime = (player as unknown as {
    parameters?: {
      ids?: ArrayLike<string>;
      minimumValues?: ArrayLike<number>;
      maximumValues?: ArrayLike<number>;
      defaultValues?: ArrayLike<number>;
    };
  } | null)?.parameters;
  const idx = runtime?.ids ? Array.prototype.indexOf.call(runtime.ids, id) : -1;
  if (idx < 0) return { min: -1, max: 1, defaultValue: 0 };
  return {
    min: Number.isFinite(runtime?.minimumValues?.[idx]) ? runtime!.minimumValues![idx] : -1,
    max: Number.isFinite(runtime?.maximumValues?.[idx]) ? runtime!.maximumValues![idx] : 1,
    defaultValue: Number.isFinite(runtime?.defaultValues?.[idx]) ? runtime!.defaultValues![idx] : 0,
  };
}

function paramDisplayName(id: string): string {
  const found = allParams.value.find((param) => param.id === id);
  return found ? motionParamLabel(found) : id;
}

function addExpressionParam(param: EditableParam): void {
  if (exprCurves.value.some((item) => item.id === param.id)) {
    selectedExprId.value = param.id;
    return;
  }
  const bounds = runtimeParamBounds(param.id);
  const initialValue =
    /^key\d*$/i.test(param.id) || (bounds.min === 0 && bounds.max > 0)
      ? bounds.max
      : bounds.min < 0 && bounds.max > 0
        ? Number((bounds.max * 0.6).toFixed(3))
        : bounds.max;
  exprCurves.value.push({ id: param.id, value: initialValue, blend: "Add" });
  selectedExprId.value = param.id;
}

function removeExpressionParam(id: string): void {
  exprCurves.value = exprCurves.value.filter((item) => item.id !== id);
  if (selectedExprId.value === id) selectedExprId.value = exprCurves.value[0]?.id ?? "";
}

function newExpressionDraft(): void {
  exprCurves.value = [];
  selectedExprId.value = "";
  exprName.value = "未命名表情";
  player?.resetParameters();
  if (player) resetHotkeyFn?.(player);
  renderPreviewNow();
  ElMessage.success("已新建空白表情，点击左侧部位或挂件参数即可加入");
}

function clearExpressionDraft(): void {
  exprCurves.value = [];
  selectedExprId.value = "";
  player?.resetParameters();
  if (player) resetHotkeyFn?.(player);
  renderPreviewNow();
}

async function importExpression(rel: string): Promise<void> {
  const info = modelInfo.value;
  if (!info || !state.value || !rel) return;
  const rawUrl = modelFileUrl(state.value, info, rel);
  const url = `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${Date.now()}`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const doc = parseExp3(await response.json());
    exprCurves.value = doc.parameters.map((item) => ({ ...item }));
    exprName.value = stemOf(rel);
    selectedExprId.value = exprCurves.value[0]?.id ?? "";
    renderPreviewNow();
    ElMessage.success(`已载入表情 ${exprName.value}（${exprCurves.value.length} 项参数）`);
  } catch (importError) {
    ElMessage.error(`载入表情失败：${String(importError)}`);
  }
}

async function exportExpression(): Promise<void> {
  if (!modelId.value) return;
  if (!exprCurves.value.length) {
    ElMessage.warning("请至少添加一条表情参数");
    return;
  }
  const name = exprName.value.trim();
  if (!name) {
    ElMessage.warning("请填写表情名");
    return;
  }
  try {
    const json = JSON.stringify(
      serializeExp3({
        type: "Live2D Expression",
        parameters: exprCurves.value.map((item) => ({ ...item })),
      }),
    );
    const rel = await api.saveExp3(modelId.value, name, json);
    state.value = (await loadLive2dState(true)) ?? state.value;
    const data = await api.readMotionEditorModel(modelId.value);
    motions.value = data.motions;
    if (data.expressions) expressions.value = data.expressions;
    await emit("avatar-expression-updated", { modelId: modelId.value, name, rel });
    ElMessage.success(`已导出表情 ${rel}，表情列表已同步`);
  } catch (exportError) {
    ElMessage.error(`导出表情失败：${String(exportError)}`);
  }
}

function importEmotionPreset(id: string): void {
  const opt = emotionPresetOptions.value.find((item) => item.value === id);
  if (!opt) return;
  emotionEditId.value = id;
  emotionLabel.value = opt.label;
  emotionChannels.value = { ...emotionBaseline(id) };
  renderPreviewNow();
}

function newEmotionDraft(): void {
  emotionEditId.value = "";
  emotionLabel.value = "新情绪";
  emotionChannels.value = { mouthForm: 0.5, browY_L: 0.25, browY_R: 0.25, headRoll: 0.16 };
  renderPreviewNow();
}

function resetEmotionValues(): void {
  if (emotionEditId.value && !emotionPresetOptions.value.find((item) => item.value === emotionEditId.value)?.custom) {
    emotionChannels.value = { ...builtinEmotionBaseline(emotionEditId.value) };
  } else {
    emotionChannels.value = {};
  }
  renderPreviewNow();
}

function updateEmotionChannel(channel: ActingChannel, value: number): void {
  const next = { ...emotionChannels.value };
  if (Math.abs(value) < 0.005) {
    delete next[channel];
  } else {
    next[channel] = Number(value.toFixed(2));
  }
  emotionChannels.value = next;
}

function saveEmotionPreset(): void {
  const label = emotionLabel.value.trim();
  if (!label) {
    ElMessage.warning("请填写情绪名称");
    return;
  }
  const hasAny = Object.values(emotionChannels.value).some(
    (v) => typeof v === "number" && Math.abs(v) > 0.001,
  );
  if (!hasAny) {
    ElMessage.warning("请至少调节一个非零通道数值");
    return;
  }
  const id = emotionEditId.value || `custom-${Date.now().toString(36)}`;
  const channels: ChannelValues = {};
  for (const field of EMOTION_CHANNEL_FIELDS) {
    const val = emotionChannels.value[field.channel];
    if (typeof val === "number" && Number.isFinite(val)) {
      channels[field.channel] = Math.min(1, Math.max(-1, Number(val.toFixed(3))));
    }
  }
  const existing = [...(props.customEmotions ?? [])];
  const idx = existing.findIndex((item) => item.id === id);
  const preset: CustomEmotionPreset = { id, label, channels };
  if (idx >= 0) existing[idx] = preset;
  else existing.push(preset);
  emotionEditId.value = id;
  editorEmit("save-custom-emotions", existing);
  ElMessage.success(`已保存情绪「${label}」，皮肤管理页已同步`);
}

function deleteOrRevertEmotion(): void {
  if (!emotionEditId.value) return;
  const targetId = emotionEditId.value;
  const next = (props.customEmotions ?? []).filter((item) => item.id !== targetId);
  editorEmit("save-custom-emotions", next);
  const isBuiltin = emotionPresetOptions.value.some((item) => item.value === targetId && !item.custom);
  if (isBuiltin) {
    emotionChannels.value = { ...builtinEmotionBaseline(targetId) };
    ElMessage.success("已恢复该内置情绪默认值");
  } else {
    newEmotionDraft();
    ElMessage.success("已删除自定义情绪");
  }
}

function applySelectedPreset(): void {
  const curve = selectedCurve.value;
  if (!curve) return;
  const parameter = params.value.find((param) => param.id === curve.id);
  const runtime = aiParameterCatalog().find((item) => item.id === curve.id);
  if (!parameter || !runtime) {
    ElMessage.warning("该轨道不在当前可编辑参数目录中，不能套用部位预设");
    return;
  }
  curve.keys = createParameterPreset(runtime, presetKind.value);
  selection.value = [];
  playPresetFromStart();
}

function resetCharacter(): void {
  playing.value = false;
  stopPlaybackTimer();
  playhead.value = 0;
  selection.value = [];
  player?.resetParameters();
  fitPreview();
}

function clearMotion(): void {
  curves.value = [];
  selectedId.value = "";
  keyClipboard.value = [];
  aiDraftReady.value = false;
  resetCharacter();
  ElMessage.success("已清除关键帧，人物已恢复初始状态");
}

function newMotion(): void {
  curves.value = [];
  selectedId.value = "";
  keyClipboard.value = [];
  duration.value = 6;
  fps.value = 60;
  loop.value = false;
  interpolation.value = "bezier";
  actionName.value = "未命名动作";
  aiVisible.value = false;
  aiMessages.value = [];
  aiDraftReady.value = false;
  resetCharacter();
  ElMessage.success("已新建空白动作，点击左侧部位即可加入预设");
}

function removeCurve(id: string): void {
  curves.value = curves.value.filter((curve) => curve.id !== id);
  if (selectedId.value === id) {
    selectedId.value = "";
    selection.value = [];
  }
  // 被删除轨道也要回默认值，否则人物会停在最后一帧。
  player?.resetParameters();
  renderPreviewNow();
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

function resetRawParametersBaseline(target: AvatarLive2DModel): void {
  const runtime = (target as unknown as {
    parameters?: {
      ids?: ArrayLike<string>;
      defaultValues?: ArrayLike<number>;
      minimumValues?: ArrayLike<number>;
      count?: number;
    };
  }).parameters;
  if (!runtime?.ids) return;
  const count = runtime.count ?? runtime.ids.length;
  for (let i = 0; i < count; i += 1) {
    const id = runtime.ids[i];
    const baseline = /^key\d*$/i.test(id)
      ? (runtime.minimumValues?.[i] ?? 0)
      : (runtime.defaultValues?.[i] ?? 0);
    target.setParameterRaw(id, baseline);
  }
}

function applyPreview(): void {
  if (!player) return;
  if (editorMode.value === "dance") {
    resetRawParametersBaseline(player);
    resetHotkeyFn?.(player);
    return;
  }
  if (editorMode.value === "expression") {
    resetRawParametersBaseline(player);
    for (const item of exprCurves.value) {
      const bounds = runtimeParamBounds(item.id);
      let nextVal = item.value;
      if (item.blend === "Add") nextVal = bounds.defaultValue + item.value;
      else if (item.blend === "Multiply") nextVal = bounds.defaultValue * item.value;
      player.setParameterRaw(item.id, Math.min(bounds.max, Math.max(bounds.min, nextVal)));
    }
    return;
  }
  if (editorMode.value === "emotion") {
    resetRawParametersBaseline(player);
    if (!actingProfileCache && modelId.value) {
      actingProfileCache = buildActingProfile(modelId.value, player);
    }
    if (actingProfileCache) {
      for (const [ch, val] of Object.entries(emotionChannels.value)) {
        if (typeof val !== "number" || !Number.isFinite(val)) continue;
        const binding = actingProfileCache.bindings[ch as ActingChannel];
        if (!binding) continue;
        player.setParameterRaw(binding.parameterId, denormalize(binding, val));
      }
    }
    return;
  }
  for (const curve of curves.value) {
    player.setParameterRaw(curve.id, valueAt(curve, playhead.value));
  }
}

function tick(): void {
  if (!playing.value) return;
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

function openAiMotion(): void {
  if (!modelId.value || !params.value.length) {
    ElMessage.warning("请先等待当前模型的参数加载完成");
    return;
  }
  aiVisible.value = true;
  if (!aiMessages.value.length) {
    aiMessages.value.push({
      id: crypto.randomUUID(),
      role: "assistant",
      text: "告诉我动作的感觉、时长和想活动的部位，也可以添加图片或视频参考。生成后先试播，满意了再导出。",
    });
  }
}

/** 参数目录只包含当前安全白名单；运行时范围用于约束 AI 输出与前端二次校验。 */
function aiParameterCatalog(): AiMotionParameter[] {
  const runtime = (player as unknown as {
    parameters?: {
      ids: string[];
      minimumValues: ArrayLike<number>;
      maximumValues: ArrayLike<number>;
      defaultValues: ArrayLike<number>;
    };
  } | null)?.parameters;
  return params.value.map((param) => {
    const index = runtime?.ids.indexOf(param.id) ?? -1;
    const min = index >= 0 ? runtime?.minimumValues[index] : undefined;
    const max = index >= 0 ? runtime?.maximumValues[index] : undefined;
    const defaultValue = index >= 0 ? runtime?.defaultValues[index] : undefined;
    return {
      id: param.id,
      name: motionParamLabel(param),
      group: param.group,
      category: motionParamCategory(param),
      description: describeMotionParam(param),
      ...(Number.isFinite(min) ? { min } : {}),
      ...(Number.isFinite(max) ? { max } : {}),
      ...(Number.isFinite(defaultValue) ? { defaultValue } : {}),
    };
  });
}

async function generateAiMotion(payload: AiMotionGeneratePayload): Promise<void> {
  if (aiBusy.value || !modelId.value) return;
  const generatingModel = modelId.value;
  const catalog = aiParameterCatalog();
  const referenceMotion = referenceMotionForMode(payload.mode, curves.value, duration.value);
  const prompt = payload.prompt.trim() || "参考附件中的姿态与动作顺序，创建自然、可循环的动作";
  aiVisible.value = true;
  aiBusy.value = true;
  aiDraftReady.value = false;
  aiMessages.value.push({
    id: crypto.randomUUID(),
    role: "user",
    text: `${payload.mode === "create" ? "【新建动作】" : "【修改当前】"}${prompt}${payload.attachmentNames.length ? `\n参考附件：${payload.attachmentNames.join("、")}` : ""}`,
  });
  try {
    const raw = await api.generateMotionAi({
      prompt,
      parameterCatalog: JSON.stringify(catalog),
      referenceMotion,
      images: payload.images,
    });
    // 请求期间换皮肤时丢弃旧结果，不能把旧模型曲线写进新模型。
    if (modelId.value !== generatingModel) return;
    // 先完整解析和校验，再一次替换草稿；失败时原时间轴完全不动。
    const plan = parseAiMotionPlan(raw, catalog);
    const nextCurves = plan.curves.map((curve) => ({
      id: curve.id,
      name: motionParamLabel(params.value.find((param) => param.id === curve.id) ?? { id: curve.id, name: curve.id, group: "" }),
      keys: curve.keys,
    }));
    playing.value = false;
    stopPlaybackTimer();
    // AI 草稿未包含的参数不能沿用上一次生成结果的最后一帧。
    player?.resetParameters();
    curves.value = nextCurves;
    duration.value = plan.duration;
    loop.value = plan.loop;
    interpolation.value = plan.interpolation;
    actionName.value = plan.name;
    playhead.value = 0;
    selectedId.value = nextCurves[0]?.id ?? "";
    selection.value = [];
    aiDraftReady.value = true;
    aiMessages.value.push({
      id: crypto.randomUUID(),
      role: "assistant",
      text: `${plan.summary}\n已生成 ${nextCurves.length} 条曲线，时长 ${plan.duration.toFixed(1)} 秒。${plan.warnings.length ? `\n${plan.warnings.join("；")}` : ""}\n点击“查看并试播”，或继续描述要调整的地方。`,
    });
  } catch (generateError) {
    if (modelId.value !== generatingModel) return;
    const detail = String(generateError);
    aiMessages.value.push({
      id: crypto.randomUUID(),
      role: "assistant",
      error: true,
      text: `生成失败，当前时间轴未修改：${detail}${payload.images.length ? "\n如果当前模型不支持图片输入，请换支持视觉的模型，或移除附件后只用文字生成。" : ""}`,
    });
  } finally {
    if (modelId.value === generatingModel) aiBusy.value = false;
  }
}

function previewAiMotion(): void {
  if (!aiDraftReady.value) return;
  aiVisible.value = false;
  playhead.value = 0;
  playing.value = true;
  fitPreview();
  startPlaybackTimer();
}

async function loadEditor(modelKey: string): Promise<void> {
  modelId.value = modelKey;
  curves.value = [];
  selectedId.value = "";
  exprCurves.value = [];
  selectedExprId.value = "";
  params.value = [];
  allParams.value = [];
  expressionParams.value = [];
  motions.value = [];
  expressions.value = [];
  aiVisible.value = false;
  aiBusy.value = false;
  aiMessages.value = [];
  aiDraftReady.value = false;
  error.value = "";
  const info = state.value?.models.find((item) => item.id === modelKey);
  if (!info || !state.value) return;
  try {
    const data = await api.readMotionEditorModel(modelKey);
    params.value = collectEditableParams(data.cdi);
    allParams.value = collectAllParams(data.cdi);
    expressionParams.value = [...allParams.value];
    motions.value = data.motions;
    expressions.value =
      data.expressions ??
      info.expressions.map((rel) => ({ name: stemOf(rel), rel }));
    captureSettings.value = loadCaptureSettings(modelKey, allParams.value.map((param) => param.id));
  } catch (loadError) {
    error.value = String(loadError);
  }
  actingProfileCache = null;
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
        // 编排预览必须完全由时间轴驱动。模型自带的物理、呼吸、眨眼和指针跟随
        // 会在 applyPreview 后重写标准头部/身体参数（例如本模型的舞蹈01～03），
        // 导致时间正常推进而人物保持中立姿势；这些自动层只在编辑器关闭。
        enableMotion: false,
        enableExpression: false,
        enableMovement: false,
        enablePhysics: false,
        enableBreath: false,
        enableEyeblink: false,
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
    resetHotkeyFn = live2d.resetHotkeyParams;
    live2d.resetHotkeyParams(next);
    actingProfileCache = buildActingProfile(info.id, next);
    const runtimeParams = (next as unknown as {
      parameters?: { ids?: ArrayLike<string>; keyCounts?: ArrayLike<number> };
    }).parameters;
    params.value = filterBoundEditableParams(params.value, runtimeParams);
    expressionParams.value = filterBoundEditableParams(allParams.value, runtimeParams);
    // 上游 updateCamera 会在旧矩阵上重复缩放/平移；手动逐帧预览必须先从单位矩阵算起，
    // 否则每次 applyPreview 都会让角色持续漂移，最终飞出画布，看起来像“人物不动了”。
    const baseCameraUpdate = next.updateCamera.bind(next);
    next.updateCamera = () => {
      next.viewMatrix.loadIdentity();
      baseCameraUpdate();
    };
    // 上游整帧更新末尾会 loadParameters()，恢复帧开始时保存的参数快照。
    // 必须在 next.update() 前写入，让快照包含当前关键帧；若只在 cubismModel.update()
    // 前注入，核心虽然计算了一次新姿势，随后参数仍会被旧快照覆盖，画面看起来不动。
    const baseUpdate = next.update.bind(next);
    next.update = () => {
      applyPreview();
      baseUpdate();
    };
    player = next;
    previewVisible.value = true;
    previewAspect = live2d.modelAspect(next);
    // 首帧先完整绘制并居中，再限制后续手动预览帧率，避免高刷屏反复全量重绘。
    fitPreview();
    live2d.limitFrameRate(next, 30);
    previewReadyTick.value += 1;
    previewResizeObserver = new ResizeObserver(() => {
      if (mount.clientWidth <= 0 || mount.clientHeight <= 0) return;
      fitPreview();
      // 尺寸变化必须立即得到新帧，不能被限帧窗口吞掉。
      live2d.renderNow(next);
      previewReadyTick.value += 1;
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
  actingProfileCache = null;
  player?.destroy();
  player = null;
  const mount = modelHost.value;
  if (mount) mount.querySelectorAll("canvas").forEach((canvas) => canvas.remove());
}

async function importMotion(name: string): Promise<void> {
  const info = modelInfo.value;
  if (!info || !state.value) return;
  const rawUrl = modelFileUrl(state.value, info, `Animation/${name}.motion3.json`);
  const url = `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${Date.now()}`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const doc = parseMotion3(await response.json());
    playing.value = false;
    stopPlaybackTimer();
    playhead.value = 0;
    // 新动作未包含的参数必须回默认值，否则上一个动作的手臂/腿部姿势会残留并叠加。
    player?.resetParameters();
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
    // 动作载入会触发参数提交；同步重建零位并自动播放，避免载入后停在第 0 帧看起来像“不动”。
    fitPreview();
    playPresetFromStart();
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
    const rel =
      modelInfo.value?.motions.find((item) => stemOf(item) === name) ??
      `Animation/${name}.motion3.json`;
    await emit("avatar-motion-updated", { modelId: modelId.value, name, rel });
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
    // 动捕结果同样是一份完整新草稿，不能叠加旧动作未覆盖的参数。
    player?.resetParameters();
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

function captureLive2dCanvas(): { canvas: HTMLCanvasElement; width: number; height: number } | null {
  const mount = modelHost.value;
  const canvas = mount?.querySelector<HTMLCanvasElement>("canvas.motion-canvas");
  if (!canvas || !player) return null;
  if (canvas.width < 480 || canvas.height < 480) {
    const w = 900;
    const h = 1200;
    canvas.width = w;
    canvas.height = h;
    player.resize();
    player.scale = Math.min(1, ((w / h) * 0.98) / previewAspect);
    player.x = w / 2;
    player.y = 0;
    renderPreviewNow();
    player.centerModel();
  }
  renderPreviewNow();
  return { canvas, width: canvas.width, height: canvas.height };
}

async function onDancesChanged(): Promise<void> {
  state.value = (await loadLive2dState(true)) ?? state.value;
  await emit("avatar-dances-updated", { modelId: modelId.value });
}

onMounted(async () => {
  try {
    state.value = await api.getLive2dState();
    if (state.value.models.length) {
      const targetId =
        props.preferredModelId &&
        state.value.models.some((item) => item.id === props.preferredModelId)
          ? props.preferredModelId
          : state.value.currentModelId || state.value.models[0].id;
      await loadEditor(targetId);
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
      <div class="editor-head-left">
        <div class="panel-title">动作编排</div>
        <div class="editor-mode-tabs">
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ active: editorMode === 'expression' }"
            @click="switchEditorMode('expression')"
          >
            表情
          </button>
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ active: editorMode === 'emotion' }"
            @click="switchEditorMode('emotion')"
          >
            情绪
          </button>
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ active: editorMode === 'motion' }"
            @click="switchEditorMode('motion')"
          >
            动作
          </button>
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ active: editorMode === 'dance' }"
            @click="switchEditorMode('dance')"
          >
            舞蹈
          </button>
        </div>
      </div>
      <div class="motion-toolbar">
        <el-select v-model="modelId" size="small" style="width: 160px" @change="loadEditor">
          <el-option v-for="item in state?.models ?? []" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>

        <!-- 舞蹈工具栏 -->
        <template v-if="editorMode === 'dance'">
          <span class="motion-unit">支持导出绿幕底图与提示词，导入绿幕 MP4 / 透明 WebM 并自动脚底对齐</span>
        </template>

        <!-- 表情工具栏 -->
        <template v-else-if="editorMode === 'expression'">
          <el-select
            v-if="expressions.length"
            placeholder="载入现有表情"
            size="small"
            style="width: 150px"
            @change="importExpression"
          >
            <el-option v-for="item in expressions" :key="item.rel" :label="item.name" :value="item.rel" />
          </el-select>
          <el-input v-model="exprName" size="small" style="width: 150px" placeholder="表情名" />
          <el-button size="small" @click="newExpressionDraft">＋ 新增表情</el-button>
          <el-button size="small" type="danger" plain @click="clearExpressionDraft">清除</el-button>
          <el-button type="primary" size="small" @click="exportExpression">导出表情</el-button>
        </template>

        <!-- 情绪工具栏 -->
        <template v-else-if="editorMode === 'emotion'">
          <el-select
            placeholder="载入现有情绪"
            size="small"
            style="width: 150px"
            :model-value="emotionEditId || undefined"
            @change="importEmotionPreset"
          >
            <el-option
              v-for="item in emotionPresetOptions"
              :key="item.value"
              :label="item.overridden ? `${item.label}（已微调）` : item.custom ? `${item.label}（自定义）` : item.label"
              :value="item.value"
            />
          </el-select>
          <el-input v-model="emotionLabel" size="small" style="width: 140px" placeholder="情绪名称" />
          <el-button size="small" @click="newEmotionDraft">＋ 新增情绪</el-button>
          <el-button size="small" @click="resetEmotionValues">重置数值</el-button>
          <el-button
            v-if="emotionEditId && (customEmotions?.some((item) => item.id === emotionEditId) ?? false)"
            size="small"
            type="danger"
            plain
            @click="deleteOrRevertEmotion"
          >
            {{ emotionPresetOptions.find((item) => item.value === emotionEditId)?.custom ? "删除情绪" : "恢复默认" }}
          </el-button>
          <el-button type="primary" size="small" @click="saveEmotionPreset">保存情绪</el-button>
        </template>

        <!-- 动作工具栏 -->
        <template v-else>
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
          <el-button size="small" title="新建空白草稿并恢复人物初始状态" @click="newMotion">＋ 新增动作</el-button>
          <el-button size="small" type="danger" plain title="清除全部轨道和关键帧，恢复人物初始状态" @click="clearMotion">清除</el-button>
          <el-button type="primary" plain size="small" @click="openAiMotion">✦ AI 创建动作</el-button>
          <el-button size="small" :loading="captureBusy" @click="videoInput?.click()">
            {{ captureBusy ? `识别中 ${Math.round(captureProgress * 100)}%` : "视频动捕" }}
          </el-button>
          <input ref="videoInput" type="file" accept="video/*" class="motion-file-input" @change="onVideoPicked" />
          <el-button size="small" @click="mappingVisible = true">动捕映射</el-button>
          <el-button type="primary" size="small" @click="exportMotion">导出动作</el-button>
        </template>
      </div>
    </div>
    <DanceStudio
      v-if="editorMode === 'dance'"
      :state="state"
      :model="modelInfo ?? null"
      :expressions="expressions"
      :preview-ready-tick="previewReadyTick"
      :capture-live2d-canvas="captureLive2dCanvas"
      @dances-changed="onDancesChanged"
    />
    <div
      v-show="editorMode !== 'dance'"
      class="motion-body"
      :class="{ 'is-emotion-mode': editorMode === 'emotion' }"
    >
      <ParameterPalette
        v-if="editorMode !== 'emotion'"
        :params="editorMode === 'expression' ? expressionParams : params"
        :active-ids="editorMode === 'expression' ? exprCurves.map((item) => item.id) : curves.map((curve) => curve.id)"
        @select="addCurve"
      />
      <aside v-else class="motion-params emotion-channel-panel">
        <div class="motion-guide">
          <div class="motion-guide-title"><span>情绪调参</span><span class="motion-guide-badge">实时同步</span></div>
          <p>拖动下方微表情与姿态通道即可在右侧实时看效果。保存后会同步到「AI 拟人驱动 → 情绪」，并作为 AI 说话/互动基线。</p>
        </div>
        <div class="emotion-channel-list">
          <div v-for="field in EMOTION_CHANNEL_FIELDS" :key="field.channel" class="emotion-channel-row">
            <div class="emotion-channel-head">
              <span>{{ field.label }}</span>
              <span class="emotion-channel-val">{{ (emotionChannels[field.channel] ?? 0).toFixed(2) }}</span>
            </div>
            <el-slider
              :model-value="emotionChannels[field.channel] ?? 0"
              :min="-1"
              :max="1"
              :step="0.05"
              size="small"
              @update:model-value="updateEmotionChannel(field.channel, Number($event))"
            />
          </div>
        </div>
      </aside>
      <div class="motion-stage">
        <div ref="modelHost" class="motion-canvas-host"></div>
        <canvas v-show="capturePreview && editorMode === 'motion'" ref="captureCanvas" class="motion-capture-preview"></canvas>
        <p v-if="error" class="motion-error">{{ error }}</p>
      </div>
    </div>
    <div v-if="editorMode === 'expression'" class="motion-timeline">
      <div class="motion-tracks">
        <div v-for="item in exprCurves" :key="item.id" class="expr-param-row">
          <button
            class="motion-track-name"
            :class="{ active: selectedExprId === item.id }"
            @click="selectedExprId = item.id"
          >
            {{ paramDisplayName(item.id) }}
            <i class="motion-track-del" @click.stop="removeExpressionParam(item.id)">×</i>
          </button>
          <el-select v-model="item.blend" size="small" style="width: 100px">
            <el-option label="叠加 Add" value="Add" />
            <el-option label="覆盖 Overwrite" value="Overwrite" />
            <el-option label="正片叠底 Multiply" value="Multiply" />
          </el-select>
          <el-slider
            v-model="item.value"
            :min="runtimeParamBounds(item.id).min"
            :max="runtimeParamBounds(item.id).max"
            :step="Math.abs(runtimeParamBounds(item.id).max - runtimeParamBounds(item.id).min) > 5 ? 0.5 : 0.05"
            size="small"
            class="expr-param-slider"
          />
          <el-input-number
            v-model="item.value"
            :min="runtimeParamBounds(item.id).min"
            :max="runtimeParamBounds(item.id).max"
            :step="0.1"
            size="small"
            controls-position="right"
            style="width: 104px"
          />
        </div>
        <p v-if="!exprCurves.length" class="motion-empty motion-empty-wide">
          点击左侧面部/挂件参数即可加入当前表情；也可以在上方载入已有 .exp3.json 修改后导出
        </p>
      </div>
    </div>
    <div v-else-if="editorMode === 'motion'" class="motion-timeline">
      <div class="motion-transport">
        <el-button size="small" @click="togglePlay">{{ playing ? "暂停" : "播放" }}</el-button>
        <span class="motion-time">{{ (playhead * duration).toFixed(2) }}s / {{ duration.toFixed(2) }}s</span>
        <span class="motion-unit">关键帧预设</span>
        <el-select
          v-model="presetKind"
          size="small"
          style="width: 118px"
          :disabled="!selectedCurve"
          title="替换选中轨道的关键帧并自动试播"
          @change="applySelectedPreset"
        >
          <el-option label="轻微往复" value="swing" />
          <el-option label="单次动作" value="pulse" />
          <el-option label="保持静止" value="static" />
        </el-select>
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
              :title="`${(key.t * duration).toFixed(2)} 秒 · 参数值 ${key.value}`"
              @pointerdown="startDrag($event, curve, index)"
            ></i>
          </div>
        </div>
        <p v-if="!curves.length" class="motion-empty motion-empty-wide">点击左侧部位会自动加入轻动预设并试播；关键帧记录某时刻的参数值，两点之间自动补间</p>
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
    <AiMotionDialog
      :key="modelId"
      v-model="aiVisible"
      :busy="aiBusy"
      :messages="aiMessages"
      :draft-ready="aiDraftReady"
      :has-motion="curves.length > 0"
      @generate="generateAiMotion"
      @preview="previewAiMotion"
    />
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
.editor-head-left {
  display: flex;
  align-items: center;
  gap: 12px;
}
.editor-mode-tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 999px;
  background: #f1f3fa;
  border: 1px solid #e4e8f4;
}
.editor-mode-btn {
  padding: 4px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #6b7690;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 140ms ease;
}
.editor-mode-btn.active {
  background: #fff;
  color: #5f74d8;
  box-shadow: 0 1px 4px rgba(60, 74, 130, 0.12);
}
.motion-body.is-emotion-mode {
  grid-template-columns: 300px minmax(0, 1fr);
}
.emotion-channel-panel {
  min-height: 0;
}
.emotion-channel-list {
  overflow: auto;
  flex: 1;
  min-height: 0;
  border: 1px solid #eef1f7;
  border-radius: 10px;
  padding: 8px 12px;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.emotion-channel-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.emotion-channel-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #38425a;
}
.emotion-channel-val {
  color: #6b7690;
  font-variant-numeric: tabular-nums;
}
.expr-param-row {
  display: grid;
  grid-template-columns: 170px 104px minmax(0, 1fr) 108px;
  gap: 10px;
  align-items: center;
}
.expr-param-slider {
  padding: 0 6px;
}
.motion-guide {
  padding: 10px 11px;
  border: 1px solid #e2defc;
  border-radius: 10px;
  background: linear-gradient(135deg, #f8f6ff, #f3f7ff);
}
.motion-guide-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #5145a8;
  font-size: 12px;
  font-weight: 700;
}
.motion-guide-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: #e9e4ff;
  color: #7468b7;
  font-size: 10px;
  font-weight: 500;
}
.motion-guide p {
  margin: 6px 0 0;
  color: #65708a;
  font-size: 11px;
  line-height: 1.55;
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
