<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch, watchEffect } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { Window } from "@tauri-apps/api/window";

import { api } from "./api";
import { SpeechQueue } from "./speech";
import {
  currentLinkage,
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
  resetAvatarPose,
  resetExpression,
  setModelCatalog,
  avatarSpeechStarted,
  avatarSpeechEnded,
  stemOf,
  triggerDance,
  stopDance,
  triggerExpression,
  triggerMotion,
  type AvatarDecoration,
  type AvatarStageConfig,
  type DecorationScene,
  type Live2dLinkage,
  type WindowRatioId,
} from "./avatar/link";
import type { ActingSettings, CustomEmotionPreset } from "./avatar/acting/types";
import { normalizeDanceList } from "./avatar/dance/types";
import { listEmotionOptions, setCustomEmotions } from "./avatar/acting/emotions";
import {
  resolveInitialAiAllow,
  splitAllowedActions,
  syncAiAllowWithOptions,
  type AiAllowDraft,
  type AiAllowOptionLists,
} from "./avatar/acting/allowlist";
import {
  DEFAULT_BEHAVIOR_SETTINGS,
  PLUGIN_FX_OPTIONS,
  STEP_LABELS,
  TRIGGER_LABELS,
  VITALITY_STEP_OPTIONS,
  createBehaviorStep,
  createBehaviorTrigger,
  normalizeBehaviorSettings,
  type BehaviorStep,
  type BehaviorStepKind,
  type BehaviorTrigger,
  type TriggerKind,
} from "./avatar/behaviors/types";
import {
  ALL_CHOREOGRAPHABLE_KINDS,
  CATEGORY_PLUGIN_META,
  PLUGIN_DISPLAY_META,
  behaviorRuntime,
  buildGiftChoreographyResources,
  dispatchBehaviorEvent,
  migrateGiftMappings,
  resolveCategoryPlugins,
  resolveTriggerPlugins,
  setBehaviorSettingsSource,
  syncBehaviorTimers,
} from "./avatar/behaviors";
import { BUILTIN_SFX_LIST, playSfx } from "./avatar/audio/sfx";
import { CAMERA_FX_ACTIONS } from "./avatar/camera/fx";
import StagePreview from "./avatar/StagePreview.vue";
// 功能插件注册：import 即完成全部插件注册（pluginRegistry）
import "./avatar/plugins";
import { applySkin, defaultSkinIdOf, pluginRegistry } from "./avatar/plugins/registry";
import type { AvatarPlugin } from "./avatar/plugins/registry";
import { pluginContext } from "./avatar/plugins/context";
import {
  detectLivePlatform,
  mainFeed,
  pluginFeedKey,
  pushDanceQueueState,
  pushGoalState,
  pushPollBattleState,
  pushSubtitle,
  pushVipSpotlightState,
  syncBehaviorFeed,
  syncLivePlatform,
} from "./avatar/plugins/feed";
import { FeverDanceCycler, goalBarManager } from "./avatar/plugins/goalBar";
import { danceQueueManager } from "./avatar/plugins/danceQueue";
import { pollBattleManager } from "./avatar/plugins/pollBattle";
import { vipSpotlightManager } from "./avatar/plugins/vipSpotlight";
import { resolveThrowableAsset, THROWABLE_ASSETS } from "./avatar/physics/throwable";
import { PROP_PRESETS } from "./avatar/props/types";
import { audioBeatEngine, type BgmPlayerState } from "./avatar/audio/beat";
import { acquireSongFeed, songFeed } from "./avatar/plugins/song-feed";
import { vitalityManager, VITALITY_STATE_CATALOG, type VitalityState, type VitalityStatus } from "./avatar/vitality";
import { TEXT_FONTS } from "./avatar/fonts";
import brandIcon from "./assets/brand-icon.png";
import LiveAssistant from "./live-assistant/LiveAssistant.vue";
import MotionEditor from "./avatar/motion-editor/MotionEditor.vue";
import Live3DPanel from "./avatar/live3d/Live3DPanel.vue";
import { activateLive2dMode } from "./avatar/live3d/link";
import { assistantConfig } from "./live-assistant/config-store";
import AiConfigPanel from "./AiConfigPanel.vue";
import VoiceStudioPanel from "./components/VoiceStudioPanel.vue";
import DirectorDock from "./components/DirectorDock.vue";
import UiIcon from "./components/UiIcon.vue";
import LogsPanel, { type LogEntry } from "./components/LogsPanel.vue";
import ActingSettingsPanel, { type EditorAssetMode } from "./components/ActingSettingsPanel.vue";
import BehaviorChoreographyModal from "./components/BehaviorChoreographyModal.vue";
import { ensureDouyinGiftCatalog, ensureGiftCatalog } from "./avatar/plugins/douyinGifts";
import { AVATAR_EFFECTS } from "./avatar/effects";
import FlameEditorPanel from "./avatar/flame/FlameEditorPanel.vue";
import { defaultFlameConfig, FLAME_PRESETS, type FlameEffectConfig } from "./avatar/flame/types";
import type { AppSettings, Live2dModelInfo } from "./types";

type TabId = "assistant" | "ai" | "voice" | "live2d" | "live3d" | "logs";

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
  { id: "live3d", label: "Live3D", short: "3D" },
  { id: "logs", label: "运行日志", short: "LOG" },
];
const activeTab = ref<TabId>("assistant");

const settings = ref<AppSettings>({
  enabled: true,
  rehearsal: false,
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
  breezeRepoDir: "",
  breezeModelDir: "",
  breezeFastMode: false,
});
const pendingSpeech = ref(0);
const currentSpeech = ref("");
const savingSettings = ref(false);
const testText = ref("LiveAgentLink 语音播报测试，你好，主播。");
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
    intensity: 0.78,
    channels: {
      blink: true,
      gaze: true,
      brows: true,
      mouthForm: true,
      head: true,
      body: true,
      ears: true,
      breath: true,
    },
  },
  customEmotions: [],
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
const EMOTION_OPTIONS = computed(() => listEmotionOptions(linkageDraft.customEmotions));
const danceOptions = computed(() =>
  normalizeDanceList(currentModel.value?.dances ?? []).map((item) => ({ id: item.id, name: item.name })),
);
const dancePlaying = ref(false);
const GESTURE_OPTIONS = [
  { value: "nod", label: "点头" },
  { value: "doubleNod", label: "连点头" },
  { value: "shake", label: "摇头" },
  { value: "tiltLeft", label: "左歪头" },
  { value: "tiltRight", label: "右歪头" },
  { value: "leanIn", label: "凑近" },
  { value: "excitedBounce", label: "雀跃" },
  { value: "lowerHead", label: "低头" },
  { value: "lookThinking", label: "思考" },
];
// 当前模型清单同步给 link.ts（主播手动表演候选），并上报 Rust 作为 AI 表演白名单依据
watchEffect(() => {
  const model = currentModel.value;
  setModelCatalog(motionOptions.value, expressionOptions.value);
  if (model) {
    void api.reportAvatarCatalog(
      model.id,
      motionOptions.value,
      expressionOptions.value,
      EMOTION_OPTIONS.value.map((emo) => ({ id: emo.value, label: emo.label })),
      GESTURE_OPTIONS.map((gest) => gest.value),
      danceOptions.value.map((dance) => dance.name),
    );
  }
});
// 按皮肤持久化的「允许 AI 使用」表演清单（表情 / 情绪 / 动作 / 舞蹈四块同步）
const aiAllowDraft = reactive<AiAllowDraft>({
  expressions: [],
  emotions: [],
  actions: [],
  dances: [],
});
let linkageReady = false;
let loadedAllowModelId = "";
let lastAllowOptions: AiAllowOptionLists | null = null;

function currentAllowOptions(): AiAllowOptionLists {
  return {
    expressions: [...expressionOptions.value],
    emotions: EMOTION_OPTIONS.value.map((emo) => emo.value),
    motions: [...motionOptions.value],
    gestures: GESTURE_OPTIONS.map((gest) => gest.value),
    dances: danceOptions.value.map((dance) => dance.name),
  };
}

function applyAiAllowDraft(next: AiAllowDraft): void {
  aiAllowDraft.expressions = [...next.expressions];
  aiAllowDraft.emotions = [...next.emotions];
  aiAllowDraft.actions = [...next.actions];
  aiAllowDraft.dances = [...next.dances];
}

async function loadAiAllow(): Promise<void> {
  const model = currentModel.value;
  if (!model) {
    loadedAllowModelId = "";
    lastAllowOptions = null;
    applyAiAllowDraft({ expressions: [], emotions: [], actions: [], dances: [] });
    return;
  }
  const modelId = model.id;
  const options = currentAllowOptions();
  try {
    const allow = await api.getAiPerformanceAllow(modelId);
    if (currentModel.value?.id !== modelId) return;
    applyAiAllowDraft(resolveInitialAiAllow(allow, currentAllowOptions()));
  } catch {
    if (currentModel.value?.id !== modelId) return;
    applyAiAllowDraft(resolveInitialAiAllow(null, currentAllowOptions()));
  }
  loadedAllowModelId = modelId;
  lastAllowOptions = options;
}

