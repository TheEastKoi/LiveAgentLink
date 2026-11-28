<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../../api";
import type { Live3dModelInfo, Live3dUiState } from "../../types";
import Live3DStage from "./Live3DStage.vue";
import {
  playLive3dPerformance,
  selectLive3dModel,
  stopLive3dPerformance,
} from "./link";
import { motionCatalogJson, parseAiLive3dPerformance } from "./core/ai";
import {
  CAMERA_PRESETS,
  cameraKeyFromPreset,
  createDefaultPerformance,
  normalizeLive3dPerformance,
  serializeLive3dPerformance,
  type Live3dCameraKey,
  type Live3dPerformance,
} from "./core/performance";

const state = ref<Live3dUiState | null>(null);
const rootInput = ref("");
const currentModelId = ref("");
const section = ref<"model" | "motion">("model");
const loading = ref(false);
const stageStatus = ref<"idle" | "loading" | "ready" | "error">("idle");
const stage = ref<InstanceType<typeof Live3DStage>>();
const motionNames = ref<string[]>([]);
const performanceDocument = ref<Live3dPerformance>(createDefaultPerformance());
const selectedKeyId = ref("camera-front");
const playhead = ref(0);
const playing = ref(false);
const liveSending = ref(false);
const aiVisible = ref(false);
const aiBusy = ref(false);
const aiPrompt = ref("");
const aiMessages = ref<Array<{ role: "user" | "assistant"; text: string; error?: boolean }>>([]);
let initializedMotion = false;

const currentModel = computed<Live3dModelInfo | null>(() =>
  state.value?.models.find((item) => item.id === currentModelId.value) ?? null,
);
const selectedKey = computed<Live3dCameraKey | null>(() =>
  performanceDocument.value.camera.keys.find((key) => key.id === selectedKeyId.value) ?? null,
);
const ready = computed(() => stageStatus.value === "ready" && !!currentModel.value);

const examples = [
  "8 秒舞蹈，先正面全身，2 秒后右前推近，6 秒环绕到侧面，最后回正。",
  "用半身特写开场，切到左前俯视，再缓慢拉远到全身。",
  "镜头节奏活泼一点，正面、右前、仰视交替，最后回到正面。",
];

function selectFirstKey(): void {
  selectedKeyId.value = performanceDocument.value.camera.keys[0]?.id ?? "";
}

function resetDocument(motion = ""): void {
  performanceDocument.value = createDefaultPerformance(motion);
  playhead.value = 0;
  playing.value = false;
  selectFirstKey();
}

async function refresh(preserve = true): Promise<void> {
  loading.value = true;
  try {
    state.value = await api.getLive3dState();
    rootInput.value = state.value.root;
    const exists = state.value.models.some((item) => item.id === currentModelId.value);
    if (!preserve || !exists) {
      currentModelId.value = state.value.models.some((item) => item.id === state.value?.currentModelId)
        ? state.value.currentModelId
        : state.value.models[0]?.id ?? "";
      motionNames.value = [];
      resetDocument();
    }
  } catch (error) {
    ElMessage.error(`Live3D 目录读取失败：${String(error)}`);
  } finally {
    loading.value = false;
  }
}

async function applyRoot(): Promise<void> {
  if (!rootInput.value.trim()) {
    ElMessage.warning("请填写 Live3D 模型根目录");
    return;
  }
  loading.value = true;
  try {
    state.value = await api.setLive3dRoot(rootInput.value.trim());
    rootInput.value = state.value.root;
    currentModelId.value = state.value.models[0]?.id ?? "";
    motionNames.value = [];
    resetDocument();
    ElMessage.success(`发现 ${state.value.models.length} 个 VRM 模型`);
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    loading.value = false;
  }
}

async function selectModel(id: string): Promise<void> {
  if (!id || loading.value) return;
  loading.value = true;
  try {
    state.value = await selectLive3dModel(id);
    currentModelId.value = id;
    motionNames.value = [];
    initializedMotion = false;
    resetDocument();
  } catch (error) {
    ElMessage.error(`Live3D 模型选择失败：${String(error)}`);
  } finally {
    loading.value = false;
  }
}

