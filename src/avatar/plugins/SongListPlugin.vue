<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";

import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";
import {
  acquireSongFeed,
  buildPalette,
  coverTone,
  formatMs,
  lyricState,
  playedMs,
  songFeed,
} from "./song-feed";

/**
 * 点歌台：上半部分是「正在播放」黑胶卡（封面 + 滚动歌词 + 进度），
 * 配色跟随封面主色调自动生成；下面是待播队列。
 */
const props = defineProps<PluginStageProps>();

const appearance = computed(() => appearanceOf(props.config));
const light = computed(() => props.config.light !== false);

const current = computed(() => songFeed.current);
const cover = computed(() => current.value?.cover ?? "");
const durationMs = computed(() => current.value?.durationMs ?? 0);
const playing = computed(() => {
  const duration = durationMs.value;
  return !!current.value && duration > 0 && playedMs() < duration;
});

const progress = computed(() => {
  const duration = durationMs.value;
  if (!duration) return 0;
  return Math.min(100, Math.round((playedMs() / duration) * 100));
});

const palette = computed(() => buildPalette(coverTone.hue, light.value));
const toneStyle = computed<Record<string, string>>(() => ({
  "--psl-accent": palette.value.accent,
  "--psl-bg-a": palette.value.bgA,
  "--psl-bg-b": palette.value.bgB,
  "--psl-ink": palette.value.ink,
  "--psl-soft": palette.value.soft,
}));

const lines = computed(() => lyricState.lines);

const activeIndex = computed(() => {
  const list = lines.value;
  if (!list.length) return -1;
  const ms = playedMs();
  let index = -1;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].timeMs <= ms + 150) index = i;
    else break;
  }
  return index;
});

/** 歌词只显示当前行前后各两行，像唱片上的小窗 */
const windowLines = computed(() => {
  const list = lines.value;
  if (!list.length) return [] as { text: string; index: number }[];
  const active = activeIndex.value < 0 ? 0 : activeIndex.value;
  const start = Math.max(0, Math.min(list.length - 1, active) - 2);
  return list
    .slice(start, start + 5)
    .map((line, offset) => ({ text: line.text, index: start + offset }));
});

const lyricHint = computed(() => {
  if (lyricState.status === "loading") return "正在加载歌词…";
  if (lyricState.status === "none") return "这首歌暂无歌词";
  if (!current.value) return songFeed.ready ? "还没有人点歌" : "正在读取歌单…";
  return "准备播放…";
});

const maxRows = computed(() => {
  const value = Number(props.config.maxRows);
  return Number.isFinite(value) && value > 0 ? Math.min(20, Math.max(1, Math.round(value))) : 6;
});
const queueRows = computed(() => songFeed.queue.slice(0, maxRows.value));
const nextSong = computed(() => songFeed.queue[0] ?? null);
const showNext = (): boolean => props.config.showNext !== false;

let release: (() => void) | null = null;
onMounted(() => {
  release = acquireSongFeed();
});
onBeforeUnmount(() => {
  release?.();
  release = null;
});
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.2">
    <div class="plugin-songlist" :class="{ 'is-light': light }" :style="toneStyle">
      <div v-if="current" class="psl-now">
        <div class="psl-now-main">
          <div class="psl-art">
            <div class="psl-disc" :class="{ 'is-spinning': playing }">
              <span class="psl-grooves" />
              <img v-if="cover" class="psl-cover" :src="cover" alt="" draggable="false" />
              <span v-else class="psl-cover psl-cover-empty">♪</span>
            </div>
          </div>
          <div class="psl-now-side">
            <div class="psl-now-title">{{ current.title }}</div>
            <div class="psl-now-artist">{{ current.artist }}</div>
            <div class="psl-now-lyrics">
              <div
                v-for="line in windowLines"
                :key="line.index"
                class="psl-now-line"
                :class="{ 'is-active': line.index === activeIndex, 'is-past': line.index < activeIndex }"
              >
                {{ line.text }}
              </div>
              <div v-if="!windowLines.length" class="psl-now-empty">{{ lyricHint }}</div>
            </div>
          </div>
        </div>
        <div class="psl-foot">
          <span class="psl-time">{{ formatMs(playedMs()) }}</span>
          <span class="psl-bar"><span class="psl-fill" :style="{ width: progress + '%' }" /></span>
          <span class="psl-time">{{ formatMs(durationMs) }}</span>
        </div>
      </div>
      <div v-else class="psl-idle">
        <span class="psl-idle-icon">♪</span>
        <span>{{ songFeed.ready ? "还没有人点歌" : "正在读取歌单…" }}</span>
      </div>
      <div class="psl-queue">
        <div class="psl-queue-head">待播</div>
        <div v-for="(song, index) in queueRows" :key="song.id" class="psl-row">
          <span class="psl-index">{{ index + 1 }}</span>
          <span class="psl-name">{{ song.title }}</span>
          <span class="psl-singer">{{ song.artist }}</span>
        </div>
        <div v-if="!queueRows.length" class="psl-queue-empty">暂无待播歌曲</div>
      </div>
      <div v-if="showNext() && nextSong" class="psl-next">
        下一首 · {{ nextSong.title }}<span v-if="nextSong.artist"> — {{ nextSong.artist }}</span>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-songlist {
  --psl-accent: #23b394;
  --psl-bg-a: #eefcf6;
  --psl-bg-b: #e4f7f4;
  --psl-ink: #2f444b;
  --psl-soft: #5c7378;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  gap: 0.4em;
  overflow: hidden;
  color: var(--psl-ink);
  container-type: size;
  pointer-events: none;
}

