import { reactive } from "vue";
import { emit, listen } from "@tauri-apps/api/event";

import { api } from "../api";
import type { Live2dModelInfo, Live2dUiState } from "../types";
import { allChannels } from "./acting/emotions";
import {
  DEFAULT_ACTING_SETTINGS,
  type ActingChannel,
  type ActingPlan,
  type ActingSettings,
  type ChannelValues,
  type CustomEmotionPreset,
} from "./acting/types";
import { normalizeBehaviorSettings, type BehaviorSettings } from "./behaviors/types";
import { normalizeFlameConfig, type FlameEffectConfig } from "./flame/types";

export interface Live2dLinkage {
  /** TTS 播报时同步口型 */
  mouthSync: boolean;
  /**
   * 表情调度模式（互斥二选一）：
   * mechanical = 机械式（事件映射 + AI 回复映射的表情自动触发）；
   * ai = AI 全接管（AI 自主表情动作调度系统，上线后生效）
   */
  dispatchMode: "mechanical" | "ai";
  /** 预设表情 AI 调度：开启后由 AI 决定回复/事件使用哪个预设表情，关闭则完全不驱动表情 */
  presetAiDispatch: boolean;
  /** AI 生成回复时触发的表情（表情文件名去后缀，空为不触发） */
  aiReplyExpression: string;
  /** 直播事件 → 表情映射（member / follow / gift / like / chat，空为不触发） */
  eventExpressions: Record<string, string>;
  /** 直播间装扮场景预设：每个场景独立保存一套装扮元素，首位场景为启动默认 */
  decorationScenes: DecorationScene[];
  /** 当前激活的场景 id（运行期状态；每次打开软件都会恢复到第一位场景） */
  activeSceneId: string;
  /** 直播间装扮图层（= 当前激活场景的 decorations，共享同一数组引用） */
  decorations: AvatarDecoration[];
  /** 角色手动视图：null = 自动适配窗口；x=水平位置%(50 居中)，y=相对自动位置的垂直偏移%（正向下），scale=相对自动缩放%(100=自动大小) */
  modelView: ModelView | null;
  /** 皮套窗口逻辑尺寸（宽×高 px），null = 默认 768×432（16:9）；预览区按此比例显示 */
  windowSize: WindowSize | null;
  /** 皮套窗口尺寸模式：free = 自定义（可自由改宽高）；其余为锁定的比例，拖拽只能等比缩放 */
  windowRatio: WindowRatioId;
  /** AI 拟人驱动设置（阶段一新增，向后兼容） */
  acting: ActingSettings;
  /** 用户新建或覆盖的语义情绪预设 */
  customEmotions: CustomEmotionPreset[];
  /** 行为插件：事件 → 可编排表演（阶段三新增，向后兼容） */
  behaviors: BehaviorSettings;
}

/** Live2D 角色在皮套窗口内的手动视图参数 */
export interface ModelView {
  x: number;
  y: number;
  scale: number;
}

/** 直播间装扮场景预设 */
export interface DecorationScene {
  id: string;
  name: string;
  /** 可选：该场景绑定的直播画面比例（如 9:16 竖屏 / 16:9 横屏） */
  ratio?: WindowRatioId;
  /** 该场景保存的整套装扮元素 */
  decorations: AvatarDecoration[];
}

/** 皮套窗口逻辑尺寸 */
export interface WindowSize {
  width: number;
  height: number;
}

/** 皮套窗口尺寸模式：free = 自定义（拖拽可自由改宽高）；其余为锁定比例（拖拽只能等比缩放） */
export type WindowRatioId = "free" | "4:3" | "16:9" | "1:1" | "9:16";

/** 锁比例预设（宽 : 高）；「自定义」不在列表中，首位为默认比例 */
export const WINDOW_RATIOS: { id: Exclude<WindowRatioId, "free">; w: number; h: number }[] = [
  { id: "16:9", w: 16, h: 9 },
  { id: "4:3", w: 4, h: 3 },
  { id: "1:1", w: 1, h: 1 },
  { id: "9:16", w: 9, h: 16 },
];

