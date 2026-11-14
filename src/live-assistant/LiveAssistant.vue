<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { emit as emitTauri, listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api } from "../api";
import { SpeechQueue } from "../speech";
import {
  fireAiReplyReaction,
  fireEventExpression,
  isAiDispatch,
  loadLive2dState,
  avatarSpeechStarted,
  avatarSpeechEnded,
} from "../avatar/link";
import {
  dispatchGiftChoreography,
  pushDanmaku,
  pushSubtitle,
} from "../avatar/plugins/feed";
import {
  createDefaultAssistantConfig,
  type AssistantConfig,
  type AssistantEvent,
  type AssistantRule,
  type AudienceRecord,
  type BridgeInfo,
  type DecodedFrame,
  type PageEnvelope,
  type ReplyResult,
  type SongSnapshot,
} from "./types";
import { defaultRule, downloadText, fmtClock, fmtNumber, normalizeRoomUrl, splitLines, toCsv, uid } from "./utils";
import { assistantConfig } from "./config-store";

const props = defineProps<{ globalEnabled: boolean; rehearsal: boolean }>();
const emit = defineEmits<{
  "update:rehearsal": [value: boolean];
  status: [value: { connected: boolean; bound: boolean; online: number; tokens: number; replied: number }];
}>();

const section = ref<"live" | "rules" | "warmup" | "songs" | "audience" | "settings">("live");
const sections = [
  { id: "live" as const, label: "直播事件" },
  { id: "rules" as const, label: "回复规则" },
  { id: "warmup" as const, label: "暖场配置" },
  { id: "audience" as const, label: "观众信息" },
  { id: "songs" as const, label: "弹幕点歌" },
  { id: "settings" as const, label: "风控与设置" },
];
const config = assistantConfig;
// 机械暖场与 AI 暖场的「启用」互斥：打开一个自动关闭另一个；
// 「启用」关闭时同步关闭对应语音开关；重新启用后语音默认关闭，需手动再开
watch(
  () => config.warmupMechanicalEnabled,
  (on) => {
    if (on) config.warmupAiEnabled = false;
    else config.warmupMechanicalTtsEnabled = false;
  },
);
watch(
  () => config.warmupAiEnabled,
  (on) => {
    if (on) config.warmupMechanicalEnabled = false;
    else config.warmupAiTtsEnabled = false;
  },
);
const bridge = ref<BridgeInfo>({ address: "", token: "" });
const ready = ref(false);
const events = ref<AssistantEvent[]>([]);
const records = ref<{ id: string; time: string; kind: string; text: string; detail: string }[]>([]);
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
  await ElMessageBox.confirm(`确定删除这 ${rows.length} 位观众的亲密度数据吗？`, "删除观众数据", {
    type: "warning",
    confirmButtonText: "删除",
  });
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
  await ElMessageBox.confirm("确定清空全部观众数据吗？该操作不可恢复。", "清空观众数据", {
    type: "warning",
    confirmButtonText: "全部删除",
  });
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
const songBusy = ref(false);
/** AI 生成暖场词：按直播场景一次生成多条，去重后加入自定义暖场语列表 */
const warmupGenerating = ref(false);
const warmupGenCount = ref(10);
async function generateWarmup(): Promise<void> {
  if (!config.warmupScenario.trim()) {
    ElMessage.warning("请先填写直播场景，例如：深夜电台唱歌聊天");
    return;
  }
  warmupGenerating.value = true;
  try {
    const lines = await api.generateWarmupLines(config.warmupScenario.trim(), warmupGenCount.value);
    const existing = new Set(config.warmupPresets);
    const added = lines.filter((line) => !existing.has(line));
    config.warmupPresets = [...config.warmupPresets, ...added];
    ElMessage.success(
      added.length
        ? `已生成并加入 ${added.length} 条暖场词${added.length < lines.length ? `，跳过重复 ${lines.length - added.length} 条` : ""}`
        : "生成的暖场词均已存在，未重复添加",
    );
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    warmupGenerating.value = false;
  }
}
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
let unlistenFrame: UnlistenFn | undefined;
let unlistenPage: UnlistenFn | undefined;
let unlistenResult: UnlistenFn | undefined;
let unlistenTts: UnlistenFn | undefined;
let unlistenRoom: UnlistenFn | undefined;
let unlistenBound: UnlistenFn | undefined;
let unlistenSing: UnlistenFn | undefined;
let unlistenDanmaku: UnlistenFn | undefined;

/** 直连模式：软件直连弹幕客户端的最新状态（assistant-danmaku-status 推送） */
const directState = ref<"connecting" | "connected" | "disconnected">("disconnected");
const directDetail = ref("");

