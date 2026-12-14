<script setup lang="ts">
import AppearancePanel from "./AppearancePanel.vue";
import { normalizeGiftMenuConfig } from "./giftMenu";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const menuConfig = () => normalizeGiftMenuConfig(props.config);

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
      <span class="decor-label">标题</span>
      <el-input
        :model-value="menuConfig().title"
        size="small"
        maxlength="24"
        style="width: 140px"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">展示条数</span>
      <el-input-number
        :model-value="menuConfig().maxItems"
        :min="3"
        :max="12"
        size="small"
        @update:model-value="patchConfig({ maxItems: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">含弹幕/关注</span>
      <el-switch
        :model-value="menuConfig().showKeywords"
        size="small"
        @update:model-value="patchConfig({ showKeywords: $event })"
      />
      <span class="decor-label decor-label-inline">紧凑行距</span>
      <el-switch
        :model-value="menuConfig().compact"
        size="small"
        @update:model-value="patchConfig({ compact: $event })"
      />
    </div>
    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}
</style>
