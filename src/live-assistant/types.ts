import type { ActingPlan } from "../avatar/acting/types";

export type PlatformKind = "douyin" | "tiktok" | "bilibili" | "xiaohongshu" | "mock";

export type AssistantEventType =
  | "chat"
  | "gift"
  | "gift_combo"
  | "member"
  | "follow"
  | "like"
  | "stats"
  | "control"
  | "share"
  | "subscribe";

export interface GiftComboInfo {
  id: string;
  name: string;
  repeatCount: number;
  repeatEnd: boolean;
  diamondValue: number;
}

export interface SubscribeInfo {
  tier: string;
  months: number;
  label: string;
}

export interface AssistantUser {
  id: string;
  nickname: string;
  avatar?: string;
  level?: number;
  followStatus?: number;
  fansClub?: string | null;
}

export interface AssistantEvent {
  id: string;
  type: AssistantEventType;
  method: string;
  ts: number;
  roomId: string;
  platform?: PlatformKind;
  content?: string | null;
  canReply: boolean;
  user: AssistantUser | null;
  gift?: { id: string; name: string; count: number; completed: boolean; diamondCount: number } | null;
  combo?: GiftComboInfo | null;
  member?: { count: number; actionDescription: string } | null;
  like?: { count: number; total: number } | null;
  stats?: { online: number; cumulative: number; text: string } | null;
  subscribe?: SubscribeInfo | null;
  controlStatus?: number | null;
}

export interface DecodedFrame {
  events: AssistantEvent[];
  unknown: string[];
  pageUrl: string;
  title: string;
  socketUrl: string;
  tabId: number;
}

export interface PageEnvelope {
  pageUrl: string;
  title: string;
  hasInput: boolean;
  tabId: number;
  wsOpen?: boolean;
  wsUrl?: string;
}

export interface DanmakuStatus {
  state: "connecting" | "connected" | "disconnected" | string;
  detail: string;
}

export type RuleScope = "chat" | "gift" | "member" | "follow" | "like" | "level_up" | "any";
export type MatchMode = "contains" | "exact" | "prefix" | "regex" | "any";

/** 互动场景：保留全部确定性控制，命中后由 AI 现场生成正文 */
export interface AssistantRule {
  id: string;
  name: string;
  enabled: boolean;
  scope: RuleScope;
  matchMode: MatchMode;
  ignoreCase: boolean;
  patterns: string[];
  /** 该场景的 AI 生成目标说明 */
  aiPrompt: string;
  /** 覆盖默认来源优先级（主播 P0 不可被覆盖） */
  priority: TaskPriority | null;
  cooldownSec: number;
  perUserOnce: boolean;
  maxPerMin: number;
  giftNames: string[];
  minGiftCount: number;
  minLikeCount: number;
  note: string;
}

export type TaskSource =
  | "host"
  | "chat"
  | "gift"
  | "member"
  | "follow"
  | "like"
  | "level_up"
  | "warmup"
  | "song"
  | "game"
  | "system"
  | "chat_readback";

export type TaskPriority = "p0" | "p1" | "p2" | "p3" | "p4";

export type TaskStatus =
  | "queued"
  | "generating"
  | "ready"
  | "dispatching"
  | "speaking"
  | "completed"
  | "failed"
  | "cancelled"
  | "dropped";

export type DropReason =
  | "duplicate_event"
  | "expired"
  | "same_user_superseded"
  | "warmup_obsolete"
  | "capacity_preempted"
  | "queue_full_rejected"
  | "budget_exceeded"
  | "live_ended";

export type CancelReason = "cancelled_by_host" | "stopped_by_host" | "live_ended";

export type OutputKind = "public" | "subtitle" | "tts" | "avatar";

export type OutputStatus = "started" | "pending" | "ok" | "failed" | "skipped";

export interface AudienceTarget {
  userId: string;
  nicknameSnapshot: string;
}

export interface DispatchContextSnapshot {
  tabId: number;
  simulated: boolean;
}

/** 各来源输出策略：提交任务时显式构造，无全局默认值 */
export interface OutputPolicy {
  publicScreen: boolean;
  subtitle: boolean;
  tts: boolean;
  avatar: boolean;
}

export interface Performance {
  emotion: string;
  expression?: string | null;
  motion?: string | null;
  dance?: string | null;
  intensity: number;
  acting?: ActingPlan | null;
}

