<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { UnlistenFn } from "@tauri-apps/api/event";

import { startAvatarBurst, startAvatarEffect } from "./effects";
import { CameraFxController, type CameraFxPayload } from "./camera/fx";
import { FlameOverrideController, type FlameBurstPayload, type FlameStatePayload } from "./flame/override";
import { startFlameAura, type FlameAuraHandle } from "./flame/renderer";
import { defaultFlameConfig } from "./flame/types";
import { pluginStageComponent } from "./plugins/registry";
import { providePluginContext } from "./plugins/context";
import { pushSubtitle } from "./plugins/feed";
import PropsOverlay from "./props/PropsOverlay.vue";
import { PropsController } from "./props/controller";
import type { PropActivatePayload } from "./props/types";
import {
  deriveHeadAndMouthAnchor,
  ThrowablePhysicsEngine,
  type StageHeadAnchor,
  type ThrowableSpawnPayload,
} from "./physics/throwable";
import type { BeatFrame } from "./audio/beat";
import type { VitalityState, VitalityStatus } from "./vitality";
import VitalityAuraOverlay from "./VitalityAuraOverlay.vue";
import "./vitalityStage.css";
import { modelFileUrl, normalizeLinkage, stemOf } from "./link";
import DanceOverlay from "./dance/DanceOverlay.vue";
import { measureLive2dAnchorFromCanvas } from "./dance/alignment";
import { normalizeDanceList, type DanceAnchorBox, type DanceAsset, type DancePlayEvent } from "./dance/types";
import { api } from "../api";
import type { AvatarDecoration, ModelView } from "./link";
import type { Live2dModelInfo, Live2dUiState } from "../types";
import type { AvatarLive2DModel } from "./live2d";
import { AvatarPlayback } from "./playback";
import type { MouthFrame } from "../speech";
import { AvatarActingController, defaultSettings as defaultActingSettings } from "./acting/AvatarActingController";
import { setCustomEmotions } from "./acting/emotions";
import type {
  ActingCueKind,
  ActingFrameInput,
  ActingImpulseInput,
  ActingPlan,
  ActingSettings,
  CustomEmotionPreset,
  GazeFollowInput,
} from "./acting/types";
import { computeGazeTarget, normalizeGazeFollowConfig } from "./plugins/gazeFollow";

/**
 * 装扮预览画布：按皮套窗口相同的图层栈等比渲染（含真实 Live2D 角色），并支持拖拽编辑。
 * 直接修改传入的响应式 draft 对象，通过 changed 事件通知上层保存/推送。
 */
const props = defineProps<{
  decorations: AvatarDecoration[];
  modelView: ModelView | null;
  /** 当前皮肤（真实渲染到预览画布）；为空时只显示占位框 */
  modelState: Live2dUiState | null;
  modelInfo: Live2dModelInfo | null;
  /** 当前选中的图层 id（model-selected 时选中角色） */
  selectedId: string;
  modelSelected: boolean;
  /** 预览筛选：背景 / 贴图 / 特效 各自的显示开关 */
  filter: { background: boolean; overlay: boolean; effect: boolean };
  /** 皮套直播窗口打开时预览端静音，避免双端同时出声 */
  danceMuted?: boolean;
  /** Phase 3：直播安全区遮罩 */
  safeZoneMode?: "off" | "tiktok_9_16" | "douyin_9_16" | "bilibili_16_9";
}>();

const emit = defineEmits<{
  select: [id: string];
  "select-model": [];
  "init-model": [];
  changed: [];
}>();

const host = ref<HTMLElement>();
/** 预览内运行的动效：图层 id → { effect, stop } */
const effectRuns = new Map<string, { effect: string; stop: () => void }>();
/** 人物火焰特效：图层 id → FlameAuraHandle */
const flameRuns = new Map<string, FlameAuraHandle>();
/** 行为插件的一次性粒子爆发：临时画布，播完即停 */
const burstCanvas = ref<HTMLCanvasElement>();
let stopBurst: (() => void) | null = null;
/** Phase 1：镜头弹簧特效与临时火焰爆发控制器 */
const burstFlameBehindCanvas = ref<HTMLCanvasElement>();
const burstFlameFrontCanvas = ref<HTMLCanvasElement>();
const burstFlameVisible = ref(false);
const cameraFxController = new CameraFxController();
const flameOverrideController = new FlameOverrideController();
const cameraRigStyle = ref<Record<string, string>>({});
const cameraFlashOpacity = ref(0);
const cameraVignetteOpacity = ref(0);
let cameraFxRaf = 0;
let burstFlameHandle: FlameAuraHandle | null = null;
let burstFlameTimer = 0;
/** Phase 2：2D 物理投掷、漫画头饰气泡、音画律动与活体困倦度 */
const throwCanvas = ref<HTMLCanvasElement>();
const throwEngine = new ThrowablePhysicsEngine();
const propsController = new PropsController();
const activeProps = ref(propsController.sample(performance.now()));
const headPose = ref({ yaw: 0, pitch: 0, roll: 0 });
const activeVitalityStatus = ref<VitalityStatus>("normal");
const activeVitalityIntensity = ref(0);
let beatLevel = 0;
let beatPulse = 0;
let sleepyFactor = 0;
let vitalityStatus: VitalityStatus = "normal";
let vitalityIntensity = 0;
let throwRaf = 0;
let throwLastTs = 0;
let propTimer = 0;

function clearThrowCanvas(): void {
  const canvas = throwCanvas.value;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function stepThrowPhysics(): void {
  throwRaf = 0;
  const canvas = throwCanvas.value;
  const el = host.value;
  if (!canvas || !el || !throwEngine.isActive()) {
    clearThrowCanvas();
    return;
  }
  const now = performance.now();
  const dtSec = throwLastTs > 0 ? Math.min(0.05, Math.max(0.001, (now - throwLastTs) / 1000)) : 1 / 60;
  throwLastTs = now;
  const w = Math.max(1, el.clientWidth);
  const h = Math.max(1, el.clientHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const impacts = throwEngine.step(dtSec, w, h, live2dAnchor.value, now);
  for (const impact of impacts) {
    actingController.applyImpulse(impact.impulse);
  }
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    throwEngine.draw(ctx, w, h);
  }
  if (throwEngine.isActive()) {
    throwRaf = window.requestAnimationFrame(stepThrowPhysics);
  } else {
    clearThrowCanvas();
    throwLastTs = 0;
  }
}

function ensureThrowLoop(): void {
  if (throwRaf || !throwEngine.isActive()) return;
  throwLastTs = performance.now();
  throwRaf = window.requestAnimationFrame(stepThrowPhysics);
}

function refreshProps(now = performance.now()): void {
  const items = propsController.sample(now);
  activeProps.value = items;
  if (items.length > 0 && !propTimer) {
    propTimer = window.setInterval(() => refreshProps(performance.now()), 100);
  } else if (items.length === 0 && propTimer) {
    window.clearInterval(propTimer);
    propTimer = 0;
  }
}

function triggerThrowSpawn(payload: ThrowableSpawnPayload): void {
  const el = host.value;
  const w = Math.max(240, el?.clientWidth ?? 360);
  const h = Math.max(180, el?.clientHeight ?? 480);
  updateLive2dAnchor();
  throwEngine.spawn(payload, w, h, live2dAnchor.value, performance.now());
  ensureThrowLoop();
}

function triggerPropActivate(payload: PropActivatePayload): void {
  updateLive2dAnchor();
  propsController.activate(payload, performance.now());
  refreshProps(performance.now());
}

function stopBurstFlame(): void {
  window.clearTimeout(burstFlameTimer);
  burstFlameTimer = 0;
  burstFlameHandle?.stop();
  burstFlameHandle = null;
  burstFlameVisible.value = false;
}

function stepCameraFx(): void {
  cameraFxRaf = 0;
  const frame = cameraFxController.sample(performance.now());
  if (!frame.active) {
    cameraRigStyle.value = {};
    cameraFlashOpacity.value = 0;
    cameraVignetteOpacity.value = 0;
    return;
  }
  const style: Record<string, string> = {};
  if (frame.transform !== "none") {
    style.transform = frame.transform;
    const el = host.value;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      const ox = Math.min(90, Math.max(10, (headAnchor.value.headX / el.clientWidth) * 100));
      const oy = Math.min(70, Math.max(8, (headAnchor.value.headY / el.clientHeight) * 100));
      style.transformOrigin = `${ox.toFixed(1)}% ${oy.toFixed(1)}%`;
    } else {
      style.transformOrigin = frame.transformOrigin;
    }
  }
  if (frame.filter !== "none") {
    style.filter = frame.filter;
  }
  cameraRigStyle.value = style;
  cameraFlashOpacity.value = frame.flashOpacity;
  cameraVignetteOpacity.value = frame.vignetteOpacity;
  cameraFxRaf = window.requestAnimationFrame(stepCameraFx);
}

