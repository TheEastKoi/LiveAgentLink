<script setup lang="ts">
import { computed, inject } from "vue";

import { pluginFeedKey } from "./feed";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * AI 回复字幕：区域内滚动显示 AI 回复内容（直播伴侣同款字幕条）。
 * 数据源：宿主窗口 inject 的插件 feed 的 subtitles 通道（LiveAssistant 的 AI 回复）。
 */
const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);

const appearance = computed(() => appearanceOf(props.config));
const maxLines = computed(() => {
  const value = Number(props.config.maxLines);
  return Number.isFinite(value) ? Math.min(5, Math.max(1, value)) : 2;
});

/** 最近 N 条字幕，最新在底部 */
const lines = computed(() => (feed?.subtitles ?? []).slice(-maxLines.value));
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.4">
    <div class="plugin-subtitle">
      <div v-for="line in lines" :key="line.id" class="ps-line">
        <span v-if="line.kind === 'ai'" class="ps-tag">AI</span>
        <span class="ps-text">{{ line.text }}</span>
      </div>
      <div v-if="!lines.length" class="ps-empty">等待 AI 回复…</div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-subtitle {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 0.3em;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.ps-line {
  display: flex;
  align-items: baseline;
  gap: 0.5em;
  line-height: 1.5;
}

.ps-tag {
  flex: none;
  padding: 0 0.45em;
  border-radius: 999px;
  background: rgba(91, 110, 232, 0.85);
  color: #ffffff;
  font-size: 0.7em;
  font-weight: 700;
}

.ps-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  word-break: break-word;
}

.ps-empty {
  text-align: center;
  font-size: 0.85em;
  opacity: 0.55;
}
</style>
