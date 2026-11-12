<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import { startAvatarEffect } from "./effects";
import type { AvatarDecoration, ModelView } from "./link";

/**
 * 装扮预览画布：按皮套窗口相同的图层栈等比渲染，并支持拖拽编辑。
 * 直接修改传入的响应式 draft 对象，通过 changed 事件通知上层保存/推送。
 */
const props = defineProps<{
  decorations: AvatarDecoration[];
  modelView: ModelView | null;
  /** 当前皮肤缩略图（模型占位）；为空时显示占位框 */
  modelIcon: string;
  /** 当前选中的图层 id（model-selected 时选中角色） */
  selectedId: string;
  modelSelected: boolean;
  /** 预览筛选：背景 / 贴图 / 特效 各自的显示开关 */
  filter: { background: boolean; overlay: boolean; effect: boolean };
}>();

const emit = defineEmits<{
  select: [id: string];
  "select-model": [];
  "init-model": [];
  changed: [];
}>();

const host = ref<HTMLElement>();
/** 预览内运行的动效：图层 id → 停止函数 */
const effectRuns = new Map<string, () => void>();

function stopEffect(id: string): void {
  effectRuns.get(id)?.();
  effectRuns.delete(id);
}

function visibleDecor(decor: AvatarDecoration): boolean {
  if (decor.kind === "effect") return props.filter.effect;
  return decor.role === "background" ? props.filter.background : props.filter.overlay;
}

/** 实际渲染的图层（受筛选影响），动效生命周期也以这份为准 */
const shownDecorations = computed(() => props.decorations.filter(visibleDecor));

function decorStyle(decor: AvatarDecoration): Record<string, string | number | undefined> {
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

/** 模型占位框：位置/大小语义与皮套窗口的手动视图一致（x 居中 50，y 为垂直偏移，100=自动大小） */
const modelBox = computed<Record<string, string>>(() => {
  const view = props.modelView;
  const x = view?.x ?? 50;
  const y = view?.y ?? 0;
  const scale = view?.scale ?? 100;
  return {
    left: `${x}%`,
    top: `calc(50% + ${y}%)`,
    height: `${98 * (scale / 100)}%`,
  };
});

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** ---------- 拖拽编辑 ---------- */

type DragMode = "move" | "resize" | "model-move" | "model-scale";

let dragMode: DragMode | null = null;
let dragDecor: AvatarDecoration | null = null;
let startLeft = 0;
let startTop = 0;
let startWidth = 0;
let startHeight = 0;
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
  startLeft = decor.x;
  startTop = decor.y;
  startWidth = decor.width;
  startHeight = decor.height;
}

function onDecorPointerMove(event: PointerEvent): void {
  if (!dragMode || !dragDecor || !host.value) return;
  const rect = host.value.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dx = ((event.movementX || 0) / rect.width) * 100;
  const dy = ((event.movementY || 0) / rect.height) * 100;
  if (dragMode === "move") {
    dragDecor.x = clamp(startLeft + cumulative("x", dx), 0, 100);
    dragDecor.y = clamp(startTop + cumulative("y", dy), 0, 100);
  } else if (dragMode === "resize") {
    dragDecor.width = clamp(startWidth + cumulative("w", dx), 1, 100);
    dragDecor.height = clamp(startHeight + cumulative("h", dy), 1, 100);
  }
  emit("changed");
}

/** 累计位移：movementX/Y 每次事件只给增量，这里按拖动会话累计 */
const dragAccum = { x: 0, y: 0, w: 0, h: 0 };

function cumulative(key: "x" | "y" | "w" | "h", delta: number): number {
  dragAccum[key] += delta;
  return dragAccum[key];
}

function endDecorDrag(): void {
  dragMode = null;
  dragDecor = null;
  dragAccum.x = 0;
  dragAccum.y = 0;
  dragAccum.w = 0;
  dragAccum.h = 0;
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
  startPointerY = event.clientY;
  dragAccum.x = 0;
  dragAccum.y = 0;
}

function onModelPointerMove(event: PointerEvent): void {
  if (!dragMode || !host.value) return;
  const view = props.modelView;
  if (!view) return; // 等 init-model 响应后再生效
  const rect = host.value.getBoundingClientRect();
  if (dragMode === "model-move") {
    const moveX = ((event.movementX || 0) / rect.width) * 100;
    const moveY = ((event.movementY || 0) / rect.height) * 100;
    view.x = clamp(startLeft + cumulative("x", moveX), 0, 100);
    view.y = clamp(startTop + cumulative("y", moveY), -100, 100);
    emit("changed");
  } else if (dragMode === "model-scale") {
    // 垂直拖动调整大小：向上放大，向下缩小
    view.scale = clamp(Math.round(startScale - (event.clientY - startPointerY) * 0.5), 10, 300);
    emit("changed");
  }
}

function endModelDrag(): void {
  dragMode = null;
  dragAccum.x = 0;
  dragAccum.y = 0;
}

function onHostPointerDown(): void {
  // 点空白处取消选中
  if (!dragMode) emit("select", "");
}

/** ---------- 动效生命周期 ---------- */

async function syncEffects(): Promise<void> {
  await nextTick();
  const root = host.value;
  if (!root) return;
  for (const [id] of effectRuns) {
    const decor = shownDecorations.value.find((item) => item.id === id);
    if (!decor || decor.kind !== "effect" || !decor.enabled) stopEffect(id);
  }
  for (const decor of shownDecorations.value) {
    if (decor.kind !== "effect" || !decor.enabled || effectRuns.has(decor.id)) continue;
    const canvas = root.querySelector<HTMLCanvasElement>(
      `canvas[data-decor-id="${decor.id}"]`,
    );
    if (canvas) effectRuns.set(decor.id, startAvatarEffect(canvas, decor.effect));
  }
}

watch(
  () => [props.decorations, props.filter] as const,
  () => {
    void syncEffects();
  },
  { deep: true, flush: "post" },
);

onBeforeUnmount(() => {
  for (const stop of effectRuns.values()) stop();
  effectRuns.clear();
});
</script>

<template>
  <div ref="host" class="stage-preview" @pointerdown="onHostPointerDown">
    <template v-for="decor in shownDecorations" :key="decor.id">
      <div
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
          v-else
          v-show="decor.enabled"
          class="stage-preview-decor"
          :data-decor-id="decor.id"
        />
        <span
          v-if="selectedId === decor.id && decor.role !== 'background'"
          class="sp-handle"
          @pointerdown="beginDecorDrag($event, decor, 'resize')"
        />
      </div>
    </template>
    <!-- 模型占位：z-index 10，与皮套窗口的画布同级 -->
    <div
      class="stage-preview-model"
      :class="{ 'is-selected': modelSelected }"
      :style="{ ...modelBox, zIndex: 10 }"
      @pointerdown="beginModelDrag($event, 'model-move')"
      @pointermove="onModelPointerMove"
      @pointerup="endModelDrag"
      @pointercancel="endModelDrag"
    >
      <img v-if="modelIcon" :src="modelIcon" alt="模型预览" draggable="false" />
      <span v-else>模型</span>
      <span v-if="modelSelected" class="sp-handle" @pointerdown="beginModelDrag($event, 'model-scale')" />
    </div>
  </div>
</template>