/** 兼容旧配置：缺省或非法值一律按 16:9（默认展示比例）处理 */
export function normalizeWindowRatio(raw: unknown): WindowRatioId {
  if (raw === "free") return "free";
  return WINDOW_RATIOS.some((item) => item.id === raw) ? (raw as WindowRatioId) : "16:9";
}

/** 锁比例时的宽/高；自定义返回 null */
export function ratioAspect(id: WindowRatioId): number | null {
  const preset = WINDOW_RATIOS.find((item) => item.id === id);
  return preset ? preset.w / preset.h : null;
}

/**
 * 把尺寸按比例吸附到合法范围：先按宽推高；横屏比例（16:9/4:3）在窄宽下
 * 高度会低于 360 的下限，此时改按高度反推宽度，保证高宽比不变。
 */
export function snapToRatio(size: WindowSize, id: WindowRatioId): WindowSize {
  const aspect = ratioAspect(id);
  if (!aspect) return size;
  let width = Math.min(3840, Math.max(280, Math.round(size.width)));
  let height = Math.round(width / aspect);
  if (height < 360) {
    height = 360;
    width = Math.round(height * aspect);
  } else if (height > 3840) {
    height = 3840;
    width = Math.round(height * aspect);
  }
  width = Math.min(3840, Math.max(280, width));
  height = Math.round(width / aspect);
  if (height < 360 || height > 3840) {
    height = Math.min(3840, Math.max(360, Math.round(height)));
    width = Math.round(height * aspect);
  }
  return { width, height };
}

/** 推送给皮套窗口的舞台配置（图层 + 角色视图） */
export interface AvatarStageConfig {
  decorations: AvatarDecoration[];
  modelView: ModelView | null;
}

export function normalizeModelView(raw: unknown): ModelView | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<ModelView>;
  const x = Number(value.x);
  const y = Number(value.y);
  const scale = Number(value.scale);
  if (![x, y, scale].every(Number.isFinite)) return null;
  return {
    x: Math.min(100, Math.max(0, Math.round(x * 10) / 10)),
    y: Math.min(100, Math.max(-100, Math.round(y * 10) / 10)),
    scale: Math.min(400, Math.max(10, Math.round(scale * 10) / 10)),
  };
}

export function normalizeWindowSize(raw: unknown): WindowSize | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<WindowSize>;
  const width = Math.round(Number(value.width));
  const height = Math.round(Number(value.height));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < 280 || height < 360 || width > 3840 || height > 3840) return null;
  return { width, height };
}

/** 直播间装扮图层：位置与尺寸均为相对皮套窗口的百分比，窗口缩放时自动跟随 */
export interface AvatarDecoration {
  id: string;
  /** image=静态图片 / video=视频背景 / effect=内置粒子动效 / text=艺术字 / plugin=功能插件 */
  kind: "image" | "video" | "effect" | "text" | "plugin";
  /** 展示名（默认取文件名、动效名或文字内容） */
  name: string;
  /** 图片/视频内容（dataURL，跨 webview 可直接渲染并随配置持久化）；effect/text 为空串 */
  src: string;
  /** effect 类型的动效预设 id（见 effects.ts），其余类型为空串 */
  effect: string;
  /** effect 类型：粒子大小倍率（0.4-2.5，缺省 1=原始大小），只影响飘落物/星星等粒子尺寸 */
  effectScale?: number;
  /** effect === "flame" 类型：人物火焰专属配置（层级、头部/躯干/下身局部权重、形态与配色） */
  flameConfig?: FlameEffectConfig;
  /** text 类型的文字内容，其余类型为空串 */
  text: string;
  /** text 类型：文字颜色（#rrggbb） */
  color: string;
  /** text 类型：字号（占窗口高度的百分比，1-40） */
  fontSize: number;
  /** text 类型：字体（CSS font-family 字符串，空串 = 跟随应用默认字体） */
  fontFamily: string;
  /** text 类型：描边颜色（空串 = 无描边） */
  strokeColor: string;
  /** text 类型：描边宽度（px，0 = 无描边） */
  strokeWidth: number;
  /** text 类型：是否加粗 */
  bold: boolean;
  /** plugin 类型：插件唯一标识（见 plugins/registry.ts，未注册时画布显示占位提示） */
  pluginId?: string;
  /** plugin 类型：插件专属配置数据 */
  pluginConfig?: Record<string, unknown>;
  /** plugin 类型：当前使用的皮肤 id（插件注册表 skins 之一） */
  skinId?: string;
  /** 图片/视频的角色：background=背景（强制铺满、锁定位置尺寸）/ overlay=贴图（可自由编辑）；text 固定 overlay */
  role: "background" | "overlay";
  /** 左上角位置（0-100，占窗口宽高百分比）；text 为文字块左上角 */
  x: number;
  y: number;
  /** 尺寸（0-100，占窗口宽高百分比）；text 类型忽略（自适应内容） */
  width: number;
  height: number;
  /** 层级：Live2D 画布固定为 10，小于 10 在角色下方（背景），大于 10 在角色上方 */
  zIndex: number;
  /** 不透明度（0-100） */
  opacity: number;
  /** 旋转角度（0-360 度） */
  rotation: number;
  enabled: boolean;
}

