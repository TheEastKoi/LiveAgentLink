<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";

import { api } from "./api";
import { SpeechQueue } from "./speech";
import type {
  AppSettings,
  EventType,
  LiveEvent,
  TriggerRule,
} from "./types";

const eventTypeLabels: Record<EventType, string> = {
  enter: "观众进场",
  follow: "新增关注",
  gift: "收到礼物",
  danmu: "直播间弹幕",
  timer: "定时任务",
};

const eventTypeOptions = Object.entries(eventTypeLabels).map(([value, label]) => ({
  value: value as EventType,
  label,
}));

const voices = [
  { value: "zh-CN-XiaoxiaoNeural", label: "晓晓 · 女声" },
  { value: "zh-CN-XiaoyiNeural", label: "晓伊 · 女声" },
  { value: "zh-CN-YunjianNeural", label: "云健 · 男声" },
  { value: "zh-CN-YunxiNeural", label: "云希 · 男声" },
  { value: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 · 东北方言" },
  { value: "zh-CN-shaanxi-XiaoniNeural", label: "小妮 · 陕西方言" },
];

const settings = reactive<AppSettings>({
  rehearsal: true,
  voice: "zh-CN-XiaoxiaoNeural",
  rate: 0,
  volume: 0,
});
const rules = ref<TriggerRule[]>([]);
const totalEvents = ref(0);
const matchedEvents = ref(0);
const pendingSpeech = ref(0);
const currentSpeech = ref("");
const simulating = ref(false);
const savingSettings = ref(false);
const testText = ref("LiveAgentLink 语音播报测试，你好，主播。 ");

const simulator = reactive({
  eventType: "enter" as EventType,
  nick: "测试观众",
  content: "你好，主播",
  giftName: "小心心",
  giftCount: 1,
});

interface LogEntry {
  id: string;
  time: string;
  kind: "event" | "action" | "error";
  title: string;
  detail: string;
}

const logs = ref<LogEntry[]>([]);
const speaking = computed(() => currentSpeech.value.length > 0);

const speechQueue = new SpeechQueue({
  onStart: (text) => {
    currentSpeech.value = text;
    pendingSpeech.value = speechQueue.pendingCount;
  },
  onIdle: () => {
    currentSpeech.value = "";
    pendingSpeech.value = 0;
  },
  onError: (message) => {
    addLog("error", "播报失败", message);
  },
});

const ruleDialogVisible = ref(false);
const savingRule = ref(false);
const editingRuleId = ref("");
const ruleDraft = reactive<TriggerRule>({
  id: "",
  name: "",
  enabled: true,
  eventType: "enter",
  keyword: null,
  template: "欢迎 {nick} 来到直播间",
});

function addLog(
  kind: LogEntry["kind"],
  title: string,
  detail = "",
): void {
  logs.value.unshift({
    id: crypto.randomUUID(),
    time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    kind,
    title,
    detail,
  });
  if (logs.value.length > 100) logs.value.length = 100;
}

function describeEvent(event: LiveEvent): string {
  if (event.eventType === "danmu") return event.content ?? "";
  if (event.eventType === "gift") {
    return `${event.giftName ?? "未知礼物"} × ${event.giftCount ?? 1}`;
  }
  return event.nick;
}

async function sendSimulatedEvent(): Promise<void> {
  if (!simulator.nick.trim()) {
    ElMessage.warning("请输入观众昵称");
    return;
  }
  simulating.value = true;
  const event: LiveEvent = {
    eventId: crypto.randomUUID(),
    eventType: simulator.eventType,
    platform: "simulator",
    roomId: "local-rehearsal",
    userId: `local-${simulator.nick}`,
    nick: simulator.nick.trim(),
    content: simulator.eventType === "danmu" ? simulator.content : null,
    giftName: simulator.eventType === "gift" ? simulator.giftName : null,
    giftCount: simulator.eventType === "gift" ? simulator.giftCount : null,
    ts: Date.now(),
  };

  try {
    const result = await api.simulateEvent(event);
    totalEvents.value += 1;
    addLog(
      "event",
      eventTypeLabels[event.eventType],
      `${event.nick} · ${describeEvent(event)}`,
    );
    if (result.matchedRules.length > 0) {
      matchedEvents.value += 1;
      addLog("action", "规则命中", result.matchedRules.join("、"));
    } else {
      addLog("event", "未命中规则", "事件已记录，未产生播报动作");
    }
    for (const action of result.actions) {
      if (action.kind === "tts_speak") {
        pendingSpeech.value += 1;
        speechQueue.enqueue(action.text);
        addLog("action", "加入播报队列", action.text);
      }
    }
  } catch (error) {
    addLog("error", "事件处理失败", String(error));
  } finally {
    simulating.value = false;
  }
}

async function quickEvent(eventType: EventType): Promise<void> {
  simulator.eventType = eventType;
  await sendSimulatedEvent();
}

async function persistSettings(showMessage = false): Promise<void> {
  savingSettings.value = true;
  try {
    await api.updateSettings({ ...settings });
    if (showMessage) ElMessage.success("设置已保存");
  } catch (error) {
    ElMessage.error(`设置保存失败：${String(error)}`);
  } finally {
    savingSettings.value = false;
  }
}

async function testSpeech(): Promise<void> {
  if (!testText.value.trim()) {
    ElMessage.warning("请输入试听内容");
    return;
  }
  await persistSettings();
  pendingSpeech.value += 1;
  speechQueue.enqueue(testText.value.trim());
}

function stopSpeech(): void {
  speechQueue.stop();
  addLog("action", "停止播报", "已清空等待播放的语音");
}

function openRuleDialog(rule?: TriggerRule): void {
  editingRuleId.value = rule?.id ?? "";
  Object.assign(
    ruleDraft,
    rule
      ? { ...rule }
      : {
          id: "",
          name: "",
          enabled: true,
          eventType: "enter" as EventType,
          keyword: null,
          template: "欢迎 {nick} 来到直播间",
        },
  );
  ruleDialogVisible.value = true;
}

async function saveRule(): Promise<void> {
  if (!ruleDraft.name.trim() || !ruleDraft.template.trim()) {
    ElMessage.warning("请填写规则名称和播报模板");
    return;
  }
  savingRule.value = true;
  try {
    await api.saveRule({
      ...ruleDraft,
      name: ruleDraft.name.trim(),
      keyword: ruleDraft.keyword?.trim() || null,
    });
    rules.value = await api.listRules();
    ruleDialogVisible.value = false;
    ElMessage.success(editingRuleId.value ? "规则已更新" : "规则已创建");
  } catch (error) {
    ElMessage.error(`规则保存失败：${String(error)}`);
  } finally {
    savingRule.value = false;
  }
}

async function toggleRule(rule: TriggerRule): Promise<void> {
  try {
    await api.saveRule({ ...rule });
  } catch (error) {
    rule.enabled = !rule.enabled;
    ElMessage.error(`规则状态保存失败：${String(error)}`);
  }
}

async function removeRule(rule: TriggerRule): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除规则“${rule.name}”吗？`, "删除规则", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
    await api.deleteRule(rule.id);
    rules.value = rules.value.filter((item) => item.id !== rule.id);
    ElMessage.success("规则已删除");
  } catch (error) {
    if (error !== "cancel" && error !== "close") {
      ElMessage.error(`删除失败：${String(error)}`);
    }
  }
}

onMounted(async () => {
  try {
    const [savedSettings, savedRules] = await Promise.all([
      api.getSettings(),
      api.listRules(),
    ]);
    Object.assign(settings, savedSettings);
    rules.value = savedRules;
    addLog("event", "本地核心已启动", "模拟器与规则引擎就绪，等待事件");
  } catch (error) {
    addLog("error", "初始化失败", String(error));
  }
});

onBeforeUnmount(() => speechQueue.stop());
</script>

<template>
  <main class="app-shell">
    <header class="app-header">
      <div class="brand">
        <div class="brand-mark">LA</div>
        <div>
          <h1>LiveAgentLink</h1>
          <p>本地直播 AI 场控助手 · MVP 0.1</p>
        </div>
      </div>
      <div class="header-controls">
        <div class="local-status"><span class="status-dot" />本地核心运行中</div>
        <div class="rehearsal-control">
          <span>演练模式</span>
          <el-switch
            v-model="settings.rehearsal"
            :loading="savingSettings"
            @change="persistSettings()"
          />
        </div>
      </div>
    </header>

    <div class="notice-bar">
      <span class="notice-tag">安全边界</span>
      当前版本仅处理本地模拟事件，不连接真实直播间，也不具备自动公屏发送能力。
    </div>

    <section class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">本次运行事件</div>
        <div class="stat-value">{{ totalEvents }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">规则命中</div>
        <div class="stat-value accent">{{ matchedEvents }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">播报队列</div>
        <div class="stat-value">{{ pendingSpeech }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">启用规则</div>
        <div class="stat-value">{{ rules.filter((rule) => rule.enabled).length }}</div>
      </div>
    </section>

    <div class="main-grid">
      <div class="side-stack">
        <section class="panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">事件模拟器</h2>
              <p class="panel-subtitle">验证事件 → 规则 → 播报的完整链路</p>
            </div>
          </div>
          <div class="panel-body">
            <div class="quick-events">
              <el-button @click="quickEvent('enter')">模拟进场</el-button>
              <el-button @click="quickEvent('danmu')">模拟弹幕</el-button>
              <el-button type="primary" @click="quickEvent('gift')">模拟礼物</el-button>
            </div>
            <div class="form-block">
              <label class="form-label">事件类型</label>
              <el-select v-model="simulator.eventType" class="full-width">
                <el-option
                  v-for="option in eventTypeOptions"
                  :key="option.value"
                  :value="option.value"
                  :label="option.label"
                />
              </el-select>
            </div>
            <div class="form-block">
              <label class="form-label">观众昵称</label>
              <el-input v-model="simulator.nick" maxlength="100" />
            </div>
            <div v-if="simulator.eventType === 'danmu'" class="form-block">
              <label class="form-label">弹幕内容</label>
              <el-input
                v-model="simulator.content"
                type="textarea"
                :rows="2"
                maxlength="500"
                show-word-limit
              />
            </div>
            <div v-if="simulator.eventType === 'gift'" class="form-block inline-fields">
              <div>
                <label class="form-label">礼物名称</label>
                <el-input v-model="simulator.giftName" />
              </div>
              <div>
                <label class="form-label">数量</label>
                <el-input-number v-model="simulator.giftCount" :min="1" :max="9999" />
              </div>
            </div>
            <el-button
              type="primary"
              class="full-width"
              :loading="simulating"
              @click="sendSimulatedEvent"
            >
              发送模拟事件
            </el-button>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">Edge-TTS</h2>
              <p class="panel-subtitle">联网合成，本地顺序播放</p>
            </div>
            <span class="queue-status" :class="{ speaking }">
              {{ speaking ? "正在播报" : "空闲" }}
            </span>
          </div>
          <div class="panel-body">
            <div class="form-block">
              <label class="form-label">默认音色</label>
              <el-select
                v-model="settings.voice"
                class="full-width"
                @change="persistSettings()"
              >
                <el-option
                  v-for="voice in voices"
                  :key="voice.value"
                  :value="voice.value"
                  :label="voice.label"
                />
              </el-select>
            </div>
            <div class="form-block">
              <label class="form-label">语速 {{ settings.rate > 0 ? "+" : "" }}{{ settings.rate }}%</label>
              <el-slider
                v-model="settings.rate"
                :min="-50"
                :max="50"
                @change="persistSettings()"
              />
            </div>
            <div class="form-block">
              <label class="form-label">合成音量 {{ settings.volume > 0 ? "+" : "" }}{{ settings.volume }}%</label>
              <el-slider
                v-model="settings.volume"
                :min="-50"
                :max="50"
                @change="persistSettings()"
              />
            </div>
            <div class="form-block">
              <label class="form-label">试听文本</label>
              <el-input v-model="testText" type="textarea" :rows="2" maxlength="500" />
            </div>
            <div style="display: flex; gap: 8px">
              <el-button type="primary" style="flex: 1" @click="testSpeech">试听播报</el-button>
              <el-button :disabled="!speaking && pendingSpeech === 0" @click="stopSpeech">
                停止
              </el-button>
            </div>
          </div>
        </section>
      </div>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">事件与动作日志</h2>
            <p class="panel-subtitle">最近 100 条 · 仅保留在当前页面</p>
          </div>
          <el-button text @click="logs = []">清空</el-button>
        </div>
        <div v-if="logs.length" class="log-list">
          <div v-for="entry in logs" :key="entry.id" class="log-entry" :class="entry.kind">
            <span class="log-time">{{ entry.time }}</span>
            <div>
              <div class="log-title">{{ entry.title }}</div>
              <div v-if="entry.detail" class="log-detail">{{ entry.detail }}</div>
            </div>
          </div>
        </div>
        <div v-else class="empty-state">发送一条模拟事件，开始验证处理链路</div>
      </section>
    </div>

    <section class="panel rules-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">触发规则</h2>
          <p class="panel-subtitle">规则保存在本地 SQLite，支持正则关键词与模板变量</p>
        </div>
        <el-button type="primary" @click="openRuleDialog()">新建规则</el-button>
      </div>
      <el-table :data="rules" style="width: 100%">
        <el-table-column label="启用" width="76" align="center">
          <template #default="{ row }">
            <el-switch v-model="row.enabled" @change="toggleRule(row)" />
          </template>
        </el-table-column>
        <el-table-column label="规则名称" min-width="160">
          <template #default="{ row }"><span class="rule-name">{{ row.name }}</span></template>
        </el-table-column>
        <el-table-column label="事件" width="120">
          <template #default="{ row }">{{ eventTypeLabels[row.eventType as EventType] }}</template>
        </el-table-column>
        <el-table-column label="关键词正则" min-width="140">
          <template #default="{ row }">{{ row.keyword || "全部匹配" }}</template>
        </el-table-column>
        <el-table-column label="播报模板" min-width="280">
          <template #default="{ row }"><span class="rule-template">{{ row.template }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="130" align="right">
          <template #default="{ row }">
            <el-button text type="primary" @click="openRuleDialog(row)">编辑</el-button>
            <el-button text type="danger" @click="removeRule(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </section>

    <el-dialog
      v-model="ruleDialogVisible"
      :title="editingRuleId ? '编辑规则' : '新建规则'"
      width="560px"
      append-to-body
    >
      <el-form label-position="top">
        <el-form-item label="规则名称" required>
          <el-input v-model="ruleDraft.name" maxlength="50" placeholder="例如：进场欢迎" />
        </el-form-item>
        <el-form-item label="触发事件" required>
          <el-select v-model="ruleDraft.eventType" class="full-width">
            <el-option
              v-for="option in eventTypeOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="关键词正则（留空则匹配全部）">
          <el-input v-model="ruleDraft.keyword" placeholder="例如：你好|hello" />
        </el-form-item>
        <el-form-item label="TTS 播报模板" required>
          <el-input v-model="ruleDraft.template" type="textarea" :rows="3" maxlength="500" />
          <div class="template-help">
            可用变量：<code>{nick}</code> <code>{content}</code>
            <code>{giftName}</code> <code>{giftCount}</code>
          </div>
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="ruleDraft.enabled">创建后立即启用</el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="ruleDialogVisible = false">取消</el-button>
          <el-button type="primary" :loading="savingRule" @click="saveRule">保存规则</el-button>
        </div>
      </template>
    </el-dialog>
  </main>
</template>
