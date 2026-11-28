<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api, type MockState } from "../api";

export interface LogEntry {
  id: string;
  time: string;
  kind: "event" | "action" | "error";
  title: string;
  detail: string;
}

const props = defineProps<{
  logs: LogEntry[];
}>();

const emit = defineEmits<{
  clear: [];
  log: [kind: LogEntry["kind"], title: string, detail: string];
}>();

const logFilter = ref<"all" | LogEntry["kind"]>("all");
const filteredLogs = computed(() =>
  logFilter.value === "all"
    ? props.logs
    : props.logs.filter((entry) => entry.kind === logFilter.value),
);

function exportLogs(): void {
  const content = props.logs
    .map((entry) => `[${entry.time}] [${entry.kind}] ${entry.title} ${entry.detail}`)
    .join("\n");
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `live-agent-link-${Date.now()}.log`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 本地弹幕模拟服务（mock）：进程由 Rust 侧托管，这里只管开关与日志 */
const mockState = reactive<MockState>({ running: false, port: 8790, script: null, error: null });
const mockPort = ref(8790);
const mockBusy = ref(false);
let mockPollTimer = 0;
let unlistenMockLog: UnlistenFn | undefined;

async function refreshMockState(): Promise<void> {
  try {
    Object.assign(mockState, await api.mockState());
  } catch {
    // 旧内核没有该命令时静默，不影响其它功能
  }
}

async function setMockEnabled(enabled: boolean): Promise<void> {
  // 连点保护：两次 start 并发会各起一个 node，前一个就成了孤儿进程
  if (mockBusy.value) return;
  mockBusy.value = true;
  try {
    const next = enabled ? await api.mockStart(mockPort.value) : await api.mockStop();
    Object.assign(mockState, next);
    if (enabled) {
      mockPort.value = next.port;
      emit(
        "log",
        "event",
        "模拟弹幕已启动",
        `端口 ${next.port}，去「直播弹幕助手」绑定直播间后即可收到模拟事件`,
      );
    } else {
      emit("log", "action", "模拟弹幕已停止", "");
    }
  } catch (error) {
    emit("log", "error", "模拟弹幕启停失败", String(error));
    ElMessage.error(String(error));
    await refreshMockState();
  } finally {
    mockBusy.value = false;
  }
}

const mockEnabled = computed({
  get: () => mockState.running,
  set: (value: boolean) => {
    void setMockEnabled(value);
  },
});

onMounted(async () => {
  await refreshMockState();
  mockPort.value = mockState.port || 8790;
  mockPollTimer = window.setInterval(() => {
    void refreshMockState();
  }, 3000);
  unlistenMockLog = await listen<{ stream: "out" | "err"; line: string }>("mock-log", (event) => {
    emit(
      "log",
      event.payload.stream === "err" ? "error" : "event",
      "模拟弹幕",
      event.payload.line,
    );
  });
});

onBeforeUnmount(() => {
  window.clearInterval(mockPollTimer);
  unlistenMockLog?.();
});
</script>

<template>
  <section class="panel logs-page">
    <div class="panel-header">
      <div>
        <h2 class="panel-title">事件与动作日志</h2>
        <p class="panel-subtitle">当前页面保留最近 100 条，文件日志将在后续接入</p>
      </div>
      <div class="log-actions">
        <el-radio-group v-model="logFilter" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="event">事件</el-radio-button>
          <el-radio-button value="action">动作</el-radio-button>
          <el-radio-button value="error">错误</el-radio-button>
        </el-radio-group>
        <el-button size="small" @click="exportLogs">导出</el-button>
        <el-button size="small" text @click="emit('clear')">清空</el-button>
      </div>
    </div>
    <div class="mock-bar" :class="{ 'is-on': mockState.running }">
      <span class="mock-title">模拟弹幕</span>
      <el-switch v-model="mockEnabled" :loading="mockBusy" size="small" />
      <span class="mock-status">
        {{ mockState.running ? "运行中 · 端口 " + mockState.port : mockState.error || "未启动" }}
      </span>
      <el-input-number
        v-model="mockPort"
        class="mock-port"
        :min="1024"
        :max="65535"
        :step="1"
        :disabled="mockState.running || mockBusy"
        size="small"
        controls-position="right"
      />
      <span class="mock-hint">启动后去「直播弹幕助手」绑定直播间，模拟事件会进这里</span>
    </div>
    <div v-if="filteredLogs.length" class="log-list logs-full">
      <div v-for="entry in filteredLogs" :key="entry.id" class="log-entry" :class="entry.kind">
        <span class="log-time">{{ entry.time }}</span>
        <span class="log-marker" />
        <div>
          <div class="log-title">{{ entry.title }}</div>
          <div v-if="entry.detail" class="log-detail">{{ entry.detail }}</div>
        </div>
      </div>
    </div>
    <div v-else class="empty-state">
      <div class="empty-visual"><span /><span /><span /></div>
      <strong>当前筛选下没有日志</strong>
      <p>在直播弹幕助手页发送模拟事件即可生成记录</p>
    </div>
  </section>
</template>