export function normalizeDecorations(raw: unknown): AvatarDecoration[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Partial<AvatarDecoration> =>
        !!item && typeof item === "object" && typeof (item as AvatarDecoration).src === "string",
    )
    .map((item, index) => {
      const role = item.role === "background" ? "background" : "overlay";
      const kind: AvatarDecoration["kind"] =
        item.kind === "video" || item.kind === "effect" || item.kind === "text" || item.kind === "plugin"
          ? item.kind
          : "image";
      const color = typeof item.color === "string" && /^#[0-9a-fA-F]{6}$/.test(item.color)
        ? item.color
        : "#ffffff";
      const strokeColor =
        typeof item.strokeColor === "string" && /^#[0-9a-fA-F]{6}$/.test(item.strokeColor)
          ? item.strokeColor
          : "";
      return {
        id: typeof item.id === "string" && item.id ? item.id : `decor-${Date.now()}-${index}`,
        kind,
        role: (kind === "text" || kind === "plugin" ? "overlay" : role) as AvatarDecoration["role"],
        name: typeof item.name === "string" && item.name ? item.name : `图层 ${index + 1}`,
        src: item.src as string,
        effect: typeof item.effect === "string" ? item.effect : "",
        effectScale: clampNum(item.effectScale, 0.4, 2.5, 1),
        ...(kind === "effect" && item.effect === "flame"
          ? { flameConfig: normalizeFlameConfig(item.flameConfig) }
          : {}),
        text: typeof item.text === "string" ? item.text : "",
        color,
        fontSize: clampNum(item.fontSize, 1, 40, 8),
        fontFamily:
          typeof item.fontFamily === "string" && item.fontFamily.length < 120
            ? item.fontFamily
            : "",
        strokeColor,
        strokeWidth: clampNum(item.strokeWidth, 0, 12, 0),
        bold: item.bold === true,
        pluginId: (() => {
          const rawPluginId =
            kind === "plugin" && typeof item.pluginId === "string" ? item.pluginId : "";
          return rawPluginId === "gift-menu" ? "gift" : rawPluginId;
        })(),
        pluginConfig:
          kind === "plugin" && item.pluginConfig && typeof item.pluginConfig === "object"
            ? { ...item.pluginConfig }
            : {},
        skinId: kind === "plugin" && typeof item.skinId === "string" ? item.skinId : "",
        x: clampPercent(item.x, 0),
        y: clampPercent(item.y, 0),
        width: clampPercent(item.width, 100),
        height: clampPercent(item.height, 100),
        zIndex: Math.round(Number(item.zIndex ?? 0)) || 0,
        opacity: clampNum(item.opacity, 0, 100, 100),
        rotation: Math.min(360, Math.max(0, Math.round(Number(item.rotation ?? 0) || 0))),
        enabled: item.enabled !== false,
      };
    })
    .map((decor) =>
      // 背景角色与人物火焰强制铺满窗口（位置与尺寸锁定）
      decor.role === "background" || (decor.kind === "effect" && decor.effect === "flame")
        ? { ...decor, x: 0, y: 0, width: 100, height: 100 }
        : decor,
    );
}

function clampPercent(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(100, Math.max(0, Math.round(num * 100) / 100));
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num * 10) / 10));
}

export const live2dStore = reactive({
  state: null as Live2dUiState | null,
  loading: false,
});

