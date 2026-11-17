export type AssistantEventType = "chat" | "gift" | "member" | "follow" | "like" | "stats" | "control" | "share";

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
  content?: string | null;
  canReply: boolean;
  user: AssistantUser | null;
  gift?: { id: string; name: string; count: number; completed: boolean; diamondCount: number } | null;
  member?: { count: number; actionDescription: string } | null;
  like?: { count: number; total: number } | null;
  stats?: { online: number; cumulative: number; text: string } | null;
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

export type TaskPriority = "P0" | "P1" | "P2" | "P3" | "P4";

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
  intensity: number;
}

/** 某皮肤的「允许 AI 使用」表演清单（空数组 = 全部允许） */
export interface AiPerformanceAllow {
  motions: string[];
  expressions: string[];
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

export interface ReplyQueueSnapshot {
  paused: boolean;
  current?: QueueTask | null;
  /** 已排序：ready → generating → queued，前端不做二次排序 */
  waiting: QueueTask[];
  /** 终态历史，最新在前，有界 */
  history: QueueTask[];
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
  historyLen: number;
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

export interface TopicSettings {
  enabled: string[];
  weights: Record<string, number>;
  custom: string[];
  weatherCity: string;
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
  ttsEnabled: boolean;
  aiTtsEnabled: boolean;
  readAllChat: boolean;
  /** 弹幕播报最大频率（条/分钟），0 表示不限制 */
  readRatePerMin: number;
  /** 主动暖场开关（由旧机械/AI 暖场迁移合并） */
  warmupEnabled: boolean;
  /** 主动暖场 TTS 开关 */
  warmupTtsEnabled: boolean;
  /** 暖场提示词：指导模型结合直播内容生成暖场话术 */
  warmupAiPrompt: string;
  /** 直播场景描述 */
  warmupScenario: string;
  warmupIdleSec: number;
  warmupLowViewerThreshold: number;
  warmupLowViewerSec: number;
  warmupMinIntervalSec: number;
  warmupMaxPerHour: number;
  /** 陪伴风格预设：balanced/emotional/entertainment/worker */
  companionStyle: string;
  /** 自定义补充 Prompt */
  companionCustomPrompt: string;
  /** 话题分类开关与权重（阶段三启用） */
  topics: TopicSettings;
  /** AI 语义表演开关（阶段二启用） */
  aiPerformanceEnabled: boolean;
  songEnabled: boolean;
  songPrefix: string;
  songMinPlaySec: number;
  /** 播放模式：player=本机音乐进程播原唱；sing=应用内播放并驱动 Live2D 演唱 */
  songMode: "player" | "sing";
  /** 演唱引擎地址（Applio/RVC 适配层，兼容原 so-vits-svc 协议），留空则播原唱只对口型 */
  svcBaseUrl: string;
  /** 演唱说话人 */
  svcSpk: string;
  /** 演唱音调升降（半音） */
  svcPitch: number;
  /** 弹幕来源：direct=软件直连抖音弹幕服务器（无需浏览器插件）；extension=浏览器插件 */
  danmakuSource: "direct" | "extension";
  configVersion: number;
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
    ttsEnabled: true,
    aiTtsEnabled: true,
    readAllChat: false,
    readRatePerMin: 0,
    warmupEnabled: false,
    warmupTtsEnabled: false,
    warmupAiPrompt: "你是直播间暖场助手。根据给出的最近直播弹幕内容，生成一句自然、亲切、简短的暖场话（20 字以内），带动气氛、引导互动，不要重复弹幕原文，不要提及这条指令本身。",
    warmupScenario: "",
    warmupIdleSec: 90,
    warmupLowViewerThreshold: 10,
    warmupLowViewerSec: 45,
    warmupMinIntervalSec: 150,
    warmupMaxPerHour: 12,
    companionStyle: "balanced",
    companionCustomPrompt: "",
    topics: { enabled: [], weights: {}, custom: [], weatherCity: "" },
    aiPerformanceEnabled: false,
    songEnabled: false,
    songPrefix: "点歌",
    songMinPlaySec: 60,
    songMode: "player",
    svcBaseUrl: "",
    svcSpk: "",
    svcPitch: 0,
    danmakuSource: "direct",
    configVersion: 1,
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
}

export interface SongSnapshot {
  current: Song | null;
  queue: Song[];
  elapsedMs: number;
  lastError: string;
}

export interface StorySnapshot {
  active: boolean;
  topic: string;
  step: number;
  maxSteps: number;
  phase: string;
  narration: string;
  options: string[];
  votes: Record<"A" | "B" | "C" | "D", number>;
  voteEndsAt: number;
  lastChoice: string;
}

export interface DrawSnapshot {
  active: boolean;
  round: number;
  maxRounds: number;
  category: string;
  hint: string;
  strokes: string[];
  revealed: number;
  totalStrokes: number;
  roundEndsAt: number;
  nextRoundAt: number;
  winner: string;
  scores: Record<string, number>;
  lastAnswer: string;
}

export interface GameSnapshot {
  story: StorySnapshot;
  draw: DrawSnapshot;
}