function onClips(names: string[]): void {
  motionNames.value = names;
  if (names.length === 0) return;
  const currentMotion = performanceDocument.value.motion;
  if ((!initializedMotion && !currentMotion) || (currentMotion && !names.includes(currentMotion))) {
    const preferred = names.find((name) => /dance|舞蹈/i.test(name))
      ?? names.find((name) => !/idle|待机/i.test(name))
      ?? names[0]
      ?? "";
    performanceDocument.value.motion = preferred;
  }
  initializedMotion = true;
}

function normalized(): Live3dPerformance {
  performanceDocument.value = normalizeLive3dPerformance(performanceDocument.value);
  if (!selectedKey.value) selectFirstKey();
  return performanceDocument.value;
}

async function preview(): Promise<void> {
  if (!stage.value || !ready.value) {
    ElMessage.warning("请等待 VRM 模型加载完成");
    return;
  }
  try {
    playhead.value = 0;
    await stage.value.play(normalized());
    playing.value = true;
  } catch (error) {
    playing.value = false;
    ElMessage.error(String(error));
  }
}

function stopPreview(): void {
  stage.value?.stop();
  playing.value = false;
  playhead.value = 0;
}

function addKey(presetId = "front"): void {
  const documentValue = performanceDocument.value;
  if (documentValue.camera.keys.length >= 24) {
    ElMessage.warning("最多 24 个镜头关键帧");
    return;
  }
  const last = documentValue.camera.keys[documentValue.camera.keys.length - 1];
  const proposed = playhead.value > 0 ? playhead.value : (last?.time ?? 0) + documentValue.duration / 4;
  const key = cameraKeyFromPreset(presetId, Math.min(documentValue.duration, proposed));
  documentValue.camera.keys.push(key);
  documentValue.camera.keys.sort((a, b) => a.time - b.time);
  selectedKeyId.value = key.id;
}

function captureCameraKey(): void {
  if (!stage.value) return;
  const documentValue = performanceDocument.value;
  if (documentValue.camera.keys.length >= 24) {
    ElMessage.warning("最多 24 个镜头关键帧");
    return;
  }
  const time = Math.min(documentValue.duration, Math.max(0, playhead.value));
  const key = stage.value.captureCameraKey(time, `采样 · ${time.toFixed(1)}s`);
  const existingIndex = documentValue.camera.keys.findIndex((item) => Math.abs(item.time - time) < 0.05);
  if (existingIndex >= 0) {
    key.id = documentValue.camera.keys[existingIndex].id;
    documentValue.camera.keys[existingIndex] = key;
  } else {
    documentValue.camera.keys.push(key);
    documentValue.camera.keys.sort((a, b) => a.time - b.time);
  }
  selectedKeyId.value = key.id;
  ElMessage.success("已采样当前交互镜头到时间轴");
}

function applyPreset(presetId: string): void {
  if (!selectedKey.value) {
    addKey(presetId);
    return;
  }
  const current = selectedKey.value;
  const next = cameraKeyFromPreset(presetId, current.time, current.id);
  next.transition = current.transition;
  Object.assign(current, next);
}

function removeKey(id: string): void {
  const keys = performanceDocument.value.camera.keys;
  if (keys.length <= 1) {
    ElMessage.warning("至少保留一个镜头关键帧");
    return;
  }
  performanceDocument.value.camera.keys = keys.filter((key) => key.id !== id);
  selectFirstKey();
}

function loadExample(): void {
  const motion = motionNames.value.find((name) => /dance|舞蹈/i.test(name)) ?? performanceDocument.value.motion;
  const next = createDefaultPerformance(motion);
  next.name = "示例：推近与环绕";
  next.summary = "正面开场，右前推近，侧面与背面环绕，最后回正。";
  next.duration = 8;
  next.camera.keys = [
    cameraKeyFromPreset("front", 0, "example-front"),
    cameraKeyFromPreset("right", 2, "example-right"),
    cameraKeyFromPreset("half", 4, "example-half"),
    cameraKeyFromPreset("side", 6, "example-side"),
    cameraKeyFromPreset("front", 8, "example-end"),
  ];
  performanceDocument.value = normalizeLive3dPerformance(next);
  selectFirstKey();
  ElMessage.success("示例镜头已放入草稿，点击试播查看");
}

