<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../api";
import {
  buildRuleBasedBehaviorChoreography,
  parseAndValidateAiChoreography,
  parseAndValidateBehaviorChoreography,
  selectRepresentativeGifts,
  type ChoreographedBehaviorPlan,
  type GiftChoreographyResourceCatalog,
} from "../avatar/behaviors/aiChoreographer";
import {
  ALL_CHOREOGRAPHABLE_KINDS,
  BEHAVIOR_CATEGORY_PROFILES,
  resolveCategoryPlugins,
  resolveTriggerPlugins,
  summarizeTriggerCondition,
} from "../avatar/behaviors/pluginMapping";
import type { BehaviorTrigger, TriggerKind } from "../avatar/behaviors/types";
import type { AvatarDecoration } from "../avatar/link";
import {
  ensureGiftCatalog,
  getGiftCatalogItems,
  resolveGiftIconUrl,
} from "../avatar/plugins/douyinGifts";
import type { LivePlatform } from "../avatar/plugins/feed";
import { summarizeStep } from "../avatar/plugins/giftMenu";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  modelValue: boolean;
  initialCategories: TriggerKind[];
  platform: LivePlatform;
  resources: GiftChoreographyResourceCatalog;
  decorations: AvatarDecoration[];
  existingTriggers: BehaviorTrigger[];
  personaSummary?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  apply: [
    payload: {
      categories: TriggerKind[];
      triggers: BehaviorTrigger[];
      mode: "replace" | "append";
    },
  ];
  "preview-trigger": [trigger: BehaviorTrigger];
}>();

const FULL_HOUSE_STYLE_PRESETS = [
  "高互动统一风格（贴合主播人设、礼物分层、进场轻量不打扰、高潮火焰狂热）",
  "二次元甜宠日常（投喂贴贴为主、柔和字幕问候、定时困倦卖萌）",
  "搞笑整活综艺场（敲头砸番茄、弹幕玩梗接招、充能满格全员狂欢）",
  "蹦迪高燃舞台夜（连击升调音效、霓虹镜效、热舞与充能加速）",
];

const scopeMode = ref<"single" | "multi">("single");
const singleKind = ref<TriggerKind>("gift");
const multiKinds = ref<TriggerKind[]>([...ALL_CHOREOGRAPHABLE_KINDS]);
const counts = reactive<Record<TriggerKind, number>>({
  gift: BEHAVIOR_CATEGORY_PROFILES.gift.defaultCount,
  keyword: BEHAVIOR_CATEGORY_PROFILES.keyword.defaultCount,
  like_milestone: BEHAVIOR_CATEGORY_PROFILES.like_milestone.defaultCount,
  chat_surge: BEHAVIOR_CATEGORY_PROFILES.chat_surge.defaultCount,
  goal_reached: BEHAVIOR_CATEGORY_PROFILES.goal_reached.defaultCount,
  enter: BEHAVIOR_CATEGORY_PROFILES.enter.defaultCount,
  follow: BEHAVIOR_CATEGORY_PROFILES.follow.defaultCount,
  timer: BEHAVIOR_CATEGORY_PROFILES.timer.defaultCount,
});

const stylePrompt = ref(BEHAVIOR_CATEGORY_PROFILES.gift.stylePresets[0]);
const applyMode = ref<"replace" | "append">("replace");
const generatingAi = ref(false);
const plan = ref<ChoreographedBehaviorPlan | null>(null);
const checkedIds = ref<string[]>([]);
const aiError = ref("");

const activeCategories = computed<TriggerKind[]>(() => {
  if (scopeMode.value === "single") {
    return [singleKind.value];
  }
  const picked = ALL_CHOREOGRAPHABLE_KINDS.filter((k) => multiKinds.value.includes(k));
  return picked.length ? picked : ["gift"];
});

const stylePresets = computed(() =>
  scopeMode.value === "single"
    ? BEHAVIOR_CATEGORY_PROFILES[singleKind.value].stylePresets
    : FULL_HOUSE_STYLE_PRESETS,
);

