<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, reactive, ref, watch, watchEffect } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { Window } from "@tauri-apps/api/window";

import { api, type MockState } from "./api";
import { SpeechQueue } from "./speech";
import {
  currentLinkage,
  fireEventExpression,
  live2dStore,
  loadAvatarModel,
  loadLive2dState,
  modelFileUrl,
  normalizeLinkage,
  normalizeWindowSize,
  normalizeWindowRatio,
  persistLive2d,
  pushStageConfig,
  pushWindowRatio,
  snapToRatio,
  resetExpression,
  setModelCatalog,
  avatarSpeechStarted,
  avatarSpeechEnded,
  stemOf,
  triggerExpression,
  triggerMotion,
  type AvatarDecoration,
  type AvatarStageConfig,
  type DecorationScene,
  type Live2dLinkage,
  type WindowRatioId,
} from "./avatar/link";
import type { ActingChannel, ActingSettings } from "./avatar/acting/types";
import {
  DEFAULT_BEHAVIOR_SETTINGS,
  STEP_LABELS,
  TRIGGER_LABELS,
  createBehaviorStep,
  createBehaviorTrigger,
  normalizeBehaviorSettings,
  type BehaviorStepKind,
  type BehaviorTrigger,
  type TriggerKind,
} from "./avatar/behaviors/types";
import { behaviorRuntime, dispatchBehaviorEvent, hasGiftBehavior, migrateGiftMappings, setBehaviorSettingsSource, syncBehaviorTimers } from "./avatar/behaviors";
import StagePreview from "./avatar/StagePreview.vue";
// 功能插件注册：import 即完成全部插件注册（pluginRegistry）
import "./avatar/plugins";
import { applySkin, defaultSkinIdOf, pluginRegistry } from "./avatar/plugins/registry";
import type { AvatarPlugin } from "./avatar/plugins/registry";
import { dispatchGiftChoreography, mainFeed, pluginFeedKey, pushDanmaku } from "./avatar/plugins/feed";
import { TEXT_FONTS } from "./avatar/fonts";
import brandIcon from "./assets/brand-icon.png";
import LiveAssistant from "./live-assistant/LiveAssistant.vue";
import MotionEditor from "./avatar/motion-editor/MotionEditor.vue";
import SvcEnginePanel from "./live-assistant/SvcEnginePanel.vue";
import AiConfigPanel from "./AiConfigPanel.vue";
import { AVATAR_EFFECTS } from "./avatar/effects";
import type { AppSettings, BreezeVoiceInfo, EventType, Live2dModelInfo, LiveEvent, TriggerRule } from "./types";

type TabId = "assistant" | "capture" | "ai" | "voice" | "live2d" | "rules" | "logs";

/**
 * 生成随机 ID。devUrl 是 http://192.168.x.x:1420 这类非安全上下文，
 * window.crypto.randomUUID 不存在，必须降级（localhost 与打包后不受影响）
 */
function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
/** Live2D 页内子 tab：皮肤管理 / 直播互动（互动玩法 + AI 联动等商业互动） */
const live2dSection = ref<"skin" | "interaction" | "motion">("skin");

const tabs: { id: TabId; label: string; short: string }[] = [
  { id: "assistant", label: "直播弹幕助手", short: "LIVE" },
  { id: "ai", label: "AI 配置", short: "AI" },
  { id: "voice", label: "语音与变声", short: "TTS" },
  { id: "live2d", label: "Live2D", short: "2D" },
  { id: "logs", label: "运行日志", short: "LOG" },
];
const activeTab = ref<TabId>("assistant");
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
import { VOICES as voices } from "./voices";

