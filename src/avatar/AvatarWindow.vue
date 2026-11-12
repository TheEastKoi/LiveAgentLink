<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Live2DModelOptions } from "live2d-renderer/build/renderer/types";

import { api } from "../api";
import { modelFileUrl, normalizeLinkage, stemOf } from "./link";
import { AvatarLive2DModel, enableHighPrecisionMask, modelAspect, prepareModelSource } from "./live2d";
import { startAvatarEffect } from "./effects";
import type { Live2dModelInfo, Live2dUiState } from "../types";
import type { AvatarDecoration, AvatarStageConfig, ModelView } from "./link";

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
/** 直播间装扮图层（来自主窗口推送或初始读取的联动配置） */
const decorations = ref<AvatarDecoration[]>([]);
/** 角色手动视图：null = 自动适配窗口 */
const modelView = ref<ModelView | null>(null);
/** 运行中的粒子动效：图层 id → 停止函数（移除/停用/卸载时必须调用） */
const effectRuns = new Map<string, () => void>();

function stopEffect(id: string): void {
  effectRuns.get(id)?.();
  effectRuns.delete(id);
}

function stopAllEffects(): void {
  for (const stop of effectRuns.values()) stop();
  effectRuns.clear();
}

/** 更新图层并同步动效生命周期：新动效在 canvas 挂载后启动，消失/停用的动效关闭 */
async function syncStage(config: AvatarStageConfig): Promise<void> {
  decorations.value = config.decorations;
  modelView.value = config.modelView;
  await nextTick();
  fitModel(); // 角色手动视图变化后立即重定位
  for (const [id] of effectRuns) {
    const decor = config.decorations.find((item) => item.id === id);
    if (!decor || decor.kind !== "effect" || !decor.enabled) stopEffect(id);
  }
  startPendingEffects(config.decorations);
}

/** 为已启用但尚未启动的动效找画布；找不到时稍后重试一次（应对连续推送渲染未落地的瞬间） */
function startPendingEffects(list: AvatarDecoration[], retried = false): void {
  const host = stageHost.value;
  if (!host) return;
  let pending = false;
  for (const decor of list) {
    if (decor.kind !== "effect" || !decor.enabled || effectRuns.has(decor.id)) continue;
    const canvas = host.querySelector<HTMLCanvasElement>(
      `canvas[data-decor-id="${decor.id}"]`,
    );
    if (canvas) effectRuns.set(decor.id, startAvatarEffect(canvas, decor.effect));
    else pending = true;
  }
  if (pending && !retried) {
    window.setTimeout(() => startPendingEffects(decorations.value, true), 120);
  }
}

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

// live2d-renderer/Cubism 体积大且只在皮套窗口使用，随 AvatarWindow 异步 chunk 加载
let l2d: AvatarLive2DModel | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let audioContext: AudioContext | null = null;
let mouthValue = 0;
let speakPhase = 0;
/** 演唱口型：来自主窗口 Web Audio 频谱能量，400ms 未更新自动失效（演唱暂停/结束） */
let singMouthValue = 0;
let singMouthAt = 0;
let unlistenFns: UnlistenFn[] = [];
let cachedState: Live2dUiState | null = null;
/** 加载序号：快速连续切换皮肤时，过期的加载结果直接丢弃，避免覆盖新模型 */
let loadToken = 0;

/** 口型驱动：包进模型 update 的最前面，保证写在动作/表情求值之前（与官方 lipsync 同一时机） */
function driveMouth(model: AvatarLive2DModel): void {
  let target = 0;
  if (performance.now() - singMouthAt < 400) {
    // 演唱优先：真实音频能量，覆盖 TTS 假口型
    target = singMouthValue;
  } else if (speaking.value) {
    speakPhase += 0.32 + Math.random() * 0.08;
    target = 0.2 + 0.6 * Math.abs(Math.sin(speakPhase));
  }
  mouthValue += (target - mouthValue) * 0.45;
  model.setParameter("ParamMouthOpenY", mouthValue);
}

/** 让模型按窗口尺寸适配：scale=1 时角色高度正好铺满画布，据此按宽高比收放 */
function fitModel(): void {
  const host = stageHost.value;
  if (!l2d || !canvasEl || !host) return;
  const width = host.clientWidth;
  const height = host.clientHeight;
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
    l2d.centerModel();
    l2d.x = width - (view.x / 100) * width;
    l2d.y += (view.y / 100) * height;
  } else {
    l2d.scale = baseScale;
    l2d.x = width / 2;
    l2d.y = 0;
    l2d.centerModel();
  }
}

/** 图层定位样式：背景角色强制铺满窗口（位置尺寸锁定）；text 类型自适应内容，只定位不设定宽高 */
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

function destroyModel(): void {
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
}

function sharedAudioContext(): AudioContext {
  audioContext ??= new AudioContext();
  return audioContext;
}