const singleProfile = computed(() => BEHAVIOR_CATEGORY_PROFILES[singleKind.value]);

const singleCategoryPlugins = computed(() =>
  resolveCategoryPlugins(singleKind.value, props.decorations),
);

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    aiError.value = "";
    const init = props.initialCategories.filter((k) => ALL_CHOREOGRAPHABLE_KINDS.includes(k));
    if (init.length > 1) {
      scopeMode.value = "multi";
      multiKinds.value = [...init];
      stylePrompt.value = FULL_HOUSE_STYLE_PRESETS[0];
    } else {
      const target = init[0] ?? "gift";
      scopeMode.value = "single";
      singleKind.value = target;
      stylePrompt.value = BEHAVIOR_CATEGORY_PROFILES[target].stylePresets[0];
    }
    plan.value = null;
    checkedIds.value = [];
    void ensureGiftCatalog(props.platform);
  },
);

watch(scopeMode, (mode) => {
  const presets =
    mode === "single"
      ? BEHAVIOR_CATEGORY_PROFILES[singleKind.value].stylePresets
      : FULL_HOUSE_STYLE_PRESETS;
  if (!presets.includes(stylePrompt.value)) {
    stylePrompt.value = presets[0];
  }
});

watch(singleKind, (kind) => {
  if (scopeMode.value === "single") {
    stylePrompt.value = BEHAVIOR_CATEGORY_PROFILES[kind].stylePresets[0];
  }
});

const platformLabel = computed(() =>
  props.platform === "tiktok"
    ? "TikTok"
    : props.platform === "bilibili"
      ? "B站"
      : props.platform === "xiaohongshu"
        ? "小红书"
        : "抖音",
);

const hasPersonaSummary = computed(() => Boolean((props.personaSummary ?? "").trim()));

function setPlan(next: ChoreographedBehaviorPlan): void {
  plan.value = next;
  checkedIds.value = next.triggers.map((t) => t.id);
}

function toggleChecked(id: string): void {
  if (checkedIds.value.includes(id)) {
    checkedIds.value = checkedIds.value.filter((x) => x !== id);
  } else {
    checkedIds.value = [...checkedIds.value, id];
  }
}

function isChecked(id: string): boolean {
  return checkedIds.value.includes(id);
}

function toggleMultiKind(kind: TriggerKind): void {
  if (multiKinds.value.includes(kind)) {
    if (multiKinds.value.length <= 1) return;
    multiKinds.value = multiKinds.value.filter((k) => k !== kind);
  } else {
    multiKinds.value = [...multiKinds.value, kind];
  }
}

function selectRecommendedMulti(): void {
  multiKinds.value = ["gift", "keyword", "like_milestone", "goal_reached", "follow", "timer"];
}

function selectAllMulti(): void {
  multiKinds.value = [...ALL_CHOREOGRAPHABLE_KINDS];
}

const selectedCountsPayload = computed(() => {
  const map: Record<string, number> = {};
  for (const kind of activeCategories.value) {
    map[kind] = counts[kind];
  }
  return map;
});

const previewGroups = computed(() => {
  if (!plan.value) return [];
  const grouped = new Map<TriggerKind, BehaviorTrigger[]>();
  for (const trig of plan.value.triggers) {
    const list = grouped.get(trig.kind) ?? [];
    list.push(trig);
    grouped.set(trig.kind, list);
  }

  return Array.from(grouped.entries()).map(([kind, list]) => {
    const profile = BEHAVIOR_CATEGORY_PROFILES[kind];
    return {
      kind,
      label: profile.label,
      shortPluginLabel: profile.shortPluginLabel,
      categoryPlugins: resolveCategoryPlugins(kind, props.decorations),
      selectedCount: list.filter((t) => checkedIds.value.includes(t.id)).length,
      rows: list.map((trigger) => ({
        trigger,
        diamond: kind === "gift" ? plan.value?.diamondMap[trigger.id] ?? 1 : undefined,
        condition: summarizeTriggerCondition(trigger, props.platform, plan.value?.diamondMap[trigger.id]),
        iconUrl: kind === "gift" ? resolveGiftIconUrl(trigger.match, props.platform) : "",
        plugins: resolveTriggerPlugins(trigger, props.decorations),
        stepTags: trigger.steps.map((step) => summarizeStep(step)),
      })),
    };
  });
});

