<script setup lang="ts">
import { computed } from "vue";
import {
  FLAME_BODY_GROUPS,
  FLAME_PRESETS,
  type FlameBodyGroupId,
  type FlameEffectConfig,
  type FlameLayerMode,
  type FlamePinPoint,
  type FlamePresetId,
  type FlameRenderMode,
  type Live2dPartInfo,
} from "./types";

const props = defineProps<{
  config: FlameEffectConfig;
  opacity: number;
  modelParts: Live2dPartInfo[];
  pickMode: boolean;
}>();

const emit = defineEmits<{
  "update:config": [value: FlameEffectConfig];
  "update:opacity": [value: number];
  "update:pickMode": [value: boolean];
  "remove-pin": [id: string];
  "clear-pins": [];
}>();

const detectedGroups = computed(() => {
  const set = new Set<FlameBodyGroupId>();
  for (const part of props.modelParts) {
    if (part.group) set.add(part.group);
  }
  return set;
});

function patchConfig(patch: Partial<FlameEffectConfig>): void {
  emit("update:config", {
    ...props.config,
    ...patch,
  });
}

function setMode(mode: FlameRenderMode): void {
  patchConfig({ mode });
}

function setLayerMode(layerMode: FlameLayerMode): void {
  patchConfig({ layerMode });
}

function toggleBodyGroup(group: FlameBodyGroupId): void {
  const next = props.config.bodyGroups.includes(group)
    ? props.config.bodyGroups.filter((item) => item !== group)
    : [...props.config.bodyGroups, group];
  // 用户在“全身轮廓”状态下直接点具体部位时，自动切换到“指定部位”以便立刻看到效果
  const nextMode: FlameRenderMode =
    next.length > 0 && props.config.mode === "silhouette" ? "parts" : props.config.mode;
  patchConfig({ bodyGroups: next, mode: nextMode });
}

function onPartIdsChange(partIds: string[]): void {
  const nextMode: FlameRenderMode =
    partIds.length > 0 && props.config.mode === "silhouette" ? "parts" : props.config.mode;
  patchConfig({ partIds, mode: nextMode });
}

function selectPreset(presetId: FlamePresetId): void {
  if (presetId === "custom") {
    patchConfig({ preset: "custom" });
    return;
  }
  const preset = FLAME_PRESETS.find((item) => item.id === presetId);
  if (!preset) return;
  patchConfig({
    preset: preset.id,
    primaryColor: preset.primaryColor,
    outerColor: preset.outerColor,
    coreColor: preset.coreColor,
  });
}

function updateCustomColor(
  key: "primaryColor" | "outerColor" | "coreColor",
  val: string | null,
): void {
  if (!val) return;
  patchConfig({
    preset: "custom",
    [key]: val,
  });
}

function updatePin(pinId: string, patch: Partial<FlamePinPoint>): void {
  patchConfig({
    pins: props.config.pins.map((item) =>
      item.id === pinId ? { ...item, ...patch } : item,
    ),
  });
}

function cyclePinDepth(pin: FlamePinPoint): void {
  const next = pin.depth === "auto" ? "front" : pin.depth === "front" ? "behind" : "auto";
  updatePin(pin.id, { depth: next });
}

function pinDepthLabel(depth: FlamePinPoint["depth"]): string {
  if (depth === "front") return "前";
  if (depth === "behind") return "后";
  return "自动";
}
</script>

