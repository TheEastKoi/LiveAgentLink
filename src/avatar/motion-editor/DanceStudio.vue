<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";

import { api } from "../../api";
import type { Live2dModelInfo, Live2dUiState } from "../../types";
import { AVATAR_EFFECTS } from "../effects";
import { modelFileUrl, stemOf, stopDance, triggerDance } from "../link";
import DanceOverlay from "../dance/DanceOverlay.vue";
import {
  renderReferencePosePng,
  renderReferencePoseWithMetrics,
} from "../dance/alignment";
import {
  DANCE_PROMPT_PRESETS,
  DEFAULT_DANCE_CALIBRATION,
  DEFAULT_DANCE_CHOREOGRAPHY,
  DEFAULT_DANCE_CHROMA,
  buildDancePrompt,
  normalizeDanceList,
  type DanceAnchorBox,
  type DanceAsset,
} from "../dance/types";

const props = defineProps<{
  state: Live2dUiState | null;
  model: Live2dModelInfo | null;
  expressions: Array<{ name: string; rel: string }>;
  previewReadyTick: number;
  captureLive2dCanvas: () => { canvas: HTMLCanvasElement; width: number; height: number } | null;
}>();

const emit = defineEmits<{
  "dances-changed": [];
}>();

const ASPECT_PRESETS = [
  { id: "9:16", label: "9:16 竖屏 (1080×1920)", width: 1080, height: 1920 },
  { id: "3:4", label: "3:4 竖图 (1080×1440)", width: 1080, height: 1440 },
  { id: "1:1", label: "1:1 方形 (1080×1080)", width: 1080, height: 1080 },
] as const;

const BG_COLOR_PRESETS = [
  { hex: "#00ff00", label: "绿幕" },
  { hex: "#0000ff", label: "蓝幕" },
  { hex: "#ffffff", label: "白底" },
] as const;

const refAspect = ref<(typeof ASPECT_PRESETS)[number]["id"]>("9:16");
const refBgColor = ref("#00ff00");
const promptPresetId = ref(DANCE_PROMPT_PRESETS[0].id);
const promptText = ref(buildDancePrompt(promptPresetId.value, refBgColor.value));
const exportingRef = ref(false);
const importingVideo = ref(false);
const savingDances = ref(false);

const dances = ref<DanceAsset[]>([]);
const selectedId = ref("");

const studioAspect = ref<"9:16" | "16:9" | "1:1">("9:16");
const stageFrameRef = ref<HTMLDivElement>();
const stageSize = ref({ width: 320, height: 520 });
const onionSnapshotUrl = ref("");
const onionOpacity = ref(38);
const showGuides = ref(true);
const normalizedLiveAnchor = ref({ centerX: 0.5, footY: 0.92, height: 0.78 });
const refPoseTransform = reactive({ offsetX: 0, offsetY: 0, scale: 1 });
const draggingStage = ref(false);
let dragStartX = 0;
let dragStartY = 0;
let dragBaseOffsetX = 0;
let dragBaseOffsetY = 0;

watch([promptPresetId, refBgColor], () => {
  promptText.value = buildDancePrompt(promptPresetId.value, refBgColor.value);
});

const studioPlaying = ref(false);
const studioMuted = ref(false);
const studioTime = ref(0);
const studioSeekTime = ref<number | null>(null);
const overlayRef = ref<InstanceType<typeof DanceOverlay>>();

let stageResizeObserver: ResizeObserver | null = null;

const selectedDance = computed<DanceAsset | null>(
  () => dances.value.find((item) => item.id === selectedId.value) ?? null,
);

const selectedVideoUrl = computed(() => {
  if (!props.state || !props.model || !selectedDance.value) return "";
  return modelFileUrl(props.state, props.model, selectedDance.value.videoRel);
});

const stageAnchor = computed<DanceAnchorBox>(() => ({
  centerX: normalizedLiveAnchor.value.centerX * stageSize.value.width,
  footY: normalizedLiveAnchor.value.footY * stageSize.value.height,
  height: Math.max(40, normalizedLiveAnchor.value.height * stageSize.value.height),
}));