const settings = ref<AppSettings>({
  enabled: true,
  rehearsal: true,
  voice: "zh-CN-XiaoxiaoNeural",
  rate: 0,
  volume: 0,
  ttsProvider: "edge",
  breezeHosted: false,
  breezeVoiceId: "",
  breezeBaseUrl: "http://127.0.0.1:7860",
  breezeApiKey: "",
  breezeMode: "design",
  breezeInstruction: "",
  breezeRefText: "",
  breezeRefAudio: "",
  breezeCfgScale: 4,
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
const rvc = ref({ pitch: 0, chunk: 160, lowLatency: true, monitor: false });
const avatarWindowVisible = ref(false);
const live2dLoading = ref(false);
const rootInput = ref("");
const selectingSkin = ref("");
const linkageDraft = reactive<Live2dLinkage>({
  mouthSync: true,
  presetAiDispatch: true,
  dispatchMode: "mechanical",
  aiReplyExpression: "",
  eventExpressions: {},
  decorationScenes: [],
  activeSceneId: "",
  decorations: [],
  modelView: null,
  windowSize: null,
  windowRatio: "16:9",
  acting: {
    enabled: false,
    idleLifeEnabled: true,
    intensity: 0.5,
    channels: {
      blink: true,
      gaze: true,
      brows: true,
      mouthForm: true,
      head: true,
      body: true,
      breath: true,
    },
  },
  behaviors: { ...DEFAULT_BEHAVIOR_SETTINGS, triggers: [] },
});
// 行为运行时直接读编辑中的草稿：面板里改了触发器，点模拟立即按新配置执行
setBehaviorSettingsSource(() => linkageDraft.behaviors);
const currentModel = computed<Live2dModelInfo | null>(
  () =>
    live2dStore.state?.models.find(
      (item) => item.id === live2dStore.state?.currentModelId,
    ) ?? null,
);
const expressionOptions = computed(() =>
  (currentModel.value?.expressions ?? []).map((rel) => stemOf(rel)),
);
const motionOptions = computed(() =>
  (currentModel.value?.motions ?? []).map((rel) => stemOf(rel)),
);
// 当前模型清单同步给 link.ts（主播手动表演候选），并上报 Rust 作为 AI 表演白名单依据
watchEffect(() => {
  const model = currentModel.value;
  setModelCatalog(motionOptions.value, expressionOptions.value);
  if (model) {
    void api.reportAvatarCatalog(model.id, motionOptions.value, expressionOptions.value);
  }
});
// 按皮肤持久化的「允许 AI 使用」表演清单：未配置 = 全部允许（UI 呈现为全选）
const aiAllowDraft = reactive({ motions: [] as string[], expressions: [] as string[] });
async function loadAiAllow(): Promise<void> {
  if (!currentModel.value) {
    aiAllowDraft.motions = [];
    aiAllowDraft.expressions = [];
    return;
  }
  try {
    const allow = await api.getAiPerformanceAllow(currentModel.value.id);
    aiAllowDraft.expressions =
      allow.expressions.length || allow.motions.length
        ? allow.expressions
        : [...expressionOptions.value];
    aiAllowDraft.motions =
      allow.expressions.length || allow.motions.length ? allow.motions : [...motionOptions.value];
  } catch {
    aiAllowDraft.expressions = [...expressionOptions.value];
    aiAllowDraft.motions = [...motionOptions.value];
  }
}
watch(currentModel, () => void loadAiAllow(), { immediate: true });
async function saveAiAllow(): Promise<void> {
  if (!currentModel.value) return;
  try {
    await api.saveAiPerformanceAllow(
      currentModel.value.id,
      [...aiAllowDraft.motions],
      [...aiAllowDraft.expressions],
    );
  } catch (error) {
    ElMessage.error(String(error));
  }
}
// 每皮肤拟人参数手动绑定：channel -> 参数 id；留空表示按标准参数名自动匹配
const ACTING_CHANNEL_LABELS: { channel: ActingChannel; label: string }[] = [
  { channel: "mouthForm", label: "嘴形" },
  { channel: "gazeX", label: "视线 X" },
  { channel: "gazeY", label: "视线 Y" },
  { channel: "eyeOpenL", label: "左眼开合" },
  { channel: "eyeOpenR", label: "右眼开合" },
  { channel: "browY_L", label: "左眉高" },
  { channel: "browY_R", label: "右眉高" },
  { channel: "browAngle_L", label: "左眉角" },
  { channel: "browAngle_R", label: "右眉角" },
  { channel: "browForm_L", label: "左眉形" },
  { channel: "browForm_R", label: "右眉形" },
  { channel: "headYaw", label: "头部左右" },
  { channel: "headPitch", label: "头部俯仰" },
  { channel: "headRoll", label: "头部倾斜" },
  { channel: "bodyYaw", label: "身体左右" },
  { channel: "bodyRoll", label: "身体倾斜" },
  { channel: "breath", label: "呼吸" },
];
/** 皮套窗口加载模型后回报的参数 id 清单（绑定下拉用） */
const actingCatalog = ref<string[]>([]);
const actingBindings = reactive<Record<string, string>>({});
const bindingsOpen = ref(false);
async function loadActingBindings(): Promise<void> {
  if (!currentModel.value) return;
  try {
    const bindings = await api.getActingBindings(currentModel.value.id);
    for (const entry of ACTING_CHANNEL_LABELS) {
      actingBindings[entry.channel] = bindings[entry.channel] ?? "";
    }
  } catch {
    for (const entry of ACTING_CHANNEL_LABELS) actingBindings[entry.channel] = "";
  }
}
watch(currentModel, () => void loadActingBindings(), { immediate: true });
async function saveActingBindings(): Promise<void> {
  if (!currentModel.value) return;
  const payload: Record<string, string> = {};
  for (const entry of ACTING_CHANNEL_LABELS) {
    const value = (actingBindings[entry.channel] ?? "").trim();
    if (value) payload[entry.channel] = value;
  }
  try {
    await api.saveActingBindings(currentModel.value.id, payload);
    // 通知两个渲染窗口立即生效，无需重新加载模型
    await emit("avatar-acting-bindings", payload);
  } catch (error) {
    ElMessage.error(String(error));
  }
}
const cooldowns = ref({ global: 3, user: 30, perMinute: 10 });
const blacklist = ref("");
const assistantRuntime = reactive({ connected: false, bound: false, online: 0, tokens: 0, replied: 0 });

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
const currentVoiceLabel = computed(() => {
  if (settings.value.ttsProvider === "breeze") {
    if (settings.value.breezeHosted) {
      const picked = breezeVoices.value.find((voice) => voice.voiceId === settings.value.breezeVoiceId);
      return `Breeze · ${picked?.name ?? (settings.value.breezeVoiceId || "未选音色")}`;
    }
    const modeLabel =
      settings.value.breezeMode === "clone"
        ? "声音克隆"
        : settings.value.breezeMode === "direction"
          ? "克隆 + 指令"
          : "描述生成";
    return `Breeze · ${modeLabel}`;
  }
  return voices.find((voice) => voice.value === settings.value.voice)?.label ?? settings.value.voice;
});
let speechActive = false;
const speechQueue = new SpeechQueue({
  onItemStart: (_taskId, text) => {
    currentSpeech.value = text;
    pendingSpeech.value = speechQueue.pendingCount;
    // drain 每播一条 onItemStart 一次、整轮结束才 onIdle 一次：这里 latch 成轮次信号，
    // 否则两条队列交叉播音时口型会互相误关
    if (!speechActive) {
      speechActive = true;
      void avatarSpeechStarted();
    }
  },
  onItemEnd: (_taskId, ok, error) => {
    if (!ok && error) addLog("error", "播报失败", error);
  },
  onIdle: () => {
    currentSpeech.value = "";
    pendingSpeech.value = 0;
    if (speechActive) {
      speechActive = false;
      void avatarSpeechEnded();
    }
  },
  onMouth: (value) => {
    void emit("avatar-tts-mouth", value);
  },
  onItemDuration: (taskId, durationMs) => {
    void emit("avatar-speech-duration", { taskId, durationMs });
  },
  onItemProgress: (taskId, progress) => {
    void emit("avatar-speech-progress", { taskId, progress });
  },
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
let unlistenAvatarSize: UnlistenFn | undefined;
let unlistenAvatarStageRequest: UnlistenFn | undefined;
let unlistenActingCatalog: UnlistenFn | undefined;
let unlistenMockLog: UnlistenFn | undefined;

/** 本地弹幕模拟服务（mock）：进程由 Rust 侧托管，这里只管开关与日志 */
const mockState = reactive<MockState>({ running: false, port: 8790, script: null, error: null });
const mockPort = ref(8790);
const mockBusy = ref(false);
let mockPollTimer = 0;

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
      addLog("event", "模拟弹幕已启动", "端口 " + next.port + "，去「直播采集」绑定直播间后即可收到模拟事件");
    } else {
      addLog("action", "模拟弹幕已停止");
    }
  } catch (error) {
    addLog("error", "模拟弹幕启停失败", String(error));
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

function addLog(kind: LogEntry["kind"], title: string, detail = ""): void {
  logs.value.unshift({
    id: newId(),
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
    eventId: newId(),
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
    const expressionKey = { enter: "member", follow: "follow", gift: "gift" }[event.eventType as string];
    if (expressionKey) void fireEventExpression(expressionKey);
    // 装扮插件数据源：弹幕进弹幕插件，礼物走礼物互动编排
    if (event.eventType === "danmu" && event.content) void pushDanmaku(event.nick, event.content);
    // 旧礼物插件的固定编排：若该礼物已被行为触发器接管，让位给行为插件，避免重复表演
    if (event.eventType === "gift" && event.giftName && !hasGiftBehavior(event.giftName)) {
      void dispatchGiftChoreography(event.giftName);
    }
    // 行为插件：真实事件与模拟事件共用同一运行时（触发器匹配、冷却、去重都在 runtime 内）
    if (event.eventType === "danmu" && event.content) {
      dispatchBehaviorEvent({ kind: "keyword", text: event.content, eventId: event.eventId });
    } else if (event.eventType === "gift" && event.giftName) {
      dispatchBehaviorEvent({ kind: "gift", giftName: event.giftName, eventId: event.eventId });
    } else if (event.eventType === "enter") {
      dispatchBehaviorEvent({ kind: "enter", eventId: event.eventId });
    } else if (event.eventType === "follow") {
      dispatchBehaviorEvent({ kind: "follow", eventId: event.eventId });
    }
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
        // 旧规则引擎的观众播报改为创建 System 任务，经统一回复队列输出
        const enqueueResult = await api.enqueueSystemMessage(action.text);
        for (const record of enqueueResult.records) {
          addLog("action", record.ruleName, record.detail || record.text);
        }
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

function updateAssistantStatus(status: { connected: boolean; bound: boolean; online: number; tokens: number; replied: number }): void {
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

/* ---------- Breeze 参考音频选择 ---------- */

const breezeRefFileInput = ref<HTMLInputElement>();
const breezeRefAudioName = computed(() => {
  const path = settings.value.breezeRefAudio;
  if (!path) return "";
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
});

async function onBreezeRefFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    settings.value.breezeRefAudio = await api.saveBreezeRefAudio(bytes);
    await persistSettings();
    ElMessage.success("参考音频已保存");
  } catch (error) {
    ElMessage.error(`参考音频保存失败：${String(error)}`);
  }
}

/* ---------- Breeze 托管音色库 ---------- */

const breezeVoices = ref<BreezeVoiceInfo[]>([]);
const breezeVoicesLoading = ref(false);

const breezeUrlPlaceholder = computed(() =>
  settings.value.breezeHosted ? "https://api.breeze.blue" : "http://127.0.0.1:7860",
);

async function refreshBreezeVoices(): Promise<void> {
  breezeVoicesLoading.value = true;
  try {
    await persistSettings();
    breezeVoices.value = await api.listBreezeVoices();
    if (breezeVoices.value.length && !breezeVoices.value.some((voice) => voice.voiceId === settings.value.breezeVoiceId)) {
      settings.value.breezeVoiceId = breezeVoices.value[0].voiceId;
      await persistSettings();
    }
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    breezeVoicesLoading.value = false;
  }
}

async function onBreezeHostedChange(): Promise<void> {
  await persistSettings();
  if (settings.value.breezeHosted) void refreshBreezeVoices();
}

async function clearBreezeRefAudio(): Promise<void> {
  settings.value.breezeRefAudio = "";
  await persistSettings();
}

async function testSpeech(): Promise<void> {
  if (!testText.value.trim()) {
    ElMessage.warning("请输入试听内容");
    return;
  }
  await persistSettings();
  pendingSpeech.value += 1;
  // 语音试听走预览链路，不入回复队列（预览播放不需要 taskId 回执）
  speechQueue.enqueue({ taskId: `preview-${Date.now()}`, text: testText.value.trim() });
}

function stopSpeech(): void {
  speechQueue.stop();
  addLog("action", "停止播报", "已清空等待播放的语音");
}

async function openAvatarWindow(): Promise<void> {
  try {
    // 切换场景后 300ms 内就点开窗口时，持久化还没发生；皮套窗口是拉取式的，
    // 必须先落盘，否则它会拉到上一个场景的旧配置。
    await flushLinkageSave();
    await api.openAvatarWindow();
    avatarWindowVisible.value = true;
    const window = await Window.getByLabel("avatar");
    if (!window) return;
    // 窗口关闭期间可能错过了配置更新事件，显示后按持久化配置补推一次并恢复窗口尺寸
    if (linkageDraft.windowSize) {
      await window.setSize(
        new LogicalSize(linkageDraft.windowSize.width, linkageDraft.windowSize.height),
      );
    }
    void pushStageConfig(currentStageConfig());
  } catch (error) {
    ElMessage.error(`皮套窗口打开失败：${String(error)}`);
  }
}

async function hideAvatarWindow(): Promise<void> {
  await api.closeAvatarWindow();
  avatarWindowVisible.value = false;
}

function syncLinkageDraft(): void {
  // 首次加载回到第一位场景；之后（重新扫描/切换目录）保留用户当前选中的场景
  const preserveScene = linkageDraft.decorationScenes.length > 0;
  Object.assign(linkageDraft, normalizeLinkage(live2dStore.state?.linkage, { preserveScene }));
  void emit("avatar-acting-settings", linkageDraft.acting);
  // 旧礼物插件映射只迁移一次；迁移结果写回配置，之后以行为触发器为准
  if (!linkageDraft.behaviors.migrated) {
    const migrated = migrateGiftMappings(linkageDraft.decorations);
    if (migrated.length) {
      const existing = new Set(linkageDraft.behaviors.triggers.map((item) => item.id));
      for (const trigger of migrated) {
        if (!existing.has(trigger.id)) linkageDraft.behaviors.triggers.push(trigger);
      }
    }
    linkageDraft.behaviors.migrated = true;
    saveLinkage();
  }
  syncBehaviorTimers();
}

/** 切换装扮场景：当前装扮改为指向目标场景的数组（共享引用），后续编辑直接落在该场景里 */
function switchScene(id: string): void {
  const scene = linkageDraft.decorationScenes.find((item) => item.id === id);
  if (!scene || scene.id === linkageDraft.activeSceneId) return;
  linkageDraft.activeSceneId = scene.id;
  linkageDraft.decorations = scene.decorations;
  selectedDecorId.value = "";
  saveLinkage();
}

function addScene(): void {
  if (linkageDraft.decorationScenes.length >= 10) {
    ElMessage.warning("最多 10 个场景");
    return;
  }
  const scene: DecorationScene = {
    id: `scene-${newId()}`,
    name: `场景${linkageDraft.decorationScenes.length + 1}`,
    decorations: [],
  };
  linkageDraft.decorationScenes.push(scene);
  switchScene(scene.id);
}

function deleteScene(id: string): void {
  const scenes = linkageDraft.decorationScenes;
  if (scenes.length <= 1) {
    ElMessage.warning("至少保留一个场景");
    return;
  }
  const index = scenes.findIndex((item) => item.id === id);
  if (index < 0) return;
  scenes.splice(index, 1);
  if (linkageDraft.activeSceneId === id) switchScene(scenes[0].id);
  else saveLinkage();
}

async function refreshLive2d(): Promise<void> {
  live2dLoading.value = true;
  try {
    await loadLive2dState(true);
    rootInput.value = live2dStore.state?.root ?? "";
    syncLinkageDraft();
  } catch (error) {
    ElMessage.error(`皮肤目录读取失败：${String(error)}`);
  } finally {
    live2dLoading.value = false;
  }
}

async function applyRoot(): Promise<void> {
  if (!rootInput.value.trim()) {
    ElMessage.warning("请填写 Live2D 模型根目录的完整路径");
    return;
  }
  live2dLoading.value = true;
  try {
    live2dStore.state = await api.setLive2dRoot(rootInput.value.trim());
    rootInput.value = live2dStore.state.root;
    syncLinkageDraft();
    ElMessage.success(`已切换皮肤目录，发现 ${live2dStore.state.models.length} 个皮肤`);
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    live2dLoading.value = false;
  }
}

async function selectSkin(id: string): Promise<void> {
  selectingSkin.value = id;
  try {
    await persistLive2d(id, currentLinkage());
    await loadAvatarModel(id);
    // 换装只更新皮套窗口的模型；窗口是否打开由「打开直播窗口」按钮决定，不在这里自动唤起
  } catch (error) {
    ElMessage.error(`皮肤加载失败：${String(error)}`);
  } finally {
    selectingSkin.value = "";
  }
}

let linkageSaveTimer = 0;

/** 浏览器里直接预览 dist 时没有 Tauri IPC；此时 invoke/emit 都会抛
 *  `Cannot read properties of undefined (reading 'invoke')`，保存与广播需要跳过。 */
const hasTauriIpc = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function saveLinkage(): void {
  window.clearTimeout(linkageSaveTimer);
  if (!hasTauriIpc) {
    syncBehaviorTimers();
    return;
  }
  linkageSaveTimer = window.setTimeout(() => {
    void flushLinkageSave()
      .then(() => pushStageConfig(currentStageConfig()))
      .catch((error) => ElMessage.error(`联动设置保存失败：${String(error)}`));
  }, 300);
  // acting 设置实时广播给两个渲染窗口
  void emit("avatar-acting-settings", linkageDraft.acting);
  syncBehaviorTimers();
}

/** 立即写入联动配置（跳过 300ms 防抖），打开皮套窗口前必须先落盘再拉取 */
async function flushLinkageSave(): Promise<void> {
  window.clearTimeout(linkageSaveTimer);
  if (!hasTauriIpc) return;
  await persistLive2d(live2dStore.state?.currentModelId ?? "", { ...linkageDraft });
}

function updateActingSettings(partial: Partial<ActingSettings>): void {
  Object.assign(linkageDraft.acting, partial);
  saveLinkage();
}

function updateActingChannels(partial: Partial<ActingSettings["channels"]>): void {
  Object.assign(linkageDraft.acting.channels, partial);
  saveLinkage();
}

function triggerActingDemo(emotion: string, gesture: string): void {
  const plan = {
    gaze: "audience" as const,
    gesture: gesture as import("./avatar/acting/types").GestureIntent,
    beats: [{ at: 0.3, action: "emphasize" as const, strength: 0.4 }],
  };
  void emit("avatar-acting-demo", { plan, emotion, intensity: linkageDraft.acting.intensity });
}

const EMOTION_OPTIONS = [
  { value: "neutral", label: "平静" },
  { value: "gentle", label: "温柔" },
  { value: "happy", label: "开心" },
  { value: "excited", label: "兴奋" },
  { value: "moved", label: "感动" },
  { value: "surprised", label: "惊讶" },
  { value: "calm", label: "冷静" },
];
const GESTURE_OPTIONS = [
  { value: "nod", label: "点头" },
  { value: "shake", label: "摇头" },
  { value: "tiltLeft", label: "左歪头" },
  { value: "tiltRight", label: "右歪头" },
  { value: "lowerHead", label: "低头" },
  { value: "lookThinking", label: "思考" },
];
const BEHAVIOR_CATEGORIES: { kind: TriggerKind | "song"; label: string; hint: string }[] = [
  { kind: "gift", label: "礼物", hint: "观众送出匹配的礼物时触发" },
  { kind: "keyword", label: "弹幕关键词", hint: "弹幕包含匹配的关键词时触发" },
  { kind: "enter", label: "观众进场", hint: "观众进入直播间时触发" },
  { kind: "follow", label: "新增关注", hint: "有人新增关注时触发" },
  { kind: "song", label: "弹幕点歌", hint: "" },
  { kind: "timer", label: "定时", hint: "按固定秒数间隔循环触发" },
];
const BEHAVIOR_STEP_KINDS: { kind: BehaviorStepKind; label: string }[] = [
  { kind: "perform", label: "表演" },
  { kind: "burst", label: "粒子" },
  { kind: "subtitle", label: "字幕" },
  { kind: "song", label: "点歌" },
];
const activeBehaviorCategory = ref<TriggerKind | "song">("gift");
const behaviorEditingId = ref("");
const behaviorImportInput = ref<HTMLInputElement>();
/** 右侧展开编辑的触发器：点「编辑」向下展开 */
const editingTrigger = computed(
  () => linkageDraft.behaviors.triggers.find((item) => item.id === behaviorEditingId.value) ?? null,
);
/** 当前分类下的触发器列表 */
const activeTriggers = computed(() =>
  activeBehaviorCategory.value === "song"
    ? []
    : linkageDraft.behaviors.triggers.filter((item) => item.kind === activeBehaviorCategory.value),
);
const activeBehaviorMeta = computed(
  () => BEHAVIOR_CATEGORIES.find((item) => item.kind === activeBehaviorCategory.value) ?? BEHAVIOR_CATEGORIES[0],
);
const activeBehaviorLabel = computed(() => activeBehaviorMeta.value.label);
const activeBehaviorHint = computed(() => activeBehaviorMeta.value.hint);

function behaviorCountOf(kind: TriggerKind | "song"): number {
  if (kind === "song") return 0;
  return linkageDraft.behaviors.triggers.filter((item) => item.kind === kind).length;
}

function selectBehaviorCategory(kind: TriggerKind | "song"): void {
  activeBehaviorCategory.value = kind;
  behaviorEditingId.value = "";
}

function toggleBehaviorEditor(trigger: BehaviorTrigger): void {
  behaviorEditingId.value = behaviorEditingId.value === trigger.id ? "" : trigger.id;
}
function addBehaviorTrigger(kind: TriggerKind): void {
  const trigger = createBehaviorTrigger(kind);
  activeBehaviorCategory.value = kind;
  linkageDraft.behaviors.triggers.push(trigger);
  behaviorEditingId.value = trigger.id;
  saveLinkage();
}

/** 导出当前触发器配置，方便备份或换机器 */
function exportBehaviors(): void {
  const blob = new Blob([JSON.stringify(linkageDraft.behaviors, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "live2d-behaviors.json";
  link.click();
  URL.revokeObjectURL(url);
}

/** 导入时整体替换，normalize 负责补齐字段与各项上限 */
async function importBehaviors(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()) as unknown;
    const next = normalizeBehaviorSettings(parsed);
    linkageDraft.behaviors = next;
    behaviorEditingId.value = "";
    syncBehaviorTimers();
    await saveLinkage();
    ElMessage.success(`已导入 ${next.triggers.length} 条触发器`);
  } catch {
    ElMessage.error("导入失败：文件不是有效的触发器配置");
  }
}

function removeBehaviorTrigger(id: string): void {
  const index = linkageDraft.behaviors.triggers.findIndex((item) => item.id === id);
  if (index >= 0) linkageDraft.behaviors.triggers.splice(index, 1);
  if (behaviorEditingId.value === id) behaviorEditingId.value = "";
  saveLinkage();
}

async function confirmRemoveBehaviorTrigger(trigger: BehaviorTrigger): Promise<void> {
  const name = trigger.label || trigger.match || TRIGGER_LABELS[trigger.kind];
  try {
    await ElMessageBox.confirm(`确定删除触发器「${name}」吗？`, "删除触发器", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  removeBehaviorTrigger(trigger.id);
}

function addBehaviorStep(trigger: BehaviorTrigger, kind: BehaviorStepKind): void {
  if (trigger.steps.length >= 12) return;
  trigger.steps.push(createBehaviorStep(kind));
  saveLinkage();
}

function removeBehaviorStep(trigger: BehaviorTrigger, stepId: string): void {
  const index = trigger.steps.findIndex((step) => step.id === stepId);
  if (index >= 0) trigger.steps.splice(index, 1);
  saveLinkage();
}

function simulateBehavior(trigger: BehaviorTrigger): void {
  void behaviorRuntime().simulate(trigger.id);
}

/** 主窗口的唯一数据源就是 linkageDraft，预览与推送都从这里取 */function currentStageConfig(): AvatarStageConfig {
  return {
    decorations: linkageDraft.decorations,
    modelView: linkageDraft.modelView,
  };
}

/** 皮套窗口默认尺寸：16:9 横屏直播画布（768×432 恰好是整数比例） */
const AVATAR_DEFAULT_SIZE = { width: 768, height: 432 };

/** 皮套窗口自定义尺寸（宽×高，逻辑像素） */
const customSize = reactive({ ...AVATAR_DEFAULT_SIZE });

/** 预览区显示的窗口比例：未设置时按当前尺寸模式吸附默认尺寸（默认 16:9） */
const stageSize = computed(
  () => linkageDraft.windowSize ?? snapToRatio({ ...AVATAR_DEFAULT_SIZE }, currentRatio.value),
);

/** 应用窗口尺寸：立即保存并同步预览，皮套窗口 setSize 防抖避免滑杆拖动时频繁调用 */
let applySizeTimer = 0;

/**
 * 正在程序化设置的窗口尺寸。皮套窗口在 setSize 过程中会回传若干中间尺寸，
 * 若不屏蔽会被 onAvatarWindowSize 当成用户拖拽结果再吸附一次，窗口就会被
 * 钳到最小值（实测 509→280）。这里记录目标值，回传一致才放行。
 */
let programmaticResize: { width: number; height: number; until: number } | null = null;

async function applyWindowSize(size: { width: number; height: number }): Promise<void> {
  const preset = RATIO_PRESETS.find((item) => item.id === currentRatio.value);
  const target = preset ? snapToRatio(size, preset.id) : size;
  linkageDraft.windowSize = { width: target.width, height: target.height };
  customSize.width = target.width;
  customSize.height = target.height;
  saveLinkage();
  window.clearTimeout(applySizeTimer);
  applySizeTimer = window.setTimeout(async () => {
    programmaticResize = { ...target, until: Date.now() + 1500 };
    try {
      const win = await Window.getByLabel("avatar");
      if (!win) {
        programmaticResize = null;
        return;
      }
      await win.setSize(new LogicalSize(target.width, target.height));
      // 回读实际尺寸：被窗口最小尺寸等约束钳制时同步回配置，避免显示与真实不一致
      const actual = await win.innerSize();
      const scale = await win.scaleFactor();
      const actualW = Math.round(actual.width / scale);
      const actualH = Math.round(actual.height / scale);
      if (Math.abs(actualW - target.width) > 2 || Math.abs(actualH - target.height) > 2) {
        const corrected = preset
          ? snapToRatio({ width: actualW, height: actualH }, preset.id)
          : { width: actualW, height: actualH };
        linkageDraft.windowSize = { ...corrected };
        customSize.width = corrected.width;
        customSize.height = corrected.height;
        saveLinkage();
      }
    } catch (error) {
      ElMessage.error(`窗口尺寸应用失败：${String(error)}`);
    } finally {
      programmaticResize = null;
    }
  }, 200);
}

/**
 * 启动时按持久化的尺寸模式还原窗口：锁比例模式按该比例吸附（旧配置里 3:4 等
 * 非预设尺寸会被纠正），自定义模式保留上次保存的宽高不动。
 */
function applyStartupWindow(): void {
  const preset = RATIO_PRESETS.find((item) => item.id === currentRatio.value);
  if (!preset) {
    if (linkageDraft.windowSize) {
      customSize.width = linkageDraft.windowSize.width;
      customSize.height = linkageDraft.windowSize.height;
      void applyWindowSize({ ...customSize });
    }
    return;
  }
  const baseWidth = linkageDraft.windowSize?.width ?? AVATAR_DEFAULT_SIZE.width;
  const snapped = snapToRatio({ width: baseWidth, height: 0 }, preset.id);
  customSize.width = snapped.width;
  customSize.height = snapped.height;
  if (
    linkageDraft.windowSize?.width === snapped.width &&
    linkageDraft.windowSize?.height === snapped.height
  ) {
    return;
  }
  void applyWindowSize(snapped);
}

/** 角色自动适配开关：关闭后进入手动视图（默认居中、自动大小） */
function setModelAutoFit(value: boolean | string | number): void {
  linkageDraft.modelView = value ? null : { x: 50, y: 0, scale: 100 };
  saveLinkage();
}

const decorationFileInput = ref<HTMLInputElement>();

function pickDecorationImage(): void {
  decorationFileInput.value?.click();
}

/** 读取并压缩图片为 dataURL：限制最长边，控制持久化体积；PNG 保留透明通道 */
function readImageDataUrl(file: File, maxEdge = 1600): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(image.width, image.height, 1));
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建绘图上下文");
        ctx.drawImage(image, 0, 0, width, height);
        // PNG/GIF/WEBP 保留透明，其余统一 JPEG 压缩
        const keepAlpha = /png|gif|webp/i.test(file.type);
        resolve(canvas.toDataURL(keepAlpha ? "image/png" : "image/jpeg", 0.85));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("图片解析失败"));
    };
    image.src = objectUrl;
  });
}

async function onDecorationFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const src = await readImageDataUrl(file);
    // 默认作为贴图加入，可在卡片上「设为背景」
    linkageDraft.decorations.push({
      id: newId(),
      kind: "image",
      name: file.name || "装饰图片",
      src,
      effect: "",
      text: "",
      color: "#ffffff",
      fontSize: 8,
      fontFamily: "",
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
      role: "overlay",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      zIndex: 0,
      opacity: 100,
      rotation: 0,
      enabled: true,
    });
    saveLinkage();
    ElMessage.success("已添加图片图层，可在下方调整大小、位置与层级");
  } catch (error) {
    ElMessage.error(`图片读取失败：${String(error)}`);
  }
}