watch(
  () => currentModel.value?.id ?? "",
  () => {
    if (linkageReady) void loadAiAllow();
  },
);

watch([expressionOptions, motionOptions, EMOTION_OPTIONS, danceOptions], () => {
  const model = currentModel.value;
  if (!linkageReady || !model || loadedAllowModelId !== model.id || !lastAllowOptions) return;
  const nextOptions = currentAllowOptions();
  const synced = syncAiAllowWithOptions(aiAllowDraft, lastAllowOptions, nextOptions);
  lastAllowOptions = nextOptions;
  if (synced.changed) {
    applyAiAllowDraft(synced.draft);
    void saveAiAllow();
  }
});

async function saveAiAllow(): Promise<void> {
  if (!currentModel.value) return;
  try {
    const { motions, gestures } = splitAllowedActions(aiAllowDraft.actions);
    await api.saveAiPerformanceAllow(
      currentModel.value.id,
      motions,
      [...aiAllowDraft.expressions],
      [...aiAllowDraft.emotions],
      gestures,
      [...aiAllowDraft.dances],
    );
  } catch (error) {
    ElMessage.error(String(error));
  }
}
/** 皮套窗口加载模型后回报的参数 id 清单（绑定下拉用） */
const actingCatalog = ref<string[]>([]);
const actingBindings = reactive<Record<string, string>>({});
async function loadActingBindings(): Promise<void> {
  for (const key of Object.keys(actingBindings)) delete actingBindings[key];
  if (!currentModel.value) return;
  try {
    const bindings = await api.getActingBindings(currentModel.value.id);
    Object.assign(actingBindings, bindings);
  } catch {
    // 无历史绑定时保持空（自动匹配）
  }
}
watch(currentModel, () => void loadActingBindings(), { immediate: true });
async function saveActingBindings(): Promise<void> {
  if (!currentModel.value) return;
  const payload: Record<string, string> = {};
  for (const [channel, rawValue] of Object.entries(actingBindings)) {
    const value = (rawValue ?? "").trim();
    if (value) payload[channel] = value;
  }
  try {
    await api.saveActingBindings(currentModel.value.id, payload);
    // 通知两个渲染窗口立即生效，无需重新加载模型
    await emit("avatar-acting-bindings", payload);
  } catch (error) {
    ElMessage.error(String(error));
  }
}
const assistantRuntime = reactive({ connected: false, bound: false, online: 0, tokens: 0, replied: 0 });

const logs = ref<LogEntry[]>([]);
const speaking = computed(() => currentSpeech.value.length > 0);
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
  onMouth: (value, frame) => {
    if (!currentLinkage().mouthSync && value > 0) return;
    void emit("avatar-tts-mouth", frame ?? value);
  },
  onItemDuration: (taskId, durationMs) => {
    void emit("avatar-speech-duration", { taskId, durationMs });
  },
  onItemProgress: (taskId, progress) => {
    void emit("avatar-speech-progress", { taskId, progress });
  },
});

let unlistenAvatarVisibility: UnlistenFn | undefined;
let unlistenAvatarSize: UnlistenFn | undefined;
let unlistenAvatarStageRequest: UnlistenFn | undefined;
let unlistenActingCatalog: UnlistenFn | undefined;
let unlistenSystemBeat: UnlistenFn | undefined;
let releaseSongFeed: (() => void) | null = null;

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

function updateAssistantStatus(status: { connected: boolean; bound: boolean; online: number; tokens: number; replied: number }): void {
  Object.assign(assistantRuntime, status);
}

function updateRehearsal(value: boolean): void {
  settings.value.rehearsal = value;
  void persistSettings();
}

function onToggleGlobalEnabled(value: boolean): void {
  settings.value.enabled = value;
  void persistSettings();
}

