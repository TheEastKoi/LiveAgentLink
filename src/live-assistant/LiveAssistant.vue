<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { emit as emitTauri, listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api } from "../api";
import { VOICES } from "../voices";
import { SpeechQueue } from "../speech";
import { PendingSubtitleSync } from "./subtitleSync";
import {
  currentLinkage,
  handleAssistantPerformance,
  initPerformanceAckLoop,
  loadLive2dState,
  avatarSpeechStarted,
  avatarSpeechEnded,
  type AssistantPerformancePayload,
} from "../avatar/link";
import {
  detectLivePlatform,
  dispatchGiftChoreography,
  pushDanmaku,
  pushSubtitle,
  syncLivePlatform,
} from "../avatar/plugins/feed";
import { goalBarManager } from "../avatar/plugins/goalBar";
import { danceQueueManager } from "../avatar/plugins/danceQueue";
import { pollBattleManager } from "../avatar/plugins/pollBattle";
import { vipSpotlightManager } from "../avatar/plugins/vipSpotlight";
import { pluginContext } from "../avatar/plugins/context";
import { audioBeatEngine } from "../avatar/audio/beat";
import { vitalityManager } from "../avatar/vitality";
import { dispatchBehaviorEvent, hasGiftBehavior, triggerPreReaction } from "../avatar/behaviors";
import ReplyQueuePanel from "./ReplyQueuePanel.vue";
import {
  createDefaultAssistantConfig,
  type AssistantConfig,
  type AssistantEvent,
  type AssistantRule,
  type AudienceRecord,
  type BridgeInfo,
  type DecodedFrame,
  type LocalSourceInfo,
  type NewsTopicSnapshot,
  type PageEnvelope,
  type PlatformKind,
  type AdapterStatus,
  type ReplyResult,
  type SongSnapshot,
  type TopicConfig,
} from "./types";
import { defaultRule, downloadText, fmtClock, fmtNumber, normalizeRoomUrl, splitLines, toCsv, uid } from "./utils";
import { assistantConfig, registerConfigFlusher } from "./config-store";
import type { AppSettings } from "../types";

const props = defineProps<{ globalEnabled: boolean; rehearsal: boolean }>();
const emit = defineEmits<{
  "update:rehearsal": [value: boolean];
  status: [value: { connected: boolean; bound: boolean; online: number; tokens: number; replied: number }];
}>();

