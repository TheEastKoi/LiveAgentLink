<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import { ensureGiftCatalog, getGiftCatalogNameSet, resolveGiftIconUrl } from "./douyinGifts";
import { pluginFeedKey, type LivePlatform } from "./feed";
import { extractGiftMenuItems, matchComboForItem, normalizeGiftMenuConfig } from "./giftMenu";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const menuConfig = computed(() => normalizeGiftMenuConfig(props.config));
const activePlatform = computed<LivePlatform>(() => feed?.platform ?? "douyin");

const now = ref(Date.now());
let timer = 0;

watch(
  activePlatform,
  (platform) => {
    void ensureGiftCatalog(platform);
  },
  { immediate: true },
);

onMounted(() => {
  timer = window.setInterval(() => {
    now.value = Date.now();
  }, 400);
});

onBeforeUnmount(() => {
  window.clearInterval(timer);
});

const officialNames = computed(() => getGiftCatalogNameSet(activePlatform.value));
const items = computed(() =>
  extractGiftMenuItems(
    feed?.triggers ?? [],
    props.config,
    activePlatform.value,
    officialNames.value,
  ),
);

const rows = computed(() =>
  items.value.map((item) => ({
    ...item,
    officialIconUrl:
      item.kind === "gift"
        ? resolveGiftIconUrl(item.triggerText, activePlatform.value) ||
          resolveGiftIconUrl(item.rawMatch, activePlatform.value)
        : "",
    combo: matchComboForItem(item, feed?.giftCombos, now.value),
  })),
);
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="menuConfig.compact ? 1.9 : 2.15">
    <div class="plugin-gift-menu" :class="{ compact: menuConfig.compact }">
      <div class="gm-head">
        <span class="gm-title">{{ menuConfig.title }}</span>
        <span class="gm-badge">LIVE</span>
      </div>
      <div class="gm-body">
        <div
          v-for="row in rows"
          :key="row.id"
          class="gm-row"
          :class="{ 'is-hot': row.combo?.isHot }"
        >
          <img
            v-if="row.officialIconUrl"
            class="gm-gift-img"
            :src="row.officialIconUrl"
            referrerpolicy="no-referrer"
            alt=""
          />
          <span v-else class="gm-icon">
            <UiIcon :name="row.iconKey" :size="14" />
          </span>
          <span class="gm-trigger">{{ row.triggerText }}</span>
          <span class="gm-arrow">→</span>
          <span class="gm-effect">{{ row.summary }}</span>
          <span v-if="row.combo" class="gm-combo">×{{ row.combo.count }}</span>
        </div>
        <div v-if="!rows.length" class="gm-empty">
          在「Live2D → 行为触发器」启用礼物或关键词触发器后将自动上墙
        </div>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-gift-menu {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.gm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 0.3em;
  margin-bottom: 0.32em;
  border-bottom: 1px solid rgba(255, 255, 255, 0.16);
}

.gm-title {
  font-weight: 800;
  letter-spacing: 0.02em;
}

.gm-badge {
  padding: 0.08em 0.42em;
  border-radius: 999px;
  background: linear-gradient(135deg, #ff5e8e, #ff9640);
  color: #fff;
  font-size: 0.65em;
  font-weight: 800;
  letter-spacing: 0.06em;
}

.gm-body {
  display: flex;
  flex-direction: column;
  gap: 0.28em;
  overflow: hidden;
}

.plugin-gift-menu.compact .gm-body {
  gap: 0.18em;
}

.gm-row {
  display: flex;
  align-items: center;
  gap: 0.34em;
  padding: 0.22em 0.4em;
  border-radius: 0.45em;
  background: rgba(255, 255, 255, 0.06);
  transition: transform 180ms ease, background 180ms ease, box-shadow 180ms ease;
}

.gm-row.is-hot {
  background: linear-gradient(90deg, rgba(255, 196, 58, 0.34), rgba(255, 94, 142, 0.28));
  box-shadow: 0 0 12px rgba(255, 185, 64, 0.45);
  animation: gm-bounce 420ms cubic-bezier(0.22, 1.4, 0.36, 1);
}

@keyframes gm-bounce {
  0% {
    transform: scale(0.96);
  }
  45% {
    transform: scale(1.05);
  }
  100% {
    transform: scale(1);
  }
}

.gm-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  line-height: 1;
  color: #ffd875;
}

.gm-gift-img {
  flex: none;
  width: 1.25em;
  height: 1.25em;
  object-fit: contain;
}

.gm-trigger {
  flex: 0 1 auto;
  max-width: 44%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ffe072;
  font-weight: 700;
}

.gm-arrow {
  flex: none;
  opacity: 0.55;
  font-size: 0.85em;
}

.gm-effect {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.92;
}

.gm-combo {
  flex: none;
  padding: 0.05em 0.38em;
  border-radius: 999px;
  background: #ff477e;
  color: #fff;
  font-size: 0.82em;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.gm-empty {
  padding: 0.6em 0.2em;
  text-align: center;
  font-size: 0.8em;
  line-height: 1.45;
  opacity: 0.65;
}
</style>
