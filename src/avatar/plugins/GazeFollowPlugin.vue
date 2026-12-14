<script setup lang="ts">
import { computed } from "vue";

import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";
import { normalizeGazeFollowConfig } from "./gazeFollow";

/**
 * 眼神跟随插件：在直播装扮中添加后，实时采集鼠标坐标驱动角色眼珠/头部/耳朵跟随。
 * 默认使用「直播隐藏」皮肤，只在编辑预览或切为「状态角标」时显示小标签。
 */
const props = defineProps<PluginStageProps>();

const appearance = computed(() => appearanceOf(props.config));
const cfg = computed(() => normalizeGazeFollowConfig(props.config));
const hiddenOnLive = computed(() => props.readonly && props.skinId !== "badge");
</script>

<template>
  <div v-if="hiddenOnLive" class="plugin-gaze-hidden" />
  <PluginShell v-else :appearance="appearance" :font-scale="1.8">
    <div class="plugin-gaze-badge">
      <span class="plugin-gaze-dot" />
      <span class="plugin-gaze-title">眼神跟随</span>
      <span class="plugin-gaze-mode">{{ cfg.mode === "global" ? "全屏" : "窗口" }}</span>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-gaze-hidden {
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.plugin-gaze-badge {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  padding: 0 4px;
  font-size: 1em;
  overflow: hidden;
  pointer-events: none;
}

.plugin-gaze-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #38bdf8;
  box-shadow: 0 0 6px rgba(56, 189, 248, 0.7);
  flex-shrink: 0;
}

.plugin-gaze-title {
  font-weight: 600;
  white-space: nowrap;
}

.plugin-gaze-mode {
  margin-left: auto;
  font-size: 0.85em;
  opacity: 0.78;
  white-space: nowrap;
}
</style>
