<script setup lang="ts">
import { computed, ref } from "vue";

import { TEXT_FONTS } from "../fonts";
import type { PluginAppearance } from "./registry";
import { defaultAppearance } from "./registry";

/**
 * 插件外观编辑器（复杂换肤）。
 * 背景：实色 / 渐变 / 透明 + 可选背景图；
 * 边框：无 / 实色 / 渐变 / 图片，边框带向外扩充（不压缩内容区），线宽控制厚度；
 * 字体：族 / 颜色 / 字号 / 加粗。修改通过 update 事件整体发回。
 */
const props = defineProps<{
  appearance: PluginAppearance;
}>();

const emit = defineEmits<{
  (event: "update", appearance: PluginAppearance): void;
}>();

const fontGroups = computed(() => {
  const groups: { label: string; items: typeof TEXT_FONTS }[] = [];
  for (const font of TEXT_FONTS) {
    let group = groups.find((item) => item.label === font.group);
    if (!group) {
      group = { label: font.group, items: [] };
      groups.push(group);
    }
    group.items.push(font);
  }
  return groups;
});

function patch(partial: Partial<PluginAppearance>): void {
  emit("update", { ...defaultAppearance(), ...props.appearance, ...partial });
}

/* ---------- 背景图 / 边框图上传：压缩为 dataURL 随配置持久化 ---------- */

type ImageKey = "bgImage" | "borderImage";

const bgFileInput = ref<HTMLInputElement>();
const frameFileInput = ref<HTMLInputElement>();

/** 读取并压缩图片为 dataURL：PNG/WEBP/GIF 保留透明通道，其余转 JPEG */
function readImageDataUrl(file: File, maxEdge = 1200): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(image.width, image.height, 1));
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建绘图上下文");
        ctx.drawImage(image, 0, 0, width, height);
        const keepAlpha = /png|gif|webp/i.test(file.type);
        resolve(canvas.toDataURL(keepAlpha ? "image/png" : "image/jpeg", 0.88));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("图片解析失败"));
    };
    image.src = objectUrl;
  });
}

function pickImage(key: ImageKey): void {
  (key === "bgImage" ? bgFileInput : frameFileInput).value?.click();
}

async function onImageFileChange(event: Event, key: ImageKey): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const dataUrl = await readImageDataUrl(file);
    const partial: Partial<PluginAppearance> = { [key]: dataUrl };
    // 边框图画在「边框带」里，线宽为 0 时自动给一个默认框厚（样式切到图片模式）
    if (key === "borderImage") {
      if (props.appearance.borderWidth === 0) partial.borderWidth = 14;
      if (props.appearance.borderType === "none") partial.borderType = "image";
    }
    patch(partial);
  } catch {
    // 解析失败时保持原图不变
  }
}
</script>