function triggerCameraFxEffect(payload: CameraFxPayload): void {
  cameraFxController.trigger(payload, performance.now());
  if (!cameraFxRaf) {
    stepCameraFx();
  }
}

function ensureBurstFlameHandle(): boolean {
  if (flameRuns.size > 0) return false;
  const behindCanvas = burstFlameBehindCanvas.value;
  const frontCanvas = burstFlameFrontCanvas.value;
  if (!behindCanvas || !frontCanvas) return false;
  if (!burstFlameHandle) {
    burstFlameHandle = startFlameAura({
      behindCanvas,
      frontCanvas,
      getModel: () => l2d,
      getDanceSource: () =>
        danceVisible.value ? (danceOverlayRef.value?.getFlameSource() ?? null) : null,
      getConfig: () =>
        flameOverrideController.resolveConfig(
          flameOverrideController.getCoupledBaseConfig(defaultFlameConfig()),
          performance.now(),
        ),
      getOpacity: () => {
        const now = performance.now();
        return Math.max(
          flameOverrideController.resolveOpacity(0, false, now),
          flameOverrideController.resolveCoupledAmbientOpacity(),
        );
      },
    });
  }
  burstFlameVisible.value = true;
  return true;
}

function syncAmbientCoupledFlame(): void {
  if (flameRuns.size > 0) {
    stopBurstFlame();
    return;
  }
  if (flameOverrideController.isBurstActive(performance.now())) return;
  if (flameOverrideController.resolveCoupledAmbientOpacity() > 0) {
    ensureBurstFlameHandle();
  } else {
    stopBurstFlame();
  }
}

function triggerFlameBurstEffect(payload: FlameBurstPayload): void {
  if (payload.clear) {
    flameOverrideController.clearBurst();
    window.clearTimeout(burstFlameTimer);
    syncAmbientCoupledFlame();
    return;
  }
  const durationMs = Math.min(180000, Math.max(500, Number(payload.durationMs ?? 5000) || 5000));
  flameOverrideController.triggerBurst({ ...payload, durationMs }, performance.now());
  if (flameRuns.size > 0) {
    stopBurstFlame();
    return;
  }
  if (!ensureBurstFlameHandle()) return;
  window.clearTimeout(burstFlameTimer);
  burstFlameTimer = window.setTimeout(() => {
    if (
      !flameOverrideController.isBurstActive(performance.now()) &&
      flameOverrideController.resolveCoupledAmbientOpacity() <= 0
    ) {
      stopBurstFlame();
    }
  }, durationMs + 120);
}
/** 预览是否可见（切到其它 tab 时 v-show 隐藏）：不可见就停掉 Live2D 渲染循环 */
let stageVisible = true;
let visibilityObserver: IntersectionObserver | null = null;
let live2dApi: typeof import("./live2d") | null = null;
let actingSettings: ActingSettings = defaultActingSettings();
const actingController = new AvatarActingController(actingSettings);

// 与皮套窗口共用同一个插件出口，预览与直播表演走同一条路径
providePluginContext();
let actingSpeechState: ActingFrameInput["speech"] = "idle";
let singingAt = 0;
let liveActingSettingsReceived = false;

const activeGazeFollowConfig = computed(() => {
  const found = props.decorations.find(
    (item) => item.kind === "plugin" && item.pluginId === "gaze-follow" && item.enabled,
  );
  return found ? normalizeGazeFollowConfig(found.pluginConfig) : null;
});
const previewGazePointer = { x: 0, y: 0, active: false };

function currentPreviewGazeFollow(): GazeFollowInput | null {
  const cfg = activeGazeFollowConfig.value;
  if (!cfg || !previewGazePointer.active) return null;
  return {
    x: previewGazePointer.x,
    y: previewGazePointer.y,
    eyeStrength: cfg.eyeStrength,
    headStrength: cfg.headFollow ? cfg.headStrength : 0,
    earStrength: cfg.earFollow ? (cfg.headFollow ? Math.max(0.45, cfg.headStrength) : 0.45) : 0,
  };
}

