<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import {
  computeDancePlacement,
  measureCharacterBoundsFromRgba,
  type DanceFlameSource,
  type DancePlacementRect,
  type MeasuredCharacterBounds,
} from "./alignment";
import { ChromaVideoRenderer } from "./chromaRenderer";
import type { DanceAnchorBox, DanceAsset } from "./types";

const props = withDefaults(
  defineProps<{
    dance: DanceAsset | null;
    videoUrl: string;
    anchor: DanceAnchorBox;
    muted?: boolean;
    paused?: boolean;
    seekTime?: number | null;
    previewLoop?: boolean;
    zIndex?: number;
  }>(),
  {
    muted: false,
    paused: false,
    seekTime: null,
    previewLoop: false,
    zIndex: 10,
  },
);

const emit = defineEmits<{
  started: [];
  ended: [];
  error: [message: string];
  timeupdate: [currentTime: number];
  metadata: [info: { durationSec: number; width: number; height: number }];
}>();

const videoRef = ref<HTMLVideoElement>();
const canvasRef = ref<HTMLCanvasElement>();
const naturalSize = ref({ width: 0, height: 0 });
const visible = ref(false);

let renderer: ChromaVideoRenderer | null = null;
let rafId = 0;
let loopsDone = 0;
let handlingSegmentEnd = false;
let finishing = false;
let fadeOutTimer = 0;
let activeRunToken = 0;

const placementRect = computed<DancePlacementRect | null>(() => {
  const dance = props.dance;
  if (!dance) return null;
  const size =
    naturalSize.value.width > 0 && naturalSize.value.height > 0
      ? naturalSize.value
      : { width: dance.width || 720, height: dance.height || 1280 };
  return computeDancePlacement(props.anchor, size, dance.calibration);
});

const boxStyle = computed<Record<string, string>>(() => {
  const dance = props.dance;
  const rect = placementRect.value;
  if (!dance || !rect) return {} as Record<string, string>;
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    zIndex: String(props.zIndex),
    opacity: visible.value ? "1" : "0",
    transition: `opacity ${dance.choreography.fadeMs}ms ease`,
  };
});

function stopRenderLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function renderChromaOnce(): void {
  const video = videoRef.value;
  const dance = props.dance;
  if (!video || !dance || dance.keyMode !== "chroma") return;
  if (!renderer && canvasRef.value) {
    renderer = new ChromaVideoRenderer(canvasRef.value);
  }
  renderer?.renderFrame(video, dance.chroma);
}

function tickChromaLoop(): void {
  rafId = 0;
  const dance = props.dance;
  if (!dance || dance.keyMode !== "chroma") return;
  renderChromaOnce();
  rafId = requestAnimationFrame(tickChromaLoop);
}

function startRenderLoop(): void {
  stopRenderLoop();
  if (props.dance?.keyMode === "chroma") {
    tickChromaLoop();
  }
}

function effectiveStart(dance: DanceAsset): number {
  return Math.max(0, dance.trimStartSec || 0);
}

function effectiveEnd(dance: DanceAsset, duration: number): number {
  if (dance.trimEndSec > 0 && dance.trimEndSec <= duration) {
    return dance.trimEndSec;
  }
  return duration;
}

function applyVolume(): void {
  const video = videoRef.value;
  if (!video || !props.dance) return;
  const muted = props.muted || props.dance.volume <= 0;
  video.muted = muted;
  video.volume = muted ? 0 : Math.min(1, Math.max(0, props.dance.volume));
}

function finishDance(): void {
  if (finishing) return;
  finishing = true;
  visible.value = false;
  const fadeMs = props.dance?.choreography.fadeMs ?? 120;
  window.clearTimeout(fadeOutTimer);
  fadeOutTimer = window.setTimeout(() => {
    stopRenderLoop();
    videoRef.value?.pause();
    emit("ended");
  }, Math.max(20, fadeMs));
}

function handleSegmentBoundary(): void {
  const video = videoRef.value;
  const dance = props.dance;
  if (!video || !dance || handlingSegmentEnd || finishing) return;
  handlingSegmentEnd = true;
  loopsDone += 1;
  const infinite = props.previewLoop || dance.loopCount <= 0;
  if (infinite || loopsDone < dance.loopCount) {
    video.currentTime = effectiveStart(dance);
    if (!props.paused) {
      void video.play().catch(() => undefined);
    }
    window.setTimeout(() => {
      handlingSegmentEnd = false;
    }, 60);
    return;
  }
  video.pause();
  finishDance();
}

function onLoadedMetadata(): void {
  const video = videoRef.value;
  const dance = props.dance;
  if (!video || !dance) return;
  naturalSize.value = {
    width: video.videoWidth || dance.width || 720,
    height: video.videoHeight || dance.height || 1280,
  };
  emit("metadata", {
    durationSec: Number.isFinite(video.duration) ? video.duration : dance.durationSec,
    width: naturalSize.value.width,
    height: naturalSize.value.height,
  });
  const startAt =
    typeof props.seekTime === "number" && Number.isFinite(props.seekTime)
      ? Math.max(0, props.seekTime)
      : effectiveStart(dance);
  try {
    video.currentTime = startAt;
  } catch {
    // 忽略尚未可寻址时异常
  }
  applyVolume();
  if (dance.keyMode === "chroma") {
    startRenderLoop();
  }
  if (!props.paused) {
    void video.play().then(
      () => {
        if (dance.keyMode === "chroma") renderChromaOnce();
        visible.value = true;
        emit("started");
      },
      (err) => emit("error", `视频播放失败：${String(err)}`),
    );
  } else {
    visible.value = true;
  }
}