function removeDecoration(id: string): void {
  const index = linkageDraft.decorations.findIndex((item) => item.id === id);
  if (index >= 0) {
    linkageDraft.decorations.splice(index, 1);
    saveLinkage();
  }
}

/** 按层级排序后交换相邻图层的 zIndex，实现上移/下移 */
function moveDecoration(id: string, delta: -1 | 1): void {
  const sorted = [...linkageDraft.decorations].sort((a, b) => a.zIndex - b.zIndex);
  const index = sorted.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= sorted.length) return;
  const current = sorted[index];
  const neighbor = sorted[target];
  const tmp = current.zIndex;
  current.zIndex = neighbor.zIndex;
  neighbor.zIndex = tmp;
  saveLinkage();
}

const MAX_DECORATION_VIDEO_BYTES = 30 * 1024 * 1024;
const videoFileInput = ref<HTMLInputElement>();
const avatarEffects = AVATAR_EFFECTS;

function pickDecorationVideo(): void {
  videoFileInput.value?.click();
}

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("文件读取失败"));
    reader.readAsDataURL(file);
  });
}

async function onDecorationVideoChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (file.size > MAX_DECORATION_VIDEO_BYTES) {
    ElMessage.error("视频超过 30MB，请压缩后再添加（视频会随配置持久化）");
    return;
  }
  try {
    const src = await readFileDataUrl(file);
    // 默认作为贴图加入，可在卡片上「设为背景」
    linkageDraft.decorations.push({
      id: newId(),
      kind: "video",
      name: file.name || "视频",
      src,
      effect: "",
      text: "",
      color: "#ffffff",
      fontSize: 8,
      fontFamily: "",
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
      role: "overlay",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      zIndex: 0,
      opacity: 100,
      rotation: 0,
      enabled: true,
    });
    saveLinkage();
    ElMessage.success("已添加视频图层，可在下方调整大小、位置与层级");
  } catch (error) {
    ElMessage.error(`视频读取失败：${String(error)}`);
  }
}

/** 动效是否已开启（每种动效同时只保留一个图层） */
function isEffectActive(effectId: string): boolean {
  return linkageDraft.decorations.some(
    (item) => item.kind === "effect" && item.effect === effectId && item.enabled,
  );
}

/** 选择式开关：未选 → 添加图层并选中；已选 → 移除图层 */
function toggleEffect(effectId: string): void {
  try {
    const preset = AVATAR_EFFECTS.find((item) => item.id === effectId);
    if (!preset) {
      ElMessage.error(`未知动效类型：${effectId}`);
      return;
    }
    const index = linkageDraft.decorations.findIndex(
      (item) => item.kind === "effect" && item.effect === effectId,
    );
    if (index >= 0) {
      linkageDraft.decorations.splice(index, 1);
      saveLinkage();
      ElMessage.success(`已关闭动效「${preset.label}」`);
      return;
    }
    linkageDraft.decorations.push({
      id: newId(),
      kind: "effect",
      name: `动效 · ${preset.label}`,
      src: "",
      effect: preset.id,
      effectScale: 1,
      text: "",
      color: "#ffffff",
      fontSize: 8,
      fontFamily: "",
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
      role: "overlay",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      zIndex: 11,
      opacity: 100,
      rotation: 0,
      enabled: true,
    });
    saveLinkage();
    ElMessage.success(`已开启动效「${preset.label}」，效果立即显示在预览区`);
  } catch (error) {
    ElMessage.error(`切换动效失败：${String(error)}`);
  }
}