async function persistSettings(showMessage = false): Promise<void> {
  savingSettings.value = true;
  try {
    const nextSettings = { ...settings.value };
    await api.updateSettings(nextSettings);
    window.dispatchEvent(new CustomEvent("app-settings-changed", { detail: nextSettings }));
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
  // 语音试听走预览链路，不入回复队列（预览播放不需要 taskId 回执）
  speechQueue.enqueue({ taskId: `preview-${Date.now()}`, text: testText.value.trim() });
}

function stopSpeech(): void {
  speechQueue.stop();
  addLog("action", "停止播报", "已清空等待播放的语音");
}

async function openAvatarWindow(): Promise<void> {
  try {
    // 此入口属于 Live2D；Live3D 发送表演时只调用 openAvatarWindow，不经过这里。
    await activateLive2dMode();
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
  setCustomEmotions(linkageDraft.customEmotions);
  linkageReady = true;
  if ((currentModel.value?.id ?? "") && loadedAllowModelId !== currentModel.value?.id) {
    void loadAiAllow();
  }
  void emit("avatar-acting-settings", linkageDraft.acting);
  void emit("avatar-acting-emotions", linkageDraft.customEmotions);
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
  syncLiveStagePlugins();
}

/** 同步舞台互动插件数据总线（价目表触发器 + 充能条目标管理器） */
function syncLiveStagePlugins(): void {
  if (hasTauriIpc) {
    void syncLivePlatform(mainFeed.platform);
    void syncBehaviorFeed(linkageDraft.behaviors.triggers);
  } else {
    mainFeed.triggers = linkageDraft.behaviors.triggers.map((t) => ({ ...t }));
  }
  goalBarManager.syncDecorations(linkageDraft.decorations, () => danceOptions.value[0]?.id ?? "");
  danceQueueManager.syncDecorations(linkageDraft.decorations);
  pollBattleManager.syncDecorations(linkageDraft.decorations);
  vipSpotlightManager.syncDecorations(linkageDraft.decorations);
}

/** 切换装扮场景：当前装扮改为指向目标场景的数组（共享引用），后续编辑直接落在该场景里 */
function switchScene(id: string): void {
  const scene = linkageDraft.decorationScenes.find((item) => item.id === id);
  if (!scene || scene.id === linkageDraft.activeSceneId) return;
  linkageDraft.activeSceneId = scene.id;
  linkageDraft.decorations = scene.decorations;
  selectedDecorId.value = "";
  syncLiveStagePlugins();
  saveLinkage();
}

function addScene(bindRatio = false): void {
  if (linkageDraft.decorationScenes.length >= 10) {
    ElMessage.warning("最多 10 个场景");
    return;
  }
  const ratioTag = bindRatio && currentRatio.value !== "free" ? currentRatio.value : undefined;
  const scene: DecorationScene = {
    id: `scene-${newId()}`,
    name: ratioTag ? `${ratioTag} 排版` : `场景${linkageDraft.decorationScenes.length + 1}`,
    ...(ratioTag ? { ratio: ratioTag } : {}),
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
    await activateLive2dMode();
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

const feverDanceCycler = new FeverDanceCycler();
let feverEffectsTimer = 0;
let feverWaveIndex = 0;

function clearFeverEffects(): void {
  if (feverEffectsTimer) {
    window.clearInterval(feverEffectsTimer);
    feverEffectsTimer = 0;
  }
  feverWaveIndex = 0;
}

function enqueueNextFeverDance(preferredFirstId?: string): void {
  const danceIds = danceOptions.value.map((d) => d.id);
  const nextId = feverDanceCycler.pickNext(danceIds, preferredFirstId);
  if (!nextId) return;
  if (danceQueueManager.isActive()) {
    danceQueueManager.enqueue(nextId, "全民狂热", 999);
  } else {
    void triggerDance(nextId);
  }
}

goalBarManager.configureHost(
  {
    emitFlameState(payload) {
      if (hasTauriIpc) void emit("avatar-flame-state", payload);
    },
    pushState(state) {
      if (hasTauriIpc) void pushGoalState(state);
      else mainFeed.goalState = state ? { ...state } : null;
    },
    onFeverStart(cfg) {
      clearFeverEffects();
      feverDanceCycler.reset();
      const durationMs = Math.max(5000, cfg.feverDurationSec * 1000);
      void pluginContext.playSfx("cheer", { volume: 0.95 });
      void pluginContext.cameraFx("zoom_punch", { strength: 1.15, durationMs: 3000 });
      void pluginContext.burst("fireworks", 4600, 1.5);
      void pluginContext.equipProp({ propId: "crown", durationMs });
      vitalityManager.setState("awakened", durationMs);
      if (cfg.feverFlameEnabled) {
        void pluginContext.flameBurst({
          preset: cfg.feverFlamePreset,
          config: cfg.feverFlameConfig,
          opacity: cfg.feverFlameOpacity / 100,
          durationMs,
        });
      }
      feverEffectsTimer = window.setInterval(() => {
        if (!goalBarManager.isFeverActive()) {
          clearFeverEffects();
          return;
        }
        const wave = feverWaveIndex % 5;
        feverWaveIndex += 1;
        if (wave === 0) {
          void pluginContext.burst("confetti", 3400, 1.35);
          void pluginContext.cameraFx("disco", { strength: 0.95, durationMs: 2600 });
        } else if (wave === 1) {
          void pluginContext.playSfx("anime_wow", { volume: 0.85 });
          void pluginContext.burst("fireworks", 3800, 1.45);
        } else if (wave === 2) {
          void pluginContext.burst("heart", 3200, 1.35);
          void pluginContext.cameraFx("zoom_punch", { strength: 1.08, durationMs: 2600 });
        } else if (wave === 3) {
          void pluginContext.burst("fireworks", 4000, 1.5);
          void pluginContext.cameraFx("disco", { strength: 1.0, durationMs: 2800 });
        } else {
          void pluginContext.playSfx("cheer", { volume: 0.9 });
          void pluginContext.burst("confetti", 3600, 1.4);
        }
      }, 10_000);
      if (cfg.autoPlayDance) {
        enqueueNextFeverDance(cfg.feverDanceId);
      }
      void pushSubtitle(`${cfg.title} 满格进入 ${cfg.feverDurationSec}s 狂热时刻！`, "ai");
      dispatchBehaviorEvent({ kind: "goal_reached", goalName: cfg.title, goalMode: "charge" });
    },
    onFeverEnd() {
      clearFeverEffects();
    },
    onFeverFlameUpdated(cfg, remainingMs) {
      if (!cfg.feverFlameEnabled) {
        void pluginContext.flameBurst({ clear: true });
        return;
      }
      void pluginContext.flameBurst({
        preset: cfg.feverFlamePreset,
        config: cfg.feverFlameConfig,
        opacity: cfg.feverFlameOpacity / 100,
        durationMs: remainingMs,
      });
    },
    onFeverReset() {
      clearFeverEffects();
      void pluginContext.flameBurst({ clear: true });
    },
    onCountdownExpired(cfg) {
      void pluginContext.playSfx("alert_siren", { volume: 0.75 });
      void pushSubtitle(cfg.expiredText, "ai");
      dispatchBehaviorEvent({ kind: "goal_reached", goalName: cfg.title, goalMode: "countdown" });
    },
  },
  () => danceOptions.value[0]?.id ?? "",
);

// Phase 2：排舞队列 + 活体状态槽 + 本地 BGM 音画律动宿主配置
const vitalityState = ref<VitalityState>(vitalityManager.snapshot());
const beatEnabled = ref(audioBeatEngine.isEnabled());
const bgmState = ref<BgmPlayerState>(audioBeatEngine.getBgmState());
const songlistBeatTitle = computed(() =>
  bgmState.value.inAppSongActive ? bgmState.value.inAppSongTitle : (songFeed.current?.title ?? ""),
);
const unsubBgmState = audioBeatEngine.onBgmState((state) => {
  bgmState.value = state;
});
let systemBeatActive = false;

watch(
  [
    beatEnabled,
    () => bgmState.value.playing,
    () => bgmState.value.inAppSongActive,
    () => songFeed.current?.id ?? "",
  ],
  ([enabled, bgmPlaying, inAppSong, songId]) => {
    const wantSystem = Boolean(hasTauriIpc && enabled && !bgmPlaying && !inAppSong && songId);
    if (wantSystem !== systemBeatActive) {
      systemBeatActive = wantSystem;
      void api.setSystemBeatCapture(wantSystem).catch(() => undefined);
    }
    if (!enabled || (!bgmPlaying && !inAppSong && !songId)) {
      audioBeatEngine.clearBeat();
    }
  },
  { immediate: true },
);

danceQueueManager.configureHost({
  startDance: (danceId, taskId) => {
    void triggerDance(danceId, taskId);
  },
  stopDance: () => {
    void stopDance();
  },
  pushState: (snap) => {
    if (hasTauriIpc) void pushDanceQueueState(snap);
    else mainFeed.danceQueue = snap;
  },
  resolveDanceName: (idOrName) => {
    const q = idOrName.trim();
    if (!q) return null;
    const exact = danceOptions.value.find((item) => item.id === q || item.name === q);
    if (exact) return { id: exact.id, name: exact.name };
    const lower = q.toLowerCase();
    const ciExact = danceOptions.value.find((item) => item.name.toLowerCase() === lower);
    if (ciExact) return { id: ciExact.id, name: ciExact.name };
    if (lower.length >= 2) {
      const fuzzy = danceOptions.value.find(
        (item) => item.name.toLowerCase().includes(lower) || lower.includes(item.name.toLowerCase()),
      );
      if (fuzzy) return { id: fuzzy.id, name: fuzzy.name };
    }
    return null;
  },
});

vitalityManager.configureHost({
  emitState: (state) => {
    vitalityState.value = state;
    if (hasTauriIpc) void emit("avatar-vitality-state", state);
  },
  onRevived: () => {
    void pluginContext.playSfx("ding", { volume: 0.75 });
    void pluginContext.equipProp({ propId: "sparkle", durationMs: 3500 });
  },
  onAwakened: () => {
    void pluginContext.playSfx("cheer", { volume: 0.85 });
    void pluginContext.cameraFx("zoom_punch", { strength: 1.0, durationMs: 2400 });
  },
});

audioBeatEngine.configureHost({
  emitBeat: (frame) => {
    if (hasTauriIpc) void emit("avatar-beat-frame", frame);
  },
});

const safeZoneMode = ref<"off" | "tiktok_9_16" | "douyin_9_16" | "bilibili_16_9">("off");

pollBattleManager.configureHost({
  pushState: (snap) => {
    if (hasTauriIpc) void pushPollBattleState(snap);
    else mainFeed.pollBattle = snap;
  },
  onFinished: (snap) => {
    if (snap.winnerLabel) {
      void pluginContext.playSfx("cheer", { volume: 0.85 });
      void pluginContext.burst("confetti", 3000, 1.25);
      void pushSubtitle(`🏆 「${snap.title}」胜出：${snap.winnerLabel}！`, "ai");
      const labelLower = snap.winnerLabel.trim().toLowerCase();
      const matchedDance = danceOptions.value.find(
        (d) =>
          d.name.toLowerCase() === labelLower ||
          (labelLower.length >= 2 &&
            (d.name.toLowerCase().includes(labelLower) || labelLower.includes(d.name.toLowerCase()))),
      );
      if (matchedDance && danceQueueManager.allowsChatRequest()) {
        danceQueueManager.enqueue(matchedDance.id, "投票胜出", 100);
      }
    }
  },
});

vipSpotlightManager.configureHost({
  pushState: (snap) => {
    if (hasTauriIpc) void pushVipSpotlightState(snap);
    else mainFeed.vipSpotlight = snap;
  },
});

function toggleBeatReactive(value: boolean): void {
  beatEnabled.value = value;
  audioBeatEngine.setEnabled(value);
}

function onBgmFileSelected(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  void audioBeatEngine.loadBgmFile(file).catch((err) => {
    ElMessage.error(`BGM 加载失败：${String(err)}`);
  });
}

function toggleBgmPlay(): void {
  void audioBeatEngine.toggleBgm().catch((err) => {
    ElMessage.error(`BGM 播放失败：${String(err)}`);
  });
}

function onBgmVolumeChange(vol: number | number[]): void {
  const num = Array.isArray(vol) ? vol[0] : vol;
  audioBeatEngine.setBgmVolume(num);
}

function stopBgmTrack(): void {
  audioBeatEngine.stopBgm();
}

function toggleVitalityEnabled(value: boolean): void {
  vitalityManager.setEnabled(value);
}

interface QuickInteractionAction {
  id: string;
  label: string;
  group: "feed" | "hit" | "stage";
  run: () => void;
}

const QUICK_INTERACTION_ACTIONS: QuickInteractionAction[] = [
  // 投喂类：飞入嘴部 + 咀嚼 + 回血
  {
    id: "feed-boba",
    label: "投喂奶茶",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "boba", mode: "feed", count: 1 });
      vitalityManager.recordInteraction("feed", 1);
    },
  },
  {
    id: "feed-cake",
    label: "投喂蛋糕",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "cake", mode: "feed", count: 1 });
      vitalityManager.recordInteraction("feed", 1);
    },
  },
  {
    id: "feed-lollipop",
    label: "投喂棒棒糖",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "lollipop", mode: "feed", count: 1 });
      vitalityManager.recordInteraction("feed", 1);
    },
  },
  {
    id: "feed-riceball",
    label: "投喂饭团",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "riceball", mode: "feed", count: 1 });
      vitalityManager.recordInteraction("feed", 1);
    },
  },
  {
    id: "feed-heart",
    label: "投喂爱心",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "heart", mode: "feed", count: 1 });
      vitalityManager.recordInteraction("feed", 1);
    },
  },
  // 砸脸整活类：抛物线撞头 + 受击后仰 + 漫画星芒
  {
    id: "hit-tomato",
    label: "番茄砸脸",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "tomato", mode: "hit", count: 1 }),
  },
  {
    id: "hit-cake",
    label: "砸蛋糕",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "cake", mode: "hit", count: 1 }),
  },
  {
    id: "hit-pillow",
    label: "抱枕暴击",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "pillow", mode: "hit", count: 1 }),
  },
  {
    id: "hit-duck",
    label: "砸小黄鸭",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "duck", mode: "hit", count: 1 }),
  },
  {
    id: "hit-water",
    label: "水花泼脸",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "water", mode: "hit", count: 1 }),
  },
  {
    id: "stage-fireworks",
    label: "放烟花",
    group: "stage",
    run: () => {
      void pluginContext.playSfx("cheer", { volume: 0.88 });
      void pluginContext.burst("fireworks", 3600, 1.25);
    },
  },
  {
    id: "hit-rose",
    label: "甜蜜飞吻",
    group: "feed",
    run: () => {
      void pluginContext.throwItem({ assetId: "rose", mode: "kiss", count: 2 });
      vitalityManager.recordInteraction("like", 2);
    },
  },
  {
    id: "hit-star",
    label: "星光砸头",
    group: "hit",
    run: () => void pluginContext.throwItem({ assetId: "star", mode: "hit", count: 1 }),
  },
  // 舞台特效与限时头饰类（再次点击可立即摘除）
  {
    id: "stage-sunglasses",
    label: "戴墨镜",
    group: "stage",
    run: () => void pluginContext.equipProp({ propId: "sunglasses", durationMs: 10_000, toggle: true }),
  },
  {
    id: "stage-cat-ears",
    label: "戴猫耳",
    group: "stage",
    run: () => void pluginContext.equipProp({ propId: "cat_ears", durationMs: 12_000, toggle: true }),
  },
  {
    id: "stage-crown",
    label: "戴皇冠",
    group: "stage",
    run: () => void pluginContext.equipProp({ propId: "crown", durationMs: 12_000, toggle: true }),
  },
  {
    id: "stage-zoom",
    label: "推脸特写",
    group: "stage",
    run: () => void pluginContext.cameraFx("zoom_punch", { strength: 1.15, durationMs: 3200 }),
  },
  {
    id: "stage-shake",
    label: "震屏整活",
    group: "stage",
    run: () => void pluginContext.cameraFx("shake", { strength: 0.9, durationMs: 900 }),
  },
  {
    id: "stage-confetti",
    label: "撒礼花",
    group: "stage",
    run: () => {
      void pluginContext.playSfx("cheer", { volume: 0.85 });
      void pluginContext.burst("confetti", 2800, 1.25);
    },
  },
];