const connected = computed(() => lastFrameAt.value > 0 && clock.value - lastFrameAt.value < 15000);
const bound = computed(() => !!config.roomUrl.trim());
/** 直连模式下以直连客户端状态为准；插件模式沿用「收到帧」判定 */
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
    if (directState.value === "connected") return `当前绑定：${config.roomUrl}；软件直连抖音弹幕服务器，无需浏览器`;
    if (directDetail.value) return directDetail.value;
    return "正在连接抖音弹幕服务器…";
  }
  if (connected.value) return `当前绑定：${config.roomUrl}`;
  if (connecting.value) return "正在等待直播间数据流入，正常几秒内完成";
  return `当前绑定：${config.roomUrl}；未收到数据，请刷新直播间标签页`;
});
const filteredEvents = computed(() =>
  eventFilter.value === "all" ? events.value : events.value.filter((event) => event.type === eventFilter.value),
);
const activeRules = computed(() => config.rules.filter((rule) => rule.enabled).length);
let speechActive = false;
const speechQueue = new SpeechQueue({
  onStart: (text) => {
    addRecord("info", "TTS 播报", text);
    if (!speechActive) {
      speechActive = true;
      void avatarSpeechStarted();
    }
  },
  onIdle: () => {
    if (speechActive) {
      speechActive = false;
      void avatarSpeechEnded();
    }
  },
  onError: (message) => addRecord("error", "TTS 播报失败", message),
  onMouth: (value) => {
    void emitTauri("avatar-tts-mouth", value);
  },
});

function addRecord(kind: string, text: string, detail = ""): void {
  records.value.unshift({ id: uid("record"), time: fmtClock(Date.now()), kind, text, detail });
  if (records.value.length > 200) records.value.length = 200;
}

function saveConfig(): void {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void api.saveAssistantConfig(config).catch((error) => addRecord("error", "助手配置保存失败", String(error)));
  }, 250);
}

async function bindRoom(): Promise<void> {
  const normalized = normalizeRoomUrl(config.roomUrl);
  if (!normalized) {
    ElMessage.error("请输入有效的 https://live.douyin.com/房间号 地址");
    return;
  }
  config.roomUrl = normalized;
  bindGraceUntil.value = Date.now() + 15000;
  try {
    await api.saveAssistantConfig(config);
    ElMessage.success("已绑定我的直播间；其他房间的事件会被忽略");
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function copyBridge(): Promise<void> {
  await navigator.clipboard.writeText(`地址：${bridge.value.address}\n令牌：${bridge.value.token}`);
  ElMessage.success("桥接地址和令牌已复制，请粘贴到扩展设置");
}

function eventText(event: AssistantEvent): string {
  if (event.type === "chat") return event.content || "";
  if (event.type === "gift") return `${event.gift?.name || "礼物"} × ${event.gift?.count || 1}`;
  if (event.type === "member") return event.member?.actionDescription || "进入直播间";
  if (event.type === "follow") return "关注了主播";
  if (event.type === "like") return `点赞 × ${event.like?.count || 1}`;
  if (event.type === "stats") return `在线 ${online.value} · 累计观看 ${cumulative.value}`;
  if (event.type === "control") return event.controlStatus === 0 ? "直播已结束" : "直播状态更新";
  return "直播间动态";
}

async function processEvent(event: AssistantEvent, tabId: number, simulated = false): Promise<void> {
  currentTabId.value = tabId || currentTabId.value;
  try {
    const result = await api.processAssistantEvent(event, tabId, simulated);
    tokenUsed.value = result.tokenUsed;
    let aiReplied = false;
    for (const record of result.records) {
      addRecord(record.status, record.ruleName, record.text || record.detail);
      if (["rehearsal", "queued"].includes(record.status)) replied.value += 1;
      const isAi = record.ruleName.includes("AI");
      // 只要生成了正文就算「说过话」：即使公屏发送失败（直连模式没加载扩展时必然失败），
      // 皮套窗口的表情/动作也要跟着动，否则表现就是「AI 全接管毫无反应」
      // AI 全接管模式下机械回复（观众记忆/关键词等）占多数，这些正文同样要让皮套动起来，
      // 否则 fallback 模式（机械优先）下永远走不到自主表情/动作
      if (record.text && (isAi || isAiDispatch())) aiReplied = true;
      // 正文一律进字幕插件：发送失败时同样是给观众看的内容，AI 回复带标签
      if (record.text) void pushSubtitle(record.text, isAi ? "ai" : "tts");
    }
    // 装扮插件数据源：弹幕进弹幕插件，礼物走礼物互动编排
    if (event.type === "chat" && event.content) {
      void pushDanmaku(event.user?.nickname ?? "观众", event.content);
    }
    if (event.type === "gift" && event.gift) {
      void dispatchGiftChoreography(event.gift.name);
    }
    // Live2D 联动：直播事件按映射触发表情，AI 回复优先使用专属表情
    if (aiReplied) void fireAiReplyReaction();
    else void fireEventExpression(event.type);
    void refreshAudienceThrottled();
  } catch (error) {
    addRecord("error", "事件处理失败", String(error));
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
        addRecord("warning", "事件洪泛保护", `直播间事件过多，已丢弃 ${dropped} 个积压帧，仅处理最新`);
      }
      try {
        // 看门狗：AI/点歌等调用偶尔会很慢（Rust 侧最长 20s~180s），串行等待会把后续弹幕全部堵住，
        // 表现成「mock 开了但界面毫无反应」。超时后先放行下一批，超时的那次结果回来仍会正常落库。
        let watchdog = 0;
        const guard = new Promise<void>((resolve) => {
          watchdog = window.setTimeout(() => {
            addRecord("warning", "事件处理超时", "单批事件处理超过 20 秒仍未返回，已跳过等待，后续事件继续处理");
            resolve();
          }, 20_000);
        });
        try {
          await Promise.race([processFrame(mergeFrames(batch)), guard]);
        } finally {
          window.clearTimeout(watchdog);
        }
      } catch (error) {
        addRecord("error", "帧处理失败", String(error));
      }
    }
  } finally {
    frameDrainRunning = false;
  }
}