const selectedTriggers = computed(() => {
  if (!plan.value) return [];
  const set = new Set(checkedIds.value);
  return plan.value.triggers.filter((t) => set.has(t.id));
});

const syncSummaryPlugins = computed(() => {
  const map = new Map<string, { id: string; label: string; color: string; enabled: boolean }>();
  for (const trig of selectedTriggers.value) {
    for (const badge of resolveTriggerPlugins(trig, props.decorations)) {
      if (!map.has(badge.id)) {
        map.set(badge.id, {
          id: badge.id,
          label: badge.label,
          color: badge.color,
          enabled: badge.enabled,
        });
      }
    }
  }
  return Array.from(map.values());
});

function generateByRules(): void {
  aiError.value = "";
  const categories = activeCategories.value;
  const gifts = selectRepresentativeGifts(
    getGiftCatalogItems(props.platform),
    props.platform,
    counts.gift,
  );
  const generated = buildRuleBasedBehaviorChoreography({
    categories,
    gifts,
    catalog: props.resources,
    styleHint: stylePrompt.value,
    counts: selectedCountsPayload.value,
  });
  setPlan(generated);
  ElMessage.success(
    categories.length === 1
      ? `已按「${BEHAVIOR_CATEGORY_PROFILES[categories[0]].label}」规则生成 ${generated.triggers.length} 条效果`
      : `已按全场景规则生成 ${categories.length} 类共 ${generated.triggers.length} 条效果`,
  );
}

async function generateByAi(): Promise<void> {
  const categories = activeCategories.value;
  generatingAi.value = true;
  aiError.value = "";
  try {
    let compactGifts: { name: string; diamondCount: number }[] = [];
    if (categories.includes("gift")) {
      await ensureGiftCatalog(props.platform);
      const gifts = selectRepresentativeGifts(
        getGiftCatalogItems(props.platform),
        props.platform,
        counts.gift,
      );
      compactGifts = gifts.map((g) => ({
        name: g.name,
        diamondCount: g.diamondCount,
      }));
    }

    const existingSummary = props.existingTriggers
      .filter((t) => categories.includes(t.kind))
      .slice(0, 14)
      .map((t) => ({ kind: t.kind, label: t.label, match: t.match, steps: t.steps.map((s) => s.kind) }));

    let validated: ChoreographedBehaviorPlan;
    try {
      const raw = await api.generateBehaviorChoreographyAi({
        categories,
        prompt: stylePrompt.value,
        platform: props.platform,
        resourceCatalog: JSON.stringify(props.resources),
        giftCatalog: compactGifts.length ? JSON.stringify(compactGifts) : undefined,
        counts: selectedCountsPayload.value,
        currentTriggers: existingSummary.length ? JSON.stringify(existingSummary) : undefined,
        personaSummary: props.personaSummary?.trim() || undefined,
      });
      validated = parseAndValidateBehaviorChoreography(raw, props.resources, categories);
    } catch (innerErr) {
      const msg = String(innerErr);
      if (
        categories.length === 1 &&
        categories[0] === "gift" &&
        msg.includes("generate_behavior_choreography_ai") &&
        msg.includes("not found")
      ) {
        const legacyRaw = await api.generateGiftChoreographyAi({
          prompt: stylePrompt.value,
          platform: props.platform,
          resourceCatalog: JSON.stringify(props.resources),
          giftCatalog: JSON.stringify(compactGifts),
          tierCount: counts.gift,
          currentTriggers: existingSummary.length ? JSON.stringify(existingSummary) : undefined,
        });
        const legacyPlan = parseAndValidateAiChoreography(legacyRaw, props.resources);
        validated = { ...legacyPlan, categories: ["gift"] };
      } else {
        throw innerErr;
      }
    }

    if (compactGifts.length) {
      const priceByName = new Map(compactGifts.map((g) => [g.name.toLowerCase(), g.diamondCount]));
      for (const trig of validated.triggers) {
        if (trig.kind !== "gift") continue;
        const firstToken = trig.match.split(/[,，、]+/)[0]?.trim().toLowerCase() || "";
        const catalogPrice = priceByName.get(firstToken);
        if (catalogPrice !== undefined) {
          validated.diamondMap[trig.id] = catalogPrice;
        }
      }
    }

    setPlan(validated);
    if (validated.warnings.length) {
      ElMessage.warning(validated.warnings[0]);
    } else {
      ElMessage.success(`AI 已编排 ${validated.triggers.length} 条互动效果`);
    }
  } catch (error) {
    const msg = String(error);
    aiError.value =
      msg.includes("generate_behavior_choreography_ai") && msg.includes("not found")
        ? "当前运行的是旧版桌面客户端，暂未编入全场景 AI 编排命令；请关闭窗口重编 Debug 客户端，或先点击右侧「按场景规则秒生成」。"
        : msg;
  } finally {
    generatingAi.value = false;
  }
}

