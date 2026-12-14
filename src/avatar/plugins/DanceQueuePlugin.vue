<script setup lang="ts">
import { computed, inject } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import { normalizeDanceQueueConfig } from "./danceQueue";
import { pluginFeedKey } from "./feed";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const cfg = computed(() => normalizeDanceQueueConfig(props.config));

const current = computed(() => feed?.danceQueue?.current ?? null);
const upcoming = computed(() => (feed?.danceQueue?.queue ?? []).slice(0, cfg.value.maxRows));
const totalQueued = computed(() => feed?.danceQueue?.queue.length ?? 0);
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.1">
    <div class="plugin-dance-queue">
      <div class="dq-head">
        <span class="dq-title">
          <UiIcon name="dance" :size="14" class="dq-title-ico" />
          {{ cfg.title }}
        </span>
        <span v-if="totalQueued > 0" class="dq-count">{{ totalQueued }} 支排队</span>
      </div>

      <div v-if="current" class="dq-now">
        <span class="dq-now-badge">热舞中</span>
        <strong class="dq-now-name">{{ current.danceName }}</strong>
        <span class="dq-now-user">@{{ current.requestedBy }}</span>
      </div>

      <div v-if="upcoming.length" class="dq-list">
        <div
          v-for="(item, index) in upcoming"
          :key="item.id"
          class="dq-row"
          :class="{ 'is-vip': item.priority }"
        >
          <span class="dq-index">{{ index + 1 }}</span>
          <span v-if="item.priority" class="dq-vip">插队</span>
          <span class="dq-name">{{ item.danceName }}</span>
          <span class="dq-user">@{{ item.requestedBy }}</span>
        </div>
      </div>

      <div v-else-if="!current" class="dq-empty">
        暂无点舞排队，送高价值礼物或触发全民狂热解锁舞台热舞！
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-dance-queue {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  gap: 0.3em;
  overflow: hidden;
  pointer-events: none;
}

.dq-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding-bottom: 0.28em;
  border-bottom: 1px solid rgba(255, 255, 255, 0.16);
}

.dq-title {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  font-weight: 800;
}

.dq-title-ico {
  color: #f06595;
}

.dq-count {
  font-size: 0.78em;
  color: #74c0fc;
  font-weight: 700;
}

.dq-now {
  display: flex;
  align-items: center;
  gap: 0.35em;
  padding: 0.25em 0.42em;
  border-radius: 0.45em;
  background: linear-gradient(90deg, rgba(240, 101, 149, 0.35), rgba(132, 94, 247, 0.28));
  border: 1px solid rgba(255, 180, 215, 0.35);
}

.dq-now-badge {
  flex: none;
  padding: 0.08em 0.35em;
  border-radius: 999px;
  background: #ff477e;
  color: #fff;
  font-size: 0.68em;
  font-weight: 800;
}

.dq-now-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ffe066;
}

.dq-now-user {
  flex: none;
  font-size: 0.78em;
  opacity: 0.85;
}

.dq-list {
  display: flex;
  flex-direction: column;
  gap: 0.22em;
  overflow: hidden;
}

.dq-row {
  display: flex;
  align-items: center;
  gap: 0.32em;
  padding: 0.16em 0.32em;
  border-radius: 0.35em;
  background: rgba(255, 255, 255, 0.06);
  font-size: 0.88em;
}

.dq-row.is-vip {
  background: rgba(255, 212, 59, 0.16);
}

.dq-index {
  flex: none;
  width: 1.2em;
  text-align: center;
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
}

.dq-vip {
  flex: none;
  padding: 0.02em 0.3em;
  border-radius: 999px;
  background: #ffd43b;
  color: #1f2438;
  font-size: 0.72em;
  font-weight: 900;
}

.dq-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dq-user {
  flex: none;
  font-size: 0.82em;
  opacity: 0.72;
}

.dq-empty {
  padding: 0.5em 0.2em;
  text-align: center;
  font-size: 0.8em;
  opacity: 0.62;
}
</style>
