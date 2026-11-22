/**
 * 功能插件统一注册入口：App 初始化时 import 本模块即完成全部插件注册。
 * 新增插件：在 plugins/ 下新建组件 → 在这里 pluginRegistry.register(...) 加一行。
 */
import type { AvatarPlugin } from "./registry";
import { pluginRegistry } from "./registry";

import ClockPanel from "./ClockPanel.vue";
import ClockPlugin from "./ClockPlugin.vue";
import DanmakuPanel from "./DanmakuPanel.vue";
import DanmakuPlugin from "./DanmakuPlugin.vue";
import GiftPanel from "./GiftPanel.vue";
import GiftPlugin from "./GiftPlugin.vue";
import SongListPanel from "./SongListPanel.vue";
import SongListPlugin from "./SongListPlugin.vue";
import SubtitlePanel from "./SubtitlePanel.vue";
import SubtitlePlugin from "./SubtitlePlugin.vue";

const BUILTIN_PLUGINS: AvatarPlugin[] = [
  {
    id: "danmaku",
    label: "弹幕字幕",
    color: "#5b8ce8",
    icon: '<path d="M4 5.5h16v10H9l-3.4 3v-3H4z" /><path d="M8 9h8M8 11.5h5" />',
    skins: [
      {
        id: "dark-panel",
        label: "深色面板",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 12, padding: 10 },
      },
      {
        id: "light-panel",
        label: "浅色面板",
        patch: {
          bgColor: "#f5f7ff",
          bgOpacity: 88,
          borderColor: "#c9d2f5",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
          fontColor: "#2b3550",
        },
      },
      {
        id: "frameless",
        label: "无框透明",
        patch: { bgColor: "#141826", bgOpacity: 0, padding: 4 },
      },
    ],
    defaultConfig: () => ({
      mode: "panel",
      maxLines: 8,
      showUser: true,
      showTime: false,
      speed: 1,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 55, y: 4, width: 40, height: 30, zIndex: 12 }),
    Stage: DanmakuPlugin,
    Panel: DanmakuPanel,
  },
  {
    id: "songlist",
    label: "点歌台",
    color: "#9a6ee8",
    icon: '<path d="M9 5.5v10.6a3 3 0 1 0 1.6 2.7V8.2l8-1.7v7.6a3 3 0 1 0 1.6 2.7V5l-11.2 2.4z" transform="scale(0.9) translate(1.3 1.3)" />',
    skins: [
      {
        id: "dark",
        label: "深色面板",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 10, padding: 8 },
      },
      {
        id: "light",
        label: "浅色面板",
        patch: {
          bgColor: "#f5f7ff",
          bgOpacity: 90,
          borderColor: "#d8c9f5",
          borderWidth: 1,
          borderRadius: 10,
          padding: 8,
          fontColor: "#2b3550",
        },
      },
      {
        id: "transparent",
        label: "透明底",
        patch: { bgColor: "#141826", bgOpacity: 0, padding: 4 },
      },
    ],
    defaultConfig: () => ({ maxRows: 5, appearance: {} }),
    defaultGeometry: () => ({ x: 58, y: 60, width: 38, height: 30, zIndex: 12 }),
    Stage: SongListPlugin,
    Panel: SongListPanel,
  },
  {
    id: "clock",
    label: "直播时间",
    color: "#4ab8a0",
    icon: '<circle cx="12" cy="12" r="8.2" /><path d="M12 7.4V12l3.2 2" />',
    skins: [
      {
        id: "card",
        label: "深色卡片",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 10, padding: 8 },
      },
      {
        id: "light-card",
        label: "浅色卡片",
        patch: {
          bgColor: "#f5f7ff",
          bgOpacity: 90,
          borderRadius: 10,
          padding: 8,
          fontColor: "#2b3550",
        },
      },
      {
        id: "frameless",
        label: "简约白字",
        patch: { bgColor: "#141826", bgOpacity: 0, padding: 0 },
      },
    ],
    defaultConfig: () => ({
      format: "24h",
      showSeconds: true,
      showDate: true,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 4, y: 70, width: 30, height: 22, zIndex: 12 }),
    Stage: ClockPlugin,
    Panel: ClockPanel,
  },
  {
    id: "gift",
    label: "礼物互动",
    color: "#e878a0",
    icon: '<rect x="4.5" y="10" width="15" height="9.5" rx="1.4" /><path d="M12 10v9.5M4.5 13.5h15M12 10c-3.4 0-4.4-1.7-3.9-3 .5-1.4 2.4-1.2 3.9 3zm0 0c3.4 0 4.4-1.7 3.9-3-.5-1.4-2.4-1.2-3.9 3z" />',
    skins: [
      {
        id: "dark",
        label: "深色面板",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 10, padding: 8 },
      },
      {
        id: "light",
        label: "浅色面板",
        patch: {
          bgColor: "#f5f7ff",
          bgOpacity: 90,
          borderColor: "#f0c9d8",
          borderWidth: 1,
          borderRadius: 10,
          padding: 8,
          fontColor: "#2b3550",
        },
      },
    ],
    defaultConfig: () => ({ mappings: [], appearance: {} }),
    defaultGeometry: () => ({ x: 4, y: 4, width: 40, height: 26, zIndex: 12 }),
    Stage: GiftPlugin,
    Panel: GiftPanel,
  },
  {
    id: "subtitle",
    label: "AI 字幕",
    color: "#e8a23c",
    icon: '<rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="M7.5 10.2h6M7.5 13.4h9" />',
    skins: [
      {
        id: "subtitle-bar",
        label: "字幕条",
        patch: {
          bgColor: "#10131f",
          bgOpacity: 70,
          borderRadius: 8,
          padding: 8,
          fontFamily: '"Microsoft YaHei", sans-serif',
          fontColor: "#ffe9a8",
          fontSize: 1.2,
        },
      },
      {
        id: "card",
        label: "深色卡片",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 10, padding: 8 },
      },
      {
        id: "frameless",
        label: "无框白字",
        patch: { bgColor: "#141826", bgOpacity: 0, padding: 0 },
      },
    ],
    defaultConfig: () => ({ maxLines: 2, appearance: {} }),
    defaultGeometry: () => ({ x: 10, y: 84, width: 80, height: 12, zIndex: 12 }),
    Stage: SubtitlePlugin,
    Panel: SubtitlePanel,
  },
];

for (const plugin of BUILTIN_PLUGINS) {
  pluginRegistry.register(plugin);
}

export { pluginRegistry };
export { pluginContext, usePluginContext } from "./context";
