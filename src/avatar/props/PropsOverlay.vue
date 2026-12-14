<script setup lang="ts">
import { computed } from "vue";
import type { StageHeadAnchor } from "../physics/throwable";
import type { ActivePropRenderItem } from "./controller";
import AnimePropArt from "./AnimePropArt.vue";

const props = defineProps<{
  anchor: StageHeadAnchor;
  headPose: { yaw: number; pitch: number; roll: number };
  items: ActivePropRenderItem[];
}>();

const headFollowOffset = computed(() => ({
  tx: props.headPose.yaw * props.anchor.headRadius * 0.24,
  ty: -props.headPose.pitch * props.anchor.headRadius * 0.2,
  rotDeg: props.headPose.roll * 14 + props.headPose.yaw * 5,
}));

function itemStyle(item: ActivePropRenderItem): Record<string, string | number> {
  const { headX, headY, headRadius, mouthX, mouthY, crownY } = props.anchor;
  const follow = headFollowOffset.value;
  let x = headX;
  let y = headY;
  let widthPx = headRadius * 1.1;
  let baseRot = follow.rotDeg;

  switch (item.slot) {
    case "crown":
      if (item.propId === "cat_ears") {
        x = headX + follow.tx;
        y = crownY + headRadius * 0.14 + follow.ty;
        widthPx = headRadius * 1.48;
      } else if (item.propId === "focused") {
        x = headX + follow.tx;
        y = headY - headRadius * 0.24 + follow.ty;
        widthPx = headRadius * 1.92;
      } else {
        x = headX + follow.tx;
        y = crownY - headRadius * 0.16 + follow.ty + Math.sin(item.progress * Math.PI * 10) * 2;
        widthPx = headRadius * 1.08;
        baseRot -= 4;
      }
      break;
    case "eyes":
      x = headX + follow.tx;
      y = headY + headRadius * 0.02 + follow.ty;
      widthPx = headRadius * 1.32;
      break;
    case "mouth":
      x = mouthX + follow.tx;
      y = mouthY - headRadius * 0.06 + follow.ty;
      widthPx = headRadius * 0.85;
      break;
    case "halo":
      x = headX + follow.tx;
      y = crownY - headRadius * 0.24 + follow.ty;
      widthPx = headRadius * 1.56;
      baseRot += Math.sin(item.progress * Math.PI * 6) * 10;
      break;
    case "bubble":
      if (item.propId === "hungry") {
        x = headX - headRadius * 1.22 + follow.tx * 0.45;
        y = headY - headRadius * 0.52 + follow.ty * 0.45;
        widthPx = headRadius * 1.24;
      } else {
        x = headX + headRadius * 1.16 + follow.tx * 0.45;
        y = headY - headRadius * 0.6 + follow.ty * 0.45;
        widthPx = headRadius * 1.18;
      }
      baseRot = Math.sin(item.progress * Math.PI * 2) * 5;
      break;
  }

  return {
    left: `${x.toFixed(1)}px`,
    top: `${y.toFixed(1)}px`,
    width: `${Math.max(28, Math.round(widthPx))}px`,
    opacity: item.opacity.toFixed(3),
    transform: `translate(-50%, -50%) rotate(${baseRot.toFixed(1)}deg) scale(${item.scale.toFixed(3)})`,
  };
}
</script>

<template>
  <div v-if="items.length" class="props-overlay">
    <div
      v-for="item in items"
      :key="item.id"
      class="prop-node"
      :class="`prop-slot-${item.slot}`"
      :style="itemStyle(item)"
    >
      <AnimePropArt :prop-id="item.propId" :progress="item.progress" />
    </div>
  </div>
</template>

<style scoped>
.props-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}

.prop-node {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  user-select: none;
  pointer-events: none;
  will-change: transform, opacity;
}
</style>