function confirmApply(): void {
  if (!selectedTriggers.value.length) return;
  const affectedCategories = Array.from(new Set(selectedTriggers.value.map((t) => t.kind)));
  emit("apply", {
    categories: applyMode.value === "replace" ? activeCategories.value : affectedCategories,
    triggers: selectedTriggers.value,
    mode: applyMode.value,
  });
  emit("update:modelValue", false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="AI 智能互动导演（全场景 · 插件联动）"
    width="780px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', Boolean($event))"
  >
    <div class="bc-wrap">
      <div class="bc-top-bar">
        <el-radio-group v-model="scopeMode" size="small">
          <el-radio-button value="single">单分类精细编排</el-radio-button>
          <el-radio-button value="multi">全场一键联动</el-radio-button>
        </el-radio-group>
        <div class="bc-resource-bar">
          <span class="bc-badge is-platform">平台：{{ platformLabel }}</span>
          <span v-if="hasPersonaSummary" class="bc-badge is-persona">已注入主播人设</span>
          <span class="bc-badge">音效 {{ resources.sfx.length }}</span>
          <span class="bc-badge">投掷 {{ resources.throwables.length }}</span>
          <span class="bc-badge">贴纸 {{ resources.props.length }}</span>
          <span class="bc-badge">舞蹈 {{ resources.dances.length }}</span>
          <span class="bc-badge">表情/动作 {{ resources.expressions.length + resources.motions.length }}</span>
          <span class="bc-badge">活体状态</span>
        </div>
      </div>

      <div v-if="scopeMode === 'single'" class="bc-single-box">
        <div class="bc-form-row">
          <label class="bc-field">
            <span>目标互动分类</span>
            <el-select v-model="singleKind" size="small" style="width: 170px">
              <el-option
                v-for="kind in ALL_CHOREOGRAPHABLE_KINDS"
                :key="kind"
                :value="kind"
                :label="`${BEHAVIOR_CATEGORY_PROFILES[kind].label}（${BEHAVIOR_CATEGORY_PROFILES[kind].shortPluginLabel}）`"
              />
            </el-select>
          </label>
          <label class="bc-field">
            <span>{{ singleProfile.countLabel }}</span>
            <el-input-number
              v-model="counts[singleKind]"
              :min="singleProfile.minCount"
              :max="singleProfile.maxCount"
              size="small"
            />
          </label>
          <div class="bc-plugin-sync-inline">
            <span class="bc-sync-label">服务插件：</span>
            <span
              v-for="badge in singleCategoryPlugins"
              :key="badge.id"
              class="bc-plugin-pill"
              :class="{ disabled: !badge.enabled }"
              :style="{ '--p-color': badge.color }"
            >
              {{ badge.enabled ? "●" : "○" }} {{ badge.label }}{{ badge.enabled ? "" : "（未开启）" }}
            </span>
          </div>
        </div>
        <p class="bc-sync-note">{{ singleProfile.syncNote }}</p>
      </div>

      <div v-else class="bc-multi-box">
        <div class="bc-multi-head">
          <span>勾选需要统筹编排的互动场景（AI 将统一风格并分配不撞车的音效与插件效果）</span>
          <div class="bc-multi-quick">
            <el-button link type="primary" size="small" @click="selectRecommendedMulti">推荐组合</el-button>
            <el-button link type="primary" size="small" @click="selectAllMulti">全选 8 类</el-button>
          </div>
        </div>
        <div class="bc-multi-grid">
          <div
            v-for="kind in ALL_CHOREOGRAPHABLE_KINDS"
            :key="kind"
            class="bc-cat-card"
            :class="{ selected: multiKinds.includes(kind) }"
            @click="toggleMultiKind(kind)"
          >
            <div class="bc-cat-card-top">
              <span class="bc-cat-check">{{ multiKinds.includes(kind) ? "✓" : "" }}</span>
              <strong>{{ BEHAVIOR_CATEGORY_PROFILES[kind].label }}</strong>
              <span class="bc-cat-count" @click.stop>
                <el-input-number
                  v-model="counts[kind]"
                  :min="BEHAVIOR_CATEGORY_PROFILES[kind].minCount"
                  :max="BEHAVIOR_CATEGORY_PROFILES[kind].maxCount"
                  size="small"
                  controls-position="right"
                  style="width: 68px"
                />
              </span>
            </div>
            <div class="bc-cat-plugin">服务：{{ BEHAVIOR_CATEGORY_PROFILES[kind].shortPluginLabel }}</div>
          </div>
        </div>
      </div>

      <div class="bc-style-input">
        <label class="bc-field bc-field-grow">
          <span>编排风格与要求</span>
          <el-input
            v-model="stylePrompt"
            size="small"
            maxlength="200"
            placeholder="描述直播间人设口吻与演出偏好"
          />
        </label>
      </div>

      <div class="bc-style-chips">
        <button
          v-for="preset in stylePresets"
          :key="preset"
          type="button"
          class="bc-chip"
          :class="{ active: stylePrompt === preset }"
          @click="stylePrompt = preset"
        >
          {{ preset.split("（")[0] }}
        </button>
      </div>

      <div class="bc-actions">
        <el-button type="primary" :loading="generatingAi" @click="generateByAi">
          <UiIcon name="sparkles" :size="13" style="margin-right: 4px" />
          {{ generatingAi ? "AI 导演编排中…" : "调用全局 AI 智能编排" }}
        </el-button>
        <el-button plain @click="generateByRules">按场景规则秒生成</el-button>
        <div class="bc-mode-switch">
          <span>应用方式：</span>
          <el-radio-group v-model="applyMode" size="small">
            <el-radio-button value="replace">替换所选分类</el-radio-button>
            <el-radio-button value="append">追加补充</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <el-alert v-if="aiError" type="warning" :closable="false" show-icon :title="aiError" />

      <div v-if="plan" class="bc-preview">
        <div class="bc-preview-head">
          <strong>{{ plan.summary }}</strong>
          <span>已选 {{ selectedTriggers.length }}/{{ plan.triggers.length }} 条</span>
        </div>
        <div v-if="syncSummaryPlugins.length" class="bc-sync-summary">
          <span>本方案将同步驱动插件：</span>
          <span
            v-for="p in syncSummaryPlugins"
            :key="p.id"
            class="bc-plugin-pill"
            :class="{ disabled: !p.enabled }"
            :style="{ '--p-color': p.color }"
          >
            {{ p.enabled ? "●" : "○" }} {{ p.label }}{{ p.enabled ? "" : "（需在舞台添加）" }}
          </span>
        </div>

        <div class="bc-preview-groups">
          <div v-for="group in previewGroups" :key="group.kind" class="bc-group">
            <div class="bc-group-head">
              <div class="bc-group-title">
                <strong>{{ group.label }}</strong>
                <span class="bc-group-meta">{{ group.selectedCount }}/{{ group.rows.length }} 条</span>
              </div>
              <div class="bc-group-plugins">
                <span
                  v-for="badge in group.categoryPlugins"
                  :key="badge.id"
                  class="bc-plugin-pill"
                  :class="{ disabled: !badge.enabled }"
                  :style="{ '--p-color': badge.color }"
                >
                  {{ badge.enabled ? "●" : "○" }} {{ badge.label }}
                </span>
              </div>
            </div>

            <div class="bc-preview-list">
              <div
                v-for="row in group.rows"
                :key="row.trigger.id"
                class="bc-row"
                :class="{ unchecked: !isChecked(row.trigger.id) }"
              >
                <input
                  type="checkbox"
                  class="bc-row-check"
                  :checked="isChecked(row.trigger.id)"
                  @change="toggleChecked(row.trigger.id)"
                />
                <img
                  v-if="row.iconUrl"
                  class="bc-gift-icon"
                  :src="row.iconUrl"
                  referrerpolicy="no-referrer"
                  alt=""
                />
                <span v-else class="bc-gift-fallback">
                  <UiIcon :name="group.kind === 'gift' ? 'gift' : 'sparkles'" :size="14" />
                </span>
                <div class="bc-row-main">
                  <div class="bc-row-title">
                    <strong>{{ row.trigger.label || row.trigger.match }}</strong>
                    <span class="bc-cond">{{ row.condition }}</span>
                    <span class="bc-meta">冷却 {{ row.trigger.cooldownSec }}s</span>
                    <span
                      v-for="badge in row.plugins"
                      :key="`${row.trigger.id}-${badge.id}`"
                      class="bc-mini-plugin"
                      :class="{ disabled: !badge.enabled }"
                      :style="{ '--p-color': badge.color }"
                    >
                      → {{ badge.label }}
                    </span>
                  </div>
                  <div class="bc-step-tags">
                    <span
                      v-for="(tag, idx) in row.stepTags"
                      :key="`${row.trigger.id}-${idx}`"
                      class="bc-step-tag"
                    >
                      {{ tag }}
                    </span>
                  </div>
                </div>
                <el-button
                  size="small"
                  plain
                  class="bc-test-btn"
                  @click="emit('preview-trigger', row.trigger)"
                >
                  试播
                </el-button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="bc-placeholder">
        选择上方「<strong>调用全局 AI 智能编排</strong>」（自动贴合主播人设与现有资源），或点击「<strong>按场景规则秒生成</strong>」，生成后可逐条勾选并在舞台「试播」预览，确认应用后仅更新对应分类并同步关联插件。
      </div>
    </div>

    <template #footer>
      <div class="bc-footer">
        <span class="bc-footer-hint">
          {{
            applyMode === "replace"
              ? `替换范围：${activeCategories.map((k) => BEHAVIOR_CATEGORY_PROFILES[k].label).join("、")}（不影响未选分类）`
              : "追加模式：保留现有触发器并补充勾选项"
          }}
        </span>
        <div>
          <el-button @click="emit('update:modelValue', false)">取消</el-button>
          <el-button type="primary" :disabled="!selectedTriggers.length" @click="confirmApply">
            应用 {{ selectedTriggers.length }} 条并同步插件
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.bc-wrap {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.bc-top-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bc-resource-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.bc-badge {
  padding: 2px 7px;
  border-radius: 999px;
  background: #f1f4fb;
  color: #4f5c78;
  font-size: 11px;
}

.bc-badge.is-platform {
  background: rgba(91, 91, 214, 0.12);
  color: #4a4acc;
  font-weight: 600;
}

.bc-badge.is-persona {
  background: #ecfdf5;
  color: #15803d;
  font-weight: 600;
}

.bc-single-box,
.bc-multi-box {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid #e5eaf5;
  background: #f9faff;
}

.bc-form-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px;
}

.bc-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #5b6b86;
}

.bc-field-grow {
  width: 100%;
}

.bc-plugin-sync-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 180px;
  padding-bottom: 3px;
}

