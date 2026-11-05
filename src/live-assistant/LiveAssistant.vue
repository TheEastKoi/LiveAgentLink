<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api } from "../api";
import { SpeechQueue } from "../speech";
import GamesPanel from "./GamesPanel.vue";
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

const props = defineProps<{ globalEnabled: boolean; rehearsal: boolean }>();
const emit = defineEmits<{
  "update:rehearsal": [value: boolean];
  status: [value: { connected: boolean; online: number; tokens: number; replied: number }];
}>();

const section = ref<"live" | "rules" | "ai" | "songs" | "games" | "audience" | "settings">("live");
const sections = [
  { id: "live" as const, label: "直播事件" },
  { id: "rules" as const, label: "回复规则" },
  { id: "ai" as const, label: "AI 与语音" },
  { id: "songs" as const, label: "弹幕点歌" },
  { id: "games" as const, label: "互动玩法" },
  { id: "audience" as const, label: "观众与暖场" },
  { id: "settings" as const, label: "风控与设置" },
];
const config = ref<AssistantConfig>(createDefaultAssistantConfig());
const bridge = ref<BridgeInfo>({ address: "", token: "" });
const apiKey = ref("");
const ready = ref(false);
const events = ref<AssistantEvent[]>([]);
const records = ref<{ id: string; time: string; kind: string; text: string; detail: string }[]>([]);
const audience = ref<AudienceRecord[]>([]);
const songState = ref<SongSnapshot>({ current: null, queue: [], elapsedMs: 0, lastError: "" });
const songQuery = ref("晴天");
const songBusy = ref(false);
const online = ref(0);
const cumulative = ref(0);
const replied = ref(0);
const tokenUsed = ref(0);
const lastFrameAt = ref(0);
const currentTabId = ref(0);
const pageTitle = ref("");
const pageHasInput = ref(false);
const eventFilter = ref<"all" | AssistantEvent["type"]>("all");
const aiTesting = ref(false);
const aiPreview = ref("");
const clock = ref(Date.now());
let frameChain: Promise<void> = Promise.resolve();
let saveTimer = 0;
let clockTimer = 0;
let warmupTimer = 0;
let unlistenFrame: UnlistenFn | undefined;
let unlistenPage: UnlistenFn | undefined;
let unlistenResult: UnlistenFn | undefined;
let unlistenTts: UnlistenFn | undefined;

const connected = computed(() => lastFrameAt.value > 0 && clock.value - lastFrameAt.value < 15000);
const filteredEvents = computed(() =>
  eventFilter.value === "all" ? events.value : events.value.filter((event) => event.type === eventFilter.value),
);
const activeRules = computed(() => config.value.rules.filter((rule) => rule.enabled).length);
const speechQueue = new SpeechQueue({
  onStart: () => {},
  onIdle: () => {},
  onError: (message) => addRecord("error", "TTS 播报失败", message),
});

function addRecord(kind: string, text: string, detail = ""): void {
  records.value.unshift({ id: uid("record"), time: fmtClock(Date.now()), kind, text, detail });
  if (records.value.length > 200) records.value.length = 200;
}

function saveConfig(): void {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void api.saveAssistantConfig(config.value).catch((error) => addRecord("error", "助手配置保存失败", String(error)));
  }, 250);
}

async function bindRoom(): Promise<void> {
  const normalized = normalizeRoomUrl(config.value.roomUrl);
  if (!normalized) {
    ElMessage.error("请输入有效的 https://live.douyin.com/房间号 地址");
    return;
  }
  config.value.roomUrl = normalized;
  try {
    await api.saveAssistantConfig(config.value);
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
  events.value.unshift(event);
  if (events.value.length > 200) events.value.length = 200;
  if (event.stats) {
    online.value = event.stats.online || online.value;
    cumulative.value = event.stats.cumulative || cumulative.value;
  }
  if (event.controlStatus === 0) addRecord("event", "直播控制", "检测到直播结束状态");
  try {
    const result = await api.processAssistantEvent(event, tabId, simulated);
    tokenUsed.value = result.tokenUsed;
    for (const record of result.records) {
      addRecord(record.status, record.ruleName, record.text || record.detail);
      if (["rehearsal", "queued"].includes(record.status)) replied.value += 1;
    }
    audience.value = await api.listAudience();
  } catch (error) {
    addRecord("error", "事件处理失败", String(error));
  }
}

function processFrame(frame: DecodedFrame): Promise<void> {
  pageTitle.value = frame.title;
  currentTabId.value = frame.tabId;
  if (frame.events.length) lastFrameAt.value = Date.now();
  for (const method of frame.unknown) addRecord("warning", "未知协议消息已跳过", method);
  return frame.events.reduce(
    (chain, event) => chain.then(() => processEvent(event, frame.tabId)),
    Promise.resolve(),
  );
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
  } catch (error) {
    addRecord("error", "暖场调度失败", String(error));
  }
}

