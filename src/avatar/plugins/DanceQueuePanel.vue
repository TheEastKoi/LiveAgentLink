<script setup lang="ts">
import { computed, ref } from "vue";

import { normalizeDanceList } from "../dance/types";
import { live2dStore } from "../link";
import AppearancePanel from "./AppearancePanel.vue";
import { danceQueueManager, normalizeDanceQueueConfig } from "./danceQueue";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const cfg = computed(() => normalizeDanceQueueConfig(props.config));

const danceOptions = computed(() => {
  const model = live2dStore.state?.models.find((m) => m.id === live2dStore.state?.currentModelId);
  return normalizeDanceList(model?.dances ?? []);
});

const selectedTestDanceId = ref("");

function patchConfig(partial: Record<string, unknown>): void {
  emit("update", { ...props.config, ...partial });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}

function enqueueTest(vip: boolean): void {
  const target = selectedTestDanceId.value || danceOptions.value[0]?.id;
  if (!target) return;
  danceQueueManager.enqueue(target, vip ? "榜一大哥" : "测试观众", vip ? cfg.value.vipDiamondThreshold : 1);
}

function openAiDanceChoreographer(): void {
  window.dispatchEvent(
    new CustomEvent("open-ai-choreographer", {
      detail: { categories: ["gift", "keyword", "goal_reached"] },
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
        style="width: 148px"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">显示行数</span>
      <el-input-number
        :model-value="cfg.maxRows"
        :min="2"
        :max="8"
        size="small"
        @update:model-value="patchConfig({ maxRows: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">VIP 插队门槛</span>
      <el-input-number
        :model-value="cfg.vipDiamondThreshold"
        :min="1"
        :max="100000"
        :step="10"
        size="small"
        @update:model-value="patchConfig({ vipDiamondThreshold: $event })"
      />
      <span class="dq-unit">币</span>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">允许插队</span>
      <el-switch
        :model-value="cfg.allowPriorityJump"
        size="small"
        @update:model-value="patchConfig({ allowPriorityJump: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">弹幕点舞</span>
      <el-switch
        :model-value="cfg.allowChatRequest"
        size="small"
        @update:model-value="patchConfig({ allowChatRequest: $event })"
      />
      <span class="dq-unit">关闭时仅高价值礼物/全民狂热入队</span>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">测试点舞</span>
      <el-select
        v-model="selectedTestDanceId"
        size="small"
        placeholder="选一支舞"
        style="width: 132px"
      >
        <el-option
          v-for="d in danceOptions"
          :key="d.id"
          :label="d.name"
          :value="d.id"
        />
      </el-select>
    </div>
    <div class="decor-prop-row dq-actions">
      <el-button size="small" plain :disabled="!danceOptions.length" @click="enqueueTest(false)">排队+1</el-button>
      <el-button size="small" type="warning" plain :disabled="!danceOptions.length" @click="enqueueTest(true)">VIP插队</el-button>
      <el-button size="small" plain @click="danceQueueManager.skip()">切下一支</el-button>
      <el-button size="small" text type="danger" @click="danceQueueManager.clear()">清空</el-button>
    </div>

    <div class="decor-prop-row dq-actions">
      <span class="decor-label">互动同步</span>
      <el-button size="small" type="primary" plain @click="openAiDanceChoreographer">AI 编排点舞互动</el-button>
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

.dq-unit {
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
}

.dq-actions {
  flex-wrap: wrap;
  gap: 4px;
}
</style>
