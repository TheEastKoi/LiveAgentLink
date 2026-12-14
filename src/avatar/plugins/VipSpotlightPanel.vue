<script setup lang="ts">
import { computed } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import { normalizeVipSpotlightConfig, vipSpotlightManager } from "./vipSpotlight";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const cfg = computed(() => normalizeVipSpotlightConfig(props.config));

function patchConfig(partial: Record<string, unknown>): void {
  emit("update", { ...props.config, ...partial });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}

function openEnterEditor(): void {
  window.dispatchEvent(new CustomEvent("open-behavior-editor", { detail: { kind: "enter" } }));
}

function openAiVipChoreographer(): void {
  window.dispatchEvent(
    new CustomEvent("open-ai-choreographer", {
      detail: { categories: ["enter", "follow"] },
    }),
  );
}
</script>

<template>
  <div class="plugin-panel">
    <div class="decor-prop-row">
      <span class="decor-label">标题</span>
      <el-input
        :model-value="cfg.title"
        size="small"
        maxlength="24"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">飞卡门槛</span>
      <el-input-number
        :model-value="cfg.minSpotlightDiamonds"
        :min="1"
        :max="10000"
        :step="10"
        size="small"
        @update:model-value="patchConfig({ minSpotlightDiamonds: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">停留秒数</span>
      <el-input-number
        :model-value="cfg.cardHoldSec"
        :min="2"
        :max="20"
        :step="1"
        size="small"
        @update:model-value="patchConfig({ cardHoldSec: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">回归提示</span>
      <el-switch
        :model-value="cfg.showReturningFan"
        size="small"
        @update:model-value="patchConfig({ showReturningFan: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">榜单操作</span>
      <el-button size="small" plain @click="vipSpotlightManager.clear()">清空本场榜单</el-button>
    </div>
    <div class="decor-prop-row" style="flex-wrap: wrap; gap: 4px">
      <span class="decor-label">互动同步</span>
      <el-button size="small" plain @click="openEnterEditor">编辑进场触发器</el-button>
      <el-button size="small" type="primary" plain @click="openAiVipChoreographer">AI 编排进场/关注</el-button>
    </div>
    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}
</style>
