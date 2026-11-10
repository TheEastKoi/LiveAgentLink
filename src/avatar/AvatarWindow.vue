<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type * as PixiModule from "pixi.js";
import type { Live2DModel as Live2DModelType } from "pixi-live2d-display/cubism4";

import { api } from "../api";
import { modelFileUrl, stemOf } from "./link";
import type { Live2dModelInfo, Live2dUiState } from "../types";

type LoadStatus = "idle" | "loading" | "ready" | "error";

const isTauri = "__TAURI_INTERNALS__" in window;
const currentWindow = isTauri ? getCurrentWindow() : null;
const locked = ref(false);
const menuOpen = ref(false);
const resizing = ref(false);
const speaking = ref(false);
const loadStatus = ref<LoadStatus>("idle");
const errorMessage = ref("");
const modelName = ref("");
const motionNotice = ref("");
const stageHost = ref<HTMLElement>();

const badgeText = computed(() => {
  if (loadStatus.value === "loading") return "皮肤加载中…";
  if (loadStatus.value === "error") return "皮肤加载失败";
  if (loadStatus.value === "ready") {
    const talk = speaking.value ? " · 说话中" : "";
    return motionNotice.value || `${modelName.value}${talk}`;
  }
  return "未加载皮肤";
});

let motionNoticeTimer = 0;

/** 动作播放结果短暂提示（成功/失败原因），2.5 秒后自动消隐 */
function flashMotionNotice(text: string): void {
  motionNotice.value = text;
  window.clearTimeout(motionNoticeTimer);
  motionNoticeTimer = window.setTimeout(() => {
    motionNotice.value = "";
  }, 2500);
}

// pixi / pixi-live2d-display 体积大且只在皮套窗口使用，全部按需动态加载
let PIXI: typeof PixiModule | null = null;
let Live2DModelCtor: typeof Live2DModelType | null = null;
let MotionPriorityRef: { IDLE: number; FORCE?: number } | null = null;
let pixiApp: PixiModule.Application | null = null;
let model: Live2DModelType | null = null;
let modelBaseWidth = 0;
let modelBaseHeight = 0;
let mouthValue = 0;
let speakPhase = 0;
let unlistenFns: UnlistenFn[] = [];
let cachedState: Live2dUiState | null = null;

/** Cubism Core 是 emscripten UMD，用传统 script 标签注入全局最稳妥 */
async function ensureCubismCore(): Promise<void> {
  const scope = window as unknown as { Live2DCubismCore?: unknown };
  if (scope.Live2DCubismCore) return;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "live2dcubismcore.min.js";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Cubism Core 运行时加载失败"));
    document.head.appendChild(script);
  });
  if (!scope.Live2DCubismCore) {
    throw new Error("Cubism Core 未注册到全局环境");
  }
}

function fitModel(): void {
  if (!pixiApp || !model || modelBaseWidth <= 0 || modelBaseHeight <= 0) return;
  const { width, height } = pixiApp.screen;
  const scale = Math.min(width / modelBaseWidth, height / modelBaseHeight) * 0.95;
  model.scale.set(scale);
  model.x = (width - modelBaseWidth * scale) / 2;
  model.y = height - modelBaseHeight * scale;
}

function destroyModel(): void {
  if (model) {
    pixiApp?.stage.removeChild(model);
    model.destroy();
    model = null;
  }
}