/** 场景预设规范化：无场景配置时默认 3 个空场景；旧版顶层 decorations 迁移进场景一 */
export function normalizeScenes(raw: unknown, legacyDecorations: unknown): DecorationScene[] {
  if (Array.isArray(raw) && raw.length) {
    const scenes = raw
      .filter((item): item is Partial<DecorationScene> => !!item && typeof item === "object")
      .map((item, index) => {
        const ratio =
          typeof item.ratio === "string" &&
          (item.ratio === "free" || WINDOW_RATIOS.some((r) => r.id === item.ratio))
            ? (item.ratio as WindowRatioId)
            : undefined;
        return {
          id: typeof item.id === "string" && item.id ? item.id : `scene-${Date.now()}-${index}`,
          name: typeof item.name === "string" && item.name ? item.name : `场景${index + 1}`,
          ...(ratio ? { ratio } : {}),
          decorations: normalizeDecorations(item.decorations),
        };
      });
    if (scenes.length) return scenes;
  }
  return [
    { id: `scene-${Date.now()}-1`, name: "场景一", decorations: normalizeDecorations(legacyDecorations) },
    { id: `scene-${Date.now()}-2`, name: "场景二", decorations: [] },
    { id: `scene-${Date.now()}-3`, name: "场景三", decorations: [] },
  ];
}