async function processFrame(frame: DecodedFrame): Promise<void> {
  pageTitle.value = frame.title;
  currentTabId.value = frame.tabId;
  // 任何帧（含抖音心跳帧）都说明弹幕 socket 还活着；只在有事件时刷新会让安静直播间
  // 15 秒无弹幕就误报「未连接」，状态来回跳动
  lastFrameAt.value = Date.now();
  for (const method of frame.unknown) addRecord("warning", "未知协议消息已跳过", method);
  // 超过 20 秒的过期事件直接丢弃：后端反正也会按过期拒绝，没必要再花 IPC 往返
  const fresh = frame.events.filter((event) => event.ts > 0 && Date.now() - event.ts <= 20_000);
  if (!fresh.length) return;
  // 整帧一次性插入，只触发一次响应式更新（逐条 unshift 在洪泛时会把界面刷死）
  events.value = [...fresh.reverse(), ...events.value].slice(0, 200);
  const statsEvent = [...fresh].reverse().find((event) => event.stats);
  if (statsEvent?.stats) {
    online.value = statsEvent.stats.online || online.value;
    cumulative.value = statsEvent.stats.cumulative || cumulative.value;
  }
  if (fresh.some((event) => event.controlStatus === 0)) {
    addRecord("event", "直播控制", "检测到直播结束状态");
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

async function requestSong(): Promise<void> {
  if (!songQuery.value.trim()) return;
  songBusy.value = true;
  try {
    songState.value = await api.requestSong(songQuery.value, "local-host", "主播测试");
    addRecord("sent", "点歌成功", `${songState.value.current?.title || songQuery.value} 已提交播放器`);
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    songBusy.value = false;
  }
}

async function skipSong(): Promise<void> {
  try {
    songState.value = await api.skipSong();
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
  /** true = 仅播原唱（player 模式拉起 QQ 音乐失败时的回退） */
  raw?: boolean;
  reason?: string;
}
const singPlaying = ref(false);
const singPreparing = ref(false);
const singStatus = ref("");
let singAudio: HTMLAudioElement | null = null;
let singAudioCtx: AudioContext | null = null;
let singSourceNode: MediaElementAudioSourceNode | null = null;
let singAnalyser: AnalyserNode | null = null;
let singRaf = 0;
let singSpectrum: Uint8Array<ArrayBuffer> | null = null;
let singGeneration = 0;

async function stopSingPlayback(): Promise<void> {
  singGeneration += 1;
  window.cancelAnimationFrame(singRaf);
  singRaf = 0;
  if (singAudio) {
    singAudio.onended = null;
    singAudio.onerror = null;
    singAudio.pause();
    singAudio = null;
  }
  try {
    singSourceNode?.disconnect();
    singAnalyser?.disconnect();
  } catch {
    // 已断开的节点重复 disconnect 会抛错，忽略
  }
  singSourceNode = null;
  singAnalyser = null;
  if (singPlaying.value) {
    singPlaying.value = false;
    singStatus.value = "";
    speechQueue.setPaused(false);
  }
}

/** 每帧从频谱低频段取人声能量发口型事件给皮套窗口 */
function pumpSingMouth(generation: number): void {
  if (generation !== singGeneration || !singAnalyser) return;
  singRaf = window.requestAnimationFrame(() => pumpSingMouth(generation));
  if (!singSpectrum || singSpectrum.length !== singAnalyser.frequencyBinCount) {
    singSpectrum = new Uint8Array(singAnalyser.frequencyBinCount);
  }
  singAnalyser.getByteFrequencyData(singSpectrum);
  const end = Math.max(8, Math.floor(singSpectrum.length * 0.25));
  let sum = 0;
  for (let index = 2; index < end; index += 1) sum += singSpectrum[index];
  const value = Math.min(1, (sum / ((end - 2) * 255)) * 1.6);
  void emitTauri("avatar-sing-mouth", value);
}

async function playSingSong(payload: SingSongPayload): Promise<void> {
  await stopSingPlayback();
  const generation = singGeneration;
  singPlaying.value = true;
  singPreparing.value = true;
  singStatus.value = "准备演唱音频…";
  speechQueue.setPaused(true);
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
    singSourceNode.connect(singAnalyser);
    singAnalyser.connect(singAudioCtx.destination);
    singPreparing.value = false;
    singStatus.value = prepared.converted
      ? "AI 音色演唱中"
      : payload.raw
        ? "原唱播放中（未检测到 QQ 音乐客户端，软件内播放）"
        : "原唱播放中（未配置演唱引擎）";
    addRecord(
      "info",
      "Live2D 演唱",
      `${payload.title} - ${payload.artist} · ${
        prepared.converted ? "SVC 转换" : payload.raw ? "原唱（QQ 音乐缺失回退）" : "原唱对口型"
      }`,
    );
    const done = new Promise<void>((resolve) => {
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
    });
    pumpSingMouth(generation);
    await audio.play().catch(() => undefined);
    await done;
  } catch (error) {
    if (generation === singGeneration) {
      addRecord("error", "演唱播放失败", String(error));
      // 播不了就切下一首，避免队列卡死
      void skipSong();
    }
  } finally {
    if (generation === singGeneration) await stopSingPlayback();
  }
}

async function runAssistantTick(): Promise<void> {
  try {
    const [result, songs] = await Promise.all([
      api.tickAssistant(online.value, currentTabId.value),
      api.songSnapshot(),
    ]);
    songState.value = songs;
    tokenUsed.value = result.tokenUsed;
    for (const record of result.records) {
      addRecord(record.status, record.ruleName, record.text || record.detail);
      if (["rehearsal", "queued"].includes(record.status)) replied.value += 1;
    }
    // 暖场也走 Live2D 联动：AI 暖场触发专属表情
    if (result.records.some((record) => record.text && record.ruleName.includes("AI"))) {
      void fireAiReplyReaction();
    }
  } catch (error) {
    addRecord("error", "暖场调度失败", String(error));
  }
}

const ruleDialog = ref(false);
const ruleForm = ref<AssistantRule>(defaultRule());
const patternsText = ref("");
const repliesText = ref("");
const giftNamesText = ref("");

function editRule(rule?: AssistantRule): void {
  ruleForm.value = rule ? { ...rule } : defaultRule();
  patternsText.value = ruleForm.value.patterns.join("\n");
  repliesText.value = ruleForm.value.replies.join("\n");
  giftNamesText.value = ruleForm.value.giftNames.join("\n");
  ruleDialog.value = true;
}

function saveRule(): void {
  const rule: AssistantRule = {
    ...ruleForm.value,
    patterns: splitLines(patternsText.value),
    replies: splitLines(repliesText.value),
    giftNames: splitLines(giftNamesText.value),
  };
  if (!rule.replies.length) {
    ElMessage.warning("请至少填写一条回复话术");
    return;
  }
  const index = config.rules.findIndex((item) => item.id === rule.id);
  if (index >= 0) config.rules[index] = rule;
  else config.rules.push(rule);
  ruleDialog.value = false;
  saveConfig();
}

async function removeRule(rule: AssistantRule): Promise<void> {
  await ElMessageBox.confirm(`确定删除“${rule.name}”吗？`, "删除规则", { type: "warning" });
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
  void loadLive2dState();
  try {
    const [saved, bridgeInfo, savedSongs] = await Promise.all([
      api.getAssistantConfig(),
      api.getBridgeInfo(),
      api.songSnapshot(),
    ]);
    bridge.value = bridgeInfo;
    songState.value = savedSongs;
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
    });
    unlistenResult = await listen<ReplyResult>("assistant-reply-result", (event) => {
      if (event.payload.ok) addRecord("sent", "公屏回复 · 已发送", event.payload.warning || "页面已执行发送");
      else addRecord("error", "公屏回复 · 发送失败", event.payload.error || "未知错误");
    });
    unlistenTts = await listen<string>("assistant-tts", (event) => speechQueue.enqueue(event.payload));
    unlistenRoom = await listen<{ roomId: string }>("assistant-room-detected", (event) => {
      const roomId = event.payload?.roomId;
      if (!roomId) return;
      // 绑定的是短号/链接：桥接已从弹幕帧里识别出真实房间号，自动切换并持久化
      config.roomUrl = `https://live.douyin.com/${roomId}`;
      bindGraceUntil.value = Date.now() + 15000;
      addRecord("info", "已自动识别真实房间号", `绑定已切换到 ${roomId}，无需手动换算`);
      ElMessage.success(`已自动识别真实房间号并更新绑定：${roomId}`);
    });
    unlistenBound = await listen<{ roomUrl: string }>("assistant-room-bound", (event) => {
      const roomUrl = event.payload?.roomUrl;
      if (!roomUrl) return;
      // 扩展「链接直播间」：桥接已更新绑定并持久化，这里只同步绑定框（deep watch 会再次保存，值一致）
      config.roomUrl = roomUrl;
      bindGraceUntil.value = Date.now() + 15000;
      addRecord("info", "已从扩展链接直播间", `绑定已更新为 ${roomUrl}`);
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
    clockTimer = window.setInterval(() => { clock.value = Date.now(); }, 5000);
    warmupTimer = window.setInterval(() => { void runAssistantTick(); }, 5000);
  } catch (error) {
    addRecord("error", "助手初始化失败", String(error));
  }
});

onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  window.clearTimeout(audienceSearchTimer);
  clearInterval(clockTimer);
  clearInterval(warmupTimer);
  speechQueue.stop();
  void stopSingPlayback();
  unlistenFrame?.();
  unlistenPage?.();
  unlistenResult?.();
  unlistenTts?.();
  unlistenRoom?.();
  unlistenBound?.();
  unlistenSing?.();
  unlistenDanmaku?.();
});
</script>