function onTimeUpdate(): void {
  const video = videoRef.value;
  const dance = props.dance;
  if (!video || !dance) return;
  emit("timeupdate", video.currentTime);
  if (dance.keyMode === "chroma") {
    renderChromaOnce();
  }
  if (props.paused) return;
  const dur = Number.isFinite(video.duration) ? video.duration : dance.durationSec;
  if (dur > 0 && dance.trimEndSec > 0 && video.currentTime >= effectiveEnd(dance, dur) - 0.03) {
    handleSegmentBoundary();
  }
}

function onEnded(): void {
  handleSegmentBoundary();
}

function onSeeked(): void {
  if (props.dance?.keyMode === "chroma") {
    renderChromaOnce();
  }
}

function onVideoError(): void {
  const err = videoRef.value?.error;
  emit("error", err?.message || "舞蹈视频解码失败，请确认视频为 H.264 MP4 或 VP9 WebM");
}

/** 供 DanceStudio「自动对齐脚底与身高」调用：从当前帧直接读取 RGBA 并测出紧凑边界。 */
function captureCurrentBounds(): MeasuredCharacterBounds | null {
  const video = videoRef.value;
  const dance = props.dance;
  if (!video || !dance || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }
  const probeW = Math.min(360, video.videoWidth);
  const probeH = Math.max(1, Math.round((probeW * video.videoHeight) / video.videoWidth));
  const probe = document.createElement("canvas");
  probe.width = probeW;
  probe.height = probeH;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, probeW, probeH);
  const rgba = ctx.getImageData(0, 0, probeW, probeH).data;
  return measureCharacterBoundsFromRgba(rgba, probeW, probeH, dance.keyMode, dance.chroma);
}

/** 截取当前视频帧缩略图 dataURL（供舞蹈卡片展示）。 */
function capturePosterDataUrl(): string {
  const video = videoRef.value;
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return "";
  const w = 160;
  const h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(video, 0, 0, w, h);
  return c.toDataURL("image/jpeg", 0.78);
}

/** 供人物火焰特效采集当前舞蹈帧及其在舞台上的对齐矩形。 */
function getFlameSource(): DanceFlameSource | null {
  if (!visible.value || !props.dance || !placementRect.value) return null;
  if (props.dance.keyMode === "chroma") {
    const canvas = canvasRef.value;
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null;
    return { element: canvas, rect: placementRect.value };
  }
  const video = videoRef.value;
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  return { element: video, rect: placementRect.value };
}

defineExpose({ captureCurrentBounds, capturePosterDataUrl, renderChromaOnce, getFlameSource });

watch(
  () => [props.dance?.id, props.videoUrl] as const,
  async () => {
    activeRunToken += 1;
    const token = activeRunToken;
    window.clearTimeout(fadeOutTimer);
    stopRenderLoop();
    loopsDone = 0;
    handlingSegmentEnd = false;
    finishing = false;
    visible.value = false;
    naturalSize.value = { width: 0, height: 0 };

    if (!props.dance || !props.videoUrl) return;
    await nextTick();
    if (token !== activeRunToken) return;
    const video = videoRef.value;
    if (!video) return;
    applyVolume();
    video.load();
  },
  { immediate: true },
);

watch(
  () => [props.dance?.keyMode, props.dance?.chroma] as const,
  async () => {
    await nextTick();
    if (props.dance?.keyMode === "chroma") {
      startRenderLoop();
    } else {
      stopRenderLoop();
    }
  },
  { deep: true },
);

watch(
  () => [props.muted, props.dance?.volume] as const,
  () => applyVolume(),
);

watch(
  () => props.paused,
  (paused) => {
    const video = videoRef.value;
    if (!video || !props.dance) return;
    if (paused) {
      video.pause();
      if (props.dance.keyMode === "chroma") renderChromaOnce();
    } else {
      void video.play().catch(() => undefined);
    }
  },
);

watch(
  () => props.seekTime,
  (sec) => {
    const video = videoRef.value;
    if (!video || typeof sec !== "number" || !Number.isFinite(sec)) return;
    try {
      video.currentTime = Math.max(0, sec);
      if (props.dance?.keyMode === "chroma") renderChromaOnce();
    } catch {
      // 忽略未就绪寻址
    }
  },
);

onBeforeUnmount(() => {
  window.clearTimeout(fadeOutTimer);
  stopRenderLoop();
  videoRef.value?.pause();
  renderer?.dispose();
  renderer = null;
});
</script>

<template>
  <div v-if="dance && videoUrl" class="dance-overlay-box" :style="boxStyle">
    <video
      ref="videoRef"
      :class="dance.keyMode === 'chroma' ? 'dance-video-source' : 'dance-media-surface'"
      :src="videoUrl"
      crossorigin="anonymous"
      playsinline
      preload="auto"
      @loadedmetadata="onLoadedMetadata"
      @timeupdate="onTimeUpdate"
      @seeked="onSeeked"
      @ended="onEnded"
      @error="onVideoError"
    />
    <canvas
      v-if="dance.keyMode === 'chroma'"
      ref="canvasRef"
      class="dance-media-surface"
    />
  </div>
</template>

<style scoped>
.dance-overlay-box {
  position: absolute;
  pointer-events: none;
  user-select: none;
}

.dance-media-surface {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  object-fit: fill;
  pointer-events: none;
}

.dance-video-source {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}
</style>
