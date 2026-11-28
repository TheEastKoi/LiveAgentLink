<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import { api } from "./api";
import { assistantConfig } from "./live-assistant/config-store";
import { createDefaultAssistantConfig, type AssistantConfig } from "./live-assistant/types";

const config = assistantConfig;
const aiBaseUrl = computed({
  get: () => config.aiBaseUrl,
  set: (value: string) => {
    config.aiBaseUrl = value;
  },
});
const aiModel = computed({
  get: () => config.aiModel,
  set: (value: string) => {
    config.aiModel = value;
  },
});
const apiKey = ref("");
const ready = ref(false);
const testing = ref(false);
const preview = ref("");
const tokenUsed = ref(0);
const probing = ref(false);
const modelOptions = ref<string[]>([]);
let saveTimer = 0;
let keySaveTimer = 0;

async function flushSave(): Promise<void> {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = 0;
  await api.saveAssistantConfig(config);
}

function save(): void {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    void api.saveAssistantConfig(config).catch((error) => ElMessage.error(`AI 配置保存失败：${String(error)}`));
  }, 250);
}

function saveKey(key: string): void {
  if (!ready.value) return;
  clearTimeout(keySaveTimer);
  keySaveTimer = window.setTimeout(() => {
    keySaveTimer = 0;
    void api.setAssistantApiKey(key).catch((error) => ElMessage.error(`API Key 保存失败：${String(error)}`));
  }, 400);
}

async function test(): Promise<void> {
  testing.value = true;
  preview.value = "";
  try {
    await flushSave();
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

async function probeModels(): Promise<void> {
  probing.value = true;
  try {
    // 先保存配置与 Key，探索用当前输入框里的最新值
    await flushSave();
    await api.setAssistantApiKey(apiKey.value);
    modelOptions.value = await api.listAiModels();
    ElMessage.success(`发现 ${modelOptions.value.length} 个可用模型`);
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    probing.value = false;
  }
}

watch(config, save, { deep: true });
watch(apiKey, (key) => { saveKey(key); });

onMounted(async () => {
  try {
    const [saved, savedKey] = await Promise.all([api.getAssistantConfig(), api.getAssistantApiKey().catch(() => "")]);
    Object.assign(config, createDefaultAssistantConfig(), saved as AssistantConfig);
    apiKey.value = typeof savedKey === "string" ? savedKey : "";
    ready.value = true;
  } catch (error) {
    ElMessage.error(`AI 配置读取失败：${String(error)}`);
  }
});

onBeforeUnmount(() => {
  if (saveTimer) {
    void flushSave().catch(() => undefined);
  }
  clearTimeout(keySaveTimer);
});
</script>

<template>
  <div class="ai-config-layout">
    <section class="panel">
      <div class="panel-header"><div><h2 class="panel-title">模型连接</h2><p class="panel-subtitle">Base URL、模型和密钥；所有 AI 功能（弹幕回复、AI 暖场、生成暖场词）统一走这一套配置</p></div><span class="ai-badge">AI</span></div>
      <div class="panel-body">
        <div class="form-block"><label class="form-label">后端类型</label><el-input model-value="OpenAI 兼容接口" disabled /></div>
        <div class="form-block"><label class="form-label">Base URL</label><el-input v-model="aiBaseUrl" placeholder="https://api.deepseek.com/v1" /><p class="field-help">支持 DeepSeek、Ollama、LM Studio 等。本机回环地址的模型可不留 Key。</p></div>
        <div class="form-block"><label class="form-label">模型名称</label><div class="model-probe"><el-select v-model="aiModel" placeholder="点「探索模型」拉取，或直接输入模型名" clearable filterable allow-create default-first-option class="model-probe-select"><el-option v-for="name in modelOptions" :key="name" :value="name" :label="name" /></el-select><el-button size="small" :loading="probing" @click="probeModels">探索模型</el-button></div></div>
        <div class="form-block"><label class="form-label">API Key</label><el-input v-model="apiKey" type="password" show-password placeholder="保存到本机长期记忆，重启后自动恢复" /><p class="field-help">用户系统上线前按本机保存：写入本地数据库，重启软件自动恢复；不会上传或随配置导出。</p></div>
        <el-button class="test-ai" type="primary" :loading="testing" @click="test">真实测试 AI</el-button>
        <div v-if="preview" class="ai-preview"><strong>接口返回</strong><p>{{ preview }}</p></div>
      </div>
    </section>
    <section class="panel">
      <div class="panel-header"><div><h2 class="panel-title">配置说明</h2><p class="panel-subtitle">连接与人设分离，避免多处修改产生冲突</p></div></div>
      <div class="panel-body">
        <div class="config-guide"><div><span>回复模式与人设</span><strong>直播弹幕助手 → 回复规则 → AI 回复</strong><p>在那里设置“规则未命中时”或“所有弹幕 AI 优先”，以及主播人设和回答边界。</p></div><div><span>密钥保存</span><strong>本机长期记忆</strong><p>API Key 写入本机数据库，重启软件自动恢复；不会上传或随配置导出。用户系统上线后将改按用户维度隔离。</p></div><div><span>本次 Token 消耗</span><strong class="token-big">{{ tokenUsed }}</strong><p>弹幕回复与 AI 测试共用统计。</p></div><div><span>其他 AI 功能</span><strong>全部走这一套配置</strong><p>弹幕 AI 回复、AI 回复暖场、AI 生成暖场词都复用此模型连接和 Key；机械规则、弹幕点歌和本地观众记忆不走 AI，无需 Key。</p></div></div>
      </div>
    </section>
  </div>
</template>
