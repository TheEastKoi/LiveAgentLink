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

let lastSpeaking: boolean | null = null;

export async function setAvatarSpeaking(speaking: boolean): Promise<void> {
  if (!currentLinkage().mouthSync) speaking = false;
  if (lastSpeaking === speaking) return;
  lastSpeaking = speaking;
  await emit("avatar-speaking", speaking);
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