async function loadModel(state: Live2dUiState, info: Live2dModelInfo): Promise<void> {
  if (!pixiApp || !Live2DModelCtor || !MotionPriorityRef) return;
  loadStatus.value = "loading";
  errorMessage.value = "";
  destroyModel();
  try {
    const settingsUrl = modelFileUrl(state, info, info.modelFile);
    const response = await fetch(settingsUrl);
    if (!response.ok) throw new Error(`模型描述文件读取失败（HTTP ${response.status}）`);
    const settings = (await response.json()) as Record<string, unknown> & {
      FileReferences?: Record<string, unknown>;
    };
    // VTube Studio 模型的动作/表情不写在 model3.json 里，这里按目录扫描结果注入
    const refs = (settings.FileReferences = settings.FileReferences ?? {});
    const motions: Record<string, { File: string }[]> = {};
    for (const rel of info.motions) motions[stemOf(rel)] = [{ File: rel }];
    refs.Motions = motions;
    refs.Expressions = info.expressions.map((rel) => ({ Name: stemOf(rel), File: rel }));
    (settings as { url?: string }).url = settingsUrl;

    const next = await Live2DModelCtor.from(settings as never, {
      autoInteract: false,
      crossOrigin: "anonymous",
    });
    model = next;
    modelBaseWidth = next.width;
    modelBaseHeight = next.height;
    pixiApp.stage.addChild(next);
    fitModel();
    modelName.value = info.name;
    loadStatus.value = "ready";
    resetHotkeyParams();
    // 待机动作（VTube 标配 IDLE，存在才播）
    const idleGroup = Object.keys(motions).find((group) => group.toUpperCase() === "IDLE");
    if (idleGroup) {
      void next
        .motion(idleGroup, 0, MotionPriorityRef.IDLE as never)
        .then((ok) => {
          if (ok === false) flashMotionNotice("待机动作未能播放");
        })
        .catch(() => flashMotionNotice("待机动作加载出错"));
    }
    // 预加载全部动作文件：加载阶段就暴露问题（点击失败会在徽章悬浮提示原因）
    const motionManager = (next as unknown as {
      internalModel?: { motionManager?: { loadMotion?: (g: string, i: number) => Promise<unknown> } };
    }).internalModel?.motionManager;
    for (const [group] of Object.entries(motions)) {
      void motionManager
        ?.loadMotion?.(group, 0)
        .then((loaded) => {
          if (!loaded) flashMotionNotice(`动作「${group}」加载失败`);
        })
        .catch((e: unknown) =>
          flashMotionNotice(`动作「${group}」加载出错：${String(e).slice(0, 60)}`),
        );
    }
  } catch (error) {
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
    modelName.value = "";
  }
}

async function loadById(id: string): Promise<void> {
  const state = cachedState ?? (cachedState = await api.getLive2dState());
  const info = state.models.find((item) => item.id === id);
  if (!info) {
    loadStatus.value = "error";
    errorMessage.value = "皮肤目录里找不到该模型，请到 Live2D 页重新扫描";
    return;
  }
  await loadModel(state, info);
}

