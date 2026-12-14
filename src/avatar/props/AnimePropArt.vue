<script setup lang="ts">
import { useId } from "vue";
import type { PropPresetId } from "./types";

defineProps<{
  propId: PropPresetId;
  progress?: number;
}>();

const uid = useId();
const gid = (name: string): string => `${uid}-${name}`;
</script>

<template>
  <span class="anime-prop" :class="`anime-prop-${propId}`">
    <!-- 尊贵皇冠：精致日系公主小皇冠 + 珍珠镶边 + 宝石星芒 -->
    <svg v-if="propId === 'crown'" viewBox="0 0 120 76" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('crown-gold')" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stop-color="#fff8d6" />
          <stop offset="48%" stop-color="#ffd56b" />
          <stop offset="100%" stop-color="#eda03b" />
        </linearGradient>
        <linearGradient :id="gid('crown-rim')" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#ffefc2" />
          <stop offset="50%" stop-color="#fffdf2" />
          <stop offset="100%" stop-color="#ffd676" />
        </linearGradient>
        <linearGradient :id="gid('gem-blue')" x1="20%" y1="0%" x2="80%" y2="100%">
          <stop offset="0%" stop-color="#b5f0ff" />
          <stop offset="55%" stop-color="#5698ff" />
          <stop offset="100%" stop-color="#3757c9" />
        </linearGradient>
        <linearGradient :id="gid('gem-pink')" x1="20%" y1="0%" x2="80%" y2="100%">
          <stop offset="0%" stop-color="#ffd9ee" />
          <stop offset="55%" stop-color="#ff79b8" />
          <stop offset="100%" stop-color="#d83f89" />
        </linearGradient>
      </defs>

      <!-- 柔和金光背景光晕 -->
      <ellipse cx="60" cy="48" rx="40" ry="18" fill="rgba(255, 224, 128, 0.32)" />

      <!-- 白色外描边贴纸轮廓 -->
      <path
        d="M24 58 L16 32 L38 43 L60 18 L82 43 L104 32 L96 58 Q60 66 24 58 Z"
        fill="none"
        stroke="#ffffff"
        stroke-width="7.5"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <!-- 皇冠主体 -->
      <path
        d="M24 58 L16 32 L38 43 L60 18 L82 43 L104 32 L96 58 Q60 66 24 58 Z"
        :fill="`url(#${gid('crown-gold')})`"
        stroke="#7a4618"
        stroke-width="2.6"
        stroke-linejoin="round"
      />
      <!-- 内部赛璐珞亮面 -->
      <path
        d="M28 53 L22 38 L39 47 L60 24 L69 34 Q55 39 46 53 Z"
        fill="rgba(255, 255, 255, 0.36)"
      />
      <!-- 底座金边与珍珠装饰 -->
      <path
        d="M25 56 Q60 63 95 56"
        fill="none"
        :stroke="`url(#${gid('crown-rim')})`"
        stroke-width="5.5"
        stroke-linecap="round"
      />
      <path
        d="M24 58 Q60 66 96 58"
        fill="none"
        stroke="#7a4618"
        stroke-width="2.2"
        stroke-linecap="round"
      />

      <!-- 尖端小珍珠 -->
      <g stroke="#7a4618" stroke-width="1.8">
        <circle cx="15" cy="29" r="4.6" fill="#fffaf0" />
        <circle cx="60" cy="15" r="5.6" fill="#fffaf0" />
        <circle cx="105" cy="29" r="4.6" fill="#fffaf0" />
      </g>
      <circle cx="13.8" cy="27.6" r="1.4" fill="#ffffff" />
      <circle cx="58.4" cy="13.2" r="1.8" fill="#ffffff" />
      <circle cx="103.8" cy="27.6" r="1.4" fill="#ffffff" />

      <!-- 底座小珍珠链 -->
      <g fill="#fff8eb" stroke="#99612a" stroke-width="1.2">
        <circle cx="33" cy="59.5" r="2.2" />
        <circle cx="44" cy="61.2" r="2.2" />
        <circle cx="76" cy="61.2" r="2.2" />
        <circle cx="87" cy="59.5" r="2.2" />
      </g>

      <!-- 中央蓝水晶菱形宝石 -->
      <polygon
        points="60,34 67,44.5 60,55 53,44.5"
        :fill="`url(#${gid('gem-blue')})`"
        stroke="#41488a"
        stroke-width="1.8"
        stroke-linejoin="round"
      />
      <polygon points="60,36.5 63.5,43 60,45 56.5,43" fill="rgba(255, 255, 255, 0.55)" />
      <circle cx="57.6" cy="40.5" r="1.6" fill="#ffffff" />

      <!-- 两侧樱花粉心形/水滴宝石 -->
      <ellipse cx="38.5" cy="49.5" rx="4.2" ry="4.8" :fill="`url(#${gid('gem-pink')})`" stroke="#7a2a54" stroke-width="1.6" />
      <circle cx="37.2" cy="47.7" r="1.3" fill="#ffffff" />
      <ellipse cx="81.5" cy="49.5" rx="4.2" ry="4.8" :fill="`url(#${gid('gem-pink')})`" stroke="#7a2a54" stroke-width="1.6" />
      <circle cx="80.2" cy="47.7" r="1.3" fill="#ffffff" />

      <!-- 闪烁四角星芒 -->
      <g class="anim-twinkle-a" transform="translate(26 17)">
        <path d="M0,-7 L1.9,-1.9 L7,0 L1.9,1.9 L0,7 L-1.9,1.9 L-7,0 L-1.9,-1.9 Z" fill="#fff9c4" stroke="#e5a93c" stroke-width="1" />
      </g>
      <g class="anim-twinkle-b" transform="translate(95 16)">
        <path d="M0,-6 L1.6,-1.6 L6,0 L1.6,1.6 L0,6 L-1.6,1.6 L-6,0 L-1.6,-1.6 Z" fill="#ffe6f5" stroke="#ee6ea8" stroke-width="1" />
      </g>
      <g class="anim-twinkle-c" transform="translate(76 10)">
        <path d="M0,-4.5 L1.2,-1.2 L4.5,0 L1.2,1.2 L0,4.5 L-1.2,1.2 L-4.5,0 L-1.2,-1.2 Z" fill="#ffffff" />
      </g>
    </svg>

    <!-- 软萌猫耳：毛茸茸双色发箍 + 草莓粉内耳 + 蝴蝶结小铃铛 -->
    <svg v-else-if="propId === 'cat_ears'" viewBox="0 0 156 88" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('ear-fur')" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffffff" />
          <stop offset="65%" stop-color="#f3f5ff" />
          <stop offset="100%" stop-color="#dce2fa" />
        </linearGradient>
        <linearGradient :id="gid('ear-inner')" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffd9eb" />
          <stop offset="100%" stop-color="#ff8fbe" />
        </linearGradient>
        <linearGradient :id="gid('ribbon-pink')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff9ece" />
          <stop offset="100%" stop-color="#ef5a9e" />
        </linearGradient>
      </defs>

      <!-- 发箍弧线（柔和半透明隐藏在发间） -->
      <path
        d="M25 69 Q78 44 131 69"
        fill="none"
        stroke="#ffffff"
        stroke-width="8"
        stroke-linecap="round"
        opacity="0.7"
      />
      <path
        d="M25 69 Q78 44 131 69"
        fill="none"
        stroke="#6e77ba"
        stroke-width="4"
        stroke-linecap="round"
      />

      <!-- 左耳 -->
      <g class="anim-ear-left" style="transform-origin: 42px 62px">
        <path
          d="M22 65 Q16 25 27 14 Q45 20 62 52 Q42 58 22 65 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="6.5"
          stroke-linejoin="round"
        />
        <path
          d="M22 65 Q16 25 27 14 Q45 20 62 52 Q42 58 22 65 Z"
          :fill="`url(#${gid('ear-fur')})`"
          stroke="#485399"
          stroke-width="2.6"
          stroke-linejoin="round"
        />
        <path
          d="M27 57 Q24 33 31 24 Q43 29 53 49 Q39 54 27 57 Z"
          :fill="`url(#${gid('ear-inner')})`"
        />
        <!-- 绒毛缺口 -->
        <path d="M29 51 Q33 43 38 49 Q42 42 46 47" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" />
      </g>

      <!-- 右耳 -->
      <g class="anim-ear-right" style="transform-origin: 114px 62px">
        <path
          d="M134 65 Q140 25 129 14 Q111 20 94 52 Q114 58 134 65 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="6.5"
          stroke-linejoin="round"
        />
        <path
          d="M134 65 Q140 25 129 14 Q111 20 94 52 Q114 58 134 65 Z"
          :fill="`url(#${gid('ear-fur')})`"
          stroke="#485399"
          stroke-width="2.6"
          stroke-linejoin="round"
        />
        <path
          d="M129 57 Q132 33 125 24 Q113 29 103 49 Q117 54 129 57 Z"
          :fill="`url(#${gid('ear-inner')})`"
        />
        <path d="M127 51 Q123 43 118 49 Q114 42 110 47" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" />
      </g>

      <!-- 右侧小蝴蝶结与金铃铛 -->
      <g transform="translate(115 58) rotate(16)">
        <path d="M0,0 L-11,-7 Q-13,0 -11,7 Z" :fill="`url(#${gid('ribbon-pink')})`" stroke="#7a2a54" stroke-width="1.8" stroke-linejoin="round" />
        <path d="M0,0 L11,-7 Q13,0 11,7 Z" :fill="`url(#${gid('ribbon-pink')})`" stroke="#7a2a54" stroke-width="1.8" stroke-linejoin="round" />
        <circle cx="0" cy="4.5" r="4.2" fill="#ffe175" stroke="#7a4618" stroke-width="1.6" />
        <circle cx="-1" cy="3.2" r="1.1" fill="#ffffff" />
      </g>
    </svg>

    <!-- 酷炫墨镜：二次元偶像渐变镜片 + 星芒高光扫光 -->
    <svg v-else-if="propId === 'sunglasses'" viewBox="0 0 140 52" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('shades-lens')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#3c437a" />
          <stop offset="55%" stop-color="#1e2242" />
          <stop offset="100%" stop-color="#583c87" />
        </linearGradient>
        <clipPath :id="gid('lens-left-clip')">
          <path d="M10 12 Q34 9 56 15 Q58 34 45 41 Q22 44 13 32 Q8 22 10 12 Z" />
        </clipPath>
        <clipPath :id="gid('lens-right-clip')">
          <path d="M130 12 Q106 9 84 15 Q82 34 95 41 Q118 44 127 32 Q132 22 130 12 Z" />
        </clipPath>
      </defs>

      <!-- 鼻梁金桥 -->
      <path d="M55 18 Q70 13 85 18" fill="none" stroke="#ffd875" stroke-width="4" stroke-linecap="round" />
      <path d="M55 18 Q70 13 85 18" fill="none" stroke="#483a70" stroke-width="1.6" stroke-linecap="round" />

      <!-- 左镜片 -->
      <path
        d="M10 12 Q34 9 56 15 Q58 34 45 41 Q22 44 13 32 Q8 22 10 12 Z"
        :fill="`url(#${gid('shades-lens')})`"
        stroke="#ffffff"
        stroke-width="4.5"
      />
      <path
        d="M10 12 Q34 9 56 15 Q58 34 45 41 Q22 44 13 32 Q8 22 10 12 Z"
        :fill="`url(#${gid('shades-lens')})`"
        stroke="#272d59"
        stroke-width="2.4"
      />
      <!-- 右镜片 -->
      <path
        d="M130 12 Q106 9 84 15 Q82 34 95 41 Q118 44 127 32 Q132 22 130 12 Z"
        :fill="`url(#${gid('shades-lens')})`"
        stroke="#ffffff"
        stroke-width="4.5"
      />
      <path
        d="M130 12 Q106 9 84 15 Q82 34 95 41 Q118 44 127 32 Q132 22 130 12 Z"
        :fill="`url(#${gid('shades-lens')})`"
        stroke="#272d59"
        stroke-width="2.4"
      />

      <!-- 镜片动感高光斜线 -->
      <g :clip-path="`url(#${gid('lens-left-clip')})`">
        <polygon class="anim-glint" points="16,4 28,4 14,46 2,46" fill="rgba(195, 232, 255, 0.58)" />
        <polygon class="anim-glint" points="32,4 37,4 23,46 18,46" fill="rgba(255, 255, 255, 0.45)" />
      </g>
      <g :clip-path="`url(#${gid('lens-right-clip')})`">
        <polygon class="anim-glint" points="90,4 102,4 88,46 76,46" fill="rgba(195, 232, 255, 0.58)" />
        <polygon class="anim-glint" points="106,4 111,4 97,46 92,46" fill="rgba(255, 255, 255, 0.45)" />
      </g>

      <!-- 镜框星芒钉 -->
      <circle cx="15" cy="17" r="2.2" fill="#ffe68c" />
      <circle cx="125" cy="17" r="2.2" fill="#ffe68c" />
    </svg>

    <!-- 绅士胡子：俏皮翘尾卡通八字胡 -->
    <svg v-else-if="propId === 'mustache'" viewBox="0 0 120 46" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('stache')" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#694638" />
          <stop offset="100%" stop-color="#36221b" />
        </linearGradient>
      </defs>
      <path
        d="M60 19 Q49 9 36 15 Q23 22 14 14 Q9 22 19 28 Q35 35 60 25 Q85 35 101 28 Q111 22 106 14 Q97 22 84 15 Q71 9 60 19 Z"
        fill="none"
        stroke="#ffffff"
        stroke-width="6"
        stroke-linejoin="round"
      />
      <path
        d="M60 19 Q49 9 36 15 Q23 22 14 14 Q9 22 19 28 Q35 35 60 25 Q85 35 101 28 Q111 22 106 14 Q97 22 84 15 Q71 9 60 19 Z"
        :fill="`url(#${gid('stache')})`"
        stroke="#241510"
        stroke-width="2.2"
        stroke-linejoin="round"
      />
      <path d="M40 18 Q49 15 56 20" fill="none" stroke="rgba(255, 232, 214, 0.45)" stroke-width="2" stroke-linecap="round" />
      <path d="M64 20 Q71 15 80 18" fill="none" stroke="rgba(255, 232, 214, 0.45)" stroke-width="2" stroke-linecap="round" />
    </svg>

    <!-- 晕眩星星圈：透视动感环 + 粉金蓝旋转小星星 -->
    <svg v-else-if="propId === 'dizzy_stars'" viewBox="0 0 156 64" class="prop-svg" aria-hidden="true">
      <ellipse cx="78" cy="34" rx="58" ry="16" fill="none" stroke="rgba(255, 236, 168, 0.55)" stroke-width="4" stroke-dasharray="14 8" />
      <ellipse cx="78" cy="34" rx="48" ry="12" fill="none" stroke="rgba(255, 168, 224, 0.45)" stroke-width="2.5" stroke-dasharray="10 10" />
      <g class="anim-orbit-a" transform="translate(23 28)">
        <path d="M0,-12 L3.4,-3.8 L12,-2.2 L5.4,3.6 L7.2,12 L0,7.5 L-7.2,12 L-5.4,3.6 L-12,-2.2 L-3.4,-3.8 Z" fill="#ffe169" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round" />
        <path d="M0,-12 L3.4,-3.8 L12,-2.2 L5.4,3.6 L7.2,12 L0,7.5 L-7.2,12 L-5.4,3.6 L-12,-2.2 L-3.4,-3.8 Z" fill="#ffe169" stroke="#99611a" stroke-width="1.6" stroke-linejoin="round" />
      </g>
      <g class="anim-orbit-b" transform="translate(78 16)">
        <path d="M0,-10 L2.6,-2.6 L10,0 L2.6,2.6 L0,10 L-2.6,2.6 L-10,0 L-2.6,-2.6 Z" fill="#ff9bd2" stroke="#ffffff" stroke-width="2" />
        <path d="M0,-10 L2.6,-2.6 L10,0 L2.6,2.6 L0,10 L-2.6,2.6 L-10,0 L-2.6,-2.6 Z" fill="#ff9bd2" stroke="#8f2d68" stroke-width="1.3" />
      </g>
      <g class="anim-orbit-a" transform="translate(133 30)">
        <path d="M0,-11 L3,-3.4 L11,-2 L5,3.2 L6.6,11 L0,6.8 L-6.6,11 L-5,3.2 L-11,-2 L-3,-3.4 Z" fill="#8be8ff" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round" />
        <path d="M0,-11 L3,-3.4 L11,-2 L5,3.2 L6.6,11 L0,6.8 L-6.6,11 L-5,3.2 L-11,-2 L-3,-3.4 Z" fill="#8be8ff" stroke="#2f6b99" stroke-width="1.6" stroke-linejoin="round" />
      </g>
      <g class="anim-orbit-b" transform="translate(88 49)">
        <path d="M0,-7.5 L2,-2 L7.5,0 L2,2 L0,7.5 L-2,2 L-7.5,0 L-2,-2 Z" fill="#fff59e" stroke="#b07c1c" stroke-width="1.2" />
      </g>
    </svg>

    <!-- 困倦打瞌睡：无白框约束，日漫错落飘浮 Zzz + 弯月眠泡 -->
    <svg v-else-if="propId === 'sleepy'" viewBox="0 0 110 100" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('zzz-grad')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#f2f6ff" />
          <stop offset="55%" stop-color="#a8c3ff" />
          <stop offset="100%" stop-color="#7c8ef7" />
        </linearGradient>
      </defs>

      <!-- 小梦泡与新月 -->
      <g class="anim-float-slow">
        <path
          d="M28 74 A11 11 0 1 1 17 85 A8.8 8.8 0 0 0 28 74 Z"
          fill="#ffe98a"
          stroke="#ffffff"
          stroke-width="4"
          stroke-linejoin="round"
        />
        <path d="M28 74 A11 11 0 1 1 17 85 A8.8 8.8 0 0 0 28 74 Z" fill="#ffe98a" stroke="#855a1f" stroke-width="1.6" stroke-linejoin="round" />
        <circle cx="15" cy="91" r="3.2" fill="#dce7ff" stroke="#4c5c9e" stroke-width="1.4" />
      </g>

      <!-- 小 z -->
      <g class="anim-zzz-1" transform="translate(27 61) rotate(-10)">
        <path
          d="M0 0 H15 L1 16 H16"
          fill="none"
          stroke="#ffffff"
          stroke-width="8.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H15 L1 16 H16"
          fill="none"
          stroke="#485399"
          stroke-width="5.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H15 L1 16 H16"
          fill="none"
          :stroke="`url(#${gid('zzz-grad')})`"
          stroke-width="2.7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </g>

      <!-- 中 Z -->
      <g class="anim-zzz-2" transform="translate(47 38) rotate(6)">
        <path
          d="M0 0 H20 L2 21 H21"
          fill="none"
          stroke="#ffffff"
          stroke-width="10"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H20 L2 21 H21"
          fill="none"
          stroke="#485399"
          stroke-width="6.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H20 L2 21 H21"
          fill="none"
          :stroke="`url(#${gid('zzz-grad')})`"
          stroke-width="3.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </g>

      <!-- 大 Z -->
      <g class="anim-zzz-3" transform="translate(70 14) rotate(-8)">
        <path
          d="M0 0 H25 L2 26 H26"
          fill="none"
          stroke="#ffffff"
          stroke-width="11.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H25 L2 26 H26"
          fill="none"
          stroke="#485399"
          stroke-width="7.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M0 0 H25 L2 26 H26"
          fill="none"
          :stroke="`url(#${gid('zzz-grad')})`"
          stroke-width="4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </g>
    </svg>

    <!-- 闪亮兴奋：日漫 Kirakira 多彩星芒 -->
    <svg v-else-if="propId === 'sparkle'" viewBox="0 0 110 100" class="prop-svg" aria-hidden="true">
      <g class="anim-twinkle-a" transform="translate(52 46)">
        <path
          d="M0,-32 C4,-11 11,-4 32,0 C11,4 4,11 0,32 C-4,11 -11,4 -32,0 C-11,-4 -4,-11 0,-32 Z"
          fill="#ffe478"
          stroke="#ffffff"
          stroke-width="6"
          stroke-linejoin="round"
        />
        <path
          d="M0,-32 C4,-11 11,-4 32,0 C11,4 4,11 0,32 C-4,11 -11,4 -32,0 C-11,-4 -4,-11 0,-32 Z"
          fill="#ffe478"
          stroke="#9e6218"
          stroke-width="2.2"
          stroke-linejoin="round"
        />
        <path d="M0,-16 C2,-5 5,-2 16,0 C5,2 2,5 0,16 C-2,5 -5,2 -16,0 C-5,-2 -2,-5 0,-16 Z" fill="#fffdf0" />
      </g>
      <g class="anim-twinkle-b" transform="translate(86 24)">
        <path
          d="M0,-17 C2.2,-6 6,-2.2 17,0 C6,2.2 2.2,6 0,17 C-2.2,6 -6,2.2 -17,0 C-6,-2.2 -2.2,-6 0,-17 Z"
          fill="#ffa6d7"
          stroke="#ffffff"
          stroke-width="4.5"
          stroke-linejoin="round"
        />
        <path
          d="M0,-17 C2.2,-6 6,-2.2 17,0 C6,2.2 2.2,6 0,17 C-2.2,6 -6,2.2 -17,0 C-6,-2.2 -2.2,-6 0,-17 Z"
          fill="#ffa6d7"
          stroke="#8c2c64"
          stroke-width="1.8"
          stroke-linejoin="round"
        />
      </g>
      <g class="anim-twinkle-c" transform="translate(22 72)">
        <path
          d="M0,-14 C1.8,-5 5,-1.8 14,0 C5,1.8 1.8,5 0,14 C-1.8,5 -5,1.8 -14,0 C-5,-1.8 -1.8,-5 0,-14 Z"
          fill="#96ecff"
          stroke="#ffffff"
          stroke-width="4"
          stroke-linejoin="round"
        />
        <path
          d="M0,-14 C1.8,-5 5,-1.8 14,0 C5,1.8 1.8,5 0,14 C-1.8,5 -5,1.8 -14,0 C-5,-1.8 -1.8,-5 0,-14 Z"
          fill="#96ecff"
          stroke="#2f6b99"
          stroke-width="1.6"
          stroke-linejoin="round"
        />
      </g>
    </svg>

    <!-- 气鼓鼓气泡：经典日漫十字青筋暴起符号 -->
    <svg v-else-if="propId === 'anger'" viewBox="0 0 100 100" class="prop-svg" aria-hidden="true">
      <g transform="translate(50 50)">
        <g class="anim-pulse-snappy">
          <g fill="none" stroke="#ffffff" stroke-width="11" stroke-linecap="round">
            <path d="M-28,-8 Q-8,-8 -8,-28" />
            <path d="M28,-8 Q8,-8 8,-28" />
            <path d="M-28,8 Q-8,8 -8,28" />
            <path d="M28,8 Q8,8 8,28" />
          </g>
          <g fill="none" stroke="#7a1834" stroke-width="7" stroke-linecap="round">
            <path d="M-28,-8 Q-8,-8 -8,-28" />
            <path d="M28,-8 Q8,-8 8,-28" />
            <path d="M-28,8 Q-8,8 -8,28" />
            <path d="M28,8 Q8,8 8,28" />
          </g>
          <g fill="none" stroke="#ff4a75" stroke-width="3.6" stroke-linecap="round">
            <path d="M-28,-8 Q-8,-8 -8,-28" />
            <path d="M28,-8 Q8,-8 8,-28" />
            <path d="M-28,8 Q-8,8 -8,28" />
            <path d="M28,8 Q8,8 8,28" />
          </g>
        </g>
      </g>
    </svg>

    <!-- 冒爱心气泡：粉嫩高光三连心 -->
    <svg v-else-if="propId === 'heart'" viewBox="0 0 110 100" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('heart-pink')" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stop-color="#ffb8db" />
          <stop offset="55%" stop-color="#ff69a8" />
          <stop offset="100%" stop-color="#eb3f83" />
        </linearGradient>
      </defs>

      <!-- 主大心 -->
      <g class="anim-heart-pop" transform="translate(48 56) rotate(-10)">
        <path
          d="M0,22 C-24,7 -30,-11 -18,-22 C-10,-29 0,-21 0,-13 C0,-21 10,-29 18,-22 C30,-11 24,7 0,22 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="7"
          stroke-linejoin="round"
        />
        <path
          d="M0,22 C-24,7 -30,-11 -18,-22 C-10,-29 0,-21 0,-13 C0,-21 10,-29 18,-22 C30,-11 24,7 0,22 Z"
          :fill="`url(#${gid('heart-pink')})`"
          stroke="#82224c"
          stroke-width="2.4"
          stroke-linejoin="round"
        />
        <path d="M-16,-14 Q-12,-19 -6,-16" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" />
      </g>

      <!-- 右上飘浮小心 -->
      <g transform="translate(83 26) rotate(14)">
        <g class="anim-float-slow">
          <path
            d="M0,11 C-12,3.5 -15,-5.5 -9,-11 C-5,-14.5 0,-10.5 0,-6.5 C0,-10.5 5,-14.5 9,-11 C15,-5.5 12,3.5 0,11 Z"
            fill="#ff8ec0"
            stroke="#ffffff"
            stroke-width="4.5"
            stroke-linejoin="round"
          />
          <path
            d="M0,11 C-12,3.5 -15,-5.5 -9,-11 C-5,-14.5 0,-10.5 0,-6.5 C0,-10.5 5,-14.5 9,-11 C15,-5.5 12,3.5 0,11 Z"
            fill="#ff8ec0"
            stroke="#82224c"
            stroke-width="1.8"
            stroke-linejoin="round"
          />
        </g>
      </g>
    </svg>

    <!-- 尴尬流汗：日漫大滴冰蓝汗珠 -->
    <svg v-else-if="propId === 'sweat'" viewBox="0 0 90 105" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('sweat-drop')" x1="25%" y1="0%" x2="75%" y2="100%">
          <stop offset="0%" stop-color="#f0fcff" />
          <stop offset="50%" stop-color="#7bd4ff" />
          <stop offset="100%" stop-color="#3f8ef2" />
        </linearGradient>
      </defs>
      <g class="anim-sweat-slide">
        <path
          d="M45 12 C57 38 72 56 72 72 C72 87 60 96 45 96 C30 96 18 87 18 72 C18 56 33 38 45 12 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="7.5"
          stroke-linejoin="round"
        />
        <path
          d="M45 12 C57 38 72 56 72 72 C72 87 60 96 45 96 C30 96 18 87 18 72 C18 56 33 38 45 12 Z"
          :fill="`url(#${gid('sweat-drop')})`"
          stroke="#2c5394"
          stroke-width="2.6"
          stroke-linejoin="round"
        />
        <path d="M31 66 Q29 79 38 86" fill="none" stroke="#ffffff" stroke-width="4.2" stroke-linecap="round" />
        <circle cx="33" cy="57" r="2.2" fill="#ffffff" />
      </g>
    </svg>

    <!-- 馋嘴求投喂：草莓奶油小蛋糕 + 闪烁想吃星星 -->
    <svg v-else-if="propId === 'hungry'" viewBox="0 0 110 100" class="prop-svg" aria-hidden="true">
      <g class="anim-float-slow">
        <path
          d="M22 60 Q22 44 55 44 Q88 44 88 60 L82 84 Q55 90 28 84 Z"
          fill="#fffdf9"
          stroke="#ffffff"
          stroke-width="7"
          stroke-linejoin="round"
        />
        <path d="M26 62 L84 62 L80 82 Q55 88 30 82 Z" fill="#ffd9a0" stroke="#7c3e26" stroke-width="2.4" stroke-linejoin="round" />
        <path d="M23 61 Q31 69 39 61 Q47 69 55 61 Q63 69 71 61 Q79 69 87 61 Q86 45 55 45 Q24 45 23 61 Z" fill="#fff4f7" stroke="#7c3e26" stroke-width="2.4" stroke-linejoin="round" />
        <path d="M55 20 C65 20 71 31 67 41 C63 49 47 49 43 41 C39 31 45 20 55 20 Z" fill="#ff4d79" stroke="#ffffff" stroke-width="4.5" stroke-linejoin="round" />
        <path d="M55 20 C65 20 71 31 67 41 C63 49 47 49 43 41 C39 31 45 20 55 20 Z" fill="#ff4d79" stroke="#7a1b38" stroke-width="2" />
        <path d="M47 22 Q55 15 63 22 Q55 26 47 22 Z" fill="#52c468" stroke="#2d6e39" stroke-width="1.4" />
        <circle cx="51" cy="29" r="2.2" fill="#fff0f4" />
      </g>
      <g class="anim-twinkle-a" transform="translate(87 28)">
        <path d="M0,-8 L2,-2 L8,0 L2,2 L0,8 L-2,2 L-8,0 L-2,-2 Z" fill="#ffe169" stroke="#9e6416" stroke-width="1.2" />
      </g>
    </svg>

    <!-- 慵懒治愈：热气腾腾暖棕咖啡杯 -->
    <svg v-else-if="propId === 'cozy'" viewBox="0 0 110 100" class="prop-svg" aria-hidden="true">
      <g class="anim-float-slow">
        <path d="M76 54 Q93 54 93 66 Q93 78 74 78" fill="none" stroke="#ffffff" stroke-width="11" stroke-linecap="round" />
        <path d="M76 54 Q93 54 93 66 Q93 78 74 78" fill="none" stroke="#8f5432" stroke-width="5.5" stroke-linecap="round" />
        <path d="M24 46 H78 L73 82 Q51 91 29 82 Z" fill="#ffffff" stroke="#ffffff" stroke-width="7.5" stroke-linejoin="round" />
        <path d="M25 46 H77 L72 81 Q51 89 30 81 Z" fill="#f7e3cc" stroke="#6e3d21" stroke-width="2.4" stroke-linejoin="round" />
        <ellipse cx="51" cy="46" rx="26" ry="7" fill="#c9804b" stroke="#6e3d21" stroke-width="2.2" />
        <circle cx="51" cy="64" r="7" fill="#ff9ebb" opacity="0.55" />
      </g>
      <g class="anim-zzz-1">
        <path d="M39 32 Q34 23 41 16" fill="none" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round" />
        <path d="M39 32 Q34 23 41 16" fill="none" stroke="#99d6ff" stroke-width="2.8" stroke-linecap="round" />
      </g>
      <g class="anim-zzz-2">
        <path d="M56 30 Q51 20 58 13" fill="none" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round" />
        <path d="M56 30 Q51 20 58 13" fill="none" stroke="#a6e3e9" stroke-width="2.8" stroke-linecap="round" />
      </g>
    </svg>

    <!-- 得意臭屁：金色星芒偶像墨镜（贴合眼部，自带星光扫光） -->
    <svg v-else-if="propId === 'proud'" viewBox="0 0 148 64" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('proud-gold')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#fff4b8" />
          <stop offset="50%" stop-color="#ffd43b" />
          <stop offset="100%" stop-color="#d97706" />
        </linearGradient>
        <linearGradient :id="gid('proud-lens')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#4c1d95" />
          <stop offset="55%" stop-color="#1e1b4b" />
          <stop offset="100%" stop-color="#b45309" />
        </linearGradient>
        <clipPath :id="gid('proud-left-clip')">
          <path d="M12 16 Q37 12 60 20 Q61 42 46 49 Q21 51 13 36 Q9 25 12 16 Z" />
        </clipPath>
        <clipPath :id="gid('proud-right-clip')">
          <path d="M136 16 Q111 12 88 20 Q87 42 102 49 Q127 51 135 36 Q139 25 136 16 Z" />
        </clipPath>
      </defs>

      <!-- 金色鼻梁 -->
      <path d="M59 23 Q74 17 89 23" fill="none" :stroke="`url(#${gid('proud-gold')})`" stroke-width="5.5" stroke-linecap="round" />
      <path d="M59 23 Q74 17 89 23" fill="none" stroke="#78350f" stroke-width="1.8" stroke-linecap="round" />

      <!-- 左金框镜片 -->
      <path d="M12 16 Q37 12 60 20 Q61 42 46 49 Q21 51 13 36 Q9 25 12 16 Z" :fill="`url(#${gid('proud-lens')})`" stroke="#ffffff" stroke-width="6" />
      <path d="M12 16 Q37 12 60 20 Q61 42 46 49 Q21 51 13 36 Q9 25 12 16 Z" :fill="`url(#${gid('proud-lens')})`" :stroke="`url(#${gid('proud-gold')})`" stroke-width="3.2" />

      <!-- 右金框镜片 -->
      <path d="M136 16 Q111 12 88 20 Q87 42 102 49 Q127 51 135 36 Q139 25 136 16 Z" :fill="`url(#${gid('proud-lens')})`" stroke="#ffffff" stroke-width="6" />
      <path d="M136 16 Q111 12 88 20 Q87 42 102 49 Q127 51 135 36 Q139 25 136 16 Z" :fill="`url(#${gid('proud-lens')})`" :stroke="`url(#${gid('proud-gold')})`" stroke-width="3.2" />

      <!-- 金色高光扫光 -->
      <g :clip-path="`url(#${gid('proud-left-clip')})`">
        <polygon class="anim-glint" points="18,8 31,8 16,56 3,56" fill="rgba(255, 240, 175, 0.72)" />
      </g>
      <g :clip-path="`url(#${gid('proud-right-clip')})`">
        <polygon class="anim-glint" points="94,8 107,8 92,56 79,56" fill="rgba(255, 240, 175, 0.72)" />
      </g>

      <!-- 闪烁金色四芒星 -->
      <g class="anim-twinkle-a" transform="translate(18 16)">
        <path d="M0,-10 L2.6,-2.6 L10,0 L2.6,2.6 L0,10 L-2.6,2.6 L-10,0 L-2.6,-2.6 Z" fill="#fef08a" stroke="#b45309" stroke-width="1.2" />
      </g>
      <g class="anim-twinkle-b" transform="translate(132 45)">
        <path d="M0,-8 L2,-2 L8,0 L2,2 L0,8 L-2,2 L-8,0 L-2,-2 Z" fill="#fde047" stroke="#b45309" stroke-width="1" />
      </g>
    </svg>

    <!-- 专注倾听：赛博蓝头戴式发光耳机（横跨头顶与双耳 + 声波律动） -->
    <svg v-else-if="propId === 'focused'" viewBox="0 0 164 112" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('focus-band')" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#38bdf8" />
          <stop offset="50%" stop-color="#3b82f6" />
          <stop offset="100%" stop-color="#38bdf8" />
        </linearGradient>
      </defs>

      <!-- 发光头梁弧线（绕开正脸，稳架头顶） -->
      <path d="M22 64 C22 14, 142 14, 142 64" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" />
      <path d="M22 64 C22 14, 142 14, 142 64" fill="none" stroke="#1e3a8a" stroke-width="11" stroke-linecap="round" />
      <path d="M24 62 C26 17, 138 17, 140 62" fill="none" :stroke="`url(#${gid('focus-band')})`" stroke-width="6.5" stroke-linecap="round" />

      <!-- 左耳罩 -->
      <rect x="8" y="54" width="22" height="38" rx="10" fill="#0ea5e9" stroke="#ffffff" stroke-width="5.5" />
      <rect x="8" y="54" width="22" height="38" rx="10" fill="#38bdf8" stroke="#1e3a8a" stroke-width="2.4" />
      <rect x="14" y="63" width="8" height="20" rx="4" fill="#e0f2fe" />

      <!-- 右耳罩 -->
      <rect x="134" y="54" width="22" height="38" rx="10" fill="#0ea5e9" stroke="#ffffff" stroke-width="5.5" />
      <rect x="134" y="54" width="22" height="38" rx="10" fill="#38bdf8" stroke="#1e3a8a" stroke-width="2.4" />
      <rect x="142" y="63" width="8" height="20" rx="4" fill="#e0f2fe" />

      <!-- 外侧律动声波弧与音符 -->
      <path class="anim-twinkle-a" d="M2 62 Q-4 73 2 84" fill="none" stroke="#7dd3fc" stroke-width="3.2" stroke-linecap="round" />
      <path class="anim-twinkle-b" d="M162 62 Q168 73 162 84" fill="none" stroke="#7dd3fc" stroke-width="3.2" stroke-linecap="round" />
      <g class="anim-float-slow" transform="translate(82 14)">
        <path d="M-4 10 V-5 L9 -8 V7" fill="none" stroke="#0284c7" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="-6" cy="10" r="3.6" fill="#38bdf8" stroke="#ffffff" stroke-width="1.4" />
        <circle cx="7" cy="7" r="3.6" fill="#38bdf8" stroke="#ffffff" stroke-width="1.4" />
      </g>
    </svg>

    <!-- 疑惑问号：歪头粉紫圆润漫画问号 -->
    <svg v-else viewBox="0 0 96 105" class="prop-svg" aria-hidden="true">
      <defs>
        <linearGradient :id="gid('q-grad')" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ffdcf5" />
          <stop offset="55%" stop-color="#9e9eff" />
          <stop offset="100%" stop-color="#6474ea" />
        </linearGradient>
      </defs>
      <g class="anim-question-tilt" transform="translate(48 52) rotate(12) translate(-48 -52)">
        <path
          d="M31 32 C31 19 42 13 53 15 C64 17 69 26 67 35 C65 44 52 46 50 56 L50 61"
          fill="none"
          stroke="#ffffff"
          stroke-width="16"
          stroke-linecap="round"
        />
        <circle cx="50" cy="79" r="9.5" fill="#ffffff" />
        <path
          d="M31 32 C31 19 42 13 53 15 C64 17 69 26 67 35 C65 44 52 46 50 56 L50 61"
          fill="none"
          stroke="#3e4687"
          stroke-width="11"
          stroke-linecap="round"
        />
        <circle cx="50" cy="79" r="6.8" fill="#3e4687" />
        <path
          d="M31 32 C31 19 42 13 53 15 C64 17 69 26 67 35 C65 44 52 46 50 56 L50 61"
          fill="none"
          :stroke="`url(#${gid('q-grad')})`"
          stroke-width="6.5"
          stroke-linecap="round"
        />
        <circle cx="50" cy="79" r="4.2" :fill="`url(#${gid('q-grad')})`" />
      </g>
      <g class="anim-twinkle-a" transform="translate(76 22)">
        <path d="M0,-7 L1.8,-1.8 L7,0 L1.8,1.8 L0,7 L-1.8,1.8 L-7,0 L-1.8,-1.8 Z" fill="#ffe169" />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.anime-prop {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: auto;
  filter: drop-shadow(0 4px 10px rgba(34, 42, 76, 0.24));
}

