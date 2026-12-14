<script setup lang="ts">
import { computed, ref } from "vue";

import { normalizeDanceList } from "../dance/types";
import FlameEditorPanel from "../flame/FlameEditorPanel.vue";
import { FLAME_PRESETS, type FlameEffectConfig, type FlamePresetId } from "../flame/types";
import { live2dStore } from "../link";
import AppearancePanel from "./AppearancePanel.vue";
import { goalBarManager, normalizeGoalBarConfig } from "./goalBar";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const cfg = computed(() => normalizeGoalBarConfig(props.config));
const showFlameEditor = ref(false);

const danceOptions = computed(() => {
  const model = live2dStore.state?.models.find((m) => m.id === live2dStore.state?.currentModelId);
  return normalizeDanceList(model?.dances ?? []);
});

function patchConfig(partial: Record<string, unknown>): void {
  emit("update", { ...props.config, ...partial });
}

function onFeverFlamePresetSelect(presetId: string): void {
  const matched = FLAME_PRESETS.find((item) => item.id === presetId);
  if (!matched) return;
  patchConfig({
    feverFlamePreset: matched.id as Exclude<FlamePresetId, "custom">,
    feverFlameConfig: {
      ...cfg.value.feverFlameConfig,
      preset: matched.id,
      primaryColor: matched.primaryColor,
      outerColor: matched.outerColor,
      coreColor: matched.coreColor,
    },
  });
}

function onFeverFlameConfigUpdate(next: FlameEffectConfig): void {
  patchConfig({
    feverFlameConfig: next,
    ...(next.preset !== "custom" ? { feverFlamePreset: next.preset } : {}),
  });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}

function openBehaviorEditor(kind: "goal_reached" | "like_milestone"): void {
  window.dispatchEvent(new CustomEvent("open-behavior-editor", { detail: { kind } }));
}

function openAiGoalChoreographer(): void {
  window.dispatchEvent(
    new CustomEvent("open-ai-choreographer", {
      detail: { categories: ["goal_reached", "like_milestone"] },
    }),
  );
}
</script>