/** 某皮肤的「允许 AI 使用」表演清单（v1 空数组 = 全部允许；v2 显式带 emotions/gestures/dances 时按列表严格过滤） */
export interface AiPerformanceAllow {
  motions: string[];
  expressions: string[];
  emotions?: string[] | null;
  gestures?: string[] | null;
  dances?: string[] | null;
}

export interface DropDisposition {
  reason: DropReason;
  detail: string;
  replacedByTaskId?: string | null;
  droppedAt: number;
}

export interface OutputRecord {
  output: OutputKind;
  status: OutputStatus;
  detail: string;
  updatedAt: number;
}

export interface GenerationContextSnapshot {
  eventType: string;
  triggerKind: string;
  giftName?: string | null;
  giftCount?: number | null;
  likeCount?: number | null;
  level?: number | null;
  memberTargets: AudienceTarget[];
  sceneName?: string | null;
  sceneAiPrompt?: string | null;
  warmupReason?: string | null;
}

export interface QueueTask {
  taskId: string;
  roomId: string;
  eventId?: string | null;
  sceneId?: string | null;
  source: TaskSource;
  priority: TaskPriority;
  enqueueSeq: number;
  createdAt: number;
  readyAt?: number | null;
  notAfter?: number | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  /** 入队快照，不可变 */
  targets: AudienceTarget[];
  triggerText: string;
  dispatchContext: DispatchContextSnapshot;
  generationContext: GenerationContextSnapshot;
  /** AI 生成后回填；主播/系统任务入队即 ready */
  text?: string | null;
  performance?: Performance | null;
  status: TaskStatus;
  outputPolicy: OutputPolicy;
  hostInsertMode?: "next" | null;
  attempt: number;
  lastError?: string | null;
  disposition?: DropDisposition | null;
  cancelReason?: CancelReason | null;
  cancelDetail?: string | null;
  cancelledAt?: number | null;
  outputs: OutputRecord[];
  tokens: number;
}

/** 简易日志：终态任务即删，只留一行可核对的结果/原因 */
export interface QueueLogEntry {
  at: number;
  /** completed | failed | cancelled | dropped | note */
  kind: string;
  line: string;
}

export interface ReplyQueueSnapshot {
  paused: boolean;
  current?: QueueTask | null;
  /** 已排序：ready → generating → queued，前端不做二次排序 */
  waiting: QueueTask[];
  /** 简易日志，最新在前，有界（终态任务本体已删除，不占内存） */
  log: QueueLogEntry[];
  capacity: number;
  totalCount: number;
  countsByPriority: [TaskPriority, number][];
  todayCompleted: number;
  todayDropped: number;
}

export interface SourceTtls {
  chat: number;
  gift: number;
  member: number;
  follow: number;
  like: number;
  levelUp: number;
  warmup: number;
  song: number;
  game: number;
  system: number;
  chatReadback: number;
}

export interface OutputTimeouts {
  publicMs: number;
  ttsMs: number;
  subtitleMs: number;
  avatarMs: number;
}

export interface ReplyQueueSettings {
  capacity: number;
  /** 简易日志保留条数（终态任务本体即删） */
  logLen: number;
  perUserWaitingLimit: number;
  mergeSameUserChat: boolean;
  perUserOverflow: "supersede_oldest" | "reject_new";
  ttls: SourceTtls;
  outputTimeouts: OutputTimeouts;
  sessionCallBudget: number;
  sessionTokenBudget: number;
}

export interface HostEnqueueResult {
  taskId: string;
  position: number;
}

/** 统一主题：内置本地（builtin）/ 自定义文本（text）/ AI 资讯收集（news）同一形态 */
export interface TopicConfig {
  id: string;
  /** text 主题的名称即话题内容 */
  name: string;
  /** 弹幕关键词命中判断（命中后回复可引用该主题条目/内容；builtin 不用） */
  keywords: string[];
  enabled: boolean;
  /** 暖场话题挑选权重（0-100，0 = 不参与暖场挑选） */
  weight: number;
  /** builtin | text | news */
  kind: string;
}

/** AI 资讯收集设置（阶段四）：不依赖新闻 API，用 AI 配置的统一模型检索整理条目；
 * topics 为统一主题列表，收集只处理 kind=news 的主题 */
export interface NewsCollectorConfig {
  autoCollect: boolean;
  intervalMin: number;
  entryTtlHours: number;
  maxEntriesPerTopic: number;
  topics: TopicConfig[];
}