async function save(): Promise<void> {
  if (!currentModel.value) return;
  const documentValue = normalized();
  if (documentValue.motion && !motionNames.value.includes(documentValue.motion)) {
    ElMessage.error("当前动作不属于这个模型，请重新选择");
    return;
  }
  try {
    const path = await api.saveLive3dPerformance(
      currentModel.value.id,
      documentValue.name,
      serializeLive3dPerformance(documentValue),
    );
    ElMessage.success(`已保存 ${path}`);
    await refresh(true);
  } catch (error) {
    ElMessage.error(`保存失败：${String(error)}`);
  }
}

async function loadPerformance(path: string): Promise<void> {
  if (!currentModel.value) return;
  try {
    const raw = await api.readLive3dPerformance(currentModel.value.id, path);
    const next = normalizeLive3dPerformance(JSON.parse(raw));
    performanceDocument.value = next;
    playhead.value = 0;
    selectFirstKey();
    section.value = "motion";
    if (next.motion && !motionNames.value.includes(next.motion)) {
      ElMessage.warning(`动作 ${next.motion} 尚未在当前模型动作目录中，试播前请重新选择`);
    }
  } catch (error) {
    ElMessage.error(`编排读取失败：${String(error)}`);
  }
}

async function sendLive(): Promise<void> {
  if (!currentModel.value || !ready.value) {
    ElMessage.warning("请先选择并等待 VRM 模型加载完成");
    return;
  }
  liveSending.value = true;
  try {
    state.value = await selectLive3dModel(currentModel.value.id);
    await api.openAvatarWindow();
    await playLive3dPerformance(normalized());
    ElMessage.success("表演已发送到直播窗口");
  } catch (error) {
    ElMessage.error(`直播表演发送失败：${String(error)}`);
  } finally {
    liveSending.value = false;
  }
}

async function stopLive(): Promise<void> {
  await stopLive3dPerformance();
}

async function generateAi(): Promise<void> {
  const prompt = aiPrompt.value.trim();
  if (!prompt || aiBusy.value) return;
  if (!motionNames.value.length) {
    ElMessage.warning("当前模型还没有可用动作，AI 不能凭空生成骨骼动画");
    return;
  }
  aiBusy.value = true;
  aiMessages.value.push({ role: "user", text: prompt });
  aiPrompt.value = "";
  try {
    const raw = await api.generateLive3dPerformanceAi({
      prompt,
      motionCatalog: motionCatalogJson(motionNames.value),
      referencePerformance: JSON.stringify(normalized()),
    });
    const next = parseAiLive3dPerformance(raw, motionNames.value);
    performanceDocument.value = next;
    playhead.value = 0;
    selectFirstKey();
    aiMessages.value.push({ role: "assistant", text: next.summary || `已生成 ${next.camera.keys.length} 个镜头，可试播后继续修改。` });
  } catch (error) {
    aiMessages.value.push({ role: "assistant", text: String(error), error: true });
  } finally {
    aiBusy.value = false;
  }
}

function formatTime(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0.00 s";
  return `${value.toFixed(2)} s`;
}

onMounted(() => void refresh(false));
</script>

