<script setup lang="ts">
import {
  FLAME_PRESETS,
  FLAME_ZONE_PRESETS,
  type FlameEffectConfig,
  type FlameLayerMode,
  type FlamePresetId,
  type FlameZonePresetDef,
} from "./types";

const props = defineProps<{
  config: FlameEffectConfig;
  opacity: number;
}>();

const emit = defineEmits<{
  "update:config": [value: FlameEffectConfig];
  "update:opacity": [value: number];
}>();

function patchConfig(patch: Partial<FlameEffectConfig>): void {
  emit("update:config", {
    ...props.config,
    ...patch,
  });
}

function setLayerMode(layerMode: FlameLayerMode): void {
  patchConfig({ layerMode });
}

function isZonePresetActive(preset: FlameZonePresetDef): boolean {
  return (
    Math.abs(props.config.zoneTop - preset.zoneTop) < 0.01 &&
    Math.abs(props.config.zoneMid - preset.zoneMid) < 0.01 &&
    Math.abs(props.config.zoneBottom - preset.zoneBottom) < 0.01
  );
}

function applyZonePreset(preset: FlameZonePresetDef): void {
  patchConfig({
    zoneTop: preset.zoneTop,
    zoneMid: preset.zoneMid,
    zoneBottom: preset.zoneBottom,
  });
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
</script>

<template>
  <div class="flame-editor">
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

    <div class="flame-block">
      <div class="flame-block-head">
        <span class="decor-label">局部强度</span>
        <span class="flame-hint">全身轮廓 · 站立与舞蹈共用</span>
      </div>
      <div class="flame-zone-presets">
        <button
          v-for="zp in FLAME_ZONE_PRESETS"
          :key="zp.id"
          type="button"
          class="flame-zone-chip"
          :class="{ active: isZonePresetActive(zp) }"
          @click="applyZonePreset(zp)"
        >
          {{ zp.label }}
        </button>
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">头部火焰</span>
        <el-slider
          :model-value="config.zoneTop"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          @update:model-value="patchConfig({ zoneTop: Number($event) })"
        />
        <el-input-number
          :model-value="config.zoneTop"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          :controls="false"
          @update:model-value="patchConfig({ zoneTop: Number($event) })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">躯干火焰</span>
        <el-slider
          :model-value="config.zoneMid"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          @update:model-value="patchConfig({ zoneMid: Number($event) })"
        />
        <el-input-number
          :model-value="config.zoneMid"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          :controls="false"
          @update:model-value="patchConfig({ zoneMid: Number($event) })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">下身火焰</span>
        <el-slider
          :model-value="config.zoneBottom"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          @update:model-value="patchConfig({ zoneBottom: Number($event) })"
        />
        <el-input-number
          :model-value="config.zoneBottom"
          size="small"
          :min="0"
          :max="1.8"
          :step="0.05"
          :controls="false"
          @update:model-value="patchConfig({ zoneBottom: Number($event) })"
        />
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
      <span class="decor-label">扩散范围</span>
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
      <span class="decor-label">火舌高度</span>
      <el-slider
        :model-value="config.flameHeight"
        size="small"
        :min="0.3"
        :max="2.0"
        :step="0.05"
        @update:model-value="patchConfig({ flameHeight: Number($event) })"
      />
      <el-input-number
        :model-value="config.flameHeight"
        size="small"
        :min="0.3"
        :max="2.0"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ flameHeight: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">火苗锐度</span>
      <el-slider
        :model-value="config.sharpness"
        size="small"
        :min="0.2"
        :max="1.0"
        :step="0.05"
        @update:model-value="patchConfig({ sharpness: Number($event) })"
      />
      <el-input-number
        :model-value="config.sharpness"
        size="small"
        :min="0.2"
        :max="1.0"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ sharpness: Number($event) })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">纹理细腻度</span>
      <el-slider
        :model-value="config.detail"
        size="small"
        :min="0.3"
        :max="1.5"
        :step="0.05"
        @update:model-value="patchConfig({ detail: Number($event) })"
      />
      <el-input-number
        :model-value="config.detail"
        size="small"
        :min="0.3"
        :max="1.5"
        :step="0.05"
        :controls="false"
        @update:model-value="patchConfig({ detail: Number($event) })"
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

.flame-zone-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.flame-zone-chip {
  padding: 4px 8px;
  border: 1px solid #dfe4f0;
  border-radius: 6px;
  background: #f8f9fd;
  color: #4d5871;
  font-size: 10px;
  cursor: pointer;
  transition: all 140ms ease;
}

.flame-zone-chip:hover {
  border-color: #c084fc;
  color: #6b21a8;
}

.flame-zone-chip.active {
  border-color: #9333ea;
  background: rgba(168, 85, 247, 0.14);
  color: #6b21a8;
  font-weight: 600;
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