.bc-sync-label {
  font-size: 11.5px;
  color: #6b768b;
}

.bc-sync-note {
  margin: 7px 0 0;
  font-size: 11.5px;
  color: #6b768b;
}

.bc-plugin-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--p-color, #4b4bd0);
  background: color-mix(in srgb, var(--p-color, #4b4bd0) 11%, #ffffff);
  border: 1px solid color-mix(in srgb, var(--p-color, #4b4bd0) 30%, transparent);
}

.bc-plugin-pill.disabled {
  color: #828ca0;
  background: #f3f5fa;
  border-style: dashed;
  border-color: #cbd3e3;
}

.bc-multi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #515e79;
  margin-bottom: 8px;
}

.bc-multi-quick {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.bc-multi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
}

.bc-cat-card {
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid #dfe5f2;
  background: #ffffff;
  cursor: pointer;
  transition: all 0.14s ease;
}

.bc-cat-card.selected {
  border-color: #5b5bd6;
  background: rgba(91, 91, 214, 0.06);
}

.bc-cat-card-top {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: #2f3b52;
}

.bc-cat-check {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1px solid #c5cde0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: #fff;
  background: #fff;
  flex-shrink: 0;
}

.bc-cat-card.selected .bc-cat-check {
  background: #5b5bd6;
  border-color: #5b5bd6;
}

.bc-cat-count {
  margin-left: auto;
}

.bc-cat-plugin {
  margin-top: 4px;
  font-size: 10.5px;
  color: #6b768b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bc-style-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bc-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid #e1e6f2;
  background: #fff;
  color: #556480;
  font-size: 11px;
  cursor: pointer;
}

.bc-chip.active {
  border-color: #5b5bd6;
  background: rgba(91, 91, 214, 0.1);
  color: #4b4bd0;
  font-weight: 600;
}

.bc-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bc-mode-switch {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #5b6b86;
}

.bc-preview {
  border: 1px solid #e7ebf5;
  border-radius: 10px;
  background: #fafbff;
  padding: 10px 12px;
}

.bc-preview-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 12px;
  color: #2f3b52;
}

.bc-preview-head span {
  color: #6f7c93;
}

.bc-sync-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  font-size: 11.5px;
  color: #5b6b86;
}