<template>
  <div class="assistant-shell">
    <div class="assistant-section-tabs"><div class="assistant-section-pills"><button v-for="item in sections" :key="item.id" type="button" :class="{ active: section === item.id }" @click="section = item.id">{{ item.label }}</button></div><span>{{ activeRules }} 条规则启用</span></div>

    <template v-if="section === 'live'">
      <div class="assistant-stats"><div><span>在线观众</span><strong>{{ fmtNumber(online) }}</strong></div><div><span>累计观看</span><strong>{{ fmtNumber(cumulative) }}</strong></div><div><span>收到事件</span><strong>{{ events.length }}</strong></div><div><span>已回复</span><strong>{{ replied }}</strong></div></div>
      <div class="assistant-live-grid">
        <section class="panel assistant-events-panel">
          <div class="panel-header"><div><h2 class="panel-title">实时弹幕流</h2><p class="panel-subtitle">只处理绑定的我的直播间，超过 20 秒的旧消息不会自动回复</p></div><div class="stream-controls"><el-switch v-model="config.readAllChat" active-text="弹幕播报" /><el-select v-model="config.readRatePerMin" size="small" style="width: 136px" :disabled="!config.readAllChat"><el-option :value="0" label="播报不限速" /><el-option :value="10" label="每分钟最多 10 条" /><el-option :value="20" label="每分钟最多 20 条" /><el-option :value="30" label="每分钟最多 30 条" /><el-option :value="60" label="每分钟最多 60 条" /></el-select><el-select v-model="eventFilter" size="small" style="width: 112px"><el-option value="all" label="全部事件" /><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /></el-select><el-button size="small" @click="exportEvents">导出 CSV</el-button></div></div>
          <div v-if="filteredEvents.length" class="assistant-event-list"><div v-for="event in filteredEvents" :key="event.id" class="assistant-event" :class="`type-${event.type}`"><span class="event-time">{{ fmtClock(event.ts) }}</span><div class="event-avatar">{{ event.user?.nickname?.slice(0, 1) || "间" }}</div><div><div class="event-user"><strong>{{ event.user?.nickname || "直播间" }}</strong><span>{{ event.type }}</span></div><p>{{ eventText(event) }}</p></div></div></div>
          <div v-else class="assistant-empty"><strong>还没有直播事件</strong><p>完成右侧连接步骤，或使用演练按钮验证规则</p></div>
        </section>
        <aside class="assistant-side">
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">连接我的直播间</h2><p class="panel-subtitle">主播模式隔离，避免误操作其他房间</p></div></div><div class="panel-body"><div class="form-block"><label class="form-label">弹幕获取方式</label><el-radio-group v-model="config.danmakuSource"><el-radio-button value="direct">直连模式（推荐）</el-radio-button><el-radio-button value="extension">浏览器插件</el-radio-button></el-radio-group><p class="field-help">直连模式：软件直接连接抖音弹幕服务器，延迟约 1 秒，无需打开浏览器；浏览器插件模式作为备用（如直连被风控时切换）。</p></div><label class="form-label">我的直播间链接或房间号</label><div class="room-input"><el-input v-model="config.roomUrl" placeholder="直播间地址或房间号，短号也可以" /><el-button type="primary" @click="bindRoom">绑定</el-button></div><div class="bind-status" :class="{ bound: !!config.roomUrl, online: isDirect ? directState === 'connected' : connected, connecting }"><span class="bind-dot" /><div class="bind-status-text"><strong>{{ bindStateLabel }}</strong><small>{{ bindStateHint }}</small></div></div><template v-if="isDirect"><p class="field-help">直连模式读取弹幕无需浏览器；但抖音不会把礼物消息下发给直连通道，<strong>礼物答谢与礼物表情需要在浏览器打开直播间并加载扩展</strong>（公屏发送也走扩展）。</p></template><template v-else><div class="bridge-info"><span>扩展桥接</span><code>{{ bridge.address }}</code><el-button size="small" @click="copyBridge">复制地址与令牌</el-button></div><ol class="setup-steps"><li>在 Chrome/Edge 加载项目根目录的 <code>extension</code></li><li>点击扩展图标，粘贴地址和令牌并保存</li><li>登录主播账号，打开绑定的直播间并刷新</li></ol></template><div class="page-input-status" :class="{ ok: pageHasInput }">{{ pageHasInput ? "已检测到评论输入框，可执行页面发送" : "尚未检测到评论输入框（公屏回复需要浏览器里打开直播间）" }}</div></div></section>
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">安全演练</h2><p class="panel-subtitle">走真实规则、限流和 TTS，不真实发送</p></div></div><div class="panel-body"><div class="simulation-buttons"><el-button @click="simulate('chat')">模拟弹幕</el-button><el-button @click="simulate('gift')">模拟礼物</el-button><el-button @click="simulate('member')">模拟进场</el-button></div><p class="field-help">请保持演练模式开启。关闭演练后，模拟事件仍禁止公屏发送。</p></div></section>
        </aside>
      </div>
    </template>

    <template v-if="section === 'rules'">
      <section class="panel ai-reply-module"><div class="panel-header"><div><h2 class="panel-title">AI 回复区</h2><p class="panel-subtitle">回复策略与人设 Prompt；模型接口和 Key 统一在左侧“AI 配置”中管理，配置好后 AI 回复自动生效</p></div><div class="panel-heading-actions"><span class="ai-badge">AI</span><el-switch v-model="config.aiTtsEnabled" active-text="语音" /></div></div><div class="panel-body"><div class="ai-reply-grid"><div><label class="form-label">固定执行顺序</label><div class="mode-explanation"><p>机械规则命中时，执行机械回复区的固定模板；未命中时，由 AI 生成回复。</p><p>礼物、进场欢迎和关注答谢始终只使用机械回复区的模板，不会调用 AI。</p></div><div class="token-usage"><span>本次 Token 消耗</span><strong>{{ tokenUsed }}</strong></div></div><div><label class="form-label">主播人设与回复边界</label><el-input v-model="config.aiSystemPrompt" type="textarea" :rows="6" resize="none" /><p class="field-help">模型连接、Key 和真实测试请在左侧“AI 配置”中完成。</p></div></div></div></section>
      <section class="panel"><div class="panel-header"><div><h2 class="panel-title">机械回复区</h2><p class="panel-subtitle">固定模板与固定话术：按列表顺序匹配关键词、正则、礼物条件、冷却和每人一次</p></div><div class="panel-heading-actions"><el-switch v-model="config.mechanicalEnabled" active-text="回复" /><el-switch v-model="config.mechanicalTtsEnabled" active-text="语音" /><el-button type="primary" @click="editRule()">新建规则</el-button></div></div><div class="assistant-rule-list"><div v-for="(rule, index) in config.rules" :key="rule.id" class="assistant-rule"><el-switch v-model="rule.enabled" /><div class="rule-main"><strong>{{ rule.name }}</strong><p>{{ rule.scope }} · {{ rule.matchMode }} · 冷却 {{ rule.cooldownSec }} 秒</p><span>{{ rule.patterns.join(" / ") || "不限制关键词" }} → {{ rule.replies[0] || "未配置话术" }}</span></div><div class="rule-actions"><el-button text @click="moveRule(index, -1)">上移</el-button><el-button text @click="moveRule(index, 1)">下移</el-button><el-button text type="primary" @click="editRule(rule)">编辑</el-button><el-button text type="danger" @click="removeRule(rule)">删除</el-button></div></div></div></section>
    </template>

    <template v-if="section === 'songs'">
      <div class="assistant-settings-grid">
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">点歌设置与测试</h2><p class="panel-subtitle">Rust 搜索 QQ 音乐；播放模式决定调用本机客户端还是 Live2D 演唱</p></div><el-switch v-model="config.songEnabled" active-text="启用" /></div><div class="panel-body"><div class="form-block"><label class="form-label">播放模式</label><el-radio-group v-model="config.songMode"><el-radio-button value="player">调用音乐进程</el-radio-button><el-radio-button value="sing">Live2D 演唱</el-radio-button></el-radio-group><p class="field-help">「调用音乐进程」拉起本机 QQ 音乐播原唱；「Live2D 演唱」在软件内播放并驱动皮套口型，唱歌期间弹幕语音播报自动挂起。</p></div><div class="form-block"><label class="form-label">弹幕命令前缀</label><el-input v-model="config.songPrefix" /></div><div class="settings-form"><label>每首最少播放<el-input-number v-model="config.songMinPlaySec" :min="10" :max="300" /><span>秒</span></label></div><p v-if="config.songMode === 'sing'" class="field-help">演唱引擎（地址 / 音调 / 说话人）在「语音与变声」页配置；引擎留空时播原唱只对口型。</p><label class="form-label">测试歌曲</label><div class="room-input"><el-input v-model="songQuery" placeholder="歌名 / 歌手 歌名" /><el-button type="primary" :loading="songBusy" @click="requestSong">真实点歌</el-button></div><p class="field-help">观众发送“{{ config.songPrefix }} 晴天”。点歌播放不受演练模式影响，请注意系统音量与音乐版权。</p></div></section>
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">正在播放与队列</h2><p class="panel-subtitle">{{ songState.queue.length }} 首等待 · 已播放 {{ Math.floor(songState.elapsedMs / 1000) }} 秒<span v-if="singPlaying"> · {{ singPreparing ? "准备演唱音频…" : singStatus }}</span></p></div><el-button :disabled="!songState.current" @click="skipSong">下一首</el-button></div><div class="panel-body"><div v-if="songState.current" class="song-now"><img v-if="songState.current.cover" :src="songState.current.cover" alt="专辑封面" /><div><strong>{{ songState.current.title }}</strong><p>{{ songState.current.artist }}</p><span>点歌人：{{ songState.current.requestedBy || "主播测试" }}</span></div></div><div v-else class="assistant-empty compact">暂无正在播放的歌曲</div><div class="song-queue"><div v-for="(song,index) in songState.queue" :key="`${song.id}-${index}`"><span>{{ index + 1 }}</span><strong>{{ song.title }} · {{ song.artist }}</strong><small>{{ song.requestedBy }}</small></div></div></div></section>
      </div>
    </template>

    <template v-if="section === 'warmup'">
      <div class="warmup-stack">
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">暖场配置</h2><p class="panel-subtitle">Rust 按安静时长、在线人数、最小间隔和每小时上限调度，机械与 AI 暖场共用</p></div></div><div class="panel-body"><div class="settings-form"><label>无人说话等待<el-input-number v-model="config.warmupIdleSec" :min="10" :max="600" /><span>秒</span></label><label>人少阈值<el-input-number v-model="config.warmupLowViewerThreshold" :min="0" :max="100" /><span>人</span></label><label>人少时等待<el-input-number v-model="config.warmupLowViewerSec" :min="10" :max="600" /><span>秒</span></label><label>两次暖场间隔<el-input-number v-model="config.warmupMinIntervalSec" :min="30" :max="3600" /><span>秒</span></label><label>每小时最多<el-input-number v-model="config.warmupMaxPerHour" :min="1" :max="60" /><span>条</span></label></div></div></section>
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">机械自动暖场</h2><p class="panel-subtitle">启用后按自定义暖场语顺序循环播报/发送，播完一轮从头再来；关闭功能即停止循环</p></div><div class="panel-heading-actions"><el-switch v-model="config.warmupMechanicalEnabled" active-text="启用" /><el-switch v-model="config.warmupMechanicalTtsEnabled" active-text="语音" :disabled="!config.warmupMechanicalEnabled" /></div></div><div class="panel-body"><label class="form-label">直播场景（用于 AI 生成暖场词）</label><div class="room-input"><el-input v-model="config.warmupScenario" :disabled="warmupGenerating" placeholder="例如：深夜电台唱歌聊天、王者荣耀上分、美妆带货" /><el-select v-model="warmupGenCount" style="width: 112px" :disabled="warmupGenerating"><el-option :value="5" label="生成 5 条" /><el-option :value="10" label="生成 10 条" /><el-option :value="15" label="生成 15 条" /></el-select><el-button type="primary" :loading="warmupGenerating" @click="generateWarmup">AI 生成</el-button></div><p class="field-help">一次生成多条暖场词并去重加入下方列表；生成需要可用的模型接口和 Key（左侧「AI 配置」）。</p><label class="form-label">自定义暖场语（每行一条，留空循环内置话术）</label><el-input :model-value="config.warmupPresets.join('\n')" type="textarea" :rows="4" :disabled="!config.warmupMechanicalEnabled" @update:model-value="config.warmupPresets = splitLines(String($event))" /></div></section>
        <section class="panel ai-reply-module"><div class="panel-header"><div><h2 class="panel-title">AI 回复暖场</h2><p class="panel-subtitle">根据最近直播弹幕内容生成暖场话术，模型接口和 Key 在左侧「AI 配置」中管理</p></div><div class="panel-heading-actions"><span v-if="config.warmupAiEnabled" class="ai-badge">AI</span><el-switch v-model="config.warmupAiEnabled" active-text="启用" /><el-switch v-model="config.warmupAiTtsEnabled" active-text="语音" :disabled="!config.warmupAiEnabled" /></div></div><div class="panel-body"><label class="form-label">直播内容提示词</label><el-input v-model="config.warmupAiPrompt" type="textarea" :rows="4" resize="none" :disabled="!config.warmupAiEnabled" /><p class="field-help">与机械暖场互斥，启用一个会自动关闭另一个。触发时把最近 30 条弹幕作为直播内容发给模型生成一句暖场话；AI 生成失败会自动回退到机械暖场语。</p></div></section>
      </div>
    </template>

    <template v-if="section === 'audience'">
      <section class="panel audience-panel"><div class="panel-header"><div><h2 class="panel-title">观众亲密度与记忆</h2><p class="panel-subtitle">按抖音 ID 保存到 SQLite，跨场次保留；问“还记得我吗”可触发记忆回复</p></div><span class="soft-badge">共 {{ audienceTotal }} 人</span></div><div class="audience-toolbar"><div class="audience-batch"><el-button size="small" type="danger" plain :disabled="!audienceSelection.length" @click="removeAudienceRows(audienceSelection)">删除所选{{ audienceSelection.length ? `（${audienceSelection.length}）` : "" }}</el-button><el-button size="small" type="danger" plain :disabled="!audienceTotal" @click="clearAudienceData">清空全部</el-button></div><el-input v-model="audienceSearch" placeholder="搜索观众昵称" clearable class="audience-search" size="small"><template #prefix><span class="search-icon">⌕</span></template></el-input></div><el-table :data="audienceRows" class="audience-table" :height="audienceTableHeight" @sort-change="onAudienceSortChange" @selection-change="onAudienceSelectionChange"><el-table-column type="selection" width="38" /><el-table-column label="观众" min-width="150"><template #default="{ row }"><div class="audience-cell"><span class="event-avatar">{{ row.nickname.slice(0, 1) || "观" }}</span><strong class="audience-name">{{ row.nickname }}</strong></div></template></el-table-column><el-table-column label="等级" prop="level" width="130" sortable="custom"><template #default="{ row }"><span class="event-pill">Lv.{{ row.level }} {{ row.title }}</span></template></el-table-column><el-table-column prop="points" label="积分" width="100" sortable="custom" /><el-table-column label="连续到场" prop="streak" width="110" sortable="custom"><template #default="{ row }">{{ row.streak }} 天</template></el-table-column><el-table-column label="最近记忆" min-width="200"><template #default="{ row }">{{ row.memories[row.memories.length - 1] || "暂无互动记忆" }}</template></el-table-column><el-table-column width="60" align="center"><template #default="{ row }"><el-button text type="danger" size="small" @click="removeAudienceRows([row])">删除</el-button></template></el-table-column><template #empty><div class="assistant-empty compact">{{ audienceSearch ? "没有匹配的观众" : "暂无观众数据" }}</div></template></el-table><div class="audience-pagination"><el-pagination v-model:current-page="audiencePage" v-model:page-size="audiencePageSize" :total="audienceTotal" :page-sizes="[10, 25, 50]" layout="total, sizes, prev, pager, next" size="small" background /></div></section>
    </template>

    <template v-if="section === 'settings'">
      <div class="assistant-settings-grid"><section class="panel"><div class="panel-header"><div><h2 class="panel-title">发送风控</h2><p class="panel-subtitle">所有规则与 AI 回复共用，Rust 队列最多 20 条</p></div></div><div class="panel-body"><div class="settings-form"><label>全局发送间隔<el-input-number v-model="config.replyCooldownMs" :min="3000" :step="500" /><span>毫秒</span></label><label>每分钟最多回复<el-input-number v-model="config.maxRepliesPerMin" :min="1" :max="60" /><span>条</span></label><label>同一用户每分钟<el-input-number v-model="config.maxRepliesPerUserPerMin" :min="1" :max="20" /><span>条</span></label><label>单条回复字数<el-input-number v-model="config.maxReplyChars" :min="10" :max="100" /><span>字</span></label><label>单事件最多规则<el-input-number v-model="config.maxRulesPerEvent" :min="1" :max="3" /><span>条</span></label></div><el-checkbox v-model="config.blockSelfEcho">忽略自己回复的回显</el-checkbox></div></section><section class="panel"><div class="panel-header"><div><h2 class="panel-title">身份与过滤</h2><p class="panel-subtitle">避免主播自问自答及不良内容触发</p></div></div><div class="panel-body"><div class="form-block"><label class="form-label">我的昵称</label><el-input v-model="config.myNickname" /></div><div class="form-block"><label class="form-label">我的用户 ID（更精确）</label><el-input v-model="config.myUserId" /></div><div class="form-block"><label class="form-label">屏蔽关键词（每行一个）</label><el-input :model-value="config.blockedKeywords.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedKeywords = splitLines(String($event))" /></div><div class="form-block"><label class="form-label">忽略用户（昵称或 ID，每行一个）</label><el-input :model-value="config.blockedUsers.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedUsers = splitLines(String($event))" /></div><el-button @click="exportConfig">导出配置（不含 Key）</el-button></div></section></div>
      <section class="panel records-panel"><div class="panel-header"><div><h2 class="panel-title">回复与运行记录</h2><p class="panel-subtitle">演练、排队、发送成功、限流和错误均在这里显示</p></div><el-button text @click="records = []">清空</el-button></div><div class="assistant-records"><div v-for="record in records" :key="record.id" :class="record.kind"><time>{{ record.time }}</time><div><strong>{{ record.text }}</strong><p>{{ record.detail }}</p></div></div></div></section>
    </template>

    <el-dialog v-model="ruleDialog" :title="ruleForm.name" width="680px" append-to-body>
      <div class="rule-form-grid"><el-form label-position="top"><el-form-item label="规则名称"><el-input v-model="ruleForm.name" /></el-form-item><el-form-item label="事件类型"><el-select v-model="ruleForm.scope" class="full-width"><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /><el-option value="level_up" label="亲密度升级" /><el-option value="any" label="任意事件" /></el-select></el-form-item><template v-if="ruleForm.scope !== 'level_up'"><el-form-item label="匹配方式"><el-select v-model="ruleForm.matchMode" class="full-width"><el-option value="contains" label="包含关键词" /><el-option value="exact" label="完全等于" /><el-option value="prefix" label="前缀" /><el-option value="regex" label="正则表达式" /><el-option value="any" label="不限制" /></el-select></el-form-item><el-form-item label="关键词 / 正则（每行一个）"><el-input v-model="patternsText" type="textarea" :rows="3" /></el-form-item></template><el-form-item label="回复话术（每行一条，支持 {nickname} 等变量）"><el-input v-model="repliesText" type="textarea" :rows="5" /></el-form-item><el-form-item v-if="ruleForm.scope === 'gift'" label="限定礼物名（每行一个）"><el-input v-model="giftNamesText" type="textarea" :rows="2" /></el-form-item></el-form><el-form label-position="top"><el-form-item label="同一用户冷却（秒）"><el-input-number v-model="ruleForm.cooldownSec" :min="0" :max="3600" /></el-form-item><el-form-item label="规则每分钟上限"><el-input-number v-model="ruleForm.maxPerMin" :min="0" :max="600" /></el-form-item><el-form-item label="最少礼物数量"><el-input-number v-model="ruleForm.minGiftCount" :min="0" /></el-form-item><el-form-item label="最少点赞数量"><el-input-number v-model="ruleForm.minLikeCount" :min="1" /></el-form-item><el-form-item label="话术选择"><el-radio-group v-model="ruleForm.replyMode"><el-radio-button value="random">随机</el-radio-button><el-radio-button value="sequence">轮换</el-radio-button></el-radio-group></el-form-item><el-checkbox v-model="ruleForm.ignoreCase">忽略大小写</el-checkbox><el-checkbox v-model="ruleForm.perUserOnce">每个用户只回复一次</el-checkbox><div class="template-help">支持 {nickname}、{content}、{gift}、{count}、{level}、{online}、{time} 和 <code v-text="'{{老板大气|感谢支持}}'"></code> 随机话术。</div></el-form></div>
      <template #footer><el-button @click="ruleDialog = false">取消</el-button><el-button type="primary" @click="saveRule">保存规则</el-button></template>
    </el-dialog>
  </div>
</template>