function effectLabel(effectId: string): string {
  return AVATAR_EFFECTS.find((item) => item.id === effectId)?.label ?? "动效";
}

function effectColor(effectId: string): string {
  return AVATAR_EFFECTS.find((item) => item.id === effectId)?.color ?? "#8790a5";
}

/** 动效列表缩略图的镂空 SVG（静态模板字符串，无外部输入） */
function effectIconSvg(effectId: string): string {
  const preset = AVATAR_EFFECTS.find((item) => item.id === effectId);
  if (!preset) return "";
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${preset.icon}</svg>`;
}

/** 背景 ⇄ 贴图 角色切换：背景强制铺满并沉到最底层；转回贴图给一个居中的默认尺寸 */
function toggleDecorRole(id: string): void {
  const decor = linkageDraft.decorations.find((item) => item.id === id);
  if (!decor || decor.kind === "effect" || decor.kind === "text" || decor.kind === "plugin") return;
  if (decor.role === "background") {
    decor.role = "overlay";
    decor.x = 20;
    decor.y = 20;
    decor.width = 60;
    decor.height = 60;
  } else {
    decor.role = "background";
    decor.x = 0;
    decor.y = 0;
    decor.width = 100;
    decor.height = 100;
    decor.zIndex = 0;
  }
  saveLinkage();
}

/** ---------- 三栏装扮台：选中态 / 筛选 / 比例配置 ---------- */

const selectedDecorId = ref("");
const expandedId = ref("");
const modelSelected = ref(false);
const previewFilter = reactive({ background: true, overlay: true, effect: true });
/** 预览缩放（只影响中间预览区显示，不影响皮套窗口） */
const previewZoom = ref(100);

const selectedDecor = computed(
  () => linkageDraft.decorations.find((item) => item.id === selectedDecorId.value) ?? null,
);

/** 已添加元素列表：按层级从高到低显示 */
const sortedDecorations = computed(() =>
  [...linkageDraft.decorations].sort((a, b) => b.zIndex - a.zIndex),
);

const imageDecors = computed(() =>
  linkageDraft.decorations.filter((item) => item.kind === "image"),
);
const videoDecors = computed(() =>
  linkageDraft.decorations.filter((item) => item.kind === "video"),
);
const textDecors = computed(() =>
  linkageDraft.decorations.filter((item) => item.kind === "text"),
);

function selectDecor(id: string): void {
  selectedDecorId.value = id;
  if (id) {
    modelSelected.value = false;
    expandedId.value = id;
  }
}

function selectModel(): void {
  modelSelected.value = true;
  selectedDecorId.value = "";
}

/** 预览里首次拖动角色时，把自动适配转为自定义位置 */
function onInitModelView(): void {
  if (!linkageDraft.modelView) {
    linkageDraft.modelView = { x: 50, y: 0, scale: 100 };
    saveLinkage();
  }
}

function toggleFilter(key: "background" | "overlay" | "effect"): void {
  previewFilter[key] = !previewFilter[key];
}

function showAllFilters(): void {
  previewFilter.background = true;
  previewFilter.overlay = true;
  previewFilter.effect = true;
}

const allFiltersOn = computed(
  () => previewFilter.background && previewFilter.overlay && previewFilter.effect,
);

/** 展示比例配置：比例预设 + 高度滑杆推导宽度，也可自定义宽高 */
const RATIO_PRESETS: { id: Exclude<WindowRatioId, "free">; w: number; h: number }[] = [
  { id: "16:9", w: 16, h: 9 },
  { id: "4:3", w: 4, h: 3 },
  { id: "1:1", w: 1, h: 1 },
  { id: "9:16", w: 9, h: 16 },
];
/**
 * 尺寸模式（持久化在联动配置里）：free = 自定义；其余为锁定比例，
 * 皮套窗口拖拽时只能等比缩放。写入时同步通知皮套窗口。
 */
const currentRatio = computed<WindowRatioId>({
  get: () => normalizeWindowRatio(linkageDraft.windowRatio),
  set: (value) => {
    const next = normalizeWindowRatio(value);
    if (linkageDraft.windowRatio === next) return;
    linkageDraft.windowRatio = next;
    saveLinkage();
    void pushWindowRatio(next);
  },
});

/** 点比例预设：锁定该比例，并按当前高度联动宽度立即应用；「自定义」只切模式不改尺寸 */
function setRatio(id: string): void {
  const next = normalizeWindowRatio(id);
  currentRatio.value = next;
  const preset = RATIO_PRESETS.find((item) => item.id === next);
  if (!preset) {
    void applyWindowSize({ ...customSize });
    return;
  }
  const height = Math.min(3840, Math.max(360, Math.round(customSize.height)));
  const width = Math.min(3840, Math.max(280, Math.round((height * preset.w) / preset.h)));
  void applyWindowSize({ width, height: Math.round((width * preset.h) / preset.w) });
}

/** 控制区改「高度」：锁比例时宽度按比例联动，自定义时只改高度 */
function applySizeFromHeight(): void {
  const preset = RATIO_PRESETS.find((item) => item.id === currentRatio.value);
  if (!preset) {
    applyCustomSize();
    return;
  }
  const height = Math.min(3840, Math.max(360, Math.round(customSize.height)));
  const width = Math.min(3840, Math.max(280, Math.round((height * preset.w) / preset.h)));
  void applyWindowSize({ width, height: Math.round((width * preset.h) / preset.w) });
}

/** 控制区改「宽度」：锁比例时高度按比例联动，自定义时只改宽度 */
function applySizeFromWidth(): void {
  const preset = RATIO_PRESETS.find((item) => item.id === currentRatio.value);
  if (!preset) {
    applyCustomSize();
    return;
  }
  void applyWindowSize(snapToRatio({ ...customSize }, preset.id));
}

/** 滑杆/输入框在提交（松手/回车）后才应用：拖动过程中数值实时显示，但预览与皮套窗口不逐帧重排，避免角色抖动 */
function applyCustomSize(): void {
  currentRatio.value = "free";
  void applyWindowSize({ ...customSize });
}

/** 元素属性面板：动效用单个「大小」滑杆同改宽高 */
function setDecorSize(decor: AvatarDecoration, value: number): void {
  decor.width = value;
  decor.height = value;
  saveLinkage();
}

/** 动效粒子大小倍率（只改飘落物/星星等粒子尺寸，不改图层面积） */
function setDecorEffectScale(decor: AvatarDecoration, value: number): void {
  decor.effectScale = value;
  saveLinkage();
}

/** ---------- 艺术字 ---------- */

const textDraft = ref("");
const textColorDraft = ref("#ffd75e");

const textFontGroups = computed(() => {
  const groups: { label: string; items: typeof TEXT_FONTS }[] = [];
  for (const font of TEXT_FONTS) {
    let group = groups.find((item) => item.label === font.group);
    if (!group) {
      group = { label: font.group, items: [] };
      groups.push(group);
    }
    group.items.push(font);
  }
  return groups;
});

function addTextDecor(): void {
  const text = textDraft.value.trim();
  if (!text) {
    ElMessage.warning("请先输入文字内容");
    return;
  }
  linkageDraft.decorations.push({
    id: newId(),
    kind: "text",
    name: text.length > 12 ? `${text.slice(0, 12)}…` : text,
    src: "",
    effect: "",
    text,
    color: textColorDraft.value,
    fontSize: 8,
    fontFamily: "",
    strokeColor: "#000000",
    strokeWidth: 2,
    bold: true,
    role: "overlay",
    x: 20,
    y: 5,
    width: 60,
    height: 10,
    zIndex: 12,
    opacity: 100,
    rotation: 0,
    enabled: true,
  });
  textDraft.value = "";
  saveLinkage();
  ElMessage.success("已添加艺术字，可在画布上拖动调整位置");
}

/** 修改艺术字内容（同步列表里的展示名） */
function setDecorText(decor: AvatarDecoration, value: string): void {
  decor.text = value;
  decor.name = value.length > 12 ? `${value.slice(0, 12)}…` : value;
  saveLinkage();
}

/** 装扮台预览的插件数据源：直播事件写入 mainFeed，预览画布与皮套窗口（经事件同步）共用同一 inject key */
provide(pluginFeedKey, mainFeed);

/** ---------- 功能插件 ---------- */

/** 功能插件折叠面板展开态 */
const pluginsPanelOpen = ref(true);
/** 已注册插件列表（注册表驱动，新增插件自动出现在面板里） */
const pluginList: AvatarPlugin[] = pluginRegistry.list();

/** 左侧插件按钮：加入画布，几何与默认配置取自插件注册表 */
function addPluginDecor(pluginId: string): void {
  const plugin = pluginRegistry.get(pluginId);
  if (!plugin) {
    ElMessage.error(`未知插件：${pluginId}`);
    return;
  }
  const geometry = plugin.defaultGeometry();
  linkageDraft.decorations.push({
    id: newId(),
    kind: "plugin",
    name: plugin.label,
    src: "",
    effect: "",
    text: "",
    color: "#ffffff",
    fontSize: 8,
    fontFamily: "",
    strokeColor: "",
    strokeWidth: 0,
    bold: false,
    role: "overlay",
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,
    height: geometry.height,
    zIndex: geometry.zIndex,
    opacity: 100,
    rotation: 0,
    enabled: true,
    pluginId: plugin.id,
    pluginConfig: plugin.defaultConfig(),
    skinId: defaultSkinIdOf(plugin),
  });
  saveLinkage();
  ElMessage.success(`已添加插件「${plugin.label}」，可在画布上拖动调整位置`);
}

/** 元素列表里插件图标的镂空 SVG */
function pluginIconSvg(pluginId: string): string {
  const plugin = pluginRegistry.get(pluginId);
  if (!plugin) return "";
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${plugin.icon}</svg>`;
}

/** 元素列表里艺术字的图标：与动效/插件一致的镂空线性图标（「T」字形） */
function textIconSvg(): string {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6h14M12 6v12M9 18h6" /></svg>';
}

function pluginColor(pluginId: string): string {
  return pluginRegistry.get(pluginId)?.color ?? "#8790a5";
}

/** 选中的插件元素对应的注册表条目（属性面板渲染它的专属配置编辑器） */
const selectedPlugin = computed<AvatarPlugin | null>(() =>
  selectedDecor.value?.kind === "plugin"
    ? pluginRegistry.get(selectedDecor.value.pluginId ?? "") ?? null
    : null,
);

/** 换肤 = 应用皮肤的外观预设包（应用后仍可在外观编辑器里逐项微调） */
function onPluginSkinChange(decor: AvatarDecoration, skinId: string): void {
  decor.skinId = skinId;
  const skin = pluginRegistry.get(decor.pluginId ?? "")?.skins.find((item) => item.id === skinId);
  if (skin && decor.pluginConfig) {
    decor.pluginConfig = { ...decor.pluginConfig, appearance: applySkin(skin) };
  }
  saveLinkage();
}

/** 插件配置面板整体替换 pluginConfig（含外观） */
function onPluginPanelUpdate(decor: AvatarDecoration, config: Record<string, unknown>): void {
  decor.pluginConfig = config;
  saveLinkage();
}

async function previewExpression(name: string): Promise<void> {
  await triggerExpression(name, true);
}

async function previewMotion(rel: string): Promise<void> {
  await triggerMotion(stemOf(rel));
}

/** 联动下拉选择后立即触发一次，让皮套窗口和预览窗口都能现场看到效果；编排区按互动触发处理（表情自动淡回默认） */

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