async function testAi(): Promise<void> {
  aiTesting.value = true;
  aiPreview.value = "";
  try {
    await api.setAssistantApiKey(apiKey.value);
    const result = await api.testAssistantAi();
    tokenUsed.value = result.tokenUsed;
    aiPreview.value = result.records[0]?.text || "AI 返回内容为空";
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    aiTesting.value = false;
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
  const index = config.value.rules.findIndex((item) => item.id === rule.id);
  if (index >= 0) config.value.rules[index] = rule;
  else config.value.rules.push(rule);
  ruleDialog.value = false;
  saveConfig();
}

async function removeRule(rule: AssistantRule): Promise<void> {
  await ElMessageBox.confirm(`确定删除“${rule.name}”吗？`, "删除规则", { type: "warning" });
  config.value.rules = config.value.rules.filter((item) => item.id !== rule.id);
}

function moveRule(index: number, offset: number): void {
  const target = index + offset;
  if (target < 0 || target >= config.value.rules.length) return;
  const [rule] = config.value.rules.splice(index, 1);
  config.value.rules.splice(target, 0, rule);
}

function exportConfig(): void {
  downloadText(`live-agent-assistant-${Date.now()}.json`, JSON.stringify(config.value, null, 2));
}

watch(config, saveConfig, { deep: true });
watch(apiKey, (key) => { void api.setAssistantApiKey(key); });
watch([connected, online, tokenUsed, replied], () => {
  emit("status", { connected: connected.value, online: online.value, tokens: tokenUsed.value, replied: replied.value });
});

onMounted(async () => {
  try {
    const [saved, bridgeInfo, savedAudience, savedSongs] = await Promise.all([
      api.getAssistantConfig(),
      api.getBridgeInfo(),
      api.listAudience(),
      api.songSnapshot(),
    ]);
    bridge.value = bridgeInfo;
    audience.value = savedAudience;
    songState.value = savedSongs;
    config.value = { ...createDefaultAssistantConfig(), ...(saved as AssistantConfig) };
    ready.value = true;
    unlistenFrame = await listen<DecodedFrame>("assistant-events", (event) => {
      frameChain = frameChain.then(() => processFrame(event.payload));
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
    clockTimer = window.setInterval(() => { clock.value = Date.now(); }, 5000);
    warmupTimer = window.setInterval(() => { void runAssistantTick(); }, 5000);
  } catch (error) {
    addRecord("error", "助手初始化失败", String(error));
  }
});

onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  clearInterval(clockTimer);
  clearInterval(warmupTimer);
  speechQueue.stop();
  unlistenFrame?.();
  unlistenPage?.();
  unlistenResult?.();
  unlistenTts?.();
});
</script>

<template>
  <div class="assistant-shell">
    <div class="assistant-summary">
      <div class="assistant-connection" :class="{ online: connected }"><span /><strong>{{ connected ? "真实直播间已连接" : "等待直播间事件" }}</strong><small>{{ pageTitle || "请先安装扩展并打开绑定的直播间" }}</small></div>
      <div class="assistant-switches"><label>自动回复 <el-switch v-model="config.autoReply" /></label><label>演练模式 <el-switch :model-value="rehearsal" @change="emit('update:rehearsal', Boolean($event))" /></label><label>TTS <el-switch v-model="config.ttsEnabled" /></label></div>
    </div>
    <div class="assistant-section-tabs"><button v-for="item in sections" :key="item.id" type="button" :class="{ active: section === item.id }" @click="section = item.id">{{ item.label }}</button><span>{{ activeRules }} 条规则启用</span></div>

    <template v-if="section === 'live'">
      <div class="assistant-stats"><div><span>在线观众</span><strong>{{ fmtNumber(online) }}</strong></div><div><span>累计观看</span><strong>{{ fmtNumber(cumulative) }}</strong></div><div><span>收到事件</span><strong>{{ events.length }}</strong></div><div><span>已回复</span><strong>{{ replied }}</strong></div></div>
      <div class="assistant-live-grid">
        <section class="panel assistant-events-panel">
          <div class="panel-header"><div><h2 class="panel-title">实时弹幕流</h2><p class="panel-subtitle">只处理绑定的我的直播间，超过 20 秒的旧消息不会自动回复</p></div><el-select v-model="eventFilter" size="small" style="width: 112px"><el-option value="all" label="全部事件" /><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /></el-select><el-button size="small" @click="exportEvents">导出 CSV</el-button></div>
          <div v-if="filteredEvents.length" class="assistant-event-list"><div v-for="event in filteredEvents" :key="event.id" class="assistant-event" :class="`type-${event.type}`"><span class="event-time">{{ fmtClock(event.ts) }}</span><div class="event-avatar">{{ event.user?.nickname?.slice(0, 1) || "间" }}</div><div><div class="event-user"><strong>{{ event.user?.nickname || "直播间" }}</strong><span>{{ event.type }}</span></div><p>{{ eventText(event) }}</p></div></div></div>
          <div v-else class="assistant-empty"><strong>还没有直播事件</strong><p>完成右侧连接步骤，或使用演练按钮验证规则</p></div>
        </section>
        <aside class="assistant-side">
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">连接我的直播间</h2><p class="panel-subtitle">主播模式隔离，避免误操作其他房间</p></div></div><div class="panel-body"><label class="form-label">我的直播间链接或房间号</label><div class="room-input"><el-input v-model="config.roomUrl" placeholder="https://live.douyin.com/房间号" /><el-button type="primary" @click="bindRoom">绑定</el-button></div><div class="bridge-info"><span>扩展桥接</span><code>{{ bridge.address }}</code><el-button size="small" @click="copyBridge">复制地址与令牌</el-button></div><ol class="setup-steps"><li>在 Chrome/Edge 加载项目根目录的 <code>extension</code></li><li>点击扩展图标，粘贴地址和令牌并保存</li><li>登录主播账号，打开绑定的直播间并刷新</li></ol><div class="page-input-status" :class="{ ok: pageHasInput }">{{ pageHasInput ? "已检测到评论输入框，可执行页面发送" : "尚未检测到评论输入框" }}</div></div></section>
          <section class="panel"><div class="panel-header"><div><h2 class="panel-title">安全演练</h2><p class="panel-subtitle">走真实规则、限流和 TTS，不真实发送</p></div></div><div class="panel-body"><div class="simulation-buttons"><el-button @click="simulate('chat')">模拟弹幕</el-button><el-button @click="simulate('gift')">模拟礼物</el-button><el-button @click="simulate('member')">模拟进场</el-button></div><p class="field-help">请保持演练模式开启。关闭演练后，模拟事件仍禁止公屏发送。</p></div></section>
        </aside>
      </div>
    </template>

    <template v-if="section === 'rules'">
      <section class="panel"><div class="panel-header"><div><h2 class="panel-title">自动回复规则</h2><p class="panel-subtitle">按列表顺序匹配，支持关键词、正则、礼物过滤、冷却和每人一次</p></div><el-button type="primary" @click="editRule()">新建规则</el-button></div><div class="assistant-rule-list"><div v-for="(rule, index) in config.rules" :key="rule.id" class="assistant-rule"><el-switch v-model="rule.enabled" /><div class="rule-main"><strong>{{ rule.name }}</strong><p>{{ rule.scope }} · {{ rule.matchMode }} · 冷却 {{ rule.cooldownSec }} 秒</p><span>{{ rule.patterns.join(" / ") || "不限制关键词" }} → {{ rule.replies[0] || "未配置话术" }}</span></div><div class="rule-actions"><el-button text @click="moveRule(index, -1)">上移</el-button><el-button text @click="moveRule(index, 1)">下移</el-button><el-button text type="primary" @click="editRule(rule)">编辑</el-button><el-button text type="danger" @click="removeRule(rule)">删除</el-button></div></div></div></section>
    </template>

    <template v-if="section === 'ai'">
      <div class="assistant-ai-grid"><section class="panel"><div class="panel-header"><div><h2 class="panel-title">OpenAI 兼容模型</h2><p class="panel-subtitle">支持 DeepSeek、Ollama、LM Studio 等；Key 仅保留在本次运行</p></div><span class="soft-badge">真实调用</span></div><div class="panel-body"><div class="form-block"><label class="form-label">接口 Base URL</label><el-input v-model="config.aiBaseUrl" placeholder="https://api.deepseek.com/v1" /></div><div class="form-block"><label class="form-label">模型</label><el-input v-model="config.aiModel" placeholder="deepseek-chat" /></div><div class="form-block"><label class="form-label">API Key（不写盘、不导出）</label><el-input v-model="apiKey" type="password" show-password placeholder="本地模型可留空" /></div><div class="form-block"><label class="form-label">回复模式</label><el-radio-group v-model="config.aiMode"><el-radio-button value="fallback">规则未命中时</el-radio-button><el-radio-button value="always">所有弹幕 AI 优先</el-radio-button></el-radio-group></div><el-switch v-model="config.aiEnabled" active-text="启用 AI 回复" /><el-button class="test-ai" type="primary" :loading="aiTesting" @click="testAi">真实测试 AI</el-button><div v-if="aiPreview" class="ai-preview">{{ aiPreview }}</div></div></section><section class="panel"><div class="panel-header"><div><h2 class="panel-title">人设与安全约束</h2><p class="panel-subtitle">系统会自动附加长度、密钥和内容安全限制</p></div></div><div class="panel-body"><el-input v-model="config.aiSystemPrompt" type="textarea" :rows="11" resize="none" /><div class="token-usage"><span>本次 Token 消耗</span><strong>{{ tokenUsed }}</strong></div><p class="field-help">AI 调用仍受全局间隔、每分钟上限和单用户限流约束。AI 失败只记录错误，不会发送空内容。</p></div></section></div>
    </template>

    <template v-if="section === 'games'">
      <GamesPanel />
    </template>

    <template v-if="section === 'songs'">
      <div class="assistant-settings-grid">
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">点歌设置与测试</h2><p class="panel-subtitle">Rust 搜索 QQ 音乐并调用本机客户端；测试会真实播放音乐</p></div><el-switch v-model="config.songEnabled" active-text="启用" /></div><div class="panel-body"><div class="form-block"><label class="form-label">弹幕命令前缀</label><el-input v-model="config.songPrefix" /></div><div class="settings-form"><label>每首最少播放<el-input-number v-model="config.songMinPlaySec" :min="10" :max="300" /><span>秒</span></label></div><div class="form-block"><label class="form-label">插队礼物（逗号分隔）</label><el-input v-model="config.songPriorityGifts" /></div><label class="form-label">测试歌曲</label><div class="room-input"><el-input v-model="songQuery" placeholder="歌名 / 歌手 歌名" /><el-button type="primary" :loading="songBusy" @click="requestSong">真实点歌</el-button></div><p class="field-help">观众发送“{{ config.songPrefix }} 晴天”。点歌播放不受演练模式影响，请注意系统音量与音乐版权。</p></div></section>
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">正在播放与队列</h2><p class="panel-subtitle">{{ songState.queue.length }} 首等待 · 已播放 {{ Math.floor(songState.elapsedMs / 1000) }} 秒</p></div><el-button :disabled="!songState.current" @click="skipSong">下一首</el-button></div><div class="panel-body"><div v-if="songState.current" class="song-now"><img v-if="songState.current.cover" :src="songState.current.cover" alt="专辑封面" /><div><strong>{{ songState.current.title }}</strong><p>{{ songState.current.artist }}</p><span>点歌人：{{ songState.current.requestedBy || "主播测试" }}</span></div></div><div v-else class="assistant-empty compact">暂无正在播放的歌曲</div><div class="song-queue"><div v-for="(song,index) in songState.queue" :key="`${song.id}-${index}`"><span>{{ index + 1 }}</span><strong>{{ song.title }} · {{ song.artist }}</strong><small>{{ song.requestedBy }}</small></div></div></div></section>
      </div>
    </template>

    <template v-if="section === 'audience'">
      <div class="assistant-settings-grid">
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">自动暖场</h2><p class="panel-subtitle">Rust 按安静时长、在线人数、最小间隔和每小时上限调度</p></div><el-switch v-model="config.warmupEnabled" /></div><div class="panel-body"><div class="settings-form"><label>无人说话等待<el-input-number v-model="config.warmupIdleSec" :min="10" :max="600" /><span>秒</span></label><label>人少阈值<el-input-number v-model="config.warmupLowViewerThreshold" :min="0" :max="100" /><span>人</span></label><label>人少时等待<el-input-number v-model="config.warmupLowViewerSec" :min="10" :max="600" /><span>秒</span></label><label>两次暖场间隔<el-input-number v-model="config.warmupMinIntervalSec" :min="30" :max="3600" /><span>秒</span></label><label>每小时最多<el-input-number v-model="config.warmupMaxPerHour" :min="1" :max="60" /><span>条</span></label></div><label class="form-label">自定义暖场语（每行一条）</label><el-input :model-value="config.warmupPresets.join('\n')" type="textarea" :rows="4" @update:model-value="config.warmupPresets = splitLines(String($event))" /></div></section>
        <section class="panel"><div class="panel-header"><div><h2 class="panel-title">观众亲密度与记忆</h2><p class="panel-subtitle">按抖音 ID 保存到 SQLite，跨场次保留；问“还记得我吗”可触发记忆回复</p></div><span class="soft-badge">{{ audience.length }} 人</span></div><el-table :data="audience" max-height="410"><el-table-column label="观众" min-width="130"><template #default="{ row }"><strong>{{ row.nickname }}</strong></template></el-table-column><el-table-column label="等级" width="110"><template #default="{ row }"><span class="event-pill">Lv.{{ row.level }} {{ row.title }}</span></template></el-table-column><el-table-column prop="points" label="积分" width="80" /><el-table-column label="连续到场" width="90"><template #default="{ row }">{{ row.streak }} 天</template></el-table-column><el-table-column label="最近记忆" min-width="230"><template #default="{ row }">{{ row.memories[row.memories.length - 1] || "暂无互动记忆" }}</template></el-table-column></el-table></section>
      </div>
    </template>

    <template v-if="section === 'settings'">
      <div class="assistant-settings-grid"><section class="panel"><div class="panel-header"><div><h2 class="panel-title">发送风控</h2><p class="panel-subtitle">所有规则与 AI 回复共用，Rust 队列最多 20 条</p></div></div><div class="panel-body"><div class="settings-form"><label>全局发送间隔<el-input-number v-model="config.replyCooldownMs" :min="3000" :step="500" /><span>毫秒</span></label><label>每分钟最多回复<el-input-number v-model="config.maxRepliesPerMin" :min="1" :max="60" /><span>条</span></label><label>同一用户每分钟<el-input-number v-model="config.maxRepliesPerUserPerMin" :min="1" :max="20" /><span>条</span></label><label>单条回复字数<el-input-number v-model="config.maxReplyChars" :min="10" :max="100" /><span>字</span></label><label>单事件最多规则<el-input-number v-model="config.maxRulesPerEvent" :min="1" :max="3" /><span>条</span></label></div><el-checkbox v-model="config.blockSelfEcho">忽略自己回复的回显</el-checkbox></div></section><section class="panel"><div class="panel-header"><div><h2 class="panel-title">身份与过滤</h2><p class="panel-subtitle">避免主播自问自答及不良内容触发</p></div></div><div class="panel-body"><div class="form-block"><label class="form-label">我的昵称</label><el-input v-model="config.myNickname" /></div><div class="form-block"><label class="form-label">我的用户 ID（更精确）</label><el-input v-model="config.myUserId" /></div><div class="form-block"><label class="form-label">屏蔽关键词（每行一个）</label><el-input :model-value="config.blockedKeywords.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedKeywords = splitLines(String($event))" /></div><div class="form-block"><label class="form-label">忽略用户（昵称或 ID，每行一个）</label><el-input :model-value="config.blockedUsers.join('\n')" type="textarea" :rows="3" @update:model-value="config.blockedUsers = splitLines(String($event))" /></div><el-button @click="exportConfig">导出配置（不含 Key）</el-button></div></section></div>
      <section class="panel records-panel"><div class="panel-header"><div><h2 class="panel-title">回复与运行记录</h2><p class="panel-subtitle">演练、排队、发送成功、限流和错误均在这里显示</p></div><el-button text @click="records = []">清空</el-button></div><div class="assistant-records"><div v-for="record in records" :key="record.id" :class="record.kind"><time>{{ record.time }}</time><div><strong>{{ record.text }}</strong><p>{{ record.detail }}</p></div></div></div></section>
    </template>

    <el-dialog v-model="ruleDialog" :title="ruleForm.name" width="680px" append-to-body>
      <div class="rule-form-grid"><el-form label-position="top"><el-form-item label="规则名称"><el-input v-model="ruleForm.name" /></el-form-item><el-form-item label="事件类型"><el-select v-model="ruleForm.scope" class="full-width"><el-option value="chat" label="弹幕" /><el-option value="gift" label="礼物" /><el-option value="member" label="进场" /><el-option value="follow" label="关注" /><el-option value="like" label="点赞" /><el-option value="any" label="任意事件" /></el-select></el-form-item><el-form-item label="匹配方式"><el-select v-model="ruleForm.matchMode" class="full-width"><el-option value="contains" label="包含关键词" /><el-option value="exact" label="完全等于" /><el-option value="prefix" label="前缀" /><el-option value="regex" label="正则表达式" /><el-option value="any" label="不限制" /></el-select></el-form-item><el-form-item label="关键词 / 正则（每行一个）"><el-input v-model="patternsText" type="textarea" :rows="3" /></el-form-item><el-form-item label="回复话术（每行一条，支持 {nickname} 等变量）"><el-input v-model="repliesText" type="textarea" :rows="5" /></el-form-item><el-form-item v-if="ruleForm.scope === 'gift'" label="限定礼物名（每行一个）"><el-input v-model="giftNamesText" type="textarea" :rows="2" /></el-form-item></el-form><el-form label-position="top"><el-form-item label="同一用户冷却（秒）"><el-input-number v-model="ruleForm.cooldownSec" :min="0" :max="3600" /></el-form-item><el-form-item label="规则每分钟上限"><el-input-number v-model="ruleForm.maxPerMin" :min="0" :max="600" /></el-form-item><el-form-item label="最少礼物数量"><el-input-number v-model="ruleForm.minGiftCount" :min="0" /></el-form-item><el-form-item label="最少点赞数量"><el-input-number v-model="ruleForm.minLikeCount" :min="1" /></el-form-item><el-form-item label="话术选择"><el-radio-group v-model="ruleForm.replyMode"><el-radio-button value="random">随机</el-radio-button><el-radio-button value="sequence">轮换</el-radio-button></el-radio-group></el-form-item><el-checkbox v-model="ruleForm.ignoreCase">忽略大小写</el-checkbox><el-checkbox v-model="ruleForm.perUserOnce">每个用户只回复一次</el-checkbox><div class="template-help">支持 {nickname}、{content}、{gift}、{count}、{level}、{online}、{time} 和 <code v-text="'{{老板大气|感谢支持}}'"></code> 随机话术。</div></el-form></div>
      <template #footer><el-button @click="ruleDialog = false">取消</el-button><el-button type="primary" @click="saveRule">保存规则</el-button></template>
    </el-dialog>
  </div>
</template>
