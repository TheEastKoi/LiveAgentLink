<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from "vue";

import UiIcon from "../../components/UiIcon.vue";
import AppearancePanel from "./AppearancePanel.vue";
import {
  douyinGiftStore,
  ensureGiftCatalog,
  getGiftCatalogItems,
  tiktokGiftStore,
} from "./douyinGifts";
import { mainFeed, pluginFeedKey, type GiftMapping, type LivePlatform } from "./feed";
import { normalizeGiftMenuConfig } from "./giftMenu";
import type { PluginAppearance, PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

/** 礼物互动编排编辑器：礼物名 + 平台官方礼物图标 → 动作/表情 映射维护 + 外观 */
const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const feed = inject(pluginFeedKey, null);
const activePlatform = computed<LivePlatform>(() => feed?.platform ?? mainFeed.platform);
const catalogStore = computed(() =>
  activePlatform.value === "tiktok" ? tiktokGiftStore : douyinGiftStore,
);
const platformGiftLabel = computed(() =>
  activePlatform.value === "tiktok" ? "TikTok 官方礼物" : "抖音官方礼物",
);

const menuConfig = computed(() => normalizeGiftMenuConfig(props.config));
const mappings = computed(() => [...((props.config.mappings ?? []) as GiftMapping[])]);

function patchConfig(partial: Record<string, unknown>): void {
  commitConfig(partial);
}

function openBehaviorEditor(): void {
  window.dispatchEvent(new CustomEvent("open-behavior-editor", { detail: { kind: "gift" } }));
}

function openAiGiftChoreographer(): void {
  window.dispatchEvent(new CustomEvent("open-ai-choreographer", { detail: { categories: ["gift"] } }));
}

/** 当前展开图标面板的编排下标（-1 = 全部收起） */
const iconOpen = ref(-1);
const searchQuery = ref("");
const fileInput = ref<HTMLInputElement | null>(null);
let iconTarget = -1;

watch(
  activePlatform,
  (platform) => {
    void ensureGiftCatalog(platform);
  },
  { immediate: true },
);

onMounted(() => {
  void ensureGiftCatalog(activePlatform.value);
});

const filteredPlatformGifts = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const list = getGiftCatalogItems(activePlatform.value);
  if (!q) return list.slice(0, 60);
  return list.filter((g) => g.name.toLowerCase().includes(q)).slice(0, 60);
});

function isImageUrl(raw: string): boolean {
  return raw.startsWith("data:") || raw.startsWith("https://") || raw.startsWith("http://");
}

function commitConfig(patch: Record<string, unknown>): void {
  emit("update", { ...props.config, ...patch });
}

function commit(next: GiftMapping[]): void {
  commitConfig({ mappings: next });
}

function patchMapping(index: number, partial: Partial<GiftMapping>): void {
  const next = mappings.value.map((item, i) => (i === index ? { ...item, ...partial } : item));
  commit(next);
}

function addMapping(): void {
  commit([...mappings.value, { gift: "", actionType: "motion", action: "", icon: "", desc: "" }]);
}

function removeMapping(index: number): void {
  iconOpen.value = -1;
  commit(mappings.value.filter((_, i) => i !== index));
}

/** 动作类型切换时清空已选动作，避免动作名残留在表情列表里 */
function onTypeChange(index: number, actionType: string): void {
  patchMapping(index, { actionType: actionType === "expression" ? "expression" : "motion", action: "" });
}

function onAppearanceUpdate(appearance: PluginAppearance): void {
  emit("update", { ...props.config, appearance });
}

function iconOf(mapping: GiftMapping): string {
  return typeof mapping.icon === "string" ? mapping.icon : "";
}

function toggleIcons(index: number): void {
  iconOpen.value = iconOpen.value === index ? -1 : index;
  if (iconOpen.value >= 0) {
    void ensureGiftCatalog(activePlatform.value);
  }
}

function refreshCatalog(): void {
  void ensureGiftCatalog(activePlatform.value, true);
}

/**
 * 选图标：预设图标自带名称，顺手把礼物名与描述带上；
 * 已经填过的礼物名 / 描述不会被覆盖，清除图标时只动图标。
 */
function chooseIcon(index: number, icon: string, name = ""): void {
  if (!icon) {
    patchMapping(index, { icon: "" });
    iconOpen.value = -1;
    return;
  }
  const current = mappings.value[index];
  const gift = String(current?.gift ?? "").trim();
  const desc = String(current?.desc ?? "").trim();
  patchMapping(index, {
    icon,
    ...(gift || !name ? {} : { gift: name }),
    ...(desc ? {} : { desc: gift || name }),
  });
  iconOpen.value = -1;
}

