import { emit, listen } from "@tauri-apps/api/event";

import { api } from "../../api";
import type { Live3dModelInfo, Live3dUiState } from "../../types";
import { normalizeLive3dPerformance, type Live3dPerformance } from "./core/performance";

export type AvatarRenderMode = "live2d" | "live3d";

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function live3dModelUrl(state: Live3dUiState, info: Live3dModelInfo): string {
  return `${state.bridgeBase}/live3d/${encodePath(info.modelFile)}`;
}

/** 动作与编排路径相对 VRM 所在目录，不是相对 Live3D 根目录。 */
export function live3dAssetUrl(state: Live3dUiState, info: Live3dModelInfo, relative: string): string {
  const parent = info.modelFile.split("/").slice(0, -1);
  const path = [...parent, ...relative.split("/")].join("/");
  return `${state.bridgeBase}/live3d/${encodePath(path)}`;
}

export async function selectLive3dModel(modelId: string): Promise<Live3dUiState> {
  const state = await api.selectLive3dModel(modelId);
  await emit("avatar-render-mode", "live3d" satisfies AvatarRenderMode);
  await emit("avatar-load-live3d-model", modelId);
  return state;
}

export async function activateLive2dMode(): Promise<void> {
  await api.activateLive2d();
  await emit("avatar-render-mode", "live2d" satisfies AvatarRenderMode);
}

export async function playLive3dPerformance(value: Live3dPerformance): Promise<string> {
  const playbackId = `live3d-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // Tauri 全局事件不排队。首次建窗时先等直播窗口完成事件注册，已打开时则响应 request。
  let resolveReady!: (ready: boolean) => void;
  const ready = new Promise<boolean>((resolve) => { resolveReady = resolve; });
  const unlisten = await listen("avatar-live3d-ready", () => resolveReady(true));
  const timeout = window.setTimeout(() => resolveReady(false), 15_000);
  try {
    await emit("avatar-live3d-performance-request");
    if (!await ready) throw new Error("直播窗口尚未就绪，请确认窗口已打开后重试");
    await emit("avatar-live3d-performance", {
      playbackId,
      performance: normalizeLive3dPerformance(value),
    });
  } finally {
    window.clearTimeout(timeout);
    unlisten();
  }
  return playbackId;
}

export async function stopLive3dPerformance(): Promise<void> {
  await emit("avatar-live3d-stop");
}