/** 收集到的资讯条目（与 Rust FactCard 对应） */
export interface NewsFactCard {
  id: string;
  category: string;
  title: string;
  summary: string;
  source: string;
  sourceUrl: string;
  publishedAt: number;
  fetchedAt: number;
  expiresAt: number;
}

export interface NewsTopicRunStatus {
  lastRunAt: number;
  lastOkAt: number;
  lastError: string | null;
  running: boolean;
}

export interface NewsTopicSnapshot {
  topic: TopicConfig;
  status: NewsTopicRunStatus;
  entries: NewsFactCard[];
}

export interface AssistantConfig {
  roomUrl: string;
  myNickname: string;
  myUserId: string;
  autoReply: boolean;
  blockedKeywords: string[];
  blockedUsers: string[];
  replyCooldownMs: number;
  maxRepliesPerMin: number;
  maxRepliesPerUserPerMin: number;
  maxReplyChars: number;
  maxRulesPerEvent: number;
  blockSelfEcho: boolean;
  rules: AssistantRule[];
  /** AI 回复始终允许（API 配置好后即生效），仅语音是否播报由 aiTtsEnabled 控制 */
  aiBaseUrl: string;
  aiModel: string;
  aiSystemPrompt: string;
  /** AI 互动总开关：关闭时不生成任何 AI 回复与主动暖场（顶部开关区控制） */
  interactionEnabled: boolean;
  /** 公屏输出开关：开启后 AI 回复才发到聊天公屏；关闭时只上字幕插件与 TTS（默认关闭） */
  aiPublicScreenEnabled: boolean;
  /** 各陪伴风格独立的主播人设与回复边界提示词（key=风格；缺省回落 aiSystemPrompt） */
  personaPrompts: Record<string, string>;
  /** 各陪伴风格的开场白/口头禅（每行一条） */
  personaCatchphrases: Record<string, string[]>;
  /** 各陪伴风格的回复字数上限（0 = 跟随全局 maxReplyChars） */
  personaMaxChars: Record<string, number>;
  /** 各陪伴风格的 TTS 音色（Edge TTS voice 名；空 = 跟随全局设置） */
  personaTtsVoices: Record<string, string>;
  /** 观众称呼方式（如「家人们」），注入人设；留空则不固定称呼 */
  audienceAddress: string;
  /** 不主动聊的话题/禁区，观众提到时委婉带过 */
  avoidTopics: string;
  ttsEnabled: boolean;
  aiTtsEnabled: boolean;
  readAllChat: boolean;
  /** 弹幕播报最大频率（条/分钟），0 表示不限制 */
  readRatePerMin: number;
  /** 主动暖场开关（由旧机械/AI 暖场迁移合并） */
  warmupEnabled: boolean;
  /** 主动暖场 TTS 开关 */
  warmupTtsEnabled: boolean;
  /** 直播场景描述（人格/场景设定，暖场与 AI 回复统一注入 system prompt） */
  liveScenario: string;
  warmupIdleSec: number;
  warmupLowViewerThreshold: number;
  warmupLowViewerSec: number;
  warmupMinIntervalSec: number;
  warmupMaxPerHour: number;
  /** 陪伴风格预设：balanced/emotional/entertainment/worker */
  companionStyle: string;
  /** 自定义补充 Prompt */
  companionCustomPrompt: string;
  /** AI 资讯收集与统一主题列表（阶段四：builtin/text/news 混合） */
  newsCollector: NewsCollectorConfig;
  /** AI 语义表演开关（阶段二启用） */
  aiPerformanceEnabled: boolean;
  songEnabled: boolean;
  songPrefix: string;
  songMinPlaySec: number;
  /** 播放模式：player=本机音乐进程播原唱；sing=应用内播放并驱动 Live2D 演唱 */
  songFullPlay: boolean;
  /** 没人点歌时自动播放歌单 */
  /** 自动播放用的 QQ 音乐歌单 id / 链接 */
  songPlaylistId: string;
  /** 自动播放随机顺序 */
  songListenKeywords: string;
  songSingKeywords: string;
  /** 演唱引擎地址（Applio/RVC 适配层，兼容原 so-vits-svc 协议），留空则播原唱只对口型 */
  svcBaseUrl: string;
  /** 演唱说话人 */
  svcSpk: string;
  /** 演唱音调升降（半音） */
  svcPitch: number;
  /** 弹幕来源：direct=软件直连抖音弹幕服务器（无需浏览器插件）；extension=浏览器插件 */
  danmakuSource: "direct" | "extension";
  /** Phase 3：多语种自动识别与对应语种回复 */
  multilingualAutoReply: boolean;
  /** Phase 3：开启跨语种字幕附带中文/英文双语副行 */
  bilingualSubtitle: boolean;
  /** Phase 3：亲密度称号与模板语种预设（zh / en / sg_bilingual） */
  localePreset: "zh" | "en" | "sg_bilingual";
  /** Phase 3：点歌曲库来源（qq / local_safe 无版权安全曲库） */
  musicProviderMode: "qq" | "local_safe";
  /** Phase 3：副歌高潮快唱模式 */
  chorusHighlightEnabled: boolean;
  /** Phase 3：默认副歌快唱时长（毫秒） */
  chorusDefaultDurationMs: number;
  /** Phase 3：暖场闲置时自动开一局轻小游戏 */
  warmupAutoMinigame: boolean;
  configVersion: number;
}

