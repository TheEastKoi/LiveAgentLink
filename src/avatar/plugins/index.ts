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
import DanceQueuePanel from "./DanceQueuePanel.vue";
import DanceQueuePlugin from "./DanceQueuePlugin.vue";
import GiftPanel from "./GiftPanel.vue";
import GiftPlugin from "./GiftPlugin.vue";
import GoalBarPanel from "./GoalBarPanel.vue";
import GoalBarPlugin from "./GoalBarPlugin.vue";
import { defaultGoalBarConfig } from "./goalBar";
import GazeFollowPanel from "./GazeFollowPanel.vue";
import GazeFollowPlugin from "./GazeFollowPlugin.vue";
import PollBattlePanel from "./PollBattlePanel.vue";
import PollBattlePlugin from "./PollBattlePlugin.vue";
import SongListPanel from "./SongListPanel.vue";
import SongListPlugin from "./SongListPlugin.vue";
import SubtitlePanel from "./SubtitlePanel.vue";
import SubtitlePlugin from "./SubtitlePlugin.vue";
import VipSpotlightPanel from "./VipSpotlightPanel.vue";
import VipSpotlightPlugin from "./VipSpotlightPlugin.vue";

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
        id: "dark-neon",
        label: "霓虹暗底",
        patch: {
          bgType: "gradient",
          bgColor: "#14182a",
          bgColor2: "#261b3a",
          bgOpacity: 80,
          borderType: "solid",
          borderColor: "#ff922b",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
        },
      },
      {
        id: "dark",
        label: "深色面板",
        patch: { bgColor: "#141826", bgOpacity: 72, borderRadius: 10, padding: 8 },
      },
      {
        id: "light-card",
        label: "浅色卡片",
        patch: {
          bgColor: "#f8f9ff",
          bgOpacity: 92,
          borderType: "solid",
          borderColor: "#f0c9d8",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
          fontColor: "#2b3550",
        },
      },
      {
        id: "glass-frameless",
        label: "无框透明",
        patch: { bgType: "none", bgOpacity: 0, borderType: "none", padding: 4 },
      },
    ],
    defaultConfig: () => ({
      title: "礼物互动",
      showTriggers: true,
      maxItems: 7,
      showKeywords: true,
      compact: false,
      showName: true,
      mappings: [],
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 4, y: 14, width: 32, height: 28, zIndex: 12 }),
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
  {
    id: "gaze-follow",
    label: "眼神跟随",
    color: "#38bdf8",
    icon: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" /><circle cx="12" cy="12" r="2.8" />',
    skins: [
      {
        id: "invisible",
        label: "直播隐藏（推荐）",
        patch: { bgType: "none", bgOpacity: 0, borderType: "none", padding: 6 },
      },
      {
        id: "badge",
        label: "状态角标",
        patch: { bgColor: "#141826", bgOpacity: 68, borderRadius: 10, padding: 6 },
      },
    ],
    defaultConfig: () => ({
      mode: "global",
      eyeStrength: 1,
      headFollow: true,
      headStrength: 0.45,
      earFollow: true,
      invertX: false,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 4, y: 4, width: 22, height: 10, zIndex: 12 }),
    Stage: GazeFollowPlugin,
    Panel: GazeFollowPanel,
  },
  {
    id: "goal-bar",
    label: "全民充能条",
    color: "#f06595",
    icon: '<rect x="3.5" y="8" width="17" height="8" rx="4" /><path d="M6.5 12h9" />',
    skins: [
      {
        id: "cyber-energy",
        label: "赛博充能",
        patch: {
          bgType: "gradient",
          bgColor: "#13172b",
          bgColor2: "#2a1a42",
          bgOpacity: 82,
          borderType: "gradient",
          borderColor: "#4dabf7",
          borderColor2: "#f06595",
          borderWidth: 2,
          borderRadius: 14,
          padding: 10,
        },
      },
      {
        id: "fire-fever",
        label: "烈焰觉醒",
        patch: {
          bgType: "gradient",
          bgColor: "#261111",
          bgColor2: "#441a10",
          bgOpacity: 84,
          borderType: "solid",
          borderColor: "#ff922b",
          borderWidth: 2,
          borderRadius: 14,
          padding: 10,
        },
      },
      {
        id: "minimal-bar",
        label: "极简透明",
        patch: { bgColor: "#101424", bgOpacity: 55, borderType: "none", borderRadius: 12, padding: 8 },
      },
    ],
    defaultConfig: () => ({
      ...defaultGoalBarConfig(),
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 20, y: 4, width: 60, height: 11, zIndex: 12 }),
    Stage: GoalBarPlugin,
    Panel: GoalBarPanel,
  },
  {
    id: "dance-queue",
    label: "舞蹈点播台",
    color: "#e86aa0",
    icon: '<circle cx="12" cy="5.5" r="2" /><path d="M12 7.5v5.2l3.4 4.8M12 12.7l-3.4 4.8M7.5 10.5l4.5-1.5 4.5 1.5" />',
    skins: [
      {
        id: "neon-stage",
        label: "霓虹舞台",
        patch: {
          bgType: "gradient",
          bgColor: "#1a122e",
          bgColor2: "#2e1538",
          bgOpacity: 82,
          borderType: "solid",
          borderColor: "#f06595",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
        },
      },
      {
        id: "light-card",
        label: "浅色卡片",
        patch: {
          bgColor: "#fff8fc",
          bgOpacity: 92,
          borderType: "solid",
          borderColor: "#fcc2d7",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
          fontColor: "#2b3550",
        },
      },
      {
        id: "glass-minimal",
        label: "极简透明",
        patch: { bgColor: "#141826", bgOpacity: 45, borderType: "none", borderRadius: 10, padding: 6 },
      },
    ],
    defaultConfig: () => ({
      title: "舞台点舞队列",
      maxRows: 4,
      vipDiamondThreshold: 50,
      allowPriorityJump: true,
      allowChatRequest: false,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 64, y: 14, width: 32, height: 26, zIndex: 12 }),
    Stage: DanceQueuePlugin,
    Panel: DanceQueuePanel,
  },
  {
    id: "poll-battle",
    label: "投票拔河",
    color: "#38bdf8",
    icon: '<path d="M5 17V9M12 17V5M19 17v-7" /><path d="M4 20h16" />',
    skins: [
      {
        id: "neon-dark",
        label: "深色霓虹",
        patch: {
          bgColor: "#141826",
          bgOpacity: 82,
          borderType: "solid",
          borderColor: "#38bdf8",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
        },
      },
      {
        id: "light-clean",
        label: "浅色简约",
        patch: {
          bgColor: "#f5f7ff",
          bgOpacity: 92,
          borderType: "solid",
          borderColor: "#bae6fd",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
          fontColor: "#1e293b",
        },
      },
    ],
    defaultConfig: () => ({
      mode: "poll",
      title: "下一支舞跳什么？",
      optionsText: "极乐净土\n科目三\n爱你",
      leftLabel: "天使阵营",
      rightLabel: "恶魔阵营",
      leftKeywords: "玫瑰,小心心,荧光棒,天使",
      rightKeywords: "火箭,跑车,番茄,恶魔",
      durationSec: 45,
      allowVoteSwitch: false,
      battleStepPerGift: 5,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 4, y: 42, width: 38, height: 22, zIndex: 12 }),
    Stage: PollBattlePlugin,
    Panel: PollBattlePanel,
  },
  {
    id: "vip-spotlight",
    label: "VIP荣耀位",
    color: "#facc15",
    icon: '<path d="M4 17l2-9 6 4 6-4 2 9z" /><path d="M5 20h14" />',
    skins: [
      {
        id: "gold-dark",
        label: "黑金皇冠",
        patch: {
          bgType: "gradient",
          bgColor: "#1d1812",
          bgColor2: "#2c2212",
          bgOpacity: 84,
          borderType: "solid",
          borderColor: "#facc15",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
        },
      },
      {
        id: "ivory-gold",
        label: "象牙金边",
        patch: {
          bgColor: "#fffbeb",
          bgOpacity: 92,
          borderType: "solid",
          borderColor: "#fde047",
          borderWidth: 1,
          borderRadius: 12,
          padding: 10,
          fontColor: "#422006",
        },
      },
    ],
    defaultConfig: () => ({
      title: "本场 VIP 荣耀榜",
      minSpotlightDiamonds: 50,
      cardHoldSec: 6,
      showReturningFan: true,
      appearance: {},
    }),
    defaultGeometry: () => ({ x: 4, y: 4, width: 32, height: 22, zIndex: 12 }),
    Stage: VipSpotlightPlugin,
    Panel: VipSpotlightPanel,
  },
];

for (const plugin of BUILTIN_PLUGINS) {
  pluginRegistry.register(plugin);
}

export { pluginRegistry };
export { pluginContext, usePluginContext } from "./context";