export function normalizeActingSettings(raw: unknown): ActingSettings {
  const value = (raw ?? {}) as Partial<ActingSettings>;
  const channels = (value.channels ?? {}) as Partial<ActingSettings["channels"]>;
  return {
    enabled: value.enabled === true,
    idleLifeEnabled: value.idleLifeEnabled !== false,
    intensity: clamp01(Number(value.intensity) ?? DEFAULT_ACTING_SETTINGS.intensity),
    channels: {
      blink: channels.blink !== false,
      gaze: channels.gaze !== false,
      brows: channels.brows !== false,
      mouthForm: channels.mouthForm !== false,
      head: channels.head !== false,
      body: channels.body !== false,
      ears: channels.ears !== false,
      breath: channels.breath !== false,
    },
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ACTING_SETTINGS.intensity;
  return Math.min(1, Math.max(0, value));
}

export interface NormalizeLinkageOptions {
  /**
   * 保留持久化的当前场景。主窗口启动时固定回到第一位场景（默认 false），
   * 皮套窗口等外部读者必须传 true，否则切到场景二后打开直播窗口仍显示场景一。
   */
  preserveScene?: boolean;
}

const VALID_ACTING_CHANNELS: ReadonlySet<ActingChannel> = new Set(allChannels());

/** 规范化自定义语义情绪预设：过滤空 ID/名称，通道数值钳制在 [-1, 1]。 */
export function normalizeCustomEmotions(raw: unknown): CustomEmotionPreset[] {
  if (!Array.isArray(raw)) return [];
  const result: CustomEmotionPreset[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<CustomEmotionPreset>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const channels: ChannelValues = {};
    if (item.channels && typeof item.channels === "object") {
      for (const [k, v] of Object.entries(item.channels)) {
        const channel = k as ActingChannel;
        if (!VALID_ACTING_CHANNELS.has(channel)) continue;
        if (typeof v === "number" && Number.isFinite(v)) {
          channels[channel] = Math.min(1, Math.max(-1, Math.round(v * 1000) / 1000));
        }
      }
    }
    result.push({ id, label: label.slice(0, 24), channels });
  }
  return result;
}

export function normalizeLinkage(
  raw: unknown,
  options: NormalizeLinkageOptions = {},
): Live2dLinkage {
  const value = (raw ?? {}) as Partial<Live2dLinkage>;
  const scenes = normalizeScenes(value.decorationScenes, value.decorations);
  const persistedScene = options.preserveScene
    ? scenes.find((scene) => scene.id === value.activeSceneId)
    : undefined;
  const activeScene = persistedScene ?? scenes[0];
  return {
    mouthSync: value.mouthSync !== false,
    // 旧版双开关配置迁移：AI 自主开关曾开启过则视为 AI 接管
    // 机械调度已下线，固定为 AI 全托管
    dispatchMode: "ai",
    presetAiDispatch: value.presetAiDispatch !== false,
    aiReplyExpression: value.aiReplyExpression ?? "",
    eventExpressions: { ...(value.eventExpressions ?? {}) },
    decorationScenes: scenes,
    // 主窗口打开软件始终恢复第一位场景；当前装扮直接指向它的数组（共享引用，编辑实时落进场景）
    activeSceneId: activeScene?.id ?? "",
    decorations: activeScene?.decorations ?? [],
    modelView: normalizeModelView(value.modelView),
    windowSize: normalizeWindowSize(value.windowSize),
    windowRatio: normalizeWindowRatio(value.windowRatio),
    acting: normalizeActingSettings(value.acting),
    customEmotions: normalizeCustomEmotions(value.customEmotions),
    behaviors: normalizeBehaviorSettings(value.behaviors),
  };
}

export function currentLinkage(): Live2dLinkage {
  return normalizeLinkage(live2dStore.state?.linkage);
}

export async function loadLive2dState(force = false): Promise<Live2dUiState | null> {
  if (live2dStore.loading || (live2dStore.state && !force)) return live2dStore.state;
  live2dStore.loading = true;
  try {
    live2dStore.state = await api.getLive2dState();
  } finally {
    live2dStore.loading = false;
  }
  return live2dStore.state;
}

export async function persistLive2d(currentModelId: string, linkage: Live2dLinkage): Promise<void> {
  await api.saveLive2dState(currentModelId, linkage);
  if (live2dStore.state) {
    live2dStore.state.currentModelId = currentModelId;
    live2dStore.state.linkage = linkage;
  }
}

export function stemOf(rel: string): string {
  const file = rel.split("/").pop() ?? rel;
  return file.replace(/\.(motion3|exp3)\.json$/i, "").replace(/\.json$/i, "");
}

/** 模型目录内文件通过本机桥接服务访问（带 CORS，供 WebView fetch / WebGL 贴图） */
export function modelFileUrl(state: Live2dUiState, info: Live2dModelInfo, rel: string): string {
  const dir = info.id.split("/").map(encodeURIComponent).join("/");
  const file = rel.split("/").map(encodeURIComponent).join("/");
  return `${state.bridgeBase}/live2d/${dir}/${file}`;
}

export async function loadAvatarModel(id: string): Promise<void> {
  await emit("avatar-load-model", id);
}

/**
 * 通知皮套窗口舞台配置已更新。只发轻量脏标记、不携带配置本体——
 * 跨 WebView 推送含 dataURL 的整包事件会被静默丢弃；皮套窗口收到标记后
 * 主动拉取持久化配置（推轻量事件 + 拉取式同步）。
 */
export async function pushStageConfig(config: AvatarStageConfig): Promise<void> {
  void config; // 保留签名兼容既有调用点；实际同步由皮套窗口主动拉取
  await emit("avatar-stage-dirty");
}

/**
 * 通知皮套窗口当前尺寸模式：锁比例时它只能等比缩放，只有 free（自定义）
 * 才允许自由拉伸。只发一个短字符串，不受大事件体积限制。
 */
export async function pushWindowRatio(id: WindowRatioId): Promise<void> {
  await emit("avatar-window-ratio", id);
}

let expressionGate = 0;

export interface AvatarExpressionEvent {
  name: string;
  /** true=直播互动触发，几秒后自动淡回默认表情；false=手动检查，常驻不还原 */
  autoRevert: boolean;
  /** 统一回复队列 taskId：表演结束回执按它归属（手动预览为空） */
  taskId?: string;
}

/** 触发表情；autoRevert 仅直播互动触发时置 true（手动检查点了就常驻看效果） */
export async function triggerExpression(name: string, force = false, autoRevert = false, taskId?: string): Promise<void> {
  if (!name) return;
  const now = Date.now();
  if (!force && now - expressionGate < 2500) return;
  expressionGate = now;
  await emit("avatar-expression", { name, autoRevert, taskId } satisfies AvatarExpressionEvent);
}

export async function resetExpression(): Promise<void> {
  await emit("avatar-expression", { name: "", autoRevert: false } satisfies AvatarExpressionEvent);
}

/** 一键初始化人物姿态/表情/动作并清掉残留图层，同步作用于装扮台预览与皮套窗口 */
export async function resetAvatarPose(): Promise<void> {
  await emit("avatar-reset");
}

export interface AvatarMotionEvent {
  group: string;
  /** 统一回复队列 taskId：表演结束回执按它归属（手动预览为空） */
  taskId?: string;
}

export async function triggerMotion(group: string, taskId?: string): Promise<void> {
  if (!group) return;
  await emit("avatar-motion", { group, taskId } satisfies AvatarMotionEvent);
}

/** 触发皮肤视频舞蹈（双端同步替身起舞） */
export async function triggerDance(danceId: string, taskId?: string): Promise<void> {
  if (!danceId) return;
  await emit("avatar-dance-play", { danceId, taskId });
}

/** 停止当前正在播放的视频舞蹈并淡回 Live2D */
export async function stopDance(): Promise<void> {
  await emit("avatar-dance-stop");
}

let lastSpeaking = false;
/** 正在播音的语音队列数（弹幕播报队列 + 助手回复队列）：口型以「任一队列在播」为准 */
let activeSpeechQueues = 0;

async function syncSpeaking(): Promise<void> {
  let active = activeSpeechQueues > 0;
  if (!currentLinkage().mouthSync) active = false;
  if (lastSpeaking === active) return;
  lastSpeaking = active;
  await emit("avatar-speaking", active);
}

/** 某个语音队列开始播音（每个播报轮次只调一次，见调用方 latch） */
export async function avatarSpeechStarted(): Promise<void> {
  activeSpeechQueues += 1;
  await syncSpeaking();
}

/** 某个语音队列整轮播完 */
export async function avatarSpeechEnded(): Promise<void> {
  activeSpeechQueues = Math.max(0, activeSpeechQueues - 1);
  await syncSpeaking();
}

/** 直播事件触发映射表情（member / follow / gift / like / chat）：表情几秒后自动淡回默认；机械式动作联动已移除 */
export async function fireEventExpression(eventType: string): Promise<void> {
  const linkage = currentLinkage();
  if (linkage.dispatchMode !== "mechanical") return;
  if (linkage.eventExpressions[eventType]) await triggerExpression(linkage.eventExpressions[eventType], false, true);
}

/** 当前模型可用的动作 / 表情名（主窗扫描结果注入；AI 语义表演与主播手动选择的候选清单） */
let modelCatalog: { motions: string[]; expressions: string[] } = { motions: [], expressions: [] };

export function setModelCatalog(motions: string[], expressions: string[]): void {
  modelCatalog = { motions: [...motions], expressions: [...expressions] };
}

/** 当前模型清单（主播互动面板的手动表演候选） */
export function getModelCatalog(): { motions: string[]; expressions: string[] } {
  return { motions: [...modelCatalog.motions], expressions: [...modelCatalog.expressions] };
}

/** 统一回复队列分发的语义表演（已按白名单校验/收敛） */
export interface SemanticPerformance {
  emotion: string;
  expression?: string | null;
  motion?: string | null;
  dance?: string | null;
  intensity: number;
  /** 阶段二：AI 语义表演计划（gaze/gesture/beats） */
  acting?: ActingPlan | null;
}

/** 统一回复队列分发的表演事件负载（assistant-performance） */
export interface AssistantPerformancePayload {
  taskId: string;
  source: string;
  sceneId?: string | null;
  performance?: SemanticPerformance | null;
}

function sourceToEventKey(source: string): string {
  // 队列来源 → 机械映射的事件键（member/follow/gift/like/chat）
  if (source === "member" || source === "follow") return "member";
  if (source === "gift") return "gift";
  if (source === "like") return "like";
  if (source === "chat" || source === "level_up") return "chat";
  return "";
}

/** 皮套窗口回执：某 taskId 的某个表演部件播放结束 */
interface PerformanceFinishedEvent {
  taskId: string;
  part: "motion" | "expression" | "dance";
}

/** 进行中表演：等待皮套窗口回执结束后向队列 ack ended */
interface PendingPerformance {
  taskId: string;
  remaining: Set<string>;
  safetyTimer: number;
}

const pendingPerformances = new Map<string, PendingPerformance>();
let performanceListenerStarted = false;

/** 结束回执安全兜底：皮套窗口丢失结束事件时也不能让任务卡在播报中 */
const PERFORMANCE_SAFETY_MS = 9_000;

function finishPerformancePart(taskId: string, part: string): void {
  const pending = pendingPerformances.get(taskId);
  if (!pending) return;
  pending.remaining.delete(part);
  if (pending.remaining.size > 0) return;
  window.clearTimeout(pending.safetyTimer);
  pendingPerformances.delete(taskId);
  void api.ackReplyOutput(taskId, "avatar", "ok", "表演完成");
}

/**
 * 启动表演结束回执监听（LiveAssistant 挂载时调用一次）。
 * 皮套窗口播完动作/表情淡回后回执 avatar-performance-finished，这里按 taskId 收敛。
 */
export async function initPerformanceAckLoop(): Promise<void> {
  if (performanceListenerStarted) return;
  performanceListenerStarted = true;
  await listen<PerformanceFinishedEvent>("avatar-performance-finished", (event) => {
    finishPerformancePart(event.payload.taskId, event.payload.part);
  });
}

function beginPerformancePart(
  taskId: string,
  part: "motion" | "expression" | "dance",
  timeoutMs = PERFORMANCE_SAFETY_MS,
): void {
  let pending = pendingPerformances.get(taskId);
  if (!pending) {
    pending = {
      taskId,
      remaining: new Set(),
      safetyTimer: window.setTimeout(() => {
        // 安全兜底：超时未收到结束事件也放行任务，避免队列卡死
        const stale = pendingPerformances.get(taskId);
        if (!stale) return;
        pendingPerformances.delete(taskId);
        void api.ackReplyOutput(taskId, "avatar", "ok", "表演结束回执超时，按完成处理");
      }, timeoutMs),
    };
    pendingPerformances.set(taskId, pending);
  }
  pending.remaining.add(part);
}

export async function handleAssistantPerformance(payload: AssistantPerformancePayload): Promise<void> {
  const performance = payload.performance ?? null;
  const linkage = currentLinkage();
  // 「预设表情AI调度」关闭时，AI 不再驱动任何预设表情（动作与拟人微表情照常）
  const expression = linkage.presetAiDispatch ? performance?.expression?.trim() || "" : "";
  const motion = performance?.motion?.trim() || "";
  const rawDance = performance?.dance?.trim() || "";
  const currentDances =
    live2dStore.state?.models.find((m) => m.id === live2dStore.state?.currentModelId)?.dances ?? [];
  const matchedDance = rawDance
    ? currentDances.find((d) => d.id === rawDance || d.name === rawDance) ?? null
    : null;
  const acting = performance?.acting ?? null;
  const emotion = performance?.emotion?.trim() || "neutral";
  const intensity = typeof performance?.intensity === "number" ? performance.intensity : 0.6;
  if (matchedDance) {
    beginPerformancePart(payload.taskId, "dance", 60_000);
    await triggerDance(matchedDance.id, payload.taskId);
    void api.ackReplyOutput(payload.taskId, "avatar", "started");
    return;
  }
  if (acting || emotion !== "neutral") {
    await emit("avatar-acting-plan", {
      taskId: payload.taskId,
      acting: acting ?? { gaze: "audience", gesture: "none", beats: [] },
      emotion,
      intensity,
    });
  }
  if (!expression && !motion) {
    const mapped = linkage.presetAiDispatch ? linkage.aiReplyExpression : "";
    if (mapped) {
      await triggerExpression(mapped, false, true);
      void api.ackReplyOutput(payload.taskId, "avatar", "started");
      window.setTimeout(() => {
        void api.ackReplyOutput(payload.taskId, "avatar", "ok", "默认表情完成");
      }, 4_000);
      return;
    }
    void api.ackReplyOutput(payload.taskId, "avatar", "skipped", "无表演");
    return;
  }
  if (expression) beginPerformancePart(payload.taskId, "expression");
  if (motion) beginPerformancePart(payload.taskId, "motion");
  if (expression) await triggerExpression(expression, true, true, payload.taskId);
  if (motion) await triggerMotion(motion, payload.taskId);
  void api.ackReplyOutput(payload.taskId, "avatar", "started");
}