<template>
  <div class="flame-editor">
    <div class="decor-prop-row">
      <span class="decor-label">作用范围</span>
      <el-radio-group
        :model-value="config.mode"
        size="small"
        @update:model-value="setMode($event as FlameRenderMode)"
      >
        <el-radio-button value="silhouette">全身轮廓</el-radio-button>
        <el-radio-button value="parts">指定部位</el-radio-button>
        <el-radio-button value="both">全身+部位</el-radio-button>
      </el-radio-group>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">层级位置</span>
      <el-radio-group
        :model-value="config.layerMode"
        size="small"
        @update:model-value="setLayerMode($event as FlameLayerMode)"
      >
        <el-radio-button value="wrap">前后环绕</el-radio-button>
        <el-radio-button value="behind">人物后方</el-radio-button>
        <el-radio-button value="front">人物前方</el-radio-button>
      </el-radio-group>
    </div>

    <div class="flame-pick-section">
      <button
        type="button"
        class="flame-pick-btn"
        :class="{ active: pickMode }"
        @click="emit('update:pickMode', !pickMode)"
      >
        <span class="flame-pick-dot" />
        {{ pickMode ? "点击中 · 在左侧人物任意部位点击绑定（按 Esc 结束）" : "点选人物部位（直接点击画面角色）" }}
      </button>
      <p v-if="pickMode" class="flame-pick-tip">
        鼠标移到中间预览画布的眼睛、手、肩膀、头发或尾巴上点击，火焰会自动吸附该网格随动作跟随。
      </p>
    </div>

    <div class="flame-block">
      <div class="flame-block-head">
        <span class="decor-label">燃烧部位</span>
        <span v-if="config.mode === 'silhouette'" class="flame-hint">点选下方任意部位自动切到部位模式</span>
      </div>
      <div class="flame-group-chips">
        <button
          v-for="group in FLAME_BODY_GROUPS"
          :key="group.id"
          type="button"
          class="flame-group-chip"
          :class="{
            active: config.bodyGroups.includes(group.id),
            detected: detectedGroups.has(group.id),
          }"
          @click="toggleBodyGroup(group.id)"
        >
          {{ group.label }}
        </button>
      </div>
      <el-select
        :model-value="config.partIds"
        multiple
        filterable
        collapse-tags
        collapse-tags-tooltip
        size="small"
        style="width: 100%; margin-top: 6px"
        :placeholder="modelParts.length ? '精细选择模型具体部件（可选多部位）' : '加载 Live2D 模型后可挑选详细部位'"
        :disabled="modelParts.length === 0"
        @update:model-value="onPartIdsChange($event as string[])"
      >
        <el-option
          v-for="part in modelParts"
          :key="part.id"
          :label="part.displayLabel"
          :value="part.id"
        />
      </el-select>
    </div>

    <div v-if="config.pins.length > 0" class="flame-block">
      <div class="flame-block-head">
        <span class="decor-label">已钉选挂点（{{ config.pins.length }}/16）</span>
        <el-button size="small" text type="danger" @click="emit('clear-pins')">清空挂点</el-button>
      </div>
      <div class="flame-pin-list">
        <div v-for="pin in config.pins" :key="pin.id" class="flame-pin-item">
          <span class="flame-pin-name" :title="pin.drawableId">{{ pin.label }}</span>
          <el-slider
            :model-value="pin.scale"
            size="small"
            :min="0.4"
            :max="2.2"
            :step="0.1"
            @update:model-value="updatePin(pin.id, { scale: Number($event) })"
          />
          <button
            type="button"
            class="flame-pin-depth"
            title="切换该挂点层级：自动 / 人物前 / 人物后"
            @click="cyclePinDepth(pin)"
          >
            {{ pinDepthLabel(pin.depth) }}
          </button>
          <button
            type="button"
            class="flame-pin-del"
            title="删除挂点"
            @click="emit('remove-pin', pin.id)"
          >
            ×
          </button>
        </div>
      </div>
    </div>

    <div class="flame-block">
      <div class="flame-block-head">
        <span class="decor-label">火焰配色</span>
      </div>
      <div class="flame-preset-grid">
        <button
          v-for="preset in FLAME_PRESETS"
          :key="preset.id"
          type="button"
          class="flame-preset-pill"
          :class="{ active: config.preset === preset.id }"
          @click="selectPreset(preset.id)"
        >
          <span
            class="flame-preset-swatch"
            :style="{
              background: `linear-gradient(135deg, ${preset.coreColor}, ${preset.primaryColor}, ${preset.outerColor})`,
            }"
          />
          <span>{{ preset.label }}</span>
        </button>
        <button
          type="button"
          class="flame-preset-pill"
          :class="{ active: config.preset === 'custom' }"
          @click="selectPreset('custom')"
        >
          <span>自定义</span>
        </button>
      </div>
      <div v-if="config.preset === 'custom'" class="flame-custom-colors">
        <label class="flame-color-item">
          <span>焰心</span>
          <el-color-picker
            :model-value="config.coreColor"
            size="small"
            @update:model-value="updateCustomColor('coreColor', $event)"
          />
        </label>
        <label class="flame-color-item">
          <span>主焰</span>
          <el-color-picker
            :model-value="config.primaryColor"
            size="small"
            @update:model-value="updateCustomColor('primaryColor', $event)"
          />
        </label>
        <label class="flame-color-item">
          <span>外焰</span>
          <el-color-picker
            :model-value="config.outerColor"
            size="small"
            @update:model-value="updateCustomColor('outerColor', $event)"
          />
        </label>
      </div>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">火焰强度</span>
      <el-slider
        :model-value="config.intensity"
        size="small"
        :min="0.2"
        :max="2.0"
        :step="0.05"
        @update:model-value="patchConfig({ intensity: Number($event) })"
      />
      <el-input-number
        :model-value="config.intensity"
        size="small"
        :min="0.2"
        :max="2.0"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ intensity: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">燃烧范围</span>
      <el-slider
        :model-value="config.spread"
        size="small"
        :min="0.3"
        :max="2.2"
        :step="0.05"
        @update:model-value="patchConfig({ spread: Number($event) })"
      />
      <el-input-number
        :model-value="config.spread"
        size="small"
        :min="0.3"
        :max="2.2"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ spread: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">流动速度</span>
      <el-slider
        :model-value="config.speed"
        size="small"
        :min="0.3"
        :max="2.5"
        :step="0.05"
        @update:model-value="patchConfig({ speed: Number($event) })"
      />
      <el-input-number
        :model-value="config.speed"
        size="small"
        :min="0.3"
        :max="2.5"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ speed: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">边缘贴光</span>
      <el-slider
        :model-value="config.rimGlow"
        size="small"
        :min="0"
        :max="1.5"
        :step="0.05"
        @update:model-value="patchConfig({ rimGlow: Number($event) })"
      />
      <el-input-number
        :model-value="config.rimGlow"
        size="small"
        :min="0"
        :max="1.5"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ rimGlow: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">火星密度</span>
      <el-slider
        :model-value="config.embers"
        size="small"
        :min="0"
        :max="1.5"
        :step="0.05"
        @update:model-value="patchConfig({ embers: Number($event) })"
      />
      <el-input-number
        :model-value="config.embers"
        size="small"
        :min="0"
        :max="1.5"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ embers: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">火光反光</span>
      <el-slider
        :model-value="config.partGlow"
        size="small"
        :min="0"
        :max="1.0"
        :step="0.05"
        @update:model-value="patchConfig({ partGlow: Number($event) })"
      />
      <el-input-number
        :model-value="config.partGlow"
        size="small"
        :min="0"
        :max="1.0"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ partGlow: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">透明度</span>
      <el-slider
        :model-value="opacity"
        size="small"
        :min="0"
        :max="100"
        @update:model-value="emit('update:opacity', Number($event))"
      />
      <el-input-number
        :model-value="opacity"
        size="small"
        :min="0"
        :max="100"
        :controls="false"
        @update:model-value="emit('update:opacity', Number($event))"
      />
    </div>
  </div>