.prop-svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.anime-prop-crown {
  animation: anime-float 2.8s ease-in-out infinite;
}

.anim-twinkle-a {
  animation: anime-twinkle 1.6s ease-in-out infinite;
}
.anim-twinkle-b {
  animation: anime-twinkle 2.1s ease-in-out infinite 0.55s;
}
.anim-twinkle-c {
  animation: anime-twinkle 1.9s ease-in-out infinite 1.05s;
}

.anim-ear-left {
  animation: ear-twitch-left 3.4s ease-in-out infinite;
}
.anim-ear-right {
  animation: ear-twitch-right 3.4s ease-in-out infinite 1.1s;
}

.anim-glint {
  animation: lens-glint 3s ease-in-out infinite;
}

.anim-orbit-a {
  animation: dizzy-bob 0.9s ease-in-out infinite alternate;
}
.anim-orbit-b {
  animation: dizzy-bob 0.9s ease-in-out infinite alternate-reverse;
}

.anim-zzz-1 {
  animation: zzz-rise 2.4s ease-in-out infinite;
}
.anim-zzz-2 {
  animation: zzz-rise 2.4s ease-in-out infinite 0.45s;
}
.anim-zzz-3 {
  animation: zzz-rise 2.4s ease-in-out infinite 0.9s;
}

