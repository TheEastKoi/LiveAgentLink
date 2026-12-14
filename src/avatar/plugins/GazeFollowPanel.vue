<script setup lang="ts">
import { computed } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";
import { normalizeGazeFollowConfig } from "./gazeFollow";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const cfg = computed(() => normalizeGazeFollowConfig(props.config));

function patchConfig(partial: Record<string, unknown>): void {
  emit("update", { ...props.config, ...partial });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}
</script>

<template>
  <div class="plugin-panel">
    <div class="decor-prop-row">
      <span class="decor-label">追踪范围</span>
      <el-radio-group
        :model-value="cfg.mode"
        size="small"
        @update:model-value="patchConfig({ mode: $event })"
      >
        <el-radio-button value="global">全屏鼠标</el-radio-button>
        <el-radio-button value="window">仅窗口内</el-radio-button>
      </el-radio-group>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">眼神幅度</span>
      <el-slider
        :model-value="cfg.eyeStrength"
        :min="0.2"
        :max="1.5"
        :step="0.05"
        size="small"
        style="flex: 1; margin: 0 8px"
        @update:model-value="patchConfig({ eyeStrength: Number($event) })"
      />
      <span class="decor-val">{{ Math.round(cfg.eyeStrength * 100) }}%</span>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">头部随动</span>
      <el-switch
        :model-value="cfg.headFollow"
        size="small"
        @update:model-value="patchConfig({ headFollow: $event })"
      />
      <span class="decor-label decor-label-inline">耳朵随动</span>
      <el-switch
        :model-value="cfg.earFollow"
        size="small"
        @update:model-value="patchConfig({ earFollow: $event })"
      />
    </div>
    <div v-if="cfg.headFollow" class="decor-prop-row">
      <span class="decor-label">转头强度</span>
      <el-slider
        :model-value="cfg.headStrength"
        :min="0"
        :max="1"
        :step="0.05"
        size="small"
        style="flex: 1; margin: 0 8px"
        @update:model-value="patchConfig({ headStrength: Number($event) })"
      />
      <span class="decor-val">{{ Math.round(cfg.headStrength * 100) }}%</span>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">左右镜像</span>
      <el-switch
        :model-value="cfg.invertX"
        size="small"
        @update:model-value="patchConfig({ invertX: $event })"
      />
    </div>
    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}

.decor-val {
  min-width: 36px;
  text-align: right;
  font-size: 11px;
  color: var(--muted, #7b8498);
}
</style>
