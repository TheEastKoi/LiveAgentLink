import { Channel, invoke } from "@tauri-apps/api/core";

import type {
  AppSettings,
  BreezeLocalStatus,
  BreezeVoiceInfo,
  SpeechAudioChunk,
  Live2dUiState,
  Live3dUiState,
  LiveEvent,
  ProcessResult,
  SpeechAudio,
  TriggerRule,
} from "./types";
import type {
  ActionAttributionStat,
  AdapterStatus,
  AiPerformanceAllow,
  AnalyticsSummary,
  AssistantDispatch,
  AssistantEvent,
  AssistantProcessResult,
  AudiencePage,
  AudienceRecord,
  BridgeInfo,
  DanmakuStatus,
  HostEnqueueResult,
  LocalSourceInfo,
  MiniGameKind,
  MiniGameSnapshot,
  NewsTopicSnapshot,
  OutputKind,
  OutputPolicy,
  OutputStatus,
  Performance,
  PersonaModifier,
  PersonaModifierSnapshot,
  PlatformKind,
  ReplyQueueSettings,
  ReplyQueueSnapshot,
  SafetyConfig,
  SafetyVerdict,
  SongSnapshot,
} from "./live-assistant/types";

/** 一行歌词（毫秒时间轴） */
export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface AvatarCursorRelative {
  cursorX: number;
  cursorY: number;
  winLeft: number;
  winTop: number;
  winWidth: number;
  winHeight: number;
}

const activeOutputBlockReasons = new Set<string>();

