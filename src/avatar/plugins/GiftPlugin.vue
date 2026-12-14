<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";

import UiIcon, { type UiIconName } from "../../components/UiIcon.vue";
import { ensureGiftCatalog, getGiftCatalogNameSet, resolveGiftIconUrl } from "./douyinGifts";
import { pluginFeedKey, type GiftMapping, type LivePlatform } from "./feed";
import {
  extractGiftMenuItems,
  matchComboForItem,
  normalizeGiftMenuConfig,
  pickDisplayGiftName,
  type ActiveMenuCombo,
} from "./giftMenu";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

interface UnifiedGiftRow {
  id: string;
  imageUrl: string;
  emojiIcon: string;
  iconKey: UiIconName;
  triggerText: string;
  summary: string;
  combo: ActiveMenuCombo | null;
}

const props = defineProps<PluginStageProps>();

const feed = inject(pluginFeedKey, null);
const appearance = computed(() => appearanceOf(props.config));
const menuConfig = computed(() => normalizeGiftMenuConfig(props.config));
const activePlatform = computed<LivePlatform>(() => feed?.platform ?? "douyin");
const mappings = computed(() => (props.config.mappings ?? []) as GiftMapping[]);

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

function isImageUrl(raw: string): boolean {
  return raw.startsWith("data:") || raw.startsWith("https://") || raw.startsWith("http://");
}

function matchMappingCombo(rawGift: string): ActiveMenuCombo | null {
  const combos = feed?.giftCombos;
  if (!combos || !rawGift.trim()) return null;
  const tokens = rawGift
    .split(/[,，、]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.length) return null;
  const t = now.value;
  for (const combo of Object.values(combos)) {
    if (t - combo.updatedAt > 3500) continue;
    const giftLower = combo.giftName.trim().toLowerCase();
    if (tokens.includes(giftLower)) {
      return { count: combo.count, user: combo.user, isHot: true };
    }
  }
  return null;
}

const officialNames = computed(() => getGiftCatalogNameSet(activePlatform.value));

const rows = computed<UnifiedGiftRow[]>(() => {
  const result: UnifiedGiftRow[] = [];

  if (menuConfig.value.showTriggers) {
    const items = extractGiftMenuItems(
      feed?.triggers ?? [],
      props.config,
      activePlatform.value,
      officialNames.value,
    );
    for (const item of items) {
      const iconUrl =
        item.kind === "gift"
          ? resolveGiftIconUrl(item.triggerText, activePlatform.value) ||
            resolveGiftIconUrl(item.rawMatch, activePlatform.value)
          : "";
      result.push({
        id: `trig-${item.id}`,
        imageUrl: iconUrl,
        emojiIcon: "",
        iconKey: item.iconKey,
        triggerText: item.triggerText,
        summary: item.summary,
        combo: matchComboForItem(item, feed?.giftCombos, now.value),
      });
    }
  }

  for (let idx = 0; idx < mappings.value.length; idx += 1) {
    const mapping = mappings.value[idx];
    const rawGift = String(mapping.gift ?? "").trim();
    const desc = String(mapping.desc ?? "").trim();
    const action = String(mapping.action ?? "").trim();
    if (!rawGift && !desc && !action) continue;

    const savedIcon = typeof mapping.icon === "string" ? mapping.icon.trim() : "";
    const resolvedIcon =
      savedIcon || (rawGift ? resolveGiftIconUrl(rawGift, activePlatform.value) : "");
    const triggerText = desc
      ? desc
      : props.config.showName === false || !rawGift
        ? ""
        : pickDisplayGiftName(rawGift, rawGift, activePlatform.value, officialNames.value);
    const summary = action
      ? mapping.actionType === "expression"
        ? `${action}表情`
        : action
      : "";

    result.push({
      id: `map-${idx}-${rawGift}-${action}`,
      imageUrl: isImageUrl(resolvedIcon) ? resolvedIcon : "",
      emojiIcon: !isImageUrl(resolvedIcon) && resolvedIcon ? resolvedIcon : "",
      iconKey: "gift",
      triggerText: triggerText || "礼物动作",
      summary,
      combo: matchMappingCombo(rawGift),
    });
  }

  return result.slice(0, menuConfig.value.maxItems);
});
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
            v-if="row.imageUrl"
            class="gm-gift-img"
            :src="row.imageUrl"
            referrerpolicy="no-referrer"
            alt=""
          />
          <span v-else-if="row.emojiIcon" class="gm-icon">{{ row.emojiIcon }}</span>
          <span v-else class="gm-icon">
            <UiIcon :name="row.iconKey" :size="14" />
          </span>
          <span v-if="row.triggerText" class="gm-trigger">{{ row.triggerText }}</span>
          <template v-if="row.summary">
            <span class="gm-arrow">→</span>
            <span class="gm-effect">{{ row.summary }}</span>
          </template>
          <span v-if="row.combo" class="gm-combo">×{{ row.combo.count }}</span>
        </div>
        <div v-if="!rows.length" class="gm-empty">
          点右侧「去编排完整礼物效果」配置触发器，或下方添加快捷动作后自动上墙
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
  font-weight: 800;
}

.gm-empty {
  padding: 0.75em 0.3em;
  text-align: center;
  font-size: 0.78em;
  opacity: 0.68;
}
</style>