function pickIcon(index: number): void {
  iconTarget = index;
  iconOpen.value = -1;
  fileInput.value?.click();
}

/** 上传图压到 96px 的 PNG dataURL，避免把大图塞进配置 JSON */
function readIcon(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("图片无法解析"));
      image.onload = () => {
        const maxEdge = 96;
        const ratio = Math.min(1, maxEdge / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * ratio));
        canvas.height = Math.max(1, Math.round(image.height * ratio));
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("canvas 不可用"));
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const index = iconTarget;
  iconTarget = -1;
  if (!file || index < 0) return;
  try {
    const dataUrl = await readIcon(file);
    const current = mappings.value[index];
    const gift = String(current?.gift ?? "").trim();
    const desc = String(current?.desc ?? "").trim();
    patchMapping(index, { icon: dataUrl, ...(desc || !gift ? {} : { desc: gift }) });
  } catch {
    /* 读取失败保持原图标 */
  }
}
</script>

<template>
  <div class="plugin-panel">
    <div class="pg-behavior-callout">
      <div class="pg-behavior-meta">
        <strong>礼物触发器编排</strong>
        <span>配置投掷、贴纸、火焰、舞蹈、音效、活体与插件联动</span>
      </div>
      <div class="pg-callout-actions">
        <el-button size="small" type="primary" @click="openAiGiftChoreographer">
          <UiIcon name="sparkles" :size="12" style="margin-right: 3px" />
          AI 智能编排
        </el-button>
        <el-button size="small" plain @click="openBehaviorEditor">
          去手动编排
        </el-button>
      </div>
    </div>

    <div class="decor-prop-row">
      <span class="decor-label">标题</span>
      <el-input
        :model-value="menuConfig.title"
        size="small"
        maxlength="24"
        style="width: 140px"
        @update:model-value="patchConfig({ title: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">展示条数</span>
      <el-input-number
        :model-value="menuConfig.maxItems"
        :min="3"
        :max="12"
        size="small"
        @update:model-value="patchConfig({ maxItems: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">同步触发器</span>
      <el-switch
        :model-value="menuConfig.showTriggers"
        size="small"
        @update:model-value="patchConfig({ showTriggers: $event })"
      />
      <span class="decor-label decor-label-inline">紧凑行距</span>
      <el-switch
        :model-value="menuConfig.compact"
        size="small"
        @update:model-value="patchConfig({ compact: $event })"
      />
    </div>
    <div v-if="menuConfig.showTriggers" class="decor-prop-row">
      <span class="decor-label">含弹幕/关注</span>
      <el-switch
        :model-value="menuConfig.showKeywords"
        size="small"
        @update:model-value="patchConfig({ showKeywords: $event })"
      />
    </div>

    <div class="plugin-appr-title pg-section-title">快捷礼物 → 动作 / 表情（追加编排）</div>
    <div class="pg-name-switch">
      <el-checkbox
        :model-value="props.config.showName !== false"
        size="small"
        @update:model-value="(value: boolean) => commitConfig({ showName: value })"
      >
        描述为空时显示礼物名称
      </el-checkbox>
    </div>
    <div v-for="(mapping, index) in mappings" :key="index" class="pg-map">
      <div class="decor-prop-row">
        <el-popover
          :visible="iconOpen === index"
          placement="bottom-start"
          :width="278"
          @update:visible="(visible: boolean) => (iconOpen = visible ? index : -1)"
        >
          <template #reference>
            <button type="button" class="pg-icon" :title="`选择${platformGiftLabel}图标`" @click="toggleIcons(index)">
              <img
                v-if="isImageUrl(iconOf(mapping))"
                :src="iconOf(mapping)"
                referrerpolicy="no-referrer"
                alt="礼物图标"
              />
              <span v-else-if="iconOf(mapping)" class="pg-icon-emoji">{{ iconOf(mapping) }}</span>
              <UiIcon v-else name="gift" :size="14" class="pg-icon-empty" />
            </button>
          </template>
          <div class="pg-catalog-bar">
            <el-input
              v-model="searchQuery"
              size="small"
              clearable
              :placeholder="`搜索${platformGiftLabel}`"
            >
              <template #prefix>
                <UiIcon name="search" :size="12" />
              </template>
            </el-input>
            <button
              type="button"
              class="pg-refresh-btn"
              :disabled="catalogStore.loading"
              :title="`刷新${platformGiftLabel}列表`"
              @click="refreshCatalog"
            >
              <UiIcon name="refresh" :size="13" />
            </button>
          </div>
          <div v-if="catalogStore.loading && !filteredPlatformGifts.length" class="pg-catalog-tip">
            正在拉取{{ platformGiftLabel }}图标…
          </div>
          <div v-else-if="filteredPlatformGifts.length" class="pg-icon-grid">
            <button
              v-for="item in filteredPlatformGifts"
              :key="item.id"
              type="button"
              class="pg-icon-cell"
              :class="{ 'is-active': iconOf(mapping) === item.iconUrl }"
              :title="`${item.name}（${item.diamondCount} 钻）`"
              @click="chooseIcon(index, item.iconUrl, item.name)"
            >
              <img :src="item.iconUrl" :alt="item.name" referrerpolicy="no-referrer" loading="lazy" />
            </button>
          </div>
          <div v-else class="pg-catalog-tip">
            {{ catalogStore.error ? `拉取失败：${catalogStore.error}` : "未找到匹配的官方礼物，可下方上传本地图片" }}
          </div>
          <div class="pg-icon-actions">
            <button type="button" class="pg-upload" @click="pickIcon(index)">
              <UiIcon name="upload" :size="11" style="margin-right: 4px" />
              上传图片
            </button>
            <el-button size="small" text type="danger" @click="chooseIcon(index, '')">清除</el-button>
          </div>
        </el-popover>
        <el-input
          :model-value="mapping.gift"
          size="small"
          placeholder="礼物名（如：小心心）"
          @update:model-value="patchMapping(index, { gift: $event })"
        />
      </div>
      <div class="decor-prop-row">
        <el-input
          :model-value="mapping.desc ?? ''"
          size="small"
          placeholder="描述（图标后显示的文字，留空用礼物名）"
          @update:model-value="patchMapping(index, { desc: $event })"
        />
        <el-button size="small" text type="danger" style="flex: none" @click="removeMapping(index)">删</el-button>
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
      </div>
    </div>
    <el-button size="small" class="pg-add" @click="addMapping">＋ 添加编排</el-button>
    <input ref="fileInput" type="file" accept="image/*" hidden @change="onFileChange" />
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