function triggerQuickInteraction(action: QuickInteractionAction): void {
  action.run();
}

function triggerVitalityState(status: VitalityStatus, event?: MouseEvent): void {
  if (event?.currentTarget instanceof HTMLElement) {
    event.currentTarget.blur();
  }
  vitalityManager.setState(status);
  // 切换瞬间补一个轻巧过渡微动，让状态点击立刻有反馈
  if (hasTauriIpc) {
    const impulseMap: Partial<Record<VitalityStatus, { angleX?: number; angleY?: number; bodyX?: number; durationMs?: number }>> = {
      hyper: { angleY: 0.35, durationMs: 380 },
      shy: { angleX: -0.25, angleY: -0.22, durationMs: 420 },
      pout: { angleX: 0.32, bodyX: 0.16, durationMs: 420 },
      hungry: { angleY: 0.25, durationMs: 360 },
      dizzy: { angleX: 0.38, bodyX: -0.22, durationMs: 480 },
      proud: { angleY: 0.3, durationMs: 380 },
      focused: { angleY: -0.18, durationMs: 320 },
    };
    const imp = impulseMap[status];
    if (imp) {
      void emit("avatar-acting-impulse", imp);
    }
  }
}

function saveLinkage(): void {
  window.clearTimeout(linkageSaveTimer);
  syncLiveStagePlugins();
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
  void emit("avatar-acting-demo", { plan, emotion, intensity: 1 });
}

const motionEditorMode = ref<EditorAssetMode>("motion");

function openMotionEditor(mode: EditorAssetMode): void {
  motionEditorMode.value = mode;
  live2dSection.value = "motion";
}

