<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type Emotion = "neutral" | "happy" | "surprised" | "thinking";

interface AvatarPayload {
  emotion: Emotion;
  intensity: number;
  mouthOpen: number;
}

const isTauri = "__TAURI_INTERNALS__" in window;
const currentWindow = isTauri ? getCurrentWindow() : null;
const state = reactive<AvatarPayload>({
  emotion: "neutral",
  intensity: 65,
  mouthOpen: 0,
});
const locked = ref(false);
const menuOpen = ref(false);
const resizing = ref(false);
const emotionLabels: Record<Emotion, string> = {
  neutral: "平静",
  happy: "开心",
  surprised: "惊讶",
  thinking: "思考",
};
const emotionLabel = computed(() => emotionLabels[state.emotion]);
const mouthHeight = computed(() => 3 + state.mouthOpen * 0.16);
const expressionTransform = computed(
  () => `scale(${1 + (state.intensity - 50) / 1200})`,
);

let startX = 0;
let startY = 0;
let startWidth = 420;
let startHeight = 560;
let unlistenState: UnlistenFn | undefined;
let unlistenReset: UnlistenFn | undefined;
let unlistenClose: UnlistenFn | undefined;

async function hideWindow(): Promise<void> {
  menuOpen.value = false;
  if (!currentWindow) return;
  await emit("avatar-window-visibility", { visible: false });
  await currentWindow.hide();
}

function resetPose(): void {
  state.emotion = "neutral";
  state.intensity = 65;
  state.mouthOpen = 0;
  menuOpen.value = false;
}

async function startDragging(event: PointerEvent): Promise<void> {
  if (locked.value || event.button !== 0 || !currentWindow) return;
  await currentWindow.startDragging();
}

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

onMounted(async () => {
  if (!currentWindow) return;
  unlistenState = await listen<AvatarPayload>("avatar-emotion", (event) => {
    Object.assign(state, event.payload);
  });
  unlistenReset = await listen("avatar-reset", resetPose);
  unlistenClose = await currentWindow.onCloseRequested(async (event) => {
    event.preventDefault();
    await hideWindow();
  });
});

onBeforeUnmount(() => {
  unlistenState?.();
  unlistenReset?.();
  unlistenClose?.();
});
</script>

<template>
  <div
    class="avatar-window"
    :class="[`emotion-${state.emotion}`, { locked, resizing }]"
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
      <span />{{ emotionLabel }} · 预览模型
    </div>

    <div class="avatar-character" :style="{ transform: expressionTransform }">
      <svg viewBox="0 0 360 430" role="img" aria-label="内置虚拟形象预览">
        <defs>
          <linearGradient id="avatar-hair" x1="90" y1="70" x2="270" y2="320">
            <stop stop-color="#707fb8" />
            <stop offset="1" stop-color="#303b68" />
          </linearGradient>
          <linearGradient
            id="avatar-jacket"
            x1="100"
            y1="310"
            x2="260"
            y2="430"
          >
            <stop stop-color="#7e8fe1" />
            <stop offset="1" stop-color="#6654ad" />
          </linearGradient>
        </defs>
        <ellipse cx="180" cy="414" rx="112" ry="12" fill="rgba(45,52,91,.12)" />
        <path
          d="M73 195C65 82 116 36 181 36s119 52 108 168l-24 110H94z"
          fill="url(#avatar-hair)"
        />
        <path
          d="M92 416c4-82 39-111 88-111s86 31 89 111"
          fill="url(#avatar-jacket)"
        />
        <path d="M151 283h58v54c-17 18-40 18-58 0z" fill="#f1c8bc" />
        <path d="M151 312l29 29 29-29 20 17-21 87h-56l-21-87z" fill="#f6f7ff" />
        <path d="M180 341l-13 19 13 43 13-43z" fill="#7888d6" />
        <ellipse cx="180" cy="184" rx="91" ry="113" fill="#f8d8cd" />
        <path
          d="M89 165C80 74 131 53 181 53c62 0 102 40 94 119-28-15-47-43-56-67-26 37-65 57-130 60z"
          fill="url(#avatar-hair)"
        />
        <path
          d="M99 142c-8 46-5 79 8 105-23-12-29-45-19-77zM264 137c13 43 10 81-3 110 24-13 30-48 18-80z"
          fill="#35416f"
        />
        <path
          d="M117 147q20-12 39 0M204 147q20-12 39 0"
          fill="none"
          stroke="#756072"
          stroke-width="5"
          stroke-linecap="round"
        />
        <template v-if="state.emotion === 'happy'">
          <path
            d="M119 181q18-20 36 0M205 181q18-20 36 0"
            fill="none"
            stroke="#404665"
            stroke-width="7"
            stroke-linecap="round"
          />
        </template>
        <template v-else-if="state.emotion === 'thinking'">
          <ellipse cx="139" cy="180" rx="8" ry="13" fill="#444b70" />
          <path
            d="M207 180q17-12 33 0"
            fill="none"
            stroke="#444b70"
            stroke-width="6"
            stroke-linecap="round"
          />
        </template>
        <template v-else>
          <ellipse
            cx="139"
            cy="180"
            :rx="state.emotion === 'surprised' ? 11 : 8"
            :ry="state.emotion === 'surprised' ? 17 : 13"
            fill="#444b70"
          />
          <ellipse
            cx="221"
            cy="180"
            :rx="state.emotion === 'surprised' ? 11 : 8"
            :ry="state.emotion === 'surprised' ? 17 : 13"
            fill="#444b70"
          />
          <circle cx="136" cy="176" r="3" fill="#fff" />
          <circle cx="218" cy="176" r="3" fill="#fff" />
        </template>
        <ellipse
          cx="116"
          cy="220"
          rx="19"
          ry="9"
          fill="#efa9a9"
          :opacity="state.emotion === 'happy' ? 0.65 : 0.3"
        />
        <ellipse
          cx="244"
          cy="220"
          rx="19"
          ry="9"
          fill="#efa9a9"
          :opacity="state.emotion === 'happy' ? 0.65 : 0.3"
        />
        <path
          d="M178 190l-5 22 12 2"
          fill="none"
          stroke="#d7a79f"
          stroke-width="3"
          stroke-linecap="round"
        />
        <ellipse
          cx="180"
          cy="240"
          :rx="state.emotion === 'surprised' ? 12 : 17"
          :ry="mouthHeight"
          fill="#9f5865"
        />
        <path
          d="M108 341l-30 69M252 341l30 69"
          stroke="#7685cf"
          stroke-width="26"
          stroke-linecap="round"
        />
      </svg>
    </div>

    <div class="avatar-footer-hint">右键调整窗口 · OBS 窗口采集</div>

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
      <button type="button" @click="resetPose">重置模型姿态</button>
      <button type="button" disabled>开启虚拟摄像头（待接入）</button>
      <div class="context-divider" />
      <button type="button" @click="hideWindow">隐藏窗口</button>
    </div>
  </div>
</template>
