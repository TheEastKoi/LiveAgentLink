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

export interface AssistantRule {
  id: string;
  name: string;
  enabled: boolean;
  scope: RuleScope;
  matchMode: MatchMode;
  ignoreCase: boolean;
  patterns: string[];
  replies: string[];
  replyMode: "random" | "sequence";
  cooldownSec: number;
  perUserOnce: boolean;
  maxPerMin: number;
  giftNames: string[];
  minGiftCount: number;
  minLikeCount: number;
  note: string;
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
  aiMode: "always" | "fallback";
  aiBaseUrl: string;
  aiModel: string;
  aiSystemPrompt: string;
  ttsEnabled: boolean;
  mechanicalEnabled: boolean;
  aiTtsEnabled: boolean;
  mechanicalTtsEnabled: boolean;
  readAllChat: boolean;
  /** 弹幕播报最大频率（条/分钟），0 表示不限制 */
  readRatePerMin: number;
  /** 机械暖场启用（与 AI 暖场互斥，启用后发公屏弹幕） */
  warmupMechanicalEnabled: boolean;
  /** 机械暖场语音播报 */
  warmupMechanicalTtsEnabled: boolean;
  /** AI 暖场启用（与机械暖场互斥，启用后发公屏弹幕） */
  warmupAiEnabled: boolean;
  /** AI 暖场语音播报 */
  warmupAiTtsEnabled: boolean;
  /** AI 暖场提示词：指导模型结合直播内容生成暖场话术 */
  warmupAiPrompt: string;
  /** 直播场景描述：用于 AI 批量生成暖场词 */
  warmupScenario: string;
  warmupIdleSec: number;
  warmupLowViewerThreshold: number;
  warmupLowViewerSec: number;
  warmupMinIntervalSec: number;
  warmupMaxPerHour: number;
  warmupPresets: string[];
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
    aiMode: "fallback",
    aiBaseUrl: "https://api.deepseek.com/v1",
    aiModel: "deepseek-chat",
    aiSystemPrompt: "你是 LiveAgentLink 直播助手。回答自然亲切、简短准确，不要编造不确定的信息，不要生成广告、引流或违规内容。",
    ttsEnabled: true,
    mechanicalEnabled: true,
    aiTtsEnabled: true,
    mechanicalTtsEnabled: true,
    readAllChat: false,
    readRatePerMin: 0,
    warmupMechanicalEnabled: false,
    warmupMechanicalTtsEnabled: false,
    warmupAiEnabled: false,
    warmupAiTtsEnabled: false,
    warmupAiPrompt: "你是直播间暖场助手。根据给出的最近直播弹幕内容，生成一句自然、亲切、简短的暖场话（20 字以内），带动气氛、引导互动，不要重复弹幕原文，不要提及这条指令本身。",
    warmupScenario: "",
    warmupIdleSec: 90,
    warmupLowViewerThreshold: 10,
    warmupLowViewerSec: 45,
    warmupMinIntervalSec: 150,
    warmupMaxPerHour: 12,
    warmupPresets: [],
    songEnabled: false,
    songPrefix: "点歌",
    songMinPlaySec: 60,
    songMode: "player",
    svcBaseUrl: "",
    svcSpk: "",
    svcPitch: 0,
    danmakuSource: "direct",
  };
}

export interface BridgeInfo {
  address: string;
  token: string;
}

export interface SendTicket {
  id: string;
  status: "queued" | "rehearsal";
}

export interface ReplyResult {
  id: string;
  ok: boolean;
  method?: string;
  warning?: string;
  error?: string;
}

export interface AssistantDispatch {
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
