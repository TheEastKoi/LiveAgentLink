<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Window } from "@tauri-apps/api/window";

import { api } from "./api";
import { SpeechQueue } from "./speech";
import LiveAssistant from "./live-assistant/LiveAssistant.vue";
import type { AppSettings, EventType, LiveEvent, TriggerRule } from "./types";

type TabId = "assistant" | "capture" | "ai" | "voice" | "live2d" | "rules" | "logs";
type Emotion = "neutral" | "happy" | "surprised" | "thinking";

const tabs: { id: TabId; label: string; short: string }[] = [
  { id: "assistant", label: "直播弹幕助手", short: "LIVE" },
  { id: "ai", label: "AI 人设", short: "AI" },
  { id: "voice", label: "语音与变声", short: "TTS" },
  { id: "live2d", label: "Live2D", short: "2D" },
  { id: "logs", label: "运行日志", short: "LOG" },
];
const pageMeta: Record<TabId, { title: string; description: string }> = {
  assistant: { title: "直播弹幕助手", description: "真实直播采集、规则回复、AI、语音与风控的一体化工作台" },
  capture: { title: "直播采集", description: "管理直播间连接，并通过模拟器验证事件链路" },
  ai: { title: "AI 人设与模型", description: "配置本地或 OpenAI 兼容模型、人设与上下文记忆" },
  voice: { title: "语音与实时变声", description: "管理 Edge-TTS 播报和 RVC 音频链路" },
  live2d: { title: "Live2D 皮套控制", description: "管理悬浮窗口、模型参数、动作映射与情绪调试" },
  rules: { title: "规则场控", description: "配置触发条件、播报话术与直播风控策略" },
  logs: { title: "运行日志", description: "查看事件、动作和错误，定位直播运行问题" },
};
const activeTab = ref<TabId>("assistant");
const currentPage = computed(() => pageMeta[activeTab.value]);
const eventTypeLabels = ref<Record<EventType, string>>({
  enter: "观众进场",
  follow: "新增关注",
  gift: "收到礼物",
  danmu: "直播间弹幕",
  timer: "定时任务",
});
const eventTypeOptions = Object.entries(eventTypeLabels.value).map(([value, label]) => ({
  value: value as EventType,
  label,
}));
const voices = [
  { value: "zh-CN-XiaoxiaoNeural", label: "晓晓 · 温暖女声" },
  { value: "zh-CN-XiaoyiNeural", label: "晓伊 · 清甜女声" },
  { value: "zh-CN-YunjianNeural", label: "云健 · 沉稳男声" },
  { value: "zh-CN-YunxiNeural", label: "云希 · 阳光男声" },
  { value: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 · 东北方言" },
  { value: "zh-CN-shaanxi-XiaoniNeural", label: "小妮 · 陕西方言" },
];
const emotions = ref<{ value: Emotion; label: string }[]>([
  { value: "neutral", label: "平静" },
  { value: "happy", label: "开心" },
  { value: "surprised", label: "惊讶" },
  { value: "thinking", label: "思考" },
]);

const settings = ref<AppSettings>({
  enabled: true,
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
const testText = ref("LiveAgentLink 语音播报测试，你好，主播。");
const simulator = reactive({
  eventType: "enter" as EventType,
  nick: "测试观众",
  content: "你好，主播",
  giftName: "小心心",
  giftCount: 1,
});
const bridge = reactive({ type: "web", address: "127.0.0.1", port: 8765, token: "" });
const ai = reactive({
  backend: "openai",
  endpoint: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  apiKey: "",
  memory: 6,
  temperature: 0.7,
  prompt: "你是 LiveAgentLink 直播助手。回答自然亲切、简短准确，不要编造不确定的信息，不要生成广告或违规内容。",
});
const rvc = ref({ pitch: 0, chunk: 160, lowLatency: true, monitor: false });
const modelName = ref("");
const modelInput = ref<HTMLInputElement>();
const avatarWindowVisible = ref(false);
const avatarState = ref({ emotion: "neutral" as Emotion, intensity: 65, mouthOpen: 0 });
const physics = ref({ breathing: 35, swing: 45, smoothing: 70 });
const expressionMappings = reactive([
  { event: "观众进场", emotion: "happy", motion: "greeting" },
  { event: "收到礼物", emotion: "surprised", motion: "surprise" },
  { event: "AI 回复", emotion: "neutral", motion: "talk" },
]);
const cooldowns = ref({ global: 3, user: 30, perMinute: 10 });
const blacklist = ref("");
const assistantRuntime = reactive({ connected: false, online: 0, tokens: 0, replied: 0 });

interface LogEntry {
  id: string;
  time: string;
  kind: "event" | "action" | "error";
  title: string;
  detail: string;
}
const logs = ref<LogEntry[]>([]);
const logFilter = ref<"all" | LogEntry["kind"]>("all");
const filteredLogs = computed(() =>
  logFilter.value === "all" ? logs.value : logs.value.filter((entry) => entry.kind === logFilter.value),
);
const speaking = computed(() => currentSpeech.value.length > 0);
const currentVoiceLabel = computed(
  () => voices.find((voice) => voice.value === settings.value.voice)?.label ?? settings.value.voice,
);
const speechQueue = new SpeechQueue({
  onStart: (text) => {
    currentSpeech.value = text;
    pendingSpeech.value = speechQueue.pendingCount;
  },
  onIdle: () => {
    currentSpeech.value = "";
    pendingSpeech.value = 0;
  },
  onError: (message) => addLog("error", "播报失败", message),
});

const ruleDialogVisible = ref(false);
const savingRule = ref(false);
const editingRuleId = ref("");
const ruleDraft = ref<TriggerRule>({
  id: "",
  name: "",
  enabled: true,
  eventType: "enter",
  keyword: null,
  template: "欢迎 {nick} 来到直播间",
});
let unlistenAvatarVisibility: UnlistenFn | undefined;

function addLog(kind: LogEntry["kind"], title: string, detail = ""): void {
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
  if (event.eventType === "gift") return `${event.giftName ?? "未知礼物"} × ${event.giftCount ?? 1}`;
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
    addLog("event", eventTypeLabels.value[event.eventType], `${event.nick} · ${describeEvent(event)}`);
    if (!settings.value.enabled) {
      addLog("event", "全局总开关已关闭", "事件已记录，规则与动作未执行");
    } else if (result.matchedRules.length > 0) {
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

function updateAssistantStatus(status: { connected: boolean; online: number; tokens: number; replied: number }): void {
  Object.assign(assistantRuntime, status);
}

function updateRehearsal(value: boolean): void {
  settings.value.rehearsal = value;
  void persistSettings();
}

async function persistSettings(showMessage = false): Promise<void> {
  savingSettings.value = true;
  try {
    await api.updateSettings({ ...settings.value });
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

async function openAvatarWindow(): Promise<void> {
  try {
    const window = await Window.getByLabel("avatar");
    if (!window) throw new Error("皮套窗口尚未创建");
    await window.show();
    await window.setFocus();
    avatarWindowVisible.value = true;
    await updateAvatarState();
  } catch (error) {
    ElMessage.error(`皮套窗口打开失败：${String(error)}`);
  }
}

async function hideAvatarWindow(): Promise<void> {
  const window = await Window.getByLabel("avatar");
  await window?.hide();
  avatarWindowVisible.value = false;
}

async function updateAvatarState(): Promise<void> {
  await emit("avatar-emotion", { ...avatarState.value });
}

async function setEmotion(emotion: Emotion): Promise<void> {
  avatarState.value.emotion = emotion;
  await updateAvatarState();
}

async function resetAvatarPose(): Promise<void> {
  Object.assign(avatarState.value, { emotion: "neutral", intensity: 65, mouthOpen: 0 });
  await emit("avatar-reset");
}

function chooseModel(): void {
  modelInput.value?.click();
}

function modelSelected(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  modelName.value = file.name;
  ElMessage.info("已记录模型文件；Live2D 渲染器将在后续迭代接入");
}

function openRuleDialog(rule?: TriggerRule): void {
  editingRuleId.value = rule?.id ?? "";
  Object.assign(
    ruleDraft.value,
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
  const draft = ruleDraft.value;
  if (!draft.name.trim() || !draft.template.trim()) {
    ElMessage.warning("请填写规则名称和播报模板");
    return;
  }
  savingRule.value = true;
  try {
    await api.saveRule({
      ...draft,
      name: draft.name.trim(),
      keyword: draft.keyword?.trim() || null,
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
    if (error !== "cancel" && error !== "close") ElMessage.error(`删除失败：${String(error)}`);
  }
}

function exportLogs(): void {
  const content = logs.value
    .map((entry) => `[${entry.time}] [${entry.kind}] ${entry.title} ${entry.detail}`)
    .join("\n");
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `live-agent-link-${Date.now()}.log`;
  anchor.click();
  URL.revokeObjectURL(url);
}

onMounted(async () => {
  try {
    const [savedSettings, savedRules] = await Promise.all([api.getSettings(), api.listRules()]);
    Object.assign(settings.value, savedSettings);
    rules.value = savedRules;
    addLog("event", "本地核心已启动", "模拟器与规则引擎就绪，等待事件");
  } catch (error) {
    addLog("error", "初始化失败", String(error));
  }
  const avatar = await Window.getByLabel("avatar");
  avatarWindowVisible.value = (await avatar?.isVisible()) ?? false;
  unlistenAvatarVisibility = await listen<{ visible: boolean }>(
    "avatar-window-visibility",
    (event) => { avatarWindowVisible.value = event.payload.visible; },
  );
});

onBeforeUnmount(() => {
  speechQueue.stop();
  unlistenAvatarVisibility?.();
});
</script>

<template>
  <div class="control-center">
    <header class="global-statusbar">
      <div class="status-brand">
        <div class="brand-mark">LA</div>
        <div><strong>LiveAgentLink</strong><span>本地直播智能体</span></div>
      </div>
      <div class="runtime-statuses">
        <div class="runtime-item">
          <span class="runtime-dot" :class="assistantRuntime.connected ? 'connected' : 'neutral'" />
          <div><small>弹幕连接</small><strong>{{ assistantRuntime.connected ? "我的直播间" : "未连接" }}</strong></div>
        </div>
        <div class="runtime-item">
          <span class="runtime-dot neutral" />
          <div><small>GPU 显存</small><strong>未检测</strong></div>
        </div>
        <div class="runtime-item">
          <span class="runtime-dot neutral" />
          <div><small>Token 消耗</small><strong>本次 {{ assistantRuntime.tokens }}</strong></div>
        </div>
      </div>
      <div class="global-control">
        <div>
          <span>全局总开关</span
          ><small>{{ settings.enabled ? "自动化运行中" : "仅记录事件" }}</small>
        </div>
        <el-switch
          v-model="settings.enabled"
          :loading="savingSettings"
          @change="persistSettings()"
        />
      </div>
    </header>

    <div class="workspace-body">
    <nav class="tab-bar">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="tab-item"
        :class="{ active: activeTab === tab.id }"
        @click="activeTab = tab.id"
      >
        <span class="tab-icon">{{ tab.short }}</span
        >{{ tab.label }}
        <span v-if="tab.id === 'rules' && rules.length" class="tab-count">{{
          rules.length
        }}</span>
      </button>
      <div class="tab-environment">
        <span />{{ settings.rehearsal ? "安全演练模式" : "正常模式" }}
      </div>
    </nav>

    <main class="content-body">
      <div class="page-heading">
        <div>
          <h1>{{ currentPage.title }}</h1>
          <p>{{ currentPage.description }}</p>
        </div>
        <span class="page-local"
          ><span class="status-dot" />本地核心运行中</span
        >
      </div>

      <LiveAssistant
        v-if="activeTab === 'assistant'"
        :global-enabled="settings.enabled"
        :rehearsal="settings.rehearsal"
        @update:rehearsal="updateRehearsal"
        @status="updateAssistantStatus"
      />

      <template v-if="activeTab === 'capture'">
        <section class="stats-grid">
          <div class="stat-card">
            <div class="stat-card-top">
              <span>本次运行事件</span><span class="stat-icon blue">EV</span>
            </div>
            <div class="stat-value">{{ totalEvents }}</div>
            <div class="stat-foot">模拟与桥接事件总量</div>
          </div>
          <div class="stat-card">
            <div class="stat-card-top">
              <span>规则命中</span><span class="stat-icon violet">RU</span>
            </div>
            <div class="stat-value">{{ matchedEvents }}</div>
            <div class="stat-foot">已触发自动化动作</div>
          </div>
          <div class="stat-card">
            <div class="stat-card-top">
              <span>播报队列</span><span class="stat-icon green">TS</span>
            </div>
            <div class="stat-value">{{ pendingSpeech }}</div>
            <div class="stat-foot">
              {{ speaking ? "正在播放语音" : "当前播放空闲" }}
            </div>
          </div>
          <div class="stat-card">
            <div class="stat-card-top">
              <span>启用规则</span><span class="stat-icon orange">ON</span>
            </div>
            <div class="stat-value">
              {{ rules.filter((rule) => rule.enabled).length }}
            </div>
            <div class="stat-foot">共 {{ rules.length }} 条本地规则</div>
          </div>
        </section>
        <div class="capture-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">直播间连接</h2>
                <p class="panel-subtitle">
                  网页桥接为默认方案，凭证不经过外部服务
                </p>
              </div>
              <span class="connection-badge">未连接</span>
            </div>
            <div class="panel-body">
              <div class="bridge-options">
                <button
                  type="button"
                  :class="{ selected: bridge.type === 'web' }"
                  @click="bridge.type = 'web'"
                >
                  <strong>网页桥接</strong><span>注入脚本采集抖音事件</span
                  ><small>默认方案</small>
                </button>
                <button
                  type="button"
                  :class="{ selected: bridge.type === 'miebo' }"
                  @click="bridge.type = 'miebo'"
                >
                  <strong>咩播桥接</strong><span>接收本地咩播事件</span
                  ><small>适配器待验证</small>
                </button>
              </div>
              <div class="form-block">
                <label class="form-label">本地监听地址</label
                ><el-input v-model="bridge.address" disabled
                  ><template #prepend>WS</template></el-input
                >
              </div>
              <div class="inline-fields form-block">
                <div>
                  <label class="form-label">端口</label
                  ><el-input-number
                    v-model="bridge.port"
                    :min="1024"
                    :max="65535"
                    disabled
                  />
                </div>
                <div>
                  <label class="form-label">访问令牌</label
                  ><el-input
                    v-model="bridge.token"
                    type="password"
                    show-password
                    placeholder="待生成"
                    disabled
                  />
                </div>
              </div>
              <el-button class="full-width" disabled
                >采集服务将在下一阶段启用</el-button
              >
              <p class="field-help">
                正式服务仅监听本机回环地址，不开放局域网访问。
              </p>
            </div>
          </section>
          <section class="panel simulator-panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">事件模拟器</h2>
                <p class="panel-subtitle">真实可用的本地规则与播报测试</p>
              </div>
              <span class="soft-badge">本地模拟</span>
            </div>
            <div class="panel-body">
              <div class="quick-events">
                <button type="button" @click="quickEvent('enter')">
                  模拟进场</button
                ><button type="button" @click="quickEvent('danmu')">
                  模拟弹幕</button
                ><button
                  type="button"
                  class="primary"
                  @click="quickEvent('gift')"
                >
                  模拟礼物
                </button>
              </div>
              <div class="form-block">
                <label class="form-label">事件类型</label
                ><el-select v-model="simulator.eventType" class="full-width"
                  ><el-option
                    v-for="option in eventTypeOptions"
                    :key="option.value"
                    :value="option.value"
                    :label="option.label"
                /></el-select>
              </div>
              <div class="form-block">
                <label class="form-label">观众昵称</label
                ><el-input v-model="simulator.nick" maxlength="100" />
              </div>
              <div v-if="simulator.eventType === 'danmu'" class="form-block">
                <label class="form-label">弹幕内容</label
                ><el-input
                  v-model="simulator.content"
                  type="textarea"
                  :rows="2"
                  maxlength="500"
                  show-word-limit
                />
              </div>
              <div
                v-if="simulator.eventType === 'gift'"
                class="form-block inline-fields"
              >
                <div>
                  <label class="form-label">礼物名称</label
                  ><el-input v-model="simulator.giftName" />
                </div>
                <div>
                  <label class="form-label">数量</label
                  ><el-input-number
                    v-model="simulator.giftCount"
                    :min="1"
                    :max="9999"
                  />
                </div>
              </div>
              <el-button
                type="primary"
                class="full-width action-button"
                :loading="simulating"
                @click="sendSimulatedEvent"
                >发送模拟事件</el-button
              >
            </div>
          </section>
        </div>
      </template>

      <template v-if="activeTab === 'ai'">
        <div class="ai-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">模型后端</h2>
                <p class="panel-subtitle">兼容云端 API 与本地模型服务</p>
              </div>
              <span class="soft-badge">调用链路待接入</span>
            </div>
            <div class="panel-body">
              <div class="form-block">
                <label class="form-label">后端类型</label
                ><el-select v-model="ai.backend" class="full-width"
                  ><el-option
                    value="openai"
                    label="OpenAI 兼容 API" /><el-option
                    value="ollama"
                    label="Ollama 本地模型" /><el-option
                    value="lmstudio"
                    label="LM Studio 本地模型"
                /></el-select>
              </div>
              <div class="form-block">
                <label class="form-label">接口地址</label
                ><el-input
                  v-model="ai.endpoint"
                  placeholder="http://127.0.0.1:11434/v1"
                />
              </div>
              <div class="form-block">
                <label class="form-label">模型名称</label
                ><el-input v-model="ai.model" />
              </div>
              <div v-if="ai.backend === 'openai'" class="form-block">
                <label class="form-label">API Key</label
                ><el-input
                  v-model="ai.apiKey"
                  type="password"
                  show-password
                  placeholder="仅用于当前配置预览，尚未保存"
                />
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">上下文记忆</label
                  ><span>最近 {{ ai.memory }} 条</span>
                </div>
                <el-slider v-model="ai.memory" :min="0" :max="20" />
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">生成随机性</label
                  ><span>{{ ai.temperature.toFixed(1) }}</span>
                </div>
                <el-slider
                  v-model="ai.temperature"
                  :min="0"
                  :max="2"
                  :step="0.1"
                />
              </div>
              <div class="settings-note">
                API Key 后续将使用 Windows 凭据保护，不会写入普通配置或日志。
              </div>
            </div>
          </section>
          <section class="panel prompt-panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">AI 人设 Prompt</h2>
                <p class="panel-subtitle">约束回答风格、长度和内容边界</p>
              </div>
              <span class="soft-badge">通用直播助手</span>
            </div>
            <div class="panel-body">
              <el-input
                v-model="ai.prompt"
                type="textarea"
                :rows="13"
                resize="none"
              />
              <div class="prompt-footer">
                <span>{{ ai.prompt.length }} 字符</span
                ><el-button disabled>保存预设（待接入）</el-button>
              </div>
            </div>
          </section>
        </div>
      </template>

      <template v-if="activeTab === 'voice'">
        <div class="voice-layout">
          <section class="panel voice-settings-panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">TTS 播报设置</h2>
                <p class="panel-subtitle">修改后自动保存，并应用于后续播报</p>
              </div>
              <span class="soft-badge">已可用</span>
            </div>
            <div class="panel-body">
              <div class="form-block">
                <label class="form-label">默认音色</label
                ><el-select
                  v-model="settings.voice"
                  class="full-width"
                  @change="persistSettings()"
                  ><el-option
                    v-for="voice in voices"
                    :key="voice.value"
                    :value="voice.value"
                    :label="voice.label"
                /></el-select>
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">播报语速</label
                  ><span
                    >{{ settings.rate > 0 ? "+" : ""
                    }}{{ settings.rate }}%</span
                  >
                </div>
                <el-slider
                  v-model="settings.rate"
                  :min="-50"
                  :max="50"
                  @change="persistSettings()"
                />
                <div class="slider-range">
                  <span>舒缓</span><span>默认</span><span>快速</span>
                </div>
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">合成音量</label
                  ><span
                    >{{ settings.volume > 0 ? "+" : ""
                    }}{{ settings.volume }}%</span
                  >
                </div>
                <el-slider
                  v-model="settings.volume"
                  :min="-50"
                  :max="50"
                  @change="persistSettings()"
                />
                <div class="slider-range">
                  <span>轻柔</span><span>默认</span><span>响亮</span>
                </div>
              </div>
              <div class="settings-note">
                Edge-TTS 需要网络连接，合成后在本地顺序播放。
              </div>
            </div>
          </section>
          <section class="voice-preview" :class="{ playing: speaking }">
            <div class="preview-top">
              <span class="preview-badge">VOICE STUDIO</span
              ><span class="preview-state"
                ><span />{{ speaking ? "正在播放" : "准备就绪" }}</span
              >
            </div>
            <div class="voice-identity">
              <div class="voice-avatar">TTS</div>
              <div>
                <h2>{{ currentVoiceLabel }}</h2>
                <p>{{ settings.voice }}</p>
              </div>
            </div>
            <div class="sound-wave">
              <span v-for="index in 28" :key="index" />
            </div>
            <div class="preview-text">
              <label>试听文本</label
              ><el-input
                v-model="testText"
                type="textarea"
                :rows="3"
                maxlength="500"
                show-word-limit
                resize="none"
              />
            </div>
            <div class="preview-actions">
              <el-button
                type="primary"
                class="action-button"
                @click="testSpeech"
                >试听播报</el-button
              ><el-button
                class="stop-button"
                :disabled="!speaking && pendingSpeech === 0"
                @click="stopSpeech"
                >停止</el-button
              >
            </div>
            <p class="preview-foot">
              队列中有 {{ pendingSpeech }} 条语音 · 默认设备播放
            </p>
          </section>
        </div>
        <section class="panel rvc-panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">RVC 实时变声</h2>
              <p class="panel-subtitle">
                独立音频进程 · 麦克风输入 → AI 变声 → 虚拟声卡
              </p>
            </div>
            <span class="development-badge">引擎待接入</span>
          </div>
          <div class="rvc-grid">
            <div>
              <label class="form-label">麦克风输入</label
              ><el-select
                class="full-width"
                disabled
                placeholder="设备枚举待接入"
              />
            </div>
            <div>
              <label class="form-label">虚拟声卡输出</label
              ><el-select
                class="full-width"
                disabled
                placeholder="设备枚举待接入"
              />
            </div>
            <div>
              <label class="form-label">音调偏移</label>
              <div class="rvc-slider">
                <el-slider v-model="rvc.pitch" :min="-24" :max="24" /><span
                  >{{ rvc.pitch }} st</span
                >
              </div>
            </div>
            <div>
              <label class="form-label">推理分块</label
              ><el-select v-model="rvc.chunk" class="full-width"
                ><el-option :value="80" label="80 ms · 极低延迟" /><el-option
                  :value="160"
                  label="160 ms · 平衡" /><el-option
                  :value="240"
                  label="240 ms · 稳定"
              /></el-select>
            </div>
          </div>
          <div class="rvc-footer">
            <span>参数预览不会启动音频引擎</span>
            <div>
              <el-checkbox v-model="rvc.lowLatency">低延迟模式</el-checkbox
              ><el-checkbox v-model="rvc.monitor">旁路监听</el-checkbox
              ><el-button disabled>加载 RVC 模型</el-button>
            </div>
          </div>
        </section>
      </template>

      <template v-if="activeTab === 'live2d'">
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">皮套与悬浮窗口</h2>
                <p class="panel-subtitle">独立透明窗口是 OBS 的采集来源</p>
              </div>
              <span class="soft-badge">窗口已可用</span>
            </div>
            <div class="panel-body">
              <div class="avatar-window-control">
                <div class="window-preview">
                  <div class="mini-avatar">2D</div>
                  <span>独立皮套窗口</span>
                </div>
                <div>
                  <strong>{{
                    avatarWindowVisible ? "窗口显示中" : "窗口已隐藏"
                  }}</strong>
                  <p>无边框 · 透明 · 置顶 · 可拖拽缩放</p>
                  <el-button
                    v-if="avatarWindowVisible"
                    @click="hideAvatarWindow"
                    >隐藏皮套窗口</el-button
                  ><el-button v-else type="primary" @click="openAvatarWindow"
                    >打开皮套窗口</el-button
                  >
                </div>
              </div>
              <div class="model-import">
                <label class="form-label">Live2D 模型</label>
                <div>
                  <el-input
                    :model-value="modelName"
                    readonly
                    placeholder="选择 .model3.json 文件"
                  /><el-button @click="chooseModel">选择模型</el-button
                  ><input
                    ref="modelInput"
                    class="visually-hidden"
                    type="file"
                    accept=".json"
                    @change="modelSelected"
                  />
                </div>
                <p class="field-help">
                  当前悬浮窗使用内置矢量预览形象，Cubism 渲染器待接入。
                </p>
              </div>
              <div class="physics-settings">
                <label class="form-label">物理与姿态参数</label>
                <div class="slider-block">
                  <div class="slider-label">
                    <span>呼吸幅度</span><span>{{ physics.breathing }}%</span>
                  </div>
                  <el-slider v-model="physics.breathing" :min="0" :max="100" />
                </div>
                <div class="slider-block">
                  <div class="slider-label">
                    <span>摆动幅度</span><span>{{ physics.swing }}%</span>
                  </div>
                  <el-slider v-model="physics.swing" :min="0" :max="100" />
                </div>
                <div class="slider-block">
                  <div class="slider-label">
                    <span>口型平滑</span><span>{{ physics.smoothing }}%</span>
                  </div>
                  <el-slider v-model="physics.smoothing" :min="0" :max="100" />
                </div>
              </div>
              <el-button text @click="resetAvatarPose">重置模型姿态</el-button>
            </div>
          </section>
          <section class="panel emotion-panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">情绪可视化调试</h2>
                <p class="panel-subtitle">实时向皮套窗口发送情绪和口型参数</p>
              </div>
              <span class="debug-badge">DEBUG</span>
            </div>
            <div class="panel-body">
              <div class="emotion-output">
                <span>当前情绪标签</span><code>{{ avatarState.emotion }}</code
                ><strong>{{
                  emotions.find((item) => item.value === avatarState.emotion)
                    ?.label
                }}</strong>
              </div>
              <div class="emotion-buttons">
                <button
                  v-for="emotion in emotions"
                  :key="emotion.value"
                  type="button"
                  :class="{ active: avatarState.emotion === emotion.value }"
                  @click="setEmotion(emotion.value)"
                >
                  {{ emotion.label }}
                </button>
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">情绪强度</label
                  ><span>{{ avatarState.intensity }}%</span>
                </div>
                <el-slider
                  v-model="avatarState.intensity"
                  :min="0"
                  :max="100"
                  @input="updateAvatarState"
                />
              </div>
              <div class="form-block slider-block">
                <div class="slider-label">
                  <label class="form-label">口型开合</label
                  ><span>{{ avatarState.mouthOpen }}%</span>
                </div>
                <el-slider
                  v-model="avatarState.mouthOpen"
                  :min="0"
                  :max="100"
                  @input="updateAvatarState"
                />
              </div>
              <div class="debug-stream">
                <div>
                  <span>emotion</span><code>{{ avatarState.emotion }}</code>
                </div>
                <div>
                  <span>mouth_open_y</span
                  ><code>{{ (avatarState.mouthOpen / 100).toFixed(2) }}</code>
                </div>
                <div>
                  <span>intensity</span
                  ><code>{{ (avatarState.intensity / 100).toFixed(2) }}</code>
                </div>
              </div>
              <el-button class="full-width" @click="openAvatarWindow"
                >在悬浮窗中查看效果</el-button
              >
            </div>
          </section>
        </div>
        <section class="panel mapping-panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">事件表情与动作映射</h2>
              <p class="panel-subtitle">
                映射配置预览，模型动作名需与导入资源一致
              </p>
            </div>
          </div>
          <el-table :data="expressionMappings"
            ><el-table-column
              prop="event"
              label="触发事件"
              min-width="160" /><el-table-column
              label="情绪标签"
              min-width="160"
              ><template #default="{ row }"
                ><el-select v-model="row.emotion"
                  ><el-option
                    v-for="emotion in emotions"
                    :key="emotion.value"
                    :value="emotion.value"
                    :label="
                      emotion.label
                    " /></el-select></template></el-table-column
            ><el-table-column label="Live2D 动作组" min-width="200"
              ><template #default="{ row }"
                ><el-input v-model="row.motion" /></template></el-table-column
          ></el-table>
        </section>
      </template>

      <template v-if="activeTab === 'rules'">
        <div class="rules-toolbar">
          <div class="rehearsal-setting">
            <div>
              <strong>安全演练模式</strong><span>只记录与播报，不发送公屏</span>
            </div>
            <el-switch
              v-model="settings.rehearsal"
              @change="persistSettings()"
            />
          </div>
          <el-button
            type="primary"
            class="action-button"
            @click="openRuleDialog()"
            >新建规则</el-button
          >
        </div>
        <section class="panel rules-panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">触发规则</h2>
              <p class="panel-subtitle">
                {{ rules.length }} 条规则 · 自动保存到本地 SQLite
              </p>
            </div>
            <span class="soft-badge">本地持久化</span>
          </div>
          <el-table :data="rules" style="width: 100%"
            ><el-table-column label="启用" width="76" align="center"
              ><template #default="{ row }"
                ><el-switch
                  v-model="row.enabled"
                  @change="toggleRule(row)" /></template></el-table-column
            ><el-table-column label="规则名称" min-width="150"
              ><template #default="{ row }"
                ><span class="rule-name">{{ row.name }}</span></template
              ></el-table-column
            ><el-table-column label="触发事件" width="120"
              ><template #default="{ row }"
                ><span class="event-pill">{{
                  eventTypeLabels[row.eventType as EventType]
                }}</span></template
              ></el-table-column
            ><el-table-column label="关键词正则" min-width="135"
              ><template #default="{ row }"
                ><code class="keyword-code">{{
                  row.keyword || "全部匹配"
                }}</code></template
              ></el-table-column
            ><el-table-column label="播报模板" min-width="260"
              ><template #default="{ row }"
                ><span class="rule-template">{{ row.template }}</span></template
              ></el-table-column
            ><el-table-column label="操作" width="125" align="right"
              ><template #default="{ row }"
                ><el-button text type="primary" @click="openRuleDialog(row)"
                  >编辑</el-button
                ><el-button text type="danger" @click="removeRule(row)"
                  >删除</el-button
                ></template
              ></el-table-column
            ></el-table
          >
        </section>
        <div class="moderation-grid">
          <section class="panel small-panel">
            <div class="panel-body">
              <h3>冷却与频率</h3>
              <div class="cooldown-fields">
                <label
                  >全局冷却<el-input-number
                    v-model="cooldowns.global"
                    :min="3"
                    :max="60"
                  /><span>秒</span></label
                ><label
                  >单用户冷却<el-input-number
                    v-model="cooldowns.user"
                    :min="1"
                    :max="300"
                  /><span>秒</span></label
                ><label
                  >每分钟上限<el-input-number
                    v-model="cooldowns.perMinute"
                    :min="1"
                    :max="60"
                  /><span>条</span></label
                >
              </div>
              <p class="field-help">风控参数预览，发送网关尚未开放。</p>
            </div>
          </section>
          <section class="panel small-panel">
            <div class="panel-body">
              <h3>黑名单与违禁词</h3>
              <el-input
                v-model="blacklist"
                type="textarea"
                :rows="3"
                placeholder="每行一个用户 ID 或违禁词"
              />
              <p class="field-help">本地过滤规则将在采集服务接入时生效。</p>
            </div>
          </section>
        </div>
      </template>

      <template v-if="activeTab === 'logs'">
        <section class="panel logs-page">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">事件与动作日志</h2>
              <p class="panel-subtitle">
                当前页面保留最近 100 条，文件日志将在后续接入
              </p>
            </div>
            <div class="log-actions">
              <el-radio-group v-model="logFilter" size="small"
                ><el-radio-button value="all">全部</el-radio-button
                ><el-radio-button value="event">事件</el-radio-button
                ><el-radio-button value="action">动作</el-radio-button
                ><el-radio-button value="error"
                  >错误</el-radio-button
                ></el-radio-group
              ><el-button size="small" @click="exportLogs">导出</el-button
              ><el-button size="small" text @click="logs = []">清空</el-button>
            </div>
          </div>
          <div v-if="filteredLogs.length" class="log-list logs-full">
            <div
              v-for="entry in filteredLogs"
              :key="entry.id"
              class="log-entry"
              :class="entry.kind"
            >
              <span class="log-time">{{ entry.time }}</span
              ><span class="log-marker" />
              <div>
                <div class="log-title">{{ entry.title }}</div>
                <div v-if="entry.detail" class="log-detail">
                  {{ entry.detail }}
                </div>
              </div>
            </div>
          </div>
          <div v-else class="empty-state">
            <div class="empty-visual"><span /><span /><span /></div>
            <strong>当前筛选下没有日志</strong>
            <p>在直播采集页发送模拟事件即可生成记录</p>
          </div>
        </section>
      </template>
    </main>
    </div>

    <el-dialog
      v-model="ruleDialogVisible"
      :title="editingRuleId ? '编辑规则' : '新建规则'"
      width="560px"
      append-to-body
    >
      <el-form label-position="top"
        ><el-form-item label="规则名称" required
          ><el-input
            v-model="ruleDraft.name"
            maxlength="50"
            placeholder="例如：进场欢迎" /></el-form-item
        ><el-form-item label="触发事件" required
          ><el-select v-model="ruleDraft.eventType" class="full-width"
            ><el-option
              v-for="option in eventTypeOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label" /></el-select></el-form-item
        ><el-form-item label="关键词正则（留空则匹配全部）"
          ><el-input
            v-model="ruleDraft.keyword"
            placeholder="例如：你好|hello" /></el-form-item
        ><el-form-item label="TTS 播报模板" required
          ><el-input
            v-model="ruleDraft.template"
            type="textarea"
            :rows="3"
            maxlength="500"
          />
          <div class="template-help">
            可用变量：<code>{nick}</code> <code>{content}</code>
            <code>{giftName}</code> <code>{giftCount}</code>
          </div></el-form-item
        ><el-form-item
          ><el-checkbox v-model="ruleDraft.enabled"
            >保存后立即启用</el-checkbox
          ></el-form-item
        ></el-form
      >
      <template #footer
        ><div class="dialog-footer">
          <el-button @click="ruleDialogVisible = false">取消</el-button
          ><el-button type="primary" :loading="savingRule" @click="saveRule"
            >保存规则</el-button
          >
        </div></template
      >
    </el-dialog>
  </div>
</template>
