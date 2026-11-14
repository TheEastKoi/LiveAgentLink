<script setup lang="ts">
import { computed, ref } from "vue";

import AppearancePanel from "./AppearancePanel.vue";
import type { GiftMapping } from "./feed";
import type { PluginAppearance } from "./registry";
import type { PluginPanelEmits, PluginPanelProps } from "./registry";
import { appearanceOf } from "./registry";

/**
 * 内置礼物图标预设：取抖音常见礼物，用 emoji 保证离线可用
 * （抖音官方礼物图走 p3-webcast CDN，桌面端无法直接取）。
 * 需要真实素材可就地点「上传图片」，压成 96px PNG 存进配置。
 */
const GIFT_ICONS = [
  { emoji: "❤️", name: "小心心" },
  { emoji: "🌹", name: "玫瑰" },
  { emoji: "🍺", name: "大啤酒" },
  { emoji: "🍭", name: "棒棒糖" },
  { emoji: "💐", name: "鲜花" },
  { emoji: "🎂", name: "蛋糕" },
  { emoji: "⭐", name: "星星" },
  { emoji: "👑", name: "皇冠" },
  { emoji: "💎", name: "钻石" },
  { emoji: "🚀", name: "火箭" },
  { emoji: "🎡", name: "嘉年华" },
  { emoji: "🏎️", name: "跑车" },
  { emoji: "🎈", name: "热气球" },
  { emoji: "🍉", name: "西瓜" },
  { emoji: "🐤", name: "小黄鸭" },
  { emoji: "🎆", name: "礼花" },
];

/** 礼物互动编排编辑器：礼物名 + 礼物图标 → 动作/表情 映射维护 + 外观 */
const props = defineProps<PluginPanelProps>();
const emit = defineEmits<PluginPanelEmits>();

const mappings = computed(() => [...((props.config.mappings ?? []) as GiftMapping[])]);

/** 当前展开图标面板的编排下标（-1 = 全部收起） */
const iconOpen = ref(-1);
const fileInput = ref<HTMLInputElement | null>(null);
let iconTarget = -1;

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
    <div class="plugin-appr-title">礼物 → 动作 / 表情 编排</div>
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
          :width="244"
          @update:visible="(visible: boolean) => (iconOpen = visible ? index : -1)"
        >
          <template #reference>
            <button type="button" class="pg-icon" title="礼物图标" @click="toggleIcons(index)">
              <img v-if="iconOf(mapping).startsWith('data:')" :src="iconOf(mapping)" alt="礼物图标" />
              <span v-else-if="iconOf(mapping)" class="pg-icon-emoji">{{ iconOf(mapping) }}</span>
              <span v-else class="pg-icon-emoji pg-icon-empty">🎁</span>
            </button>
          </template>
          <div class="pg-icon-grid">
            <button
              v-for="item in GIFT_ICONS"
              :key="item.name"
              type="button"
              class="pg-icon-cell"
              :class="{ 'is-active': iconOf(mapping) === item.emoji }"
              :title="item.name"
              @click="chooseIcon(index, item.emoji, item.name)"
            >
              {{ item.emoji }}
            </button>
          </div>
          <div class="pg-icon-actions">
            <button type="button" class="pg-upload" @click="pickIcon(index)">上传图片</button>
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
  opacity: 0.5;
}

.pg-icon-grid {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 4px;
}

.pg-icon-cell {
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: #f7f8fd;
  cursor: pointer;
  font-size: 15px;
  line-height: 1;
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
