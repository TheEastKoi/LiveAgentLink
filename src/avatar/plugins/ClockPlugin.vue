<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * 直播时间：本地时钟，每秒刷新。
 * config.format = "24h" | "12h"；config.showSeconds / showDate 开关；
 * 外观（背景/边框/字体）走 config.appearance，右侧属性面板可编辑。
 */
const props = defineProps<PluginStageProps>();

const now = ref(new Date());
let timer = 0;

const appearance = computed(() => appearanceOf(props.config));

function is12h(): boolean {
  return props.config.format === "12h";
}

function showSeconds(): boolean {
  return props.config.showSeconds !== false;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatTime(date: Date): string {
  const h = date.getHours();
  const hour = is12h() ? h % 12 || 12 : h;
  const suffix = is12h() ? (h < 12 ? " AM" : " PM") : "";
  const base = `${pad(hour)}:${pad(date.getMinutes())}`;
  return showSeconds() ? `${base}:${pad(date.getSeconds())}${suffix}` : `${base}${suffix}`;
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

onMounted(() => {
  timer = window.setInterval(() => {
    now.value = new Date();
  }, 1000);
});

onBeforeUnmount(() => {
  window.clearInterval(timer);
});
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.6">
    <div class="plugin-clock">
      <span class="plugin-clock-time">{{ formatTime(now) }}</span>
      <span v-if="props.config.showDate !== false" class="plugin-clock-date">{{ formatDate(now) }}</span>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-clock {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 100%;
  height: 100%;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  pointer-events: none;
}

.plugin-clock-time {
  font-size: 2.6em;
  font-weight: 700;
  line-height: 1.1;
}

.plugin-clock-date {
  font-size: 1em;
  opacity: 0.85;
}
</style>
