<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import { api } from "./api";
import { createDefaultAssistantConfig, type AssistantConfig } from "./live-assistant/types";

const config = ref<AssistantConfig>(createDefaultAssistantConfig());
const apiKey = ref("");
const ready = ref(false);
const testing = ref(false);
const preview = ref("");
const tokenUsed = ref(0);
let saveTimer = 0;

function save(): void {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void api.saveAssistantConfig(config.value).catch((error) => ElMessage.error(`AI 配置保存失败：${String(error)}`));
  }, 250);
}

async function test(): Promise<void> {
  testing.value = true;
  preview.value = "";
  try {
    await api.setAssistantApiKey(apiKey.value);
    const result = await api.testAssistantAi();
    tokenUsed.value = result.tokenUsed;
    preview.value = result.records[0]?.text || "AI 返回内容为空";
    ElMessage.success("AI 接口调用成功");
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    testing.value = false;
  }
}

watch(config, save, { deep: true });
watch(apiKey, (key) => { void api.setAssistantApiKey(key); });

onMounted(async () => {
  config.value = { ...createDefaultAssistantConfig(), ...(await api.getAssistantConfig() as AssistantConfig) };
  ready.value = true;
});
</script>

<template>
  <div class="ai-config-layout">
    <section class="panel">
      <div class="panel-header"><div><h2 class="panel-title">模型连接</h2><p class="panel-subtitle">Base URL、模型和密钥；这些配置同时用于弹幕 AI 回复与互动剧场</p></div><span class="ai-badge">AI</span></div>
      <div class="panel-body">
        <div class="form-block"><label class="form-label">后端类型</label><el-input model-value="OpenAI 兼容接口" disabled /></div>
        <div class="form-block"><label class="form-label">Base URL</label><el-input v-model="config.aiBaseUrl" placeholder="https://api.deepseek.com/v1" /><p class="field-help">支持 DeepSeek、Ollama、LM Studio 等。本机回环地址的模型可不留 Key。</p></div>
        <div class="form-block"><label class="form-label">模型名称</label><el-input v-model="config.aiModel" placeholder="deepseek-chat" /></div>
        <div class="form-block"><label class="form-label">API Key</label><el-input v-model="apiKey" type="password" show-password placeholder="只保留在本次运行，不写盘、不导出" /></div>
        <div class="ai-enable-row"><el-switch v-model="config.aiEnabled" active-text="允许弹幕使用 AI 回复" /></div>
        <el-button class="test-ai" type="primary" :loading="testing" @click="test">真实测试 AI</el-button>
        <div v-if="preview" class="ai-preview"><strong>接口返回</strong><p>{{ preview }}</p></div>
      </div>
    </section>
    <section class="panel">
      <div class="panel-header"><div><h2 class="panel-title">配置说明</h2><p class="panel-subtitle">连接与人设分离，避免多处修改产生冲突</p></div></div>
      <div class="panel-body">
        <div class="config-guide"><div><span>回复模式与人设</span><strong>直播弹幕助手 → 回复规则 → AI 回复</strong><p>在那里设置“规则未命中时”或“所有弹幕 AI 优先”，以及主播人设和回答边界。</p></div><div><span>密钥保存</span><strong>仅当前进程内存</strong><p>接口、模型和人设会保存到 SQLite，API Key 不会写盘或包含在配置导出中。</p></div><div><span>本次 Token 消耗</span><strong class="token-big">{{ tokenUsed }}</strong><p>弹幕回复、AI 测试和剧情生成共用统计。</p></div><div><span>其他 AI 功能</span><strong>互动剧场</strong><p>剧场也复用此模型连接；暖场、点歌、你画我猜和本地观众记忆不依赖此 Key。</p></div></div>
      </div>
    </section>
  </div>
</template>
