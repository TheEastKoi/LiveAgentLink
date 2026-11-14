<script setup lang="ts">
import { computed } from "vue";

import type { GiftMapping } from "./feed";
import PluginShell from "./PluginShell.vue";
import type { PluginStageProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * 礼物互动：礼物 → Live2D 动作/表情 编排（直播伴侣同款）。
 * 画布上展示当前编排清单；收到礼物时由 feed.dispatchGiftChoreography
 * 按配置触发动作/表情。配置在右侧属性面板的「礼物互动」编辑器里维护。
 */
const props = defineProps<PluginStageProps>();

const appearance = computed(() => appearanceOf(props.config));
const mappings = computed(() => (props.config.mappings ?? []) as GiftMapping[]);

function iconOf(mapping: GiftMapping): string {
  return typeof mapping.icon === "string" ? mapping.icon : "";
}

/** 图标后显示的文字：优先用编排里填的描述，留空时按开关回落到礼物名 */
function textOf(mapping: GiftMapping): string {
  const desc = String(mapping.desc ?? "").trim();
  if (desc) return desc;
  if (props.config.showName === false) return "";
  return String(mapping.gift ?? "").trim();
}
</script>

<template>
  <PluginShell :appearance="appearance" :font-scale="2.2">
    <div class="plugin-gift">
      <div class="pg-head">
        <span class="pg-title">礼物互动</span>
      </div>
      <div class="pg-body">
        <div v-for="mapping in mappings" :key="`${mapping.gift}-${mapping.action}`" class="pg-row">
          <img
            v-if="iconOf(mapping).startsWith('data:')"
            class="pg-gift-icon"
            :src="iconOf(mapping)"
            alt=""
          />
          <span v-else-if="iconOf(mapping)" class="pg-gift-icon">{{ iconOf(mapping) }}</span>
          <span v-if="textOf(mapping)" class="pg-gift-name">{{ textOf(mapping) }}</span>
        </div>
        <div v-if="!mappings.length" class="pg-empty">
          还没有编排：在右侧「礼物互动」里添加 礼物 → 动作/表情
        </div>
      </div>
    </div>
  </PluginShell>
</template>

<style scoped>
.plugin-gift {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.pg-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding-bottom: 0.35em;
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  margin-bottom: 0.3em;
}

.pg-title {
  font-weight: 700;
}

.pg-body {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  overflow: hidden;
}

.pg-row {
  display: flex;
  align-items: center;
  gap: 0.35em;
  line-height: 1.5;
  color: #ffd75e;
  font-weight: 600;
}

.pg-gift-icon {
  flex: none;
  width: 1.05em;
  height: 1.05em;
  object-fit: contain;
  line-height: 1;
}

.pg-gift-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pg-empty {
  padding: 0.6em 0;
  text-align: center;
  font-size: 0.85em;
  opacity: 0.6;
}
</style>
