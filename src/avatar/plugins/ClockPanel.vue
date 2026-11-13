<script setup lang="ts">
import AppearancePanel from "./AppearancePanel.vue";
import type { PluginAppearance } from "./registry";
import type { PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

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
      <span class="decor-label">制式</span>
      <el-radio-group
        :model-value="props.config.format === '12h' ? '12h' : '24h'"
        size="small"
        @update:model-value="patchConfig({ format: $event })"
      >
        <el-radio-button value="24h">24 小时</el-radio-button>
        <el-radio-button value="12h">12 小时</el-radio-button>
      </el-radio-group>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">显示秒</span>
      <el-switch
        :model-value="props.config.showSeconds !== false"
        size="small"
        @update:model-value="patchConfig({ showSeconds: $event })"
      />
      <span class="decor-label decor-label-inline">显示日期</span>
      <el-switch
        :model-value="props.config.showDate !== false"
        size="small"
        @update:model-value="patchConfig({ showDate: $event })"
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