<template>
  <div class="plugin-appearance">
    <div class="plugin-appr-title">背景</div>
    <div class="decor-prop-row">
      <span class="decor-label">填充</span>
      <el-radio-group
        :model-value="appearance.bgType"
        size="small"
        @update:model-value="patch({ bgType: $event })"
      >
        <el-radio-button value="solid">实色</el-radio-button>
        <el-radio-button value="gradient">渐变</el-radio-button>
        <el-radio-button value="none">透明</el-radio-button>
      </el-radio-group>
    </div>
    <template v-if="appearance.bgType !== 'none'">
      <div class="decor-prop-row">
        <el-color-picker
          :model-value="appearance.bgColor"
          size="small"
          @update:model-value="patch({ bgColor: $event })"
        />
        <template v-if="appearance.bgType === 'gradient'">
          <el-color-picker
            :model-value="appearance.bgColor2"
            size="small"
            @update:model-value="patch({ bgColor2: $event })"
          />
          <span class="decor-label decor-label-inline">角度</span>
          <el-slider
            :model-value="appearance.bgGradientAngle"
            size="small"
            :min="0"
            :max="360"
            @update:model-value="patch({ bgGradientAngle: $event })"
          />
          <el-input-number
            :model-value="appearance.bgGradientAngle"
            size="small"
            :min="0"
            :max="360"
            :controls="false"
            @update:model-value="patch({ bgGradientAngle: $event })"
          />
        </template>
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">透明度</span>
        <el-slider
          :model-value="appearance.bgOpacity"
          size="small"
          :min="0"
          :max="100"
          @update:model-value="patch({ bgOpacity: $event })"
        />
        <el-input-number
          :model-value="appearance.bgOpacity"
          size="small"
          :min="0"
          :max="100"
          :controls="false"
          @update:model-value="patch({ bgOpacity: $event })"
        />
      </div>
    </template>
    <!-- 背景图：叠在填充色之上，铺满内容区 -->
    <div class="decor-prop-row">
      <span class="decor-label">背景图</span>
      <img v-if="appearance.bgImage" class="appr-thumb" :src="appearance.bgImage" alt="背景图" />
      <button type="button" class="appr-img-btn" @click="pickImage('bgImage')">
        {{ appearance.bgImage ? "更换" : "上传" }}
      </button>
      <el-button
        v-if="appearance.bgImage"
        size="small"
        text
        type="danger"
        @click="patch({ bgImage: '' })"
      >
        清除
      </el-button>
      <input
        ref="bgFileInput"
        type="file"
        accept="image/*"
        hidden
        @change="onImageFileChange($event, 'bgImage')"
      />
    </div>
    <!-- 背景图图层：底色之上（默认）或内容之上（可作内容遮罩，始终压在边框下） -->
    <div v-if="appearance.bgImage" class="decor-prop-row">
      <span class="decor-label">图层</span>
      <el-radio-group
        :model-value="appearance.bgImageLayer"
        size="small"
        @update:model-value="patch({ bgImageLayer: $event })"
      >
        <el-radio-button value="bottom">底色上</el-radio-button>
        <el-radio-button value="top">内容上</el-radio-button>
      </el-radio-group>
    </div>

    <div class="plugin-appr-title">边框（向外扩充，不压缩内容区）</div>
    <div class="decor-prop-row">
      <span class="decor-label">样式</span>
      <el-radio-group
        :model-value="appearance.borderType"
        size="small"
        @update:model-value="patch({ borderType: $event })"
      >
        <el-radio-button value="none">无</el-radio-button>
        <el-radio-button value="solid">实色</el-radio-button>
        <el-radio-button value="gradient">渐变</el-radio-button>
        <el-radio-button value="image">图片</el-radio-button>
      </el-radio-group>
    </div>
    <template v-if="appearance.borderType !== 'none'">
      <div class="decor-prop-row">
        <span class="decor-label">颜色</span>
        <el-color-picker
          :model-value="appearance.borderColor"
          size="small"
          @update:model-value="patch({ borderColor: $event })"
        />
        <template v-if="appearance.borderType === 'gradient'">
          <el-color-picker
            :model-value="appearance.borderColor2"
            size="small"
            @update:model-value="patch({ borderColor2: $event })"
          />
          <span class="decor-label decor-label-inline">角度</span>
          <el-slider
            :model-value="appearance.borderGradientAngle"
            size="small"
            :min="0"
            :max="360"
            @update:model-value="patch({ borderGradientAngle: $event })"
          />
          <el-input-number
            :model-value="appearance.borderGradientAngle"
            size="small"
            :min="0"
            :max="360"
            :controls="false"
            @update:model-value="patch({ borderGradientAngle: $event })"
          />
        </template>
      </div>
      <!-- 边框图：仅图片模式 -->
      <div v-if="appearance.borderType === 'image'" class="decor-prop-row">
        <span class="decor-label">边框图</span>
        <img
          v-if="appearance.borderImage"
          class="appr-thumb"
          :src="appearance.borderImage"
          alt="边框图"
        />
        <button type="button" class="appr-img-btn" @click="pickImage('borderImage')">
          {{ appearance.borderImage ? "更换" : "上传" }}
        </button>
        <el-button
          v-if="appearance.borderImage"
          size="small"
          text
          type="danger"
          @click="patch({ borderImage: '' })"
        >
          清除
        </el-button>
        <input
          ref="frameFileInput"
          type="file"
          accept="image/*"
          hidden
          @change="onImageFileChange($event, 'borderImage')"
        />
      </div>
      <div class="decor-prop-row">
        <span class="decor-label">边框区域</span>
        <el-slider
          :model-value="appearance.borderWidth"
          size="small"
          :min="0"
          :max="40"
          @update:model-value="patch({ borderWidth: $event })"
        />
        <el-input-number
          :model-value="appearance.borderWidth"
          size="small"
          :min="0"
          :max="40"
          :controls="false"
          @update:model-value="patch({ borderWidth: $event })"
        />
      </div>
      <div v-if="appearance.borderType !== 'image'" class="decor-prop-row">
        <span class="decor-label">圆角</span>
        <el-slider
          :model-value="appearance.borderRadius"
          size="small"
          :min="0"
          :max="60"
          @update:model-value="patch({ borderRadius: $event })"
        />
        <el-input-number
          :model-value="appearance.borderRadius"
          size="small"
          :min="0"
          :max="60"
          :controls="false"
          @update:model-value="patch({ borderRadius: $event })"
        />
      </div>
    </template>

    <div class="plugin-appr-title">内容与字体</div>
    <div class="decor-prop-row">
      <span class="decor-label">内边距</span>
      <el-slider
        :model-value="appearance.padding"
        size="small"
        :min="0"
        :max="40"
        @update:model-value="patch({ padding: $event })"
      />
      <el-input-number
        :model-value="appearance.padding"
        size="small"
        :min="0"
        :max="40"
        :controls="false"
        @update:model-value="patch({ padding: $event })"
      />
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">字体</span>
      <el-select
        :model-value="appearance.fontFamily"
        size="small"
        clearable
        placeholder="默认字体"
        style="flex: 1"
        @update:model-value="patch({ fontFamily: $event ?? '' })"
      >
        <el-option-group v-for="group in fontGroups" :key="group.label" :label="group.label">
          <el-option
            v-for="font in group.items"
            :key="font.value"
            :label="font.label"
            :value="font.value"
          />
        </el-option-group>
      </el-select>
    </div>
    <div class="decor-prop-row">
      <span class="decor-label">字色</span>
      <el-color-picker
        :model-value="appearance.fontColor"
        size="small"
        @update:model-value="patch({ fontColor: $event })"
      />
      <span class="decor-label decor-label-inline">字号</span>
      <el-slider
        :model-value="appearance.fontSize"
        size="small"
        :min="0.5"
        :max="3"
        :step="0.1"
        @update:model-value="patch({ fontSize: $event })"
      />
      <el-input-number
        :model-value="appearance.fontSize"
        size="small"
        :min="0.5"
        :max="3"
        :step="0.1"
        :controls="false"
        @update:model-value="patch({ fontSize: $event })"
      />
      <el-switch
        :model-value="appearance.bold"
        size="small"
        @update:model-value="patch({ bold: $event })"
      />
    </div>
  </div>
</template>

<style scoped>
.plugin-appearance {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border, #dfe3ee);
}

.plugin-appr-title {
  margin: 6px 0 2px;
  color: #8790a5;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 1px;
}

.appr-thumb {
  width: 36px;
  height: 24px;
  flex: none;
  border: 1px solid var(--border, #dfe3ee);
  border-radius: 4px;
  background: #f0f2f8;
  object-fit: cover;
}

.appr-img-btn {
  padding: 3px 10px;
  border: 1px dashed #b9c3f5;
  border-radius: 6px;
  background: #eef0fd;
  color: #4a56b8;
  cursor: pointer;
  font-size: 10px;
  transition: all 150ms ease;
}

.appr-img-btn:hover {
  border-color: var(--brand, #5b6ee8);
  background: #e2e6fc;
  color: #3a47a8;
}
</style>