async function loadModel(state: Live2dUiState, info: Live2dModelInfo): Promise<void> {
  const host = stageHost.value;
  if (!host) return;
  const token = ++loadToken;
  loadStatus.value = "loading";
  errorMessage.value = "";
  destroyModel();
  let canvas: HTMLCanvasElement | null = null;
  try {
    const source = await prepareModelSource(state, info);
    canvas = document.createElement("canvas");
    host.appendChild(canvas);
    canvasEl = canvas;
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
    const baseUpdate = next.update.bind(next);
    next.update = () => {
      driveMouth(next);
      baseUpdate();
    };
    l2d = next;
    modelName.value = info.name;
    loadStatus.value = "ready";
    fitModel();
    resetHotkeyParams();
    // 待机动作（VTube 标配 IDLE，存在才播）
    const idle = info.motions.find((rel) => stemOf(rel).toUpperCase() === "IDLE");
    if (idle) {
      const handle = await next.startMotion(stemOf(idle), 0, 1);
      if (handle === undefined) flashMotionNotice("待机动作未能播放");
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

/**
 * VTube 热键挂件（黑脸/脸红/眼镜等 key* 参数）在 moc3 里的存档值常常是「开」，
 * VTube Studio 运行时会每帧按用户开关覆写，我们这里统一关掉，避免脸上挂黑色方块
 */
function resetHotkeyParams(): void {
  if (!l2d) return;
  const core = l2d.model as unknown as {
    getModel?: () => { parameters?: { ids?: ArrayLike<string>; minimumValues?: ArrayLike<number>; count?: number } };
  };
  const params = core.getModel?.().parameters;
  if (!params?.ids) return;
  const count = params.count ?? params.ids.length;
  for (let i = 0; i < count; i += 1) {
    const id = params.ids[i];
    if (/^key\d*$/i.test(id)) {
      l2d.setParameter(id, params.minimumValues?.[i] ?? 0);
    }
  }
}

function resetPose(): void {
  menuOpen.value = false;
  mouthValue = 0;
  if (!l2d) return;
  // 表情是常驻 motion 队列，重置=清空表情队列；口型参数归零
  const manager = l2d.expressionManager as unknown as { stopAllMotions?: () => void } | null;
  manager?.stopAllMotions?.();
  l2d.setParameter("ParamMouthOpenY", 0);
}

function onWindowResize(): void {
  fitModel();
}

onMounted(async () => {
  await loadInitial();
  // 初始舞台配置：主窗口修改过后重新打开皮套窗口时，以持久化的配置为准
  const initial = normalizeLinkage(cachedState?.linkage);
  await syncStage({ decorations: initial.decorations, modelView: initial.modelView });
  window.addEventListener("resize", onWindowResize);
  if (!currentWindow) return;
  unlistenFns = [
    await listen<AvatarStageConfig>("avatar-stage", (event) => {
      void syncStage(event.payload);
    }),
    await listen<string>("avatar-load-model", (event) => void loadById(event.payload)),    await listen<string>("avatar-expression", (event) => {
      if (!l2d) return;
      const name = event.payload;
      if (name) {
        l2d.setExpression(name);
      } else {
        const manager = l2d.expressionManager as unknown as { stopAllMotions?: () => void } | null;
        manager?.stopAllMotions?.();
      }
    }),
    await listen<string>("avatar-motion", async (event) => {
      if (!l2d || !event.payload) return;
      // FORCE 优先级：打断待机/当前动作，确保点击立即有反应
      const handle = await l2d.startMotion(event.payload, 0, 3);
      if (handle === undefined) flashMotionNotice(`动作「${event.payload}」未能播放`);
    }),
    await listen<boolean>("avatar-speaking", (event) => {
      speaking.value = event.payload;
    }),
    await listen<number>("avatar-sing-mouth", (event) => {
      singMouthValue = Math.min(1, Math.max(0, event.payload));
      singMouthAt = performance.now();
    }),
    await listen("avatar-reset", resetPose),
    await currentWindow.onCloseRequested(async (event) => {
      event.preventDefault();
      await hideWindow();
    }),
  ];
  // 兜底：部分环境窗口缩放不触发 webview 的 resize 事件；
  // 窗口尺寸变化（含右下角拖拽缩放）防抖回传主窗口，让预览比例与控制区同步
  let sizeReportTimer = 0;
  unlistenFns.push(
    await currentWindow.onResized(() => {
      fitModel();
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
  );
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onWindowResize);
  unlistenFns.forEach((unlisten) => unlisten());
  unlistenFns = [];
  stopAllEffects();
  destroyModel();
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
    >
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
          v-else-if="decor.kind === 'effect'"
          v-show="decor.enabled"
          class="avatar-decor"
          :data-decor-id="decor.id"
          :style="decorStyle(decor)"
        />
        <div
          v-else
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
    </div>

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

    <div class="avatar-footer-hint">右键菜单 · 拖拽移动 · 右下角缩放</div>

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