/** 本地音源目录里的一个可演唱文件 */
export interface LocalSourceInfo {
  path: string;
  name: string;
  /** 目录里是否已有对应的 AI 成品（可直接播放，无需重新转换） */
  converted: boolean;
  highlightStartMs?: number;
  highlightDurationMs?: number;
}

export function createDefaultAssistantConfig(): AssistantConfig {
  return {
    roomUrl: "",
    myNickname: "",
    myUserId: "",
    autoReply: false,
    blockedKeywords: [],
    blockedUsers: [],
    replyCooldownMs: 3000,
    maxRepliesPerMin: 12,
    maxRepliesPerUserPerMin: 3,
    maxReplyChars: 60,
    maxRulesPerEvent: 1,
    blockSelfEcho: true,
    rules: [],
    aiBaseUrl: "https://api.deepseek.com/v1",
    aiModel: "deepseek-chat",
    aiSystemPrompt: "你是 LiveAgentLink 直播助手。回答自然亲切、简短准确，不要编造不确定的信息，不要生成广告、引流或违规内容。",
    interactionEnabled: true,
    aiPublicScreenEnabled: false,
    personaPrompts: {},
    personaCatchphrases: {},
    personaMaxChars: {},
    personaTtsVoices: {},
    audienceAddress: "",
    avoidTopics: "",
    ttsEnabled: true,
    aiTtsEnabled: true,
    readAllChat: false,
    readRatePerMin: 0,
    warmupEnabled: false,
    warmupTtsEnabled: false,
    liveScenario: "",
    warmupIdleSec: 90,
    warmupLowViewerThreshold: 10,
    warmupLowViewerSec: 45,
    warmupMinIntervalSec: 150,
    warmupMaxPerHour: 12,
    companionStyle: "balanced",
    companionCustomPrompt: "",
    newsCollector: {
      autoCollect: false,
      intervalMin: 30,
      entryTtlHours: 12,
      maxEntriesPerTopic: 10,
      topics: [
        {
          id: "esports",
          name: "英雄联盟电竞赛事",
          keywords: ["英雄联盟", "LOL", "LPL", "全球总决赛", "BLG", "TES"],
          enabled: true,
          weight: 40,
          kind: "news",
        },
        {
          id: "gaming",
          name: "游戏圈每日新闻",
          keywords: ["游戏", "新游", "版本更新", "更新公告", "攻略"],
          enabled: true,
          weight: 35,
          kind: "news",
        },
        {
          id: "ent",
          name: "娱乐热点",
          keywords: ["明星", "综艺", "电影", "电视剧", "八卦"],
          enabled: true,
          weight: 30,
          kind: "news",
        },
        {
          id: "tech",
          name: "科技数码",
          keywords: ["手机", "数码", "AI", "人工智能", "科技"],
          enabled: true,
          weight: 30,
          kind: "news",
        },
        {
          id: "sports",
          name: "体育快讯",
          keywords: ["足球", "NBA", "篮球", "比分", "比赛"],
          enabled: true,
          weight: 30,
          kind: "news",
        },
        {
          id: "history",
          name: "历史与历史上的今天",
          keywords: ["历史", "历史上的今天", "历史故事", "人文"],
          enabled: true,
          weight: 25,
          kind: "news",
        },
        {
          id: "emotion",
          name: "情感话题",
          keywords: ["情感", "感情", "恋爱", "心事", "烦恼"],
          enabled: true,
          weight: 30,
          kind: "news",
        },
      ],
    },
    aiPerformanceEnabled: false,
    songEnabled: false,
    songPrefix: "点歌",
    songMinPlaySec: 60,
    songFullPlay: false,
    songPlaylistId: "",
    songListenKeywords: "点歌,点一首,点首,来一首,来首,放一首,听一首",
    songSingKeywords: "唱一首,唱首,唱一下,来唱,唱",
    svcBaseUrl: "",
    svcSpk: "",
    svcPitch: 0,
    danmakuSource: "direct",
    multilingualAutoReply: false,
    bilingualSubtitle: false,
    localePreset: "zh",
    musicProviderMode: "qq",
    chorusHighlightEnabled: false,
    chorusDefaultDurationMs: 25000,
    warmupAutoMinigame: false,
    configVersion: 4,
  };
}

