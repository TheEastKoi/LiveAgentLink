<script setup lang="ts">
import { computed, inject } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import { pluginFeedKey, type PollBattleSnapshot } from "./feed";
import { MAX_POLL_OPTIONS, normalizePollBattleConfig } from "./pollBattle";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginStageProps>();
const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const cfg = computed(() => normalizePollBattleConfig(props.config));

const state = computed<PollBattleSnapshot>(() => {
  if (feed?.pollBattle) return feed.pollBattle;
  const labels =
    cfg.value.mode === "battle"
      ? [cfg.value.leftLabel, cfg.value.rightLabel]
      : cfg.value.optionsText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, MAX_POLL_OPTIONS);
  const safe = labels.length >= 2 ? labels : ["选项 1", "选项 2"];
  return {
    active: false,
    finished: false,
    mode: cfg.value.mode,
    title: cfg.value.title,
    options: safe.map((label, i) => ({
      id: `opt-${i + 1}`,
      label,
      votes: cfg.value.mode === "battle" ? 50 : 0,
      ratio: 1 / safe.length,
    })),
    totalVotes: cfg.value.mode === "battle" ? 100 : 0,
    remainingSec: cfg.value.durationSec,
    durationSec: cfg.value.durationSec,
    winnerId: "",
    winnerLabel: "",
    updatedAt: 0,
  };
});

const battleLeftPct = computed(() => {
  const opts = state.value.options;
  if (opts.length < 2) return 50;
  return Math.round(Math.min(92, Math.max(8, opts[0].ratio * 1000) / 10));
});
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.1">
    <div class="plugin-poll-battle" :class="{ 'is-active': state.active, 'is-finished': state.finished }">
      <div class="pb-head">
        <span class="pb-title">
          <UiIcon :name="state.mode === 'battle' ? 'swords' : 'bar-chart'" :size="14" class="pb-head-ico" />
          {{ state.title }}
        </span>
        <span v-if="state.active" class="pb-timer">{{ state.remainingSec }}s</span>
        <span v-else-if="state.finished && state.winnerLabel" class="pb-winner">
          <UiIcon name="trophy" :size="12" />
          {{ state.winnerLabel }}
        </span>
        <span v-else class="pb-idle">待开始</span>
      </div>

      <template v-if="state.mode === 'battle' && state.options.length >= 2">
        <div class="pb-battle-labels">
          <span class="pb-left-name">{{ state.options[0].label }} ({{ state.options[0].votes }})</span>
          <span class="pb-right-name">({{ state.options[1].votes }}) {{ state.options[1].label }}</span>
        </div>
        <div class="pb-tug-track">
          <div class="pb-tug-left" :style="{ width: `${battleLeftPct}%` }" />
          <div class="pb-tug-spark" :style="{ left: `${battleLeftPct}%` }">
            <UiIcon name="bolt" :size="13" />
          </div>
        </div>
      </template>

      <div v-else class="pb-options" :class="{ 'is-dense': state.options.length > 4 }">
        <div
          v-for="(opt, index) in state.options"
          :key="opt.id"
          class="pb-opt-row"
          :class="{ 'is-winner': state.finished && state.winnerId === opt.id }"
        >
          <div class="pb-opt-fill" :style="{ width: `${Math.round(opt.ratio * 100)}%` }" />
          <span class="pb-opt-idx">{{ index + 1 }}</span>
          <span class="pb-opt-label">{{ opt.label }}</span>
          <span class="pb-opt-stat">{{ Math.round(opt.ratio * 100) }}%</span>
        </div>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-poll-battle {
  display: flex;
  flex-direction: column;
  gap: 0.36em;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.pb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4em;
  font-weight: 700;
  font-size: 0.96em;
}

.pb-title {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pb-head-ico {
  color: #38bdf8;
}

.pb-timer,
.pb-winner,
.pb-idle {
  flex-shrink: 0;
  font-size: 0.8em;
  padding: 0.1em 0.45em;
  border-radius: 99px;
  font-variant-numeric: tabular-nums;
}

.pb-timer {
  background: rgba(56, 189, 248, 0.22);
  color: #7dd3fc;
}

.pb-winner {
  display: inline-flex;
  align-items: center;
  gap: 0.25em;
  background: rgba(250, 204, 21, 0.25);
  color: #fde047;
}

.pb-idle {
  opacity: 0.6;
}

.pb-battle-labels {
  display: flex;
  justify-content: space-between;
  font-size: 0.8em;
  font-weight: 600;
}

.pb-left-name {
  color: #7dd3fc;
}

.pb-right-name {
  color: #fda4af;
}

.pb-tug-track {
  position: relative;
  height: 0.78em;
  border-radius: 99px;
  background: linear-gradient(90deg, rgba(244, 63, 94, 0.78), rgba(225, 29, 72, 0.88));
  overflow: visible;
}

.pb-tug-left {
  height: 100%;
  border-radius: 99px 0 0 99px;
  background: linear-gradient(90deg, #38bdf8, #818cf8);
  transition: width 260ms ease;
}

.pb-tug-spark {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fde047;
  filter: drop-shadow(0 0 4px rgba(250, 204, 21, 0.8));
  transition: left 260ms ease;
}

.pb-options {
  display: flex;
  flex-direction: column;
  gap: 0.26em;
  min-height: 0;
}

.pb-options.is-dense {
  gap: 0.16em;
}

.pb-options.is-dense .pb-opt-row {
  padding: 0.12em 0.4em;
  font-size: 0.76em;
}

.pb-opt-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.4em;
  padding: 0.2em 0.45em;
  border-radius: 0.38em;
  background: rgba(255, 255, 255, 0.08);
  font-size: 0.84em;
  overflow: hidden;
}

.pb-opt-row.is-winner {
  outline: 1px solid rgba(250, 204, 21, 0.75);
}

.pb-opt-fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: linear-gradient(90deg, rgba(56, 189, 248, 0.38), rgba(168, 85, 247, 0.34));
  transition: width 260ms ease;
}

.pb-opt-idx,
.pb-opt-label,
.pb-opt-stat {
  position: relative;
  z-index: 1;
}

.pb-opt-idx {
  width: 1.25em;
  height: 1.25em;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 0.8em;
  font-weight: 700;
  background: rgba(255, 255, 255, 0.16);
}

.pb-opt-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pb-opt-stat {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
</style>