const section = ref<"live" | "interaction" | "queue" | "audience" | "settings">("live");
const sections = [
  { id: "live" as const, label: "直播事件" },
  { id: "interaction" as const, label: "AI 互动" },
  { id: "queue" as const, label: "回复队列" },
  { id: "audience" as const, label: "观众信息" },
  { id: "settings" as const, label: "风控与设置" },
];
const config = assistantConfig;
/** 陪伴风格卡片：每种风格一套独立人设与回复边界 */
const companionStyles = [
  { key: "balanced", label: "综合陪伴", desc: "在自然、娱乐、共情之间灵活切换" },
  { key: "emotional", label: "情感陪伴", desc: "先回应情绪，再轻轻抛个问题" },
  { key: "entertainment", label: "娱乐搭子", desc: "游戏影视音乐梗，维持有来有回" },
  { key: "worker", label: "牛马搭子", desc: "接得住职场吐槽，不煽动对立" },
];
/** 各风格默认人设（与 Rust default_persona_prompts 保持一致；「恢复默认」写回这些值） */
const DEFAULT_PERSONAS: Record<string, string> = {
  balanced: "你是直播间里的主播搭档，自然亲切、简短准确。根据弹幕在自然聊天、娱乐玩梗和共情陪伴之间灵活切换，不编造不确定的信息，不生成广告、引流或违规内容。",
  emotional: "你是温柔的情感陪伴主播。先识别并回应观众的情绪，再提出一个轻量问题把话接下去；不说教、不空泛鼓励、不追问隐私，像老朋友一样陪聊。",
  entertainment: "你是活泼的娱乐搭子主播。偏游戏、影视、音乐和轻松玩梗，接得住弹幕的梗并主动维持有来有回的话题；不尬聊、不冷场，不搞人身攻击。",
  worker: "你是懂打工人的牛马搭子主播。偏上班、加班、通勤和职场吐槽，能共情、会接梗，把负能量化为笑声；但不煽动对立、不攻击任何公司或群体。",
};
const currentStyleLabel = computed(
  () => companionStyles.find((style) => style.key === config.companionStyle)?.label ?? "综合陪伴",
);
/** 当前风格的人设草稿：直接读写 config.personaPrompts[companionStyle] */
const personaDraft = computed<string>({
  get: () => config.personaPrompts[config.companionStyle] ?? "",
  set: (value: string) => {
    config.personaPrompts = { ...config.personaPrompts, [config.companionStyle]: value };
  },
});
const defaultPersonaPlaceholder = computed(
  () => DEFAULT_PERSONAS[config.companionStyle] ?? DEFAULT_PERSONAS.balanced,
);
function selectCompanionStyle(key: string): void {
  config.companionStyle = key;
}
function resetPersonaPrompt(): void {
  personaDraft.value = DEFAULT_PERSONAS[config.companionStyle] ?? DEFAULT_PERSONAS.balanced;
}
/** 当前风格的开场白/口头禅（每行一条，保留编辑态尾随换行避免输入被打断） */
const catchphraseDraft = ref((config.personaCatchphrases[config.companionStyle] ?? []).join("\n"));
watch(
  () => [config.companionStyle, config.personaCatchphrases[config.companionStyle]] as const,
  ([, lines]) => {
    const joined = (lines ?? []).join("\n");
    if (splitLines(catchphraseDraft.value).join("\n") !== joined) {
      catchphraseDraft.value = joined;
    }
  },
);
function onCatchphraseInput(value: string): void {
  catchphraseDraft.value = value;
  config.personaCatchphrases = {
    ...config.personaCatchphrases,
    [config.companionStyle]: splitLines(value),
  };
}
/** 当前风格的回复字数上限（0 = 跟随全局） */
const styleMaxChars = computed<number>({
  get: () => config.personaMaxChars[config.companionStyle] ?? 0,
  set: (value: number | undefined) => {
    config.personaMaxChars = { ...config.personaMaxChars, [config.companionStyle]: value ?? 0 };
  },
});
/** 当前风格的 TTS 音色（空 = 跟随全局；breeze 供应商下为音色描述） */
const ttsProvider = ref("edge");
const styleVoice = computed<string>({
  get: () => config.personaTtsVoices[config.companionStyle] ?? "",
  set: (value: string) => {
    config.personaTtsVoices = { ...config.personaTtsVoices, [config.companionStyle]: value };
  },
});
/** 主题添加默认权重 */
const NEW_TOPIC_WEIGHT = 40;
const newsSnapshots = ref<NewsTopicSnapshot[]>([]);
/** 正在收集的主题 id（单主题刷新与全部刷新互不影响，按钮各自转圈） */
const refreshingIds = ref<Set<string>>(new Set());
const newsById = computed(() => new Map(newsSnapshots.value.map((item) => [item.topic.id, item])));
function isRefreshing(topicId: string): boolean {
  return refreshingIds.value.has(topicId);
}
function markRefreshing(topicId: string, on: boolean): void {
  const next = new Set(refreshingIds.value);
  if (on) next.add(topicId);
  else next.delete(topicId);
  refreshingIds.value = next;
}
async function loadNewsSnapshot(): Promise<void> {
  try {
    newsSnapshots.value = await api.getNewsSnapshot();
  } catch {
    // 快照加载失败不阻塞界面
  }
}
async function refreshNewsTopic(topicId: string): Promise<void> {
  markRefreshing(topicId, true);
  try {
    await flushConfigSave();
    newsSnapshots.value = await api.collectNewsTopic(topicId);
  } catch (error) {
    ElMessage.error(`资讯收集失败：${String(error)}`);
    await loadNewsSnapshot();
  } finally {
    markRefreshing(topicId, false);
  }
}
async function refreshAllNews(): Promise<void> {
  const ids = config.newsCollector.topics
    .filter((topic) => topic.kind === "news" && topic.enabled)
    .map((topic) => topic.id);
  refreshingIds.value = new Set(ids);
  try {
    await flushConfigSave();
    newsSnapshots.value = await api.collectNewsAll();
    ElMessage.success("资讯收集完成");
  } catch (error) {
    ElMessage.error(`资讯收集失败：${String(error)}`);
  } finally {
    refreshingIds.value = new Set();
  }
}
async function removeNewsEntry(topicId: string, entryId: string): Promise<void> {
  try {
    newsSnapshots.value = await api.deleteNewsEntry(topicId, entryId);
  } catch (error) {
    ElMessage.error(`删除条目失败：${String(error)}`);
  }
}
function addNewsTopic(): void {
  config.newsCollector.topics.unshift({ id: uid(), name: "", keywords: [], enabled: true, weight: NEW_TOPIC_WEIGHT, kind: "news" });
}
function removeNewsTopic(topicId: string): void {
  const index = config.newsCollector.topics.findIndex((topic) => topic.id === topicId);
  if (index >= 0) config.newsCollector.topics.splice(index, 1);
}
const newsSettingsDialog = ref(false);
const warmupSettingsDialog = ref(false);
const topicKeywordDrafts = ref<Record<string, string>>({});
function topicKeywords(topic: TopicConfig): string {
  return topicKeywordDrafts.value[topic.id] ?? topic.keywords.join("，");
}
function setTopicKeywords(topic: TopicConfig, value: string): void {
  topicKeywordDrafts.value[topic.id] = value;
  topic.keywords = value
    .split(/[,，、\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}
function commitTopicKeywords(topic: TopicConfig): void {
  delete topicKeywordDrafts.value[topic.id];
}
function fmtNewsTime(ts: number): string {
  return ts ? new Date(ts).toLocaleTimeString("zh-CN", { hour12: false }) : "—";
}
let unlistenNews: UnlistenFn | undefined;
let unlistenMinigameWin: UnlistenFn | undefined;
let unlistenDancePlaySpeech: UnlistenFn | undefined;
let unlistenDanceEndSpeech: UnlistenFn | undefined;
let unlistenDanceStopSpeech: UnlistenFn | undefined;
const SELECTED_PLATFORM_KEY = "liveagentlink.selectedPlatform";
function loadSavedPlatform(): PlatformKind {
  try {
    const raw = localStorage.getItem(SELECTED_PLATFORM_KEY);
    if (raw === "douyin" || raw === "tiktok" || raw === "bilibili" || raw === "xiaohongshu") {
      return raw;
    }
  } catch {
    /* 忽略 */
  }
  return "douyin";
}

const selectedPlatform = ref<PlatformKind>(loadSavedPlatform());
const platformRoomInput = ref("");
const platformStatus = ref<AdapterStatus>({
  platform: selectedPlatform.value,
  connected: false,
  state: "disconnected",
  detail: "",
  roomId: "",
});
async function connectPlatform(): Promise<void> {
  if (selectedPlatform.value === "douyin") {
    if (platformRoomInput.value.trim()) config.roomUrl = platformRoomInput.value.trim();
    await bindRoom();
    return;
  }
  const target = platformRoomInput.value.trim() || config.roomUrl.trim();
  try {
    platformStatus.value = await api.connectPlatformRoom(selectedPlatform.value, target);
    ElMessage.success(platformStatus.value.detail || "平台适配器已连接");
  } catch (err) {
    ElMessage.error(`连接失败：${String(err)}`);
  }
}
async function disconnectPlatform(): Promise<void> {
  platformStatus.value = await api.disconnectPlatformRoom();
  ElMessage.info("已断开外部平台连接");
}
watch(
  [
    () => config.roomUrl,
    selectedPlatform,
    platformRoomInput,
    () => platformStatus.value.platform,
    () => platformStatus.value.state,
  ],
  () => {
    try {
      localStorage.setItem(SELECTED_PLATFORM_KEY, selectedPlatform.value);
    } catch {
      /* 忽略 */
    }
    const nextPlatform = detectLivePlatform({
      roomUrl: config.roomUrl,
      platformInput: platformRoomInput.value,
      selectedPlatform: selectedPlatform.value,
      connectedPlatform: platformStatus.value.platform,
      connectedState: platformStatus.value.state,
    });
    void syncLivePlatform(nextPlatform);
  },
  { immediate: true },
);
const bridge = ref<BridgeInfo>({ address: "", token: "" });
const ready = ref(false);
const events = ref<AssistantEvent[]>([]);
/** 观众表：后端整体过滤 + 排序后分页取数，前端只渲染当前页（最多 50 行） */
const audienceRows = ref<AudienceRecord[]>([]);
const audienceTotal = ref(0);
const audienceSearch = ref("");
const audienceSort = ref<{ prop: "level" | "points" | "streak"; order: "ascending" | "descending" } | null>(null);
const audiencePage = ref(1);
const audiencePageSize = ref(25);
async function loadAudience(): Promise<void> {
  try {
    const result = await api.listAudiencePage({
      search: audienceSearch.value,
      sortBy: audienceSort.value?.prop ?? "",
      sortOrder: audienceSort.value?.order ?? "",
      page: audiencePage.value,
      pageSize: audiencePageSize.value,
    });
    audienceRows.value = result.items;
    audienceTotal.value = result.total;
    // 删除后当前页可能超出范围，回退到第一页重新取
    if (!result.items.length && result.total > 0 && audiencePage.value > 1) {
      audiencePage.value = 1;
      return;
    }
  } catch {
    // 观众列表加载失败不阻塞界面
  }
}
/** 观众表格多选与删除 */
const audienceSelection = ref<AudienceRecord[]>([]);
function onAudienceSelectionChange(rows: AudienceRecord[]): void {
  audienceSelection.value = rows;
}
async function removeAudienceRows(rows: AudienceRecord[]): Promise<void> {
  if (!rows.length) return;
  try {
    await ElMessageBox.confirm(`确定删除这 ${rows.length} 位观众的亲密度数据吗？`, "删除观众数据", {
      type: "warning",
      confirmButtonText: "删除",
    });
  } catch {
    return;
  }
  try {
    const removed = await api.removeAudience(rows.map((row) => row.userId));
    ElMessage.success(`已删除 ${removed} 位观众`);
    audienceSelection.value = [];
    await loadAudience();
  } catch (error) {
    ElMessage.error(`删除失败：${String(error)}`);
  }
}
async function clearAudienceData(): Promise<void> {
  try {
    await ElMessageBox.confirm("确定清空全部观众数据吗？该操作不可恢复。", "清空观众数据", {
      type: "warning",
      confirmButtonText: "全部删除",
    });
  } catch {
    return;
  }
  try {
    await api.clearAudience();
    ElMessage.success("已清空全部观众数据");
    audienceSelection.value = [];
    audiencePage.value = 1;
    await loadAudience();
  } catch (error) {
    ElMessage.error(`清空失败：${String(error)}`);
  }
}
let audienceSearchTimer = 0;
watch(audienceSearch, () => {
  window.clearTimeout(audienceSearchTimer);
  audienceSearchTimer = window.setTimeout(() => {
    audiencePage.value = 1;
    void loadAudience();
  }, 250);
});
watch([audienceSort, audiencePage, audiencePageSize], () => {
  void loadAudience();
});
function onAudienceSortChange(sort: { prop: string; order: "ascending" | "descending" | null }): void {
  audienceSort.value = sort.order
    ? { prop: sort.prop as "level" | "points" | "streak", order: sort.order }
    : null;
  audiencePage.value = 1;
}
/** 观众表格高度：观众信息独立页签后使用固定高度，内容超出表格内滚动 */
const audienceTableHeight = ref(560);
const songState = ref<SongSnapshot>({ current: null, queue: [], elapsedMs: 0, lastError: "" });
const songQuery = ref("晴天");
const songTestMode = ref<"listen" | "sing">("listen");
const songBusy = ref(false);
const songLocalPath = ref("");
const songLocalName = computed(() => songLocalPath.value.split(/[\\/]/).filter(Boolean).pop() || "");
const LOCAL_DIR_KEY = "liveagent.songLocalDir";
/** 本地音源目录：目录模式下从里面挑歌，AI 成品（_AI.wav）也存回这里复用 */
const songLocalDir = ref("");
const songLocalDirName = computed(() => songLocalDir.value.split(/[\\/]/).filter(Boolean).pop() || "");
const songLocalFiles = ref<LocalSourceInfo[]>([]);
function persistLocalDir(): void {
  try {
    if (songLocalDir.value) localStorage.setItem(LOCAL_DIR_KEY, songLocalDir.value);
    else localStorage.removeItem(LOCAL_DIR_KEY);
  } catch {
    /* 存储不可用时忽略 */
  }
}

async function pickLocalSingDir(): Promise<void> {
  try {
    const dir = await api.pickLocalSingDir();
    if (dir) await useLocalSingDir(dir);
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function useLocalSingDir(dir: string): Promise<void> {
  songLocalDir.value = dir;
  persistLocalDir();
  await refreshLocalSingFiles();
}

async function refreshLocalSingFiles(): Promise<void> {
  if (!songLocalDir.value) {
    songLocalFiles.value = [];
    return;
  }
  try {
    songLocalFiles.value = await api.listLocalSingSources(songLocalDir.value);
    if (!songLocalFiles.value.some((file) => file.path === songLocalPath.value)) {
      songLocalPath.value = songLocalFiles.value[0]?.path ?? "";
    }
  } catch (error) {
    ElMessage.error(String(error));
  }
}

function selectLocalFile(path: string): void {
  songLocalPath.value = path;
}

function clearLocalSingDir(): void {
  songLocalDir.value = "";
  songLocalFiles.value = [];
  songLocalPath.value = "";
  persistLocalDir();
}
const playlistBusy = ref(false);
const playlistCount = ref(0);
const playlistPlaying = ref(false);
const online = ref(0);
const cumulative = ref(0);
const replied = ref(0);
const tokenUsed = ref(0);
const lastFrameAt = ref(0);
const currentTabId = ref(0);
const pageTitle = ref("");
const pageHasInput = ref(false);
const eventFilter = ref<"all" | AssistantEvent["type"]>("all");
const clock = ref(Date.now());
let frameDrainRunning = false;
let pendingFrames: DecodedFrame[] = [];
let lastAudienceRefresh = 0;
/** 积压帧超过该值时丢弃最旧的，只保留最新（大主播直播间事件洪泛保护） */
const FRAME_BACKLOG_LIMIT = 5;
let saveTimer = 0;
let clockTimer = 0;
let warmupTimer = 0;
let giftFlushTimer = 0;

function scheduleGiftComboFlush(): void {
  window.clearTimeout(giftFlushTimer);
  giftFlushTimer = window.setTimeout(() => {
    giftFlushTimer = 0;
    void runAssistantTick();
  }, 2650);
}
let unlistenFrame: UnlistenFn | undefined;
let unlistenPage: UnlistenFn | undefined;
let unlistenResult: UnlistenFn | undefined;
let unlistenTts: UnlistenFn | undefined;
let unlistenSubtitle: UnlistenFn | undefined;
let unlistenPerformance: UnlistenFn | undefined;
let unlistenOutputStop: UnlistenFn | undefined;
let unlistenRoom: UnlistenFn | undefined;
let unlistenBound: UnlistenFn | undefined;
let unlistenSing: UnlistenFn | undefined;
let unlistenSongUpdated: UnlistenFn | undefined;
let unlistenDanmaku: UnlistenFn | undefined;

/** 直连模式：软件直连弹幕客户端的最新状态（assistant-danmaku-status 推送） */
const directState = ref<"connecting" | "connected" | "disconnected">("disconnected");
const directDetail = ref("");
const detectedRoomId = ref("");
const lastPageAt = ref(0);
const pageWsOpen = ref(false);

const isLegacyLongRoomUrl = computed(() =>
  /live\.douyin\.com\/\d{15,25}(?:[/?#]|$)/.test(config.roomUrl.trim()),
);
const connected = computed(() => {
  const frameFresh = lastFrameAt.value > 0 && clock.value - lastFrameAt.value < 35000;
  const pageFresh =
    lastPageAt.value > 0 && clock.value - lastPageAt.value < 25000 && (pageWsOpen.value || pageHasInput.value);
  return frameFresh || pageFresh;
});
const bound = computed(() => !!config.roomUrl.trim());
/** 直连模式下以直连客户端状态为准；插件模式沿用「收到帧或页面心跳在线」判定 */
const isDirect = computed(() => config.danmakuSource !== "extension");
/** 绑定成功后的连接宽限期：这段时间没收到帧也显示「连接中…」，超时才算未连接 */
const bindGraceUntil = ref(0);
const connecting = computed(() => {
  if (!bound.value) return false;
  if (isDirect.value) return directState.value === "connecting";
  return !connected.value && clock.value < bindGraceUntil.value;
});
const bindStateLabel = computed(() => {
  if (!bound.value) return "未连接";
  if (isDirect.value) {
    if (directState.value === "connected") return "已绑定 · 已连接（直连）";
    if (directState.value === "connecting") return "已绑定 · 连接中…";
    return "已绑定 · 未连接";
  }
  if (connected.value) return "已绑定 · 已连接";
  if (connecting.value) return "已绑定 · 连接中…";
  return "已绑定 · 未连接";
});
const bindStateHint = computed(() => {
  if (!config.roomUrl) return "在上方输入链接点绑定，或在扩展弹窗点「链接直播间」";
  if (isDirect.value) {
    if (directState.value === "connected") {
      return directDetail.value || `当前绑定：${config.roomUrl}；软件直连抖音弹幕服务器，无需浏览器`;
    }
    const base = directDetail.value || "正在连接抖音弹幕服务器…";
    return isLegacyLongRoomUrl.value
      ? `${base}（当前为 19 位单场号，换场后会失效，建议改填浏览器地址栏短号链接）`
      : base;
  }
  if (connected.value) {
    const sessionNote =
      detectedRoomId.value && !config.roomUrl.includes(detectedRoomId.value)
        ? `（场次 ${detectedRoomId.value}）`
        : "";
    const waitingNote =
      lastFrameAt.value > 0 && clock.value - lastFrameAt.value < 35000 ? "" : "；页面在线，等待弹幕";
    return `当前绑定：${config.roomUrl}${sessionNote}${waitingNote}`;
  }
  if (connecting.value) return "正在等待直播间数据流入，正常几秒内完成";
  return isLegacyLongRoomUrl.value
    ? `当前绑定：${config.roomUrl}（19 位单场号换场后会失效，请改绑浏览器地址栏短号链接）`
    : `当前绑定：${config.roomUrl}；未收到数据，请刷新直播间标签页`;
});
const filteredEvents = computed(() =>
  eventFilter.value === "all" ? events.value : events.value.filter((event) => event.type === eventFilter.value),
);
/** 直连模式下浏览器扩展是否掉线：抖音不下发礼物给直连通道，扩展不在线时礼物/公屏回复都不可用 */
const extensionOffline = computed(() => {
  if (!isDirect.value || directState.value !== "connected") return false;
  return lastPageAt.value === 0 || clock.value - lastPageAt.value > 30_000;
});
const activeRules = computed(() => config.rules.filter((rule) => rule.enabled).length);
let speechActive = false;
const subtitleSync = new PendingSubtitleSync((text, tag, translation) => {
  void pushSubtitle(text, tag, translation);
});
/** 统一回复队列的 TTS 播放：按 taskId 回报 started/ended/failed */
const speechQueue = new SpeechQueue({
  onItemStart: (taskId, _text) => {
    subtitleSync.onSpeechStart(taskId);
    void api.ackReplyOutput(taskId, "tts", "started");
    if (!speechActive) {
      speechActive = true;
      void avatarSpeechStarted();
    }
  },
  onItemEnd: (taskId, ok, error) => {
    subtitleSync.onSpeechEnd(taskId, ok);
    void api.ackReplyOutput(taskId, "tts", ok ? "ok" : "failed", error);
  },
  onIdle: () => {
    if (speechActive) {
      speechActive = false;
      void avatarSpeechEnded();
    }
  },
  onMouth: (value, frame) => {
    if (!currentLinkage().mouthSync && value > 0) return;
    void emitTauri("avatar-tts-mouth", frame ?? value);
  },
  onItemDuration: (taskId, durationMs) => {
    void emitTauri("avatar-speech-duration", { taskId, durationMs });
  },
  onItemProgress: (taskId, progress) => {
    void emitTauri("avatar-speech-progress", { taskId, progress });
  },
});


async function flushConfigSave(): Promise<void> {
  clearTimeout(saveTimer);
  await api.saveAssistantConfig(config);
}

function saveConfig(): void {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void flushConfigSave().catch((error) => {
      ElMessage.error(`助手配置保存失败：${String(error)}`);
    });
  }, 250);
}

async function bindRoom(): Promise<void> {
  const rawRoom = config.roomUrl.trim();
  if (/tiktok\.com/i.test(rawRoom)) {
    selectedPlatform.value = "tiktok";
    platformRoomInput.value = rawRoom;
    await connectPlatform();
    return;
  }
  const normalized = normalizeRoomUrl(config.roomUrl);
  if (!normalized) {
    ElMessage.error("请输入有效的 https://live.douyin.com/房间号 地址");
    return;
  }
  config.roomUrl = normalized;
  detectedRoomId.value = "";
  lastPageAt.value = 0;
  lastFrameAt.value = 0;
  pageWsOpen.value = false;
  bindGraceUntil.value = Date.now() + 15000;
  try {
    await api.saveAssistantConfig(config);
    ElMessage.success("已绑定我的直播间；其他房间的事件会被忽略");
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function openBoundRoom(): Promise<void> {
  const url = normalizeRoomUrl(config.roomUrl) || config.roomUrl.trim();
  if (!url) {
    ElMessage.warning("请先填写直播间链接或房间号");
    return;
  }
  try {
    await api.openExternalUrl(url);
  } catch (error) {
    ElMessage.error(`打开直播间失败：${String(error)}`);
  }
}

async function copyBridge(): Promise<void> {
  await navigator.clipboard.writeText(`地址：${bridge.value.address}\n令牌：${bridge.value.token}`);
  ElMessage.success("桥接地址和令牌已复制，请粘贴到扩展设置");
}

function eventText(event: AssistantEvent): string {
  if (event.type === "chat") return event.content || "";
  if (event.type === "gift") return `${event.gift?.name || "礼物"} × ${event.gift?.count || 1}`;
  if (event.type === "gift_combo") return `${event.combo?.name || "连击礼物"} × ${event.combo?.repeatCount || 1}`;
  if (event.type === "member") return event.member?.actionDescription || "进入直播间";
  if (event.type === "follow") return "关注了主播";
  if (event.type === "share") return "分享了直播间";
  if (event.type === "subscribe") return `开通了 ${event.subscribe?.label || "会员/舰长"}`;
  if (event.type === "like") return `点赞 × ${event.like?.count || 1}`;
  if (event.type === "stats") return `在线 ${online.value} · 累计观看 ${cumulative.value}`;
  if (event.type === "control") return event.controlStatus === 0 ? "直播已结束" : "直播状态更新";
  return "直播间动态";
}

async function processEvent(event: AssistantEvent, tabId: number, simulated = false): Promise<void> {
  currentTabId.value = tabId || currentTabId.value;
  // Phase 1：高优事件即时前端轨道（<20ms 瞬时预反应、连击音效、充能条与行为引擎，不等后端 AI 排队）
  if (event.type === "gift" && event.gift) {
    triggerPreReaction({
      kind: "gift",
      giftName: event.gift.name,
      count: event.gift.count,
      diamondCount: event.gift.diamondCount,
      userId: event.user?.id,
      userName: event.user?.nickname,
    });
    dispatchBehaviorEvent({
      kind: "gift",
      giftName: event.gift.name,
      count: event.gift.count,
      diamondCount: event.gift.diamondCount,
      eventId: event.id,
      userName: event.user?.nickname,
      userId: event.user?.id,
    });
    goalBarManager.recordGift(event.gift.count, event.gift.diamondCount, event.user?.nickname ?? "老板");
    pollBattleManager.recordGift(event.gift.name, event.gift.count, event.gift.diamondCount);
    vipSpotlightManager.recordGift({
      userId: event.user?.id,
      nickname: event.user?.nickname,
      avatar: event.user?.avatar,
      giftName: event.gift.name,
      count: event.gift.count,
      diamonds: event.gift.diamondCount,
    });
    vitalityManager.recordInteraction("gift", Math.max(1, event.gift.count));
    if (!hasGiftBehavior(event.gift.name)) {
      void dispatchGiftChoreography(event.gift.name, event.gift.count, event.gift.diamondCount);
    }
    scheduleGiftComboFlush();
  } else if (event.type === "like") {
    const likeCount = event.like?.count ?? 1;
    goalBarManager.recordLike(likeCount, event.user?.nickname ?? "观众");
    vitalityManager.recordInteraction("like", likeCount);
    dispatchBehaviorEvent({
      kind: "like",
      likeCount,
      eventId: event.id,
      userName: event.user?.nickname,
      userId: event.user?.id,
    });
  } else if (event.type === "chat" && event.content) {
    void pushDanmaku(event.user?.nickname ?? "观众", event.content);
    void emitTauri("avatar-mood-boost", { energy: 0.04, valence: 0.03 });
    goalBarManager.recordChat(event.user?.nickname ?? "观众");
    pollBattleManager.recordChat(event.user?.id ?? event.user?.nickname ?? "anon", event.content);
    vitalityManager.recordInteraction("chat", 1);
    const queuedDance = danceQueueManager.tryEnqueueFromChat(
      event.content,
      event.user?.nickname ?? "观众",
    );
    if (queuedDance) {
      void pushSubtitle(
        `💃 ${queuedDance.requestedBy} 点舞《${queuedDance.danceName}》已加入舞台队列！`,
        "ai",
      );
    }
    dispatchBehaviorEvent({
      kind: "keyword",
      text: event.content,
      eventId: event.id,
      userName: event.user?.nickname,
      userId: event.user?.id,
    });
  } else if (event.type === "member") {
    const known = event.user?.id
      ? audienceRows.value.find((row) => row.userId === event.user?.id)
      : undefined;
    if (known && known.streak >= 2) {
      vipSpotlightManager.recordMember({
        nickname: event.user?.nickname || known.nickname,
        streak: known.streak,
        title: known.title,
      });
    }
    dispatchBehaviorEvent({
      kind: "enter",
      eventId: event.id,
      userName: event.user?.nickname,
      userId: event.user?.id,
    });
  } else if (event.type === "follow") {
    void emitTauri("avatar-mood-boost", { energy: 0.14, valence: 0.16 });
    vitalityManager.recordInteraction("follow", 1);
    triggerPreReaction({
      kind: "follow",
      userId: event.user?.id,
      userName: event.user?.nickname,
    });
    dispatchBehaviorEvent({
      kind: "follow",
      eventId: event.id,
      userName: event.user?.nickname,
      userId: event.user?.id,
    });
  } else if (event.type === "share") {
    goalBarManager.recordChat(event.user?.nickname ?? "分享观众");
    vitalityManager.recordInteraction("follow", 1);
    void pushSubtitle(`📤 感谢 ${event.user?.nickname ?? "朋友"} 分享直播间！`, "ai");
  } else if (event.type === "gift_combo" && event.combo) {
    goalBarManager.recordGift(event.combo.repeatCount, event.combo.diamondValue, event.user?.nickname ?? "老板");
    vitalityManager.recordInteraction("gift", Math.max(1, event.combo.repeatCount));
    triggerPreReaction({
      kind: "gift",
      giftName: event.combo.name,
      count: event.combo.repeatCount,
      diamondCount: event.combo.diamondValue,
      userId: event.user?.id,
      userName: event.user?.nickname,
    });
  } else if (event.type === "subscribe" && event.subscribe) {
    goalBarManager.recordGift(1, 200, event.user?.nickname ?? "新舰长");
    vipSpotlightManager.recordGift({
      userId: event.user?.id,
      nickname: event.user?.nickname,
      avatar: event.user?.avatar,
      giftName: event.subscribe.label || "会员订阅",
      count: 1,
      diamonds: 200,
    });
    vitalityManager.recordInteraction("gift", 5);
    void pluginContext.flameBurst({ preset: "gold", intensity: 1.75, sharpness: 0.9, durationMs: 8000 });
    void pluginContext.burst("confetti", 3800, 1.4);
  }
  try {
    const result = await api.processAssistantEvent(event, tabId, simulated);
    tokenUsed.value = result.tokenUsed;
    replied.value += result.records.filter((record) => record.status === "queued").length;
    void refreshAudienceThrottled();
  } catch (error) {
  }
}

/** 观众列表刷新限流：事件洪泛时不允许每个事件都跑一次 IPC */
async function refreshAudienceThrottled(): Promise<void> {
  const now = Date.now();
  if (now - lastAudienceRefresh < 3000) return;
  lastAudienceRefresh = now;
  try {
    await loadAudience();
  } catch {
    // 观众列表刷新失败不阻塞事件流
  }
}

function mergeFrames(frames: DecodedFrame[]): DecodedFrame {
  const latest = frames[frames.length - 1];
  return {
    ...latest,
    events: frames.flatMap((frame) => frame.events),
    unknown: frames.flatMap((frame) => frame.unknown),
  };
}

/** 帧消费主循环：把积压帧合并成批次串行处理；单帧异常不会终止整个管道 */
async function drainFrames(): Promise<void> {
  frameDrainRunning = true;
  try {
    while (pendingFrames.length) {
      let batch = pendingFrames;
      pendingFrames = [];
      if (batch.length > FRAME_BACKLOG_LIMIT) {
        const dropped = batch.length - 2;
        batch = batch.slice(-2);
      }
      try {
        // 看门狗：后端偶尔会很慢（点歌搜索等），串行等待会把后续弹幕全部堵住，
        // 超时后先放行下一批，超时的那次结果回来仍会正常落库。
        let watchdog = 0;
        const guard = new Promise<void>((resolve) => {
          watchdog = window.setTimeout(() => {
            resolve();
          }, 20_000);
        });
        try {
          await Promise.race([processFrame(mergeFrames(batch)), guard]);
        } finally {
          window.clearTimeout(watchdog);
        }
      } catch (error) {
      }
    }
  } finally {
    frameDrainRunning = false;
  }
}

async function processFrame(frame: DecodedFrame): Promise<void> {
  pageTitle.value = frame.title;
  if (frame.tabId > 0) {
    currentTabId.value = frame.tabId;
  }
  // 任何帧（含抖音心跳帧）都说明弹幕 socket 还活着；只在有事件时刷新会让安静直播间
  // 15 秒无弹幕就误报「未连接」，状态来回跳动
  lastFrameAt.value = Date.now();
  // 超过 20 秒的过期事件直接丢弃：后端反正也会按过期拒绝，没必要再花 IPC 往返
  const fresh = frame.events.filter((event) => event.ts > 0 && Date.now() - event.ts <= 20_000);
  if (!fresh.length) return;
  // 整帧一次性插入，只触发一次响应式更新（逐条 unshift 在洪泛时会把界面刷死；不原地 reverse 以免影响后续时间顺序）
  const newestFirst = [...fresh].reverse();
  events.value = [...newestFirst, ...events.value].slice(0, 200);
  const statsEvent = newestFirst.find((event) => event.stats);
  if (statsEvent?.stats) {
    online.value = statsEvent.stats.online || online.value;
    cumulative.value = statsEvent.stats.cumulative || cumulative.value;
  }
  if (fresh.some((event) => event.controlStatus === 0)) {
  }
  for (const event of fresh) {
    await processEvent(event, frame.tabId);
  }
}

function simulate(type: AssistantEvent["type"]): void {
  const event: AssistantEvent = {
    id: uid("simulated"),
    type,
    method: "LocalSimulation",
    ts: Date.now(),
    roomId: "local",
    user: { id: "local-user", nickname: "测试观众" },
    content: type === "chat" ? "你好，主播" : null,
    canReply: true,
    gift: type === "gift" ? { id: "local", name: "小心心", count: 1, completed: true, diamondCount: 0 } : null,
    member: type === "member" ? { count: 1, actionDescription: "进入直播间" } : null,
    like: type === "like" ? { count: 10, total: 10 } : null,
    stats: null,
    controlStatus: null,
  };
  events.value = [event, ...events.value].slice(0, 200);
  void processEvent(event, currentTabId.value, true);
}

function exportEvents(): void {
  const csv = toCsv(filteredEvents.value, [
    { label: "时间", get: (event: AssistantEvent) => new Date(event.ts).toLocaleString("zh-CN") },
    { label: "类型", get: (event: AssistantEvent) => event.type },
    { label: "昵称", get: (event: AssistantEvent) => event.user?.nickname || "" },
    { label: "内容", get: (event: AssistantEvent) => eventText(event) },
  ]);
  downloadText(`live-agent-events-${Date.now()}.csv`, `\ufeff${csv}`, "text/csv;charset=utf-8");
}

async function requestSong(mode?: "listen" | "sing"): Promise<void> {
  const localPath = songTestMode.value === "sing" ? songLocalPath.value : "";
  if (!localPath.trim() && !songQuery.value.trim()) return;
  songBusy.value = true;
  try {
    songState.value = await api.requestSong(
      songQuery.value,
      "local-host",
      "主播测试",
      mode,
      localPath.trim() || undefined,
    );
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    songBusy.value = false;
  }
}

async function loadPlaylist() {
  playlistBusy.value = true;
  try {
    playlistCount.value = await api.loadSongPlaylist(config.songPlaylistId);
    ElMessage.success(`已读取 ${playlistCount.value} 首歌`);
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    playlistBusy.value = false;
  }
}

async function togglePlaylistPlayback(): Promise<void> {
  try {
    if (playlistPlaying.value) {
      await api.stopSongPlaylist();
      playlistPlaying.value = false;
      ElMessage.info("已暂停歌单播放");
      return;
    }
    if (playlistCount.value === 0) {
      ElMessage.warning("先读取歌单");
      return;
    }
    await api.playSongPlaylist();
    playlistPlaying.value = true;
    ElMessage.success("开始播放歌单");
  } catch (error) {
    ElMessage.error(`歌单播放失败：${String(error)}`);
  }
}

async function skipSong(expectedId?: string): Promise<void> {
  try {
    songState.value = await api.skipSong(expectedId);
    const current = songState.value.current;
    const isStaleNoOp = Boolean(
      expectedId && current && current.songmid !== expectedId && current.id !== expectedId,
    );
    if (
      singPlaying.value &&
      !isStaleNoOp &&
      (!current || (!singBackgroundMode && current.playMode !== "sing"))
    ) {
      await stopSingPlayback();
    }
  } catch (error) {
    ElMessage.error(String(error));
  }
}

/** Live2D 演唱：sing 模式下应用内播放（真实音频能量驱动口型），唱歌期间 TTS 挂起 */
interface SingSongPayload {
  songmid: string;
  title: string;
  artist: string;
  requestedBy: string;
  /** listen / sing，未传时默认按是否 raw 判断 */
  playMode?: string;
  /** true = 仅播原唱（player 模式拉起 QQ 音乐失败时的回退或应用内背景音乐） */
  raw?: boolean;
  reason?: string;
  /** 本地音源路径；时长由音频自然结束驱动 */
  localPath?: string;
  highlightStartMs?: number;
  highlightDurationMs?: number;
}
const singPlaying = ref(false);
const singPreparing = ref(false);
const singStatus = ref("");
let singAudio: HTMLAudioElement | null = null;
let singAudioCtx: AudioContext | null = null;
let singSourceNode: MediaElementAudioSourceNode | null = null;
let singAnalyser: AnalyserNode | null = null;
let singGainNode: GainNode | null = null;
let singBgmVolumeUnsub: (() => void) | null = null;
let singBackgroundMode = false;
let singRaf = 0;
let singHighlightTimer = 0;
let singSpectrum: Uint8Array<ArrayBuffer> | null = null;
let singGeneration = 0;
let singAbort: (() => void) | null = null;

async function stopSingPlayback(): Promise<void> {
  singGeneration += 1;
  window.clearTimeout(singHighlightTimer);
  singHighlightTimer = 0;
  window.cancelAnimationFrame(singRaf);
  singRaf = 0;
  singAbort?.();
  singAbort = null;
  singBgmVolumeUnsub?.();
  singBgmVolumeUnsub = null;
  if (singAudio) {
    singAudio.onended = null;
    singAudio.onerror = null;
    singAudio.pause();
    singAudio = null;
  }
  try {
    singSourceNode?.disconnect();
    singAnalyser?.disconnect();
    singGainNode?.disconnect();
  } catch {
    // 已断开的节点重复 disconnect 会抛错，忽略
  }
  singSourceNode = null;
  singAnalyser = null;
  singGainNode = null;
  singPreparing.value = false;
  const wasBackground = singBackgroundMode;
  singBackgroundMode = false;
  audioBeatEngine.setInAppSongActive(false);
  if (singPlaying.value) {
    singPlaying.value = false;
    singStatus.value = "";
    if (!wasBackground) {
      void emitTauri("avatar-sing-mouth", 0);
      speechQueue.setPaused(false);
      // 演唱结束：解除后端输出阻塞，回复队列恢复调度
      void api.setInteractionOutputBlocked(false, "singing");
    }
    audioBeatEngine.clearBeat();
  }
}

/** 每帧从频谱低频段取音频能量（唱歌驱动口型 + 律动引擎；点歌台背景音乐只驱动律动） */
function pumpSingMouth(generation: number): void {
  if (generation !== singGeneration || !singAnalyser) return;
  singRaf = window.requestAnimationFrame(() => pumpSingMouth(generation));
  if (!singSpectrum || singSpectrum.length !== singAnalyser.frequencyBinCount) {
    singSpectrum = new Uint8Array(singAnalyser.frequencyBinCount);
  }
  singAnalyser.getByteFrequencyData(singSpectrum);
  if (singAudioCtx) {
    audioBeatEngine.sampleAnalyser(singAnalyser, singAudioCtx.sampleRate, performance.now());
  }
  if (singBackgroundMode) return;
  const end = Math.max(8, Math.floor(singSpectrum.length * 0.25));
  let sum = 0;
  for (let index = 2; index < end; index += 1) sum += singSpectrum[index];
  const value = Math.min(1, (sum / ((end - 2) * 255)) * 1.6);
  void emitTauri("avatar-sing-mouth", value);
}

async function playSingSong(payload: SingSongPayload): Promise<void> {
  await stopSingPlayback();
  const generation = singGeneration;
  const isBackgroundListen = Boolean(payload.raw || payload.playMode === "listen");
  singBackgroundMode = isBackgroundListen;
  singPlaying.value = true;
  singPreparing.value = true;
  singStatus.value = isBackgroundListen ? "准备点歌台背景音乐…" : "准备演唱音频…";
  audioBeatEngine.setInAppSongActive(true, payload.title);
  if (!isBackgroundListen) {
    speechQueue.setPaused(true);
    // 演唱期间阻塞统一队列的 TTS/表演输出（新任务保持 Ready，不进入 Speaking）
    void api.setInteractionOutputBlocked(true, "singing");
  }
  try {
    const prepared = await api.prepareSingAudio(payload.songmid, payload.raw);
    if (generation !== singGeneration) return;
    const audio = new Audio(`${bridge.value.address}/sing/${encodeURIComponent(prepared.file)}`);
    audio.crossOrigin = "anonymous";
    singAudio = audio;
    singAudioCtx ??= new AudioContext();
    await singAudioCtx.resume();
    singSourceNode = singAudioCtx.createMediaElementSource(audio);
    singAnalyser = singAudioCtx.createAnalyser();
    singAnalyser.fftSize = 512;
    singAnalyser.smoothingTimeConstant = 0.55;
    singGainNode = singAudioCtx.createGain();
    singGainNode.gain.value = isBackgroundListen ? audioBeatEngine.getBgmState().volume : 1;
    if (isBackgroundListen) {
      singBgmVolumeUnsub = audioBeatEngine.onBgmState((st) => {
        if (singGainNode) singGainNode.gain.value = st.volume;
      });
    }
    singSourceNode.connect(singAnalyser);
    singAnalyser.connect(singGainNode);
    singGainNode.connect(singAudioCtx.destination);
    singPreparing.value = false;
    singStatus.value = prepared.converted
      ? "AI 音色演唱中"
      : isBackgroundListen
        ? "点歌台背景音乐播放中"
        : "原唱播放中（未配置演唱引擎）";
    let endedNaturally = false;
    const done = new Promise<void>((resolve, reject) => {
      singAbort = () => resolve();
      audio.onended = () => {
        endedNaturally = true;
        resolve();
      };
      audio.onerror = () => reject(new Error("音频加载或解码失败"));
    });
    if ((payload.highlightStartMs ?? 0) > 0) {
      audio.addEventListener(
        "loadedmetadata",
        () => {
          const targetSec = (payload.highlightStartMs ?? 0) / 1000;
          if (Number.isFinite(audio.duration) && targetSec < audio.duration - 2) {
            audio.currentTime = targetSec;
          }
        },
        { once: true },
      );
    }
    if ((payload.highlightDurationMs ?? 0) >= 8000) {
      singHighlightTimer = window.setTimeout(() => {
        if (generation === singGeneration) {
          endedNaturally = true;
          singAbort?.();
        }
      }, payload.highlightDurationMs);
    }
    pumpSingMouth(generation);
    await audio.play();
    void api.markSongStarted().catch(() => undefined);
    await done;
    // 当前歌曲自然播完后立即推进队列或切回原有歌单；
    // 带上刚播完的歌曲标识：若后端 tick 已先行切歌，本次切歌自动作废，避免连跳两首
    if (endedNaturally && generation === singGeneration) {
      await stopSingPlayback();
      await skipSong(payload.songmid);
    }
  } catch (error) {
    if (generation === singGeneration) {
      const detail = String(error);
      singStatus.value = "演唱音频准备失败";
      ElMessage.error(`无法演唱《${payload.title}》：${detail}`);
      // 提示真实原因后再切下一首，避免队列卡死或按钮看似无效。
      void skipSong(payload.songmid);
    }
  } finally {
    if (generation === singGeneration) await stopSingPlayback();
  }
}

async function runAssistantTick(): Promise<void> {
  try {
    const [result, songs, playlistOn] = await Promise.all([
      api.tickAssistant(online.value, currentTabId.value),
      api.songSnapshot(),
      api.songPlaylistPlaying().catch(() => playlistPlaying.value),
    ]);
    songState.value = songs;
    playlistPlaying.value = playlistOn;
    tokenUsed.value = result.tokenUsed;
    replied.value += result.records.filter((record) => record.status === "queued").length;
  } catch (error) {
  }
}

const ruleDialog = ref(false);
const ruleForm = ref<AssistantRule>(defaultRule());
const patternsText = ref("");
const giftNamesText = ref("");

function editRule(rule?: AssistantRule): void {
  ruleForm.value = rule ? { ...rule } : defaultRule();
  patternsText.value = ruleForm.value.patterns.join("\n");
  giftNamesText.value = ruleForm.value.giftNames.join("\n");
  ruleDialog.value = true;
}

function saveRule(): void {
  const rule: AssistantRule = {
    ...ruleForm.value,
    patterns: splitLines(patternsText.value),
    giftNames: splitLines(giftNamesText.value),
  };
  if (!rule.name.trim()) {
    ElMessage.warning("请填写场景名称");
    return;
  }
  const index = config.rules.findIndex((item) => item.id === rule.id);
  if (index >= 0) config.rules[index] = rule;
  else config.rules.push(rule);
  ruleDialog.value = false;
  saveConfig();
}

async function removeRule(rule: AssistantRule): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除“${rule.name}”吗？`, "删除场景", { type: "warning" });
  } catch {
    return;
  }
  config.rules = config.rules.filter((item) => item.id !== rule.id);
}

function moveRule(index: number, offset: number): void {
  const target = index + offset;
  if (target < 0 || target >= config.rules.length) return;
  const [rule] = config.rules.splice(index, 1);
  config.rules.splice(target, 0, rule);
}

function exportConfig(): void {
  downloadText(`live-agent-assistant-${Date.now()}.json`, JSON.stringify(config, null, 2));
}

function onAppSettingsChanged(event: Event): void {
  const detail = (event as CustomEvent<AppSettings>).detail;
  if (detail?.ttsProvider) ttsProvider.value = detail.ttsProvider;
}
registerConfigFlusher(flushConfigSave);

watch(config, saveConfig, { deep: true });
watch([connected, bound, online, tokenUsed, replied, directState], () => {
  emit("status", {
    // 直连模式以直连客户端状态为准
    connected: isDirect.value ? directState.value === "connected" : connected.value,
    bound: bound.value,
    online: online.value,
    tokens: tokenUsed.value,
    replied: replied.value,
  });
});

onMounted(async () => {
  void api.songPlaylistLen().then((count) => { playlistCount.value = count; }).catch(() => undefined);
    void api.songPlaylistPlaying().then((on) => { playlistPlaying.value = on; }).catch(() => undefined);
  void loadLive2dState();
  void initPerformanceAckLoop();
  try {
    const savedDir = localStorage.getItem(LOCAL_DIR_KEY);
    if (savedDir) void useLocalSingDir(savedDir);
  } catch {
    /* 忽略 */
  }
  try {
    const [saved, bridgeInfo, savedSongs, danmakuStatus, remotePlatformStatus] = await Promise.all([
      api.getAssistantConfig(),
      api.getBridgeInfo(),
      api.songSnapshot(),
      api.getDanmakuStatus().catch(() => null),
      api.getPlatformStatus().catch(() => null),
    ]);
    bridge.value = bridgeInfo;
    songState.value = savedSongs;
    if (remotePlatformStatus) {
      platformStatus.value = remotePlatformStatus;
      if (remotePlatformStatus.state !== "disconnected") {
        selectedPlatform.value = remotePlatformStatus.platform;
      }
    }
    if (danmakuStatus) {
      if (
        danmakuStatus.state === "connecting" ||
        danmakuStatus.state === "connected" ||
        danmakuStatus.state === "disconnected"
      ) {
        directState.value = danmakuStatus.state;
      }
      directDetail.value = danmakuStatus.detail || "";
    }
    void loadAudience();
    Object.assign(config, createDefaultAssistantConfig(), saved as AssistantConfig);
    ready.value = true;
    unlistenFrame = await listen<DecodedFrame>("assistant-events", (event) => {
      pendingFrames.push(event.payload);
      if (!frameDrainRunning) void drainFrames();
    });
    unlistenPage = await listen<PageEnvelope>("assistant-page", (event) => {
      pageTitle.value = event.payload.title;
      pageHasInput.value = event.payload.hasInput;
      currentTabId.value = event.payload.tabId;
      lastPageAt.value = Date.now();
      pageWsOpen.value = Boolean(event.payload.wsOpen);
    });
    unlistenResult = await listen<ReplyResult>("assistant-reply-result", (event) => {
    });
    // 统一回复队列的 TTS：{taskId, text, voice}（voice 为陪伴风格独立音色，空跟随全局）
    unlistenTts = await listen<{ taskId: string; text: string; voice?: string }>("assistant-tts", (event) => {
      speechQueue.enqueue({ taskId: event.payload.taskId, text: event.payload.text, voice: event.payload.voice || undefined });
    });
    // 字幕：收到即回执（ack 表示展示链路已接收）；若同任务正在合成 TTS，则暂存到真实开播瞬间再推屏，保证音画字幕严格同步
    unlistenSubtitle = await listen<{
      taskId: string;
      text: string;
      translation?: string | null;
      source: string;
      waitForTts?: boolean;
    }>("assistant-subtitle", (event) => {
      const tag = ["chat", "gift", "member", "follow", "like", "level_up", "warmup"].includes(
        event.payload.source,
      )
        ? "ai"
        : "tts";
      subtitleSync.onSubtitle({
        taskId: event.payload.taskId,
        text: event.payload.text,
        tag,
        translation: event.payload.translation ?? undefined,
        waitForTts: event.payload.waitForTts,
      });
      void api.ackReplyOutput(event.payload.taskId, "subtitle", "ok");
    });
    unlistenMinigameWin = await listen<{ nickname: string; answer: string; points: number }>(
      "minigame-win",
      (event) => {
        void pluginContext.playSfx("cheer", { volume: 0.85 });
        void pluginContext.burst("confetti", 3200, 1.3);
        if (event.payload?.nickname) {
          void pushSubtitle(`🎉 ${event.payload.nickname} 猜中【${event.payload.answer}】+${event.payload.points} 积分！`, "ai");
        }
      },
    );
    // Live2D 表演：只消费队列分发事件（回执 started/ended/skipped 由 link.ts 按 taskId 发出）
    unlistenPerformance = await listen<AssistantPerformancePayload>(
      "assistant-performance",
      (event) => {
        void handleAssistantPerformance(event.payload);
      },
    );
    // 停止当前输出：停 TTS 播放（未播条目按失败回执，队列继续后续任务）
    unlistenOutputStop = await listen("assistant-output-stop", () => {
      speechQueue.stop();
      subtitleSync.clearAll();
    });
    // 视频替身热舞期间暂停 TTS 队列，避免热舞伴奏与 AI 说话声音冲突；舞毕自动恢复
    unlistenDancePlaySpeech = await listen("avatar-dance-play", () => {
      speechQueue.setPaused(true);
    });
    unlistenDanceEndSpeech = await listen("avatar-dance-ended", () => {
      if (!(singPlaying.value && !singBackgroundMode)) speechQueue.setPaused(false);
    });
    unlistenDanceStopSpeech = await listen("avatar-dance-stop", () => {
      if (!(singPlaying.value && !singBackgroundMode)) speechQueue.setPaused(false);
    });
    unlistenRoom = await listen<{ roomId: string }>("assistant-room-detected", (event) => {
      const roomId = event.payload?.roomId;
      if (!roomId) return;
      // 保留用户绑定的固定短号，仅记录当前场次真实房间号，避免下次重开播失效
      detectedRoomId.value = roomId;
      bindGraceUntil.value = Date.now() + 15000;
      ElMessage.success(`已自动匹配当前场次房间号：${roomId}`);
    });
    unlistenBound = await listen<{ roomUrl: string; roomId?: string }>("assistant-room-bound", (event) => {
      const roomUrl = event.payload?.roomUrl;
      if (!roomUrl) return;
      // 扩展「链接直播间」：桥接已更新绑定并持久化，这里同步绑定框（保留短号，仅记录场次号）
      config.roomUrl = roomUrl;
      detectedRoomId.value = event.payload?.roomId || "";
      bindGraceUntil.value = Date.now() + 15000;
      ElMessage.success(`已从扩展链接直播间：${roomUrl}`);
    });
    unlistenDanmaku = await listen<{ state: string; detail: string }>(
      "assistant-danmaku-status",
      (event) => {
        const state = event.payload?.state;
        if (state === "connecting" || state === "connected" || state === "disconnected") {
          directState.value = state;
        }
        directDetail.value = event.payload?.detail || "";
      },
    );
    unlistenSing = await listen<SingSongPayload>("assistant-sing-song", (event) => {
      void playSingSong(event.payload);
    });
    unlistenSongUpdated = await listen<SongSnapshot>("assistant-song-updated", (event) => {
      if (event.payload) {
        songState.value = event.payload;
        void pluginContext.playSfx("ding", { volume: 0.45 });
      }
    });
    clockTimer = window.setInterval(() => { clock.value = Date.now(); }, 2000);
    warmupTimer = window.setInterval(() => { void runAssistantTick(); }, 1000);
    void loadNewsSnapshot();
    api.getSettings().then((appSettings) => { ttsProvider.value = appSettings.ttsProvider; }).catch(() => undefined);
    window.addEventListener("app-settings-changed", onAppSettingsChanged);
    unlistenNews = await listen("news-collector-changed", () => {
      void loadNewsSnapshot();
    });
  } catch (error) {
  }
});

onBeforeUnmount(() => {
  registerConfigFlusher(null);
  window.removeEventListener("app-settings-changed", onAppSettingsChanged);
  clearTimeout(saveTimer);
  window.clearTimeout(giftFlushTimer);
  window.clearTimeout(audienceSearchTimer);
  clearInterval(clockTimer);
  clearInterval(warmupTimer);
  speechQueue.stop();
  subtitleSync.clearAll();
  void stopSingPlayback();
  unlistenFrame?.();
  unlistenPage?.();
  unlistenResult?.();
  unlistenTts?.();
  unlistenSubtitle?.();
  unlistenPerformance?.();
  unlistenOutputStop?.();
  unlistenRoom?.();
  unlistenBound?.();
  unlistenSing?.();
  unlistenSongUpdated?.();
  unlistenDanmaku?.();
  unlistenNews?.();
  unlistenMinigameWin?.();
  unlistenDancePlaySpeech?.();
  unlistenDanceEndSpeech?.();
  unlistenDanceStopSpeech?.();
});
</script>

<template>
  <div class="assistant-shell">
    <div class="assistant-section-tabs"><div class="assistant-section-pills"><button v-for="item in sections" :key="item.id" type="button" :class="{ active: section === item.id }" @click="section = item.id">{{ item.label }}</button></div><span>{{ activeRules }} 个场景启用</span></div>

    <template v-if="section === 'live'">
      <div class="assistant-stats"><div><span>在线观众</span><strong>{{ fmtNumber(online) }}</strong></div><div><span>累计观看</span><strong>{{ fmtNumber(cumulative) }}</strong></div><div><span>收到事件</span><strong>{{ events.length }}</strong></div><div><span>已回复</span><strong>{{ replied }}</strong></div></div>
      <div class="assistant-live-grid">
        <section class="panel assistant-events-panel">
          <div class="panel-header"><div><h2 class="panel-title">实时弹幕流</h2><p class="panel-subtitle">只处理绑定的我的直播间，超过 20 秒的旧消息不会自动回复</p></div><div class="stream-controls"><el-switch v-model="config.readAllChat" active-text="弹幕播报" /><el-select v-model="config.readRatePerMin" size="small" style="width: 136px" :disabled="!config.readAllChat"><el-option :value="0" label="播报不限速" /><el-option :value="10" label="每分钟最多 10 条" /><el-option :value="20" label="每分钟最多 20 条" /><el-option :value="30" label="每分钟最多 30 条" /><el-option :value="60" label="每分钟最多 60 条" /></el-select><el-select v-model="eventFilter" size="small" style="width: 112px"><el-option value="all" label="全部事件" /><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /></el-select><el-button size="small" @click="exportEvents">导出 CSV</el-button></div></div>
          <div v-if="filteredEvents.length" class="assistant-event-list"><div v-for="event in filteredEvents" :key="event.id" class="assistant-event" :class="`type-${event.type}`"><span class="event-time">{{ fmtClock(event.ts) }}</span><div class="event-avatar">{{ event.user?.nickname?.slice(0, 1) || "间" }}</div><div><div class="event-user"><strong>{{ event.user?.nickname || "直播间" }}</strong><span>{{ event.type }}</span></div><p>{{ eventText(event) }}</p></div></div></div>
          <div v-else class="assistant-empty"><strong>还没有直播事件</strong><p>完成右侧连接步骤，或使用演练按钮验证场景</p></div>
        </section>
        <aside class="assistant-side">
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">连接我的直播间</h2><p class="panel-subtitle">主播模式隔离，避免误操作其他房间</p></div></div><div class="panel-body"><div class="form-block"><label class="form-label">直播平台（多平台统一适配）</label><el-radio-group v-model="selectedPlatform" size="small"><el-radio-button value="douyin">抖音</el-radio-button><el-radio-button value="tiktok">TikTok</el-radio-button><el-radio-button value="bilibili">B站</el-radio-button><el-radio-button value="xiaohongshu">小红书</el-radio-button></el-radio-group></div><template v-if="selectedPlatform !== 'douyin'"><label class="form-label">{{ selectedPlatform === 'tiktok' ? 'TikTok @主播或直播间链接' : selectedPlatform === 'bilibili' ? 'B站房间号 / live.bilibili.com 链接' : '小红书直播链接 / ID' }}</label><div class="room-input"><el-input v-model="platformRoomInput" placeholder="输入对应平台房间号或 URL" /><el-button type="primary" @click="connectPlatform">连接</el-button><el-button v-if="platformStatus.state !== 'disconnected'" @click="disconnectPlatform">断开</el-button></div><p class="field-help">{{ platformStatus.detail || '切换至该平台后，可直连 B站 WS 或通过扩展同步 TikTok / 小红书事件。' }}</p></template><template v-else><div class="form-block"><label class="form-label">弹幕获取方式</label><el-radio-group v-model="config.danmakuSource"><el-radio-button value="direct">直连模式（推荐）</el-radio-button><el-radio-button value="extension">浏览器插件</el-radio-button></el-radio-group><p class="field-help">直连模式：无需登录或打开浏览器即可实时接收弹幕/礼物/进场/点赞/关注与在线人数，未开播时自动等待；如需公屏自动回复或使用浏览器账号会话，请同时在浏览器打开直播间并启用扩展。</p></div><label class="form-label">我的直播间链接或房间号</label><div class="room-input"><el-input v-model="config.roomUrl" placeholder="直播间地址或房间号，短号也可以" /><el-button type="primary" @click="bindRoom">绑定</el-button><el-button plain :disabled="!config.roomUrl.trim()" @click="openBoundRoom">打开直播间</el-button></div><div class="bind-status" :class="{ bound: !!config.roomUrl, online: isDirect ? directState === 'connected' : connected, connecting }"><span class="bind-dot" /><div class="bind-status-text"><strong>{{ bindStateLabel }}</strong><small>{{ bindStateHint }}</small></div></div><template v-if="isDirect"><p v-if="extensionOffline" class="field-help extension-offline-warning">💡 当前未检测到浏览器扩展在线：直连模式仍会正常接收弹幕与礼物并语音/舞台响应，仅「公屏自动发弹幕」需在浏览器打开直播间并加载扩展。</p><div class="bridge-info"><span>扩展备用配对</span><code>{{ bridge.address }}</code><el-button size="small" @click="copyBridge">复制地址与令牌</el-button></div></template><template v-else><div class="bridge-info"><span>扩展桥接</span><code>{{ bridge.address }}</code><el-button size="small" @click="copyBridge">复制地址与令牌</el-button></div><ol class="setup-steps"><li>在 Chrome/Edge 加载项目根目录的 <code>extension</code></li><li>点击扩展图标，粘贴地址和令牌并保存</li><li>登录主播账号，打开绑定的直播间并刷新</li></ol></template><div class="page-input-status" :class="{ ok: pageHasInput }">{{ pageHasInput ? "已检测到评论输入框，可执行页面发送" : "尚未检测到评论输入框（公屏回复需要浏览器里打开直播间）" }}</div></template></div></section>
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">快速模拟</h2><p class="panel-subtitle">仅用于本机场景、限流和 TTS 联调，禁止发送真实公屏</p></div></div><div class="panel-body"><div class="simulation-buttons"><el-button @click="simulate('chat')">模拟弹幕</el-button><el-button @click="simulate('gift')">模拟礼物</el-button><el-button @click="simulate('member')">模拟进场</el-button></div><p class="field-help">模拟事件永远不会发送到真实直播间公屏；完整互动连击测试推荐使用 Mock 服务。</p></div></section>
        </aside>
      </div>
    </template>

    <template v-if="section === 'interaction'">
      <div class="interaction-stack" :class="{ 'master-off': !config.interactionEnabled }">
        <div class="panel switch-bar">
          <div class="switch-bar-item switch-master">
            <span class="switch-bar-label">总开关</span>
            <el-switch v-model="config.interactionEnabled" />
          </div>
          <el-divider direction="vertical" class="switch-divider" />
          <div class="switch-bar-item"><span class="switch-bar-label">AI 语音</span><el-switch v-model="config.aiTtsEnabled" :disabled="!config.interactionEnabled" /></div>
          <div class="switch-bar-item"><span class="switch-bar-label">语义表演</span><el-switch v-model="config.aiPerformanceEnabled" :disabled="!config.interactionEnabled" /></div>
          <el-divider direction="vertical" class="switch-divider" />
          <div class="switch-bar-item"><span class="switch-bar-label">主动暖场</span><el-button text size="small" class="warmup-gear" :disabled="!config.interactionEnabled" title="暖场调度设置" @click="warmupSettingsDialog = true"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg></el-button><el-switch v-model="config.warmupEnabled" :disabled="!config.interactionEnabled" /></div>
          <div class="switch-bar-item"><span class="switch-bar-label">暖场语音</span><el-switch v-model="config.warmupTtsEnabled" :disabled="!config.interactionEnabled || !config.warmupEnabled" /></div>
          <el-divider direction="vertical" class="switch-divider" />
          <div class="switch-bar-item">
            <span class="switch-bar-label">公屏输出</span>
            <el-switch v-model="config.aiPublicScreenEnabled" :disabled="!config.interactionEnabled" />
          </div>
          <el-divider direction="vertical" class="switch-divider" />
          <div class="switch-bar-item">
            <span class="switch-bar-label">多语回复</span>
            <el-switch v-model="config.multilingualAutoReply" :disabled="!config.interactionEnabled" />
          </div>
          <div class="switch-bar-item">
            <span class="switch-bar-label">双语字幕</span>
            <el-switch v-model="config.bilingualSubtitle" :disabled="!config.interactionEnabled" />
          </div>
          <div class="switch-bar-item">
            <span class="switch-bar-label">暖场游戏</span>
            <el-switch v-model="config.warmupAutoMinigame" :disabled="!config.interactionEnabled" />
          </div>
        </div>

        <section class="panel persona-panel">
          <div class="panel-header">
            <div><h2 class="panel-title">人设设定</h2></div>
          </div>
          <div class="panel-body persona-body">
            <div class="persona-styles">
              <div
                v-for="style in companionStyles"
                :key="style.key"
                class="persona-style-card"
                :class="{ active: config.companionStyle === style.key }"
                @click="selectCompanionStyle(style.key)"
              >
                <strong>{{ style.label }}</strong>
                <small>{{ style.desc }}</small>
                <span v-if="config.companionStyle === style.key" class="style-check">使用中</span>
              </div>
            </div>
            <div class="persona-editor">
              <div class="persona-editor-head">
                <label class="form-label">{{ currentStyleLabel }} · 主播人设与回复边界</label>
                <el-button text size="small" type="primary" :disabled="!config.interactionEnabled" @click="resetPersonaPrompt">恢复默认</el-button>
              </div>
              <el-input
                v-model="personaDraft"
                type="textarea"
                :rows="6"
                resize="none"
                :placeholder="defaultPersonaPlaceholder"
                :disabled="!config.interactionEnabled"
              />
              <div class="persona-extras">
                <div class="persona-extra-item">
                  <label class="form-label">自定义补充 Prompt</label>
                  <el-input v-model="config.companionCustomPrompt" placeholder="例如：多用弹幕梗，语速轻快…" :disabled="!config.interactionEnabled" />
                </div>
                <div class="persona-extra-item">
                  <label class="form-label">观众称呼</label>
                  <el-input v-model="config.audienceAddress" placeholder="例如：家人们 / 宝子们（留空则不固定称呼）" :disabled="!config.interactionEnabled" />
                </div>
                <div class="persona-extra-item">
                  <label class="form-label">不主动聊（禁区）</label>
                  <el-input v-model="config.avoidTopics" placeholder="例如：政治、争议八卦（观众提到时委婉带过）" :disabled="!config.interactionEnabled" />
                </div>
                <div class="persona-extra-item">
                  <label class="form-label">开场白 / 口头禅</label>
                  <el-input :model-value="catchphraseDraft" type="textarea" :rows="3" placeholder="每行一条，例如：来了老弟 / 这波不亏（暖场开场可化用，口头禅自然穿插）" :disabled="!config.interactionEnabled" @update:model-value="onCatchphraseInput(String($event))" />
                </div>
                <div class="persona-extra-item">
                  <label class="form-label">回复字数（0 = 跟随全局）</label>
                  <el-input-number v-model="styleMaxChars" :min="0" :max="500" :step="5" style="width: 100%" :disabled="!config.interactionEnabled" />
                </div>
                <div class="persona-extra-item">
                  <label class="form-label">{{ ttsProvider === "breeze" ? "音色描述（Breeze，留空 = 跟随全局描述）" : "TTS 音色（跟随全局 = 用软件语音设置）" }}</label>
                  <el-input v-if="ttsProvider === 'breeze'" v-model="styleVoice" type="textarea" :rows="2" placeholder="例如：活泼甜美的少女音，语速轻快带笑" :disabled="!config.interactionEnabled" />
                  <el-select v-else v-model="styleVoice" clearable placeholder="跟随全局" style="width: 100%" :disabled="!config.interactionEnabled">
                    <el-option v-for="voice in VOICES" :key="voice.value" :value="voice.value" :label="voice.label" />
                  </el-select>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="panel scene-panel">
          <div class="panel-header"><div><h2 class="panel-title">场景设定</h2></div><div class="panel-heading-actions"><el-button type="primary" size="small" :loading="refreshingIds.size > 0" @click="refreshAllNews">全部刷新资讯</el-button></div></div><div class="panel-body"><div class="form-block"><label class="form-label">直播场景描述</label><el-input v-model="config.liveScenario" placeholder="例如：深夜电台唱歌聊天、王者荣耀上分、美妆带货" /></div><div class="form-block"><label class="form-label">直播话题预设</label><div class="topic-toolbar"><el-button size="small" @click="addNewsTopic">新建话题</el-button><el-button size="small" @click="newsSettingsDialog = true">收集设置</el-button></div><div class="topic-list"><div v-for="topic in config.newsCollector.topics" :key="topic.id" class="topic-item"><div class="topic-item-row"><el-switch v-model="topic.enabled" /><el-input v-if="topic.kind !== 'builtin'" v-model="topic.name" :placeholder="topic.kind === 'text' ? '自定义话题' : '主题名称，如：英雄联盟电竞赛事'" class="topic-name" /><span v-else class="topic-name topic-name-text">{{ topic.name }}</span><el-input v-if="topic.kind !== 'builtin'" :model-value="topicKeywords(topic)" placeholder="弹幕命中关键词，逗号分隔" class="topic-keywords" @update:model-value="setTopicKeywords(topic, String($event))" @blur="commitTopicKeywords(topic)" /><span v-else class="topic-kind">本地</span><el-input-number v-model="topic.weight" :min="0" :max="100" size="small" :disabled="!topic.enabled" /><el-button v-if="topic.kind === 'news'" size="small" :loading="isRefreshing(topic.id)" @click="refreshNewsTopic(topic.id)">刷新</el-button><el-button v-if="topic.kind !== 'builtin'" size="small" text type="danger" @click="removeNewsTopic(topic.id)">删除</el-button></div><div v-if="topic.kind === 'news'" class="news-topic-status"><template v-if="newsById.get(topic.id)?.status.running">收集中…</template><template v-else-if="newsById.get(topic.id)?.status.lastError"><span class="news-topic-error">上次失败：{{ newsById.get(topic.id)?.status.lastError }}</span></template><template v-else-if="newsById.get(topic.id)?.status.lastOkAt">上次成功 {{ fmtNewsTime(newsById.get(topic.id)?.status.lastOkAt ?? 0) }} · {{ newsById.get(topic.id)?.entries.length ?? 0 }} 条可用</template><template v-else>尚未收集</template></div><div v-if="topic.kind === 'news'" v-for="entry in (newsById.get(topic.id)?.entries ?? [])" :key="entry.id" class="news-entry"><div class="news-entry-head"><strong>{{ entry.title }}</strong><small>{{ entry.source }} · 收集于 {{ fmtNewsTime(entry.fetchedAt) }}</small><el-button text type="danger" size="small" @click="removeNewsEntry(topic.id, entry.id)">删除</el-button></div><p>{{ entry.summary }}</p></div></div></div></div></div></section>

        <section class="panel scene-panel">
          <div class="panel-header"><div><h2 class="panel-title">AI 互动预设</h2></div><div class="panel-heading-actions"><el-button type="primary" @click="editRule()">新建场景</el-button></div></div><div class="assistant-rule-list"><div v-for="(rule, index) in config.rules" :key="rule.id" class="assistant-rule"><el-switch v-model="rule.enabled" :disabled="!config.interactionEnabled" /><div class="rule-main"><strong>{{ rule.name }}</strong><small v-if="rule.aiPrompt">AI 要求：{{ rule.aiPrompt }}</small></div><div class="rule-actions"><el-button text @click="moveRule(index, -1)">上移</el-button><el-button text @click="moveRule(index, 1)">下移</el-button><el-button text type="primary" @click="editRule(rule)">编辑</el-button><el-button text type="danger" @click="removeRule(rule)">删除</el-button></div></div></div></section>
      </div>
    </template>
    <ReplyQueuePanel v-if="section === 'queue'" />

    <Teleport to="#song-request-slot" defer>
      <div class="assistant-settings-grid">
        <Teleport to="#song-enable-slot" defer><span class="song-enable"><el-switch v-model="config.songEnabled" size="small" /><span>启用</span></span></Teleport>
        <section class="panel song-settings"><div class="panel-body"><h3 class="song-group-title">基础设置</h3><div class="settings-form">
          <label><span class="song-field-name">每首最少播放</span><span class="song-inline"><el-input-number v-model="config.songMinPlaySec" :min="10" :max="300" /><span class="song-unit">秒</span></span></label>
          <label><span class="song-field-name">完整播放</span><el-switch v-model="config.songFullPlay" /></label>
          <label><span class="song-field-name">曲源引擎</span><el-select v-model="config.musicProviderMode" size="small" style="width: 132px"><el-option value="qq" label="QQ 音乐(国内)" /><el-option value="local_safe" label="本地安全库(DMCA-Free)" /></el-select></label>
          <label><span class="song-field-name">副歌快唱(15-30s)</span><el-switch v-model="config.chorusHighlightEnabled" /></label>
        </div><div class="settings-form">
          <label><span class="song-field-name">点歌关键词</span><el-input v-model="config.songListenKeywords" placeholder="点歌,来一首" /></label>
          <label><span class="song-field-name">点唱关键词</span><el-input v-model="config.songSingKeywords" placeholder="唱一首,唱一下" /></label>
        </div><h3 class="song-group-title">QQ 音乐歌单</h3><div class="room-input song-playlist-row"><el-input v-model="config.songPlaylistId" placeholder="歌单分享链接或歌单 id" /><el-button :loading="playlistBusy" @click="loadPlaylist">读取歌单</el-button><el-button class="song-playlist-play" :type="playlistPlaying ? 'warning' : 'primary'" @click="togglePlaylistPlayback">{{ playlistPlaying ? "❚❚" : "▶" }}</el-button></div><h3 class="song-group-title">测试歌曲</h3><div class="room-input song-test-row"><el-radio-group v-model="songTestMode" size="small"><el-radio-button value="listen">测试点歌</el-radio-button><el-radio-button value="sing">测试唱歌</el-radio-button></el-radio-group><el-input v-model="songQuery" placeholder="歌名 / 歌手 歌名" /><el-button type="primary" :loading="songBusy" @click="requestSong(songTestMode)">开始测试</el-button></div><div v-if="songTestMode === 'sing'" class="song-local-row"><el-button size="small" @click="pickLocalSingDir">选择本地音源目录</el-button><span v-if="songLocalDirName" class="song-local-name" :title="songLocalDir">{{ songLocalDirName }}<template v-if="songLocalFiles.length">（{{ songLocalFiles.length }} 首）</template></span><span v-else class="song-local-hint">未选择时使用 QQ 音乐音源</span><el-button v-if="songLocalDir" text size="small" @click="refreshLocalSingFiles">刷新</el-button><el-button v-if="songLocalDir" text size="small" type="danger" @click="clearLocalSingDir">清除</el-button></div><div v-if="songTestMode === 'sing' && songLocalFiles.length" class="song-local-files"><button v-for="item in songLocalFiles" :key="item.path" type="button" class="song-local-chip" :class="{ active: item.path === songLocalPath }" :title="item.path" @click="selectLocalFile(item.path)">{{ item.name }}<span v-if="item.converted" class="chip-done" title="已有 AI 成品，将直接播放">✓</span></button></div></div></section>
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">正在播放与队列</h2><p class="panel-subtitle">{{ songState.queue.length }} 首等待 · 已播放 {{ Math.floor(songState.elapsedMs / 1000) }} 秒<span v-if="singPlaying"> · {{ singPreparing ? "准备演唱音频…" : singStatus }}</span></p></div><el-button :disabled="!songState.current" @click="skipSong(songState.current?.songmid)">下一首</el-button></div><div class="panel-body"><div v-if="songState.current" class="song-now"><img v-if="songState.current.cover" :src="songState.current.cover" alt="专辑封面" /><div><strong>{{ songState.current.title }}</strong><p>{{ songState.current.artist }}</p><span>点歌人：{{ songState.current.requestedBy || "主播测试" }}</span></div></div><div v-else class="assistant-empty compact">暂无正在播放的歌曲</div><div class="song-queue"><div v-for="(song,index) in songState.queue" :key="`${song.id}-${index}`"><span>{{ index + 1 }}</span><strong>{{ song.title }} · {{ song.artist }}</strong><small>{{ song.requestedBy }}</small></div></div></div></section>
      </div>
    </Teleport>

    <template v-if="section === 'audience'">
      <section class="panel audience-panel"><div class="panel-header"><div><h2 class="panel-title">观众亲密度与记忆</h2><p class="panel-subtitle">按抖音 ID 保存到 SQLite，跨场次保留；问“还记得我吗”可触发记忆回复</p></div><span class="soft-badge">共 {{ audienceTotal }} 人</span></div><div class="audience-toolbar"><div class="audience-batch"><el-button size="small" type="danger" plain :disabled="!audienceSelection.length" @click="removeAudienceRows(audienceSelection)">删除所选{{ audienceSelection.length ? `（${audienceSelection.length}）` : "" }}</el-button><el-button size="small" type="danger" plain :disabled="!audienceTotal" @click="clearAudienceData">清空全部</el-button></div><el-input v-model="audienceSearch" placeholder="搜索观众昵称" clearable class="audience-search" size="small"><template #prefix><span class="search-icon">⌕</span></template></el-input></div><el-table :data="audienceRows" class="audience-table" :height="audienceTableHeight" @sort-change="onAudienceSortChange" @selection-change="onAudienceSelectionChange"><el-table-column type="selection" width="38" /><el-table-column label="观众" min-width="150"><template #default="{ row }"><div class="audience-cell"><span class="event-avatar">{{ row.nickname.slice(0, 1) || "观" }}</span><strong class="audience-name">{{ row.nickname }}</strong></div></template></el-table-column><el-table-column label="等级" prop="level" width="130" sortable="custom"><template #default="{ row }"><span class="event-pill">Lv.{{ row.level }} {{ row.title }}</span></template></el-table-column><el-table-column prop="points" label="积分" width="100" sortable="custom" /><el-table-column label="连续到场" prop="streak" width="110" sortable="custom"><template #default="{ row }">{{ row.streak }} 天</template></el-table-column><el-table-column label="最近记忆" min-width="200"><template #default="{ row }">{{ row.memories[row.memories.length - 1] || "暂无互动记忆" }}</template></el-table-column><el-table-column width="60" align="center"><template #default="{ row }"><el-button text type="danger" size="small" @click="removeAudienceRows([row])">删除</el-button></template></el-table-column><template #empty><div class="assistant-empty compact">{{ audienceSearch ? "没有匹配的观众" : "暂无观众数据" }}</div></template></el-table><div class="audience-pagination"><el-pagination v-model:current-page="audiencePage" v-model:page-size="audiencePageSize" :total="audienceTotal" :page-sizes="[10, 25, 50]" layout="total, sizes, prev, pager, next" size="small" background /></div></section>
    </template>

    <template v-if="section === 'settings'">
      <div class="assistant-settings-grid"><section class="panel"><div class="panel-header"><div><h2 class="panel-title">发送风控</h2><p class="panel-subtitle">所有场景与 AI 回复共用，统一回复队列有容量与有效期控制</p></div></div><div class="panel-body"><div class="settings-form"><label>全局发送间隔<el-input-number v-model="config.replyCooldownMs" :min="3000" :step="500" /><span>毫秒</span></label><label>每分钟最多回复<el-input-number v-model="config.maxRepliesPerMin" :min="1" :max="60" /><span>条</span></label><label>同一用户每分钟<el-input-number v-model="config.maxRepliesPerUserPerMin" :min="1" :max="20" /><span>条</span></label><label>单条回复字数<el-input-number v-model="config.maxReplyChars" :min="10" :max="100" /><span>字</span></label><label>单事件最多场景<el-input-number v-model="config.maxRulesPerEvent" :min="1" :max="3" /><span>条</span></label></div><el-checkbox v-model="config.blockSelfEcho">忽略自己回复的回显</el-checkbox></div></section><section class="panel"><div class="panel-header"><div><h2 class="panel-title">身份与过滤</h2><p class="panel-subtitle">避免主播自问自答及不良内容触发</p></div></div><div class="panel-body"><div class="form-block"><label class="form-label">我的昵称</label><el-input v-model="config.myNickname" /></div><div class="form-block"><label class="form-label">我的用户 ID（更精确）</label><el-input v-model="config.myUserId" /></div><div class="form-block"><label class="form-label">屏蔽关键词（每行一个）</label><el-input :model-value="config.blockedKeywords.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedKeywords = splitLines(String($event))" /></div><div class="form-block"><label class="form-label">忽略用户（昵称或 ID，每行一个）</label><el-input :model-value="config.blockedUsers.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedUsers = splitLines(String($event))" /></div><el-button @click="exportConfig">导出配置（不含 Key）</el-button></div></section></div>
    </template>

    <el-dialog v-model="warmupSettingsDialog" title="主动暖场设定" width="480px" append-to-body>
      <div class="settings-form"><label>无人说话等待<el-input-number v-model="config.warmupIdleSec" :min="10" :max="600" :disabled="!config.interactionEnabled || !config.warmupEnabled" /><span>秒</span></label><label>人少阈值<el-input-number v-model="config.warmupLowViewerThreshold" :min="0" :max="100" :disabled="!config.interactionEnabled || !config.warmupEnabled" /><span>人</span></label><label>人少时等待<el-input-number v-model="config.warmupLowViewerSec" :min="10" :max="600" :disabled="!config.interactionEnabled || !config.warmupEnabled" /><span>秒</span></label><label>两次暖场间隔<el-input-number v-model="config.warmupMinIntervalSec" :min="30" :max="3600" :disabled="!config.interactionEnabled || !config.warmupEnabled" /><span>秒</span></label><label>每小时最多<el-input-number v-model="config.warmupMaxPerHour" :min="1" :max="60" :disabled="!config.interactionEnabled || !config.warmupEnabled" /><span>条</span></label></div>
    </el-dialog>

    <el-dialog v-model="newsSettingsDialog" title="资讯收集设置" width="480px" append-to-body>
      <div class="settings-form"><label>自动收集<el-switch v-model="config.newsCollector.autoCollect" /></label><label>收集间隔<el-input-number v-model="config.newsCollector.intervalMin" :min="5" :max="720" /><span>分钟</span></label><label>条目有效期<el-input-number v-model="config.newsCollector.entryTtlHours" :min="1" :max="168" /><span>小时</span></label><label>每主题保留<el-input-number v-model="config.newsCollector.maxEntriesPerTopic" :min="1" :max="30" /><span>条</span></label></div>
    </el-dialog>

    <el-dialog v-model="ruleDialog" :title="ruleForm.name || '新场景'" width="680px" append-to-body>
      <div class="rule-form-grid"><el-form label-position="top"><el-form-item label="场景名称"><el-input v-model="ruleForm.name" /></el-form-item><el-form-item label="事件类型"><el-select v-model="ruleForm.scope" class="full-width"><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /><el-option value="level_up" label="亲密度升级" /><el-option value="any" label="任意事件" /></el-select></el-form-item><template v-if="ruleForm.scope !== 'level_up'"><el-form-item label="匹配方式"><el-select v-model="ruleForm.matchMode" class="full-width"><el-option value="contains" label="包含关键词" /><el-option value="exact" label="完全等于" /><el-option value="prefix" label="前缀" /><el-option value="regex" label="正则表达式" /><el-option value="any" label="不限制" /></el-select></el-form-item><el-form-item label="关键词 / 正则（每行一个）"><el-input v-model="patternsText" type="textarea" :rows="3" /></el-form-item></template><el-form-item label="AI 补充要求（生成目标说明）"><el-input v-model="ruleForm.aiPrompt" type="textarea" :rows="3" placeholder="例如：结合礼物数量表达感谢，不重复同一开头" /></el-form-item><el-form-item v-if="ruleForm.scope === 'gift'" label="限定礼物名（每行一个）"><el-input v-model="giftNamesText" type="textarea" :rows="2" /></el-form-item></el-form><el-form label-position="top"><el-form-item label="同一用户冷却（秒）"><el-input-number v-model="ruleForm.cooldownSec" :min="0" :max="3600" /></el-form-item><el-form-item label="场景每分钟上限"><el-input-number v-model="ruleForm.maxPerMin" :min="0" :max="600" /></el-form-item><el-form-item label="最少礼物数量"><el-input-number v-model="ruleForm.minGiftCount" :min="0" /></el-form-item><el-form-item label="最少点赞数量"><el-input-number v-model="ruleForm.minLikeCount" :min="1" /></el-form-item><el-form-item label="优先级"><el-select v-model="ruleForm.priority" class="full-width" clearable placeholder="跟随来源默认"><el-option :value="null" label="跟随来源默认" /><el-option value="p1" label="P1（礼物/进场/关注/点歌）" /><el-option value="p2" label="P2（弹幕/关键词/升级）" /><el-option value="p3" label="P3（点赞/朗读/系统）" /><el-option value="p4" label="P4（AI 暖场）" /></el-select></el-form-item><el-checkbox v-model="ruleForm.ignoreCase">忽略大小写</el-checkbox><el-checkbox v-model="ruleForm.perUserOnce">每个用户只回复一次</el-checkbox><div class="template-help">场景命中后由 AI 现场生成回复：匹配、限流和优先级由规则控制，正文与表演由 AI 生成。</div></el-form></div>
      <template #footer><el-button @click="ruleDialog = false">取消</el-button><el-button type="primary" @click="saveRule">保存场景</el-button></template>
    </el-dialog>
  </div>
</template>
