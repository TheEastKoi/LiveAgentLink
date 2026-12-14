<script setup lang="ts">
import AppearancePanel from "./AppearancePanel.vue";
import type { PluginAppearance } from "./registry";
import type { PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}
</script>

<template>
  <div class="plugin-panel">
    <div class="decor-prop-row">
      <span class="decor-label">行数</span>
      <el-slider
        :model-value="Number(props.config.maxLines ?? 2)"
        size="small"
        :min="1"
        :max="5"
        @update:model-value="emit('update', { ...props.config, maxLines: $event })"
      />
      <el-input-number
        :model-value="Number(props.config.maxLines ?? 2)"
        size="small"
        :min="1"
        :max="5"
        :controls="false"
        @update:model-value="emit('update', { ...props.config, maxLines: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">时长</span>
      <el-slider
        :model-value="Number(props.config.holdSec ?? 15)"
        size="small"
        :min="2"
        :max="60"
        @update:model-value="emit('update', { ...props.config, holdSec: $event })"
      />
      <el-input-number
        :model-value="Number(props.config.holdSec ?? 15)"
        size="small"
        :min="2"
        :max="60"
        :controls="false"
        @update:model-value="emit('update', { ...props.config, holdSec: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">打字机</span>
      <el-switch
        :model-value="props.config.typewriter !== false"
        size="small"
        @update:model-value="emit('update', { ...props.config, typewriter: $event })"
      />
      <span class="pg-hint">回复时逐字出现，超时自动淡出</span>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">双语副行</span>
      <el-switch
        :model-value="props.config.showBilingual !== false"
        size="small"
        @update:model-value="emit('update', { ...props.config, showBilingual: $event })"
      />
      <span class="pg-hint">跨语种回复附带翻译提示</span>
    </div>
    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.pg-hint {
  flex: 1;
  min-width: 0;
  color: #8790a5;
  font-size: 10px;
}

.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}
</style>
