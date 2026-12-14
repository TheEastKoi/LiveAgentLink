<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Live2DModelOptions } from "live2d-renderer/build/renderer/types";

import { api } from "../api";
import { modelFileUrl, normalizeLinkage, normalizeWindowRatio, ratioAspect, stemOf } from "./link";
import { ensureDouyinGiftCatalog } from "./plugins/douyinGifts";
import { pluginStageComponent } from "./plugins/registry";
import { providePluginContext } from "./plugins/context";
import {
  applyGiftComboToFeed,
  applyRemoteBehaviors,
  applyRemoteDanceQueueState,
  applyRemoteGoalState,
  applyRemoteItem,
  applyRemotePlatform,
  applyRemotePollBattleState,
  applyRemoteVipSpotlightState,
  createFeed,
  pluginFeedKey,
  type FeedChannel,
} from "./plugins/feed";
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
import { AvatarLive2DModel, enableHighPrecisionMask, installLive2dFrameHooks, limitFrameRate, modelAspect, prepareModelSource, preserveHiDpiBacking, resetHotkeyParams, setAnimating } from "./live2d";
import { AvatarPlayback } from "./playback";
import { startAvatarBurst, startAvatarEffect } from "./effects";
import { CameraFxController, type CameraFxPayload } from "./camera/fx";
import { FlameOverrideController, type FlameBurstPayload, type FlameStatePayload } from "./flame/override";
import { startFlameAura, type FlameAuraHandle } from "./flame/renderer";
import { defaultFlameConfig } from "./flame/types";
import type { Live2dModelInfo, Live2dUiState, Live3dModelInfo, Live3dUiState } from "../types";
import DanceOverlay from "./dance/DanceOverlay.vue";
import { measureLive2dAnchorFromCanvas } from "./dance/alignment";
import { normalizeDanceList, type DanceAnchorBox, type DanceAsset, type DancePlayEvent } from "./dance/types";
import Live3DStage from "./live3d/Live3DStage.vue";
import { normalizeLive3dPerformance, type Live3dPerformance } from "./live3d/core/performance";
import type { AvatarRenderMode } from "./live3d/link";
import type {
  AvatarDecoration,
  AvatarExpressionEvent,
  AvatarMotionEvent,
  AvatarStageConfig,
  ModelView,
  WindowRatioId,
} from "./link";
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

type LoadStatus = "idle" | "loading" | "ready" | "error";
type BackdropMode = "transparent" | "chroma-green" | "chroma-blue" | "dark-studio";

const BACKDROP_KEY = "liveagent.avatarBackdrop";
const BACKDROP_OPTIONS: { id: BackdropMode; label: string; color: string }[] = [
  { id: "transparent", label: "透明背景", color: "transparent" },
  { id: "chroma-green", label: "OBS 绿幕", color: "#00b140" },
  { id: "chroma-blue", label: "OBS 蓝幕", color: "#0047bb" },
  { id: "dark-studio", label: "暗色演播室", color: "#141824" },
];

function readSavedBackdrop(): BackdropMode {
  try {
    const saved = localStorage.getItem(BACKDROP_KEY);
    if (saved && BACKDROP_OPTIONS.some((opt) => opt.id === saved)) {
      return saved as BackdropMode;
    }
  } catch {
    /* ignore */
  }
  return "transparent";
}

const isTauri = "__TAURI_INTERNALS__" in window;
const currentWindow = isTauri ? getCurrentWindow() : null;
const locked = ref(false);
const menuOpen = ref(false);
const backdropMode = ref<BackdropMode>(readSavedBackdrop());
function setBackdrop(mode: BackdropMode): void {
  backdropMode.value = mode;
  menuOpen.value = false;
  try {
    localStorage.setItem(BACKDROP_KEY, mode);
  } catch {
    /* ignore */
  }
}
function backdropStyle(): Record<string, string> {
  const found = BACKDROP_OPTIONS.find((opt) => opt.id === backdropMode.value);
  return found && found.id !== "transparent" ? { background: found.color } : {};
}
const speaking = ref(false);
const loadStatus = ref<LoadStatus>("idle");
const errorMessage = ref("");
const modelName = ref("");
const stageHost = ref<HTMLElement>();
const cameraRigHost = ref<HTMLElement>();
const burstFlameBehindCanvas = ref<HTMLCanvasElement>();
const burstFlameFrontCanvas = ref<HTMLCanvasElement>();
const burstFlameVisible = ref(false);
/** 直播间装扮图层（来自主窗口推送或初始读取的联动配置） */
const decorations = ref<AvatarDecoration[]>([]);
/** 角色手动视图：null = 自动适配窗口 */
const modelView = ref<ModelView | null>(null);
/**
 * 尺寸模式：主窗口选定 4:3/16:9/1:1/9:16 时拖拽只能等比缩放，
 * 只有「自定义」才允许自由改宽高（模式由主窗口经 avatar-window-ratio 事件下发）
 */
const ratioMode = ref<WindowRatioId>("16:9");
const actingSettings = ref<ActingSettings>(defaultActingSettings());
const actingController = new AvatarActingController(actingSettings.value);

const activeGazeFollowConfig = computed(() => {
  const found = decorations.value.find(
    (item) => item.kind === "plugin" && item.pluginId === "gaze-follow" && item.enabled,
  );
  return found ? normalizeGazeFollowConfig(found.pluginConfig) : null;
});
const gazePointer = { x: 0, y: 0, active: false };
let gazePollTimer = 0;
let gazePollBusy = false;

function currentGazeFollowInput(): GazeFollowInput | null {
  const cfg = activeGazeFollowConfig.value;
  if (!cfg || !gazePointer.active) return null;
  return {
    x: gazePointer.x,
    y: gazePointer.y,
    eyeStrength: cfg.eyeStrength,
    headStrength: cfg.headFollow ? cfg.headStrength : 0,
    earStrength: cfg.earFollow ? (cfg.headFollow ? Math.max(0.45, cfg.headStrength) : 0.45) : 0,
  };
}