.bc-preview-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 290px;
  overflow-y: auto;
}

.bc-group {
  border: 1px solid #eaedf7;
  border-radius: 8px;
  background: #ffffff;
  padding: 8px;
}

.bc-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  padding-bottom: 5px;
  border-bottom: 1px dashed #eef1f8;
}

.bc-group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: #2f3b52;
}

.bc-group-meta {
  font-size: 11px;
  color: #7c879c;
}

.bc-group-plugins {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.bc-preview-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid #edf0f7;
  background: #fbfcff;
}

.bc-row.unchecked {
  opacity: 0.52;
}

.bc-row-check {
  cursor: pointer;
  flex-shrink: 0;
}

.bc-gift-icon,
.bc-gift-fallback {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  flex: none;
}

.bc-gift-icon {
  object-fit: contain;
  background: #f5f7fc;
}

.bc-gift-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #eef2ff;
  color: #5b5bd6;
}

.bc-row-main {
  flex: 1;
  min-width: 0;
}

.bc-row-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: #2c374c;
}

.bc-cond {
  padding: 0 5px;
  border-radius: 999px;
  background: #fff3db;
  color: #b56500;
  font-size: 10.5px;
  font-weight: 600;
}

.bc-meta {
  font-size: 10.5px;
  color: #8894aa;
}

.bc-mini-plugin {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--p-color, #4b4bd0);
}

.bc-mini-plugin.disabled {
  color: #8b95aa;
  font-weight: 500;
}

.bc-step-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 3px;
}

.bc-step-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: #eef2ff;
  color: #464fc8;
  font-size: 10.5px;
}

.bc-test-btn {
  flex-shrink: 0;
}

.bc-placeholder {
  padding: 20px 14px;
  border-radius: 10px;
  border: 1px dashed #d8dfef;
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: #7c879b;
}

.bc-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.bc-footer-hint {
  font-size: 11.5px;
  color: #6b768b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
