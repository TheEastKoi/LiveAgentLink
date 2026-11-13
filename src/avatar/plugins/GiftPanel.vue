<script setup lang="ts">
import { computed } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import type { GiftMapping } from "./feed";
import type { PluginAppearance } from "./registry";
import type { PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

/** 礼物互动编排编辑器：礼物名 → 动作/表情 映射维护 + 外观 */
const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const mappings = computed(() => [...((props.config.mappings ?? []) as GiftMapping[])]);

function commit(next: GiftMapping[]): void {
  emit("update", { ...props.config, mappings: next });
}

function patchMapping(index: number, partial: Partial<GiftMapping>): void {
  const next = mappings.value.map((item, i) => (i === index ? { ...item, ...partial } : item));
  commit(next);
}

function addMapping(): void {
  commit([...mappings.value, { gift: "", actionType: "motion", action: "" }]);
}

function removeMapping(index: number): void {
  commit(mappings.value.filter((_, i) => i !== index));
}

/** 动作类型切换时清空已选动作，避免动作名残留在表情列表里 */
function onTypeChange(index: number, actionType: string): void {
  patchMapping(index, { actionType: actionType === "expression" ? "expression" : "motion", action: "" });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}
</script>

<template>
  <div class="plugin-panel">
    <div class="plugin-appr-title">礼物 → 动作 / 表情 编排</div>
    <div v-for="(mapping, index) in mappings" :key="index" class="pg-map">
      <div class="decor-prop-row">
        <el-input
          :model-value="mapping.gift"
          size="small"
          placeholder="礼物名（如：小心心）"
          @update:model-value="patchMapping(index, { gift: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <el-select
          :model-value="mapping.actionType"
          size="small"
          style="width: 82px; flex: none"
          @update:model-value="onTypeChange(index, $event)"
        >
          <el-option label="动作" value="motion" />
          <el-option label="表情" value="expression" />
        </el-select>
        <el-select
          :model-value="mapping.action"
          size="small"
          clearable
          placeholder="选择动作/表情"
          style="flex: 1"
          @update:model-value="patchMapping(index, { action: $event ?? '' })"
        >
          <el-option-group v-if="mapping.actionType === 'motion'" label="动作">
            <el-option v-for="name in props.motions" :key="name" :label="name" :value="name" />
          </el-option-group>
          <el-option-group v-else label="表情">
            <el-option v-for="name in props.expressions" :key="name" :label="name" :value="name" />
          </el-option-group>
        </el-select>
        <el-button size="small" text type="danger" @click="removeMapping(index)">删</el-button>
      </div>
    </div>
    <el-button size="small" class="pg-add" @click="addMapping">＋ 添加编排</el-button>
    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}

.plugin-appr-title {
  margin-bottom: 2px;
  color: #8790a5;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 1px;
}

.pg-map {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--border, #dfe3ee);
  border-radius: 8px;
}

.pg-add {
  align-self: flex-start;
}
</style>