function onSaveCustomEmotions(next: CustomEmotionPreset[]): void {
  linkageDraft.customEmotions = [...next];
  setCustomEmotions(linkageDraft.customEmotions);
  saveLinkage();
  void emit("avatar-acting-emotions", linkageDraft.customEmotions);
}
const BEHAVIOR_CATEGORIES: { kind: TriggerKind | "song"; label: string; hint: string }[] = [
  { kind: "gift", label: "礼物", hint: "观众送出匹配的礼物时触发（支持连击阶梯）" },
  { kind: "keyword", label: "弹幕关键词", hint: "弹幕包含匹配的关键词时触发" },
  { kind: "like_milestone", label: "点赞里程碑", hint: "累计点赞每满设定数量时触发一次" },
  { kind: "chat_surge", label: "弹幕暴涨", hint: "指定窗口内弹幕数达到阈值时触发" },
  { kind: "goal_reached", label: "充能达成", hint: "全民充能条满格或倒计时归零时触发" },
  { kind: "enter", label: "观众进场", hint: "观众进入直播间时触发" },
  { kind: "follow", label: "新增关注", hint: "有人新增关注时触发" },
  { kind: "song", label: "弹幕点歌", hint: "" },
  { kind: "timer", label: "定时", hint: "按固定秒数间隔循环触发" },
];
const BEHAVIOR_STEP_KINDS: { kind: BehaviorStepKind; label: string }[] = [
  { kind: "perform", label: "表演" },
  { kind: "sfx", label: "音效" },
  { kind: "camera_fx", label: "镜头特效" },
  { kind: "flame_burst", label: "火焰爆发" },
  { kind: "throw", label: "物理投掷" },
  { kind: "prop", label: "头饰气泡" },
  { kind: "vitality", label: "活体状态" },
  { kind: "plugin_fx", label: "插件联动" },
  { kind: "dance", label: "视频舞蹈" },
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

function onBehaviorStepKindChange(step: BehaviorStep): void {
  const fresh = createBehaviorStep(step.kind);
  Object.assign(step, fresh, { id: step.id, delayMs: step.delayMs });
  saveLinkage();
}

function onBehaviorThrowAssetChange(step: BehaviorStep): void {
  if (step.throwAssetId) {
    step.throwMode = resolveThrowableAsset(step.throwAssetId).defaultMode;
  }
  saveLinkage();
}

function previewBehaviorSfx(step: BehaviorStep): void {
  void playSfx(step.sfxId || "coin_combo", {
    volume: step.sfxVolume ?? 0.85,
    comboKey: `preview:${step.id}`,
    comboPitchStep: step.comboPitchStep ?? 0.06,
    customDataUrl: step.sfxCustomDataUrl,
  });
}

function uploadBehaviorSfx(step: BehaviorStep, event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (file.size > 900 * 1024) {
    ElMessage.warning("自定义音效需小于 900KB（建议 3 秒以内短音效）");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string" && reader.result.startsWith("data:audio/")) {
      step.sfxCustomDataUrl = reader.result;
      saveLinkage();
    } else {
      ElMessage.error("仅支持 mp3/wav/ogg 音频格式");
    }
  };
  reader.readAsDataURL(file);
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

/** 按列表展示顺序（zIndex 从高到低）交换相邻图层并归一化重复 zIndex，实现上移(-1)/下移(+1) */
function moveDecoration(id: string, delta: -1 | 1): void {
  const sorted = [...linkageDraft.decorations].sort((a, b) => b.zIndex - a.zIndex);
  const index = sorted.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= sorted.length) return;
  const hasTies = sorted.some((item, idx) => idx > 0 && sorted[idx - 1].zIndex === item.zIndex);
  if (hasTies) {
    sorted.forEach((item, idx) => {
      item.zIndex = sorted.length - 1 - idx;
    });
  }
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
const burstEffectOptions = AVATAR_EFFECTS.filter((item) => item.id !== "flame");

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

/** 选择式开关：未选/已禁用 → 添加或重新启用；已启用 → 移除图层 */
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
    if (effectId === "flame") {
      if (index >= 0) {
        const existing = linkageDraft.decorations[index];
        if (!existing.enabled) {
          existing.enabled = true;
          saveLinkage();
          selectDecor(existing.id);
          ElMessage.success("已重新开启「人物火焰」，可在右侧调节局部强度与配色");
          return;
        }
        if (selectedDecorId.value !== existing.id) {
          selectDecor(existing.id);
          ElMessage.success("已选中「人物火焰」，可在右侧调节头部/躯干/下身局部火焰与配色");
          return;
        }
        linkageDraft.decorations.splice(index, 1);
        if (selectedDecorId.value === existing.id) selectedDecorId.value = "";
        saveLinkage();
        ElMessage.success("已关闭动效「人物火焰」");
        return;
      }
      const id = newId();
      linkageDraft.decorations.push({
        id,
        kind: "effect",
        name: "动效 · 人物火焰",
        src: "",
        effect: "flame",
        effectScale: 1,
        flameConfig: defaultFlameConfig(),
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
        zIndex: 9,
        opacity: 100,
        rotation: 0,
        enabled: true,
      });
      saveLinkage();
      selectDecor(id);
      ElMessage.success("已开启「人物火焰」，可在右侧调节头部/躯干/下身局部火焰与配色（支持舞蹈动作）");
      return;
    }
    if (index >= 0) {
      const existing = linkageDraft.decorations[index];
      if (!existing.enabled) {
        existing.enabled = true;
        saveLinkage();
        ElMessage.success(`已重新开启动效「${preset.label}」`);
        return;
      }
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

const selectedFlameDecor = computed(() =>
  selectedDecor.value?.kind === "effect" && selectedDecor.value.effect === "flame"
    ? selectedDecor.value
    : null,
);

function updateSelectedFlameConfig(next: FlameEffectConfig): void {
  const decor = selectedFlameDecor.value;
  if (!decor) return;
  decor.flameConfig = next;
  saveLinkage();
}

function updateSelectedFlameOpacity(opacity: number): void {
  const decor = selectedFlameDecor.value;
  if (!decor) return;
  decor.opacity = Math.min(100, Math.max(0, Math.round(opacity)));
  saveLinkage();
}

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
  if (next !== "free") {
    const matchedScene = linkageDraft.decorationScenes.find((item) => item.ratio === next);
    if (matchedScene && matchedScene.id !== linkageDraft.activeSceneId) {
      switchScene(matchedScene.id);
    }
  }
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

async function previewDance(danceId: string): Promise<void> {
  await triggerDance(danceId);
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

let unlistenDancePlay: UnlistenFn | undefined;
let unlistenDanceStop: UnlistenFn | undefined;
let unlistenDanceEnded: UnlistenFn | undefined;
let unlistenDancesUpdated: UnlistenFn | undefined;
let unlistenAvatarReset: UnlistenFn | undefined;

const aiChoreographerOpen = ref(false);
const aiChoreographerCategories = ref<TriggerKind[]>(["gift"]);
const aiChoreographyResources = computed(() =>
  buildGiftChoreographyResources({
    platform: mainFeed.platform,
    expressions: expressionOptions.value,
    motions: motionOptions.value,
    dances: danceOptions.value.map((d) => ({ id: d.id, name: d.name })),
    decorations: linkageDraft.decorations,
  }),
);
const aiPersonaSummary = computed(() => {
  const style = assistantConfig.companionStyle || "balanced";
  const basePrompt =
    (assistantConfig.personaPrompts?.[style] || assistantConfig.aiSystemPrompt || "").trim();
  const custom = (assistantConfig.companionCustomPrompt || "").trim();
  const phrases = (assistantConfig.personaCatchphrases?.[style] ?? []).slice(0, 4).join("、");
  return [
    basePrompt.slice(0, 260),
    custom ? `补充要求：${custom.slice(0, 140)}` : "",
    phrases ? `常用口癖：${phrases}` : "",
  ]
    .filter(Boolean)
    .join("；");
});
const activeCategoryPlugins = computed(() =>
  resolveCategoryPlugins(activeBehaviorCategory.value, linkageDraft.decorations),
);
const activeCategorySyncNote = computed(
  () => CATEGORY_PLUGIN_META[activeBehaviorCategory.value]?.syncNote ?? "",
);

function ensurePluginSynced(pluginId: string): void {
  if (pluginId === "stage") return;
  const existing = linkageDraft.decorations.find(
    (d) => d.kind === "plugin" && d.pluginId === pluginId,
  );
  if (existing) {
    existing.enabled = true;
    saveLinkage();
  } else {
    addPluginDecor(pluginId);
  }
  const label = PLUGIN_DISPLAY_META[pluginId]?.label ?? pluginId;
  ElMessage.success(`已在舞台启用「${label}」插件并与直播互动同步`);
}

function openAiChoreographer(categories?: TriggerKind[] | Event): void {
  if (Array.isArray(categories) && categories.length > 0) {
    aiChoreographerCategories.value = [...categories];
  } else {
    aiChoreographerCategories.value =
      activeBehaviorCategory.value === "song" ? ["gift"] : [activeBehaviorCategory.value];
  }
  aiChoreographerOpen.value = true;
}

function onOpenAiChoreographerEvent(event: Event): void {
  const custom = event as CustomEvent<{ categories?: TriggerKind[] }>;
  const cats = custom.detail?.categories;
  if (Array.isArray(cats) && cats.length > 0) {
    openAiChoreographer(cats);
  } else {
    openAiChoreographer(["gift"]);
  }
}

function applyAiBehaviorChoreography(payload: {
  categories: TriggerKind[];
  triggers: BehaviorTrigger[];
  mode: "replace" | "append";
}): void {
  const replaceSet = new Set(payload.categories);
  const others =
    payload.mode === "replace"
      ? linkageDraft.behaviors.triggers.filter((item) => !replaceSet.has(item.kind))
      : [...linkageDraft.behaviors.triggers];
  linkageDraft.behaviors.triggers = [...others, ...payload.triggers];
  if (!linkageDraft.behaviors.enabled) {
    linkageDraft.behaviors.enabled = true;
  }
  if (payload.categories.length === 1) {
    activeBehaviorCategory.value = payload.categories[0];
  } else if (payload.triggers[0]) {
    activeBehaviorCategory.value = payload.triggers[0].kind;
  }
  behaviorEditingId.value = payload.triggers[0]?.id ?? "";
  saveLinkage();
  void syncBehaviorFeed(linkageDraft.behaviors.triggers);

  const pluginLabels = Array.from(
    new Set(
      payload.triggers.flatMap((t) =>
        resolveTriggerPlugins(t, linkageDraft.decorations).map((b) => b.label),
      ),
    ),
  );
  ElMessage.success(
    `已应用 ${payload.triggers.length} 条互动效果${pluginLabels.length ? `（已同步：${pluginLabels.join("、")}）` : ""}`,
  );
}

function previewBehaviorTrigger(trigger: BehaviorTrigger): void {
  void behaviorRuntime().simulateTrigger(trigger);
}

function onOpenBehaviorEditor(event: Event): void {
  const custom = event as CustomEvent<{ kind?: TriggerKind | "song" }>;
  const kind = custom.detail?.kind ?? "gift";
  activeTab.value = "live2d";
  live2dSection.value = "interaction";
  activeBehaviorCategory.value = kind;
  if (kind !== "song") {
    const existingSelected = linkageDraft.behaviors.triggers.find(
      (item) => item.id === behaviorEditingId.value && item.kind === kind,
    );
    if (!existingSelected) {
      const first = linkageDraft.behaviors.triggers.find((item) => item.kind === kind);
      behaviorEditingId.value = first?.id ?? "";
    }
  }
  void nextTick(() => {
    document
      .querySelector(".behavior-workspace")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

watch(
  () => linkageDraft.behaviors.triggers,
  (list) => {
    if (!linkageReady) return;
    void syncBehaviorFeed(list);
  },
  { deep: true },
);

onMounted(async () => {
  window.addEventListener("open-behavior-editor", onOpenBehaviorEditor);
  window.addEventListener("open-ai-choreographer", onOpenAiChoreographerEvent);
  window.addEventListener("open-ai-gift-choreographer", onOpenAiChoreographerEvent);
  try {
    const savedSettings = await api.getSettings();
    Object.assign(settings.value, savedSettings);
    if (settings.value.rehearsal) {
      settings.value.rehearsal = false;
      void persistSettings();
    }
    addLog("event", "本地核心已启动", "系统设置已加载，等待事件");
  } catch (error) {
    addLog("error", "初始化失败", String(error));
  }
  void ensureDouyinGiftCatalog();
  void Promise.all([
    api.getAssistantConfig().catch(() => null),
    api.getPlatformStatus().catch(() => null),
  ]).then(([assistantCfg, platformStat]) => {
    let savedSelected = "";
    try {
      savedSelected = localStorage.getItem("liveagentlink.selectedPlatform") ?? "";
    } catch {
      /* 忽略 */
    }
    const platform = detectLivePlatform({
      roomUrl: (assistantCfg as { roomUrl?: string } | null)?.roomUrl,
      selectedPlatform: savedSelected,
      connectedPlatform: platformStat?.platform,
      connectedState: platformStat?.state,
    });
    void syncLivePlatform(platform);
    void ensureGiftCatalog(platform);
  });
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
    void emit("avatar-acting-settings", {
      ...linkageDraft.acting,
      channels: { ...linkageDraft.acting.channels },
    });
    void emit("avatar-acting-emotions", linkageDraft.customEmotions);
    void syncLivePlatform(mainFeed.platform);
    void syncBehaviorFeed(linkageDraft.behaviors.triggers);
    void pushGoalState(mainFeed.goalState);
    void pushDanceQueueState(mainFeed.danceQueue);
    void pushPollBattleState(mainFeed.pollBattle);
    void pushVipSpotlightState(mainFeed.vipSpotlight);
    void emit("avatar-vitality-state", vitalityManager.snapshot());
  });
  // 皮套窗口加载模型后回报参数清单，绑定面板据此列出可选项
  unlistenActingCatalog = await listen<{ modelId: string; ids: string[] }>(
    "avatar-param-catalog",
    (event) => {
      actingCatalog.value = event.payload.ids;
    },
  );
  unlistenDancePlay = await listen("avatar-dance-play", () => {
    dancePlaying.value = true;
    vitalityManager.setDancing(true);
    void api.setInteractionOutputBlocked(true, "dance");
  });
  unlistenDanceStop = await listen("avatar-dance-stop", () => {
    dancePlaying.value = false;
    vitalityManager.setDancing(false);
    void api.setInteractionOutputBlocked(false, "dance");
  });
  unlistenAvatarReset = await listen("avatar-reset", () => {
    dancePlaying.value = false;
    vitalityManager.setDancing(false);
    danceQueueManager.clear();
    void api.setInteractionOutputBlocked(false, "dance");
  });
  unlistenDanceEnded = await listen<{ source?: string; danceId?: string; taskId?: string }>(
    "avatar-dance-ended",
    (event) => {
      danceQueueManager.onDanceEnded(event.payload ?? {});
      const expected = avatarWindowVisible.value ? "avatar" : "preview";
      if (!event.payload?.source || event.payload.source === expected) {
        const idleAfter = !danceQueueManager.isActive() || !danceQueueManager.snapshot().current;
        if (idleAfter) {
          const goalCfg = goalBarManager.getConfig();
          if (
            goalBarManager.isFeverActive() &&
            goalBarManager.feverRemainingMs() > 4000 &&
            goalCfg?.autoPlayDance &&
            danceOptions.value.length > 0 &&
            (!danceQueueManager.isActive() || danceQueueManager.snapshot().queue.length === 0)
          ) {
            enqueueNextFeverDance();
            return;
          }
          dancePlaying.value = false;
          vitalityManager.setDancing(false);
          void api.setInteractionOutputBlocked(false, "dance");
        }
      }
    },
  );
  unlistenDancesUpdated = await listen("avatar-dances-updated", () => {
    void loadLive2dState(true);
  });
  releaseSongFeed = acquireSongFeed();
  unlistenSystemBeat = await listen<{ energy?: number }>("system-beat-energy", (event) => {
    audioBeatEngine.sampleExternalEnergy(Number(event.payload?.energy ?? 0));
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("open-behavior-editor", onOpenBehaviorEditor);
  window.removeEventListener("open-ai-choreographer", onOpenAiChoreographerEvent);
  window.removeEventListener("open-ai-gift-choreographer", onOpenAiChoreographerEvent);
  speechQueue.stop();
  clearFeverEffects();
  unsubBgmState();
  audioBeatEngine.stopBgm();
  if (systemBeatActive && hasTauriIpc) {
    systemBeatActive = false;
    void api.setSystemBeatCapture(false).catch(() => undefined);
  }
  releaseSongFeed?.();
  releaseSongFeed = null;
  vitalityManager.stop();
  pollBattleManager.dispose();
  vipSpotlightManager.dispose();
  window.clearTimeout(applySizeTimer);
  window.clearTimeout(linkageSaveTimer);
  unlistenAvatarVisibility?.();
  unlistenAvatarSize?.();
  unlistenAvatarStageRequest?.();
  unlistenActingCatalog?.();
  unlistenDancePlay?.();
  unlistenDanceStop?.();
  unlistenDanceEnded?.();
  unlistenDancesUpdated?.();
  unlistenSystemBeat?.();
  unlistenAvatarReset?.();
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
      </button>
    </nav>

    <main class="content-body">
      <LiveAssistant
        v-show="activeTab === 'assistant'"
        :global-enabled="settings.enabled"
        :rehearsal="settings.rehearsal"
        @update:rehearsal="updateRehearsal"
        @status="updateAssistantStatus"
      />

      <template v-if="activeTab === 'ai'">
        <AiConfigPanel />
      </template>

      <VoiceStudioPanel
        v-if="activeTab === 'voice'"
        v-model:test-text="testText"
        :settings="settings"
        :speaking="speaking"
        :pending-speech="pendingSpeech"
        @persist="persistSettings"
        @test-speech="testSpeech"
        @stop-speech="stopSpeech"
      />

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
                <el-button
                  size="small"
                  type="primary"
                  plain
                  @click="openAiChoreographer(ALL_CHOREOGRAPHABLE_KINDS)"
                >
                  <UiIcon name="sparkles" :size="12" style="margin-right: 4px" />
                  AI 一键编排全场
                </el-button>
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
                    <div class="behavior-cat-main">
                      <span class="behavior-cat-label">{{ cat.label }}</span>
                      <span class="behavior-cat-plugin">{{ CATEGORY_PLUGIN_META[cat.kind].shortPluginLabel }}</span>
                    </div>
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
                      @click="openAiChoreographer([activeBehaviorCategory])"
                    >
                      <UiIcon name="sparkles" :size="12" style="margin-right: 4px" />
                      AI 智能编排
                    </el-button>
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
                  <div class="behavior-plugin-sync-bar">
                    <span class="behavior-sync-title">服务插件：</span>
                    <template v-for="badge in activeCategoryPlugins" :key="badge.id">
                      <button
                        v-if="!badge.enabled"
                        type="button"
                        class="behavior-plugin-pill disabled clickable"
                        :style="{ '--p-color': badge.color }"
                        title="点击一键添加到舞台并同步"
                        @click="ensurePluginSynced(badge.id)"
                      >
                        ○ {{ badge.label }}（点击启用）
                      </button>
                      <span
                        v-else
                        class="behavior-plugin-pill"
                        :style="{ '--p-color': badge.color }"
                      >
                        ● {{ badge.label }}
                      </span>
                    </template>
                    <span v-if="activeCategorySyncNote" class="behavior-sync-note">{{ activeCategorySyncNote }}</span>
                  </div>
                  <!-- 弹幕点歌：配置与队列由 LiveAssistant Teleport 进来 -->
                  <div v-show="activeBehaviorCategory === 'song'" id="song-request-slot" class="song-request-slot"></div>
                  <template v-if="activeBehaviorCategory !== 'song'">
                    <p v-if="!activeTriggers.length" class="behavior-empty">
                      还没有{{ activeBehaviorLabel }}触发器，点右上角「AI 智能编排」或新建一个。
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
                            <span
                              v-for="badge in resolveTriggerPlugins(trigger, linkageDraft.decorations).slice(0, 3)"
                              :key="`${trigger.id}-${badge.id}`"
                              class="behavior-row-plugin"
                              :class="{ disabled: !badge.enabled }"
                              :style="{ '--p-color': badge.color }"
                              :title="badge.enabled ? `已同步到 ${badge.label}` : `${badge.label} 尚未在舞台开启`"
                            >
                              → {{ badge.label }}
                            </span>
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
                        <label v-if="editingTrigger.kind === 'gift' || editingTrigger.kind === 'keyword' || editingTrigger.kind === 'goal_reached'"
                          >匹配<el-input
                            v-model="editingTrigger.match"
                            size="small"
                            :placeholder="
                              editingTrigger.kind === 'gift'
                                ? '火箭,火箭筒*（支持 *）'
                                : editingTrigger.kind === 'goal_reached'
                                  ? '留空匹配所有目标'
                                  : '关键词，逗号分隔'
                            "
                            @change="saveLinkage"
                        /></label>
                        <label v-else-if="editingTrigger.kind === 'timer'"
                          >间隔（秒）<el-input-number
                            v-model="editingTrigger.intervalSec"
                            :min="1"
                            :max="86400"
                            size="small"
                            @change="saveLinkage"
                        /></label>
                        <label v-else-if="editingTrigger.kind === 'like_milestone'"
                          >每满（赞）<el-input-number
                            v-model="editingTrigger.threshold"
                            :min="1"
                            :max="1000000"
                            :step="50"
                            size="small"
                            @change="saveLinkage"
                        /></label>
                        <template v-else-if="editingTrigger.kind === 'chat_surge'">
                          <label
                            >弹幕阈值（条）<el-input-number
                              v-model="editingTrigger.threshold"
                              :min="2"
                              :max="200"
                              size="small"
                              @change="saveLinkage"
                          /></label>
                          <label
                            >窗口（秒）<el-input-number
                              v-model="editingTrigger.windowSec"
                              :min="3"
                              :max="120"
                              size="small"
                              @change="saveLinkage"
                          /></label>
                        </template>
                        <label
                          >冷却（秒）<el-input-number
                            v-model="editingTrigger.cooldownSec"
                            :min="0"
                            :max="600"
                            size="small"
                            @change="saveLinkage"
                        /></label>
                        <template v-if="editingTrigger.kind === 'gift'">
                          <label
                            >连击阶梯（>=N 次）<el-input-number
                              v-model="editingTrigger.minCombo"
                              :min="1"
                              :max="9999"
                              size="small"
                              @change="saveLinkage"
                          /></label>
                          <label class="head-switch"
                            >连击结束汇总播报<el-switch
                              v-model="editingTrigger.deferSpeechOnCombo"
                              size="small"
                              @change="saveLinkage"
                          /></label>
                        </template>
                      </div>
                      <div class="behavior-steps">
                        <div v-for="step in editingTrigger.steps" :key="step.id" class="behavior-step">
                          <div class="behavior-step-head">
                            <el-select v-model="step.kind" size="small" style="width: 108px" @change="onBehaviorStepKindChange(step)">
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
                                    v-for="name in expressionOptions"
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
                                    v-for="name in motionOptions"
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
                          <template v-else-if="step.kind === 'dance'">
                            <div class="behavior-grid">
                              <label>
                                视频舞蹈
                                <el-select
                                  v-model="step.danceId"
                                  size="small"
                                  clearable
                                  placeholder="选择皮肤舞蹈"
                                  @change="saveLinkage"
                                >
                                  <el-option
                                    v-for="dance in danceOptions"
                                    :key="dance.id"
                                    :label="dance.name"
                                    :value="dance.id"
                                  />
                                </el-select>
                              </label>
                              <div v-if="!danceOptions.length" class="behavior-dance-tip">
                                当前皮肤暂无舞蹈，
                                <el-button type="primary" link size="small" @click="openMotionEditor('dance')"
                                  >去动作编排导入 →</el-button
                                >
                              </div>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'burst'">
                            <div class="behavior-grid">
                              <label
                                >粒子<el-select v-model="step.effect" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="effect in burstEffectOptions"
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
                          <template v-else-if="step.kind === 'sfx'">
                            <div class="behavior-grid">
                              <label>
                                音效
                                <el-select v-model="step.sfxId" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="sfx in BUILTIN_SFX_LIST"
                                    :key="sfx.id"
                                    :label="sfx.label"
                                    :value="sfx.id"
                                  />
                                </el-select>
                              </label>
                              <label>
                                音量
                                <el-slider
                                  v-model="step.sfxVolume"
                                  :min="0"
                                  :max="1.5"
                                  :step="0.05"
                                  style="width: 110px"
                                  @change="saveLinkage"
                                />
                              </label>
                              <label>
                                连击升调
                                <el-slider
                                  v-model="step.comboPitchStep"
                                  :min="0"
                                  :max="0.2"
                                  :step="0.02"
                                  style="width: 110px"
                                  @change="saveLinkage"
                                />
                              </label>
                              <div class="demo-chips">
                                <el-button size="small" plain @click="previewBehaviorSfx(step)">试听</el-button>
                                <label class="action-chip" style="cursor: pointer">
                                  {{ step.sfxCustomDataUrl ? "换自定义音频" : "传 mp3/wav" }}
                                  <input
                                    type="file"
                                    accept="audio/*"
                                    style="display: none"
                                    @change="uploadBehaviorSfx(step, $event)"
                                  />
                                </label>
                                <el-button
                                  v-if="step.sfxCustomDataUrl"
                                  size="small"
                                  text
                                  type="danger"
                                  @click="step.sfxCustomDataUrl = ''; saveLinkage()"
                                >清除音频</el-button>
                              </div>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'camera_fx'">
                            <div class="behavior-grid">
                              <label>
                                镜头效果
                                <el-select v-model="step.cameraAction" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="fx in CAMERA_FX_ACTIONS"
                                    :key="fx.id"
                                    :label="fx.label"
                                    :value="fx.id"
                                  />
                                </el-select>
                              </label>
                              <label>
                                强度
                                <el-slider
                                  v-model="step.cameraStrength"
                                  :min="0.2"
                                  :max="1.5"
                                  :step="0.1"
                                  style="width: 110px"
                                  @change="saveLinkage"
                                />
                              </label>
                              <label>
                                时长（毫秒）
                                <el-input-number
                                  v-model="step.durationMs"
                                  :min="200"
                                  :max="8000"
                                  :step="100"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'flame_burst'">
                            <div class="behavior-grid">
                              <label>
                                火焰配色
                                <el-select v-model="step.flamePreset" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="preset in FLAME_PRESETS"
                                    :key="preset.id"
                                    :label="preset.label"
                                    :value="preset.id"
                                  />
                                </el-select>
                              </label>
                              <label>
                                强度
                                <el-slider
                                  v-model="step.flameIntensity"
                                  :min="0.4"
                                  :max="2.0"
                                  :step="0.05"
                                  style="width: 110px"
                                  @change="saveLinkage"
                                />
                              </label>
                              <label>
                                锐度
                                <el-slider
                                  v-model="step.flameSharpness"
                                  :min="0.2"
                                  :max="1.0"
                                  :step="0.02"
                                  style="width: 110px"
                                  @change="saveLinkage"
                                />
                              </label>
                              <label>
                                持续（毫秒）
                                <el-input-number
                                  v-model="step.durationMs"
                                  :min="500"
                                  :max="30000"
                                  :step="500"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'throw'">
                            <div class="behavior-grid">
                              <label>
                                投掷物品
                                <el-select v-model="step.throwAssetId" size="small" @change="onBehaviorThrowAssetChange(step)">
                                  <el-option
                                    v-for="asset in THROWABLE_ASSETS"
                                    :key="asset.id"
                                    :label="`${asset.emoji} ${asset.label}`"
                                    :value="asset.id"
                                  />
                                </el-select>
                              </label>
                              <label>
                                交互方式
                                <el-select v-model="step.throwMode" size="small" @change="saveLinkage">
                                  <el-option label="砸中弹开" value="hit" />
                                  <el-option label="投喂吃掉" value="feed" />
                                  <el-option label="飞吻融入" value="kiss" />
                                </el-select>
                              </label>
                              <label>
                                连丢数量
                                <el-input-number
                                  v-model="step.throwCount"
                                  :min="1"
                                  :max="6"
                                  :step="1"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'prop'">
                            <div class="behavior-grid">
                              <label>
                                头饰/气泡
                                <el-select v-model="step.propId" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="preset in PROP_PRESETS"
                                    :key="preset.id"
                                    :label="preset.label"
                                    :value="preset.id"
                                  />
                                </el-select>
                              </label>
                              <label>
                                持续（毫秒）
                                <el-input-number
                                  v-model="step.durationMs"
                                  :min="1500"
                                  :max="60000"
                                  :step="500"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'vitality'">
                            <div class="behavior-grid">
                              <label>
                                活体动作
                                <el-select v-model="step.vitalityAction" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="opt in VITALITY_STEP_OPTIONS"
                                    :key="opt.id"
                                    :label="opt.label"
                                    :value="opt.id"
                                  />
                                </el-select>
                              </label>
                              <label v-if="step.vitalityAction === 'boost'">
                                活力增量
                                <el-input-number
                                  v-model="step.vitalityAmount"
                                  :min="5"
                                  :max="100"
                                  :step="5"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                            </div>
                          </template>
                          <template v-else-if="step.kind === 'plugin_fx'">
                            <div class="behavior-grid">
                              <label>
                                联动插件
                                <el-select v-model="step.pluginFxAction" size="small" @change="saveLinkage">
                                  <el-option
                                    v-for="opt in PLUGIN_FX_OPTIONS"
                                    :key="opt.id"
                                    :label="opt.label"
                                    :value="opt.id"
                                  />
                                </el-select>
                              </label>
                              <label v-if="step.pluginFxAction === 'goal_charge'">
                                充能比例（%）
                                <el-input-number
                                  v-model="step.pluginFxAmount"
                                  :min="5"
                                  :max="100"
                                  :step="5"
                                  size="small"
                                  @change="saveLinkage"
                                />
                              </label>
                              <label v-else-if="step.pluginFxAction === 'dance_vip'">
                                指定舞蹈
                                <el-select
                                  v-model="step.danceId"
                                  size="small"
                                  clearable
                                  placeholder="自动挑首支舞"
                                  @change="saveLinkage"
                                >
                                  <el-option
                                    v-for="dance in danceOptions"
                                    :key="dance.id"
                                    :label="dance.name"
                                    :value="dance.id"
                                  />
                                </el-select>
                              </label>
                            </div>
                          </template>
                          <template v-else>
                            <label class="behavior-text"
                              >字幕文本<el-input
                                v-model="step.text"
                                size="small"
                                placeholder="例如：感谢 {user} 的 {gift} ×{count}！"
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
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'sfx')">
                            + 音效
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'camera_fx')">
                            + 镜头
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'flame_burst')">
                            + 火焰
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'throw')">
                            + 投掷
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'prop')">
                            + 贴纸
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'vitality')">
                            + 活体
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'plugin_fx')">
                            + 插件
                          </button>
                          <button type="button" class="action-chip" @click="addBehaviorStep(editingTrigger, 'dance')">
                            + 舞蹈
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
            </div>
          </section>

        </div>
        </div>
        <div v-show="live2dSection === 'motion'" class="motion-stack">
          <MotionEditor
            :mode="motionEditorMode"
            :preferred-model-id="currentModel?.id ?? ''"
            :custom-emotions="linkageDraft.customEmotions"
            @update:mode="motionEditorMode = $event"
            @save-custom-emotions="onSaveCustomEmotions"
          />
        </div>

        <div v-show="live2dSection === 'skin'" class="live2d-row-gap">
        <div class="live2d-grid">
          <ActingSettingsPanel
            :linkage-draft="linkageDraft"
            :ai-allow-draft="aiAllowDraft"
            :current-model="currentModel"
            :expression-options="expressionOptions"
            :motion-options="motionOptions"
            :dance-options="danceOptions"
            :dance-playing="dancePlaying"
            :acting-catalog="actingCatalog"
            :acting-bindings="actingBindings"
            :emotion-options="EMOTION_OPTIONS"
            :gesture-options="GESTURE_OPTIONS"
            @save-linkage="saveLinkage"
            @save-ai-allow="saveAiAllow"
            @save-acting-bindings="saveActingBindings"
            @trigger-demo="triggerActingDemo"
            @preview-expression="previewExpression"
            @preview-motion="previewMotion"
            @preview-dance="previewDance"
            @stop-dance="stopDance"
            @reset-expression="resetExpression"
            @reset-avatar="resetAvatarPose"
            @open-editor="openMotionEditor"
          />
        </div>
        <div class="live2d-grid">
          <section class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">直播间装扮</h2>
                <p class="panel-subtitle">按场景管理皮套窗口的装扮元素，修改自动保存</p>
              </div>
              <div class="panel-heading-actions">
                <el-button
                  size="small"
                  plain
                  :disabled="!currentModel"
                  @click="resetAvatarPose"
                  >初始化人物</el-button
                >
                <el-button size="small" @click="avatarWindowVisible ? hideAvatarWindow() : openAvatarWindow()">
                  {{ avatarWindowVisible ? "关闭直播窗口" : "打开直播窗口" }}
                </el-button>
              </div>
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
                    {{ scene.name }}<span v-if="scene.ratio" style="opacity: 0.65; margin-left: 3px; font-size: 10px">[{{ scene.ratio }}]</span>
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
                    @click="addScene(false)"
                  >
                    ＋ 新增场景
                  </button>
                  <button
                    v-if="currentRatio !== 'free'"
                    type="button"
                    class="decor-scene-add"
                    :disabled="linkageDraft.decorationScenes.length >= 10"
                    @click="addScene(true)"
                  >
                    ＋ 按{{ currentRatio }}新建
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
                      <el-select
                        v-model="safeZoneMode"
                        size="small"
                        style="width: 132px; margin-left: auto"
                        title="直播安全区参考线"
                      >
                        <el-option label="安全区：关闭" value="off" />
                        <el-option label="TikTok 9:16" value="tiktok_9_16" />
                        <el-option label="抖音 9:16" value="douyin_9_16" />
                        <el-option label="B站 16:9" value="bilibili_16_9" />
                      </el-select>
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
                          :dance-muted="avatarWindowVisible"
                          :safe-zone-mode="safeZoneMode"
                          @select="selectDecor"
                          @select-model="selectModel"
                          @init-model="onInitModelView"
                          @changed="saveLinkage"
                        />
                      </div>
                    </div>
                    <!-- Phase 2：律动 BGM & 活体状态快捷条 -->
                    <div
                      class="phase2-stage-bar"
                      style="
                        margin-top: 8px;
                        padding: 8px 10px;
                        border-radius: 10px;
                        border: 1px solid rgba(148, 163, 184, 0.25);
                        background: rgba(15, 23, 42, 0.04);
                        display: flex;
                        flex-direction: column;
                        gap: 6px;
                        font-size: 12px;
                      "
                    >
                      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
                        <span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: #35415d">
                          <span class="decor-thumb-effect" style="width: 22px; height: 22px; border-radius: 6px; background: #eef1ff; color: #5b6ee8">
                            <UiIcon name="music" :size="13" />
                          </span>
                          律动 BGM
                        </span>
                        <label style="display: inline-flex; align-items: center; gap: 4px">
                          音画律动
                          <el-switch
                            :model-value="beatEnabled"
                            size="small"
                            @update:model-value="toggleBeatReactive(Boolean($event))"
                          />
                        </label>
                        <label class="action-chip" style="cursor: pointer">
                          上传本地 BGM
                          <input
                            type="file"
                            accept="audio/*"
                            style="display: none"
                            @change="onBgmFileSelected"
                          />
                        </label>
                        <template v-if="bgmState.loaded">
                          <el-button size="small" plain @click="toggleBgmPlay">
                            {{ bgmState.playing ? "暂停 BGM" : "播放 BGM" }}
                          </el-button>
                          <el-button size="small" text type="danger" @click="stopBgmTrack">移除</el-button>
                          <span style="max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                            {{ bgmState.fileName }}
                          </span>
                          <el-slider
                            :model-value="bgmState.volume"
                            :min="0"
                            :max="1"
                            :step="0.05"
                            style="width: 90px"
                            @update:model-value="onBgmVolumeChange"
                          />
                        </template>
                        <template v-else-if="beatEnabled && songlistBeatTitle">
                          <span
                            style="
                              display: inline-flex;
                              align-items: center;
                              gap: 4px;
                              padding: 2px 8px;
                              border-radius: 999px;
                              background: #eef1ff;
                              color: #4f5fe3;
                              font-weight: 600;
                              max-width: 240px;
                              overflow: hidden;
                              text-overflow: ellipsis;
                              white-space: nowrap;
                            "
                            :title="`音画律动正在跟随点歌台：${songlistBeatTitle}`"
                          >
                            跟随点歌台：《{{ songlistBeatTitle }}》
                          </span>
                          <el-slider
                            v-if="bgmState.inAppSongActive"
                            :model-value="bgmState.volume"
                            :min="0"
                            :max="1"
                            :step="0.05"
                            style="width: 82px"
                            @update:model-value="onBgmVolumeChange"
                          />
                        </template>
                      </div>
                      <div style="display: flex; flex-direction: column; gap: 7px">
                        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
                          <span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: #35415d">
                            <span class="decor-thumb-effect" style="width: 22px; height: 22px; border-radius: 6px; background: #fff3e6; color: #e8893a">
                              <UiIcon name="bolt" :size="13" />
                            </span>
                            活体状态
                          </span>
                          <label
                            style="display: inline-flex; align-items: center; gap: 4px"
                            title="开启后会在多种活体状态间自动自然转换，仅长时间无互动后才缓慢犯困"
                          >
                            自动轮换
                            <el-switch
                              :model-value="vitalityState.enabled"
                              size="small"
                              @update:model-value="toggleVitalityEnabled(Boolean($event))"
                            />
                          </label>
                          <span style="font-weight: 600; color: #4b5563">
                            活力 {{ Math.round(vitalityState.energy) }}% · {{ vitalityState.statusLabel }}
                            <template v-if="vitalityState.moodRemainingMs > 0">
                              （{{ Math.ceil(vitalityState.moodRemainingMs / 1000) }}s）
                            </template>
                          </span>
                        </div>
                        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 5px">
                          <span style="font-size: 11px; color: #7c8798">切换状态：</span>
                          <button
                            v-for="item in VITALITY_STATE_CATALOG"
                            :key="item.id"
                            type="button"
                            class="action-chip"
                            style="outline: none; box-shadow: none"
                            :style="
                              vitalityState.status === item.id
                                ? {
                                    borderColor: item.accentColor,
                                    color: item.accentColor,
                                    background: '#f3f6ff',
                                    fontWeight: 600,
                                  }
                                : undefined
                            "
                            :title="item.desc"
                            @click="triggerVitalityState(item.id, $event)"
                          >
                            {{ item.label }}
                          </button>
                        </div>
                        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 5px">
                          <span style="font-size: 11px; color: #7c8798">快捷互动：</span>
                          <button
                            v-for="act in QUICK_INTERACTION_ACTIONS"
                            :key="act.id"
                            type="button"
                            class="action-chip"
                            style="outline: none"
                            @click="triggerQuickInteraction(act)"
                          >
                            {{ act.label }}
                          </button>
                        </div>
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
                            v-if="decor.kind !== 'effect' && decor.kind !== 'plugin' && decor.kind !== 'text'"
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
                      <FlameEditorPanel
                        v-if="selectedDecor.kind === 'effect' && selectedDecor.effect === 'flame'"
                        :config="selectedDecor.flameConfig ?? defaultFlameConfig()"
                        :opacity="selectedDecor.opacity"
                        @update:config="updateSelectedFlameConfig"
                        @update:opacity="updateSelectedFlameOpacity"
                      />
                      <template v-else>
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
                      </template>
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

      <!-- Live3D 是独立主工作区：离开即卸载 WebGL，不进入 Live2D 的保活容器。 -->
      <Live3DPanel v-if="activeTab === 'live3d'" />

      <LogsPanel
        v-if="activeTab === 'logs'"
        :logs="logs"
        @clear="logs = []"
        @log="addLog"
      />
    </main>
    </div>
    <DirectorDock
      :global-enabled="settings.enabled"
      :saving-global="savingSettings"
      @update:global-enabled="onToggleGlobalEnabled"
    />
    <BehaviorChoreographyModal
      v-model="aiChoreographerOpen"
      :initial-categories="aiChoreographerCategories"
      :platform="mainFeed.platform"
      :resources="aiChoreographyResources"
      :decorations="linkageDraft.decorations"
      :existing-triggers="linkageDraft.behaviors.triggers"
      :persona-summary="aiPersonaSummary"
      @apply="applyAiBehaviorChoreography"
      @preview-trigger="previewBehaviorTrigger"
    />
  </div>
</template>