const onionStyle = computed<Record<string, string>>(() => {
  const renderedWidth = Math.min(stageSize.value.width, stageSize.value.height * (9 / 16));
  const tx = Math.round(refPoseTransform.offsetX * renderedWidth);
  const ty = Math.round(refPoseTransform.offsetY * stageSize.value.height);
  return {
    opacity: String(onionOpacity.value / 100),
    transformOrigin: `50% ${Math.round(normalizedLiveAnchor.value.footY * 100)}%`,
    transform: `translate(${tx}px, ${ty}px) scale(${refPoseTransform.scale})`,
  };
});

function resetRefPose(): void {
  refPoseTransform.offsetX = 0;
  refPoseTransform.offsetY = 0;
  refPoseTransform.scale = 1;
}

function resetPromptTemplate(): void {
  promptText.value = buildDancePrompt(promptPresetId.value, refBgColor.value);
}

function onStagePointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !stageFrameRef.value) return;
  draggingStage.value = true;
  dragStartX = event.clientX;
  dragStartY = event.clientY;
  if (selectedDance.value) {
    dragBaseOffsetX = selectedDance.value.calibration.offsetX;
    dragBaseOffsetY = selectedDance.value.calibration.offsetY;
  } else {
    dragBaseOffsetX = refPoseTransform.offsetX;
    dragBaseOffsetY = refPoseTransform.offsetY;
  }
  stageFrameRef.value.setPointerCapture?.(event.pointerId);
}

function onStagePointerMove(event: PointerEvent): void {
  if (!draggingStage.value) return;
  const dx = event.clientX - dragStartX;
  const dy = event.clientY - dragStartY;
  if (selectedDance.value) {
    const h = Math.max(40, stageAnchor.value.height);
    selectedDance.value.calibration.offsetX = Math.min(
      0.6,
      Math.max(-0.6, Math.round((dragBaseOffsetX + dx / h) * 1000) / 1000),
    );
    selectedDance.value.calibration.offsetY = Math.min(
      0.6,
      Math.max(-0.6, Math.round((dragBaseOffsetY + dy / h) * 1000) / 1000),
    );
  } else {
    const refW = Math.max(80, Math.min(stageSize.value.width, stageSize.value.height * (9 / 16)));
    const refH = Math.max(80, stageSize.value.height);
    refPoseTransform.offsetX = Math.min(
      0.45,
      Math.max(-0.45, Math.round((dragBaseOffsetX + dx / refW) * 1000) / 1000),
    );
    refPoseTransform.offsetY = Math.min(
      0.45,
      Math.max(-0.45, Math.round((dragBaseOffsetY + dy / refH) * 1000) / 1000),
    );
  }
}

function onStagePointerUp(event: PointerEvent): void {
  if (!draggingStage.value) return;
  draggingStage.value = false;
  try {
    stageFrameRef.value?.releasePointerCapture?.(event.pointerId);
  } catch {
    // 忽略未捕获
  }
}

function onStageWheel(event: WheelEvent): void {
  const delta = event.deltaY < 0 ? 0.05 : -0.05;
  if (selectedDance.value) {
    selectedDance.value.calibration.fineScale = Math.min(
      2,
      Math.max(0.4, Math.round((selectedDance.value.calibration.fineScale + delta) * 100) / 100),
    );
  } else {
    refPoseTransform.scale = Math.min(
      2,
      Math.max(0.4, Math.round((refPoseTransform.scale + delta) * 100) / 100),
    );
  }
}

const studioStageStyle = computed<Record<string, string>>(() => {
  if (studioAspect.value === "16:9") {
    return { aspectRatio: "16 / 9", width: "100%", height: "auto", maxHeight: "100%", maxWidth: "100%" };
  }
  if (studioAspect.value === "1:1") {
    return { aspectRatio: "1 / 1", width: "auto", height: "100%", maxWidth: "100%", maxHeight: "100%" };
  }
  return { aspectRatio: "9 / 16", width: "auto", height: "100%", maxWidth: "100%", maxHeight: "100%" };
});

