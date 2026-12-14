<script setup lang="ts">
export type UiIconName =
  | "power"
  | "mic"
  | "mic-off"
  | "clock"
  | "stop-circle"
  | "hammer"
  | "party"
  | "flame"
  | "camera"
  | "sliders"
  | "chevron-up"
  | "chevron-down"
  | "sparkles"
  | "music"
  | "bolt"
  | "gamepad"
  | "brain"
  | "help"
  | "shield"
  | "chart"
  | "trophy"
  | "crown"
  | "swords"
  | "bar-chart"
  | "dance"
  | "moon"
  | "gift"
  | "heart"
  | "bulb"
  | "diamond"
  | "thumbs-up"
  | "message"
  | "star"
  | "target"
  | "volume"
  | "masks"
  | "refresh"
  | "trash"
  | "search"
  | "upload";

withDefaults(
  defineProps<{
    name: UiIconName;
    size?: number | string;
    strokeWidth?: number;
  }>(),
  {
    size: 14,
    strokeWidth: 1.75,
  },
);
</script>

<template>
  <svg
    class="ui-icon"
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'power'">
      <path d="M12 2.8v8.4" />
      <path d="M6.4 5.8a8 8 0 1 0 11.2 0" />
    </template>
    <template v-else-if="name === 'mic'">
      <rect x="9" y="2.8" width="6" height="10.4" rx="3" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17v4.2M8.8 21.2h6.4" />
    </template>
    <template v-else-if="name === 'mic-off'">
      <path d="M9 9.5V5.8a3 3 0 0 1 5.9-.8" />
      <path d="M15 9.8v.4a3 3 0 0 1-4.8 2.4" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 10.8 4.8" />
      <path d="M12 17v4.2M8.8 21.2h6.4M3.5 3.5l17 17" />
    </template>
    <template v-else-if="name === 'clock'">
      <circle cx="12" cy="12" r="8.8" />
      <path d="M12 7.2V12l3.4 2" />
    </template>
    <template v-else-if="name === 'stop-circle'">
      <circle cx="12" cy="12" r="9" />
      <rect x="9" y="9" width="6" height="6" rx="1.2" />
    </template>
    <template v-else-if="name === 'hammer'">
      <path d="M14.5 6.2 17.8 9.5l-2.5 2.5-3.3-3.3z" />
      <path d="m12.8 10.3-7.6 7.6a1.5 1.5 0 1 0 2.1 2.1l7.6-7.6" />
      <path d="m14.5 6.2 2.2-2.2a2.2 2.2 0 0 1 3.1 3.1l-2 2" />
    </template>
    <template v-else-if="name === 'party'">
      <path d="M5.2 19.2 9.4 7.6l7 7-11.2 4.6Z" />
      <path d="M14 4.2v2.2M18.8 9h2.2M16.8 5.2l1.6-1.6" />
      <path d="M18.2 14.5c.7-.8 1.9-.8 2.6 0" />
    </template>
    <template v-else-if="name === 'flame'">
      <path d="M12.3 3.2c.6 3-1.4 4.7-2.4 6.1-.8 1-.9 2.3-.2 3.2.5-.9 1.6-1.3 2.4-.9 1.4.7 1.9 2.5 1.2 3.8 1.9-.6 3.3-2.4 3.3-4.6 0-2.9-1.9-5.6-4.3-7.6Z" />
      <path d="M12 20.8a5.8 5.8 0 0 1-5.8-5.8c0-2.6 1.4-4.7 3.2-6.4" />
    </template>
    <template v-else-if="name === 'camera'">
      <path d="M4.2 8.2h3.1l1.5-2.4h6.4l1.5 2.4h3.1a1.6 1.6 0 0 1 1.6 1.6v8.4a1.6 1.6 0 0 1-1.6 1.6H4.2a1.6 1.6 0 0 1-1.6-1.6V9.8a1.6 1.6 0 0 1 1.6-1.6Z" />
      <circle cx="12" cy="13.8" r="3.4" />
    </template>
    <template v-else-if="name === 'sliders'">
      <path d="M4 7h16M4 12h16M4 17h16" />
      <circle cx="9" cy="7" r="1.9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.9" fill="currentColor" stroke="none" />
      <circle cx="10" cy="17" r="1.9" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'chevron-up'">
      <path d="m6 14.5 6-6 6 6" />
    </template>
    <template v-else-if="name === 'chevron-down'">
      <path d="m6 9.5 6 6 6-6" />
    </template>
    <template v-else-if="name === 'sparkles'">
      <path d="m12 3.2 1.6 4.7 4.7 1.6-4.7 1.6L12 15.8l-1.6-4.7-4.7-1.6 4.7-1.6L12 3.2Z" />
      <path d="M18.5 15.5v3M17 17h3M5.5 16.2v2.4M4.3 17.4h2.4" />
    </template>
    <template v-else-if="name === 'music'">
      <path d="M9 17.5V6.2l10-2v11.3" />
      <circle cx="6.8" cy="17.8" r="2.4" />
      <circle cx="16.8" cy="15.8" r="2.4" />
    </template>
    <template v-else-if="name === 'bolt'">
      <path d="M13.2 2.8 5.8 13h5.6l-1 8.2 7.8-10.6h-5.6l.6-7.8Z" />
    </template>
    <template v-else-if="name === 'gamepad'">
      <rect x="3" y="6.8" width="18" height="10.4" rx="4.6" />
      <path d="M7.5 10.2v3.6M5.7 12h3.6" />
      <circle cx="15.4" cy="10.9" r=".9" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="12.9" r=".9" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'brain'">
      <path d="M9.5 4.8a3.2 3.2 0 0 0-5.4 2.4A3.4 3.4 0 0 0 4 13.5a3.3 3.3 0 0 0 5.5 4.7V4.8Z" />
      <path d="M14.5 4.8a3.2 3.2 0 0 1 5.4 2.4 3.4 3.4 0 0 1 .1 6.3 3.3 3.3 0 0 1-5.5 4.7V4.8Z" />
      <path d="M9.5 9.2H7.2M14.5 14h2.3" />
    </template>
    <template v-else-if="name === 'help'">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.4 9.2a2.8 2.8 0 0 1 5.2 1.2c0 1.8-2.6 2.1-2.6 3.7" />
      <circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'shield'">
      <path d="M12 3.2 4.8 6.1v5.6c0 4.5 3.1 7.9 7.2 9.1 4.1-1.2 7.2-4.6 7.2-9.1V6.1L12 3.2Z" />
      <path d="m9.2 12 2 2 3.8-4" />
    </template>
    <template v-else-if="name === 'chart'">
      <path d="M4 19.5h16" />
      <path d="M6.5 15.5 10.5 11l3.3 2.8L18.2 7.5" />
      <circle cx="18.2" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'trophy'">
      <path d="M7.5 4.5h9v5.2a4.5 4.5 0 0 1-9 0V4.5Z" />
      <path d="M7.5 6.2H4.8a1.8 1.8 0 0 0 0 3.6h2.7M16.5 6.2h2.7a1.8 1.8 0 0 1 0 3.6h-2.7" />
      <path d="M12 14.2v4.3M8.5 19.5h7" />
    </template>
    <template v-else-if="name === 'crown'">
      <path d="M4 17.5 5.8 7.5l6.2 4.3 6.2-4.3 1.8 10Z" />
      <path d="M5 20.2h14" />
    </template>
    <template v-else-if="name === 'swords'">
      <path d="M14.5 4.5 19.5 4.5 19.5 9.5 8.5 20.5 5.5 17.5Z" />
      <path d="M9.5 4.5 4.5 4.5 4.5 9.5 15.5 20.5 18.5 17.5Z" />
    </template>
    <template v-else-if="name === 'bar-chart'">
      <path d="M5.5 18V10.5M12 18V5.5M18.5 18v-6" />
      <path d="M3.5 20.2h17" />
    </template>
    <template v-else-if="name === 'dance'">
      <circle cx="12" cy="5.2" r="2.1" />
      <path d="M12 7.8v5.1l3.6 5.2M12 12.9l-3.6 5.2M7.2 10.6l4.8-1.6 4.8 1.6" />
    </template>
    <template v-else-if="name === 'moon'">
      <path d="M17.8 14.8A6.8 6.8 0 0 1 9.2 6.2a7 7 0 1 0 8.6 8.6Z" />
    </template>
    <template v-else-if="name === 'gift'">
      <rect x="4.2" y="10" width="15.6" height="9.8" rx="1.6" />
      <path d="M12 10v9.8M4.2 13.6h15.6" />
      <path d="M12 10c-3.2 0-4.3-1.8-3.8-3.1.5-1.3 2.3-1.1 3.8 3.1Zm0 0c3.2 0 4.3-1.8 3.8-3.1-.5-1.3-2.3-1.1-3.8 3.1Z" />
    </template>
    <template v-else-if="name === 'heart'">
      <path d="M12 19.6S4.4 14.4 4.4 8.9a4.2 4.2 0 0 1 7.6-2.4 4.2 4.2 0 0 1 7.6 2.4c0 5.5-7.6 10.7-7.6 10.7Z" />
    </template>
    <template v-else-if="name === 'bulb'">
      <path d="M9.2 15.8h5.6M10 18.8h4" />
      <path d="M8.5 13.6c-1.5-1.1-2.5-2.8-2.5-4.8a6 6 0 1 1 12 0c0 2-1 3.7-2.5 4.8l-.6 2.2H9.1l-.6-2.2Z" />
    </template>
    <template v-else-if="name === 'diamond'">
      <path d="M6.5 4.8h11l3 4.8L12 19.8 3.5 9.6l3-4.8Z" />
      <path d="M3.5 9.6h17" />
    </template>
    <template v-else-if="name === 'thumbs-up'">
      <path d="M7.2 10.5H4.5v9h2.7m0-9 3.6-6.2a1.6 1.6 0 0 1 2.9 1.1L13 10.5h5.2a1.8 1.8 0 0 1 1.8 2.1l-1 5.4a2 2 0 0 1-1.9 1.5H7.2v-9Z" />
    </template>
    <template v-else-if="name === 'message'">
      <path d="M4.2 5.4h15.6v10.2H9L5.4 19v-3.4H4.2V5.4Z" />
      <path d="M8.2 9.4h7.6M8.2 12.2h5.2" />
    </template>
    <template v-else-if="name === 'star'">
      <path d="m12 3.5 2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.5l-5.1 2.7 1-5.7-4.1-4 5.7-.8L12 3.5Z" />
    </template>
    <template v-else-if="name === 'target'">
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.6" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'volume'">
      <path d="M5 9.5h3.8l4.7-3.8v12.6L8.8 14.5H5v-5Z" />
      <path d="M16.5 8.8a4.8 4.8 0 0 1 0 6.4M19 6.6a8 8 0 0 1 0 10.8" />
    </template>
    <template v-else-if="name === 'masks'">
      <path d="M4.5 5.5h7.8v5.4a3.9 3.9 0 0 1-7.8 0V5.5Z" />
      <path d="M11.7 8.5h7.8v5.4a3.9 3.9 0 0 1-7.8 0V8.5Z" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M19.5 11.5a7.5 7.5 0 1 1-2.1-5.2" />
      <path d="M19.5 4.2v4.3h-4.3" />
    </template>
    <template v-else-if="name === 'trash'">
      <path d="M4.5 6.5h15M9.5 4h5M7.2 6.5l.8 13h8l.8-13" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="10.8" cy="10.8" r="6.4" />
      <path d="m15.6 15.6 4.2 4.2" />
    </template>
    <template v-else>
      <path d="M12 15.5V4.8m0 0-3.8 3.8M12 4.8l3.8 3.8" />
      <path d="M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3" />
    </template>
  </svg>
</template>

<style scoped>
.ui-icon {
  display: inline-block;
  flex: none;
  vertical-align: middle;
}
</style>
