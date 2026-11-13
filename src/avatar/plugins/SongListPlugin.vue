<script setup lang="ts">
import { computed } from "vue";

import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * 点歌台：展示演示歌单样式（三期接入真实点歌数据源后替换为队列数据驱动）。
 * config.maxRows = 最多显示行数；外观走 config.appearance。
 */
const props = defineProps<PluginStageProps>();

const DEMO_SONGS = [
  { name: "晴天", singer: "周杰伦", status: "playing" },
  { name: "起风了", singer: "买辣椒也用券", status: "queued" },
  { name: "孤勇者", singer: "陈奕迅", status: "queued" },
];

const appearance = computed(() => appearanceOf(props.config));

function maxRows(): number {
  const value = Number(props.config.maxRows);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 10) : 5;
}
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.2">
    <div class="plugin-songlist">
      <div class="psl-head">
        <span class="psl-title">点歌列表</span>
      </div>
      <div class="psl-body">
        <div v-for="(song, index) in DEMO_SONGS.slice(0, maxRows())" :key="song.name" class="psl-row">
          <span class="psl-index" :class="{ playing: song.status === 'playing' }">
            {{ index + 1 }}
          </span>
          <span class="psl-name">{{ song.name }}</span>
          <span class="psl-singer">{{ song.singer }}</span>
        </div>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-songlist {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.psl-head {
  padding-bottom: 0.35em;
  border-bottom: 1px solid rgba(255, 255, 255, 0.16);
  margin-bottom: 0.3em;
}

.psl-title {
  font-weight: 700;
}

.psl-body {
  display: flex;
  flex-direction: column;
  gap: 0.25em;
}

.psl-row {
  display: flex;
  align-items: baseline;
  gap: 0.5em;
  line-height: 1.5;
}

.psl-index {
  flex: none;
  width: 1.4em;
  text-align: center;
  font-weight: 700;
  opacity: 0.55;
}

.psl-index.playing {
  color: #ffd75e;
  opacity: 1;
}

.psl-name {
  overflow: hidden;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.psl-singer {
  flex: none;
  font-size: 0.85em;
  opacity: 0.62;
}
</style>