function syncFromModel(): void {
  const list = normalizeDanceList(props.model?.dances ?? []);
  dances.value = list;
  if (!list.some((item) => item.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? "";
  }
  studioPlaying.value = false;
  studioTime.value = 0;
  studioSeekTime.value = null;
}

watch(() => props.model?.id, () => {
  resetRefPose();
  syncFromModel();
}, { immediate: true });
watch(
  () => props.model?.dances,
  (next) => {
    const normalized = normalizeDanceList(next ?? []);
    if (JSON.stringify(normalized) !== JSON.stringify(dances.value)) {
      dances.value = normalized;
      if (!normalized.some((item) => item.id === selectedId.value)) {
        selectedId.value = normalized[0]?.id ?? "";
      }
    }
  },
  { deep: true },
);

function refreshLive2dSnapshot(): void {
  const shot = props.captureLive2dCanvas();
  if (!shot || shot.width <= 0 || shot.height <= 0) return;
  try {
    const res = renderReferencePoseWithMetrics(shot.canvas, {
      width: 540,
      height: 960,
      bgColor: "rgba(0,0,0,0)",
      headMargin: 0.14,
      footMargin: 0.08,
      sideMargin: 0.16,
    });
    onionSnapshotUrl.value = res.dataUrl;
    normalizedLiveAnchor.value = {
      centerX: res.centerX,
      footY: res.footY,
      height: res.charHeight,
    };
  } catch {
    // 皮肤尚未完成首帧绘制时稍后由 previewReadyTick 触发
  }
}

watch(
  [() => props.model?.id, () => props.previewReadyTick],
  () => refreshLive2dSnapshot(),
  { immediate: true },
);

function measureStageBox(): void {
  const el = stageFrameRef.value;
  if (!el) return;
  if (el.clientWidth > 0 && el.clientHeight > 0) {
    stageSize.value = { width: el.clientWidth, height: el.clientHeight };
  }
}

watch(studioAspect, () => {
  window.setTimeout(measureStageBox, 20);
});

onMounted(() => {
  measureStageBox();
  if (stageFrameRef.value) {
    stageResizeObserver = new ResizeObserver(measureStageBox);
    stageResizeObserver.observe(stageFrameRef.value);
  }
});

onBeforeUnmount(() => {
  stageResizeObserver?.disconnect();
  stageResizeObserver = null;
});

async function exportReferencePng(): Promise<void> {
  if (!props.model || exportingRef.value) return;
  const preset = ASPECT_PRESETS.find((item) => item.id === refAspect.value) ?? ASPECT_PRESETS[0];
  exportingRef.value = true;
  try {
    const shot = props.captureLive2dCanvas();
    if (!shot) throw new Error("请先等待当前皮肤加载完成");
    const dataUrl = renderReferencePosePng(shot.canvas, {
      width: preset.width,
      height: preset.height,
      bgColor: refBgColor.value,
      offsetX: refPoseTransform.offsetX,
      offsetY: refPoseTransform.offsetY,
      scale: refPoseTransform.scale,
    });
    const saved = await api.saveDanceReferencePng(
      `${props.model.name}-舞蹈底图-${preset.id.replace(":", "x")}.png`,
      dataUrl,
    );
    if (saved) {
      ElMessage.success(`标准舞蹈底图已导出：${saved}`);
    }
  } catch (error) {
    ElMessage.error(`导出底图失败：${String(error)}`);
  } finally {
    exportingRef.value = false;
  }
}

async function copyPrompt(): Promise<void> {
  const text = promptText.value.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success("防废片提示词已复制到剪贴板，可直接粘贴到 LibTV / 可灵");
  } catch {
    ElMessage.warning("无法自动写入剪贴板，请检查系统权限");
  }
}