async function loadInitial(): Promise<void> {
  try {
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

async function hideWindow(): Promise<void> {
  menuOpen.value = false;
  if (!currentWindow) return;
  await emit("avatar-window-visibility", { visible: false });
  await currentWindow.hide();
}

async function startDragging(event: PointerEvent): Promise<void> {
  if (locked.value || event.button !== 0 || !currentWindow) return;
  await currentWindow.startDragging();
}

let startX = 0;
let startY = 0;
let startWidth = 420;
let startHeight = 560;

async function startResize(event: PointerEvent): Promise<void> {
  if (locked.value || event.button !== 0 || !currentWindow) return;
  const target = event.currentTarget as HTMLElement;
  const size = await currentWindow.innerSize();
  const scale = await currentWindow.scaleFactor();
  startX = event.screenX;
  startY = event.screenY;
  startWidth = size.width / scale;
  startHeight = size.height / scale;
  resizing.value = true;
  target.setPointerCapture(event.pointerId);
}

async function resizeWindow(event: PointerEvent): Promise<void> {
  if (!resizing.value || locked.value || !currentWindow) return;
  const width = Math.max(280, startWidth + event.screenX - startX);
  const height = Math.max(360, startHeight + event.screenY - startY);
  await currentWindow.setSize(new LogicalSize(width, height));
}

function stopResize(): void {
  resizing.value = false;
}

function setMouthParam(value: number): void {
  if (!model) return;
  (model.internalModel.coreModel as { setParameterValueById?: (id: string, v: number) => void })
    .setParameterValueById?.("ParamMouthOpenY", value);
}

/**
 * VTube 热键挂件（黑脸/脸红/眼镜等 key* 参数）在 moc3 里的存档值常常是「开」，
 * VTube Studio 运行时会每帧按用户开关覆写，我们这里统一关掉，避免脸上挂黑色方块
 */
function resetHotkeyParams(): void {
  if (!model) return;
  const core = model.internalModel.coreModel as {
    _model?: {
      parameters?: { ids?: ArrayLike<string>; minimumValues?: ArrayLike<number>; count?: number };
    };
    setParameterValueById?: (id: string, v: number) => void;
  };
  const params = core._model?.parameters;
  if (!params?.ids || !core.setParameterValueById) return;
  const count = params.count ?? params.ids.length;
  for (let i = 0; i < count; i += 1) {
    const id = params.ids[i];
    if (/^key\d*$/i.test(id)) {
      core.setParameterValueById(id, params.minimumValues?.[i] ?? 0);
    }
  }
}

function resetPose(): void {
  menuOpen.value = false;
  mouthValue = 0;
  void model?.expression().catch(() => undefined);
  setMouthParam(0);
}

onMounted(async () => {
  const host = stageHost.value;
  if (!host) return;
  try {
    loadStatus.value = "loading";
    await ensureCubismCore();
    PIXI = await import("pixi.js");
    const cubism4 = await import("pixi-live2d-display/cubism4");
    Live2DModelCtor = cubism4.Live2DModel;
    MotionPriorityRef = cubism4.MotionPriority;
  } catch (error) {
    loadStatus.value = "error";
    errorMessage.value = error instanceof Error ? error.message : String(error);
    return;
  }
  pixiApp = new PIXI.Application({
    backgroundAlpha: 0,
    resizeTo: host,
    autoDensity: true,
    antialias: true,
  });
  host.appendChild(pixiApp.view as HTMLCanvasElement);
  pixiApp.renderer.on("resize", fitModel);
  // 口型驱动：挂在共享 ticker 的 LOW 优先级，保证在模型动作/表情更新之后写入
  PIXI.Ticker.shared.add(
    () => {
      if (!model) return;
      let target = 0;
      if (speaking.value) {
        speakPhase += 0.32 + Math.random() * 0.08;
        target = 0.2 + 0.6 * Math.abs(Math.sin(speakPhase));
      }
      mouthValue += (target - mouthValue) * 0.45;
      setMouthParam(mouthValue);
    },
    undefined,
    PIXI.UPDATE_PRIORITY.LOW,
  );
  await loadInitial();
  if (!currentWindow) return;
  unlistenFns = [
    await listen<string>("avatar-load-model", (event) => void loadById(event.payload)),
    await listen<string>("avatar-expression", (event) => {
      if (!model) return;
      const name = event.payload;
      if (name) {
        void model.expression(name).catch(() => undefined);
      } else {
        void model.expression().catch(() => undefined);
      }
    }),
    await listen<string>("avatar-motion", (event) => {
      if (!model || !event.payload) return;
      // FORCE 优先级：打断待机/当前动作，确保点击立即有反应
      const priority = (MotionPriorityRef?.FORCE ?? 3) as never;
      void model
        .motion(event.payload, 0, priority)
        .then((ok) => {
          if (ok === false) flashMotionNotice(`动作「${event.payload}」未能播放`);
        })
        .catch(() => flashMotionNotice(`动作「${event.payload}」加载出错`));
    }),
    await listen<boolean>("avatar-speaking", (event) => {
      speaking.value = event.payload;
    }),
    await listen("avatar-reset", resetPose),
    await currentWindow.onCloseRequested(async (event) => {
      event.preventDefault();
      await hideWindow();
    }),
  ];
});

onBeforeUnmount(() => {
  unlistenFns.forEach((unlisten) => unlisten());
  unlistenFns = [];
  destroyModel();
  pixiApp?.destroy(true);
  pixiApp = null;
});
</script>

<template>
  <div
    class="avatar-window"
    :class="{ locked, resizing, speaking }"
    @contextmenu.prevent="menuOpen = true"
    @click="menuOpen = false"
  >
    <div class="avatar-hover-bar" @contextmenu.stop.prevent="menuOpen = true">
      <button
        type="button"
        class="avatar-drag-handle"
        :title="locked ? '位置已锁定' : '拖动窗口'"
        @pointerdown="startDragging"
      >
        <span />{{ locked ? "位置已锁定" : "皮套窗口" }}
      </button>
      <button type="button" title="隐藏窗口" @click="hideWindow">隐藏</button>
    </div>

    <div class="avatar-emotion-badge">
      <span />{{ badgeText }}
    </div>

    <div
      ref="stageHost"
      class="avatar-stage"
      title="按住拖动移动窗口"
      @pointerdown="startDragging"
    />

    <div v-if="loadStatus !== 'ready'" class="avatar-overlay">
      <strong v-if="loadStatus === 'loading'">正在加载 Live2D 皮肤…</strong>
      <template v-else-if="loadStatus === 'error'">
        <strong>皮肤加载失败</strong>
        <p>{{ errorMessage }}</p>
      </template>
      <template v-else>
        <strong>还没有可用的 Live2D 皮肤</strong>
        <p>在主窗口「Live2D」页选择皮肤目录并加载皮肤</p>
      </template>
    </div>

    <div class="avatar-footer-hint">右键菜单 · OBS 窗口采集</div>

    <div
      class="avatar-resize-handle"
      title="拖拽缩放"
      @pointerdown="startResize"
      @pointermove="resizeWindow"
      @pointerup="stopResize"
      @pointercancel="stopResize"
    />

    <div
      v-if="menuOpen"
      class="avatar-context-menu"
      @click.stop
      @contextmenu.prevent
    >
      <div class="context-title">皮套窗口</div>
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
      <button type="button" @click="hideWindow">隐藏窗口</button>
    </div>
  </div>
</template>
