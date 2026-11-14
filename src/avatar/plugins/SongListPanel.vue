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
      <span class="decor-label">浅色卡</span>
      <el-switch
        :model-value="props.config.light !== false"
        size="small"
        @update:model-value="emit('update', { ...props.config, light: $event })"
      />
      <span class="pg-hint">关闭后跟随边框深浅配色</span>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">下一首</span>
      <el-switch
        :model-value="props.config.showNext !== false"
        size="small"
        @update:model-value="emit('update', { ...props.config, showNext: $event })"
      />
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
