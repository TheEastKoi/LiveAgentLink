<script setup lang="ts">
import { computed, inject } from "vue";

import { pluginFeedKey } from "./feed";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * 弹幕字幕：两种形态
 * - panel 面板：带外观框的滚动列表（标题栏 + 昵称/内容/时间），样式同直播伴侣漂流弹幕板
 * - floating 漂浮：单行弹幕从右向左漂过画面
 * 数据源：宿主窗口 inject 的插件 feed（真实直播弹幕流）。
 */
const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);

const appearance = computed(() => appearanceOf(props.config));
const mode = computed(() => (props.config.mode === "panel" ? "panel" : "floating"));
const showUser = computed(() => props.config.showUser !== false);
const showTime = computed(() => props.config.showTime === true);
const speed = computed(() => {
  const value = Number(props.config.speed);
  return Number.isFinite(value) && value > 0 ? value : 1;
});
const maxLines = computed(() => {
  const value = Number(props.config.maxLines);
  return Number.isFinite(value) ? Math.min(30, Math.max(3, value)) : 8;
});

/** 面板模式：最近 N 条，最新的在底部 */
const panelLines = computed(() => (feed?.danmaku ?? []).slice(-maxLines.value));

/** 漂浮模式：每条弹幕分配稳定轨道序号，避免旧消息淘汰时导致存活项动画延迟跳变 */
const floatDelays = new Map<string, number>();
let floatSeq = 0;

function delayOfLine(id: string): string {
  let slot = floatDelays.get(id);
  if (slot === undefined) {
    slot = floatSeq % 4;
    floatSeq += 1;
    floatDelays.set(id, slot);
    if (floatDelays.size > 60) {
      const oldest = floatDelays.keys().next().value;
      if (oldest) floatDelays.delete(oldest);
    }
  }
  return `${(slot * 0.45).toFixed(2)}s`;
}

const floatLines = computed(() => {
  const list = feed?.danmaku ?? [];
  return list.slice(-Math.min(maxLines.value, 6));
});

const floatFontSize = computed(() => `${(appearance.value.fontSize * 2.4).toFixed(2)}cqh`);

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
</script>

<template>
  <!-- 面板形态：外壳（背景/边框外观）+ 标题栏 + 弹幕列表 -->
  <PluginShell v-if="mode === 'panel'" :appearance="appearance" :font-scale="2.4">
    <div class="plugin-danmaku-panel">
      <div class="pdp-head">
        <span class="pdp-title">弹幕</span>
        <span class="pdp-count">{{ feed?.danmaku.length ?? 0 }} 条消息</span>
      </div>
      <div class="pdp-body">
        <div v-for="line in panelLines" :key="line.id" class="pdp-row">
          <span v-if="showUser" class="pdp-user">{{ line.user }}</span>
          <span class="pdp-text">{{ line.text }}</span>
          <span v-if="showTime" class="pdp-time">{{ formatTime(line.ts) }}</span>
        </div>
        <div v-if="!panelLines.length" class="pdp-empty">等待弹幕…</div>
      </div>
    </div>
  </PluginShell>
  <!-- 漂浮形态：弹幕漂过画面（无面板外观） -->
  <div v-else class="plugin-danmaku-float" :style="{ fontSize: floatFontSize }">
    <div class="pdf-track">
      <span
        v-for="line in floatLines"
        :key="line.id"
        class="pdf-line"
        :style="{
          color: appearance.fontColor,
          fontFamily: appearance.fontFamily || undefined,
          fontWeight: appearance.bold ? 700 : 400,
          animationDuration: `${Math.round(9 / speed)}s`,
          animationDelay: delayOfLine(line.id),
        }"
      >
        <template v-if="showUser">{{ line.user }}：</template>{{ line.text }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.plugin-danmaku-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.pdp-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding-bottom: 0.35em;
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  margin-bottom: 0.3em;
}

.pdp-title {
  font-weight: 700;
}

.pdp-count {
  font-size: 0.8em;
  opacity: 0.6;
}

.pdp-body {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  overflow: hidden;
}

.pdp-row {
  display: flex;
  align-items: baseline;
  gap: 0.5em;
  line-height: 1.5;
}

.pdp-user {
  flex: none;
  max-width: 8em;
  overflow: hidden;
  color: #8fd0ff;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pdp-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  word-break: break-word;
}

.pdp-time {
  flex: none;
  font-size: 0.75em;
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
}

.pdp-empty {
  padding: 0.6em 0;
  text-align: center;
  font-size: 0.85em;
  opacity: 0.55;
}

.plugin-danmaku-float {
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.pdf-track {
  display: flex;
  flex-direction: column;
  gap: 0.4em;
  padding: 0.3em 0.6em;
}

.pdf-line {
  display: inline-block;
  width: max-content;
  max-width: none;
  white-space: nowrap;
  line-height: 1.4;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.7),
    0 0 6px rgba(0, 0, 0, 0.4);
  animation-name: danmaku-scroll;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

@keyframes danmaku-scroll {
  from {
    transform: translateX(110%);
  }

  to {
    transform: translateX(-130%);
  }
}
</style>
