<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../api";
import { assistantConfig, flushAssistantConfig } from "./config-store";

const checking = ref(false);
const speakers = ref<string[]>([]);
// vue-tsc 对跨模块 reactive 成员的 v-model 会误判生成 .value 访问，
// 用 computed get/set 代理绑定，写回共享配置（由直播弹幕助手页深度监听自动保存）
const svcBaseUrl = computed({
  get: () => assistantConfig.svcBaseUrl,
  set: (value: string) => {
    assistantConfig.svcBaseUrl = value;
  },
});
const svcSpk = computed({
  get: () => assistantConfig.svcSpk,
  set: (value: string) => {
    assistantConfig.svcSpk = value;
  },
});
const svcPitch = computed({
  get: () => assistantConfig.svcPitch,
  set: (value: number) => {
    assistantConfig.svcPitch = value;
  },
});

async function checkEngine(): Promise<void> {
  checking.value = true;
  try {
    await flushAssistantConfig();
    const result = await api.checkSingEngine();
    speakers.value = result.speakers;
    ElMessage.success(
      result.speakers.length
        ? `演唱引擎已连接，可用说话人：${result.speakers.join("、")}`
        : "演唱引擎已连接",
    );
  } catch (error) {
    speakers.value = [];
    ElMessage.error(String(error));
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <section class="panel svc-panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title">AI 演唱引擎（RVC）</h2>
        <p class="panel-subtitle">
          弹幕点歌 Live2D 演唱模式的音色转换；修改后自动保存。需先双击运行
          Applio 目录下的「启动演唱引擎.bat」，音色模型把 .pth 放入 Applio 的
          logs 文件夹即可
        </p>
      </div>
      <span class="soft-badge">Applio（RVC）</span>
    </div>
    <div class="panel-body">
      <div class="form-block">
        <label class="form-label">引擎地址（留空则演唱时播原唱只对口型）</label>
        <el-input v-model="svcBaseUrl" placeholder="http://127.0.0.1:1145" />
      </div>
      <div class="form-block">
        <div class="slider-label">
          <label class="form-label">音调升降</label>
          <span>{{ svcPitch }} 半音</span>
        </div>
        <el-slider v-model="svcPitch" :min="-12" :max="12" />
      </div>
      <div class="form-block">
        <label class="form-label">说话人（spk，可点下方按钮自动获取）</label>
        <el-input v-model="svcSpk" placeholder="例如：maobailing_rvc" />
      </div>
      <el-button :loading="checking" @click="checkEngine">检查演唱引擎</el-button>
      <p v-if="speakers.length" class="field-help">
        可用说话人：{{ speakers.join("、") }}
      </p>
    </div>
  </section>
</template>
