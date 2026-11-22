<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../../api";
import { modelFileUrl } from "../link";
import type { Live2dModelInfo, Live2dUiState } from "../../types";
import type { AvatarLive2DModel } from "../live2d";
import { collectEditableParams, type EditableParam } from "./core/params";
import { captureFaceFromVideo } from "./capture/face";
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
const motions = ref<string[]>([]);
const search = ref("");
const curves = ref<EditCurve[]>([]);
const selectedId = ref("");
const selectedKey = ref<number | null>(null);
const duration = ref(6);
const fps = ref(60);
const loop = ref(false);
const interpolation = ref<Motion3SegmentKind>("bezier");
const playhead = ref(0);
const playing = ref(false);
const actionName = ref("神之动作");
const videoInput = ref<HTMLInputElement>();
const captureBusy = ref(false);
const captureProgress = ref(0);
const modelHost = ref<HTMLDivElement>();
const error = ref("");

let player: AvatarLive2DModel | null = null;
let loadToken = 0;
let raf = 0;
let lastTick = 0;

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

function segmentsOf(curve: EditCurve): Motion3Curve {
  return {
    target: "Parameter",
    id: curve.id,
    segments: keyframesToSegments(curve.keys, interpolation.value),
  };
}

function valueAt(curve: EditCurve, t: number): number {
  return sampleCurve(segmentsOf(curve), t);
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
  selectedKey.value = null;
}

function removeCurve(id: string): void {
  curves.value = curves.value.filter((curve) => curve.id !== id);
  if (selectedId.value === id) {
    selectedId.value = "";
    selectedKey.value = null;
  }
}

function laneRatio(event: PointerEvent | MouseEvent, lane: HTMLElement): number {
  const rect = lane.getBoundingClientRect();
  const ratio = rect.width <= 0 ? 0 : (event.clientX - rect.left) / rect.width;
  return Math.min(1, Math.max(0, ratio));
}

function seek(event: MouseEvent, lane: HTMLElement): void {
  playhead.value = laneRatio(event, lane);
}

function addKeyAt(ratio: number, curve: EditCurve): void {
  const key = { t: ratio, value: valueAt(curve, ratio) };
  const keys = [...curve.keys, key].sort((a, b) => a.t - b.t);
  curve.keys = keys;
  selectedId.value = curve.id;
  selectedKey.value = keys.indexOf(key);
}

function onLaneDoubleClick(event: MouseEvent, curve: EditCurve): void {
  const lane = event.currentTarget as HTMLElement;
  addKeyAt(laneRatio(event, lane), curve);
}