.anim-float-slow {
  animation: anime-float 2.6s ease-in-out infinite;
}

.anim-pulse-snappy {
  animation: anger-pulse 0.72s ease-in-out infinite;
  transform-box: fill-box;
  transform-origin: center;
}

.anim-heart-pop {
  animation: heart-beat 1.25s ease-in-out infinite;
}

.anim-sweat-slide {
  animation: sweat-drop 1.8s ease-in-out infinite;
}

.anim-question-tilt {
  animation: question-tilt 1.7s ease-in-out infinite;
}

@keyframes anime-float {
  0%, 100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-4px);
  }
}

@keyframes anime-twinkle {
  0%, 100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

@keyframes ear-twitch-left {
  0%, 78%, 100% {
    transform: rotate(0deg);
  }
  84% {
    transform: rotate(-7deg);
  }
  91% {
    transform: rotate(2deg);
  }
}

@keyframes ear-twitch-right {
  0%, 78%, 100% {
    transform: rotate(0deg);
  }
  84% {
    transform: rotate(7deg);
  }
  91% {
    transform: rotate(-2deg);
  }
}

@keyframes lens-glint {
  0%, 100% {
    opacity: 0.4;
    transform: translateX(-3px);
  }
  50% {
    opacity: 0.95;
    transform: translateX(6px);
  }
}

@keyframes dizzy-bob {
  from {
    opacity: 0.78;
  }
  to {
    opacity: 1;
  }
}

@keyframes zzz-rise {
  0%, 100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}

@keyframes anger-pulse {
  0%, 100% {
    transform: rotate(-10deg) scale(1);
  }
  45% {
    transform: rotate(-6deg) scale(1.13);
  }
}

@keyframes heart-beat {
  0%, 100% {
    transform: translate(48px, 56px) rotate(-10deg) scale(1);
  }
  40% {
    transform: translate(48px, 53px) rotate(-6deg) scale(1.1);
  }
}

@keyframes sweat-drop {
  0%, 100% {
    transform: translateY(-3px);
  }
  65% {
    transform: translateY(4px);
  }
}

@keyframes question-tilt {
  0%, 100% {
    transform: translate(48px, 52px) rotate(12deg) translate(-48px, -52px);
  }
  50% {
    transform: translate(48px, 49px) rotate(18deg) translate(-48px, -52px);
  }
}
</style>
