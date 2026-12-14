<script setup lang="ts">
import { computed } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import { normalizePollBattleConfig, pollBattleManager } from "./pollBattle";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const cfg = computed(() => normalizePollBattleConfig(props.config));

function patchConfig(partial: Record<string, unknown>): void {
  emit("update", { ...props.config, ...partial });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}

function startNow(): void {
  if (cfg.value.mode === "battle") {
    pollBattleManager.startBattle(
      cfg.value.title,
      cfg.value.leftLabel,
      cfg.value.rightLabel,
      cfg.value.durationSec,
    );
  } else {
    const opts = cfg.value.optionsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    pollBattleManager.startPoll(cfg.value.title, opts, cfg.value.durationSec);
  }
}
</script>

<template>
  <div class="plugin-panel">
    <div class="decor-prop-row">
      <span class="decor-label">模式</span>
      <el-radio-group :model-value="cfg.mode" size="small" @update:model-value="patchConfig({ mode: $event })">
        <el-radio-button value="poll">弹幕投票</el-radio-button>
        <el-radio-button value="battle">阵营拔河</el-radio-button>
      </el-radio-group>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">标题</span>
      <el-input
        :model-value="cfg.title"
        size="small"
        maxlength="36"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">时长(秒)</span>
      <el-input-number
        :model-value="cfg.durationSec"
        :min="10"
        :max="300"
        :step="5"
        size="small"
        @update:model-value="patchConfig({ durationSec: $event })"
      />
    </div>

    <template v-if="cfg.mode === 'poll'">
      <div class="decor-prop-row" style="align-items: flex-start">
        <span class="decor-label">选项</span>
        <el-input
          type="textarea"
          :rows="5"
          :model-value="cfg.optionsText"
          placeholder="每行一个选项，最多 8 个"
          @update:model-value="patchConfig({ optionsText: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">允许改票</span>
        <el-switch
          :model-value="cfg.allowVoteSwitch"
          size="small"
          @update:model-value="patchConfig({ allowVoteSwitch: $event })"
        />
      </div>
    </template>

    <template v-else>
      <div class="decor-prop-row">
        <span class="decor-label">左阵营</span>
        <el-input
          :model-value="cfg.leftLabel"
          size="small"
          @update:model-value="patchConfig({ leftLabel: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">右阵营</span>
        <el-input
          :model-value="cfg.rightLabel"
          size="small"
          @update:model-value="patchConfig({ rightLabel: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">左阵营词</span>
        <el-input
          :model-value="cfg.leftKeywords"
          size="small"
          @update:model-value="patchConfig({ leftKeywords: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">右阵营词</span>
        <el-input
          :model-value="cfg.rightKeywords"
          size="small"
          @update:model-value="patchConfig({ rightKeywords: $event })"
        />
      </div>
    </template>

    <div class="decor-prop-row">
      <span class="decor-label">场控</span>
      <el-button size="small" type="primary" plain @click="startNow">开始本轮</el-button>
      <el-button size="small" plain @click="pollBattleManager.stop()">重置</el-button>
    </div>

    <AppearancePanel :appearance="appearanceOf(props.config)" @update="onAppearanceUpdate" />
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}
</style>