<template>
  <div class="plugin-panel">
    <div class="decor-prop-row">
      <span class="decor-label">模式</span>
      <el-radio-group
        :model-value="cfg.mode"
        size="small"
        @update:model-value="patchConfig({ mode: $event })"
      >
        <el-radio-button value="charge">充能狂热</el-radio-button>
        <el-radio-button value="countdown">续命倒计时</el-radio-button>
      </el-radio-group>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">标题</span>
      <el-input
        :model-value="cfg.title"
        size="small"
        maxlength="24"
        style="width: 148px"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>

    <template v-if="cfg.mode === 'charge'">
      <div class="decor-prop-row">
        <span class="decor-label">目标值</span>
        <el-input-number
          :model-value="cfg.chargeTarget"
          :min="10"
          :max="100000"
          :step="50"
          size="small"
          @update:model-value="patchConfig({ chargeTarget: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">加分权重</span>
        <span class="gb-mini-label">赞</span>
        <el-input-number
          :model-value="cfg.likePoints"
          :min="0"
          :max="100"
          size="small"
          controls-position="right"
          style="width: 82px"
          @update:model-value="patchConfig({ likePoints: $event })"
        />
        <span class="gb-mini-label">弹幕</span>
        <el-input-number
          :model-value="cfg.chatPoints"
          :min="0"
          :max="100"
          size="small"
          controls-position="right"
          style="width: 82px"
          @update:model-value="patchConfig({ chatPoints: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">礼物倍率</span>
        <el-input-number
          :model-value="cfg.giftPointMultiplier"
          :min="1"
          :max="500"
          size="small"
          @update:model-value="patchConfig({ giftPointMultiplier: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">狂热秒数</span>
        <el-input-number
          :model-value="cfg.feverDurationSec"
          :min="5"
          :max="300"
          :step="5"
          size="small"
          @update:model-value="patchConfig({ feverDurationSec: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">狂热火焰</span>
        <el-switch
          :model-value="cfg.feverFlameEnabled"
          size="small"
          @update:model-value="patchConfig({ feverFlameEnabled: $event })"
        />
        <template v-if="cfg.feverFlameEnabled || cfg.coupleFlame">
          <el-select
            :model-value="cfg.feverFlameConfig.preset"
            size="small"
            style="width: 84px"
            @update:model-value="onFeverFlamePresetSelect(String($event))"
          >
            <el-option
              v-for="preset in FLAME_PRESETS"
              :key="preset.id"
              :label="preset.label"
              :value="preset.id"
            />
            <el-option
              v-if="cfg.feverFlameConfig.preset === 'custom'"
              label="自定义"
              value="custom"
              disabled
            />
          </el-select>
          <el-button
            size="small"
            plain
            @click="showFlameEditor = !showFlameEditor"
          >{{ showFlameEditor ? "收起调参" : "火焰调参" }}</el-button>
        </template>
      </div>
      <div v-if="(cfg.feverFlameEnabled || cfg.coupleFlame) && showFlameEditor" class="gb-flame-editor-box">
        <div class="gb-flame-tip">充能联动与狂热火焰共用此调参；可点下方「+25% 测试」或「立即狂热」实时微调</div>
        <FlameEditorPanel
          :config="cfg.feverFlameConfig"
          :opacity="cfg.feverFlameOpacity"
          @update:config="onFeverFlameConfigUpdate"
          @update:opacity="patchConfig({ feverFlameOpacity: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">狂热舞蹈</span>
        <el-select
          :model-value="cfg.feverDanceId"
          size="small"
          clearable
          placeholder="优先首支舞（狂热期自动轮播）"
          style="width: 168px"
          @update:model-value="patchConfig({ feverDanceId: $event ?? '' })"
        >
          <el-option
            v-for="dance in danceOptions"
            :key="dance.id"
            :label="dance.name"
            :value="dance.id"
          />
        </el-select>
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">火焰联动</span>
        <el-switch
          :model-value="cfg.coupleFlame"
          size="small"
          @update:model-value="patchConfig({ coupleFlame: $event })"
        />
        <span class="decor-label decor-label-inline">满格热舞</span>
        <el-switch
          :model-value="cfg.autoPlayDance"
          size="small"
          @update:model-value="patchConfig({ autoPlayDance: $event })"
        />
      </div>
    </template>

    <template v-else>
      <div class="decor-prop-row">
        <span class="decor-label">初始(秒)</span>
        <el-input-number
          :model-value="cfg.countdownInitialSec"
          :min="15"
          :max="3600"
          size="small"
          @update:model-value="patchConfig({ countdownInitialSec: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">上限(秒)</span>
        <el-input-number
          :model-value="cfg.countdownMaxSec"
          :min="30"
          :max="7200"
          size="small"
          @update:model-value="patchConfig({ countdownMaxSec: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">礼物续秒</span>
        <el-input-number
          :model-value="cfg.countdownAddPerGiftUnit"
          :min="0"
          :max="300"
          size="small"
          @update:model-value="patchConfig({ countdownAddPerGiftUnit: $event })"
        />
      </div>
    </template>

    <div class="decor-prop-row gb-test-actions">
      <el-button size="small" plain @click="goalBarManager.addManualProgress(0.25)">+25% 测试</el-button>
      <el-button
        v-if="cfg.mode === 'charge'"
        size="small"
        type="warning"
        plain
        @click="goalBarManager.triggerFeverNow()"
      >立即狂热</el-button>
      <el-button size="small" plain @click="goalBarManager.reset()">重置</el-button>
    </div>

    <div class="decor-prop-row gb-link-actions">
      <span class="decor-label">互动同步</span>
      <el-button size="small" plain @click="openBehaviorEditor('goal_reached')">充能达成规则</el-button>
      <el-button size="small" type="primary" plain @click="openAiGoalChoreographer">AI 编排充能演出</el-button>
    </div>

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

.gb-mini-label {
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
}

.gb-test-actions {
  gap: 6px;
}

.gb-flame-editor-box {
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--border, #dfe3ee);
  background: var(--bg-soft, #f7f8fc);
}

.gb-flame-tip {
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
  margin-bottom: 8px;
}
</style>
