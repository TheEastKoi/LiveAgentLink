<script setup lang="ts">
import { computed, inject } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import { pluginFeedKey, type VipSpotlightSnapshot } from "./feed";
import { normalizeVipSpotlightConfig } from "./vipSpotlight";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginStageProps>();
const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const cfg = computed(() => normalizeVipSpotlightConfig(props.config));

const state = computed<VipSpotlightSnapshot>(
  () =>
    feed?.vipSpotlight ?? {
      top3: [],
      spotlightCard: null,
      welcomeBanner: null,
      updatedAt: 0,
    },
);
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.0">
    <div class="plugin-vip">
      <div class="vip-head">
        <UiIcon name="crown" :size="14" class="vip-head-ico" />
        {{ cfg.title }}
      </div>

      <div v-if="state.spotlightCard" class="vip-spotlight-card">
        <img
          v-if="state.spotlightCard.avatar"
          class="vip-avatar vip-avatar-lg"
          :src="state.spotlightCard.avatar"
          alt=""
        />
        <span v-else class="vip-avatar-fallback">
          <UiIcon name="star" :size="15" />
        </span>
        <div class="vip-card-meta">
          <strong>感谢 {{ state.spotlightCard.nickname }}</strong>
          <span>{{ state.spotlightCard.giftName }} ×{{ state.spotlightCard.count }}</span>
        </div>
      </div>

      <div v-if="state.welcomeBanner" class="vip-welcome">
        <UiIcon name="diamond" :size="12" />
        {{ state.welcomeBanner.nickname }} · 连续第 {{ state.welcomeBanner.streak }} 天回归（{{
          state.welcomeBanner.title
        }}）
      </div>

      <div v-if="state.top3.length" class="vip-list">
        <div v-for="(item, idx) in state.top3" :key="item.userId" class="vip-row">
          <span class="vip-medal" :class="`rank-${idx + 1}`">
            <UiIcon v-if="idx === 0" name="crown" :size="12" />
            <template v-else>{{ idx + 1 }}</template>
          </span>
          <img v-if="item.avatar" class="vip-avatar" :src="item.avatar" alt="" />
          <span class="vip-name">{{ item.nickname }}</span>
          <span class="vip-score">{{ item.diamonds }}</span>
        </div>
      </div>
      <div v-else class="vip-empty">送礼即可登上荣耀皇冠席</div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-vip {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.vip-head {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  font-weight: 700;
  font-size: 0.92em;
  letter-spacing: 0.02em;
}

.vip-head-ico {
  color: #facc15;
}

.vip-spotlight-card {
  display: flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.3em 0.45em;
  border-radius: 0.45em;
  background: linear-gradient(90deg, rgba(250, 204, 21, 0.28), rgba(244, 114, 182, 0.25));
  animation: vip-pop 340ms cubic-bezier(0.2, 0.85, 0.35, 1.2) both;
}

@keyframes vip-pop {
  from {
    opacity: 0;
    transform: translateY(-0.4em) scale(0.92);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.vip-avatar {
  width: 1.35em;
  height: 1.35em;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
}

.vip-avatar-lg {
  width: 1.85em;
  height: 1.85em;
  border: 1px solid rgba(250, 204, 21, 0.85);
}

.vip-avatar-fallback {
  font-size: 1.35em;
}

.vip-card-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  font-size: 0.78em;
  line-height: 1.25;
}

.vip-card-meta strong,
.vip-card-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vip-welcome {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  padding: 0.2em 0.4em;
  border-radius: 0.35em;
  background: rgba(56, 189, 248, 0.2);
  font-size: 0.76em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vip-list {
  display: flex;
  flex-direction: column;
  gap: 0.22em;
}

.vip-row {
  display: flex;
  align-items: center;
  gap: 0.35em;
  font-size: 0.82em;
}

.vip-medal {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35em;
  height: 1.35em;
  border-radius: 999px;
  font-size: 0.78em;
  font-weight: 800;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.14);
  color: #e2e8f0;
}

.vip-medal.rank-1 {
  background: rgba(250, 204, 21, 0.25);
  color: #fde047;
}

.vip-medal.rank-2 {
  background: rgba(203, 213, 225, 0.24);
  color: #e2e8f0;
}

.vip-medal.rank-3 {
  background: rgba(251, 146, 60, 0.24);
  color: #fdba74;
}

.vip-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vip-score {
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: #fde047;
}

.vip-empty {
  opacity: 0.65;
  font-size: 0.8em;
}
</style>