.psl-now {
  flex: none;
  padding: 0.46em 0.52em 0.36em;
  border-radius: 0.7em;
  /* 半透明磨砂：保留封面取色的色相，但让下面的角色/背景透出来 */
  background: linear-gradient(
    140deg,
    color-mix(in srgb, var(--psl-bg-a) 62%, transparent) 0%,
    color-mix(in srgb, var(--psl-bg-b) 52%, transparent) 100%
  );
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.34), 0 0.15em 0.42em rgba(20, 60, 60, 0.1);
  backdrop-filter: blur(0.5em) saturate(1.05);
}

.psl-now-main {
  display: flex;
  align-items: center;
  gap: 0.5em;
  min-width: 0;
}

.psl-art {
  flex: none;
  display: grid;
  width: 4.9em;
  aspect-ratio: 1;
  padding: 0.3em;
  border-radius: 0.65em;
  background: rgba(255, 255, 255, 0.68);
  box-shadow: 0 0.14em 0.4em rgba(24, 74, 70, 0.16);
  backdrop-filter: blur(0.35em);
  place-items: center;
}

.psl-disc {
  position: relative;
  display: grid;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 50%;
  background: radial-gradient(
    circle at 50% 50%,
    #0f4740 0%,
    #104f47 34%,
    #0c3c37 62%,
    #082b28 100%
  );
  place-items: center;
}

.psl-disc.is-spinning {
  animation: psl-spin 9s linear infinite;
}

.psl-grooves {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: repeating-radial-gradient(
    circle at 50% 50%,
    rgba(255, 255, 255, 0.09) 0 1px,
    transparent 1px 5px
  );
}

.psl-cover {
  position: relative;
  width: 53%;
  height: 53%;
  border-radius: 50%;
  object-fit: cover;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.45);
}

.psl-cover-empty {
  display: grid;
  background: radial-gradient(circle at 40% 35%, #64d8c4, #1f9d8a);
  color: #f3fffb;
  font-size: 1.2em;
  place-items: center;
}

.psl-now-side {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 0.06em;
}

.psl-now-title {
  overflow: hidden;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.psl-now-artist {
  overflow: hidden;
  color: var(--psl-soft);
  font-size: 0.78em;
  opacity: 0.9;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.psl-now-lyrics {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  justify-content: center;
  gap: 0.02em;
  overflow: hidden;
  mask-image: linear-gradient(transparent, #000 14%, #000 86%, transparent);
}

.psl-now-line {
  overflow: hidden;
  color: var(--psl-soft);
  font-size: 0.86em;
  line-height: 1.4;
  opacity: 0.6;
  white-space: nowrap;
  text-overflow: ellipsis;
  transition: color 0.25s ease, opacity 0.25s ease, transform 0.25s ease;
}

.psl-now-line.is-past {
  opacity: 0.3;
}

.psl-now-line.is-active {
  color: var(--psl-accent);
  font-weight: 700;
  opacity: 1;
  transform: scale(1.02);
  transform-origin: left center;
}

.psl-now-empty {
  color: var(--psl-soft);
  font-size: 0.8em;
  opacity: 0.7;
}

.psl-foot {
  display: flex;
  align-items: center;
  gap: 0.4em;
  margin-top: 0.16em;
}

.psl-time {
  flex: none;
  color: var(--psl-soft);
  font-size: 0.64em;
  opacity: 0.8;
  font-variant-numeric: tabular-nums;
}

.psl-bar {
  flex: 1;
  height: 0.2em;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--psl-accent) 22%, transparent);
}

.psl-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--psl-accent);
  transition: width 0.6s linear;
}

.psl-idle {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.4em;
  padding: 0.5em 0.55em;
  border-radius: 0.7em;
  background: linear-gradient(
    140deg,
    color-mix(in srgb, var(--psl-bg-a) 58%, transparent) 0%,
    color-mix(in srgb, var(--psl-bg-b) 48%, transparent) 100%
  );
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.3);
  backdrop-filter: blur(0.5em) saturate(1.05);
  color: var(--psl-soft);
  font-size: 0.85em;
}

.psl-idle-icon {
  display: grid;
  width: 1.6em;
  height: 1.6em;
  border-radius: 50%;
  background: var(--psl-accent);
  color: #fff;
  font-size: 0.9em;
  place-items: center;
}

.psl-queue {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 0.16em;
  overflow: hidden;
}

.psl-queue-head {
  flex: none;
  color: var(--psl-soft);
  font-size: 0.66em;
  letter-spacing: 0.12em;
  opacity: 0.8;
}

.psl-row {
  display: flex;
  align-items: baseline;
  gap: 0.45em;
  line-height: 1.45;
}

.psl-index {
  flex: none;
  width: 1.3em;
  color: var(--psl-accent);
  font-weight: 700;
  text-align: center;
}

.psl-name {
  overflow: hidden;
  flex: 0 1 auto;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.psl-singer {
  overflow: hidden;
  flex: 1;
  color: var(--psl-soft);
  font-size: 0.78em;
  opacity: 0.8;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.psl-queue-empty {
  color: var(--psl-soft);
  font-size: 0.8em;
  opacity: 0.6;
}

.psl-next {
  flex: none;
  overflow: hidden;
  color: var(--psl-soft);
  font-size: 0.66em;
  opacity: 0.7;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.is-light .psl-now-title {
  color: var(--psl-ink);
}

@keyframes psl-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