function startDrag(event: PointerEvent, curve: EditCurve, index: number): void {
  event.stopPropagation();
  selectedId.value = curve.id;
  selectedKey.value = index;
  const lane = (event.currentTarget as HTMLElement).parentElement as HTMLElement;
  if (!lane) return;
  const move = (moveEvent: PointerEvent) => {
    const ratio = laneRatio(moveEvent, lane);
    const key = curve.keys[index];
    if (!key) return;
    key.t = ratio;
    curve.keys = [...curve.keys].sort((a, b) => a.t - b.t);
    selectedKey.value = curve.keys.indexOf(key);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function removeSelectedKey(): void {
  const curve = selectedCurve.value;
  if (!curve || selectedKey.value === null) return;
  if (curve.keys.length <= 2) {
    ElMessage.warning("每条曲线至少保留两个关键帧");
    return;
  }
  curve.keys = curve.keys.filter((_, index) => index !== selectedKey.value);
  selectedKey.value = null;
}

function currentKey(): EditKey | null {
  const curve = selectedCurve.value;
  if (!curve || selectedKey.value === null) return null;
  return curve.keys[selectedKey.value] ?? null;
}

function updateKeyValue(value: number): void {
  const key = currentKey();
  if (key) key.value = value;
}

function updateKeyTime(value: number): void {
  const key = currentKey();
  if (key) key.t = Math.min(1, Math.max(0, value));
}

function applyPreview(): void {
  if (!player) return;
  for (const curve of curves.value) {
    player.setParameterRaw(curve.id, valueAt(curve, playhead.value));
  }
}

function tick(now: number): void {
  if (!playing.value) return;
  const delta = lastTick ? (now - lastTick) / 1000 : 0;
  lastTick = now;
  const span = Math.max(0.1, duration.value);
  playhead.value += delta / span;
  if (playhead.value >= 1) {
    if (loop.value) {
      playhead.value = 0;
    } else {
      playhead.value = 1;
      playing.value = false;
    }
  }
  raf = requestAnimationFrame(tick);
}

function togglePlay(): void {
  playing.value = !playing.value;
  if (playing.value) {
    if (playhead.value >= 1) playhead.value = 0;
    lastTick = 0;
    raf = requestAnimationFrame(tick);
  } else {
    cancelAnimationFrame(raf);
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
    motions.value = data.motions;
  } catch (loadError) {
    error.value = String(loadError);
  }
  await loadPreview(info);
}

async function loadPreview(info: Live2dModelInfo): Promise<void> {
  const mount = modelHost.value;
  if (!mount || !state.value) return;
  const token = ++loadToken;
  destroyPreview();
  const live2d = await import("../live2d");
  const source = await live2d.prepareModelSource(state.value, info);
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
    live2d.enableHighPrecisionMask(next);
    live2d.preserveHiDpiBacking(next);
    const cubismModel = next.model;
    if (cubismModel) {
      const baseModelUpdate = cubismModel.update.bind(cubismModel);
      cubismModel.update = () => {
        applyPreview();
        baseModelUpdate();
      };
    }
    live2d.limitFrameRate(next, 30);
    player = next;
  } catch (loadError) {
    canvas.remove();
    error.value = `模型加载失败：${String(loadError)}`;
  }
}

function destroyPreview(): void {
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
      keys: segmentsToKeyframes(curve.segments),
    }));
    duration.value = doc.meta.duration;
    fps.value = doc.meta.fps;
    loop.value = doc.meta.loop;
    actionName.value = name;
    selectedId.value = curves.value[0]?.id ?? "";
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
      segments: keyframesToSegments(curve.keys, interpolation.value),
    })),
  };
  try {
    const json = JSON.stringify(serializeMotion3(document));
    const path = await api.saveMotion3(modelId.value, name, json);
    ElMessage.success(`已导出 ${path}，重新扫描模型后可在动作列表看到`);
    if (!motions.value.includes(name)) motions.value = [...motions.value, name].sort();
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
    const result = await captureFaceFromVideo(video, {
      onProgress: (ratio) => {
        captureProgress.value = ratio;
      },
    });
    const known = new Set(params.value.map((param) => param.id));
    const next: EditCurve[] = [];
    for (const [id, samples] of Object.entries(result.curves)) {
      if (!known.has(id) || !samples.length) continue;
      next.push({ id, name: id, keys: samples });
    }
    if (!next.length) {
      ElMessage.warning("没有识别到可用的参数，换一段正脸视频试试");
      return;
    }
    curves.value = next;
    selectedId.value = next[0]?.id ?? "";
    selectedKey.value = null;
    duration.value = Math.max(0.2, Math.round(result.duration * 100) / 100);
    playhead.value = 0;
    actionName.value = `${actionName.value || "视频"}动作`;
    ElMessage.success(`已从 ${result.frames} 帧中提取 ${next.length} 条曲线`);
  } catch (captureError) {
    ElMessage.error(`视频动捕失败：${String(captureError)}`);
  } finally {
    URL.revokeObjectURL(url);
    captureBusy.value = false;
    captureProgress.value = 0;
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
  cancelAnimationFrame(raf);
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
        <p v-if="error" class="motion-error">{{ error }}</p>
      </div>
    </div>
    <div class="motion-timeline">
      <div class="motion-transport">
        <el-button size="small" @click="togglePlay">{{ playing ? "暂停" : "播放" }}</el-button>
        <span class="motion-time">{{ (playhead * duration).toFixed(2) }}s / {{ duration.toFixed(2) }}s</span>
        <el-button size="small" :disabled="!selectedCurve" @click="addKeyAt(playhead, selectedCurve!)">添加关键帧</el-button>
        <el-button size="small" :disabled="selectedKey === null" @click="removeSelectedKey">删除关键帧</el-button>
        <template v-if="currentKey()">
          <span class="motion-unit">时间</span>
          <el-input-number :model-value="Number(currentKey()!.t.toFixed(3))" :min="0" :max="1" :step="0.01" size="small" controls-position="right" style="width: 100px" @update:model-value="updateKeyTime" />
          <span class="motion-unit">值</span>
          <el-input-number :model-value="Number(currentKey()!.value.toFixed(3))" :step="1" size="small" controls-position="right" style="width: 110px" @update:model-value="updateKeyValue" />
        </template>
      </div>
      <div class="motion-tracks">
        <div v-for="curve in curves" :key="curve.id" class="motion-track">
          <button class="motion-track-name" :class="{ active: selectedId === curve.id }" @click="selectedId = curve.id; selectedKey = null">
            {{ curve.name }}
            <i class="motion-track-del" @click.stop="removeCurve(curve.id)">×</i>
          </button>
          <div class="motion-lane" @click="seek($event, $event.currentTarget as HTMLElement)" @dblclick="onLaneDoubleClick($event, curve)">
            <span class="motion-playhead" :style="{ left: `${playhead * 100}%` }"></span>
            <i
              v-for="(key, index) in curve.keys"
              :key="index"
              class="motion-key"
              :class="{ active: selectedId === curve.id && selectedKey === index }"
              :style="{ left: `${key.t * 100}%` }"
              @pointerdown="startDrag($event, curve, index)"
            ></i>
          </div>
        </div>
        <p v-if="!curves.length" class="motion-empty motion-empty-wide">左侧点一个参数开始编排；双击轨道可添加关键帧</p>
      </div>
    </div>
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
  min-height: 320px;
}
.motion-params {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.motion-param-list {
  overflow: auto;
  max-height: 340px;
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
  min-height: 320px;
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
@media (max-width: 980px) {
  .motion-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
