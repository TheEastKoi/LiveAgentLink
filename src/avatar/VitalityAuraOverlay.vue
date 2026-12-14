<script setup lang="ts">
import { computed } from "vue";
import type { DanceAnchorBox } from "./dance/types";
import { resolveVitalityVisual, type VitalityStatus } from "./vitality";

const props = defineProps<{
  status: VitalityStatus;
  anchor: DanceAnchorBox;
  intensity: number;
}>();

const active = computed(() => props.status !== "normal" && props.intensity > 0.01);
const theme = computed(() => resolveVitalityVisual(props.status));

const centerStyle = computed(() => {
  const safeH = Math.max(120, props.anchor.height);
  const cx = props.anchor.centerX;
  const cy = props.anchor.footY - safeH * 0.52;
  const radius = Math.max(90, safeH * 0.56);
  const t = theme.value;
  return {
    left: `${cx.toFixed(1)}px`,
    top: `${cy.toFixed(1)}px`,
    width: `${Math.round(radius * 2)}px`,
    height: `${Math.round(radius * 2)}px`,
    opacity: Math.min(1, Math.max(0.35, props.intensity)).toFixed(3),
    background: `radial-gradient(circle, ${t.auraInner} 0%, ${t.auraOuter} 48%, rgba(0, 0, 0, 0) 74%)`,
  };
});
</script>

