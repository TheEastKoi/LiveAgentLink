<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { pluginFeedKey } from "./feed";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * AI 回复字幕：平时整块隐藏，AI 回复时才淡入出现（打字机逐字显示），
 * 一段字幕停留超过设定时长后自动淡出。
 * 数据源：宿主窗口 inject 的插件 feed 的 subtitles 通道（LiveAssistant 的 AI 回复）。
 * 无字幕或停留超时后，外壳与正文一起隐藏。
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
const newest = computed(() => lines.value[lines.value.length - 1] ?? null);

/** 一段字幕在画面上停留多久（秒），超时淡出 */
const holdMs = computed(() => {
  const value = Number(props.config.holdSec);
  if (!Number.isFinite(value) || value <= 0) return 15_000;
  return Math.min(60, Math.max(2, value)) * 1000;
});

/** 0.5s 心跳：驱动「停留超时」判断，不需要每帧重算 */
const now = ref(Date.now());
let tickTimer = 0;

/** 有字幕且没超过停留时长才显示，AI 不回复时整块不存在（透明） */
const active = computed(() => {
  const line = newest.value;
  if (!line) return false;
  return now.value - Number(line.ts ?? 0) < holdMs.value;
});

/** 打字机：新回复逐字显现；双语字幕：主行下展示译文 */
const typewriter = computed(() => props.config.typewriter !== false);
const showBilingual = computed(() => props.config.showBilingual !== false);
const typed = ref(0);
let typeTimer = 0;

function stopTypeTimer(): void {
  if (typeTimer) {
    window.clearInterval(typeTimer);
    typeTimer = 0;
  }
}

function startTypeTimer(): void {
  if (typeTimer) return;
  typeTimer = window.setInterval(() => {
    const text = newest.value?.text ?? "";
    if (!active.value || !typewriter.value || typed.value >= text.length) {
      if (!typewriter.value) typed.value = text.length;
      stopTypeTimer();
      return;
    }
    typed.value = Math.min(text.length, typed.value + 1);
  }, 45);
}

watch(
  () => [newest.value?.id ?? "", newest.value?.text ?? "", active.value] as const,
  ([id, text, isActive], prev) => {
    const prevId = prev?.[0];
    if (id !== prevId) {
      typed.value = typewriter.value ? 0 : text.length;
    }
    if (isActive && typewriter.value && typed.value < text.length) {
      startTypeTimer();
    } else if (!isActive || !typewriter.value) {
      if (!typewriter.value) typed.value = text.length;
      stopTypeTimer();
    }
  },
  { immediate: true },
);

const typing = computed(() => {
  const text = newest.value?.text ?? "";
  return typewriter.value && active.value && typed.value < text.length;
});

/** 字号随窗口缩放走 CSS，逐字显示只对最新一条生效，历史行直接出全 */
function shownText(line: { id: string; text: string }): string {
  if (!newest.value || line.id !== newest.value.id || !typewriter.value) return line.text;
  return line.text.slice(0, typed.value);
}

onMounted(() => {
  tickTimer = window.setInterval(() => {
    now.value = Date.now();
  }, 500);
});

onBeforeUnmount(() => {
  window.clearInterval(tickTimer);
  stopTypeTimer();
});
</script>

<template>
  <!-- 外层根节点专门承接皮套窗口内联的装扮样式（位置/用户不透明度），
       显隐淡入淡出放在内层 wrap 上，避免内联 opacity 覆盖 class 的 opacity:0
       导致直播窗口里空字幕框常驻不消失 -->
  <div class="plugin-subtitle-outer">
    <div class="plugin-subtitle-wrap" :class="{ 'is-active': active }">
      <PluginShell :appearance="appearance" :font-scale="2.4">
        <div class="plugin-subtitle" :class="{ 'is-active': active }">
          <div v-for="line in lines" :key="line.id" class="ps-line">
            <div class="ps-col">
              <span class="ps-text">
                {{ shownText(line) }}<span v-if="typing && line.id === newest?.id" class="ps-caret" />
              </span>
              <span v-if="showBilingual && line.translation" class="ps-subline">
                {{ line.translation }}
              </span>
            </div>
          </div>
        </div>
      </PluginShell>
    </div>
  </div>
</template>

<style scoped>
.plugin-subtitle-outer {
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.plugin-subtitle-wrap {
  width: 100%;
  height: 100%;
  opacity: 0;
  transform: translateY(0.5em);
  pointer-events: none;
  transition:
    opacity 360ms ease,
    transform 360ms cubic-bezier(0.2, 0.8, 0.3, 1);
}

.plugin-subtitle-wrap.is-active {
  opacity: 1;
  transform: none;
}
.plugin-subtitle {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 0.3em;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
  opacity: 0;
  transform: translateY(0.6em);
  transition:
    opacity 400ms ease,
    transform 400ms cubic-bezier(0.2, 0.8, 0.3, 1);
}

.plugin-subtitle.is-active {
  opacity: 1;
  transform: none;
}

.ps-line {
  display: flex;
  width: 100%;
  align-items: baseline;
  justify-content: center;
  gap: 0.5em;
  line-height: 1.5;
  animation: ps-rise 320ms cubic-bezier(0.2, 0.8, 0.3, 1) both;
}

@keyframes ps-rise {
  from {
    opacity: 0;
    transform: translateY(0.45em);
    filter: blur(3px);
  }
  to {
    opacity: 1;
    transform: none;
    filter: none;
  }
}

.ps-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.14em;
  min-width: 0;
}

.ps-text {
  min-width: 0;
  overflow: hidden;
  text-align: center;
  word-break: break-word;
}

.ps-subline {
  font-size: 0.74em;
  opacity: 0.82;
  text-align: center;
  word-break: break-word;
}

.ps-caret {
  display: inline-block;
  width: 0.09em;
  height: 0.95em;
  margin-left: 0.1em;
  background: currentcolor;
  vertical-align: -0.12em;
  animation: ps-blink 900ms steps(1, end) infinite;
}

@keyframes ps-blink {
  50% {
    opacity: 0;
  }
}

</style>