export interface BridgeInfo {
  address: string;
  token: string;
}

export interface ReplyResult {
  id: string;
  ok: boolean;
  method?: string;
  warning?: string;
  error?: string;
}

export interface AssistantDispatch {
  taskId?: string | null;
  ruleName: string;
  text: string;
  status: string;
  detail: string;
}

export interface AssistantProcessResult {
  records: AssistantDispatch[];
  tokenUsed: number;
}

export interface AudienceRecord {
  userId: string;
  nickname: string;
  points: number;
  level: number;
  title: string;
  dayKey: string;
  streak: number;
  followed: boolean;
  lastSeenAt: number;
  memories: string[];
}

/** 观众表格分页查询结果（后端整体过滤 + 排序后切片） */
export interface AudiencePage {
  total: number;
  items: AudienceRecord[];
}

export interface Song {
  id: string;
  songmid: string;
  title: string;
  artist: string;
  durationMs: number;
  cover: string;
  webUrl: string;
  requestedBy: string;
  requesterId: string;
  priority: boolean;
  playMode?: "player" | "sing";
  /** 本地音源路径；非空表示不通过 QQ 音乐下载 */
  localPath?: string;
  highlightStartMs?: number;
  highlightDurationMs?: number;
}

export interface SongSnapshot {
  current: Song | null;
  queue: Song[];
  elapsedMs: number;
  lastError: string;
}

export interface PersonaPreset {
  id: string;
  label: string;
  promptPatch: string;
  ttsOverride?: string | null;
  defaultDurationSec: number;
}

export interface PersonaModifier {
  id: string;
  label: string;
  promptPatch: string;
  ttsOverride?: string | null;
  startedAt: number;
  expiresAt: number;
}

export interface PersonaModifierSnapshot {
  presets: PersonaPreset[];
  active: PersonaModifier[];
}

export type MiniGameKind = "emoji_guess" | "trivia" | "twenty_questions";
export type MiniGameStatus = "idle" | "running" | "won" | "expired";

export interface MiniGameSnapshot {
  status: MiniGameStatus;
  kind?: MiniGameKind | null;
  prompt: string;
  hint: string;
  remainingSec: number;
  questionsUsed: number;
  winnerNickname?: string | null;
  revealedAnswer?: string | null;
}

export interface SafetyConfig {
  enabled: boolean;
  blockSlurs: boolean;
  sanitizeNicknames: boolean;
  customBlockedWords: string[];
}

export interface SafetyVerdict {
  allowed: boolean;
  reason?: string | null;
}

export interface ConversionRecord {
  id: string;
  actionKind: string;
  actionLabel: string;
  triggeredAt: number;
  windowEndAt: number;
  likesDelta: number;
  chatsDelta: number;
  followsDelta: number;
  diamondsDelta: number;
}

export interface ActionAttributionStat {
  actionKind: string;
  actionLabel: string;
  triggerCount: number;
  likesDelta: number;
  chatsDelta: number;
  followsDelta: number;
  diamondsDelta: number;
  score: number;
}

export interface ColdSlotStat {
  slotLabel: string;
  interactionCount: number;
}

export interface AnalyticsSummary {
  totalTriggers: number;
  totalAttributedDiamonds: number;
  topActions: ActionAttributionStat[];
  bestGiftAction?: ActionAttributionStat | null;
  coldestSlots: ColdSlotStat[];
  recentRecords: ConversionRecord[];
}

export interface AdapterStatus {
  platform: PlatformKind;
  connected: boolean;
  state: string;
  detail: string;
  roomId: string;
}

