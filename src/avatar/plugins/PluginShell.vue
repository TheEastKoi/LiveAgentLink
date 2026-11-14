<script setup lang="ts">
import { computed } from "vue";

import type { PluginAppearance } from "./registry";
import {
  backdropStyle,
  bgImageTop,
  contentStyle,
  frameClipStyle,
  frameImageStyle,
  frameStyle,
  innerRadius,
} from "./registry";

/**
 * 插件外壳：所有插件画布组件的统一容器——
 *   背景层（实色/渐变/透明 + 背景图[默认图层]，最底）
 *   内容层（slot 插槽，字体/内边距）
 *   背景图置顶层（可选：背景图叠到内容之上）
 *   边框层（装在外扩裁剪框里：实色/渐变环 或 图片等比例放大[只画在边框带]，最顶）
 * 插件组件只管内容，外观渲染全部交给外壳。
 */
const props = withDefaults(
  defineProps<{
    appearance: PluginAppearance;
    /** 字号基准：字号的窗口高度倍数，各插件按内容密度给值 */
    fontScale?: number;
  }>(),
  { fontScale: 2.4 },
);

const backdrop = computed(() => backdropStyle(props.appearance));
const content = computed(() => contentStyle(props.appearance, props.fontScale));
const frameClip = computed(() => frameClipStyle(props.appearance));
const frameImg = computed(() => frameImageStyle(props.appearance));
const frame = computed(() => frameStyle(props.appearance));
/** 背景图置顶层（内容之上、边框之下）；null = 不渲染该层 */
const bgImgTop = computed(() => bgImageTop(props.appearance));
const bgImgTopStyle = computed<Record<string, string>>(() => ({
  borderRadius: `${innerRadius(props.appearance)}px`,
  ...(bgImgTop.value ? { backgroundImage: `url("${bgImgTop.value}")` } : {}),
}));
</script>

<template>
  <div class="plugin-shell">
    <div class="ps-backdrop" :style="backdrop" />
    <div class="ps-content" :style="content">
      <slot />
    </div>
    <!-- 背景图置顶层：内容之上、边框之下（外观里把背景图图层选为「内容上」时出现） -->
    <div v-if="bgImgTop" class="ps-bgimg" :style="bgImgTopStyle" />
    <!-- 边框层：裁剪框向外扩充 borderWidth，圆角与插件同心；内部二选一 -->
    <div v-if="frameClip" class="ps-frame-clip" :style="frameClip">
      <div v-if="frameImg" class="ps-frame-img" :style="frameImg" />
      <div v-else class="ps-frame" :style="frame" />
    </div>
  </div>
</template>

<style scoped>
.plugin-shell {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.ps-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.ps-content {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* 背景图置顶层：铺满内容区，压在内容上、边框下 */
.ps-bgimg {
  position: absolute;
  inset: 0;
  z-index: 2;
  background-size: 100% 100%;
  background-position: center;
  background-repeat: no-repeat;
}

/* 边框裁剪框：inline style 负 inset 向外扩充，圆角裁剪掉边框图的方角 */
.ps-frame-clip {
  position: absolute;
  z-index: 3;
  overflow: hidden;
  pointer-events: none;
}

/* 图片边框层：整图等比例放大，mask 只留边框带（不盖背景图与内容） */
.ps-frame-img {
  position: absolute;
  inset: 0;
}

/* 实色/渐变边框层 */
.ps-frame {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
}
</style>