<template>
  <div v-if="active" class="vit-aura-root" aria-hidden="true">
    <div class="vit-aura-glow" :style="centerStyle">
      <!-- 满格觉醒：金色星爆与圣光光环 -->
      <svg v-if="theme.motif === 'starburst'" viewBox="0 0 200 200" class="vit-motif-svg vit-spin-slow">
        <circle cx="100" cy="100" r="76" fill="none" :stroke="theme.accentRing" stroke-width="2" stroke-dasharray="10 8" />
        <g fill="#fef08a" opacity="0.88">
          <path d="M100 10 L103 24 L117 27 L103 30 L100 44 L97 30 L83 27 L97 24 Z" />
          <path d="M168 62 L170 70 L178 72 L170 74 L168 82 L166 74 L158 72 L166 70 Z" />
          <path d="M32 128 L34 136 L42 138 L34 140 L32 148 L30 140 L22 138 L30 136 Z" />
        </g>
      </svg>

      <!-- 犯困瞌睡：夜幕月牙与星尘 -->
      <svg v-else-if="theme.motif === 'moon'" viewBox="0 0 200 200" class="vit-motif-svg vit-pulse-soft">
        <path
          d="M48 36 A18 18 0 1 0 68 58 A14 14 0 1 1 48 36 Z"
          fill="#bfdbfe"
          opacity="0.72"
        />
        <circle cx="152" cy="48" r="2.8" fill="#dbeafe" opacity="0.8" />
        <circle cx="164" cy="72" r="2" fill="#93c5fd" opacity="0.75" />
        <circle cx="38" cy="132" r="2.4" fill="#dbeafe" opacity="0.7" />
      </svg>

      <!-- 元气亢奋：霓虹律动双环与星光 -->
      <svg v-else-if="theme.motif === 'neon'" viewBox="0 0 200 200" class="vit-motif-svg vit-pulse-fast">
        <circle cx="100" cy="100" r="72" fill="none" stroke="#f472b6" stroke-width="2.5" opacity="0.65" />
        <circle cx="100" cy="100" r="84" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-dasharray="14 10" opacity="0.6" />
      </svg>

      <!-- 害羞脸红：樱花粉雾光斑 -->
      <svg v-else-if="theme.motif === 'blush'" viewBox="0 0 200 200" class="vit-motif-svg vit-pulse-soft">
        <ellipse cx="64" cy="84" rx="22" ry="12" fill="rgba(251, 113, 133, 0.34)" />
        <ellipse cx="136" cy="84" rx="22" ry="12" fill="rgba(251, 113, 133, 0.34)" />
        <circle cx="44" cy="54" r="4" fill="#fda4af" opacity="0.75" />
        <circle cx="156" cy="58" r="3.5" fill="#fecdd3" opacity="0.8" />
      </svg>

      <!-- 委屈嘟嘴：绯红漫画低压气场 -->
      <svg v-else-if="theme.motif === 'storm'" viewBox="0 0 200 200" class="vit-motif-svg">
        <path d="M40 34 L34 62 M50 30 L44 64 M156 32 L150 62 M166 36 L160 66" stroke="#fb7185" stroke-width="2.6" stroke-linecap="round" opacity="0.68" />
        <circle cx="100" cy="100" r="76" fill="none" stroke="rgba(244, 63, 94, 0.42)" stroke-width="2.2" />
      </svg>

      <!-- 馋嘴求投喂：暖桃金食欲光斑 -->
      <svg v-else-if="theme.motif === 'bokeh_warm'" viewBox="0 0 200 200" class="vit-motif-svg vit-pulse-soft">
        <circle cx="44" cy="68" r="10" fill="rgba(253, 186, 116, 0.42)" />
        <circle cx="154" cy="62" r="12" fill="rgba(253, 224, 71, 0.38)" />
        <circle cx="52" cy="134" r="8" fill="rgba(251, 146, 60, 0.38)" />
        <circle cx="148" cy="128" r="9" fill="rgba(254, 215, 170, 0.4)" />
      </svg>

      <!-- 晕头转向：螺旋紫青同心催眠环 -->
      <svg v-else-if="theme.motif === 'swirl'" viewBox="0 0 200 200" class="vit-motif-svg vit-spin-med">
        <circle cx="100" cy="100" r="62" fill="none" stroke="#c084fc" stroke-width="2.4" stroke-dasharray="22 14" opacity="0.72" />
        <circle cx="100" cy="100" r="80" fill="none" stroke="#22d3ee" stroke-width="2.2" stroke-dasharray="16 18" opacity="0.66" />
      </svg>

      <!-- 慵懒治愈：落日暖琥珀光晕与微粒 -->
      <svg v-else-if="theme.motif === 'sunset'" viewBox="0 0 200 200" class="vit-motif-svg vit-pulse-soft">
        <circle cx="100" cy="96" r="74" fill="none" stroke="rgba(251, 191, 36, 0.42)" stroke-width="2" />
        <circle cx="42" cy="112" r="4.5" fill="#fde68a" opacity="0.7" />
        <circle cx="158" cy="86" r="5.5" fill="#fed7aa" opacity="0.7" />
        <circle cx="144" cy="138" r="3.8" fill="#fef3c7" opacity="0.75" />
      </svg>

      <!-- 得意臭屁：舞台金色聚光灯束 -->
      <svg v-else-if="theme.motif === 'spotlight'" viewBox="0 0 200 200" class="vit-motif-svg">
        <polygon points="82,4 118,4 166,196 34,196" fill="rgba(254, 240, 138, 0.18)" />
        <path d="M44 52 L47 60 L55 63 L47 66 L44 74 L41 66 L33 63 L41 60 Z" fill="#fef08a" opacity="0.88" />
        <path d="M156 58 L159 66 L167 69 L159 72 L156 80 L153 72 L145 69 L153 66 Z" fill="#fde047" opacity="0.88" />
      </svg>

      <!-- 专注倾听：赛博青蓝扫描聚焦环 -->
      <svg v-else-if="theme.motif === 'reticle'" viewBox="0 0 200 200" class="vit-motif-svg vit-spin-slow">
        <circle cx="100" cy="100" r="74" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-dasharray="30 12 8 12" opacity="0.74" />
        <circle cx="100" cy="100" r="86" fill="none" stroke="#60a5fa" stroke-width="1.4" stroke-dasharray="6 10" opacity="0.6" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.vit-aura-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
  overflow: hidden;
}

.vit-aura-glow {
  position: absolute;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  pointer-events: none;
  transition: opacity 280ms ease;
}

.vit-motif-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.vit-spin-slow {
  animation: vit-aura-spin 16s linear infinite;
}

.vit-spin-med {
  animation: vit-aura-spin 4.8s linear infinite;
}

.vit-pulse-soft {
  animation: vit-aura-pulse 3.2s ease-in-out infinite;
}

.vit-pulse-fast {
  animation: vit-aura-pulse 0.85s ease-in-out infinite;
}

@keyframes vit-aura-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@keyframes vit-aura-pulse {
  0%, 100% {
    transform: scale(0.96);
    opacity: 0.78;
  }
  50% {
    transform: scale(1.04);
    opacity: 1;
  }
}
</style>