.pg-name-switch {
  margin: -2px 0 2px;
}

.pg-behavior-callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid #d9e0fa;
  background: #f3f6ff;
}

.pg-behavior-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pg-behavior-meta strong {
  font-size: 12px;
  color: #2b3550;
}

.pg-behavior-meta span {
  font-size: 11px;
  color: #6b7280;
}

.pg-callout-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pg-section-title {
  margin-top: 6px;
  padding-top: 6px;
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

.pg-icon {
  display: inline-flex;
  width: 28px;
  height: 28px;
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--border, #dfe3ee);
  border-radius: 8px;
  background: #f7f8fd;
  cursor: pointer;
}

.pg-icon:hover {
  border-color: #b9c3f5;
  background: #eef0fd;
}

.pg-icon img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.pg-icon-emoji {
  font-size: 15px;
  line-height: 1;
}

.pg-icon-empty {
  color: #8790a5;
  opacity: 0.7;
}

.pg-catalog-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.pg-refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex: none;
  border: 1px solid #dfe4f0;
  border-radius: 6px;
  background: #f7f8fc;
  color: #52607b;
  cursor: pointer;
}

.pg-refresh-btn:hover {
  border-color: #b9c3f5;
  color: #4a5fc4;
}

.pg-catalog-tip {
  padding: 12px 4px;
  text-align: center;
  color: #8790a5;
  font-size: 11px;
}

.pg-icon-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 5px;
  max-height: 186px;
  overflow-y: auto;
  padding-right: 2px;
}

.pg-icon-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 3px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: #f7f8fd;
  cursor: pointer;
}

.pg-icon-cell img {
  width: 26px;
  height: 26px;
  object-fit: contain;
}

.pg-icon-cell:hover {
  border-color: #b9c3f5;
  background: #eef0fd;
}

.pg-icon-cell.is-active {
  border-color: var(--brand, #5b6ee8);
  background: #e2e6fc;
}

.pg-icon-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.pg-upload {
  padding: 3px 10px;
  border: 1px dashed #b9c3f5;
  border-radius: 6px;
  background: #eef0fd;
  color: #4a56b8;
  cursor: pointer;
  font-size: 10px;
  transition: all 150ms ease;
}

.pg-upload:hover {
  border-color: var(--brand, #5b6ee8);
  background: #e2e6fc;
  color: #3a47a8;
}

.pg-add {
  align-self: flex-start;
}
</style>
