import { reactive } from "vue";

import { createDefaultAssistantConfig, type AssistantConfig } from "./types";

/**
 * 助手配置全局共享：LiveAssistant 挂载时加载并深度监听自动保存（唯一写入方），
 * 其他 tab（如语音与变声的演唱引擎配置）绑定同一份数据，改动同样触发自动保存
 */
export const assistantConfig = reactive<AssistantConfig>(createDefaultAssistantConfig());

let configFlusher: (() => Promise<void>) | null = null;

export function registerConfigFlusher(flusher: (() => Promise<void>) | null): void {
  configFlusher = flusher;
}

export async function flushAssistantConfig(): Promise<void> {
  if (configFlusher) {
    await configFlusher();
  }
}
