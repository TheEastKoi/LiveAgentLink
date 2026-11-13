<script setup lang="ts">
import { computed } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import type { PluginAppearance } from "./registry";
import type { PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

/** 弹幕字幕配置：形态切换 + 展示选项 + 外观 */
const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const mode = computed(() => (props.config.mode === "panel" ? "panel" : "floating"));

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
      <span class="decor-label">形态</span>
      <el-radio-group
        :model-value="mode"
        size="small"
        @update:model-value="patchConfig({ mode: $event })"
      >
        <el-radio-button value="panel">面板</el-radio-button>
        <el-radio-button value="floating">漂浮</el-radio-button>
      </el-radio-group>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">显示昵称</span>
      <el-switch
        :model-value="props.config.showUser !== false"
        size="small"
        @update:model-value="patchConfig({ showUser: $event })"
      />
      <span class="decor-label decor-label-inline">显示时间</span>
      <el-switch
        :model-value="props.config.showTime === true"
        size="small"
        @update:model-value="patchConfig({ showTime: $event })"
      />
    </div>
    <div v-if="mode === 'panel'" class="decor-prop-row">
      <span class="decor-label">行数</span>
      <el-slider
        :model-value="Number(props.config.maxLines ?? 8)"
        size="small"
        :min="3"
        :max="30"
        @update:model-value="patchConfig({ maxLines: $event })"
      />
      <el-input-number
        :model-value="Number(props.config.maxLines ?? 8)"
        size="small"
        :min="3"
        :max="30"
        :controls="false"
        @update:model-value="patchConfig({ maxLines: $event })"
      />
    </div>
    <div v-else class="decor-prop-row">
      <span class="decor-label">速度</span>
      <el-slider
        :model-value="Number(props.config.speed ?? 1)"
        size="small"
        :min="0.5"
        :max="3"
        :step="0.1"
        @update:model-value="patchConfig({ speed: $event })"
      />
      <el-input-number
        :model-value="Number(props.config.speed ?? 1)"
        size="small"
        :min="0.5"
        :max="3"
        :step="0.1"
        :controls="false"
        @update:model-value="patchConfig({ speed: $event })"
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
}
</style>