/** 皮套窗口拖拽缩放后回传尺寸：锁比例时按该比例吸附，自定义时直接采用 */
function onAvatarWindowSize(payload: { width: number; height: number }): void {
  const raw = normalizeWindowSize(payload);
  if (!raw) return;
  if (programmaticResize) {
    if (Date.now() > programmaticResize.until) {
      programmaticResize = null;
    } else {
      // 程序化 setSize 期间的中间尺寸与最终回传都跳过：目标值已在 applyWindowSize 里保存过
      return;
    }
  }
  const preset = RATIO_PRESETS.find((item) => item.id === currentRatio.value);
  const size = preset ? snapToRatio(raw, preset.id) : raw;
  if (
    linkageDraft.windowSize?.width === size.width &&
    linkageDraft.windowSize?.height === size.height
  ) {
    return; // 与控制区应用的一致（applyWindowSize 回环），不重复保存
  }
  if (preset && (size.width !== raw.width || size.height !== raw.height)) {
    // 锁比例模式下窗口若偏离比例（例如最小尺寸钳制），主动纠回该比例
    void applyWindowSize(size);
    return;
  }
  linkageDraft.windowSize = { ...size };
  customSize.width = size.width;
  customSize.height = size.height;
  saveLinkage();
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
  await refreshLive2d();
  applyStartupWindow();
  const avatar = await Window.getByLabel("avatar");
  avatarWindowVisible.value = (await avatar?.isVisible()) ?? false;
  unlistenAvatarVisibility = await listen<{ visible: boolean }>(
    "avatar-window-visibility",
    (event) => { avatarWindowVisible.value = event.payload.visible; },
  );
  unlistenAvatarSize = await listen<{ width: number; height: number }>(
    "avatar-window-size",
    (event) => onAvatarWindowSize(event.payload),
  );
  // 皮套窗口（创建/获得焦点时）请求补推：它可能在隐藏期间错过配置更新事件，按当前草稿立即同步
  unlistenAvatarStageRequest = await listen("avatar-stage-request", () => {
    void pushStageConfig(currentStageConfig());
    // 皮套窗口可能错过比例切换事件，这里补推一次当前尺寸模式
    void pushWindowRatio(currentRatio.value);
  });
  // 皮套窗口加载模型后回报参数清单，绑定面板据此列出可选项
  unlistenActingCatalog = await listen<{ modelId: string; ids: string[] }>(
    "avatar-param-catalog",
    (event) => {
      actingCatalog.value = event.payload.ids;
    },
  );
  await refreshMockState();
  mockPort.value = mockState.port || 8790;
  // mock 也可能被外部脚本启停，轮询让开关状态保持一致
  mockPollTimer = window.setInterval(() => {
    void refreshMockState();
  }, 3000);
  unlistenMockLog = await listen<{ stream: "out" | "err"; line: string }>("mock-log", (event) => {
    addLog(event.payload.stream === "err" ? "error" : "event", "模拟弹幕", event.payload.line);
  });
});

onBeforeUnmount(() => {
  speechQueue.stop();
  window.clearInterval(mockPollTimer);
  unlistenMockLog?.();
  unlistenAvatarVisibility?.();
  unlistenAvatarSize?.();
  unlistenAvatarStageRequest?.();
  unlistenActingCatalog?.();
});
</script>