function onAvatarPointerMove(event: PointerEvent): void {
  const cfg = activeGazeFollowConfig.value;
  const host = stageHost.value;
  if (!cfg || !host || host.clientWidth <= 0 || host.clientHeight <= 0) return;
  const rect = host.getBoundingClientRect();
  const view = modelView.value;
  const originX = rect.left + rect.width * ((view?.x ?? 50) / 100);
  const originY = rect.top + rect.height * (0.34 + (view?.y ?? 0) / 100);
  const radius = Math.max(rect.width, rect.height) * 0.55;
  const pt = computeGazeTarget(event.clientX, event.clientY, originX, originY, radius, cfg.invertX);
  gazePointer.x = pt.x;
  gazePointer.y = pt.y;
  gazePointer.active = true;
}

function stopGazePoll(): void {
  if (gazePollTimer) {
    window.clearInterval(gazePollTimer);
    gazePollTimer = 0;
  }
}

watch(
  activeGazeFollowConfig,
  (cfg) => {
    stopGazePoll();
    if (!cfg) {
      gazePointer.active = false;
      return;
    }
    if (cfg.mode === "global" && isTauri) {
      gazePollTimer = window.setInterval(() => {
        if (gazePollBusy || document.hidden || !activeGazeFollowConfig.value) return;
        gazePollBusy = true;
        void api
          .getAvatarCursorRelative()
          .then((info) => {
            const currentCfg = activeGazeFollowConfig.value;
            if (!info || !currentCfg || currentCfg.mode !== "global") return;
            const view = modelView.value;
            const originX = info.winLeft + info.winWidth * ((view?.x ?? 50) / 100);
            const originY = info.winTop + info.winHeight * (0.34 + (view?.y ?? 0) / 100);
            const radius = Math.max(info.winWidth, info.winHeight) * 0.85;
            const pt = computeGazeTarget(
              info.cursorX,
              info.cursorY,
              originX,
              originY,
              radius,
              currentCfg.invertX,
            );
            gazePointer.x = pt.x;
            gazePointer.y = pt.y;
            gazePointer.active = true;
          })
          .catch(() => undefined)
          .finally(() => {
            gazePollBusy = false;
          });
      }, 50);
    }
  },
  { immediate: true },
);

// 插件与行为触发器共用同一个出口（perform / burst / subtitle）
providePluginContext();
let actingSpeechState: ActingFrameInput["speech"] = "idle";
let singingAt = 0;
/** 运行中的粒子动效：图层 id → { effect, stop }（移除/停用/切换动效或卸载时调用） */
const effectRuns = new Map<string, { effect: string; stop: () => void }>();
/** 人物火焰特效：图层 id → FlameAuraHandle */
const flameRuns = new Map<string, FlameAuraHandle>();
/** 行为插件的一次性粒子爆发：独立临时画布，播完即停，不占装扮图层 */
const burstCanvas = ref<HTMLCanvasElement>();
let stopBurst: (() => void) | null = null;
/** Phase 1：镜头弹簧特效与临时火焰爆发控制器 */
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

