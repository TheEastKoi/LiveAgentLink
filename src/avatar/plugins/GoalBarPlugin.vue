<script setup lang="ts">
import { computed, inject } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import { pluginFeedKey, type GoalRuntimeState } from "./feed";
import { normalizeGoalBarConfig } from "./goalBar";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const cfg = computed(() => normalizeGoalBarConfig(props.config));

const state = computed<GoalRuntimeState>(() => {
  if (feed?.goalState && feed.goalState.mode === cfg.value.mode) {
    return feed.goalState;
  }
  const isCountdown = cfg.value.mode === "countdown";
  return {
    mode: cfg.value.mode,
    title: cfg.value.title,
    current: isCountdown ? cfg.value.countdownInitialSec : 0,
    target: isCountdown ? cfg.value.countdownMaxSec : cfg.value.chargeTarget,
    ratio: isCountdown
      ? Math.min(1, cfg.value.countdownInitialSec / Math.max(1, cfg.value.countdownMaxSec))
      : 0,
    feverActive: false,
    feverRemainingSec: 0,
    feverDurationSec: cfg.value.feverDurationSec,
    countdownRemainingSec: cfg.value.countdownInitialSec,
    countdownMaxSec: cfg.value.countdownMaxSec,
    expired: false,
    lastContributor: "",
    lastDeltaText: "",
    updatedAt: 0,
  };
});

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(safe % 60).padStart(2, "0");
  return `${m}:${s}`;
}

const pctText = computed(() =>
  state.value.mode === "countdown"
    ? formatClock(state.value.countdownRemainingSec)
    : `${Math.round(state.value.ratio * 100)}%`,
);

const fillStyle = computed(() => ({
  width: `${Math.round(Math.min(1, Math.max(0, state.value.ratio)) * 1000) / 10}%`,
}));
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.1">
    <div
      class="plugin-goal-bar"
      :class="{
        'is-fever': state.feverActive,
        'is-danger': state.mode === 'countdown' && (state.expired || state.countdownRemainingSec <= 20),
      }"
    >
      <div class="gb-top">
        <span class="gb-title">
          <template v-if="state.feverActive">
            <UiIcon name="flame" :size="14" class="gb-title-ico" /> FEVER TIME · {{ state.feverRemainingSec }}s
          </template>
          <template v-else-if="state.expired">
            <UiIcon name="moon" :size="14" class="gb-title-ico" /> 能量耗尽
          </template>
          <template v-else>{{ cfg.title }}</template>
        </span>
        <span v-if="state.lastContributor && state.lastDeltaText" class="gb-delta">
          {{ state.lastContributor }} {{ state.lastDeltaText }}
        </span>
        <span class="gb-metric">{{ pctText }}</span>
      </div>
      <div class="gb-track">
        <div class="gb-fill" :style="fillStyle">
          <div class="gb-shimmer" />
        </div>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-goal-bar {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.32em;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.gb-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.45em;
}

.gb-title {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  font-weight: 800;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gb-title-ico {
  flex: none;
}

.plugin-goal-bar.is-fever .gb-title {
  color: #ffe066;
  text-shadow: 0 0 10px rgba(255, 130, 40, 0.8);
}

.plugin-goal-bar.is-danger .gb-title {
  color: #ff6b8b;
}

.gb-delta {
  flex: 1;
  min-width: 0;
  text-align: right;
  font-size: 0.78em;
  color: #8ce99a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gb-metric {
  flex: none;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: #ffd43b;
}

.gb-track {
  position: relative;
  width: 100%;
  height: 0.62em;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.45);
}

.gb-fill {
  position: relative;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #4dabf7, #9775fa, #f06595);
  box-shadow: 0 0 12px rgba(151, 117, 250, 0.65);
  transition: width 260ms cubic-bezier(0.22, 1, 0.36, 1);
  overflow: hidden;
}

.plugin-goal-bar.is-fever .gb-fill {
  background: linear-gradient(90deg, #ff922b, #ff477e, #ffd43b, #ff922b);
  background-size: 200% 100%;
  animation: gb-fever 1.1s linear infinite;
  box-shadow: 0 0 16px rgba(255, 140, 60, 0.9);
}

.plugin-goal-bar.is-danger .gb-fill {
  background: linear-gradient(90deg, #fa5252, #ff8787);
}

.gb-shimmer {
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.42), transparent);
  animation: gb-shine 1.8s ease-in-out infinite;
}

@keyframes gb-shine {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(100%);
  }
}

@keyframes gb-fever {
  0% {
    background-position: 0% 50%;
  }
  100% {
    background-position: 200% 50%;
  }
}
</style>
