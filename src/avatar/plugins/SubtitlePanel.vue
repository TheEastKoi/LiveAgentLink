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
</style>