</template>

<style scoped>
.flame-editor {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.flame-pick-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.flame-pick-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border: 1px dashed #a855f7;
  border-radius: 8px;
  background: rgba(168, 85, 247, 0.08);
  color: #6b21a8;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: all 150ms ease;
}

.flame-pick-btn:hover {
  background: rgba(168, 85, 247, 0.15);
}

.flame-pick-btn.active {
  border-style: solid;
  background: linear-gradient(135deg, #9333ea, #c026d3);
  border-color: #9333ea;
  color: #ffffff;
  box-shadow: 0 2px 10px rgba(147, 51, 234, 0.28);
}

.flame-pick-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.flame-pick-tip {
  margin: 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(168, 85, 247, 0.08);
  color: #6b21a8;
  font-size: 10px;
  line-height: 1.45;
}

.flame-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 2px;
}

.flame-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.flame-hint {
  font-size: 10px;
  color: #8b5cf6;
}

.flame-group-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.flame-group-chip {
  padding: 4px 8px;
  border: 1px solid #dfe4f0;
  border-radius: 6px;
  background: #f8f9fd;
  color: #4d5871;
  font-size: 10px;
  cursor: pointer;
  transition: all 140ms ease;
}

.flame-group-chip:hover {
  border-color: #c084fc;
  color: #6b21a8;
}

.flame-group-chip.active {
  border-color: #9333ea;
  background: rgba(168, 85, 247, 0.14);
  color: #6b21a8;
  font-weight: 600;
}

.flame-pin-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 140px;
  overflow-y: auto;
}

.flame-pin-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 7px;
  border: 1px solid #e7eaf3;
  border-radius: 6px;
  background: #fafbfe;
}

.flame-pin-name {
  width: 68px;
  flex-shrink: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: #35415d;
}

.flame-pin-item :deep(.el-slider) {
  flex: 1;
  min-width: 48px;
}

.flame-pin-depth {
  padding: 2px 5px;
  border: 1px solid #d9deeb;
  border-radius: 4px;
  background: #ffffff;
  color: #4d5871;
  font-size: 9px;
  cursor: pointer;
}

.flame-pin-del {
  border: none;
  background: transparent;
  color: #9ca3af;
  font-size: 13px;
  line-height: 1;
  padding: 0 3px;
  cursor: pointer;
}

.flame-pin-del:hover {
  color: #ef4444;
}

.flame-preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.flame-preset-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid #dfe4f0;
  border-radius: 999px;
  background: #ffffff;
  color: #4d5871;
  font-size: 10px;
  cursor: pointer;
  transition: all 140ms ease;
}

.flame-preset-pill.active {
  border-color: #9333ea;
  background: rgba(168, 85, 247, 0.12);
  color: #6b21a8;
  font-weight: 600;
}

.flame-preset-swatch {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}

.flame-custom-colors {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 2px 0;
}

.flame-color-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: #4d5871;
}
</style>