function fileTitleFromPath(path: string): string {
  const base = path.split(/[/\\]/).pop() ?? "新舞蹈";
  return base.replace(/\.[^.]+$/, "").slice(0, 32) || "新舞蹈";
}

async function persistDances(silent = false): Promise<void> {
  if (!props.model) return;
  savingDances.value = true;
  try {
    await api.saveModelDances(props.model.id, dances.value);
    emit("dances-changed");
    if (!silent) ElMessage.success("舞蹈配置已保存并同步到装扮台与触发器");
  } catch (error) {
    ElMessage.error(`保存舞蹈配置失败：${String(error)}`);
  } finally {
    savingDances.value = false;
  }
}

async function importVideo(): Promise<void> {
  if (!props.model || importingVideo.value) return;
  importingVideo.value = true;
  try {
    const picked = await api.pickDanceVideo();
    if (!picked) return;
    const danceId = `dance-${Date.now().toString(36)}`;
    const videoRel = await api.importDanceVideo(props.model.id, picked, danceId);
    const isWebm = videoRel.toLowerCase().endsWith(".webm");
    const asset: DanceAsset = {
      id: danceId,
      name: fileTitleFromPath(picked),
      videoRel,
      keyMode: isWebm ? "alpha" : "chroma",
      chroma: { ...DEFAULT_DANCE_CHROMA, color: refBgColor.value },
      trimStartSec: 0,
      trimEndSec: 0,
      loopCount: 1,
      volume: 0.85,
      durationSec: 0,
      width: 0,
      height: 0,
      posterDataUrl: "",
      calibration: { ...DEFAULT_DANCE_CALIBRATION },
      choreography: { ...DEFAULT_DANCE_CHOREOGRAPHY },
    };
    dances.value.push(asset);
    selectedId.value = asset.id;
    studioPlaying.value = false;
    await persistDances(true);
    ElMessage.success("已导入视频，可点击「自动对齐脚底与身高」并微调抠像后保存");
  } catch (error) {
    ElMessage.error(`导入舞蹈视频失败：${String(error)}`);
  } finally {
    importingVideo.value = false;
  }
}