export const api = {
  listRules: () => invoke<TriggerRule[]>("list_rules"),
  saveRule: (rule: TriggerRule) => invoke<TriggerRule>("save_rule", { rule }),
  deleteRule: (ruleId: string) => invoke<void>("delete_rule", { ruleId }),
  getSettings: () => invoke<AppSettings>("get_settings"),
  /** Breeze 参考音频上传：返回应用数据目录内路径 */
  saveBreezeRefAudio: (bytes: Uint8Array) =>
    invoke<string>("save_breeze_ref_audio", { bytes: Array.from(bytes) }),
  /** 拉取 Breeze 托管 API 音色库 */
  listBreezeVoices: () => invoke<BreezeVoiceInfo[]>("list_breeze_voices"),
  updateSettings: (settings: AppSettings) =>
    invoke<void>("update_settings", { settings }),
  simulateEvent: (event: LiveEvent) =>
    invoke<ProcessResult>("simulate_event", { event }),
  /** TTS 合成；voice 非空时覆盖全局音色（陪伴风格独立音色） */
  speakText: (text: string, voice?: string) =>
    invoke<SpeechAudio>("speak_text", { text, voice: voice ?? null }),
  speakTextStream: (
    text: string,
    voice: string | undefined,
    onAudio: (chunk: SpeechAudioChunk) => void,
  ) => {
    const channel = new Channel<SpeechAudioChunk>();
    channel.onmessage = onAudio;
    return invoke<SpeechAudio | null>("speak_text_stream", {
      text,
      voice: voice ?? null,
      onAudio: channel,
    });
  },
  getAssistantConfig: () => invoke<unknown>("get_assistant_config"),
  saveAssistantConfig: (config: unknown) =>
    invoke<void>("save_assistant_config", { config }),
  getBridgeInfo: () => invoke<BridgeInfo>("get_bridge_info"),
  getDanmakuStatus: () => invoke<DanmakuStatus>("get_danmaku_status"),
  processAssistantEvent: (event: AssistantEvent, tabId: number, simulated: boolean) =>
    invoke<AssistantProcessResult>("process_assistant_event", { event, tabId, simulated }),
  testAssistantAi: () => invoke<AssistantProcessResult>("test_assistant_ai"),
  /** 按当前 Base URL + Key 探索可用模型列表（GET /models） */
  listAiModels: () => invoke<string[]>("list_ai_models"),
  setAssistantApiKey: (key: string) =>
    invoke<void>("set_assistant_api_key", { key }),
  getAssistantApiKey: () => invoke<string>("get_assistant_api_key"),
  getAvatarCursorRelative: () => invoke<AvatarCursorRelative | null>("get_avatar_cursor_relative"),
  tickAssistant: (online: number, tabId: number) =>
    invoke<AssistantProcessResult>("tick_assistant", { online, tabId }),
  /** 统一回复队列快照（等待/当前/历史，顺序以后端为准） */
  getReplyQueueSnapshot: () => invoke<ReplyQueueSnapshot>("get_reply_queue_snapshot"),
  /** 主播原文入队：默认下一条，正文不可变，公屏默认关 */
  enqueueHostMessage: (params: {
    text: string;
    insertMode?: string;
    outputPolicy?: OutputPolicy;
    performanceChoice?: string;
    performance?: Performance;
  }) =>
    invoke<HostEnqueueResult>("enqueue_host_message", {
      text: params.text,
      insertMode: params.insertMode ?? null,
      outputPolicy: params.outputPolicy ?? null,
      performanceChoice: params.performanceChoice ?? null,
      performance: params.performance ?? null,
    }),
  /** 前端加载皮套模型后上报动作/表情/情绪/语义动作/视频舞蹈清单（AI 表演白名单校验依据） */
  reportAvatarCatalog: (
    modelId: string,
    motions: string[],
    expressions: string[],
    emotions?: { id: string; label: string }[],
    gestures?: string[],
    dances?: string[],
  ) =>
    invoke<void>("report_avatar_catalog", {
      modelId,
      motions,
      expressions,
      emotions,
      gestures,
      dances,
    }),
  /** 保存某皮肤的「允许 AI 使用」表演清单 */
  saveAiPerformanceAllow: (
    modelId: string,
    motions: string[],
    expressions: string[],
    emotions?: string[],
    gestures?: string[],
    dances?: string[],
  ) =>
    invoke<void>("save_ai_performance_allow", {
      modelId,
      motions,
      expressions,
      emotions,
      gestures,
      dances,
    }),
  /** 读取某皮肤的允许清单（未配置 = 全部允许） */
  getAiPerformanceAllow: (modelId: string) =>
    invoke<AiPerformanceAllow>("get_ai_performance_allow", { modelId }),
  cancelReplyTask: (taskId: string) =>
    invoke<void>("cancel_reply_task", { taskId }),
  clearPendingReplyTasks: () => invoke<number>("clear_pending_reply_tasks"),
  stopCurrentReplyOutput: () => invoke<string | null>("stop_current_reply_output"),
  setReplyQueuePaused: (paused: boolean) =>
    invoke<void>("set_reply_queue_paused", { paused }),
  updateReplyQueueSettings: (settings: ReplyQueueSettings) =>
    invoke<void>("update_reply_queue_settings", { settings }),
  /** 输出回执：started/ok/failed/skipped，按 taskId 归属 */
  ackReplyOutput: (taskId: string, output: OutputKind, ackState: OutputStatus, detail?: string) =>
    invoke<void>("ack_reply_output", { taskId, output, ackState, detail: detail ?? null }),
  /** 前端同步输出阻塞状态（如演唱中/舞蹈中，按 reason 计数防止互相误解锁） */
  setInteractionOutputBlocked: (blocked: boolean, reason?: string) => {
    const key = reason?.trim() || "default";
    if (blocked) {
      activeOutputBlockReasons.add(key);
    } else {
      activeOutputBlockReasons.delete(key);
    }
    return invoke<void>("set_interaction_output_blocked", {
      blocked: activeOutputBlockReasons.size > 0,
      reason: reason ?? null,
    });
  },
  /** 系统/旧规则引擎的观众输出入队（App.vue 旧规则 TTS） */
  enqueueSystemMessage: (text: string, withPublic?: boolean) =>
    invoke<AssistantDispatch>("enqueue_system_message", { text, withPublic: withPublic ?? null }),
  listAudience: () => invoke<AudienceRecord[]>("list_audience"),
  /** AI 资讯收集（阶段四）：手动刷新单个主题并返回最新快照 */
  collectNewsTopic: (topicId: string) => invoke<NewsTopicSnapshot[]>("collect_news_topic", { topicId }),
  /** AI 资讯收集：手动刷新全部启用主题并返回最新快照 */
  collectNewsAll: () => invoke<NewsTopicSnapshot[]>("collect_news_all"),
  getNewsSnapshot: () => invoke<NewsTopicSnapshot[]>("get_news_snapshot"),
  deleteNewsEntry: (topicId: string, entryId: string) =>
    invoke<NewsTopicSnapshot[]>("delete_news_entry", { topicId, entryId }),
  listAudiencePage: (params: { search: string; sortBy: string; sortOrder: string; page: number; pageSize: number }) =>
    invoke<AudiencePage>("list_audience_page", params),
  removeAudience: (userIds: string[]) => invoke<number>("remove_audience", { userIds }),
  clearAudience: () => invoke<void>("clear_audience"),
  requestSong: (
    query: string,
    userId: string,
    nickname: string,
    mode?: "listen" | "sing",
    localPath?: string,
  ) => invoke<SongSnapshot>("request_song", { query, userId, nickname, mode, localPath }),
  pickLocalSingSource: () => invoke<string | null>("pick_local_sing_source"),
  pickLocalSingDir: () => invoke<string | null>("pick_local_sing_dir"),
  listLocalSingSources: (dir: string) =>
    invoke<LocalSourceInfo[]>("list_local_sing_sources", { dir }),
  songSuggest: (query: string) => invoke<string[]>("song_suggest", { query }),
  loadSongPlaylist: (input: string) => invoke<number>("song_playlist_load", { input }),
  clearSongPlaylist: () => invoke<number>("song_playlist_clear"),
  songPlaylistLen: () => invoke<number>("song_playlist_len"),
  playSongPlaylist: () => invoke<boolean>("song_playlist_play"),
  stopSongPlaylist: () => invoke<boolean>("song_playlist_stop"),
  songPlaylistPlaying: () => invoke<boolean>("song_playlist_playing"),
  setSystemBeatCapture: (enabled: boolean) =>
    invoke<boolean>("set_system_beat_capture", { enabled }),
  skipSong: (expectedId?: string) => invoke<SongSnapshot>("skip_song", { expectedId }),
  markSongStarted: () => invoke<void>("mark_song_started"),
  songSnapshot: () => invoke<SongSnapshot>("song_snapshot"),
  songLyrics: (songmid: string) => invoke<LyricLine[]>("song_lyrics", { songmid }),
  songCover: (url: string) => invoke<string>("song_cover", { url }),
  checkSingEngine: () => invoke<{ speakers: string[] }>("check_sing_engine"),
  prepareSingAudio: (songmid: string, raw?: boolean) =>
    invoke<{ file: string; converted: boolean }>("prepare_sing_audio", { songmid, raw }),
  getLive2dState: () => invoke<Live2dUiState>("get_live2d_state"),
  /** 每皮肤拟人参数手动绑定：channel -> 参数 id（空 = 标准自动匹配） */
  getActingBindings: (modelId: string) =>
    invoke<Record<string, string>>("get_acting_bindings", { modelId }),
  saveActingBindings: (modelId: string, bindings: Record<string, string>) =>
    invoke<void>("save_acting_bindings", { modelId, bindings }),
  /** 动作编排：读取皮肤的 cdi3 参数表、已有动作名和已有表情列表 */
  readMotionEditorModel: (modelId: string) =>
    invoke<{
      cdi: unknown;
      motions: string[];
      expressions?: Array<{ name: string; rel: string }>;
    }>("read_motion_editor_model", { modelId }),
  /** AI 动作设计：仅返回动作 JSON 文本，由前端白名单校验后才替换编辑草稿 */
  generateMotionAi: (params: {
    prompt: string;
    parameterCatalog: string;
    referenceMotion: string;
    images: string[];
  }) => invoke<string>("generate_motion_ai", params),
  /** 动作编排：把 motion3 JSON 写入皮肤 Animation 目录，返回相对路径 */
  saveMotion3: (modelId: string, name: string, json: string) =>
    invoke<string>("save_motion3", { modelId, name, json }),
  /** 动作编排：把 exp3 JSON 写入皮肤表情目录（Exp3/Expression），返回相对路径 */
  saveExp3: (modelId: string, name: string, json: string) =>
    invoke<string>("save_exp3", { modelId, name, json }),
  /** 舞蹈编排：选择本地舞蹈视频文件 */
  pickDanceVideo: () => invoke<string | null>("pick_dance_video"),
  /** 舞蹈编排：将所选视频复制到皮肤 Dances 目录，返回相对路径 */
  importDanceVideo: (modelId: string, sourcePath: string, danceId: string) =>
    invoke<string>("import_dance_video", { modelId, sourcePath, danceId }),
  /** 舞蹈编排：保存皮肤的 Dances/dances.json 清单 */
  saveModelDances: (modelId: string, dances: unknown[]) =>
    invoke<void>("save_model_dances", { modelId, dances }),
  /** 舞蹈编排：删除皮肤 Dances 目录内的视频文件 */
  deleteDanceVideo: (modelId: string, videoRel: string) =>
    invoke<void>("delete_dance_video", { modelId, videoRel }),
  /** 舞蹈编排：导出标准绿幕舞蹈底图 PNG */
  saveDanceReferencePng: (fileName: string, pngBase64: string) =>
    invoke<string | null>("save_dance_reference_png", { fileName, pngBase64 }),
  saveLive2dState: (currentModelId: string, linkage: unknown) =>
    invoke<void>("save_live2d_state", { currentModelId, linkage }),
  setLive2dRoot: (path: string) =>
    invoke<Live2dUiState>("set_live2d_root", { path }),
  /** Live3D 独立状态与目录；不会修改 live2d_state.linkage。 */
  getLive3dState: () => invoke<Live3dUiState>("get_live3d_state"),
  setLive3dRoot: (path: string) => invoke<Live3dUiState>("set_live3d_root", { path }),
  selectLive3dModel: (modelId: string) =>
    invoke<Live3dUiState>("select_live3d_model", { modelId }),
  activateLive2d: () => invoke<void>("activate_live2d"),
  /** AI 只生成现有动作与镜头草稿，前端校验后才允许试播和保存。 */
  generateLive3dPerformanceAi: (params: {
    prompt: string;
    motionCatalog: string;
    referencePerformance: string;
  }) => invoke<string>("generate_live3d_performance_ai", params),
  saveLive3dPerformance: (modelId: string, name: string, json: string) =>
    invoke<string>("save_live3d_performance", { modelId, name, json }),
  readLive3dPerformance: (modelId: string, path: string) =>
    invoke<string>("read_live3d_performance", { modelId, path }),
  /** 皮套窗口缩放比例约束：null 表示自定义（自由缩放），否则缩放时保持该宽高比 */
  setAvatarAspect: (aspect: number | null) => invoke<void>("set_avatar_aspect", { aspect }),
  /** 打开皮套窗口：不存在则按需创建（透明无边框、置顶），重复调用只是显示并聚焦 */
  openAvatarWindow: () => invoke<void>("open_avatar_window"),
  /** 关闭皮套窗口：Rust 侧直接销毁，不经过 CloseRequested */
  closeAvatarWindow: () => invoke<void>("close_avatar_window"),
  /** 本地弹幕模拟服务（mock）运行状态 */
  mockState: () => invoke<MockState>("mock_state"),
  mockStart: (port?: number) => invoke<MockState>("mock_start", { port: port ?? null }),
  mockStop: () => invoke<MockState>("mock_stop"),
  /** Phase 3：限时 AI 人格 Buff */
  listPersonaModifiers: () => invoke<PersonaModifierSnapshot>("list_persona_modifiers"),
  activatePersonaModifier: (presetId: string, durationSec?: number) =>
    invoke<PersonaModifier>("activate_persona_modifier", {
      presetId,
      durationSec: durationSec ?? null,
    }),
  clearPersonaModifiers: () => invoke<void>("clear_persona_modifiers"),
  /** Phase 3：AI 轻互动小游戏引擎 */
  getMinigameState: () => invoke<MiniGameSnapshot>("get_minigame_state"),
  startMinigame: (kind: MiniGameKind, durationSec?: number) =>
    invoke<MiniGameSnapshot>("start_minigame", {
      kind,
      durationSec: durationSec ?? null,
    }),
  stopMinigame: () => invoke<MiniGameSnapshot>("stop_minigame"),
  nextMinigameHint: () => invoke<MiniGameSnapshot>("next_minigame_hint"),
  /** Phase 4：多语种安全护栏 */
  getSafetyConfig: () => invoke<SafetyConfig>("get_safety_config"),
  saveSafetyConfig: (config: SafetyConfig) =>
    invoke<void>("save_safety_config", { config }),
  checkTextSafety: (text: string) => invoke<SafetyVerdict>("check_text_safety", { text }),
  /** Phase 4：单场 60 秒转化归因分析 */
  recordConversionTrigger: (actionKind: string, actionLabel: string) =>
    invoke<void>("record_conversion_trigger", { actionKind, actionLabel }),
  getAnalyticsSummary: () => invoke<AnalyticsSummary>("get_analytics_summary"),
  clearAnalytics: () => invoke<void>("clear_analytics"),
  /** Phase 5：多平台统一接入适配器 */
  getPlatformStatus: () => invoke<AdapterStatus>("get_platform_status"),
  connectPlatformRoom: (platform: PlatformKind, roomInput: string) =>
    invoke<AdapterStatus>("connect_platform_room", { platform, roomInput }),
  disconnectPlatformRoom: () => invoke<AdapterStatus>("disconnect_platform_room"),
  /** 模拟服务输出的一行日志（事件名 mock-log） */
  pushPlatformEvent: (event: AssistantEvent) =>
    invoke<void>("push_platform_event", { event }),
  /** 拉取抖音官方礼物清单与图标 URL（后端带缓存） */
  fetchDouyinGiftCatalog: (forceRefresh = false) =>
    invoke<DouyinGiftCatalogItem[]>("fetch_douyin_gift_catalog", { forceRefresh }),
  /** 按直播平台拉取官方礼物清单与图标 URL（目前支持 Douyin 与 TikTok，后端带缓存） */
  fetchPlatformGiftCatalog: (platform: PlatformKind, forceRefresh = false) =>
    invoke<DouyinGiftCatalogItem[]>("fetch_platform_gift_catalog", { platform, forceRefresh }),
  /** 通用 AI 礼物智能编排：复用全局 AI 配置按平台礼物价值与可用资源自动生成触发器 JSON */
  generateGiftChoreographyAi: (params: {
    prompt: string;
    platform: PlatformKind;
    resourceCatalog: string;
    giftCatalog: string;
    tierCount: number;
    currentTriggers?: string;
  }) => invoke<string>("generate_gift_choreography_ai", params),
  /** 全场景通用 AI 互动导演：支持单分类精细编排或 8 大分类联动编排 */
  generateBehaviorChoreographyAi: (params: {
    categories: string[];
    prompt: string;
    platform: PlatformKind;
    resourceCatalog: string;
    giftCatalog?: string;
    counts?: Record<string, number>;
    currentTriggers?: string;
    personaSummary?: string;
  }) => invoke<string>("generate_behavior_choreography_ai", params),
  /** 检测本地 Breeze TTS 2 代码/模型目录与服务健康状态 */
  breezeLocalStatus: (params?: { repoDir?: string; modelDir?: string; baseUrl?: string }) =>
    invoke<BreezeLocalStatus>("breeze_local_status", {
      repoDir: params?.repoDir ?? null,
      modelDir: params?.modelDir ?? null,
      baseUrl: params?.baseUrl ?? null,
    }),
  /** 一键启动本地 Breeze TTS 2 服务 */
  breezeLocalStart: (params?: {
    repoDir?: string;
    modelDir?: string;
    baseUrl?: string;
    fastMode?: boolean;
  }) =>
    invoke<BreezeLocalStatus>("breeze_local_start", {
      repoDir: params?.repoDir ?? null,
      modelDir: params?.modelDir ?? null,
      baseUrl: params?.baseUrl ?? null,
      fastMode: params?.fastMode ?? null,
    }),
  /** 停止由本软件托管启动的本地 Breeze TTS 2 服务 */
  breezeLocalStop: () => invoke<BreezeLocalStatus>("breeze_local_stop"),
  /** 打开系统目录选择器并返回选中的本地路径 */
  pickLocalFolder: (title?: string) =>
    invoke<string | null>("pick_local_folder", { title: title ?? null }),
  /** 使用系统默认浏览器打开外部链接 */
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
};

export interface DouyinGiftCatalogItem {
  id: string;
  name: string;
  diamondCount: number;
  iconUrl: string;
}

/** 模拟弹幕服务的运行状态 */
export interface MockState {
  running: boolean;
  port: number;
  script: string | null;
  error: string | null;
}

/** 模拟服务输出的一行日志（事件名 mock-log） */
export interface MockLogLine {
  stream: "out" | "err";
  line: string;
}