function onPreviewPointerMove(event: PointerEvent): void {
  const cfg = activeGazeFollowConfig.value;
  const el = host.value;
  if (!cfg || !stageVisible || !el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
  const rect = el.getBoundingClientRect();
  const view = props.modelView;
  const originX = rect.left + rect.width * ((view?.x ?? 50) / 100);
  const originY = rect.top + rect.height * (0.34 + (view?.y ?? 0) / 100);
  const radius = Math.max(rect.width, rect.height) * 0.65;
  const pt = computeGazeTarget(event.clientX, event.clientY, originX, originY, radius, cfg.invertX);
  previewGazePointer.x = pt.x;
  previewGazePointer.y = pt.y;
  previewGazePointer.active = true;
}

watch(activeGazeFollowConfig, (cfg) => {
  if (!cfg) previewGazePointer.active = false;
});

const live2dAnchor = ref<DanceAnchorBox>({ centerX: 160, footY: 300, height: 240 });
const headAnchor = computed<StageHeadAnchor>(() => deriveHeadAndMouthAnchor(live2dAnchor.value));
const danceOverlayRef = ref<InstanceType<typeof DanceOverlay>>();
const activeDance = ref<DanceAsset | null>(null);
const activeDanceUrl = ref("");
const activeDanceTaskId = ref("");
const danceVisible = ref(false);
let danceRunToken = 0;
let danceIntroTimer = 0;
let danceClearIntroTimer = 0;
let pendingIntroDance: DanceAsset | null = null;

function fallbackDanceAnchor(hostWidth: number, hostHeight: number): DanceAnchorBox {
  const view = props.modelView;
  const x = ((view?.x ?? 50) / 100) * hostWidth;
  const scale = (view?.scale ?? 100) / 100;
  const height = Math.max(40, hostHeight * 0.88 * scale);
  const footY = hostHeight * (0.5 + ((view?.y ?? 0) / 100)) + height * 0.5;
  return { centerX: x, footY: Math.min(hostHeight, footY), height };
}

function updateLive2dAnchor(): void {
  const el = host.value;
  if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
  const fallback = fallbackDanceAnchor(el.clientWidth, el.clientHeight);
  if (l2d && modelCanvas) {
    (l2d as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
    live2dAnchor.value = measureLive2dAnchorFromCanvas(
      modelCanvas,
      el.clientWidth,
      el.clientHeight,
      fallback,
    );
  } else {
    live2dAnchor.value = fallback;
  }
}

function onPreviewDanceStarted(): void {
  const dance = activeDance.value;
  if (!dance) return;
  const token = danceRunToken;
  const fadeMs = dance.choreography.fadeMs;
  danceVisible.value = true;
  if (dance.choreography.introExpression) {
    window.clearTimeout(danceClearIntroTimer);
    danceClearIntroTimer = window.setTimeout(() => {
      if (token === danceRunToken && activeDance.value?.id === dance.id) {
        playback.applyExpression("", false);
      }
    }, fadeMs + 40);
  }
}

async function startDancePlay(payload: DancePlayEvent): Promise<void> {
  danceRunToken += 1;
  const token = danceRunToken;
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  activeDance.value = null;
  activeDanceUrl.value = "";
  danceVisible.value = false;
  pendingIntroDance = null;

  const info = props.modelInfo;
  const state = props.modelState;
  if (!info || !state) return;
  let dances = normalizeDanceList(info.dances ?? []);
  let match = dances.find((item) => item.id === payload.danceId || item.name === payload.danceId);
  if (!match) {
    const fresh = await api.getLive2dState().catch(() => null);
    if (token !== danceRunToken) return;
    const freshInfo = fresh?.models.find((item) => item.id === info.id);
    if (freshInfo) {
      dances = normalizeDanceList(freshInfo.dances ?? []);
      match = dances.find((item) => item.id === payload.danceId || item.name === payload.danceId);
    }
  }
  if (!match) return;
  updateLive2dAnchor();
  pendingIntroDance = match;
  activeDanceTaskId.value = payload.taskId ?? "";

  if (match.choreography.introExpression) {
    playback.applyExpression(match.choreography.introExpression, false);
  }
  if (match.choreography.introEffect) {
    playBurst(match.choreography.introEffect, 3200);
  }
  if (match.choreography.introSubtitle) {
    void pushSubtitle(match.choreography.introSubtitle, "ai");
  }

  const hasIntro = Boolean(
    match.choreography.introExpression ||
      match.choreography.introEffect ||
      match.choreography.introSubtitle,
  );
  const leadInMs = hasIntro ? Math.max(0, match.choreography.introMs) : 0;
  const launch = () => {
    if (token !== danceRunToken) return;
    pendingIntroDance = null;
    activeDance.value = match;
    activeDanceUrl.value = modelFileUrl(state, info, match.videoRel);
  };
  if (leadInMs > 0) {
    danceIntroTimer = window.setTimeout(launch, leadInMs);
  } else {
    launch();
  }
}

function finishPreviewDance(emitEnd: boolean): void {
  danceRunToken += 1;
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  const dance = activeDance.value ?? pendingIntroDance;
  const taskId = activeDanceTaskId.value;
  pendingIntroDance = null;
  activeDance.value = null;
  activeDanceUrl.value = "";
  activeDanceTaskId.value = "";
  danceVisible.value = false;
  if (emitEnd && dance) {
    if (dance.choreography.outroExpression) {
      playback.applyExpression(dance.choreography.outroExpression, true);
    } else if (dance.choreography.introExpression) {
      playback.applyExpression("", false);
    }
    void import("@tauri-apps/api/event").then(({ emit }) =>
      emit("avatar-dance-ended", { source: "preview", danceId: dance.id, taskId }),
    );
  } else if (dance?.choreography.introExpression) {
    playback.applyExpression("", false);
  }
}
let disposed = false;

function syncBuiltinIdle(model: AvatarLive2DModel | null, settings: ActingSettings): void {
  if (!model) return;
  model.enableBreath = !settings.idleLifeEnabled && !settings.enabled;
  model.enableEyeblink = !settings.idleLifeEnabled;
}
/** TTS 口型：与皮套窗口同一套事件与平滑曲线，250ms 未更新自动失效 */
let mouthValue = 0;
let ttsMouthValue = 0;
let ttsMouthForm = 0;
let ttsMouthAt = 0;
/** 演唱口型：400ms 未更新自动失效 */
let singMouthValue = 0;
let singMouthAt = 0;
let speakingNow = false;
let unlistenFns: UnlistenFn[] = [];

/** 拖动时的居中对齐参考线：show=是否显示，v/h=对应参考线是否吸附高亮 */
const guides = ref({ show: false, v: false, h: false });

function stopEffect(id: string): void {
  effectRuns.get(id)?.stop();
  effectRuns.delete(id);
  flameRuns.get(id)?.stop();
  flameRuns.delete(id);
}

function rebindFlameControllers(): void {
  for (const run of flameRuns.values()) {
    run.rebindModel();
  }
  burstFlameHandle?.rebindModel();
}

/** 播放一次性粒子爆发：新爆发替换旧爆发，避免多张临时画布叠加 */
function playBurst(effect: string, durationMs: number, scale = 1): void {
  const canvas = burstCanvas.value;
  if (!canvas) return;
  stopBurst?.();
  stopBurst = startAvatarBurst(canvas, effect, durationMs, () => scale);
}

function visibleDecor(decor: AvatarDecoration): boolean {
  if (decor.kind === "effect") return props.filter.effect;
  return decor.role === "background" ? props.filter.background : props.filter.overlay;
}

/** 实际渲染的图层（受筛选影响），动效生命周期也以这份为准 */
const shownDecorations = computed(() => props.decorations.filter(visibleDecor));

/** 图层容器样式：背景铺满锁定；text 自适应内容（只定位 + 字号），宽高由内容决定 */
function decorStyle(decor: AvatarDecoration): Record<string, string | number | undefined> {
  if (decor.kind === "text") {
    return {
      left: `${decor.x}%`,
      top: `${decor.y}%`,
      zIndex: decor.zIndex,
      opacity: decor.opacity / 100,
      transform: decor.rotation ? `rotate(${decor.rotation}deg)` : undefined,
      fontSize: `${decor.fontSize}cqh`,
    };
  }
  const locked = decor.role === "background";
  return {
    left: locked ? "0%" : `${decor.x}%`,
    top: locked ? "0%" : `${decor.y}%`,
    width: locked ? "100%" : `${decor.width}%`,
    height: locked ? "100%" : `${decor.height}%`,
    zIndex: decor.zIndex,
    opacity: decor.opacity / 100,
    transform: decor.rotation ? `rotate(${decor.rotation}deg)` : undefined,
  };
}

/** 模型交互手柄框：位置/大小语义与皮套窗口的手动视图一致（x 居中 50，y 为垂直偏移，100=自动大小） */
const hostAspect = ref(0.75);
const modelAspectValue = ref(0.5);

const modelBox = computed<Record<string, string>>(() => {
  const view = props.modelView;
  const x = view?.x ?? 50;
  const y = view?.y ?? 0;
  const scale = view?.scale ?? 100;
  const height = 98 * (scale / 100);
  const width = hostAspect.value > 0 ? (height * modelAspectValue.value) / hostAspect.value : 40;
  return {
    left: `${x}%`,
    top: `calc(50% + ${y}%)`,
    height: `${height}%`,
    width: `${Math.min(100, width)}%`,
  };
});

/** ---------- 真实 Live2D 渲染（按需异步加载 Cubism，与皮套窗口同一套渲染代码） ---------- */

const modelHost = ref<HTMLElement>();
let l2d: AvatarLive2DModel | null = null;
let loadedModelKey = "";
let idleMotionGroup = "";
let modelCanvas: HTMLCanvasElement | null = null;
let audioContext: AudioContext | null = null;
let loadToken = 0;
let resizeObserver: ResizeObserver | null = null;
/** 模型加载失败原因（展示在预览框里，不再静默） */
const modelError = ref("");
/** 表情/动作事件监听注销函数（与皮套窗口同时响应点击预览） */
let unlistenExpression: (() => void) | null = null;
let unlistenMotion: (() => void) | null = null;
/** 与皮套窗口同一套播放控制：表情自动恢复默认、成对动作自动切回 */
const playback = new AvatarPlayback(() => l2d);

async function bindPreviewEvents(): Promise<void> {
  const { listen } = await import("@tauri-apps/api/event");
  if (disposed) return;
  const [
    exprUnlisten,
    motionUnlisten,
    ...rest
  ] = await Promise.all([
    listen<{ name: string; autoRevert: boolean; taskId?: string }>(
      "avatar-expression",
      (event) => {
        playback.applyExpression(event.payload.name, event.payload.autoRevert);
      },
    ),
    listen<string | { group: string; taskId?: string }>("avatar-motion", (event) => {
      const group = typeof event.payload === "string" ? event.payload : event.payload.group;
      if (group) void playback.applyMotion(group);
    }),
    listen<{ modelId: string; name: string; rel: string }>(
      "avatar-motion-updated",
      async (event) => {
        if (!l2d || props.modelInfo?.id !== event.payload.modelId) return;
        await l2d.upsertMotion(event.payload.name, event.payload.rel);
        playback.invalidateMotion(event.payload.name);
      },
    ),
    listen<{ modelId: string; name: string; rel: string }>(
      "avatar-expression-updated",
      async (event) => {
        if (!l2d || props.modelInfo?.id !== event.payload.modelId) return;
        await l2d.upsertExpression(event.payload.name, event.payload.rel);
      },
    ),
    listen<CustomEmotionPreset[]>("avatar-acting-emotions", (event) => {
      setCustomEmotions(event.payload ?? []);
    }),
    listen<ActingSettings>("avatar-acting-settings", (event) => {
      liveActingSettingsReceived = true;
      actingSettings = event.payload;
      actingController.updateSettings(event.payload);
      syncBuiltinIdle(l2d, event.payload);
    }),
    listen<Record<string, string>>("avatar-acting-bindings", (event) => {
      actingController.applyBindings(event.payload);
    }),
    listen<{ plan: ActingPlan; emotion: string; intensity: number }>("avatar-acting-demo", (event) => {
      const { plan, emotion, intensity } = event.payload;
      actingController.applyPlan(`demo-${performance.now()}`, plan, emotion, intensity);
      propsController.notifyEmotion(emotion || "neutral", intensity ?? 0.6, performance.now());
      refreshProps();
    }),
    listen<{ taskId: string; acting: ActingPlan; emotion?: string; intensity?: number }>("avatar-acting-plan", (event) => {
      const { taskId, acting, emotion, intensity } = event.payload;
      actingController.applyPlan(taskId, acting, emotion || "neutral", intensity ?? 0.6);
      propsController.notifyEmotion(emotion || "neutral", intensity ?? 0.6, performance.now());
      refreshProps();
    }),
    listen<{ taskId: string; durationMs: number }>("avatar-speech-duration", (event) => {
      actingController.setSpeechDuration(event.payload.taskId, event.payload.durationMs);
    }),
    listen<{ taskId: string; progress: number }>("avatar-speech-progress", (event) => {
      actingController.setSpeechProgress(event.payload.taskId, event.payload.progress);
    }),
    listen<boolean>("avatar-speaking", (event) => {
      speakingNow = event.payload;
      actingSpeechState = event.payload ? "speaking" : "idle";
    }),
    listen<number>("avatar-sing-mouth", (event) => {
      singMouthValue = Math.min(1, Math.max(0, event.payload));
      singMouthAt = performance.now();
      actingSpeechState = "singing";
      singingAt = performance.now();
    }),
    listen<number | MouthFrame>("avatar-tts-mouth", (event) => {
      const open = typeof event.payload === "number" ? event.payload : event.payload?.open ?? 0;
      const form = typeof event.payload === "number" ? 0 : event.payload?.form ?? 0;
      ttsMouthValue = Math.min(1, Math.max(0, open));
      ttsMouthForm = Math.min(1, Math.max(-1, form));
      ttsMouthAt = performance.now();
      if (ttsMouthValue > 0.01 && actingSpeechState !== "singing") {
        actingSpeechState = "speaking";
      }
    }),
    listen<{ kind: ActingCueKind }>("avatar-acting-cue", (event) => {
      if (event.payload?.kind) actingController.applyCue(event.payload.kind);
    }),
    listen<{ energy: number; valence?: number }>("avatar-mood-boost", (event) => {
      if (event.payload && Number.isFinite(event.payload.energy)) {
        actingController.boostMood(event.payload.energy, event.payload.valence ?? 0);
      }
    }),
    listen<{ effect: string; durationMs: number; scale?: number }>("avatar-effect-burst", (event) => {
      playBurst(event.payload.effect, event.payload.durationMs, event.payload.scale ?? 1);
    }),
    listen<CameraFxPayload>("avatar-camera-fx", (event) => {
      if (event.payload?.action) triggerCameraFxEffect(event.payload);
    }),
    listen<FlameBurstPayload>("avatar-flame-burst", (event) => {
      if (event.payload) triggerFlameBurstEffect(event.payload);
    }),
    listen<FlameStatePayload>("avatar-flame-state", (event) => {
      if (event.payload) {
        flameOverrideController.updateState(event.payload);
        syncAmbientCoupledFlame();
      }
    }),
    listen<ThrowableSpawnPayload>("avatar-throw", (event) => {
      if (event.payload?.assetId) triggerThrowSpawn(event.payload);
    }),
    listen<PropActivatePayload>("avatar-prop", (event) => {
      if (event.payload?.propId) triggerPropActivate(event.payload);
    }),
    listen<BeatFrame>("avatar-beat-frame", (event) => {
      beatLevel = Math.min(1, Math.max(0, Number(event.payload?.beatLevel ?? 0) || 0));
      beatPulse = Math.min(1, Math.max(0, Number(event.payload?.beatPulse ?? 0) || 0));
      flameOverrideController.updateState({ beatPulse });
    }),
    listen<VitalityState>("avatar-vitality-state", (event) => {
      updateLive2dAnchor();
      sleepyFactor = Math.min(1, Math.max(0, Number(event.payload?.sleepyFactor ?? 0) || 0));
      vitalityStatus = event.payload?.status ?? (sleepyFactor > 0.02 ? "sleepy" : "normal");
      vitalityIntensity = Math.min(1, Math.max(0, Number(event.payload?.stateIntensity ?? sleepyFactor) || 0));
      activeVitalityStatus.value = vitalityStatus;
      activeVitalityIntensity.value = vitalityIntensity;
      propsController.setVitalityStatus(vitalityStatus, performance.now());
      refreshProps();
    }),
    listen<ActingImpulseInput>("avatar-acting-impulse", (event) => {
      if (event.payload) actingController.applyImpulse(event.payload);
    }),
    listen("avatar-reset", () => {
      finishPreviewDance(false);
      mouthValue = 0;
      ttsMouthValue = 0;
      singMouthValue = 0;
      cameraFxController.reset();
      flameOverrideController.reset();
      stopBurstFlame();
      stepCameraFx();
      window.cancelAnimationFrame(throwRaf);
      throwRaf = 0;
      throwLastTs = 0;
      throwEngine.reset();
      clearThrowCanvas();
      window.clearInterval(propTimer);
      propTimer = 0;
      propsController.reset();
      activeProps.value = [];
      beatLevel = 0;
      beatPulse = 0;
      sleepyFactor = 0;
      vitalityStatus = "normal";
      vitalityIntensity = 0;
      activeVitalityStatus.value = "normal";
      activeVitalityIntensity.value = 0;
      headPose.value = { yaw: 0, pitch: 0, roll: 0 };
      actingController.reset();
      void playback.resetAll(idleMotionGroup);
    }),
    listen<DancePlayEvent>("avatar-dance-play", (event) => {
      if (event.payload?.danceId) void startDancePlay(event.payload);
    }),
    listen("avatar-dance-stop", () => {
      finishPreviewDance(true);
    }),
  ]);
  if (disposed) {
    exprUnlisten();
    motionUnlisten();
    rest.forEach((u) => u());
    return;
  }
  unlistenExpression = exprUnlisten;
  unlistenMotion = motionUnlisten;
  unlistenFns = rest;
}

function destroyModel(): void {
  loadedModelKey = "";
  idleMotionGroup = "";
  playback.clear();
  actingController.dispose();
  mouthValue = 0;
  ttsMouthValue = 0;
  ttsMouthAt = 0;
  singMouthValue = 0;
  singMouthAt = 0;
  speakingNow = false;
  centerCache = { key: "", y: 0 }; // 换模型后必须重扫零位
  if (l2d) {
    try {
      l2d.destroy();
    } catch {
      // 已释放或渲染上下文丢失时忽略
    }
    l2d = null;
  }
  modelCanvas?.remove();
  modelCanvas = null;
  rebindFlameControllers();
}

/** 与皮套窗口 fitModel 同一套换算（含世界 X 轴镜像修正） */
/**
 * 垂直居中零位缓存。centerModel 靠逐像素扫描当前画面定零位，而扫描前的 update 被
 * 30fps 限流：画布刚 resize 清空、或扫描落在节流窗口内时会扫到空白/旧画面，算出的
 * y 大起大落——拖动角色时表现为一松手/一移动角色就疯狂瞬移。画布尺寸和缩放不变时
 * 扫描结果不变，缓存后只在变化时强制渲染一帧重扫。
 */
let centerCache: { key: string; y: number } = { key: "", y: 0 };

function centerModelCached(model: AvatarLive2DModel, width: number, height: number): void {
  const key = `${width}x${height}@${model.scale}`;
  if (centerCache.key === key) {
    model.y = centerCache.y;
    return;
  }
  // 先绕过限帧强制出一帧，保证扫到的是有内容的画面
  (model as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
  model.centerModel();
  centerCache = { key, y: model.y };
}

function fitModel(): void {
  const el = host.value;
  if (!l2d || !modelCanvas || !el) return;
  // 画布后援分辨率按 devicePixelRatio 放大，否则系统缩放（125%/150%）下浏览器强行拉伸，角色发虚
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const width = Math.round(el.clientWidth * dpr);
  const height = Math.round(el.clientHeight * dpr);
  if (width <= 0 || height <= 0) return;
  if (modelCanvas.width !== width || modelCanvas.height !== height) {
    modelCanvas.width = width;
    modelCanvas.height = height;
    l2d.resize();
  }
  const aspect = modelAspectValue.value;
  const baseScale = Math.min(1, ((width / height) * 0.98) / aspect);
  const view = props.modelView;
  if (view) {
    l2d.scale = baseScale * (view.scale / 100);
    l2d.x = width / 2;
    l2d.y = 0;
    centerModelCached(l2d, width, height);
    l2d.x = width - (view.x / 100) * width;
    l2d.y += (view.y / 100) * height;
  } else {
    l2d.scale = baseScale;
    l2d.x = width / 2;
    l2d.y = 0;
    centerModelCached(l2d, width, height);
  }
  updateLive2dAnchor();
}

/** 口型驱动：与皮套窗口一致，写在本帧动作/表情求值之前 */
function driveMouth(model: AvatarLive2DModel): void {
  const now = performance.now();
  let target = 0;
  if (now - singMouthAt < 400) {
    target = singMouthValue;
  } else if (now - ttsMouthAt < 250 && (speakingNow || ttsMouthValue > 0)) {
    target = ttsMouthValue;
  } else {
    const chew = actingController.currentChewMouth(now);
    if (chew > 0.005) {
      target = chew;
    } else {
      const moodMouth = actingController.currentVitalityMouth(now, vitalityStatus, vitalityIntensity);
      if (moodMouth > 0.005) target = moodMouth;
    }
  }
  const ease = target > mouthValue ? 0.55 : 0.22;
  mouthValue += (target - mouthValue) * ease;
  if (mouthValue < 0.01) mouthValue = 0;
  model.setParameterRaw("ParamMouthOpenY", mouthValue);
}

async function loadModel(): Promise<void> {
  const state = props.modelState;
  const info = props.modelInfo;
  const mount = modelHost.value;
  if (!state || !info || !mount) return;
  const token = ++loadToken;
  modelError.value = "";
  const live2d = await import("./live2d");
  live2dApi = live2d;
  if (token !== loadToken) return;
  const source = await live2d.prepareModelSource(state, info);
  // 皮肤管理只是小尺寸预览；保留直播窗口原画质，避免同一套 8K 贴图再吃一份显存。
  source.textureMaxDimension = 2048;
  if (token !== loadToken) return;
  destroyModel();
  const canvas = document.createElement("canvas");
  mount.appendChild(canvas);
  modelCanvas = canvas;
  audioContext ??= new AudioContext();
  try {
    const next = new live2d.AvatarLive2DModel(
      canvas,
      {
        autoAnimate: true,
        autoInteraction: false,
        tapInteraction: false,
        randomMotion: false,
        enableLipsync: false,
        zoomEnabled: false,
        enablePan: false,
        doubleClickReset: false,
        audioContext: audioContext as AudioContext,
        cubismCorePath: "live2dcubismcore.min.js",
      },
      source,
    );
    await next.load("");
    if (token !== loadToken) {
      next.destroy();
      canvas.remove();
      if (modelCanvas === canvas) modelCanvas = null;
      return;
    }
    live2d.enableHighPrecisionMask(next);
    live2d.preserveHiDpiBacking(next);
    // 预览窗口也接入微表情控制器
    const bindings = await api.getActingBindings(info.id).catch(() => ({}));
    if (token !== loadToken) {
      next.destroy();
      canvas.remove();
      if (modelCanvas === canvas) modelCanvas = null;
      return;
    }
    if (state.linkage) {
      const normalized = normalizeLinkage(state.linkage, { preserveScene: true });
      setCustomEmotions(normalized.customEmotions);
      if (!liveActingSettingsReceived) {
        actingSettings = normalized.acting;
      }
    }
    actingController.rebuildProfile(info.id, next, bindings);
    actingController.updateSettings(actingSettings);
    syncBuiltinIdle(next, actingSettings);
    let injecting = false;
    const runActingAndMouth = (): void => {
      if (injecting) return;
      const now = performance.now();
      if (actingSpeechState === "singing" && now - singingAt > 400) {
        actingSpeechState = speakingNow ? "speaking" : "idle";
      }
      injecting = true;
      try {
        const hasFreshMouth = now - ttsMouthAt < 250;
        actingController.update({
          nowMs: now,
          speech: actingSpeechState,
          mouthOpen: actingSpeechState === "singing" ? singMouthValue : hasFreshMouth ? ttsMouthValue : 0,
          mouthForm: hasFreshMouth ? ttsMouthForm : undefined,
          gazeFollow: currentPreviewGazeFollow(),
          beatLevel,
          sleepyFactor,
          vitalityStatus,
          vitalityIntensity,
        });
        const pose = actingController.currentHeadPose();
        if (
          Math.abs(headPose.value.yaw - pose.yaw) > 0.01 ||
          Math.abs(headPose.value.pitch - pose.pitch) > 0.01 ||
          Math.abs(headPose.value.roll - pose.roll) > 0.01
        ) {
          headPose.value = pose;
        }
        driveMouth(next);
      } finally {
        injecting = false;
      }
    };
    // 在 motion/expression/physics/pose 求值之后、model.update 提交前注入拟人微表情与口型，
    // 同时保护正在播放的动作曲线不被 VTube physics 覆写回零
    live2d.installLive2dFrameHooks(next, () => playback.activeMotionParams(next), runActingAndMouth);
    live2d.limitFrameRate(next, 30);
    l2d = next;
    loadedModelKey = `${state.bridgeBase}|${info.id}|${info.modelFile}`;
    if (!stageVisible) live2d.setAnimating(next, false);
    modelAspectValue.value = live2d.modelAspect(next);
    fitModel();
    live2d.resetHotkeyParams(next);
    (next.model as unknown as { saveParameters?: () => void })?.saveParameters?.();
    rebindFlameControllers();
    // 待机动作（与皮套窗口一致，存在才播）
    const idle = info.motions.find((rel) => stemOf(rel).toUpperCase() === "IDLE");
    idleMotionGroup = idle ? stemOf(idle) : "";
    if (idle) await next.startMotion(idleMotionGroup, 0, 1);
  } catch (error) {
    canvas.remove();
    if (modelCanvas === canvas) modelCanvas = null;
    if (token === loadToken) {
      l2d = null;
      modelError.value = error instanceof Error ? error.message : String(error);
    }
  }
}

watch(
  () => [props.modelState, props.modelInfo] as const,
  async ([state, info]) => {
    const nextKey = state && info ? `${state.bridgeBase}|${info.id}|${info.modelFile}` : "";
    if (l2d && nextKey && nextKey === loadedModelKey && info) {
      const existing = new Set(l2d.buffers?.motionGroups.map((entry) => entry.group) ?? []);
      for (const rel of info.motions) {
        const group = stemOf(rel);
        if (!existing.has(group)) {
          await l2d.upsertMotion(group, rel);
          playback.invalidateMotion(group);
        }
      }
      const existingExprs = new Set(l2d.expressionIds ?? []);
      for (const rel of info.expressions) {
        const name = stemOf(rel);
        if (!existingExprs.has(name)) {
          await l2d.upsertExpression(name, rel);
        }
      }
      return;
    }
    void loadModel();
  },
  { flush: "post" },
);

watch(
  () => props.modelView,
  () => {
    fitModel();
  },
  { deep: true, flush: "post" },
);

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** ---------- 拖拽编辑（DPI 无关：用 clientX/clientY 增量计算） ---------- */

type DragMode = "move" | "resize" | "model-move" | "model-scale";

let dragMode: DragMode | null = null;
let dragDecor: AvatarDecoration | null = null;
let startLeft = 0;
let startTop = 0;
let startWidth = 0;
let startHeight = 0;
let startFontSize = 8;
let startPointerX = 0;
let startPointerY = 0;
let startScale = 100;

function beginDecorDrag(event: PointerEvent, decor: AvatarDecoration, mode: DragMode): void {
  event.stopPropagation();
  if (event.button !== 0) return;
  emit("select", decor.id);
  if (decor.role === "background") return; // 背景锁定
  const el = event.currentTarget as HTMLElement;
  el.setPointerCapture(event.pointerId);
  dragMode = mode;
  dragDecor = decor;
  guides.value = { show: false, v: false, h: false };
  startLeft = decor.x;
  startTop = decor.y;
  startWidth = decor.width;
  startHeight = decor.height;
  startFontSize = decor.fontSize;
  startPointerX = event.clientX;
  startPointerY = event.clientY;
}

function onDecorPointerMove(event: PointerEvent): void {
  if (!dragMode || !dragDecor || !host.value) return;
  const rect = host.value.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dx = ((event.clientX - startPointerX) / rect.width) * 100;
  const dy = ((event.clientY - startPointerY) / rect.height) * 100;
  if (dragMode === "move") {
    let nx = clamp(startLeft + dx, 0, 100);
    let ny = clamp(startTop + dy, 0, 100);
    if (dragDecor.kind === "text") {
      // 文字自适应宽度，不参与中心吸附
      guides.value = { show: true, v: false, h: false };
    } else {
      const snapV = Math.abs(nx + dragDecor.width / 2 - 50) < 2;
      const snapH = Math.abs(ny + dragDecor.height / 2 - 50) < 2;
      if (snapV) nx = 50 - dragDecor.width / 2;
      if (snapH) ny = 50 - dragDecor.height / 2;
      guides.value = { show: true, v: snapV, h: snapH };
    }
    dragDecor.x = nx;
    dragDecor.y = ny;
  } else if (dragMode === "resize" && dragDecor.kind === "text") {
    // 文字图层：手柄按角拖惯例，向右下拖放大、向左上拖缩小
    dragDecor.fontSize = clamp(
      Math.round((startFontSize + (event.clientY - startPointerY) * 0.15) * 10) / 10,
      1,
      40,
    );
  } else if (dragMode === "resize") {
    dragDecor.width = clamp(startWidth + dx, 1, 100);
    dragDecor.height = clamp(startHeight + dy, 1, 100);
  }
  emit("changed");
}

function endDecorDrag(): void {
  dragMode = null;
  dragDecor = null;
  guides.value = { show: false, v: false, h: false };
}

function beginModelDrag(event: PointerEvent, mode: DragMode): void {
  event.stopPropagation();
  if (event.button !== 0) return;
  emit("select-model");
  if (!props.modelView) emit("init-model"); // 自动适配 → 首次拖拽时转为自定义位置
  const el = event.currentTarget as HTMLElement;
  el.setPointerCapture(event.pointerId);
  dragMode = mode;
  const view = props.modelView ?? { x: 50, y: 0, scale: 100 };
  startLeft = view.x;
  startTop = view.y;
  startScale = view.scale;
  startPointerX = event.clientX;
  startPointerY = event.clientY;
}

function onModelPointerMove(event: PointerEvent): void {
  if (!dragMode || !host.value) return;
  const view = props.modelView;
  if (!view) return; // 等 init-model 响应后再生效
  const rect = host.value.getBoundingClientRect();
  if (dragMode === "model-move") {
    const moveX = ((event.clientX - startPointerX) / rect.width) * 100;
    const moveY = ((event.clientY - startPointerY) / rect.height) * 100;
    let nx = clamp(startLeft + moveX, 0, 100);
    let ny = clamp(startTop + moveY, -100, 100);
    // 角色吸附：水平 50 = 水平居中；垂直偏移 0 = 垂直居中
    const snapV = Math.abs(nx - 50) < 2;
    const snapH = Math.abs(ny) < 2;
    if (snapV) nx = 50;
    if (snapH) ny = 0;
    guides.value = { show: true, v: snapV, h: snapH };
    view.x = nx;
    view.y = ny;
    emit("changed");
  } else if (dragMode === "model-scale") {
    // 角拖惯例：向右下拖放大、向左上拖缩小
    view.scale = clamp(Math.round(startScale + (event.clientY - startPointerY) * 0.5), 10, 300);
    emit("changed");
  }
}

function endModelDrag(): void {
  dragMode = null;
  guides.value = { show: false, v: false, h: false };
}

function onHostPointerDown(): void {
  // 点空白处取消选中
  if (!dragMode) emit("select", "");
}

/** ---------- 动效生命周期 ---------- */

const shownFlameDecors = computed(() =>
  shownDecorations.value.filter((item) => item.kind === "effect" && item.effect === "flame"),
);

async function syncEffects(): Promise<void> {
  await nextTick();
  const root = host.value;
  if (!root) return;
  for (const [id, run] of effectRuns) {
    const decor = shownDecorations.value.find((item) => item.id === id);
    if (
      !decor ||
      decor.kind !== "effect" ||
      decor.effect === "flame" ||
      !decor.enabled ||
      decor.effect !== run.effect
    ) {
      stopEffect(id);
    }
  }
  for (const [id] of flameRuns) {
    const decor = shownDecorations.value.find((item) => item.id === id);
    if (!decor || decor.kind !== "effect" || decor.effect !== "flame" || !decor.enabled) {
      stopEffect(id);
    }
  }

  for (const decor of shownDecorations.value) {
    if (decor.kind !== "effect" || !decor.enabled) continue;
    if (decor.effect === "flame") {
      if (flameRuns.has(decor.id)) continue;
      const behindCanvas = root.querySelector<HTMLCanvasElement>(
        `canvas[data-flame-id="${decor.id}"][data-flame-layer="behind"]`,
      );
      const frontCanvas = root.querySelector<HTMLCanvasElement>(
        `canvas[data-flame-id="${decor.id}"][data-flame-layer="front"]`,
      );
      if (behindCanvas && frontCanvas) {
        const decorId = decor.id;
        const handle = startFlameAura({
          behindCanvas,
          frontCanvas,
          getModel: () => l2d,
          getDanceSource: () =>
            danceVisible.value ? (danceOverlayRef.value?.getFlameSource() ?? null) : null,
          getConfig: () =>
            flameOverrideController.resolveConfig(
              shownDecorations.value.find((item) => item.id === decorId)?.flameConfig ??
                decor.flameConfig ??
                defaultFlameConfig(),
              performance.now(),
            ),
          getOpacity: () => {
            const current = shownDecorations.value.find((item) => item.id === decorId);
            const baseOpacity = current && current.enabled ? (current.opacity ?? 100) / 100 : 0;
            return flameOverrideController.resolveOpacity(baseOpacity, Boolean(current && current.enabled), performance.now());
          },
        });
        flameRuns.set(decor.id, handle);
      }
      continue;
    }

    if (effectRuns.has(decor.id)) continue;
    const canvas = root.querySelector<HTMLCanvasElement>(
      `canvas[data-decor-id="${decor.id}"]`,
    );
    if (canvas) {
      const stop = startAvatarEffect(
        canvas,
        decor.effect,
        () =>
          (shownDecorations.value.find((item) => item.id === decor.id)?.effectScale ?? decor.effectScale ?? 1) *
          (1 + beatPulse * 0.22),
      );
      effectRuns.set(decor.id, { effect: decor.effect, stop });
    }
  }
}

watch(
  () => [props.decorations, props.filter] as const,
  () => {
    void syncEffects();
  },
  { deep: true, flush: "post" },
);

onMounted(() => {
  const el = host.value;
  if (!el) return;
  const updateAspect = () => {
    if (el.clientHeight > 0) hostAspect.value = el.clientWidth / el.clientHeight;
    fitModel();
  };
  updateAspect();
  resizeObserver = new ResizeObserver(updateAspect);
  resizeObserver.observe(el);
  visibilityObserver = new IntersectionObserver((entries) => {
    stageVisible = entries.some((entry) => entry.isIntersecting);
    if (l2d && live2dApi) live2dApi.setAnimating(l2d, stageVisible);
  });
  if (host.value) visibilityObserver.observe(host.value);
  void loadModel();
  void bindPreviewEvents();
  window.addEventListener("pointermove", onPreviewPointerMove);
});

watch(
  () => props.modelState?.linkage,
  (linkage) => {
    if (!linkage) return;
    const normalized = normalizeLinkage(linkage, { preserveScene: true });
    setCustomEmotions(normalized.customEmotions);
    if (!liveActingSettingsReceived) {
      actingSettings = normalized.acting;
      actingController.updateSettings(actingSettings);
      syncBuiltinIdle(l2d, actingSettings);
    }
  },
);

onBeforeUnmount(() => {
  disposed = true;
  window.cancelAnimationFrame(cameraFxRaf);
  cameraFxRaf = 0;
  window.cancelAnimationFrame(throwRaf);
  throwRaf = 0;
  window.clearInterval(propTimer);
  propTimer = 0;
  throwEngine.reset();
  propsController.reset();
  stopBurstFlame();
  window.removeEventListener("pointermove", onPreviewPointerMove);
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  resizeObserver?.disconnect();
  resizeObserver = null;
  visibilityObserver?.disconnect();
  visibilityObserver = null;
  loadToken += 1; // 使进行中的加载结果失效
  destroyModel();
  unlistenExpression?.();
  unlistenExpression = null;
  unlistenMotion?.();
  unlistenMotion = null;
  unlistenFns.forEach((unlisten) => unlisten());
  unlistenFns = [];
  for (const run of effectRuns.values()) run.stop();
  effectRuns.clear();
  for (const run of flameRuns.values()) run.stop();
  flameRuns.clear();
  stopBurst?.();
  stopBurst = null;
});
</script>

<template>
  <div ref="host" class="stage-preview" @pointerdown="onHostPointerDown">
    <template v-for="decor in shownDecorations" :key="decor.id">
      <div
        v-if="!(decor.kind === 'effect' && decor.effect === 'flame')"
        class="sp-item"
        :class="{
          'is-selected': selectedId === decor.id,
          'is-locked': decor.role === 'background',
        }"
        :style="decorStyle(decor)"
        @pointerdown="beginDecorDrag($event, decor, 'move')"
        @pointermove="onDecorPointerMove"
        @pointerup="endDecorDrag"
        @pointercancel="endDecorDrag"
      >
        <img
          v-if="decor.kind === 'image'"
          v-show="decor.enabled"
          class="stage-preview-decor"
          :src="decor.src"
          :alt="decor.name"
          draggable="false"
        />
        <video
          v-else-if="decor.kind === 'video'"
          v-show="decor.enabled"
          class="stage-preview-decor"
          :src="decor.src"
          autoplay
          muted
          loop
          playsinline
        />
        <canvas
          v-else-if="decor.kind === 'effect'"
          v-show="decor.enabled"
          class="stage-preview-decor"
          :data-decor-id="decor.id"
        />
        <component
          :is="pluginStageComponent(decor.pluginId ?? '')"
          v-else-if="decor.kind === 'plugin' && pluginStageComponent(decor.pluginId ?? '')"
          v-show="decor.enabled"
          :config="decor.pluginConfig ?? {}"
          :skin-id="decor.skinId ?? ''"
          :readonly="false"
        />
        <div
          v-else-if="decor.kind === 'plugin'"
          v-show="decor.enabled"
          class="stage-preview-plugin-missing"
        >
          未知插件：{{ decor.pluginId || "（未设置）" }}
        </div>
        <div v-else v-show="decor.enabled" class="stage-preview-text">
          <span
            :style="{
              color: decor.color,
              fontWeight: decor.bold ? 700 : 400,
              fontFamily: decor.fontFamily || undefined,
              WebkitTextStroke: decor.strokeWidth
                ? `${decor.strokeWidth}px ${decor.strokeColor || '#000000'}`
                : undefined,
            }"
            >{{ decor.text }}</span
          >
        </div>
        <span
          v-if="selectedId === decor.id && decor.role !== 'background'"
          class="sp-handle"
          @pointerdown="beginDecorDrag($event, decor, 'resize')"
        />
      </div>
    </template>
    <div class="stage-camera-rig" :style="cameraRigStyle">
      <!-- 活体状态专属后台氛围光环：局部径向锚定角色中心，绝不遮挡人物主体；舞蹈期间隐藏 -->
      <VitalityAuraOverlay
        v-if="!danceVisible"
        :status="activeVitalityStatus"
        :anchor="live2dAnchor"
        :intensity="activeVitalityIntensity"
      />
      <!-- 人物火焰后景层：紧贴 Live2D/舞蹈角色后方（z-index 1），不拦截指针 -->
      <canvas
        v-for="flame in shownFlameDecors"
        :key="`flame-behind-${flame.id}`"
        v-show="flame.enabled"
        class="stage-flame-canvas"
        :data-flame-id="flame.id"
        data-flame-layer="behind"
        :style="{ zIndex: 1 }"
      />
      <canvas
        v-show="burstFlameVisible"
        ref="burstFlameBehindCanvas"
        class="stage-flame-canvas"
        :style="{ zIndex: 1 }"
      />
      <!-- 真实 Live2D 角色画布：z-index 2，视频舞蹈激活时平滑淡出隐身 -->
      <div
        ref="modelHost"
        class="stage-preview-live2d vitality-char-wrap"
        :class="`vit-${activeVitalityStatus}`"
        :style="{
          zIndex: 2,
          opacity: danceVisible ? 0 : 1,
          transition: `opacity ${activeDance?.choreography.fadeMs ?? 140}ms ease, filter 320ms ease, transform 360ms ease`,
        }"
      />
      <!-- 人物火焰前景边缘光/火星层（z-index 3），不拦截指针 -->
      <canvas
        v-for="flame in shownFlameDecors"
        :key="`flame-front-${flame.id}`"
        v-show="flame.enabled"
        class="stage-flame-canvas"
        :data-flame-id="flame.id"
        data-flame-layer="front"
        :style="{ zIndex: 3 }"
      />
      <canvas
        v-show="burstFlameVisible"
        ref="burstFlameFrontCanvas"
        class="stage-flame-canvas"
        :style="{ zIndex: 3 }"
      />
      <DanceOverlay
        v-if="activeDance && activeDanceUrl"
        ref="danceOverlayRef"
        :dance="activeDance"
        :video-url="activeDanceUrl"
        :anchor="live2dAnchor"
        :muted="danceMuted"
        :z-index="2"
        @started="onPreviewDanceStarted"
        @ended="finishPreviewDance(true)"
        @error="finishPreviewDance(true)"
      />
      <PropsOverlay v-if="!danceVisible" :anchor="headAnchor" :head-pose="headPose" :items="activeProps" :style="{ zIndex: 4 }" />
      <canvas
        ref="throwCanvas"
        :style="{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 5,
        }"
      />
    </div>
    <div
      v-if="cameraFlashOpacity > 0"
      class="avatar-camera-overlay"
      :style="{ background: `rgba(255, 255, 255, ${cameraFlashOpacity.toFixed(3)})` }"
    />
    <div
      v-if="cameraVignetteOpacity > 0"
      class="avatar-camera-overlay"
      :style="{
        background: `radial-gradient(circle, rgba(0,0,0,0) 46%, rgba(0,0,0,${cameraVignetteOpacity.toFixed(3)}) 100%)`,
      }"
    />
    <!-- 行为插件的一次性粒子爆发层：在角色之上、编辑手柄之下，不拦截指针 -->
    <canvas ref="burstCanvas" class="stage-burst" />
    <!-- 9:16 / 16:9 直播安全区辅助线：标记平台 UI 遮挡禁区 -->
    <div v-if="safeZoneMode && safeZoneMode !== 'off'" class="sp-safezone-layer">
      <template v-if="safeZoneMode === 'tiktok_9_16' || safeZoneMode === 'douyin_9_16'">
        <div class="sp-sz-box sp-sz-top">
          <span>顶部 12% 头像/观众榜遮挡区</span>
        </div>
        <div class="sp-sz-box sp-sz-right">
          <span>右侧 15% 点赞/分享按钮区</span>
        </div>
        <div class="sp-sz-box sp-sz-bottom">
          <span>底部 35% 原生弹幕与输入框遮挡区（建议关键插件上移）</span>
        </div>
      </template>
      <template v-else-if="safeZoneMode === 'bilibili_16_9'">
        <div class="sp-sz-box sp-sz-bili-right">
          <span>右侧 22% 聊天与礼物面板区</span>
        </div>
      </template>
    </div>
    <!-- 拖动时的居中对齐参考线（吸附时高亮） -->
    <template v-if="guides.show">
      <div class="sp-guide sp-guide-v" :class="{ hot: guides.v }" />
      <div class="sp-guide sp-guide-h" :class="{ hot: guides.h }" />
    </template>
    <!-- 模型交互手柄：拖动改位置，手柄垂直拖改大小；平时透明，悬停/选中显示虚线框 -->
    <div
      class="stage-preview-model"
      :class="{ 'is-selected': modelSelected, 'is-loaded': !!modelInfo }"
      :style="{ ...modelBox, zIndex: 11 }"
      @pointerdown="beginModelDrag($event, 'model-move')"
      @pointermove="onModelPointerMove"
      @pointerup="endModelDrag"
      @pointercancel="endModelDrag"
    >
      <span v-if="!modelInfo" class="stage-preview-model-tip">未加载皮肤</span>
      <span v-else-if="modelError" class="stage-preview-model-tip">{{ modelError }}</span>
      <span v-if="modelSelected" class="sp-handle" @pointerdown="beginModelDrag($event, 'model-scale')" />
    </div>
  </div>
</template>

<style scoped>
.stage-flame-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.sp-safezone-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 12;
}

.sp-sz-box {
  position: absolute;
  border: 1.5px dashed rgba(251, 191, 36, 0.85);
  background: rgba(245, 158, 11, 0.14);
  color: #fef3c7;
  font-size: 10px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 4px;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
}

.sp-sz-top {
  left: 0;
  right: 0;
  top: 0;
  height: 12%;
}

.sp-sz-right {
  top: 22%;
  right: 0;
  width: 15%;
  bottom: 35%;
}

.sp-sz-bottom {
  left: 0;
  right: 0;
  bottom: 0;
  height: 35%;
}

.sp-sz-bili-right {
  top: 0;
  right: 0;
  bottom: 0;
  width: 22%;
}
</style>