<template>
  <div class="live3d-panel">
    <div class="live3d-sub-tabs-row">
      <div class="live3d-sub-tabs">
        <button type="button" :class="{ active: section === 'model' }" @click="section = 'model'">模型管理</button>
        <button type="button" :class="{ active: section === 'motion' }" @click="section = 'motion'">动作与镜头编排</button>
      </div>
      <span class="live3d-isolation">独立 Live3D 工作区 · 不修改 Live2D 数据</span>
    </div>

    <div class="live3d-stage-shell" :class="`mode-${section}`">
      <section v-show="section === 'model'" class="panel live3d-model-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Live3D 模型管理</h2>
            <p class="panel-subtitle">扫描 VRM 1.0 模型；Demo 用于验证真实加载、骨骼动作和动态镜头</p>
          </div>
          <span class="soft-badge">{{ state?.models.length ?? 0 }} 个模型</span>
        </div>
        <div class="panel-body">
          <div class="form-block">
            <label class="form-label">Live3D 根目录</label>
            <div class="root-input-row">
              <el-input v-model="rootInput" placeholder="例如 E:\git_code\liveagentlink\live3D" />
              <el-button :loading="loading" @click="applyRoot">应用</el-button>
              <el-button :loading="loading" @click="refresh(true)">重新扫描</el-button>
            </div>
          </div>
          <div class="live3d-model-list">
            <button
              v-for="model in state?.models ?? []"
              :key="model.id"
              type="button"
              class="live3d-model-card"
              :class="{ active: currentModelId === model.id }"
              @click="selectModel(model.id)"
            >
              <span class="live3d-cube">3D</span>
              <strong>{{ model.name }}</strong>
              <small>{{ model.id }}</small>
              <span>{{ model.motions.length }} 个外部动作 · {{ model.performances.length }} 个编排</span>
            </button>
            <div v-if="state && !state.models.length" class="live3d-empty">
              没有找到 .vrm 文件。请把模型放入此目录，或使用项目附带的 Demo。
            </div>
          </div>
          <div class="live3d-model-actions">
            <span>当前动作：{{ motionNames.join("、") || "等待模型加载" }}</span>
            <el-button type="primary" :disabled="!ready" @click="section = 'motion'">编排动作与镜头</el-button>
          </div>
        </div>
      </section>

      <div class="live3d-persistent-preview">
        <Live3DStage
          ref="stage"
          :state="state"
          :model="currentModel"
          :interactive="section === 'motion' && !playing"
          :performance-document="performanceDocument"
          :playhead="playhead"
          @status="stageStatus = $event"
          @clips="onClips"
          @ended="playing = false; playhead = 0"
          @time="playhead = $event"
        />
      </div>

      <aside v-show="section === 'motion'" class="panel live3d-motion-controls">
        <div class="panel-header live3d-motion-header">
          <div>
            <h2 class="panel-title">动作与镜头编排</h2>
            <p class="panel-subtitle">拖拽左栏画布旋转视角，或使用预设与 AI 导演；复杂舞蹈请导入 VRMA / GLB</p>
          </div>
          <div class="panel-heading-actions">
            <el-button @click="loadExample">示例镜头</el-button>
            <el-button @click="aiVisible = !aiVisible">AI 导演</el-button>
            <el-button :disabled="!ready" @click="save">保存编排</el-button>
            <el-button v-if="!playing" type="primary" :disabled="!ready" @click="preview">试播</el-button>
            <el-button v-else @click="stopPreview">停止</el-button>
            <el-button type="success" :loading="liveSending" :disabled="!ready" @click="sendLive">发送到直播窗口</el-button>
            <el-button text @click="stopLive">停止直播表演</el-button>
          </div>
        </div>
        <div class="panel-body">
          <div class="live3d-performance-bar">
            <label>表演名<el-input v-model="performanceDocument.name" /></label>
            <label>模型<el-select :model-value="currentModelId" @change="selectModel(String($event))">
              <el-option v-for="model in state?.models ?? []" :key="model.id" :label="model.name" :value="model.id" />
            </el-select></label>
            <label>现成动作<el-select v-model="performanceDocument.motion" filterable>
              <el-option label="待机" value="" />
              <el-option v-for="name in motionNames" :key="name" :label="name" :value="name" />
            </el-select></label>
            <label>时长（秒）<el-input-number v-model="performanceDocument.duration" :min="0.2" :max="120" :step="1" /></label>
            <el-checkbox v-model="performanceDocument.loop">循环</el-checkbox>
          </div>

          <div class="live3d-camera-editor">
            <div class="live3d-camera-title">
              <strong>镜头预设</strong>
              <div class="live3d-camera-actions">
                <el-button size="small" :disabled="!ready || playing" @click="captureCameraKey">采样当前镜头为关键帧</el-button>
                <el-button size="small" @click="addKey()">添加关键帧</el-button>
              </div>
            </div>
            <div class="live3d-preset-grid">
              <button v-for="preset in CAMERA_PRESETS" :key="preset.id" type="button" @click="applyPreset(preset.id)">
                {{ preset.label }}
              </button>
            </div>
            <template v-if="selectedKey">
              <div class="live3d-key-heading">
                <strong>{{ selectedKey.label }}</strong>
                <el-button text type="danger" @click="removeKey(selectedKey.id)">删除</el-button>
              </div>
              <div class="live3d-key-fields">
                <label>时间<el-input-number v-model="selectedKey.time" :min="0" :max="performanceDocument.duration" :step="0.1" /></label>
                <label>水平角<el-input-number v-model="selectedKey.azimuth" :min="-360" :max="360" /></label>
                <label>俯仰角<el-input-number v-model="selectedKey.elevation" :min="-60" :max="75" /></label>
                <label>距离<el-input-number v-model="selectedKey.distance" :min="0.6" :max="12" :step="0.1" /></label>
                <label>FOV<el-input-number v-model="selectedKey.fov" :min="18" :max="70" /></label>
                <label>滚转<el-input-number v-model="selectedKey.roll" :min="-30" :max="30" /></label>
                <label>目标 Y<el-input-number v-model="selectedKey.target[1]" :min="-10" :max="10" :step="0.05" /></label>
                <label>转场<el-select v-model="selectedKey.transition">
                  <el-option label="平滑" value="smooth" /><el-option label="线性" value="linear" /><el-option label="硬切" value="cut" />
                </el-select></label>
              </div>
            </template>
          </div>
        </div>
      </aside>
    </div>

    <template v-if="section === 'motion'">
      <div class="live3d-timeline">
        <div class="live3d-timeline-meta">
          <strong>镜头时间轴</strong><span>{{ formatTime(playhead) }} / {{ formatTime(performanceDocument.duration) }}</span>
        </div>
        <input v-model.number="playhead" class="live3d-playhead" type="range" min="0" :max="performanceDocument.duration" step="0.01" />
        <div class="live3d-key-track">
          <button
            v-for="key in performanceDocument.camera.keys"
            :key="key.id"
            type="button"
            :class="{ active: selectedKeyId === key.id }"
            :style="{ left: `${Math.min(100, key.time / performanceDocument.duration * 100)}%` }"
            :title="`${key.label} · ${formatTime(key.time)}`"
            @click="selectedKeyId = key.id; playhead = key.time"
          >◆</button>
        </div>
      </div>

      <div v-if="aiVisible" class="live3d-ai-panel">
        <div class="live3d-ai-copy">
          <strong>AI 表演导演</strong>
          <span>例如“右前推近，再环绕半圈”。AI 不会生成新的骨骼动作。</span>
        </div>
        <div class="live3d-ai-examples">
          <button v-for="example in examples" :key="example" type="button" @click="aiPrompt = example">{{ example }}</button>
        </div>
        <div v-if="aiMessages.length" class="live3d-ai-messages">
          <div v-for="(message, index) in aiMessages.slice(-6)" :key="index" :class="[message.role, { error: message.error }]">
            <strong>{{ message.role === 'user' ? '你' : 'AI' }}</strong>{{ message.text }}
          </div>
        </div>
        <div class="live3d-ai-input">
          <el-input v-model="aiPrompt" type="textarea" :rows="3" resize="none" placeholder="描述动作顺序、镜头角度、推拉和节奏…" @keydown.ctrl.enter="generateAi" />
          <el-button type="primary" :loading="aiBusy" @click="generateAi">生成草稿</el-button>
        </div>
      </div>

      <div v-if="currentModel?.performances.length" class="live3d-saved-list">
        <strong>已保存编排</strong>
        <button v-for="path in currentModel.performances" :key="path" type="button" @click="loadPerformance(path)">
          {{ path.split('/').pop()?.replace('.live3d.json', '') }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.live3d-panel { display: flex; flex-direction: column; min-height: 0; }
.live3d-sub-tabs-row { display: flex; align-items: center; gap: 16px; margin-bottom: 18px; }
.live3d-sub-tabs { display: inline-flex; gap: 4px; padding: 4px; border: 1px solid #e8ecf5; border-radius: 12px; background: #eef1f8; }
.live3d-sub-tabs button { padding: 8px 22px; white-space: nowrap; border: 0; border-radius: 9px; background: transparent; color: #7e899e; cursor: pointer; font-size: 12px; font-weight: 500; transition: background 160ms ease, color 160ms ease, box-shadow 160ms ease; }
.live3d-sub-tabs button:hover { color: #5367a8; }
.live3d-sub-tabs button.active { background: #ffffff; color: #4a5fc4; font-weight: 600; box-shadow: 0 2px 10px rgba(80, 100, 190, 0.16); }
.live3d-isolation { margin-left: auto; color: #98a1b3; font-size: 12px; }
.live3d-stage-shell { display: grid; gap: 16px; min-height: 520px; align-items: start; }
.live3d-stage-shell.mode-model { grid-template-columns: minmax(280px, 0.78fr) minmax(480px, 1.5fr); }
.live3d-stage-shell.mode-motion { grid-template-columns: minmax(480px, 1.45fr) minmax(340px, 0.9fr); }
.live3d-model-panel, .live3d-motion-controls { min-height: 0; }
.live3d-persistent-preview { min-height: 520px; height: 100%; border: 1px solid #e2e7f1; border-radius: 12px; overflow: hidden; background-color: #f5f7fc; background-image: linear-gradient(45deg, #e9edf6 25%, transparent 25%), linear-gradient(-45deg, #e9edf6 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e9edf6 75%), linear-gradient(-45deg, transparent 75%, #e9edf6 75%); background-size: 24px 24px; background-position: 0 0, 0 12px, 12px -12px, -12px 0; }
.live3d-camera-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.live3d-model-list { display: flex; flex-direction: column; gap: 10px; max-height: 400px; overflow: auto; margin-top: 12px; }
.live3d-model-card { display: grid; grid-template-columns: 48px 1fr; gap: 4px 12px; padding: 14px; text-align: left; color: #2e3654; background: rgba(255, 255, 255, 0.65); border: 1px solid rgba(120, 134, 180, 0.22); border-radius: 12px; cursor: pointer; transition: border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease; }
.live3d-model-card:hover { border-color: rgba(103, 124, 220, 0.55); box-shadow: 0 8px 20px rgba(63, 79, 140, 0.12); transform: translateY(-2px); }
.live3d-model-card.active { border-color: #5f74d8; background: #ffffff; box-shadow: 0 0 0 2px rgba(95, 116, 216, 0.2); }
.live3d-model-card small, .live3d-model-card > span:last-child { color: #8b95b5; overflow-wrap: anywhere; }
.live3d-model-card small, .live3d-model-card > span:last-child { grid-column: 2; }
.live3d-cube { grid-row: 1 / 4; display: grid; place-items: center; width: 48px; height: 48px; border-radius: 12px; color: #7d8fc9; background: linear-gradient(160deg, #eef1fb, #dde3f5); font-weight: 700; }
.live3d-preview-shell, .live3d-editor-preview { min-height: 480px; border: 1px solid #e2e7f1; border-radius: 12px; overflow: hidden; background-color: #f5f7fc; background-image: linear-gradient(45deg, #e9edf6 25%, transparent 25%), linear-gradient(-45deg, #e9edf6 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e9edf6 75%), linear-gradient(-45deg, transparent 75%, #e9edf6 75%); background-size: 24px 24px; background-position: 0 0, 0 12px, 12px -12px, -12px 0; }
.live3d-model-actions { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 14px; color: #8b95b5; font-size: 12px; }
.live3d-empty { padding: 30px 16px; color: #8b95b5; line-height: 1.7; }
.live3d-motion-header { align-items: flex-start; }
.live3d-motion-header .panel-heading-actions { flex-wrap: wrap; justify-content: flex-end; }
.live3d-performance-bar { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 12px; margin-bottom: 14px; }
.live3d-performance-bar label { display: flex; flex-direction: column; gap: 5px; color: #6e7890; font-size: 12px; }
.live3d-performance-bar label:first-child { min-width: 210px; }
.live3d-performance-bar label:nth-child(2), .live3d-performance-bar label:nth-child(3) { min-width: 170px; }
.live3d-editor-grid { display: grid; grid-template-columns: minmax(520px, 1.65fr) minmax(300px, 0.75fr); gap: 14px; }
.live3d-editor-preview { min-height: 520px; }
.live3d-camera-editor { padding: 14px; border: 1px solid #e5eaf3; border-radius: 12px; background: #fbfcff; }
.live3d-camera-title, .live3d-key-heading, .live3d-timeline-meta { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.live3d-camera-title strong, .live3d-key-heading strong { color: #2a3450; }
.live3d-preset-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 7px; margin: 12px 0 16px; }
.live3d-preset-grid button, .live3d-saved-list button { border: 1px solid rgba(120, 134, 180, 0.3); border-radius: 7px; background: #ffffff; color: #45507a; padding: 8px; cursor: pointer; transition: border-color 140ms ease, color 140ms ease, background 140ms ease; }
.live3d-preset-grid button:hover, .live3d-saved-list button:hover { border-color: #5f74d8; color: #4157c9; background: #f1f4ff; }
.live3d-key-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-top: 12px; }
.live3d-key-fields label { display: flex; flex-direction: column; gap: 4px; color: #7e899e; font-size: 11px; }
.live3d-key-fields :deep(.el-input-number) { width: 100%; }
.live3d-timeline { margin-top: 14px; padding: 12px 16px 18px; border: 1px solid #e5eaf3; border-radius: 10px; background: #fbfcff; }
.live3d-timeline-meta { color: #536079; font-size: 12px; }
.live3d-playhead { width: 100%; margin: 12px 0 8px; accent-color: #6677ea; }
.live3d-key-track { position: relative; height: 28px; margin: 0 8px; border-top: 1px solid #dbe1ee; }
.live3d-key-track button { position: absolute; top: -9px; transform: translateX(-50%); border: 0; background: transparent; color: #8193c7; cursor: pointer; }
.live3d-key-track button.active { color: #5b6ee8; scale: 1.35; }
.live3d-ai-panel { margin-top: 14px; padding: 16px; border: 1px solid #e0e6f4; border-radius: 12px; background: #f7f9fe; }
.live3d-ai-copy { display: flex; flex-direction: column; gap: 5px; color: #6e7890; }
.live3d-ai-copy strong { color: #2a3450; }
.live3d-ai-examples { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0; }
.live3d-ai-examples button { border: 0; border-radius: 6px; background: #edf1fb; color: #6677a9; padding: 6px 9px; cursor: pointer; font-size: 11px; }
.live3d-ai-examples button:hover { background: #e3e9fa; color: #4a5fc4; }
.live3d-ai-messages { display: flex; flex-direction: column; gap: 8px; max-height: 220px; overflow: auto; margin-bottom: 12px; }
.live3d-ai-messages > div { padding: 9px 11px; border: 1px solid #e8edf6; border-radius: 8px; background: #ffffff; color: #536079; line-height: 1.55; }
.live3d-ai-messages strong { margin-right: 8px; color: #35415d; }
.live3d-ai-messages .error { color: #d45757; }
.live3d-ai-input { display: grid; grid-template-columns: 1fr auto; align-items: end; gap: 10px; }
.live3d-saved-list { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 14px; color: #7e899e; }
@media (max-width: 1180px) {
  .live3d-stage-shell.mode-model, .live3d-stage-shell.mode-motion { grid-template-columns: 1fr; }
  .live3d-model-list { max-height: 260px; }
  .live3d-isolation { display: none; }
}
</style>