async function removeDance(asset: DanceAsset): Promise<void> {
  if (!props.model) return;
  try {
    await ElMessageBox.confirm(`确定删除舞蹈「${asset.name}」及皮肤内视频文件吗？`, "删除舞蹈", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  const idx = dances.value.findIndex((item) => item.id === asset.id);
  if (idx < 0) return;
  try {
    await api.deleteDanceVideo(props.model.id, asset.videoRel);
    dances.value.splice(idx, 1);
    if (selectedId.value === asset.id) {
      selectedId.value = dances.value[0]?.id ?? "";
    }
    await persistDances(true);
    ElMessage.success("已删除舞蹈");
  } catch (error) {
    ElMessage.error(`删除失败：${String(error)}`);
  }
}

function autoAlignCurrentFrame(): void {
  const dance = selectedDance.value;
  const overlay = overlayRef.value;
  if (!dance || !overlay) return;
  const bounds = overlay.captureCurrentBounds();
  if (!bounds || !bounds.found) {
    ElMessage.warning("当前帧未检测到主体轮廓，可先拖动播放条到人物完整帧或调整容差");
    return;
  }
  dance.calibration = {
    centerX: Math.round(bounds.centerX * 1000) / 1000,
    footY: Math.round(bounds.footY * 1000) / 1000,
    charHeight: Math.round(bounds.charHeight * 1000) / 1000,
    fineScale: 1,
    offsetX: 0,
    offsetY: 0,
  };
  if (!dance.posterDataUrl) {
    dance.posterDataUrl = overlay.capturePosterDataUrl();
  }
  ElMessage.success("已按当前帧人物脚底与身高自动对齐");
}

function resetFineTune(): void {
  const dance = selectedDance.value;
  if (!dance) return;
  dance.calibration.fineScale = 1;
  dance.calibration.offsetX = 0;
  dance.calibration.offsetY = 0;
}

function onVideoMetadata(info: { durationSec: number; width: number; height: number }): void {
  const dance = selectedDance.value;
  if (!dance) return;
  let dirty = false;
  if (info.durationSec > 0 && Math.abs(dance.durationSec - info.durationSec) > 0.05) {
    dance.durationSec = Math.round(info.durationSec * 100) / 100;
    dirty = true;
  }
  if (info.width > 0 && info.height > 0 && (dance.width !== info.width || dance.height !== info.height)) {
    dance.width = info.width;
    dance.height = info.height;
    dirty = true;
  }
  window.setTimeout(() => {
    const bounds = overlayRef.value?.captureCurrentBounds();
    if (bounds?.found && !dance.posterDataUrl) {
      dance.calibration.centerX = Math.round(bounds.centerX * 1000) / 1000;
      dance.calibration.footY = Math.round(bounds.footY * 1000) / 1000;
      dance.calibration.charHeight = Math.round(bounds.charHeight * 1000) / 1000;
      dance.posterDataUrl = overlayRef.value?.capturePosterDataUrl() ?? "";
      void persistDances(true);
      return;
    }
    if (dirty) void persistDances(true);
  }, 80);
}

function onOverlayError(message: string): void {
  studioPlaying.value = false;
  ElMessage.error(message);
}

function onScrub(val: number): void {
  studioPlaying.value = false;
  studioSeekTime.value = val;
  studioTime.value = val;
}

function setTrimStart(): void {
  if (!selectedDance.value) return;
  selectedDance.value.trimStartSec = Math.round(studioTime.value * 100) / 100;
}

function setTrimEnd(): void {
  if (!selectedDance.value) return;
  selectedDance.value.trimEndSec = Math.round(studioTime.value * 100) / 100;
}

async function testOnStage(): Promise<void> {
  if (!selectedDance.value) return;
  await persistDances(true);
  await triggerDance(selectedDance.value.id);
}
</script>

<template>
  <div class="dance-studio">
    <aside class="dance-left-col">
      <div class="dance-card">
        <div class="dance-card-title">
          <span>1. 底图与防废片提示词</span>
          <span class="motion-guide-badge">LibTV / 可灵</span>
        </div>
        <div class="dance-form-row">
          <span>画幅</span>
          <el-select v-model="refAspect" size="small" style="flex: 1">
            <el-option v-for="p in ASPECT_PRESETS" :key="p.id" :label="p.label" :value="p.id" />
          </el-select>
        </div>
        <div class="dance-form-row">
          <span>底色</span>
          <div class="dance-color-pills">
            <button
              v-for="bg in BG_COLOR_PRESETS"
              :key="bg.hex"
              type="button"
              class="dance-color-pill"
              :class="{ active: refBgColor.toLowerCase() === bg.hex }"
              @click="refBgColor = bg.hex"
            >
              <i :style="{ background: bg.hex }" />{{ bg.label }}
            </button>
          </div>
        </div>
        <el-button
          type="primary"
          size="small"
          style="width: 100%"
          :loading="exportingRef"
          :disabled="!model"
          @click="exportReferencePng"
        >
          导出标准舞蹈底图 PNG
        </el-button>
        <div class="dance-form-row" style="margin-top: 4px">
          <span>提示词</span>
          <el-select v-model="promptPresetId" size="small" style="flex: 1">
            <el-option v-for="p in DANCE_PROMPT_PRESETS" :key="p.id" :label="p.label" :value="p.id" />
          </el-select>
        </div>
        <el-input
          v-model="promptText"
          type="textarea"
          :rows="4"
          resize="vertical"
          class="dance-prompt-textarea"
          placeholder="可自由编辑或直接复制下方提示词"
        />
        <div class="dance-prompt-actions">
          <el-button size="small" text @click="resetPromptTemplate">重置模板</el-button>
          <el-button size="small" plain type="primary" style="flex: 1" @click="copyPrompt">
            复制提示词
          </el-button>
        </div>
      </div>

      <div class="dance-card dance-library-card">
        <div class="dance-card-title">
          <span>2. 皮肤舞蹈库（{{ dances.length }}）</span>
          <el-button
            type="primary"
            size="small"
            plain
            :loading="importingVideo"
            :disabled="!model"
            @click="importVideo"
          >
            ＋ 导入视频
          </el-button>
        </div>
        <div v-if="!dances.length" class="dance-empty">
          <p>暂无舞蹈视频。先导出绿幕底图去 LibTV/可灵 生成后点右上角导入，支持 MP4 绿幕与透明 WebM。</p>
        </div>
        <div v-else class="dance-list">
          <div
            v-for="item in dances"
            :key="item.id"
            class="dance-list-item"
            :class="{ active: selectedId === item.id }"
            @click="selectedId = item.id"
          >
            <div class="dance-thumb">
              <img v-if="item.posterDataUrl" :src="item.posterDataUrl" :alt="item.name" />
              <span v-else>舞</span>
            </div>
            <div class="dance-meta">
              <strong>{{ item.name }}</strong>
              <span>
                {{ item.keyMode === "alpha" ? "透明通道" : "绿幕抠像" }}
                <template v-if="item.durationSec > 0"> · {{ item.durationSec.toFixed(1) }}s</template>
              </span>
            </div>
            <button
              type="button"
              class="dance-del-btn"
              title="删除舞蹈"
              @click.stop="removeDance(item)"
            >
              ×
            </button>
          </div>
        </div>
      </div>
    </aside>

    <div class="dance-center-col">
      <div class="dance-stage-toolbar">
        <div class="dance-aspect-group">
          <span>预览画幅：</span>
          <button
            v-for="ratio in (['9:16', '16:9', '1:1'] as const)"
            :key="ratio"
            type="button"
            class="dance-mini-tab"
            :class="{ active: studioAspect === ratio }"
            @click="studioAspect = ratio"
          >
            {{ ratio }}
          </button>
        </div>
        <div class="dance-onion-ctrl">
          <span>Live2D 洋葱皮</span>
          <el-slider v-model="onionOpacity" :min="0" :max="100" :step="5" size="small" style="width: 90px" />
          <el-checkbox v-model="showGuides" size="small">对齐线</el-checkbox>
          <el-button size="small" text @click="resetRefPose">居中复位</el-button>
          <el-button size="small" text @click="refreshLive2dSnapshot">刷新底图</el-button>
        </div>
      </div>

      <div class="dance-stage-viewport">
        <div
          ref="stageFrameRef"
          class="dance-stage-frame"
          :class="{ 'is-dragging': draggingStage }"
          :style="studioStageStyle"
          @pointerdown="onStagePointerDown"
          @pointermove="onStagePointerMove"
          @pointerup="onStagePointerUp"
          @pointercancel="onStagePointerUp"
          @wheel.prevent="onStageWheel"
        >
          <img
            v-if="onionSnapshotUrl"
            :src="onionSnapshotUrl"
            class="dance-onion-layer"
            :style="onionStyle"
            alt="Live2D 站姿参考"
          />
          <DanceOverlay
            v-if="selectedDance && selectedVideoUrl"
            ref="overlayRef"
            :dance="selectedDance"
            :video-url="selectedVideoUrl"
            :anchor="stageAnchor"
            :muted="studioMuted"
            :paused="!studioPlaying"
            :seek-time="studioSeekTime"
            :preview-loop="true"
            @metadata="onVideoMetadata"
            @timeupdate="studioTime = $event"
            @error="onOverlayError"
          />
          <template v-if="showGuides">
            <div
              class="dance-guide-line head"
              :style="{ top: `${Math.max(0, stageAnchor.footY - stageAnchor.height)}px` }"
              title="头顶参考线"
            />
            <div
              class="dance-guide-line foot"
              :style="{ top: `${stageAnchor.footY}px` }"
              title="脚底锚点线"
            />
            <div
              class="dance-guide-line center"
              :style="{ left: `${stageAnchor.centerX}px` }"
              title="水平中轴线"
            />
          </template>
          <div v-if="!selectedDance" class="dance-stage-placeholder">
            拖拽可移动角色 · 滚轮缩放 · 左侧导入视频后叠影校准
          </div>
        </div>
      </div>

      <div v-if="selectedDance" class="dance-transport">
        <el-button size="small" type="primary" plain @click="studioPlaying = !studioPlaying">
          {{ studioPlaying ? "暂停" : "播放预览" }}
        </el-button>
        <el-button size="small" plain @click="studioMuted = !studioMuted">
          {{ studioMuted ? "已静音" : "有声" }}
        </el-button>
        <el-slider
          :model-value="studioTime"
          :min="0"
          :max="Math.max(0.5, selectedDance.durationSec || 10)"
          :step="0.02"
          size="small"
          style="flex: 1"
          @update:model-value="onScrub(Number($event))"
        />
        <span class="motion-time">{{ studioTime.toFixed(2) }}s</span>
        <el-button size="small" @click="setTrimStart">设为起点</el-button>
        <el-button size="small" @click="setTrimEnd">设为终点</el-button>
        <el-button type="primary" plain size="small" @click="autoAlignCurrentFrame">
          自动对齐脚底与身高
        </el-button>
      </div>
    </div>

    <aside class="dance-right-col">
      <template v-if="selectedDance">
        <div class="dance-card">
          <div class="dance-card-title"><span>基础与裁切</span></div>
          <label class="dance-field"
            ><span>舞蹈名称</span
            ><el-input v-model="selectedDance.name" size="small" maxlength="32"
          /></label>
          <div class="dance-pair-row">
            <label class="dance-field"
              ><span>起点(秒)</span
              ><el-input-number v-model="selectedDance.trimStartSec" :min="0" :max="600" :step="0.1" size="small" controls-position="right"
            /></label>
            <label class="dance-field"
              ><span>终点(0=结尾)</span
              ><el-input-number v-model="selectedDance.trimEndSec" :min="0" :max="600" :step="0.1" size="small" controls-position="right"
            /></label>
          </div>
          <div class="dance-pair-row">
            <label class="dance-field"
              ><span>循环(0=无限)</span
              ><el-input-number v-model="selectedDance.loopCount" :min="0" :max="20" :step="1" size="small" controls-position="right"
            /></label>
            <label class="dance-field"
              ><span>淡入淡出ms</span
              ><el-input-number v-model="selectedDance.choreography.fadeMs" :min="0" :max="600" :step="20" size="small" controls-position="right"
            /></label>
          </div>
          <div class="dance-slider-row">
            <span>音量 {{ Math.round(selectedDance.volume * 100) }}%</span>
            <el-slider v-model="selectedDance.volume" :min="0" :max="1" :step="0.05" size="small" />
          </div>
        </div>

        <div class="dance-card">
          <div class="dance-card-title">
            <span>透明抠像</span>
            <el-select v-model="selectedDance.keyMode" size="small" style="width: 118px">
              <el-option label="幕布实时抠像" value="chroma" />
              <el-option label="WebM透明通道" value="alpha" />
            </el-select>
          </div>
          <template v-if="selectedDance.keyMode === 'chroma'">
            <div class="dance-form-row">
              <span>底色</span>
              <div class="dance-color-pills">
                <button
                  v-for="bg in BG_COLOR_PRESETS"
                  :key="bg.hex"
                  type="button"
                  class="dance-color-pill"
                  :class="{ active: selectedDance.chroma.color.toLowerCase() === bg.hex }"
                  @click="selectedDance.chroma.color = bg.hex"
                >
                  <i :style="{ background: bg.hex }" />{{ bg.label }}
                </button>
              </div>
              <el-color-picker v-model="selectedDance.chroma.color" size="small" />
            </div>
            <div class="dance-slider-row">
              <span>色度容差 {{ selectedDance.chroma.similarity.toFixed(2) }}</span>
              <el-slider v-model="selectedDance.chroma.similarity" :min="0.02" :max="0.65" :step="0.01" size="small" />
            </div>
            <div class="dance-slider-row">
              <span>边缘羽化 {{ selectedDance.chroma.smoothness.toFixed(2) }}</span>
              <el-slider v-model="selectedDance.chroma.smoothness" :min="0.01" :max="0.35" :step="0.01" size="small" />
            </div>
            <div class="dance-slider-row">
              <span>去溢色 {{ selectedDance.chroma.spill.toFixed(2) }}</span>
              <el-slider v-model="selectedDance.chroma.spill" :min="0" :max="1" :step="0.05" size="small" />
            </div>
          </template>
          <p v-else class="dance-hint">已启用原生透明通道（VP9 Alpha WebM）直出模式。</p>
        </div>

        <div class="dance-card">
          <div class="dance-card-title">
            <span>位置与身高微调</span>
            <el-button size="small" text @click="resetFineTune">重置微调</el-button>
          </div>
          <div class="dance-slider-row">
            <span>身高倍率 {{ Math.round(selectedDance.calibration.fineScale * 100) }}%</span>
            <el-slider v-model="selectedDance.calibration.fineScale" :min="0.4" :max="2" :step="0.02" size="small" />
          </div>
          <div class="dance-slider-row">
            <span>左右偏移 {{ (selectedDance.calibration.offsetX * 100).toFixed(0) }}%</span>
            <el-slider v-model="selectedDance.calibration.offsetX" :min="-0.6" :max="0.6" :step="0.01" size="small" />
          </div>
          <div class="dance-slider-row">
            <span>上下偏移 {{ (selectedDance.calibration.offsetY * 100).toFixed(0) }}%</span>
            <el-slider v-model="selectedDance.calibration.offsetY" :min="-0.6" :max="0.6" :step="0.01" size="small" />
          </div>
        </div>

        <div class="dance-card">
          <div class="dance-card-title"><span>出场与收尾联动</span></div>
          <label class="dance-field"
            ><span>开场前摇(ms，先演完表情/粒子再出舞蹈)</span
            ><el-input-number v-model="selectedDance.choreography.introMs" :min="0" :max="3000" :step="100" size="small" controls-position="right" style="width: 100%"
          /></label>
          <label class="dance-field"
            ><span>开场表情</span
            ><el-select v-model="selectedDance.choreography.introExpression" clearable size="small" placeholder="不改变">
              <el-option v-for="e in expressions" :key="e.rel" :label="e.name" :value="stemOf(e.rel)" />
            </el-select></label
          >
          <label class="dance-field"
            ><span>开场粒子</span
            ><el-select v-model="selectedDance.choreography.introEffect" clearable size="small" placeholder="无">
              <el-option v-for="ef in AVATAR_EFFECTS" :key="ef.id" :label="ef.label" :value="ef.id" />
            </el-select></label
          >
          <label class="dance-field"
            ><span>开场字幕</span
            ><el-input v-model="selectedDance.choreography.introSubtitle" size="small" placeholder="例如：♪ 幽灵舞时间到~"
          /></label>
          <label class="dance-field"
            ><span>收尾表情</span
            ><el-select v-model="selectedDance.choreography.outroExpression" clearable size="small" placeholder="恢复自然">
              <el-option v-for="e in expressions" :key="e.rel" :label="e.name" :value="stemOf(e.rel)" />
            </el-select></label
          >
        </div>

        <div class="dance-save-bar">
          <el-button size="small" plain @click="testOnStage">舞台试播</el-button>
          <el-button size="small" @click="stopDance">停止</el-button>
          <el-button type="primary" size="small" :loading="savingDances" @click="persistDances(false)">
            保存配置
          </el-button>
        </div>
      </template>
      <div v-else class="dance-card dance-empty">
        <strong>未选中舞蹈</strong>
        <p>导入舞蹈视频并选中后，可在这里配置抠像、脚底对齐微调与开场特效联动。</p>
      </div>
    </aside>
  </div>
</template>
