import { reactive } from "vue";
import { emit } from "@tauri-apps/api/event";

import { api } from "../api";
import type { Live2dModelInfo, Live2dUiState } from "../types";

export interface Live2dLinkage {
  /** TTS 播报时同步口型 */
  mouthSync: boolean;
  /** AI 生成回复时触发的表情（表情文件名去后缀，空为不触发） */
  aiReplyExpression: string;
  /** AI 生成回复时触发的动作（动作文件名去后缀，空为不触发） */
  aiReplyMotion: string;
  /** 直播事件 → 表情映射（member / follow / gift / like / chat，空为不触发） */
  eventExpressions: Record<string, string>;
  /** 直播事件 → 动作映射（member / follow / gift / like / chat，空为不触发） */
  eventMotions: Record<string, string>;
  /** 直播间装扮图层（皮套窗口内的装饰元素：背景图、贴图、视频、动效） */
  decorations: AvatarDecoration[];
  /** 角色手动视图：null = 自动适配窗口；x=水平位置%(50 居中)，y=相对自动位置的垂直偏移%（正向下），scale=相对自动缩放%(100=自动大小) */
  modelView: ModelView | null;
  /** 皮套窗口逻辑尺寸（宽×高 px），null = 默认 420×560；预览区按此比例显示 */
  windowSize: WindowSize | null;
}

/** Live2D 角色在皮套窗口内的手动视图参数 */
export interface ModelView {
  x: number;
  y: number;
  scale: number;
}

/** 皮套窗口逻辑尺寸 */
export interface WindowSize {
  width: number;
  height: number;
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
  /** image=静态图片 / video=视频背景 / effect=内置粒子动效 / text=艺术字 */
  kind: "image" | "video" | "effect" | "text";
  /** 展示名（默认取文件名、动效名或文字内容） */
  name: string;
  /** 图片/视频内容（dataURL，跨 webview 可直接渲染并随配置持久化）；effect/text 为空串 */
  src: string;
  /** effect 类型的动效预设 id（见 effects.ts），其余类型为空串 */
  effect: string;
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
        item.kind === "video" || item.kind === "effect" || item.kind === "text"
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
        role: (kind === "text" ? "overlay" : role) as AvatarDecoration["role"],
        name: typeof item.name === "string" && item.name ? item.name : `图层 ${index + 1}`,
        src: item.src as string,
        effect: typeof item.effect === "string" ? item.effect : "",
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
        x: clampPercent(item.x, 0),
        y: clampPercent(item.y, 0),
        width: clampPercent(item.width, 100),
        height: clampPercent(item.height, 100),
        zIndex: Math.round(Number(item.zIndex ?? 0)) || 0,
        opacity: Math.min(100, Math.max(0, Number(item.opacity ?? 100) || 100)),
        rotation: Math.min(360, Math.max(0, Math.round(Number(item.rotation ?? 0) || 0))),
        enabled: item.enabled !== false,
      };
    })
    .map((decor) =>
      // 背景角色强制铺满窗口（位置与尺寸锁定）
      decor.role === "background"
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

export function normalizeLinkage(raw: unknown): Live2dLinkage {
  const value = (raw ?? {}) as Partial<Live2dLinkage>;
  return {
    mouthSync: value.mouthSync !== false,
    aiReplyExpression: value.aiReplyExpression ?? "",
    aiReplyMotion: value.aiReplyMotion ?? "",
    eventExpressions: { ...(value.eventExpressions ?? {}) },
    eventMotions: { ...(value.eventMotions ?? {}) },
    decorations: normalizeDecorations(value.decorations),
    modelView: normalizeModelView(value.modelView),
    windowSize: normalizeWindowSize(value.windowSize),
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

/** 把最新舞台配置（图层 + 角色视图）推送到皮套窗口（窗口隐藏时事件可能丢失，显示窗口后需补推一次） */
export async function pushStageConfig(config: AvatarStageConfig): Promise<void> {
  await emit("avatar-stage", config);
}

let expressionGate = 0;

export async function triggerExpression(name: string, force = false): Promise<void> {
  if (!name) return;
  const now = Date.now();
  if (!force && now - expressionGate < 2500) return;
  expressionGate = now;
  await emit("avatar-expression", name);
}

export async function resetExpression(): Promise<void> {
  await emit("avatar-expression", "");
}

export async function triggerMotion(group: string): Promise<void> {
  if (!group) return;
  await emit("avatar-motion", group);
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

/** 直播事件触发映射表情与动作（member / follow / gift / like / chat） */
export async function fireEventExpression(eventType: string): Promise<void> {
  const linkage = currentLinkage();
  if (linkage.eventExpressions[eventType]) await triggerExpression(linkage.eventExpressions[eventType]);
  if (linkage.eventMotions[eventType]) await triggerMotion(linkage.eventMotions[eventType]);
}

/** AI 生成回复时触发映射的表情与动作 */
export async function fireAiReplyExpression(): Promise<void> {
  const linkage = currentLinkage();
  if (linkage.aiReplyExpression) await triggerExpression(linkage.aiReplyExpression, true);
  if (linkage.aiReplyMotion) await triggerMotion(linkage.aiReplyMotion);
}