<template>
  <div class="control-center">
    <header class="global-statusbar">
      <div class="status-brand">
        <img class="brand-mark" :src="brandIcon" alt="LiveAgentLink" />
        <div><strong>LiveAgentLink</strong><span>本地直播智能体</span></div>
      </div>
      <div class="runtime-statuses">
        <div class="runtime-item">
          <span
            class="runtime-dot"
            :class="assistantRuntime.connected ? 'connected' : assistantRuntime.bound ? 'warning' : 'neutral'"
          />
          <div>
            <small>直播间链接</small
            ><strong>{{
              assistantRuntime.connected
                ? "已连接"
                : assistantRuntime.bound
                  ? "已绑定 · 未连接"
                  : "未绑定"
            }}</strong>
          </div>
        </div>
        <div class="runtime-item">
          <span class="runtime-dot neutral" />
          <div><small>Token 消耗</small><strong>本次 {{ assistantRuntime.tokens }}</strong></div>
        </div>
        <div class="runtime-item">
          <span class="runtime-dot connected" />
          <div><small>本地核心</small><strong>运行中</strong></div>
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
      <LiveAssistant
        v-show="activeTab === 'assistant'"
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
        <AiConfigPanel />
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
                <label class="form-label">TTS 供应商</label>
                <el-radio-group v-model="settings.ttsProvider" @change="persistSettings()">
                  <el-radio-button value="edge">Edge-TTS（免费·联网）</el-radio-button>
                  <el-radio-button value="breeze">Breeze TTS 2</el-radio-button>
                </el-radio-group>
              </div>
              <template v-if="settings.ttsProvider === 'breeze'">
                <div class="form-block">
                  <label class="form-label">部署方式</label>
                  <el-radio-group v-model="settings.breezeHosted" @change="onBreezeHostedChange()">
                    <el-radio-button :value="false">本地服务</el-radio-button>
                    <el-radio-button :value="true">托管 API（官方音色库）</el-radio-button>
                  </el-radio-group>
                </div>
                <div class="form-block">
                  <label class="form-label">Breeze 接口地址</label>
                  <el-input v-model="settings.breezeBaseUrl" :placeholder="breezeUrlPlaceholder" @change="persistSettings()" />
                </div>
                <div class="form-block">
                  <label class="form-label">API Key（托管 API 需要，本地留空）</label>
                  <el-input v-model="settings.breezeApiKey" type="password" show-password @change="persistSettings()" />
                </div>
                <template v-if="settings.breezeHosted">
                  <div class="form-block">
                    <label class="form-label">音色库（官方预设音色）</label>
                    <div class="room-input">
                      <el-select v-model="settings.breezeVoiceId" placeholder="点右侧「刷新音色库」拉取" clearable filterable style="flex: 1" @change="persistSettings()">
                        <el-option v-for="voice in breezeVoices" :key="voice.voiceId" :value="voice.voiceId" :label="voice.name" />
                      </el-select>
                      <el-button :loading="breezeVoicesLoading" @click="refreshBreezeVoices()">刷新音色库</el-button>
                    </div>
                  </div>
                  <div class="form-block">
                    <label class="form-label">语气指令（可选，控制情绪/语速/演绎）</label>
                    <el-input v-model="settings.breezeInstruction" type="textarea" :rows="2" placeholder="留空直接用预设音色；填写则每次按指令演绎（人设页可分风格覆盖）" @change="persistSettings()" />
                  </div>
                  <div v-if="settings.breezeInstruction.trim()" class="form-block">
                    <label class="form-label">指令强度 cfg（1-10）</label>
                    <el-input-number v-model="settings.breezeCfgScale" :min="1" :max="10" :step="0.5" style="width: 100%" @change="persistSettings()" />
                  </div>
                </template>
                <template v-else>
                <div class="form-block">
                  <label class="form-label">音色模式</label>
                  <el-radio-group v-model="settings.breezeMode" @change="persistSettings()">
                    <el-radio-button value="design">描述生成</el-radio-button>
                    <el-radio-button value="clone">声音克隆</el-radio-button>
                    <el-radio-button value="direction">克隆+指令</el-radio-button>
                  </el-radio-group>
                </div>
                <div v-if="settings.breezeMode !== 'clone'" class="form-block">
                  <label class="form-label">音色描述（自然语言；人设页可分风格覆盖）</label>
                  <el-input v-model="settings.breezeInstruction" type="textarea" :rows="3" placeholder="例如：一位温柔自信的年轻女性，声音清晰，语气亲切，表达轻快而富有感染力" @change="persistSettings()" />
                </div>
                <template v-if="settings.breezeMode !== 'design'">
                  <div class="form-block">
                    <label class="form-label">参考音频（干净人声、无背景音、无循环）</label>
                    <div class="room-input">
                      <el-input :model-value="breezeRefAudioName" readonly placeholder="未选择" />
                      <el-button @click="breezeRefFileInput?.click()">选择</el-button>
                      <el-button v-if="settings.breezeRefAudio" text type="danger" @click="clearBreezeRefAudio()">清除</el-button>
                    </div>
                    <input ref="breezeRefFileInput" type="file" accept="audio/*" hidden @change="onBreezeRefFileChange" />
                  </div>
                  <div class="form-block">
                    <label class="form-label">参考音频文字稿（逐字准确，含重复）</label>
                    <el-input v-model="settings.breezeRefText" type="textarea" :rows="3" placeholder="参考音频里说的每一句话，逐字写出" @change="persistSettings()" />
                  </div>
                </template>
                <div class="form-block">
                  <label class="form-label">指令强度 cfg（1-10，越大越贴合描述）</label>
                  <el-input-number v-model="settings.breezeCfgScale" :min="1" :max="10" :step="0.5" style="width: 100%" @change="persistSettings()" />
                </div>
                <div class="form-block slider-block">
                  <div class="slider-label">
                    <label class="form-label">播报语速</label>
                    <span>{{ settings.rate > 0 ? "+" : "" }}{{ settings.rate }}%</span>
                  </div>
                  <el-slider v-model="settings.rate" :min="-50" :max="50" @change="persistSettings()" />
                  <div class="slider-range"><span>舒缓</span><span>默认</span><span>快速</span></div>
                  <p class="field-help">实际播放倍率为 0.5×～1.5×；较大幅度变速可能影响音高。</p>
                </div>
                </template>
              </template>
              <template v-else>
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
                  <span>舒缓</span><span>默认</span><span>快速</span>
                </div>
              </div>
              </template>
              <div class="settings-note">
                {{ settings.ttsProvider === "breeze"
                  ? settings.breezeHosted
                    ? "托管 API 使用官方音色库；也可填语气指令逐条演绎，文本里的 [笑] [叹气] 等会被演绎。"
                    : "本地模式支持音色描述生成、声音克隆与指令控制；文本里的 [笑] [叹气] 等会被演绎。需另起 breeze_infer 服务。"
                  : "Edge-TTS 需要网络连接，合成后在本地顺序播放。" }}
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
        <SvcEnginePanel />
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

      <!-- v-show 保活：切 tab 不销毁 Live2D 预览（v-if 会卸载重建，导致预览角色反复丢失） -->
      <div v-show="activeTab === 'live2d'" class="live2d-tab-pane">
        <div class="live2d-sub-tabs">
          <button
            type="button"
            :class="{ active: live2dSection === 'skin' }"
            @click="live2dSection = 'skin'"
          >
            皮肤管理
          </button>
          <button
            type="button"
            :class="{ active: live2dSection === 'interaction' }"
            @click="live2dSection = 'interaction'"
          >
            直播互动
          </button>
          <button
            type="button"
            :class="{ active: live2dSection === 'motion' }"
            @click="live2dSection = 'motion'"
          >
            动作编排
          </button>
        </div>
        <div v-show="live2dSection === 'skin'">
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">皮肤管理</h2>
                <p class="panel-subtitle">
                  扫描模型目录中的 Cubism 皮肤（model3.json），点击即可换装
                </p>
              </div>
              <div class="panel-heading-actions">
                <span class="soft-badge">{{
                  live2dStore.state
                    ? `${live2dStore.state.models.length} 个皮肤`
                    : "读取中"
                }}</span>
              </div>
            </div>
            <div class="panel-body">
              <div class="form-block">
                <label class="form-label">皮肤根目录</label>
                <div class="root-input-row">
                  <el-input
                    v-model="rootInput"
                    placeholder="例如 D:\AdminXue\Project\LiveAgentLink\live2D"
                  /><el-button :loading="live2dLoading" @click="applyRoot"
                    >应用</el-button
                  ><el-button :loading="live2dLoading" @click="refreshLive2d"
                    >重新扫描</el-button
                  >
                </div>
              </div>
              <div
                v-if="live2dStore.state && live2dStore.state.models.length"
                class="skin-grid"
              >
                <button
                  v-for="model in live2dStore.state.models"
                  :key="model.id"
                  type="button"
                  class="skin-card"
                  :class="{
                    active: model.id === live2dStore.state?.currentModelId,
                  }"
                  :disabled="selectingSkin === model.id"
                  @click="selectSkin(model.id)"
                >
                  <span class="skin-thumb">
                    <img
                      v-if="model.icon && live2dStore.state"
                      :src="modelFileUrl(live2dStore.state, model, model.icon)"
                      :alt="model.name"
                    />
                    <span v-else>2D</span>
                  </span>
                  <strong>{{ model.name }}</strong>
                  <small
                    >{{ model.expressions.length }} 表情 ·
                    {{ model.motions.length }} 动作</small
                  >
                  <span
                    v-if="model.id === live2dStore.state?.currentModelId"
                    class="skin-current"
                    >当前皮肤</span
                  >
                </button>
              </div>
              <div v-else class="empty-state compact">
                <strong>未发现 Live2D 皮肤</strong>
                <p>把包含 .model3.json 的皮肤文件夹放进上面的根目录，然后重新扫描</p>
              </div>

            </div>
          </section>
        </div>
        </div>
        <div v-show="live2dSection === 'interaction'" class="interaction-stack">
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">直播互动预设</h2>
              </div>
              <div class="panel-head-switches">
                <label class="head-switch"
                  >说话时同步口型<el-switch
                    v-model="linkageDraft.mouthSync"
                    size="small"
                    @change="saveLinkage"
                /></label>
                <label class="head-switch"
                  >启用行为插件<el-switch
                    v-model="linkageDraft.behaviors.enabled"
                    size="small"
                    @change="saveLinkage"
                /></label>
              </div>
            </div>
            <div class="panel-body">
              <div class="behavior-workspace">
                <aside class="behavior-rail">
                  <button
                    v-for="cat in BEHAVIOR_CATEGORIES"
                    :key="cat.kind"
                    type="button"
                    class="behavior-cat"
                    :class="{ active: activeBehaviorCategory === cat.kind }"
                    @click="selectBehaviorCategory(cat.kind)"
                  >
                    <span class="behavior-cat-label">{{ cat.label }}</span>
                    <span v-if="cat.kind !== 'song'" class="behavior-cat-count">{{ behaviorCountOf(cat.kind) }}</span>
                  </button>
                </aside>
                <section class="behavior-detail">
                  <div class="behavior-detail-head">
                    <div class="behavior-title">
                      <strong>{{ activeBehaviorLabel }}</strong>
                      <span v-if="activeBehaviorHint" class="behavior-title-hint">{{ activeBehaviorHint }}</span>
                    </div>
                    <el-button
                      v-if="activeBehaviorCategory !== 'song'"
                      size="small"
                      type="primary"
                      plain
                      @click="addBehaviorTrigger(activeBehaviorCategory)"
                    >+ 新建{{ activeBehaviorLabel }}</el-button>
                    <div v-if="activeBehaviorCategory !== 'song'" class="behavior-file-actions">
                      <el-button size="small" plain @click="exportBehaviors">导出</el-button>
                      <el-button size="small" plain @click="behaviorImportInput?.click()">导入</el-button>
                      <input
                        ref="behaviorImportInput"
                        type="file"
                        accept="application/json,.json"
                        class="behavior-file-input"
                        @change="importBehaviors"
                      />
                    </div>
                    <div id="song-enable-slot" v-show="activeBehaviorCategory === 'song'" class="song-enable-slot"></div>
                  </div>
                  <!-- 弹幕点歌：配置与队列由 LiveAssistant Teleport 进来 -->
                  <div v-show="activeBehaviorCategory === 'song'" id="song-request-slot" class="song-request-slot"></div>
                  <template v-if="activeBehaviorCategory !== 'song'">
                    <p v-if="!activeTriggers.length" class="behavior-empty">
                      还没有{{ activeBehaviorLabel }}触发器，点右上角新建一个。
                    </p>
                    <div
                      v-for="trigger in activeTriggers"
                      :key="trigger.id"
                      class="behavior-item"
                      :class="{ editing: behaviorEditingId === trigger.id, disabled: !trigger.enabled }"
                    >
                      <div class="behavior-row" @click="toggleBehaviorEditor(trigger)">
                        <div class="behavior-head">
                          <div class="behavior-title">
                            <strong>{{ trigger.label || trigger.match || TRIGGER_LABELS[trigger.kind] }}</strong>
                          </div>
                        </div>
                        <div class="behavior-actions" @click.stop>
                          <el-button size="small" plain @click="simulateBehavior(trigger)">模拟</el-button>
                          <el-switch v-model="trigger.enabled" size="small" @change="saveLinkage" />
                          <button
                            class="behavior-item-delete"
                            type="button"
                            title="删除触发器"
                            @click="confirmRemoveBehaviorTrigger(trigger)"
                          >
                            ×
                          </button>
                        </div>
                      </div>
                      <div v-if="editingTrigger && editingTrigger.id === trigger.id" class="behavior-editor">
                      <div class="behavior-grid">
                        <label>名称<el-input v-model="editingTrigger.label" size="small" @change="saveLinkage" /></label>
                        <label v-if="editingTrigger.kind !== 'timer'"
                          >匹配<el-input
                            v-model="editingTrigger.match"
                            size="small"
                            :placeholder="editingTrigger.kind === 'gift' ? '火箭,火箭筒*' : '关键词，逗号分隔'"
                            @change="saveLinkage"
                        /></label>
                        <label v-else
                          >间隔（秒）<el-input-number
                            v-model="editingTrigger.intervalSec"
                            :min="1"
                            :max="86400"
                            size="small"
                            @change="saveLinkage"
                        /></label>
                        <label
                          >冷却（秒）<el-input-number
                            v-model="editingTrigger.cooldownSec"
                            :min="0"
                            :max="600"
                            size="small"
                            @change="saveLinkage"
                        /></label>
                      </div>
                      <div class="behavior-steps">
                        <div v-for="step in editingTrigger.steps" :key="step.id" class="behavior-step">
                          <div class="behavior-step-head">
                            <el-select v-model="step.kind" size="small" style="width: 96px" @change="saveLinkage">
                              <el-option
                                v-for="item in BEHAVIOR_STEP_KINDS"
                                :key="item.kind"
                                :label="item.label"
                                :value="item.kind"
                              />
                            </el-select>
                            <el-button size="small" text type="danger" @click="removeBehaviorStep(editingTrigger, step.id)"
                              >移除</el-button
                            >
                          </div>
                          <template v-if="step.kind === 'perform'">
                            <div class="behavior-grid">
                              <label
                                >情绪<el-select v-model="step.emotion" size="small" @change="saveLinkage">
                                  <el-option v-for="emo in EMOTION_OPTIONS" :key="emo.value" :label="emo.label" :value="emo.value" />
                                </el-select>
                              </label>
                              <label
                                >表情<el-select
                                  v-model="step.expression"
                                  size="small"
                                  clearable
                                  placeholder="不改变"
                                  @change="saveLinkage"
                                >
                                  <el-option
                                    v-for="name in currentModel?.expressions ?? []"
                                    :key="name"
                                    :label="name"
                                    :value="name"
                                  />
                                </el-select>
                              </label>
                              <label
                                >动作<el-select
                                  v-model="step.motion"
                                  size="small"
                                  clearable
                                  placeholder="不改变"
                                  @change="saveLinkage"
                                >
                                  <el-option
                                    v-for="name in currentModel?.motions ?? []"
                                    :key="name"
                                    :label="name"
                                    :value="name"
                                  />
                                </el-select>
                              </label>
                              <label
                                >强度<el-slider
                                  v-model="step.intensity"
                                  :min="0"
                                  :max="1"
                                  :step="0.05"
                                  style="width: 120px"
                                  @change="saveLinkage"
                              /></label>
                            </div>
                            <label class="behavior-text"
                              >播报文本（可选，留空则只做表演）<el-input
                                v-model="step.text"
                                size="small"
                                placeholder="例如：感谢老板的火箭！"
                                @change="saveLinkage"
                            /></label>
                          </template>
                          <template v-else-if="step.kind === 'burst'">
                            <div class="behavior-grid">
                              <label
                                >粒子<el-select v-model="step.effect" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="effect in AVATAR_EFFECTS"
                                    :key="effect.id"
                                    :label="effect.label"
                                    :value="effect.id"
                                  />
                                </el-select>
                              </label>
                              <label
                                >时长（毫秒）<el-input-number
                                  v-model="step.durationMs"
                                  :min="400"
                                  :max="8000"
                                  :step="100"
                                  size="small"
                                  @change="saveLinkage"
                              /></label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'song'">
                            <label class="behavior-text"
                              >方式<el-select
                                v-model="step.songMode"
                                size="small"
                                @change="saveLinkage"
                              ><el-option label="自动（按弹幕判断）" value="" /><el-option label="听原唱" value="listen" /><el-option label="让 AI 唱" value="sing" /></el-select></label>
                            <label class="behavior-text"
                              >歌名（留空则取弹幕里关键词之后的内容，如「点歌 晴天」→ 晴天）<el-input
                                v-model="step.songName"
                                size="small"
                                placeholder="留空表示从弹幕解析"
                                @change="saveLinkage"
                            /></label>
                          </template>
                          <template v-else>
                            <label class="behavior-text"
                              >字幕文本<el-input
                                v-model="step.text"
                                size="small"
                                placeholder="例如：感谢老板的礼物！"
                                @change="saveLinkage"
                            /></label>
                          </template>
                          <label class="behavior-delay"
                            >延迟（毫秒）<el-input-number
                              v-model="step.delayMs"
                              :min="0"
                              :max="10000"
                              :step="100"
                              size="small"
                              @change="saveLinkage"
                          /></label>
                        </div>
                        <div class="demo-chips">
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'perform')">
                            + 表演
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'burst')">
                            + 粒子
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'subtitle')">
                            + 字幕
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'song')">
                            + 点歌
                          </button>
                        </div>
                      </div>
                    
                      </div>
                    </div>
                  </template>
                </section>
              </div>
              <!-- 点歌卡片从 LiveAssistant 传送进来：配置 + 正在播放与队列 -->
              <div id="song-request-slot" class="song-request-slot"></div>
            </div>
          </section>

        </div>
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">AI 拟人驱动</h2>
              </div>
              <div class="panel-head-switches">
                <label class="head-switch"
                  >预设表情AI调度<el-switch
                    v-model="linkageDraft.presetAiDispatch"
                    size="small"
                    @change="saveLinkage"
                /></label>
                <label class="head-switch"
                  >启用 AI 拟人<el-switch
                    v-model="linkageDraft.acting.enabled"
                    size="small"
                    @change="saveLinkage"
                /></label>
                <label class="head-switch"
                  >待机生命感<el-switch
                    v-model="linkageDraft.acting.idleLifeEnabled"
                    size="small"
                    @change="saveLinkage"
                /></label>
              </div>
            </div>
            <div class="panel-body">
              <div class="linkage-row">
                <div>
                  <strong>AI 表演允许清单</strong>
                </div>
                <div class="ai-allow-selects">
                  <label class="ai-allow-field">
                    <span>表情</span>
                    <el-select
                      v-model="aiAllowDraft.expressions"
                      multiple
                      collapse-tags
                      class="linkage-select"
                      placeholder="允许的表情"
                      :disabled="!currentModel"
                      @change="saveAiAllow"
                    >
                      <el-option
                        v-for="name in expressionOptions"
                        :key="name"
                        :value="name"
                        :label="name"
                      />
                    </el-select>
                  </label>
                  <label class="ai-allow-field">
                    <span>行为</span>
                    <el-select
                      v-model="aiAllowDraft.motions"
                      multiple
                      collapse-tags
                      class="linkage-select"
                      placeholder="允许的动作"
                      :disabled="!currentModel"
                      @change="saveAiAllow"
                    >
                      <el-option
                        v-for="name in motionOptions"
                        :key="name"
                        :value="name"
                        :label="name"
                      />
                    </el-select>
                  </label>
                </div>
              </div>
              <div class="linkage-row">
                <div>
                  <strong>总强度</strong>
                </div>
                <div class="strength-control">
                  <el-slider
                    v-model="linkageDraft.acting.intensity"
                    :min="0"
                    :max="1"
                    :step="0.05"
                    @change="saveLinkage"
                  />
                  <span class="strength-value">{{ Math.round(linkageDraft.acting.intensity * 100) }}%</span>
                </div>
              </div>
              <div class="linkage-row">
                <div>
                  <strong>通道开关</strong>
                </div>
                <div class="channel-toggles">
                  <el-checkbox v-model="linkageDraft.acting.channels.blink" @change="saveLinkage">眨眼</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.gaze" @change="saveLinkage">视线</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.brows" @change="saveLinkage">眉毛</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.mouthForm" @change="saveLinkage">嘴形</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.head" @change="saveLinkage">头部</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.body" @change="saveLinkage">身体</el-checkbox>
                  <el-checkbox v-model="linkageDraft.acting.channels.breath" @change="saveLinkage">呼吸</el-checkbox>
                </div>
              </div>
              <div class="linkage-row">
                <div>
                  <strong>参数绑定</strong>
                </div>
                <div class="binding-head">
                  <span class="binding-hint">默认按标准参数名自动匹配，皮肤命名不同时才需手动指定</span>
                  <el-button size="small" plain @click="bindingsOpen = !bindingsOpen">
                    {{ bindingsOpen ? "收起" : "手动绑定" }}
                  </el-button>
                </div>
              </div>
              <div v-if="bindingsOpen" class="binding-list">
                <label v-for="entry in ACTING_CHANNEL_LABELS" :key="entry.channel" class="binding-row">
                  <span>{{ entry.label }}</span>
                  <el-select
                    v-model="actingBindings[entry.channel]"
                    size="small"
                    clearable
                    filterable
                    placeholder="自动"
                    :disabled="!actingCatalog.length"
                    @change="saveActingBindings"
                  >
                    <el-option v-for="id in actingCatalog" :key="id" :value="id" :label="id" />
                  </el-select>
                </label>
              </div>
              <div class="linkage-row">
                <div>
                  <strong>情绪演示</strong>
                </div>
                <div class="demo-chips">
                  <button
                    v-for="emo in EMOTION_OPTIONS"
                    :key="emo.value"
                    type="button"
                    class="action-chip"
                    :disabled="!currentModel"
                    @click="triggerActingDemo(emo.value, 'none')"
                  >{{ emo.label }}</button>
                </div>
              </div>
              <div class="linkage-row">
                <div>
                  <strong>动作演示</strong>
                </div>
                <div class="demo-chips">
                  <button
                    v-for="gest in GESTURE_OPTIONS"
                    :key="gest.value"
                    type="button"
                    class="action-chip motion"
                    :disabled="!currentModel"
                    @click="triggerActingDemo('neutral', gest.value)"
                  >{{ gest.label }}</button>
                </div>
              </div>
            </div>
          </section>
        </div>
        </div>
        <div v-show="live2dSection === 'motion'" class="motion-stack">
          <MotionEditor />
        </div>

        <div v-show="live2dSection === 'skin'" class="live2d-row-gap">
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">动作与表情</h2>
                <p class="panel-subtitle">
                  {{ currentModel ? `当前皮肤：${currentModel.name}` : "先在上方选择一个皮肤" }}
                </p>
              </div>
              <el-button
                size="small"
                text
                :disabled="!currentModel"
                @click="resetExpression"
                >重置表情</el-button
              >
            </div>
            <div class="panel-body">
              <template v-if="currentModel">
                <label class="form-label">表情（{{ currentModel.expressions.length }}）</label>
                <div class="chip-group">
                  <button
                    v-for="rel in currentModel.expressions"
                    :key="rel"
                    type="button"
                    class="action-chip"
                    @click="previewExpression(stemOf(rel))"
                  >
                    {{ stemOf(rel) }}
                  </button>
                  <span
                    v-if="!currentModel.expressions.length"
                    class="field-help"
                    >该皮肤没有表情文件（.exp3.json）</span
                  >
                </div>
                <label class="form-label chip-gap">动作（{{ currentModel.motions.length }}）</label>
                <div class="chip-group">
                  <button
                    v-for="rel in currentModel.motions"
                    :key="rel"
                    type="button"
                    class="action-chip motion"
                    @click="previewMotion(rel)"
                  >
                    {{ stemOf(rel) }}
                  </button>
                  <span v-if="!currentModel.motions.length" class="field-help"
                    >该皮肤没有动作文件（.motion3.json）</span
                  >
                </div>
              </template>
              <div v-else class="empty-state compact">
                <strong>未选择皮肤</strong>
                <p>选择皮肤后即可在这里点按预览每个表情和动作</p>
              </div>
            </div>
          </section>
        </div>
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">直播间装扮</h2>
                <p class="panel-subtitle">按场景管理皮套窗口的装扮元素，修改自动保存</p>
              </div>
              <el-button size="small" @click="avatarWindowVisible ? hideAvatarWindow() : openAvatarWindow()">
                {{ avatarWindowVisible ? "关闭直播窗口" : "打开直播窗口" }}
              </el-button>
            </div>
            <div class="panel-body">
              <input
                ref="decorationFileInput"
                type="file"
                accept="image/*"
                hidden
                @change="onDecorationFileChange"
              />
              <input
                ref="videoFileInput"
                type="file"
                accept="video/mp4,video/webm"
                hidden
                @change="onDecorationVideoChange"
              />
              <!-- 场景预设：每个场景独立保存一套装扮，点击切换，改动自动存入当前场景；启动时恢复第一位场景 -->
              <div class="decor-scene-bar">
                <div class="decor-scene-tabs">
                  <button
                    v-for="scene in linkageDraft.decorationScenes"
                    :key="scene.id"
                    type="button"
                    class="decor-scene-tab"
                    :class="{ active: scene.id === linkageDraft.activeSceneId }"
                    @click="switchScene(scene.id)"
                  >
                    {{ scene.name }}
                    <span
                      v-if="linkageDraft.decorationScenes.length > 1"
                      class="decor-scene-del"
                      title="删除该场景"
                      @click.stop="deleteScene(scene.id)"
                      >×</span
                    >
                  </button>
                  <button
                    type="button"
                    class="decor-scene-add"
                    :disabled="linkageDraft.decorationScenes.length >= 10"
                    @click="addScene"
                  >
                    ＋ 新增场景
                  </button>
                </div>
              </div>
              <div class="decor-studio">
                  <!-- 左栏：添加元素 + 展示比例配置 -->
                  <div class="decor-studio-left">
                    <div class="decor-add-card">
                      <button type="button" class="decor-add-btn" @click="pickDecorationImage">
                        <span class="decor-add-icon">＋</span>图片添加
                      </button>
                      <div v-if="imageDecors.length" class="decor-thumbs">
                        <img
                          v-for="decor in imageDecors"
                          :key="decor.id"
                          :src="decor.src"
                          :alt="decor.name"
                          :class="{ active: selectedDecorId === decor.id }"
                          @click="selectDecor(decor.id)"
                        />
                      </div>
                    </div>
                    <div class="decor-add-card">
                      <button type="button" class="decor-add-btn" @click="pickDecorationVideo">
                        <span class="decor-add-icon">＋</span>视频添加
                      </button>
                      <div v-if="videoDecors.length" class="decor-thumbs">
                        <video
                          v-for="decor in videoDecors"
                          :key="decor.id"
                          :src="decor.src"
                          muted
                          :class="{ active: selectedDecorId === decor.id }"
                          @click="selectDecor(decor.id)"
                        />
                      </div>
                    </div>
                    <div class="decor-add-card">
                      <div class="decor-add-btn is-static">
                        <span class="decor-add-icon">＋</span>艺术字添加
                      </div>
                      <div class="decor-text-form">
                        <el-input
                          v-model="textDraft"
                          size="small"
                          placeholder="输入文字"
                          @keyup.enter="addTextDecor"
                        />
                        <el-color-picker v-model="textColorDraft" size="small" />
                        <el-button size="small" type="primary" @click="addTextDecor"
                          >添加</el-button
                        >
                      </div>
                      <div v-if="textDecors.length" class="decor-thumbs">
                        <span
                          v-for="decor in textDecors"
                          :key="decor.id"
                          class="decor-thumb decor-thumb-text"
                          :class="{ active: selectedDecorId === decor.id }"
                          :style="{ color: decor.color }"
                          @click="selectDecor(decor.id)"
                          >{{ decor.text }}</span
                        >
                      </div>
                    </div>
                    <div class="decor-add-card">
                      <div class="decor-add-btn is-static">
                        <span class="decor-add-icon">＋</span>特效添加
                      </div>
                      <div class="decor-effect-grid">
                        <button
                          v-for="fx in avatarEffects"
                          :key="fx.id"
                          type="button"
                          class="decor-effect-chip"
                          :class="{ active: isEffectActive(fx.id) }"
                          :style="{ '--fx-color': fx.color }"
                          @click="toggleEffect(fx.id)"
                        >
                          {{ fx.label }}
                        </button>
                      </div>
                    </div>
                    <!-- 功能插件：注册表驱动，新增插件只需在 plugins/index.ts 注册 -->
                    <div class="decor-add-card">
                      <button
                        type="button"
                        class="decor-add-btn"
                        @click="pluginsPanelOpen = !pluginsPanelOpen"
                      >
                        <span class="decor-add-icon">＋</span>功能插件
                        <span
                          class="decor-plugin-caret"
                          :class="{ open: pluginsPanelOpen }"
                        >▾</span>
                      </button>
                      <div v-if="pluginsPanelOpen" class="decor-plugin-grid">
                        <button
                          v-for="plugin in pluginList"
                          :key="plugin.id"
                          type="button"
                          class="decor-plugin-chip"
                          :style="{ '--fx-color': plugin.color }"
                          @click="addPluginDecor(plugin.id)"
                        >
                          <span
                            class="decor-plugin-chip-icon"
                            v-html="pluginIconSvg(plugin.id)"
                          />
                          {{ plugin.label }}
                        </button>
                      </div>
                    </div>
                    <div class="decor-ratio-card">
                      <div class="decor-panel-title">展示比例配置</div>
                      <div class="decor-ratio-row">
                        <button
                          v-for="preset in RATIO_PRESETS"
                          :key="preset.id"
                          type="button"
                          class="decor-size-chip"
                          :class="{ active: currentRatio === preset.id }"
                          @click="setRatio(preset.id)"
                        >
                          {{ preset.id }}
                        </button>
                        <button
                          type="button"
                          class="decor-size-chip"
                          :class="{ active: currentRatio === 'free' }"
                          @click="setRatio('free')"
                        >
                          自定义
                        </button>
                      </div>
                      <div class="decor-ratio-slider">
                        <span class="decor-label">高度</span>
                        <el-slider
                          v-model="customSize.height"
                          size="small"
                          :min="360"
                          :max="960"
                          @change="applySizeFromHeight"
                        />
                        <el-input-number
                          v-model="customSize.height"
                          size="small"
                          :min="360"
                          :max="3840"
                          :controls="false"
                          @change="applySizeFromHeight"
                        />
                      </div>
                      <div class="decor-ratio-slider">
                        <span class="decor-label">宽度</span>
                        <el-slider
                          v-model="customSize.width"
                          size="small"
                          :min="280"
                          :max="1600"
                          @change="applySizeFromWidth"
                        />
                        <el-input-number
                          v-model="customSize.width"
                          size="small"
                          :min="280"
                          :max="3840"
                          :controls="false"
                          @change="applySizeFromWidth"
                        />
                      </div>
                      <div class="decor-ratio-slider">
                        <span class="decor-label">缩放</span>
                        <el-slider
                          v-model="previewZoom"
                          size="small"
                          :min="50"
                          :max="150"
                        />
                        <el-input-number
                          v-model="previewZoom"
                          size="small"
                          :min="50"
                          :max="150"
                          :controls="false"
                        />
                        <el-button
                          size="small"
                          text
                          class="decor-zoom-reset"
                          title="恢复 100%"
                          @click="previewZoom = 100"
                          >恢复</el-button
                        >
                      </div>
                    </div>
                  </div>
                  <!-- 中栏：效果预览画布 -->
                  <div class="decor-studio-center">
                    <div class="decor-canvas-bar">
                      <button
                        type="button"
                        class="decor-filter-chip"
                        :class="{ active: allFiltersOn }"
                        @click="showAllFilters"
                      >
                        全部显示
                      </button>
                      <button
                        type="button"
                        class="decor-filter-chip"
                        :class="{ active: previewFilter.background && !allFiltersOn }"
                        @click="toggleFilter('background')"
                      >
                        背景
                      </button>
                      <button
                        type="button"
                        class="decor-filter-chip"
                        :class="{ active: previewFilter.overlay && !allFiltersOn }"
                        @click="toggleFilter('overlay')"
                      >
                        贴图
                      </button>
                      <button
                        type="button"
                        class="decor-filter-chip"
                        :class="{ active: previewFilter.effect && !allFiltersOn }"
                        @click="toggleFilter('effect')"
                      >
                        特效
                      </button>
                    </div>
                    <div
                      class="decor-preview-box"
                      :style="{
                        aspectRatio: `${stageSize.width} / ${stageSize.height}`,
                        '--stage-ar': stageSize.width / stageSize.height,
                      }"
                    >
                      <div
                        class="decor-preview-zoom"
                        :style="{ transform: `scale(${previewZoom / 100})` }"
                      >
                        <StagePreview
                          :decorations="linkageDraft.decorations"
                          :model-view="linkageDraft.modelView"
                          :model-state="live2dStore.state"
                          :model-info="currentModel"
                          :selected-id="selectedDecorId"
                          :model-selected="modelSelected"
                          :filter="previewFilter"
                          @select="selectDecor"
                          @select-model="selectModel"
                          @init-model="onInitModelView"
                          @changed="saveLinkage"
                        />
                      </div>
                    </div>
                  </div>
                  <!-- 右栏：已添加元素 + 元素属性 -->
                  <div class="decor-studio-right">
                    <div class="decor-panel-title">已添加元素</div>
                    <div v-if="sortedDecorations.length" class="decor-elems">
                      <div
                        v-for="decor in sortedDecorations"
                        :key="decor.id"
                        class="decor-elem"
                        :class="{ active: selectedDecorId === decor.id }"
                      >
                        <div class="decor-elem-head" @click="selectDecor(decor.id)">
                          <img
                            v-if="decor.kind === 'image'"
                            class="decor-thumb"
                            :src="decor.src"
                            :alt="decor.name"
                          />
                          <video
                            v-else-if="decor.kind === 'video'"
                            class="decor-thumb"
                            :src="decor.src"
                            muted
                          />
                          <span
                            v-else-if="decor.kind === 'effect'"
                            class="decor-thumb decor-thumb-effect"
                            :style="{ color: effectColor(decor.effect) }"
                            v-html="effectIconSvg(decor.effect)"
                          />
                          <span
                            v-else-if="decor.kind === 'plugin'"
                            class="decor-thumb decor-thumb-effect"
                            :style="{ color: pluginColor(decor.pluginId ?? '') }"
                            v-html="pluginIconSvg(decor.pluginId ?? '')"
                          />
                          <span
                            v-else
                            class="decor-thumb decor-thumb-effect"
                            v-html="textIconSvg()"
                          />
                          <span class="decor-elem-name" :title="decor.name">{{ decor.name }}</span>
                          <el-switch
                            v-model="decor.enabled"
                            size="small"
                            @click.stop
                            @change="saveLinkage"
                          />
                          <button
                            type="button"
                            class="decor-elem-arrow"
                            :class="{ open: expandedId === decor.id }"
                            @click.stop="
                              expandedId = expandedId === decor.id ? '' : decor.id
                            "
                          >
                            ▸
                          </button>
                        </div>
                        <div v-if="expandedId === decor.id" class="decor-elem-actions">
                          <el-button size="small" text @click="moveDecoration(decor.id, -1)"
                            >上移</el-button
                          >
                          <el-button size="small" text @click="moveDecoration(decor.id, 1)"
                            >下移</el-button
                          >
                          <el-button
                            v-if="decor.kind !== 'effect' && decor.kind !== 'plugin'"
                            size="small"
                            text
                            @click="toggleDecorRole(decor.id)"
                            >{{ decor.role === "background" ? "改为贴图" : "设为背景" }}</el-button
                          >
                          <el-button
                            size="small"
                            text
                            type="danger"
                            @click="removeDecoration(decor.id)"
                            >删除</el-button
                          >
                        </div>
                      </div>
                    </div>
                    <div v-else class="decor-elems-empty">还没有装扮元素</div>
                    <div class="decor-panel-title">元素属性</div>
                    <div v-if="selectedDecor" class="decor-props">
                      <template v-if="selectedDecor.role !== 'background'">
                        <div class="decor-prop-row">
                          <span class="decor-label">位置X</span>
                          <el-slider
                            v-model="selectedDecor.x"
                            size="small"
                            :min="0"
                            :max="100"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            v-model="selectedDecor.x"
                            size="small"
                            :min="0"
                            :max="100"
                            :controls="false"
                            @change="saveLinkage"
                          />
                        </div>
                        <div class="decor-prop-row">
                          <span class="decor-label">位置Y</span>
                          <el-slider
                            v-model="selectedDecor.y"
                            size="small"
                            :min="0"
                            :max="100"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            v-model="selectedDecor.y"
                            size="small"
                            :min="0"
                            :max="100"
                            :controls="false"
                            @change="saveLinkage"
                          />
                        </div>
                        <div v-if="selectedDecor.kind === 'effect'" class="decor-prop-row">
                          <span class="decor-label">大小</span>
                          <el-slider
                            :model-value="selectedDecor.width"
                            size="small"
                            :min="1"
                            :max="100"
                            @update:model-value="setDecorSize(selectedDecor, $event)"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            :model-value="selectedDecor.width"
                            size="small"
                            :min="1"
                            :max="100"
                            :controls="false"
                            @update:model-value="setDecorSize(selectedDecor, $event)"
                            @change="saveLinkage"
                          />
                        </div>
                        <div v-if="selectedDecor.kind === 'effect'" class="decor-prop-row">
                          <span class="decor-label">粒子大小</span>
                          <el-slider
                            :model-value="selectedDecor.effectScale ?? 1"
                            size="small"
                            :min="0.4"
                            :max="2.5"
                            :step="0.1"
                            @update:model-value="setDecorEffectScale(selectedDecor, $event)"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            :model-value="selectedDecor.effectScale ?? 1"
                            size="small"
                            :min="0.4"
                            :max="2.5"
                            :step="0.1"
                            :controls="false"
                            @update:model-value="setDecorEffectScale(selectedDecor, $event)"
                            @change="saveLinkage"
                          />
                        </div>
                        <template v-else-if="selectedDecor.kind === 'text'">
                          <div class="decor-prop-row">
                            <span class="decor-label">内容</span>
                            <el-input
                              :model-value="selectedDecor.text"
                              size="small"
                              placeholder="输入文字"
                              @update:model-value="setDecorText(selectedDecor, $event)"
                            />
                          </div>
                          <div class="decor-prop-row">
                            <span class="decor-label">字体</span>
                            <el-select
                              v-model="selectedDecor.fontFamily"
                              size="small"
                              clearable
                              placeholder="默认字体"
                              style="flex: 1"
                              @change="saveLinkage"
                            >
                              <el-option-group
                                v-for="group in textFontGroups"
                                :key="group.label"
                                :label="group.label"
                              >
                                <el-option
                                  v-for="font in group.items"
                                  :key="font.value"
                                  :label="font.label"
                                  :value="font.value"
                                />
                              </el-option-group>
                            </el-select>
                          </div>
                          <div class="decor-prop-row">
                            <span class="decor-label">字号</span>
                            <el-slider
                              v-model="selectedDecor.fontSize"
                              size="small"
                              :min="1"
                              :max="40"
                              @change="saveLinkage"
                            />
                            <el-input-number
                              v-model="selectedDecor.fontSize"
                              size="small"
                              :min="1"
                              :max="40"
                              :controls="false"
                              @change="saveLinkage"
                            />
                          </div>
                          <div class="decor-prop-row">
                            <span class="decor-label">颜色</span>
                            <el-color-picker
                              v-model="selectedDecor.color"
                              size="small"
                              @change="saveLinkage"
                            />
                            <span class="decor-label decor-label-inline">加粗</span>
                            <el-switch
                              v-model="selectedDecor.bold"
                              size="small"
                              @change="saveLinkage"
                            />
                          </div>
                          <div class="decor-prop-row">
                            <span class="decor-label">描边</span>
                            <el-color-picker
                              :model-value="selectedDecor.strokeColor || null"
                              size="small"
                              @update:model-value="selectedDecor.strokeColor = $event ?? ''"
                              @change="saveLinkage"
                            />
                            <el-slider
                              v-model="selectedDecor.strokeWidth"
                              size="small"
                              :min="0"
                              :max="12"
                              @change="saveLinkage"
                            />
                            <el-input-number
                              v-model="selectedDecor.strokeWidth"
                              size="small"
                              :min="0"
                              :max="12"
                              :controls="false"
                              @change="saveLinkage"
                            />
                          </div>
                        </template>
                        <template v-else>
                          <div class="decor-prop-row">
                            <span class="decor-label">宽</span>
                            <el-slider
                              v-model="selectedDecor.width"
                              size="small"
                              :min="1"
                              :max="100"
                              @change="saveLinkage"
                            />
                            <el-input-number
                              v-model="selectedDecor.width"
                              size="small"
                              :min="1"
                              :max="100"
                              :controls="false"
                              @change="saveLinkage"
                            />
                          </div>
                          <div class="decor-prop-row">
                            <span class="decor-label">高</span>
                            <el-slider
                              v-model="selectedDecor.height"
                              size="small"
                              :min="1"
                              :max="100"
                              @change="saveLinkage"
                            />
                            <el-input-number
                              v-model="selectedDecor.height"
                              size="small"
                              :min="1"
                              :max="100"
                              :controls="false"
                              @change="saveLinkage"
                            />
                          </div>
                        </template>
                      </template>
                      <template v-if="selectedDecor.kind === 'plugin'">
                        <div class="decor-prop-row">
                          <span class="decor-label">皮肤</span>
                          <el-select
                            v-model="selectedDecor.skinId"
                            size="small"
                            style="flex: 1"
                            @change="onPluginSkinChange(selectedDecor, selectedDecor.skinId ?? '')"
                          >
                            <el-option
                              v-for="skin in pluginRegistry.get(selectedDecor.pluginId ?? '')?.skins ?? []"
                              :key="skin.id"
                              :label="skin.label"
                              :value="skin.id"
                            />
                          </el-select>
                        </div>
                        <!-- 插件专属配置编辑器（注册表 Panel，含外观编辑） -->
                        <component
                          :is="selectedPlugin?.Panel"
                          v-if="selectedPlugin?.Panel"
                          :config="selectedDecor.pluginConfig ?? {}"
                          :motions="motionOptions"
                          :expressions="expressionOptions"
                          @update="onPluginPanelUpdate(selectedDecor, $event)"
                        />
                      </template>
                      <div class="decor-prop-row">
                        <span class="decor-label">透明度</span>
                        <el-slider
                          v-model="selectedDecor.opacity"
                          size="small"
                          :min="0"
                          :max="100"
                          @change="saveLinkage"
                        />
                        <el-input-number
                          v-model="selectedDecor.opacity"
                          size="small"
                          :min="0"
                          :max="100"
                          :controls="false"
                          @change="saveLinkage"
                        />
                      </div>
                      <div class="decor-prop-row">
                        <span class="decor-label">旋转</span>
                        <el-slider
                          v-model="selectedDecor.rotation"
                          size="small"
                          :min="0"
                          :max="360"
                          @change="saveLinkage"
                        />
                        <el-input-number
                          v-model="selectedDecor.rotation"
                          size="small"
                          :min="0"
                          :max="360"
                          :controls="false"
                          @change="saveLinkage"
                        />
                      </div>
                      <div class="decor-prop-row">
                        <span class="decor-label">层级</span>
                        <el-slider
                          v-model="selectedDecor.zIndex"
                          size="small"
                          :min="-20"
                          :max="50"
                          @change="saveLinkage"
                        />
                        <el-input-number
                          v-model="selectedDecor.zIndex"
                          size="small"
                          :min="-20"
                          :max="50"
                          :controls="false"
                          @change="saveLinkage"
                        />
                      </div>
                    </div>
                    <div v-else-if="modelSelected" class="decor-props">
                      <div class="decor-prop-row">
                        <span class="decor-label">自动适配</span>
                        <el-switch
                          :model-value="linkageDraft.modelView === null"
                          @change="setModelAutoFit"
                        />
                      </div>
                      <template v-if="linkageDraft.modelView">
                        <div class="decor-prop-row">
                          <span class="decor-label">水平</span>
                          <el-slider
                            v-model="linkageDraft.modelView.x"
                            size="small"
                            :min="0"
                            :max="100"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            v-model="linkageDraft.modelView.x"
                            size="small"
                            :min="0"
                            :max="100"
                            :controls="false"
                            @change="saveLinkage"
                          />
                        </div>
                        <div class="decor-prop-row">
                          <span class="decor-label">垂直</span>
                          <el-slider
                            v-model="linkageDraft.modelView.y"
                            size="small"
                            :min="-100"
                            :max="100"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            v-model="linkageDraft.modelView.y"
                            size="small"
                            :min="-100"
                            :max="100"
                            :controls="false"
                            @change="saveLinkage"
                          />
                        </div>
                        <div class="decor-prop-row">
                          <span class="decor-label">大小</span>
                          <el-slider
                            v-model="linkageDraft.modelView.scale"
                            size="small"
                            :min="10"
                            :max="300"
                            @change="saveLinkage"
                          />
                          <el-input-number
                            v-model="linkageDraft.modelView.scale"
                            size="small"
                            :min="10"
                            :max="300"
                            :controls="false"
                            @change="saveLinkage"
                          />
                        </div>
                      </template>
                    </div>
                    <div v-else class="decor-props-empty">在画布或元素列表中选择一个元素</div>
                  </div>
                </div>
            </div>
          </section>
        </div>
        </div>
      </div>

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
            <span class="mock-hint">启动后去「直播采集」绑定直播间，模拟事件会进这里</span>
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