function syncVitalityCanvasClass(): void {
  if (!canvasEl) return;
  for (const cls of Array.from(canvasEl.classList)) {
    if (cls.startsWith("vit-")) canvasEl.classList.remove(cls);
  }
  canvasEl.classList.add("vitality-char-wrap", `vit-${activeVitalityStatus.value}`);
}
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
  const host = stageHost.value;
  if (!canvas || !host || !throwEngine.isActive()) {
    clearThrowCanvas();
    return;
  }
  const now = performance.now();
  const dtSec = throwLastTs > 0 ? Math.min(0.05, Math.max(0.001, (now - throwLastTs) / 1000)) : 1 / 60;
  throwLastTs = now;
  const w = Math.max(1, host.clientWidth);
  const h = Math.max(1, host.clientHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  if (renderMode.value === "live3d") updateLive2dAnchor();
  const impacts = throwEngine.step(dtSec, w, h, live2dAnchor.value, now);
  for (const impact of impacts) {
    actingController.applyImpulse(impact.impulse);
    if (renderMode.value === "live3d") {
      live3dStage.value?.applyImpulse(impact.impulse);
    }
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
  const host = stageHost.value;
  const w = Math.max(320, host?.clientWidth ?? 768);
  const h = Math.max(240, host?.clientHeight ?? 576);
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
  if (renderMode.value === "live2d" && frame.transform !== "none") {
    style.transform = frame.transform;
    const host = stageHost.value;
    if (host && host.clientWidth > 0 && host.clientHeight > 0) {
      const ox = Math.min(90, Math.max(10, (headAnchor.value.headX / host.clientWidth) * 100));
      const oy = Math.min(70, Math.max(8, (headAnchor.value.headY / host.clientHeight) * 100));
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
  if (renderMode.value !== "live2d" || flameRuns.size > 0) return false;
  const behindCanvas = burstFlameBehindCanvas.value;
  const frontCanvas = burstFlameFrontCanvas.value;
  if (!behindCanvas || !frontCanvas) return false;
  if (!burstFlameHandle) {
    burstFlameHandle = startFlameAura({
      behindCanvas,
      frontCanvas,
      getModel: () => (renderMode.value === "live2d" ? l2d : null),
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
  if (renderMode.value !== "live2d") return;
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
  if (renderMode.value !== "live2d") return;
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

/** 插件数据源本地副本：主窗口经 "avatar-plugin-data" 事件同步，与预览共用同一 inject key */
const feed = createFeed();
provide(pluginFeedKey, feed);

function stopEffect(id: string): void {
  effectRuns.get(id)?.stop();
  effectRuns.delete(id);
  flameRuns.get(id)?.stop();
  flameRuns.delete(id);
}

function stopAllEffects(): void {
  for (const run of effectRuns.values()) run.stop();
  effectRuns.clear();
  for (const run of flameRuns.values()) run.stop();
  flameRuns.clear();
  stopBurstFlame();
}

function rebindFlameControllers(): void {
  for (const run of flameRuns.values()) {
    run.rebindModel();
  }
  burstFlameHandle?.rebindModel();
}

/** 播放一次性粒子爆发：同一时刻只保留一个，新的爆发直接替换旧的 */
function playBurst(effect: string, durationMs: number, scale = 1): void {
  const canvas = burstCanvas.value;
  if (!canvas) return;
  stopBurst?.();
  stopBurst = startAvatarBurst(canvas, effect, durationMs, () => scale);
}

/** 更新图层并同步动效生命周期：新动效在 canvas 挂载后启动，消失/停用或预设切换时重启 */
async function syncStage(config: AvatarStageConfig): Promise<void> {
  decorations.value = config.decorations;
  modelView.value = config.modelView;
  await nextTick();
  fitModel(); // 角色手动视图变化后立即重定位
  for (const [id, run] of effectRuns) {
    const decor = config.decorations.find((item) => item.id === id);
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
    const decor = config.decorations.find((item) => item.id === id);
    if (!decor || decor.kind !== "effect" || decor.effect !== "flame" || !decor.enabled) {
      stopEffect(id);
    }
  }
  startPendingEffects(config.decorations);
}

/** 舞台配置拉取式同步：主窗口只发轻量脏标记（大体积推送事件会静默丢失），这里主动拉持久化配置对齐 */
async function resyncStage(): Promise<void> {
  try {
    cachedState = await api.getLive2dState();
    const linkage = normalizeLinkage(cachedState?.linkage, { preserveScene: true });
    setCustomEmotions(linkage.customEmotions);
    applyRemoteBehaviors(feed, linkage.behaviors.triggers);
    await syncStage({ decorations: linkage.decorations, modelView: linkage.modelView });
  } catch {
    // 拉取失败保持现状，等下一次脏标记再补
  }
}

/** 为已启用但尚未启动的动效找画布；找不到时稍后重试一次（应对连续推送渲染未落地的瞬间） */
function startPendingEffects(list: AvatarDecoration[], retried = false): void {
  const host = stageHost.value;
  if (!host) return;
  let pending = false;
  for (const decor of list) {
    if (decor.kind !== "effect" || !decor.enabled) continue;
    if (decor.effect === "flame") {
      if (renderMode.value !== "live2d" || flameRuns.has(decor.id)) continue;
      const behindCanvas = host.querySelector<HTMLCanvasElement>(
        `canvas[data-flame-id="${decor.id}"][data-flame-layer="behind"]`,
      );
      const frontCanvas = host.querySelector<HTMLCanvasElement>(
        `canvas[data-flame-id="${decor.id}"][data-flame-layer="front"]`,
      );
      if (behindCanvas && frontCanvas) {
        const decorId = decor.id;
        const handle = startFlameAura({
          behindCanvas,
          frontCanvas,
          getModel: () => (renderMode.value === "live2d" ? l2d : null),
          getDanceSource: () =>
            danceVisible.value ? (danceOverlayRef.value?.getFlameSource() ?? null) : null,
          getConfig: () =>
            flameOverrideController.resolveConfig(
              decorations.value.find((item) => item.id === decorId)?.flameConfig ??
                decor.flameConfig ??
                defaultFlameConfig(),
              performance.now(),
            ),
          getOpacity: () => {
            if (renderMode.value !== "live2d") return 0;
            const current = decorations.value.find((item) => item.id === decorId);
            const baseOpacity = current && current.enabled ? (current.opacity ?? 100) / 100 : 0;
            return flameOverrideController.resolveOpacity(baseOpacity, Boolean(current && current.enabled), performance.now());
          },
        });
        flameRuns.set(decor.id, handle);
      } else {
        pending = true;
      }
      continue;
    }

    if (effectRuns.has(decor.id)) continue;
    const canvas = host.querySelector<HTMLCanvasElement>(
      `canvas[data-decor-id="${decor.id}"]`,
    );
    if (canvas) {
      const stop = startAvatarEffect(
        canvas,
        decor.effect,
        () =>
          (decorations.value.find((item) => item.id === decor.id)?.effectScale ?? decor.effectScale ?? 1) *
          (1 + beatPulse * 0.22),
      );
      effectRuns.set(decor.id, { effect: decor.effect, stop });
    } else {
      pending = true;
    }
  }
  if (pending && !retried) {
    window.setTimeout(() => startPendingEffects(decorations.value, true), 120);
  }
}

// live2d-renderer/Cubism 体积大且只在皮套窗口使用，随 AvatarWindow 异步 chunk 加载
let l2d: AvatarLive2DModel | null = null;
let loadedModelId = "";
let idleMotionGroup = "";
let canvasEl: HTMLCanvasElement | null = null;
let audioContext: AudioContext | null = null;
let mouthValue = 0;
/** TTS 口型：来自主窗口 Web Audio 时域能量，与出声同源；250ms 未更新自动失效 */
let ttsMouthValue = 0;
let ttsMouthForm = 0;
let ttsMouthAt = 0;
/** 演唱口型：来自主窗口 Web Audio 频谱能量，400ms 未更新自动失效（演唱暂停/结束） */
let singMouthValue = 0;
let singMouthAt = 0;
let unlistenFns: UnlistenFn[] = [];
let disposed = false;
let sizeReportTimer = 0;
let cachedState: Live2dUiState | null = null;

const live2dAnchor = ref<DanceAnchorBox>({ centerX: 384, footY: 400, height: 340 });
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
  const view = modelView.value;
  const x = ((view?.x ?? 50) / 100) * hostWidth;
  const scale = (view?.scale ?? 100) / 100;
  const height = Math.max(40, hostHeight * 0.88 * scale);
  const footY = hostHeight * (0.5 + ((view?.y ?? 0) / 100)) + height * 0.5;
  return { centerX: x, footY: Math.min(hostHeight, footY), height };
}

function updateLive2dAnchor(): void {
  const host = stageHost.value;
  if (!host || host.clientWidth <= 0 || host.clientHeight <= 0) return;
  const fallback = fallbackDanceAnchor(host.clientWidth, host.clientHeight);
  if (l2d && canvasEl) {
    (l2d as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
    live2dAnchor.value = measureLive2dAnchorFromCanvas(
      canvasEl,
      host.clientWidth,
      host.clientHeight,
      fallback,
    );
  } else {
    live2dAnchor.value = fallback;
  }
}

function setLive2dCanvasHidden(hidden: boolean, fadeMs = 140): void {
  if (!canvasEl) return;
  canvasEl.style.transition = `opacity ${fadeMs}ms ease`;
  canvasEl.style.opacity = hidden ? "0" : "1";
}

function onAvatarDanceStarted(): void {
  const dance = activeDance.value;
  if (!dance) return;
  const token = danceRunToken;
  const fadeMs = dance.choreography.fadeMs;
  danceVisible.value = true;
  setLive2dCanvasHidden(true, fadeMs);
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
  if (renderMode.value !== "live2d") return;
  danceRunToken += 1;
  const token = danceRunToken;
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  activeDance.value = null;
  activeDanceUrl.value = "";
  danceVisible.value = false;
  setLive2dCanvasHidden(false, 0);
  pendingIntroDance = null;

  const state = cachedState ?? (cachedState = await api.getLive2dState());
  if (token !== danceRunToken) return;
  const info = state.models.find((item) => item.id === loadedModelId);
  if (!info) return;
  let dances = normalizeDanceList(info.dances ?? []);
  let match = dances.find((item) => item.id === payload.danceId || item.name === payload.danceId);
  if (!match) {
    cachedState = await api.getLive2dState();
    if (token !== danceRunToken) return;
    const freshInfo = cachedState.models.find((item) => item.id === loadedModelId);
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
    activeDanceUrl.value = modelFileUrl(cachedState ?? state, info, match.videoRel);
  };
  if (leadInMs > 0) {
    danceIntroTimer = window.setTimeout(launch, leadInMs);
  } else {
    launch();
  }
}

function finishAvatarDance(emitEnd: boolean): void {
  danceRunToken += 1;
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  const dance = activeDance.value ?? pendingIntroDance;
  const taskId = activeDanceTaskId.value;
  const fadeMs = dance?.choreography.fadeMs ?? 140;
  pendingIntroDance = null;
  activeDance.value = null;
  activeDanceUrl.value = "";
  activeDanceTaskId.value = "";
  danceVisible.value = false;
  setLive2dCanvasHidden(false, fadeMs);
  if (emitEnd && dance) {
    if (dance.choreography.outroExpression) {
      playback.applyExpression(dance.choreography.outroExpression, true);
    } else if (dance.choreography.introExpression) {
      playback.applyExpression("", false);
    }
    void emit("avatar-dance-ended", { source: "avatar", danceId: dance.id, taskId });
    if (taskId) {
      void emit("avatar-performance-finished", { taskId, part: "dance" });
    }
  } else if (dance?.choreography.introExpression) {
    playback.applyExpression("", false);
  }
}

function syncBuiltinIdle(model: AvatarLive2DModel | null, settings: ActingSettings): void {
  if (!model) return;
  model.enableBreath = !settings.idleLifeEnabled && !settings.enabled;
  model.enableEyeblink = !settings.idleLifeEnabled;
}
/** 表情/动作播放（含自动恢复默认表情、成对动作自动切回），模型重载后自动失效 */
const playback = new AvatarPlayback(() => l2d);
/** 加载序号：快速连续切换皮肤时，过期的加载结果直接丢弃，避免覆盖新模型 */
let loadToken = 0;

// Live3D 与 Live2D 共用透明窗口外壳，但角色渲染器严格互斥。
const renderMode = ref<AvatarRenderMode>("live2d");
const live3dState = ref<Live3dUiState | null>(null);
const live3dModel = ref<Live3dModelInfo | null>(null);
const live3dStage = ref<InstanceType<typeof Live3DStage>>();
let pendingLive3dPerformance: Live3dPerformance | null = null;

async function loadLive3dModelById(id?: string): Promise<void> {
  try {
    const state = await api.getLive3dState();
    const model = state.models.find((item) => item.id === (id || state.currentModelId)) ?? null;
    loadToken += 1; // 使仍在加载的 Live2D 结果失效
    destroyModel();
    live3dState.value = state;
    live3dModel.value = model;
    renderMode.value = "live3d";
    modelName.value = model?.name ?? "";
    errorMessage.value = model ? "" : "Live3D 目录里找不到当前模型，请到 Live3D 页重新选择";
    loadStatus.value = model ? "loading" : "idle";
    await nextTick();
  } catch (error) {
    renderMode.value = "live3d";
    live3dModel.value = null;
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
  }
}

async function activateRenderMode(mode: AvatarRenderMode): Promise<void> {
  if (mode === "live3d") {
    await loadLive3dModelById();
    return;
  }
  pendingLive3dPerformance = null;
  live3dStage.value?.stop();
  live3dModel.value = null;
  renderMode.value = "live2d";
  await nextTick(); // 卸载 Three.js 并释放 WebGL 后再创建 Cubism 画布
  startPendingEffects(decorations.value);
  await loadInitial();
}

async function playLive3d(value: Live3dPerformance): Promise<void> {
  const documentValue = normalizeLive3dPerformance(value);
  if (renderMode.value !== "live3d") await loadLive3dModelById();
  if (loadStatus.value !== "ready" || !live3dStage.value) {
    pendingLive3dPerformance = documentValue;
    return;
  }
  try {
    await live3dStage.value.play(documentValue);
  } catch (error) {
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
  }
}

async function onLive3dStatus(status: LoadStatus, message = ""): Promise<void> {
  if (renderMode.value !== "live3d") return;
  loadStatus.value = status;
  errorMessage.value = message;
  if (status !== "ready" || !pendingLive3dPerformance) return;
  const pending = pendingLive3dPerformance;
  pendingLive3dPerformance = null;
  await nextTick();
  await playLive3d(pending);
}

function stopLive3d(): void {
  pendingLive3dPerformance = null;
  live3dStage.value?.stop();
  if (renderMode.value === "live3d" && live3dModel.value) loadStatus.value = "ready";
}

/** 口型驱动：包进模型 update 的最前面，保证写在动作/表情求值之前（与官方 lipsync 同一时机） */
function driveMouth(model: AvatarLive2DModel): void {
  const now = performance.now();
  let target = 0;
  if (now - singMouthAt < 400) {
    // 演唱优先：真实音频能量，覆盖 TTS 口型
    target = singMouthValue;
  } else if (now - ttsMouthAt < 250 && (speaking.value || ttsMouthValue > 0)) {
    // 新鲜的真实音频能量可直接驱动口型，避免 speaking 状态事件漏发时全程闭嘴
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
  // 快开慢合：开口跟能量迅速到位，收尾缓慢回落，接近真实发音的松弛感
  const ease = target > mouthValue ? 0.55 : 0.22;
  mouthValue += (target - mouthValue) * ease;
  if (mouthValue < 0.01) mouthValue = 0;
  model.setParameterRaw("ParamMouthOpenY", mouthValue);
}

/** 让模型按窗口尺寸适配：scale=1 时角色高度正好铺满画布，据此按宽高比收放 */
/**
 * 垂直居中零位缓存，原理同 StagePreview：centerModel 逐像素扫描当前画面定零位，
 * 扫描前的 update 被 30fps 限流，扫到空白/旧画面会让角色瞬移；尺寸和缩放不变则复用。
 */
let centerCache: { key: string; y: number } = { key: "", y: 0 };

function centerModelCached(model: AvatarLive2DModel, width: number, height: number): void {
  const key = `${width}x${height}@${model.scale}`;
  if (centerCache.key === key) {
    model.y = centerCache.y;
    return;
  }
  (model as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
  model.centerModel();
  centerCache = { key, y: model.y };
}

function fitModel(): void {
  const host = stageHost.value;
  if (!l2d || !canvasEl || !host) return;
  // 画布后援分辨率按 devicePixelRatio 放大，否则系统缩放（125%/150%）下浏览器强行拉伸，角色发虚
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const width = Math.round(host.clientWidth * dpr);
  const height = Math.round(host.clientHeight * dpr);
  if (width <= 0 || height <= 0) return;
  if (canvasEl.width !== width || canvasEl.height !== height) {
    canvasEl.width = width;
    canvasEl.height = height;
    l2d.resize();
  }
  const aspect = modelAspect(l2d);
  const baseScale = Math.min(1, ((width / height) * 0.98) / aspect);
  const view = modelView.value;
  if (view) {
    // 手动视图：先按当前缩放取自动居中位置，再叠加用户的平移与缩放。
    // 注意：渲染器的世界 X 轴相对屏幕是镜像的（CameraController 里 mouseX = width - clientX），
    // 所以水平位置要从右往左换算，view.x=30 表示模型中心在窗口左侧 30% 处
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

/** 图层定位样式：背景角色强制铺满窗口（位置尺寸锁定）；text 类型自适应内容，只定位不设定宽高 */
function decorStyle(decor: AvatarDecoration): Record<string, string | number | undefined> {
  // position 必须内联：插件根节点（PluginShell）的 scoped 样式带 position:relative，
  // 特异性高于全局 .avatar-decor 的 absolute，会退化成 flow 布局导致位置全错
  if (decor.kind === "text") {
    return {
      position: "absolute",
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
    position: "absolute",
    left: locked ? "0%" : `${decor.x}%`,
    top: locked ? "0%" : `${decor.y}%`,
    width: locked ? "100%" : `${decor.width}%`,
    height: locked ? "100%" : `${decor.height}%`,
    zIndex: decor.zIndex,
    opacity: decor.opacity / 100,
    transform: decor.rotation ? `rotate(${decor.rotation}deg)` : undefined,
  };
}

function destroyModel(): void {
  loadedModelId = "";
  idleMotionGroup = "";
  playback.clear();
  actingController.dispose();
  centerCache = { key: "", y: 0 }; // 换模型后必须重扫零位
  if (l2d) {
    try {
      l2d.destroy();
    } catch {
      // 已释放或渲染上下文丢失时忽略，保证能继续加载下一个皮肤
    }
    l2d = null;
  }
  canvasEl?.remove();
  canvasEl = null;
  rebindFlameControllers();
}

function sharedAudioContext(): AudioContext {
  audioContext ??= new AudioContext();
  return audioContext;
}

async function loadModel(state: Live2dUiState, info: Live2dModelInfo): Promise<void> {
  const host = stageHost.value;
  const rig = cameraRigHost.value ?? host;
  if (!host || !rig) return;
  const token = ++loadToken;
  loadStatus.value = "loading";
  errorMessage.value = "";
  destroyModel();
  let canvas: HTMLCanvasElement | null = null;
  try {
    const source = await prepareModelSource(state, info);
    canvas = document.createElement("canvas");
    rig.appendChild(canvas);
    canvasEl = canvas;
    syncVitalityCanvasClass();
    const options: Live2DModelOptions = {
      autoAnimate: true,
      autoInteraction: false,
      tapInteraction: false,
      randomMotion: false,
      enableLipsync: false, // 口型由 TTS 事件驱动（driveMouth），不走内置音频分析
      zoomEnabled: false,
      enablePan: false,
      doubleClickReset: false,
      audioContext: sharedAudioContext(),
      cubismCorePath: "live2dcubismcore.min.js",
    };
    const next = new AvatarLive2DModel(canvas, options, source);
    // 文件清单已在 source 里，上游的 link 参数用不到（loadBuffers 被整体覆写）
    await next.load("");
    // 期间又切换了皮肤：丢弃这次过期结果
    if (token !== loadToken) {
      next.destroy();
      canvas.remove();
      return;
    }
    // 关键：高精度遮罩。默认经典路径不会把遮罩画进缓冲，口腔/额头等裁剪全失效
    enableHighPrecisionMask(next);
    preserveHiDpiBacking(next);
    // 微表情控制器在 motion/expression/physics/pose 求值后、model.update 提交前注入参数
    // 先取该皮肤的手动参数绑定，再据此建立 profile
    const bindings = await api.getActingBindings(info.id).catch(() => ({}));
    if (token !== loadToken) {
      next.destroy();
      canvas.remove();
      return;
    }
    actingController.rebuildProfile(info.id, next, bindings);
    actingController.updateSettings(actingSettings.value);
    syncBuiltinIdle(next, actingSettings.value);
    await emit("avatar-param-catalog", {
      modelId: info.id,
      ids: actingController.parameterIds(),
    });
    // 防重入：若 setParameter() 内部触发 model.update() 时防止递归爆栈
    let injecting = false;
    const runActingAndMouth = (): void => {
      if (injecting) return;
      const now = performance.now();
      // 演唱状态 400ms 无新包则回落
      if (actingSpeechState === "singing" && now - singingAt > 400) {
        actingSpeechState = speaking.value ? "speaking" : "idle";
      }
      injecting = true;
      try {
        const hasFreshMouth = now - ttsMouthAt < 250;
        actingController.update({
          nowMs: now,
          speech: actingSpeechState,
          mouthOpen: actingSpeechState === "singing" ? singMouthValue : hasFreshMouth ? ttsMouthValue : 0,
          mouthForm: hasFreshMouth ? ttsMouthForm : undefined,
          gazeFollow: currentGazeFollowInput(),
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
    installLive2dFrameHooks(next, () => playback.activeMotionParams(next), runActingAndMouth);
    // 240Hz 屏上不加锁就是 240fps 满核算力；30fps 对 Live2D 动作足够
    limitFrameRate(next, 30);
    l2d = next;
    loadedModelId = info.id;
    modelName.value = info.name;
    loadStatus.value = "ready";
    fitModel();
    resetHotkeyParams(next);
    (next.model as unknown as { saveParameters?: () => void })?.saveParameters?.();
    rebindFlameControllers();
    // 待机动作（VTube 标配 IDLE，存在才播）
    const idle = info.motions.find((rel) => stemOf(rel).toUpperCase() === "IDLE");
    idleMotionGroup = idle ? stemOf(idle) : "";
    if (idle) {
      await next.startMotion(idleMotionGroup, 0, 1);
    }
  } catch (error) {
    canvas?.remove();
    if (canvasEl === canvas) canvasEl = null;
    if (token !== loadToken) return;
    if (l2d) return; // 更新一次的加载已把状态置好
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
    modelName.value = "";
  }
}

async function loadById(id: string): Promise<void> {
  let state = cachedState ?? (cachedState = await api.getLive2dState());
  let info = state.models.find((item) => item.id === id);
  if (!info) {
    cachedState = await api.getLive2dState();
    state = cachedState;
    info = state.models.find((item) => item.id === id);
  }
  if (!info) {
    loadStatus.value = "error";
    errorMessage.value = "皮肤目录里找不到该模型，请到 Live2D 页重新扫描";
    return;
  }
  await loadModel(state, info);
}

async function loadInitial(): Promise<void> {
  try {
    const live3d = await api.getLive3dState();
    if (renderMode.value !== "live2d" || live3d.active) {
      cachedState = await api.getLive2dState().catch(() => cachedState);
      await loadLive3dModelById();
      return;
    }
    cachedState = await api.getLive2dState();
    const state = cachedState;
    const current = state.models.find((item) => item.id === state.currentModelId);
    const fallback = current ?? state.models[0];
    if (fallback) {
      await loadModel(state, fallback);
    } else {
      loadStatus.value = "idle";
    }
  } catch (error) {
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
  }
}

/** 「隐藏」即关闭窗口：销毁 webview 释放资源，下次打开由主窗口按需重建 */
async function hideWindow(): Promise<void> {
  menuOpen.value = false;
  if (!currentWindow) return;
  await emit("avatar-window-visibility", { visible: false });
  await api.closeAvatarWindow();
}

const menuButton = ref<HTMLButtonElement>();
const menuPanel = ref<HTMLElement>();

/**
 * 拖动和缩放都走 Windows 的系统移动循环：
 * startDragging / startResizeDragging 由系统接管光标，之后窗口跟着鼠标走，
 * 不是由 JS 逐帧调 setPosition（一次 IPC 要几十毫秒，必然不跟手）。
 * 锁比例由 Rust 侧 WM_SIZING 在缩放过程中直接修正矩形（见 src-tauri/src/avatar_frame.rs）。
 */
let aspectSyncTimer = 0;

/** 把当前比例同步给 Rust：原生缩放过程中由 WM_SIZING 保持该比例 */
function syncAspect(): void {
  if (!isTauri) return;
  window.clearTimeout(aspectSyncTimer);
  aspectSyncTimer = window.setTimeout(() => {
    void api.setAvatarAspect(ratioAspect(ratioMode.value)).catch(() => undefined);
  }, 50);
}

async function startDragging(event: PointerEvent): Promise<void> {
  if (locked.value || event.button !== 0 || !currentWindow) return;
  // 隐式指针捕获挂在真正被按到的元素（canvas/插件）上，不释放的话系统拿不到鼠标
  try {
    (event.target as Element | null)?.releasePointerCapture?.(event.pointerId);
  } catch {
    /* 指针可能本来就没被捕获 */
  }
  await currentWindow.startDragging();
}

/** 右下角缩放：系统原生缩放循环，比例由 Rust 的 WM_SIZING 保持 */
async function startNativeResize(event: PointerEvent): Promise<void> {
  if (locked.value || event.button !== 0 || !currentWindow) return;
  try {
    (event.target as Element | null)?.releasePointerCapture?.(event.pointerId);
  } catch {
    /* 同上 */
  }
  await currentWindow.startResizeDragging("SouthEast");
}

function resetPose(): void {
  menuOpen.value = false;
  finishAvatarDance(false);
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
  syncVitalityCanvasClass();
  headPose.value = { yaw: 0, pitch: 0, roll: 0 };
  if (renderMode.value === "live3d") {
    stopLive3d();
    live3dStage.value?.resetCamera();
    return;
  }
  if (!l2d) return;
  actingController.reset();
  void playback.resetAll(idleMotionGroup);
}

function onWindowResize(): void {
  fitModel();
}

/** 窗口被隐藏/最小化时停掉渲染循环（WebView2 关掉了后台节流，不主动停就会一直跑） */
function onVisibilityChange(): void {
  if (l2d && loadStatus.value === "ready") setAnimating(l2d, !document.hidden);
}

onMounted(async () => {
  void ensureDouyinGiftCatalog();
  await loadInitial();
  if (disposed) return;
  // 初始舞台配置：主窗口修改过后重新打开皮套窗口时，以持久化的配置为准（保留当前选中的场景）
  const initial = normalizeLinkage(cachedState?.linkage, { preserveScene: true });
  ratioMode.value = initial.windowRatio;
  actingSettings.value = initial.acting;
  setCustomEmotions(initial.customEmotions);
  applyRemoteBehaviors(feed, initial.behaviors.triggers);
  actingController.updateSettings(initial.acting);
  syncBuiltinIdle(l2d, initial.acting);
  await syncStage({ decorations: initial.decorations, modelView: initial.modelView });
  if (disposed) return;
  window.addEventListener("resize", onWindowResize);
  window.addEventListener("pointermove", onAvatarPointerMove);
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (!currentWindow) return;
  const fns = await Promise.all([
    listen("avatar-stage-dirty", () => {
      void resyncStage();
    }),
    listen<AvatarRenderMode>("avatar-render-mode", (event) => void activateRenderMode(event.payload)),
    listen<string>("avatar-load-live3d-model", (event) => void loadLive3dModelById(event.payload)),
    listen<{ performance: Live3dPerformance }>("avatar-live3d-performance", (event) => {
      void playLive3d(event.payload.performance);
    }),
    listen("avatar-live3d-stop", stopLive3d),
    listen("avatar-live3d-performance-request", () => emit("avatar-live3d-ready")),
    listen<string>("avatar-load-model", (event) => void loadById(event.payload)),
    listen<AvatarExpressionEvent | { name: string; autoRevert: boolean }>("avatar-expression", (event) => {
      const payload = event.payload;
      playback.applyExpression(payload.name, payload.autoRevert, ("taskId" in payload && payload.taskId) ? () => {
        void emit("avatar-performance-finished", { taskId: payload.taskId, part: "expression" });
      } : undefined);
    }),
    listen<AvatarMotionEvent | string>("avatar-motion", async (event) => {
      const payload = event.payload;
      const group = typeof payload === "string" ? payload : payload.group;
      if (!group) return;
      const taskId = typeof payload === "string" ? undefined : payload.taskId;
      await playback.applyMotion(group, taskId ? () => {
        void emit("avatar-performance-finished", { taskId, part: "motion" });
      } : undefined);
    }),
    listen<{ modelId: string; name: string; rel: string }>(
      "avatar-motion-updated",
      async (event) => {
        if (!l2d || loadedModelId !== event.payload.modelId) return;
        await l2d.upsertMotion(event.payload.name, event.payload.rel);
        playback.invalidateMotion(event.payload.name);
      },
    ),
    listen<{ modelId: string; name: string; rel: string }>(
      "avatar-expression-updated",
      async (event) => {
        if (!l2d || loadedModelId !== event.payload.modelId) return;
        await l2d.upsertExpression(event.payload.name, event.payload.rel);
      },
    ),
    listen("avatar-dances-updated", async () => {
      cachedState = await api.getLive2dState().catch(() => cachedState);
    }),
    listen<DancePlayEvent>("avatar-dance-play", (event) => {
      if (event.payload?.danceId) void startDancePlay(event.payload);
    }),
    listen("avatar-dance-stop", () => {
      finishAvatarDance(true);
    }),
    listen<CustomEmotionPreset[]>("avatar-acting-emotions", (event) => {
      setCustomEmotions(event.payload ?? []);
    }),
    listen<boolean>("avatar-speaking", (event) => {
      speaking.value = event.payload;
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
    listen<{ channel: FeedChannel; item: unknown }>("avatar-plugin-data", (event) => {
      applyRemoteItem(feed, event.payload.channel, event.payload.item);
    }),
    listen<WindowRatioId>("avatar-window-ratio", (event) => {
      ratioMode.value = normalizeWindowRatio(event.payload);
    }),
    listen<Record<string, string>>("avatar-acting-bindings", (event) => {
      actingController.applyBindings(event.payload);
    }),
    listen("avatar-reset", resetPose),
    listen<ActingSettings>("avatar-acting-settings", (event) => {
      actingSettings.value = event.payload;
      actingController.updateSettings(event.payload);
      syncBuiltinIdle(l2d, event.payload);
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
    listen<unknown>("avatar-platform-sync", (event) => {
      applyRemotePlatform(feed, event.payload);
    }),
    listen<unknown>("avatar-behaviors-sync", (event) => {
      applyRemoteBehaviors(feed, event.payload);
    }),
    listen<unknown>("avatar-gift-combo", (event) => {
      applyGiftComboToFeed(feed, event.payload);
    }),
    listen<unknown>("avatar-goal-state", (event) => {
      applyRemoteGoalState(feed, event.payload);
    }),
    listen<unknown>("avatar-dance-queue", (event) => {
      applyRemoteDanceQueueState(feed, event.payload);
    }),
    listen<unknown>("avatar-poll-battle", (event) => {
      applyRemotePollBattleState(feed, event.payload);
    }),
    listen<unknown>("avatar-vip-spotlight", (event) => {
      applyRemoteVipSpotlightState(feed, event.payload);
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
      syncVitalityCanvasClass();
      propsController.setVitalityStatus(vitalityStatus, performance.now());
      refreshProps();
    }),
    listen<ActingImpulseInput>("avatar-acting-impulse", (event) => {
      if (event.payload) actingController.applyImpulse(event.payload);
    }),
    currentWindow.onCloseRequested(async () => {
      // 不再拦截关闭：只同步可见状态（Alt+F4/系统关闭菜单等入口也走这条）
      await emit("avatar-window-visibility", { visible: false });
    }),
    currentWindow.onFocusChanged(({ payload: focused }) => {
      if (focused) void emit("avatar-stage-request");
    }),
    currentWindow.onResized(() => {
      fitModel();
      syncAspect();
      window.clearTimeout(sizeReportTimer);
      sizeReportTimer = window.setTimeout(() => {
        void (async () => {
          const size = await currentWindow.innerSize();
          const scale = await currentWindow.scaleFactor();
          await emit("avatar-window-size", {
            width: Math.round(size.width / scale),
            height: Math.round(size.height / scale),
          });
        })();
      }, 250);
    }),
  ]);
  if (disposed) {
    fns.forEach((unlisten) => unlisten());
    return;
  }
  unlistenFns = fns;
  // 请求主窗口补推最新舞台配置：窗口刚创建/获得焦点时，
  // 隐藏期间错过的 avatar-stage 更新一次性对齐（含场景切换、元素拖动结果）
  await emit("avatar-stage-request");
  // 主窗口发送表演前等待此握手，避免首次建窗时全局事件尚无监听者。
  await emit("avatar-live3d-ready");
  syncAspect();
});

// 比例 / 锁定 / 菜单开合都会影响原生手势的判定，变化后重新上报
watch(ratioMode, () => {
  void nextTick(syncAspect);
});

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
  window.clearTimeout(aspectSyncTimer);
  window.clearTimeout(sizeReportTimer);
  window.clearTimeout(danceIntroTimer);
  window.clearTimeout(danceClearIntroTimer);
  stopGazePoll();
  window.removeEventListener("resize", onWindowResize);
  window.removeEventListener("pointermove", onAvatarPointerMove);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  unlistenFns.forEach((unlisten) => unlisten());
  unlistenFns = [];
  stopAllEffects();
  stopBurst?.();
  stopBurst = null;
  destroyModel();
});
</script>

<template>
  <div
    class="avatar-window"
    :class="{ locked }"
    @contextmenu.prevent
  >
    <div
      ref="stageHost"
      class="avatar-stage"
      :style="backdropStyle()"
      title="按住拖动移动窗口"
      @pointerdown="startDragging"
    >
      <div ref="cameraRigHost" class="avatar-camera-rig" :style="cameraRigStyle">
        <VitalityAuraOverlay
          v-if="renderMode === 'live2d' && !danceVisible"
          :status="activeVitalityStatus"
          :anchor="live2dAnchor"
          :intensity="activeVitalityIntensity"
        />
        <Live3DStage
          v-if="renderMode === 'live3d'"
          ref="live3dStage"
          class="avatar-live3d-renderer"
          :state="live3dState"
          :model="live3dModel"
          :chrome="false"
          :live-mode="true"
          @status="onLive3dStatus"
        />
        <DanceOverlay
          v-if="renderMode === 'live2d' && activeDance && activeDanceUrl"
          ref="danceOverlayRef"
          :dance="activeDance"
          :video-url="activeDanceUrl"
          :anchor="live2dAnchor"
          :z-index="2"
          @started="onAvatarDanceStarted"
          @ended="finishAvatarDance(true)"
          @error="finishAvatarDance(true)"
        />
        <template v-if="renderMode === 'live2d'">
          <template v-for="decor in decorations" :key="`flame-${decor.id}`">
            <canvas
              v-if="decor.kind === 'effect' && decor.effect === 'flame' && decor.enabled"
              :data-flame-id="decor.id"
              data-flame-layer="behind"
              :style="{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                zIndex: 1,
              }"
            />
            <canvas
              v-if="decor.kind === 'effect' && decor.effect === 'flame' && decor.enabled"
              :data-flame-id="decor.id"
              data-flame-layer="front"
              :style="{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                zIndex: 3,
              }"
            />
          </template>
          <canvas
            v-show="burstFlameVisible"
            ref="burstFlameBehindCanvas"
            :style="{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 1,
            }"
          />
          <canvas
            v-show="burstFlameVisible"
            ref="burstFlameFrontCanvas"
            :style="{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 3,
            }"
          />
        </template>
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
      <template v-for="decor in decorations" :key="decor.id">
        <img
          v-if="decor.kind === 'image'"
          v-show="decor.enabled"
          class="avatar-decor"
          :src="decor.src"
          :alt="decor.name"
          :style="decorStyle(decor)"
          draggable="false"
        />
        <video
          v-else-if="decor.kind === 'video'"
          v-show="decor.enabled"
          class="avatar-decor"
          :src="decor.src"
          autoplay
          muted
          loop
          playsinline
          :style="decorStyle(decor)"
        />
        <canvas
          v-else-if="decor.kind === 'effect' && decor.effect !== 'flame'"
          v-show="decor.enabled"
          class="avatar-decor"
          :data-decor-id="decor.id"
          :style="decorStyle(decor)"
        />
        <component
          :is="pluginStageComponent(decor.pluginId ?? '')"
          v-else-if="decor.kind === 'plugin' && pluginStageComponent(decor.pluginId ?? '')"
          v-show="decor.enabled"
          class="avatar-decor"
          :style="decorStyle(decor)"
          :config="decor.pluginConfig ?? {}"
          :skin-id="decor.skinId ?? ''"
          :readonly="true"
        />
        <div
          v-else-if="decor.kind === 'plugin'"
          v-show="decor.enabled"
          class="avatar-decor stage-preview-plugin-missing"
          :style="decorStyle(decor)"
        >
          未知插件：{{ decor.pluginId || "（未设置）" }}
        </div>
        <div
          v-else-if="decor.kind === 'text'"
          v-show="decor.enabled"
          class="avatar-decor avatar-decor-text"
          :style="decorStyle(decor)"
        >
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
      </template>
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
      <canvas ref="burstCanvas" class="avatar-burst" />
    </div>

    <div v-if="loadStatus !== 'ready'" class="avatar-overlay">
      <strong v-if="loadStatus === 'loading'">正在加载 {{ renderMode === 'live3d' ? 'Live3D 模型' : 'Live2D 皮肤' }}…</strong>
      <template v-else-if="loadStatus === 'error'">
        <strong>{{ renderMode === 'live3d' ? 'Live3D 模型' : '皮肤' }}加载失败</strong>
        <p>{{ errorMessage }}</p>
      </template>
      <template v-else-if="renderMode === 'live3d'">
        <strong>还没有可用的 Live3D 模型</strong>
        <p>在主窗口「Live3D」页选择 VRM 模型</p>
      </template>
      <template v-else>
        <strong>还没有可用的 Live2D 皮肤</strong>
        <p>在主窗口「Live2D」页选择皮肤目录并加载皮肤</p>
      </template>
    </div>

    <div
      class="avatar-resize-handle"
      title="拖拽右下角缩放"
      @pointerdown="startNativeResize"
    />

    <button
      ref="menuButton"
      class="avatar-menu-btn"
      type="button"
      title="皮套窗口菜单"
      @click.stop="menuOpen = !menuOpen"
    >
      ⋮
    </button>

    <div
      v-if="menuOpen"
      ref="menuPanel"
      class="avatar-context-menu"
      @click.stop
      @contextmenu.prevent
    >      <div class="context-title">皮套窗口</div>
      <button
        type="button"
        @click="
          locked = !locked;
          menuOpen = false;
        "
      >
        {{ locked ? "解锁位置与缩放" : "锁定位置与缩放" }}
      </button>
      <button type="button" @click="resetPose">重置表情与口型</button>
      <div class="context-divider" />
      <button
        v-for="opt in BACKDROP_OPTIONS"
        :key="opt.id"
        type="button"
        @click="setBackdrop(opt.id)"
      >
        {{ backdropMode === opt.id ? "✓ " : "" }}{{ opt.label }}
      </button>
      <div class="context-divider" />
      <button type="button" @click="hideWindow">关闭窗口</button>
    </div>
  </div>
</template>
