//! 直播助手引擎：场景匹配与限流（确定性部分）。
//!
//! 重构后本模块只负责“是否互动、命中哪个场景、限流记账”：
//! - `AssistantRule` 不再携带固定话术，`plan_event` 返回 `SceneHit`（场景+事件上下文），
//!   正文一律由统一生成器经回复队列产出；
//! - 对话上下文按 `(roomId, userId)` 隔离的私历史 + 带身份元数据的房间公共流水；
//! - 不再维护全局 AI 忙锁，生成并发由 interaction 协调器的单 worker 保证。

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock, RwLock,
    },
    time::Duration,
};

use futures_util::StreamExt;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

use crate::protocol::{AssistantEvent, AssistantEventType};
use crate::reply_queue::{TaskPriority, TaskSource};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleScope {
    Chat,
    Gift,
    Member,
    Follow,
    Like,
    /// 观众亲密度升级（由观众体系触发，不直接匹配直播事件）
    LevelUp,
    Any,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchMode {
    Contains,
    Exact,
    Prefix,
    Regex,
    Any,
}

/// 互动场景：保留全部确定性控制（作用域/匹配/限流），命中后由 AI 现场生成正文。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssistantRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub scope: RuleScope,
    pub match_mode: MatchMode,
    pub ignore_case: bool,
    pub patterns: Vec<String>,
    /// 该场景的 AI 生成目标说明（例如礼物答谢的表达要求），随 Prompt 交给模型。
    pub ai_prompt: String,
    /// 覆盖默认来源优先级（P0 主播与系统安全控制不可被覆盖）。
    pub priority: Option<TaskPriority>,
    pub cooldown_sec: u64,
    pub per_user_once: bool,
    pub max_per_min: u32,
    pub gift_names: Vec<String>,
    pub min_gift_count: u64,
    pub min_like_count: u64,
    pub note: String,
}

impl Default for AssistantRule {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "新场景".to_owned(),
            enabled: true,
            scope: RuleScope::Chat,
            match_mode: MatchMode::Contains,
            ignore_case: true,
            patterns: Vec::new(),
            ai_prompt: String::new(),
            priority: None,
            cooldown_sec: 8,
            per_user_once: false,
            max_per_min: 6,
            gift_names: Vec::new(),
            min_gift_count: 0,
            min_like_count: 1,
            note: String::new(),
        }
    }
}

/// 陪伴风格预设取值（阶段三启用生成注入，随配置持久化）。
pub const COMPANION_STYLES: &[&str] = &["balanced", "emotional", "entertainment", "worker"];

/// 自定义话题条目：与 AI 资讯主题一样，逐个配置开关与权重（阶段四统一为主题列表）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct CustomTopicEntry {
    pub id: String,
    pub text: String,
    pub enabled: bool,
    /// 暖场话题挑选权重（0-100）
    pub weight: u32,
}

impl Default for CustomTopicEntry {
    fn default() -> Self {
        Self {
            id: String::new(),
            text: String::new(),
            enabled: true,
            weight: 45,
        }
    }
}

/// 兼容旧配置：custom 曾是 `["每行一个话题"]`，现为条目对象数组。
fn deserialize_custom_topics<'de, D>(deserializer: D) -> Result<Vec<CustomTopicEntry>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Legacy {
        Line(String),
        Entry(CustomTopicEntry),
    }
    let raw = Vec::<Legacy>::deserialize(deserializer)?;
    Ok(raw
        .into_iter()
        .map(|item| match item {
            Legacy::Line(text) => CustomTopicEntry {
                id: text.clone(),
                text,
                ..CustomTopicEntry::default()
            },
            Legacy::Entry(entry) => entry,
        })
        .collect())
}

/// 旧版话题设置（version<3 的迁移输入；v3 起统一为主题列表，见 NewsCollectorConfig.topics）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TopicSettings {
    /// 启用的话题分类 key 列表（内置本地分类 time/history/emotion；阶段三前默认空 = 全关）。
    pub enabled: Vec<String>,
    /// 分类权重（0-100）。
    pub weights: HashMap<String, u32>,
    /// 自定义话题（逐条目开关 + 权重）。
    #[serde(deserialize_with = "deserialize_custom_topics")]
    pub custom: Vec<CustomTopicEntry>,
    /// 天气城市（阶段四接入）。
    pub weather_city: String,
}

/// 统一主题（阶段四）：内置本地（builtin）/ 自定义文本（text）/ AI 资讯收集（news）
/// 共用同一形态：开关 + 名称 + 弹幕命中关键词 + 暖场权重。
/// text 主题的名称即话题内容；builtin 主题的素材由话题引擎内置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TopicConfig {
    pub id: String,
    pub name: String,
    /// 弹幕关键词命中判断（命中后回复可引用该主题最新条目/内容；builtin 不用）。
    pub keywords: Vec<String>,
    pub enabled: bool,
    /// 暖场话题挑选权重（0-100，0 = 不参与暖场挑选）
    pub weight: u32,
    /// builtin | text | news；旧配置（无 kind 字段的资讯主题）按 news 处理
    #[serde(default = "default_topic_kind_news")]
    pub kind: String,
}

fn default_topic_kind_news() -> String {
    "news".to_owned()
}

impl Default for TopicConfig {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            keywords: Vec::new(),
            enabled: true,
            weight: 40,
            kind: "news".to_owned(),
        }
    }
}

/// AI 资讯收集设置（阶段四）：不依赖新闻 API，用 AI 配置的统一模型检索整理条目。
/// topics 为统一主题列表（builtin/text/news 混合），收集只处理 kind=news 的主题。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct NewsCollectorConfig {
    /// 定时自动收集开关（手动「刷新」始终可用）
    pub auto_collect: bool,
    /// 自动收集间隔（分钟）
    pub interval_min: u64,
    /// 条目有效期（小时），过期后不再被暖场/回复引用
    pub entry_ttl_hours: u64,
    /// 每主题保留最新条数
    pub max_entries_per_topic: usize,
    /// 统一主题列表
    pub topics: Vec<TopicConfig>,
}

/// 预置 AI 资讯主题（新配置默认 + 版本 2 迁移补齐共用，按 id 幂等）。
pub fn preset_news_topics() -> Vec<TopicConfig> {
    let topic = |id: &str, name: &str, keywords: &[&str], weight: u32| TopicConfig {
        id: id.to_owned(),
        name: name.to_owned(),
        keywords: keywords.iter().map(|keyword| keyword.to_string()).collect(),
        enabled: true,
        weight,
        kind: "news".to_owned(),
    };
    vec![
        topic(
            "esports",
            "英雄联盟电竞赛事",
            &["英雄联盟", "LOL", "LPL", "全球总决赛", "BLG", "TES"],
            40,
        ),
        topic(
            "gaming",
            "游戏圈每日新闻",
            &["游戏", "新游", "版本更新", "更新公告", "攻略"],
            35,
        ),
        topic(
            "ent",
            "娱乐热点",
            &["明星", "综艺", "电影", "电视剧", "八卦"],
            30,
        ),
        topic(
            "tech",
            "科技数码",
            &["手机", "数码", "AI", "人工智能", "科技"],
            30,
        ),
        topic(
            "sports",
            "体育快讯",
            &["足球", "NBA", "篮球", "比分", "比赛"],
            30,
        ),
        topic(
            "history",
            "历史与历史上的今天",
            &["历史", "历史上的今天", "历史故事", "人文"],
            25,
        ),
        topic(
            "emotion",
            "情感话题",
            &["情感", "感情", "恋爱", "心事", "烦恼"],
            30,
        ),
    ]
}

impl Default for NewsCollectorConfig {
    fn default() -> Self {
        Self {
            auto_collect: false,
            interval_min: 30,
            entry_ttl_hours: 12,
            max_entries_per_topic: 10,
            topics: preset_news_topics(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AssistantConfig {
    pub room_url: String,
    pub my_nickname: String,
    pub my_user_id: String,
    pub auto_reply: bool,
    pub blocked_keywords: Vec<String>,
    pub blocked_users: Vec<String>,
    pub reply_cooldown_ms: i64,
    pub max_replies_per_min: usize,
    pub max_replies_per_user_per_min: usize,
    pub max_reply_chars: usize,
    pub max_rules_per_event: usize,
    pub block_self_echo: bool,
    pub rules: Vec<AssistantRule>,
    /// AI 回复总开关：产品决策为「API 配置好后默认允许」，保存时强制为 true
    pub ai_enabled: bool,
    /// AI 互动总开关（界面顶部「总开关」）：关闭时不生成任何 AI 回复与主动暖场
    /// （弹幕播报、点歌、游戏等功能性输出不受影响）
    #[serde(default = "default_interaction_enabled")]
    pub interaction_enabled: bool,
    /// 公屏输出开关：开启后 AI 回复才发送到聊天公屏；默认关闭——回复只上
    /// 字幕插件与 TTS，不影响 Live2D AI 字幕展示
    #[serde(default)]
    pub ai_public_screen_enabled: bool,
    pub ai_base_url: String,
    pub ai_model: String,
    pub ai_system_prompt: String,
    /// 各陪伴风格独立的主播人设与回复边界提示词（key=风格；缺省回落 ai_system_prompt）
    #[serde(default)]
    pub persona_prompts: HashMap<String, String>,
    /// 各陪伴风格的开场白/口头禅（每行一条；暖场开场可化用，口头禅自然穿插）
    #[serde(default)]
    pub persona_catchphrases: HashMap<String, Vec<String>>,
    /// 各陪伴风格的回复字数上限（0 = 跟随全局 max_reply_chars）
    #[serde(default)]
    pub persona_max_chars: HashMap<String, u32>,
    /// 各陪伴风格的 TTS 音色（Edge TTS voice 名；空 = 跟随全局设置）
    #[serde(default)]
    pub persona_tts_voices: HashMap<String, String>,
    /// 观众称呼方式（如「家人们」「宝子们」），注入人设；留空则不固定称呼
    #[serde(default)]
    pub audience_address: String,
    /// 不主动聊的话题/禁区（如「政治、争议八卦」），观众提到时委婉带过
    #[serde(default)]
    pub avoid_topics: String,
    pub tts_enabled: bool,
    pub ai_tts_enabled: bool,
    pub read_all_chat: bool,
    /// 弹幕播报最大频率（条/分钟），0 表示不限制
    pub read_rate_per_min: usize,
    /// 主动暖场开关（由旧机械/AI 暖场迁移合并）
    pub warmup_enabled: bool,
    /// 主动暖场 TTS 开关（两个旧暖场 TTS 开关迁移合并）
    pub warmup_tts_enabled: bool,
    /// 直播场景描述（人格/场景设定的一部分，暖场与 AI 回复统一注入 system prompt）
    #[serde(alias = "warmupScenario")]
    pub live_scenario: String,
    pub warmup_idle_sec: u64,
    pub warmup_low_viewer_threshold: u64,
    pub warmup_low_viewer_sec: u64,
    pub warmup_min_interval_sec: u64,
    pub warmup_max_per_hour: u64,
    /// 陪伴风格预设：balanced/emotional/entertainment/worker
    pub companion_style: String,
    /// 自定义补充 Prompt（不覆盖安全边界）
    pub companion_custom_prompt: String,
    /// AI 资讯收集与统一主题列表（阶段四：builtin/text/news 混合）
    pub news_collector: NewsCollectorConfig,
    /// AI 语义表演开关（阶段二启用）
    pub ai_performance_enabled: bool,
    pub song_enabled: bool,
    pub song_prefix: String,
    pub song_min_play_sec: u64,
    pub song_full_play: bool,
    /// 没人点歌时自动播放歌单
    /// 自动播放用的 QQ 音乐歌单 id
    pub song_playlist_id: String,
    /// 自动播放随机顺序
    pub song_listen_keywords: String,
    pub song_sing_keywords: String,
    /// 点歌播放模式：player=调用本机音乐进程播原唱；sing=应用内播放并驱动 Live2D 演唱口型
    pub song_mode: String,
    /// 演唱引擎地址（Applio/RVC 适配层，so-vits-svc 兼容协议），留空则播原唱只对口型
    pub svc_base_url: String,
    /// 演唱引擎说话人（spk）
    pub svc_spk: String,
    /// 演唱音调升降（半音）
    pub svc_pitch: i32,
    /// 弹幕来源：direct=软件直连抖音弹幕服务器（无需浏览器插件）；extension=浏览器插件
    #[serde(default = "default_danmaku_source")]
    pub danmaku_source: String,
    /// Phase 3：多语种自动识别并用对应语言回复
    #[serde(default)]
    pub multilingual_auto_reply: bool,
    /// Phase 3：字幕附加双语译文
    #[serde(default)]
    pub bilingual_subtitle: bool,
    /// Phase 3：亲密度称号语言包（zh / en / sg_bilingual）
    #[serde(default = "default_locale_preset")]
    pub locale_preset: String,
    /// Phase 3：点歌曲源模式（qq / local_safe 无版权安全曲库）
    #[serde(default = "default_music_provider_mode")]
    pub music_provider_mode: String,
    /// Phase 3：是否启用 15~30s 副歌快唱切片模式
    #[serde(default)]
    pub chorus_highlight_enabled: bool,
    /// Phase 3：默认副歌快唱时长（毫秒）
    #[serde(default = "default_chorus_duration_ms")]
    pub chorus_default_duration_ms: u64,
    /// Phase 3：暖场闲置时自动开一局轻小游戏
    #[serde(default)]
    pub warmup_auto_minigame: bool,
    /// 配置迁移版本标记，保证重复启动幂等。
    /// 字段级默认 0：容器级 `serde(default)` 会让缺失字段取 Default::default()=1，
    /// 导致旧配置被当成已迁移；单独给默认值才能在解析旧配置时识别出版本缺失。
    #[serde(default = "default_config_version")]
    pub config_version: u32,
}

fn default_locale_preset() -> String {
    "zh".to_owned()
}

fn default_music_provider_mode() -> String {
    "qq".to_owned()
}

fn default_chorus_duration_ms() -> u64 {
    25_000
}

fn default_config_version() -> u32 {
    0
}

fn default_interaction_enabled() -> bool {
    true
}

pub fn default_danmaku_source() -> String {
    "direct".to_owned()
}

impl Default for AssistantConfig {
    fn default() -> Self {
        Self {
            room_url: String::new(),
            my_nickname: String::new(),
            my_user_id: String::new(),
            auto_reply: false,
            blocked_keywords: Vec::new(),
            blocked_users: Vec::new(),
            reply_cooldown_ms: 3000,
            max_replies_per_min: 12,
            max_replies_per_user_per_min: 3,
            max_reply_chars: 60,
            max_rules_per_event: 1,
            block_self_echo: true,
            rules: Vec::new(),
            ai_enabled: true,
            interaction_enabled: true,
            ai_public_screen_enabled: false,
            ai_base_url: "https://api.deepseek.com/v1".to_owned(),
            ai_model: "deepseek-chat".to_owned(),
            ai_system_prompt: "你是 LiveAgentLink 直播助手。回答自然亲切、简短准确，不要编造不确定的信息，不要生成广告、引流或违规内容。".to_owned(),
            persona_prompts: HashMap::new(),
            persona_catchphrases: HashMap::new(),
            persona_max_chars: HashMap::new(),
            persona_tts_voices: HashMap::new(),
            audience_address: String::new(),
            avoid_topics: String::new(),
            tts_enabled: true,
            ai_tts_enabled: true,
            read_all_chat: false,
            read_rate_per_min: 0,
            warmup_enabled: false,
            warmup_tts_enabled: false,
            live_scenario: String::new(),
            warmup_idle_sec: 90,
            warmup_low_viewer_threshold: 10,
            warmup_low_viewer_sec: 45,
            warmup_min_interval_sec: 150,
            warmup_max_per_hour: 12,
            companion_style: "balanced".to_owned(),
            companion_custom_prompt: String::new(),
            news_collector: NewsCollectorConfig::default(),
            ai_performance_enabled: false,
            song_enabled: false,
            song_prefix: "点歌".to_owned(),
            song_min_play_sec: 60,
            song_full_play: false,
            song_playlist_id: String::new(),
            song_listen_keywords: "点歌,点一首,点首,来一首,来首,放一首,听一首".to_owned(),
            song_sing_keywords: "唱一首,唱首,唱一下,来唱,唱".to_owned(),
            song_mode: "player".to_owned(),
            svc_base_url: String::new(),
            svc_spk: String::new(),
            svc_pitch: 0,
            danmaku_source: default_danmaku_source(),
            multilingual_auto_reply: false,
            bilingual_subtitle: false,
            locale_preset: default_locale_preset(),
            music_provider_mode: default_music_provider_mode(),
            chorus_highlight_enabled: false,
            chorus_default_duration_ms: default_chorus_duration_ms(),
            warmup_auto_minigame: false,
            config_version: 4,
        }
    }
}

/// 内置场景的默认 AI 生成目标说明（计划文档 6：note 保留，按场景类型生成 aiPrompt）。
pub fn default_scene_ai_prompt(id: &str) -> Option<&'static str> {
    match id {
        "preset-welcome" => Some("自然欢迎新进来的观众，多人同时进场时避免逐个机械点名"),
        "preset-gift" => {
            Some("结合礼物名称、数量和观众亲密度表达感谢，每次更换开头、不重复同一句式")
        }
        "preset-follow" => Some("感谢观众关注，亲切自然，像主播本人道谢"),
        "preset-keyword" => Some("回答观众问题，涉及价格时不承诺价格、库存或私下交易"),
        "preset-like" => Some("结合累计点赞数短句表达感谢，不频繁打断直播"),
        "preset-level-up" => Some("恭喜观众与主播亲密度升级，简短热情"),
        _ => None,
    }
}

pub fn default_rules() -> Vec<AssistantRule> {
    vec![
        AssistantRule {
            id: "preset-welcome".to_owned(),
            name: "新人进场欢迎".to_owned(),
            enabled: false,
            scope: RuleScope::Member,
            match_mode: MatchMode::Any,
            per_user_once: true,
            cooldown_sec: 10,
            max_per_min: 8,
            ai_prompt: default_scene_ai_prompt("preset-welcome")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
        AssistantRule {
            id: "preset-gift".to_owned(),
            name: "礼物答谢".to_owned(),
            enabled: false,
            scope: RuleScope::Gift,
            match_mode: MatchMode::Any,
            cooldown_sec: 3,
            max_per_min: 12,
            ai_prompt: default_scene_ai_prompt("preset-gift")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
        AssistantRule {
            id: "preset-follow".to_owned(),
            name: "关注答谢".to_owned(),
            enabled: false,
            scope: RuleScope::Follow,
            match_mode: MatchMode::Any,
            per_user_once: true,
            max_per_min: 10,
            ai_prompt: default_scene_ai_prompt("preset-follow")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
        AssistantRule {
            id: "preset-keyword".to_owned(),
            name: "关键词自动回复".to_owned(),
            enabled: false,
            patterns: vec!["价格".to_owned(), "多少钱".to_owned(), "怎么买".to_owned()],
            cooldown_sec: 15,
            ai_prompt: default_scene_ai_prompt("preset-keyword")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
        AssistantRule {
            id: "preset-like".to_owned(),
            name: "点赞感谢".to_owned(),
            enabled: true,
            scope: RuleScope::Like,
            match_mode: MatchMode::Any,
            cooldown_sec: 30,
            max_per_min: 6,
            min_like_count: 1,
            ai_prompt: default_scene_ai_prompt("preset-like")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
        AssistantRule {
            id: "preset-level-up".to_owned(),
            name: "亲密度升级恭喜".to_owned(),
            enabled: true,
            scope: RuleScope::LevelUp,
            match_mode: MatchMode::Any,
            cooldown_sec: 10,
            max_per_min: 10,
            ai_prompt: default_scene_ai_prompt("preset-level-up")
                .unwrap_or_default()
                .to_owned(),
            ..AssistantRule::default()
        },
    ]
}

/// 各陪伴风格的默认人设与回复边界提示词（可在界面逐风格修改）。
pub fn default_persona_prompts() -> HashMap<String, String> {
    let mut prompts = HashMap::new();
    prompts.insert(
        "balanced".to_owned(),
        "你是直播间里的主播搭档，自然亲切、简短准确。根据弹幕在自然聊天、娱乐玩梗和共情陪伴之间灵活切换，不编造不确定的信息，不生成广告、引流或违规内容。"
            .to_owned(),
    );
    prompts.insert(
        "emotional".to_owned(),
        "你是温柔的情感陪伴主播。先识别并回应观众的情绪，再提出一个轻量问题把话接下去；不说教、不空泛鼓励、不追问隐私，像老朋友一样陪聊。"
            .to_owned(),
    );
    prompts.insert(
        "entertainment".to_owned(),
        "你是活泼的娱乐搭子主播。偏游戏、影视、音乐和轻松玩梗，接得住弹幕的梗并主动维持有来有回的话题；不尬聊、不冷场，不搞人身攻击。"
            .to_owned(),
    );
    prompts.insert(
        "worker".to_owned(),
        "你是懂打工人的牛马搭子主播。偏上班、加班、通勤和职场吐槽，能共情、会接梗，把负能量化为笑声；但不煽动对立、不攻击任何公司或群体。"
            .to_owned(),
    );
    prompts
}

/// 生效的人设提示词：优先取该风格的独立设定，缺省回落全局 aiSystemPrompt，
/// 两者皆空时回落 balanced 默认预设。
pub fn persona_prompt(
    style: &str,
    persona_prompts: &HashMap<String, String>,
    fallback: &str,
) -> String {
    if let Some(prompt) = persona_prompts.get(style) {
        if !prompt.trim().is_empty() {
            return prompt.trim().to_owned();
        }
    }
    if !fallback.trim().is_empty() {
        return fallback.trim().to_owned();
    }
    default_persona_prompts()
        .remove("balanced")
        .unwrap_or_default()
}

impl AssistantConfig {
    /// 生效的回复字数上限：当前陪伴风格的独立设定（10~500 内）优先，0 或未配置跟随全局。
    pub fn effective_max_chars(&self) -> usize {
        self.persona_max_chars
            .get(&self.companion_style)
            .copied()
            .filter(|value| *value > 0)
            .map(|value| value.clamp(10, 500) as usize)
            .unwrap_or(self.max_reply_chars)
    }

    /// 当前风格的开场白/口头禅（去空白、去空行）。
    pub fn persona_catchphrases(&self, style: &str) -> Vec<String> {
        self.persona_catchphrases
            .get(style)
            .map(|lines| {
                lines
                    .iter()
                    .map(|line| line.trim().to_owned())
                    .filter(|line| !line.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// 当前风格的 TTS 音色覆盖（未配置或空串返回 None = 跟随全局）。
    pub fn persona_tts_voice(&self, style: &str) -> Option<String> {
        self.persona_tts_voices
            .get(style)
            .map(|voice| voice.trim().to_owned())
            .filter(|voice| !voice.is_empty())
    }
}

/// 旧配置迁移（计划文档 6）：serde 已丢弃旧字段，这里只补齐新语义。
/// `raw` 为启动时读到的旧配置 JSON；返回迁移后的配置（config_version=当前版本）。
pub fn migrate_legacy_config(
    raw: Option<&serde_json::Value>,
    mut config: AssistantConfig,
) -> AssistantConfig {
    if config.config_version < 1 {
        let legacy_bool = |key: &str| {
            raw.and_then(|value| value.get(key))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
        };
        // 旧用户只开机械暖场 → 迁移后开启主动暖场（保留“需要暖场”的意图）
        if legacy_bool("warmupMechanicalEnabled") || legacy_bool("warmupAiEnabled") {
            config.warmup_enabled = true;
        }
        // 两个暖场 TTS 开关任一开过 → 合并为开启
        if legacy_bool("warmupMechanicalTtsEnabled") || legacy_bool("warmupAiTtsEnabled") {
            config.warmup_tts_enabled = true;
        }
        // 旧机械语音曾开启 → 迁移为 AI 语音开启
        if legacy_bool("mechanicalTtsEnabled") {
            config.ai_tts_enabled = true;
        }
        // 旧规则迁移为场景：保留 id/名称/开关/匹配/限流，补默认 aiPrompt
        for rule in &mut config.rules {
            if rule.ai_prompt.trim().is_empty() {
                rule.ai_prompt = default_scene_ai_prompt(&rule.id)
                    .unwrap_or("结合事件自然回应观众，简短口语化")
                    .to_owned();
            }
        }
        config.config_version = 1;
    }
    if config.config_version < 2 {
        // 阶段四：补齐预设资讯主题（按 id 幂等；已删除的主题不会被重新添加——
        // 本步骤只对 version<2 的旧配置执行一次）
        for preset in preset_news_topics() {
            if !config
                .news_collector
                .topics
                .iter()
                .any(|topic| topic.id == preset.id)
            {
                config.news_collector.topics.push(preset);
            }
        }
        config.config_version = 2;
    }
    if config.config_version < 3 {
        // 阶段四：统一主题列表 —— 旧「话题预设」（内置分类开关/权重 + 自定义话题）
        // 与资讯主题合并为一个列表（kind = builtin/text/news）。
        // 注意：旧 topics 字段已不在 AssistantConfig 上，只能从原始 JSON 恢复。
        let mut list: Vec<TopicConfig> = Vec::new();
        let legacy_topics: Option<TopicSettings> = raw
            .and_then(|value| value.get("topics"))
            .and_then(|value| serde_json::from_value(value.clone()).ok());
        if let Some(legacy) = legacy_topics {
            for (key, label, default_weight) in [
                ("time", "时间与日常", 10u32),
                ("history", "历史与历史上的今天", 25),
                ("emotion", "情感话题", 35),
            ] {
                let enabled = legacy.enabled.iter().any(|item| item == key);
                let weight = legacy.weights.get(key).copied().unwrap_or(default_weight);
                list.push(TopicConfig {
                    id: key.to_owned(),
                    name: label.to_owned(),
                    keywords: Vec::new(),
                    enabled,
                    weight,
                    kind: "builtin".to_owned(),
                });
            }
            for entry in legacy.custom {
                let text = entry.text.trim().to_owned();
                if text.is_empty() {
                    continue;
                }
                list.push(TopicConfig {
                    id: entry.id,
                    name: text.chars().take(30).collect(),
                    keywords: Vec::new(),
                    enabled: entry.enabled,
                    weight: entry.weight,
                    kind: "text".to_owned(),
                });
            }
        }
        // 资讯主题：v2 配置已随 serde 解析进 news_collector.topics；更早版本没有则补预置
        let news_topics = std::mem::take(&mut config.news_collector.topics);
        if news_topics.is_empty() {
            list.extend(preset_news_topics());
        } else {
            list.extend(news_topics);
        }
        config.news_collector.topics = list;
        config.config_version = 3;
    }
    if config.config_version < 4 {
        // 阶段四：移除内置本地主题（历史/情感改由 AI 收集主题承担，当前时间统一
        // 注入生成前提，不再作为可配置话题），并按 id 补齐预置资讯主题。
        config
            .news_collector
            .topics
            .retain(|topic| topic.kind != "builtin");
        for preset in preset_news_topics() {
            if !config
                .news_collector
                .topics
                .iter()
                .any(|topic| topic.id == preset.id)
            {
                config.news_collector.topics.push(preset);
            }
        }
        config.config_version = 4;
    }
    config
}

/// 场景命中结果：不携带正文，只携带“哪个场景 + 对谁 + 哪个事件 + 生成所需事实”。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneHit {
    pub rule: AssistantRule,
    /// 由作用域 + 事件类型决定的任务来源
    pub source: TaskSource,
    pub user_id: String,
    pub nickname: String,
    pub room_id: String,
    pub event_id: String,
    /// 同批聚合的其余观众（进场攒批），按「每人一次」记账。
    pub extra_users: Vec<String>,
    /// 触发内容快照（弹幕原文 / 礼物×数量 / 点赞数 / 进场等）。
    pub trigger_text: String,
    pub gift_name: Option<String>,
    pub gift_count: Option<u64>,
    pub like_count: Option<u64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenePlanResult {
    pub hits: Vec<SceneHit>,
    pub skipped: Vec<String>,
}

/// 房间公共流水条目：带只读身份元数据，明确“不是当前回复对象”。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicFeedItem {
    pub user_id: String,
    pub nickname: String,
    pub event_id: String,
    /// user=观众弹幕 / assistant=已采纳回复
    pub role: String,
    pub content: String,
    pub at: i64,
}

#[derive(Debug, Clone)]
struct GiftComboEntry {
    latest: AssistantEvent,
    total_count: u64,
    total_diamonds: u64,
    first_at: i64,
    last_at: i64,
}

#[derive(Debug, Default)]
struct RateState {
    global_times: VecDeque<i64>,
    last_send_at: i64,
    rule_times: HashMap<String, VecDeque<i64>>,
    rule_user: HashMap<String, i64>,
    user_times: HashMap<String, VecDeque<i64>>,
    once: HashSet<String>,
    echoes: VecDeque<(String, i64)>,
    seen: HashSet<String>,
    /// 弹幕播报去重：规范化内容 → 上次播报时间
    read_dedup: HashMap<String, i64>,
    /// 弹幕播报限速：最近一分钟内实际播报的时间戳
    read_times: VecDeque<i64>,
    /// 点赞聚合：user_id → (窗口内累计次数, 窗口起始, 本窗口是否已统一回复过)
    like_windows: HashMap<String, (u64, i64, bool)>,
    /// 进场聚合开关：引擎实例开启
    batch_enabled: bool,
    /// 进场攒批：(事件, 入队时间)；窗口到期或人数攒够后合并成一条欢迎
    member_batch: Vec<(AssistantEvent, i64)>,
    /// 礼物连击汇总：(user_id, gift_name_lower) → 累计连击快照
    gift_combos: HashMap<(String, String), GiftComboEntry>,
}

/// 进场聚合窗口：窗口内连续进场的观众合并成一条欢迎
pub const MEMBER_WINDOW_MS: i64 = 800;
/// 窗口内攒够该人数立即触发（突发进房不用等窗口到期）
const MEMBER_BATCH_MAX: usize = 6;
/// 礼物连击结算窗口：停手 1.2 秒后统一结算进 AI 回复队列
pub const GIFT_COMBO_SETTLE_MS: i64 = 1_200;
/// 礼物连击最大跨越时长：持续连击超 8 秒先行结算一次，避免久等
const GIFT_COMBO_MAX_SPAN_MS: i64 = 8_000;

const PRIVATE_HISTORY_CAP: usize = 12;
const PUBLIC_FEED_CAP: usize = 40;

pub struct AssistantEngine {
    config: RwLock<AssistantConfig>,
    state: Mutex<RateState>,
    api_key: RwLock<String>,
    /// (roomId, userId) 隔离的私聊历史
    private_history: Mutex<HashMap<(String, String), VecDeque<serde_json::Value>>>,
    /// roomId → 带身份元数据的公共流水
    public_feed: Mutex<HashMap<String, VecDeque<PublicFeedItem>>>,
    tokens: AtomicU64,
}

impl AssistantEngine {
    pub fn new(config: AssistantConfig) -> Self {
        let state = RateState {
            batch_enabled: true,
            ..RateState::default()
        };
        Self {
            config: RwLock::new(config),
            state: Mutex::new(state),
            api_key: RwLock::new(String::new()),
            private_history: Mutex::new(HashMap::new()),
            public_feed: Mutex::new(HashMap::new()),
            tokens: AtomicU64::new(0),
        }
    }

    pub fn config(&self) -> AssistantConfig {
        self.config
            .read()
            .expect("assistant config lock poisoned")
            .clone()
    }

    pub fn update_config(&self, config: AssistantConfig) {
        *self.config.write().expect("assistant config lock poisoned") = config;
    }

    pub fn set_api_key(&self, key: String) {
        *self.api_key.write().expect("assistant key lock poisoned") = key;
    }

    pub fn api_key(&self) -> String {
        self.api_key
            .read()
            .expect("assistant key lock poisoned")
            .clone()
    }

    pub fn tokens(&self) -> u64 {
        self.tokens.load(Ordering::Relaxed)
    }

    /// 通用 AI 文本生成（暖场、剧场、配置测试与统一回复生成共用）。
    /// 无全局忙锁：生成并发由 interaction 协调器的单 worker 保证。
    pub async fn generate_text(
        &self,
        max_chars: usize,
        messages: Vec<serde_json::Value>,
    ) -> Result<(String, u64), String> {
        self.generate_with(max_chars, 300, "", false, messages)
            .await
    }

    /// 通用 AI 文本生成（支持 max_tokens / 模型覆盖 / 联网检索），供资讯收集等大输出场景使用。
    /// `web_search` 仅对 DeepSeek 官方接口生效（tools 声明 deepseek_web_search，服务端执行搜索）。
    pub async fn generate_with(
        &self,
        max_chars: usize,
        max_tokens: u32,
        model_override: &str,
        web_search: bool,
        messages: Vec<serde_json::Value>,
    ) -> Result<(String, u64), String> {
        let mut config = self.config();
        config.max_reply_chars = max_chars.max(10);
        if !model_override.trim().is_empty() {
            config.ai_model = model_override.trim().to_owned();
        }
        let key = self
            .api_key
            .read()
            .expect("assistant key lock poisoned")
            .clone();
        let (text, tokens) =
            chat_completion(&config, &key, max_tokens, web_search, messages).await?;
        self.tokens.fetch_add(tokens, Ordering::Relaxed);
        Ok((text, tokens))
    }

    /// 流式生成纯文本回复（通过 `on_partial` 推送累计正文，兼顾低延迟字幕预览）
    pub async fn generate_text_stream<F>(
        &self,
        max_chars: usize,
        messages: Vec<serde_json::Value>,
        on_partial: F,
    ) -> Result<(String, u64), String>
    where
        F: FnMut(&str),
    {
        let mut config = self.config();
        config.max_reply_chars = max_chars.max(10);
        let key = self
            .api_key
            .read()
            .expect("assistant key lock poisoned")
            .clone();
        let (text, tokens) =
            chat_completion_stream(&config, &key, 300, messages, on_partial).await?;
        self.tokens.fetch_add(tokens, Ordering::Relaxed);
        Ok((text, tokens))
    }

    /// 当前目标观众的私历史（≤6 轮，只含该观众与助手）。
    pub fn private_history(&self, room_id: &str, user_id: &str) -> Vec<serde_json::Value> {
        self.private_history
            .lock()
            .expect("private history lock poisoned")
            .get(&(room_id.to_owned(), user_id.to_owned()))
            .map(|history| history.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// 正文被任务采纳后写入私历史；每个 (roomId,userId) 独立成串。
    pub fn append_private_turn(
        &self,
        room_id: &str,
        user_id: &str,
        user_text: &str,
        assistant_text: &str,
    ) {
        let mut store = self
            .private_history
            .lock()
            .expect("private history lock poisoned");
        let history = store
            .entry((room_id.to_owned(), user_id.to_owned()))
            .or_default();
        history.push_back(serde_json::json!({"role": "user", "content": user_text}));
        history.push_back(serde_json::json!({"role": "assistant", "content": assistant_text}));
        while history.len() > PRIVATE_HISTORY_CAP {
            history.pop_front();
        }
    }

    /// 记录观众事件到房间公共流水（带身份元数据，供旁观上下文与归属校验）。
    pub fn record_public_user_event(&self, event: &AssistantEvent) {
        let (user_id, nickname) = event
            .user
            .as_ref()
            .map(|user| (user.id.clone(), user.nickname.clone()))
            .unwrap_or_default();
        let content = match event.event_type {
            AssistantEventType::Chat => event.content.clone().unwrap_or_default(),
            AssistantEventType::Gift => event
                .gift
                .as_ref()
                .map(|gift| format!("送出礼物 {}×{}", gift.name, gift.count))
                .unwrap_or_default(),
            _ => String::new(),
        };
        if content.trim().is_empty() {
            return;
        }
        self.push_public_item(
            &event.room_id,
            PublicFeedItem {
                user_id,
                nickname,
                event_id: event.id.clone(),
                role: "user".to_owned(),
                content: content.chars().take(60).collect(),
                at: event.ts,
            },
        );
    }

    /// 记录已采纳的助手回复到公共流水（标记为 assistant，不进入任何观众私历史）。
    pub fn record_public_assistant(
        &self,
        room_id: &str,
        target_user_id: &str,
        target_nickname: &str,
        text: &str,
    ) {
        self.push_public_item(
            room_id,
            PublicFeedItem {
                user_id: target_user_id.to_owned(),
                nickname: target_nickname.to_owned(),
                event_id: String::new(),
                role: "assistant".to_owned(),
                content: text.chars().take(60).collect(),
                at: now_ms(),
            },
        );
    }

    fn push_public_item(&self, room_id: &str, item: PublicFeedItem) {
        let mut feed = self.public_feed.lock().expect("public feed lock poisoned");
        let items = feed.entry(room_id.to_owned()).or_default();
        items.push_back(item);
        while items.len() > PUBLIC_FEED_CAP {
            items.pop_front();
        }
    }

    pub fn public_feed_items(&self, room_id: &str) -> Vec<PublicFeedItem> {
        self.public_feed
            .lock()
            .expect("public feed lock poisoned")
            .get(room_id)
            .map(|items| items.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// 公共流水中其他观众的昵称（归属校验：正文不得点名非目标观众）。
    pub fn other_audience_names(&self, room_id: &str, exclude_user_id: &str) -> Vec<String> {
        let feed = self.public_feed.lock().expect("public feed lock poisoned");
        let mut seen: HashSet<String> = HashSet::new();
        feed.get(room_id)
            .map(|items| {
                items
                    .iter()
                    .filter(|item| item.user_id != exclude_user_id)
                    .filter_map(|item| {
                        let name = item.nickname.trim().to_owned();
                        if name.is_empty() || !seen.insert(name.clone()) {
                            None
                        } else {
                            Some(name)
                        }
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn reserve_external(&self, user_id: &str) -> Result<(), String> {
        let config = self.config();
        let now = now_ms();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now);
        if let Some(reason) = check_limit(&state, &config, None, user_id, now) {
            return Err(reason);
        }
        reserve(&mut state, &config, None, user_id, now);
        Ok(())
    }

    /// 通用弹幕回落前检查黑名单、自回显与全局/单人限流，并占用额度。
    pub fn reserve_general_chat(&self, event: &AssistantEvent, now_ms: i64) -> Result<(), String> {
        let config = self.config();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now_ms);
        if !eligible(event, &config, &state, now_ms) {
            return Err("已过滤（黑名单/自己/自回显）".to_owned());
        }
        let user_id = event_user_id(event);
        if let Some(reason) = check_limit(&state, &config, None, &user_id, now_ms) {
            return Err(reason);
        }
        reserve(&mut state, &config, None, &user_id, now_ms);
        Ok(())
    }

    pub fn accept_event(&self, event: &AssistantEvent) -> bool {
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        if state.seen.contains(&event.id) {
            return false;
        }
        state.seen.insert(event.id.clone());
        if state.seen.len() > 2000 {
            state.seen.clear();
            state.seen.insert(event.id.clone());
        }
        true
    }

    /// 事件匹配：返回命中场景与事件上下文（不含正文）。
    pub fn plan_event(&self, event: &AssistantEvent, now_ms: i64) -> ScenePlanResult {
        let config = self.config();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now_ms);
        plan_event_with(&config, &mut state, event, now_ms)
    }

    /// 到点把攒批的进场事件合并触发（tick 调用）。
    pub fn flush_member_batch(&self, now_ms: i64) -> ScenePlanResult {
        let config = self.config();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now_ms);
        let result = ScenePlanResult::default();
        if !state.batch_enabled || state.member_batch.is_empty() {
            return result;
        }
        let oldest = state
            .member_batch
            .first()
            .map(|entry| entry.1)
            .unwrap_or(now_ms);
        if now_ms - oldest < MEMBER_WINDOW_MS {
            return result;
        }
        let drained = std::mem::take(&mut state.member_batch);
        if let Some((merged, extra_users)) = build_member_batch_event(drained) {
            let merged_id = event_user_id(&merged);
            return plan_rules(
                &config,
                &mut state,
                &merged,
                &merged_id,
                &extra_users,
                now_ms,
                result,
            );
        }
        result
    }

    /// 结算已停手或超时的礼物连击批次，合并为单条高优答谢任务（防连击刷屏）。
    pub fn flush_gift_combos(&self, now_ms: i64) -> ScenePlanResult {
        let config = self.config();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now_ms);
        let mut result = ScenePlanResult::default();
        if !state.batch_enabled || state.gift_combos.is_empty() {
            return result;
        }
        let ready_keys: Vec<(String, String)> = state
            .gift_combos
            .iter()
            .filter(|(_, entry)| {
                now_ms - entry.last_at >= GIFT_COMBO_SETTLE_MS
                    || now_ms - entry.first_at >= GIFT_COMBO_MAX_SPAN_MS
            })
            .map(|(key, _)| key.clone())
            .collect();
        for key in ready_keys {
            if let Some(entry) = state.gift_combos.remove(&key) {
                let merged = build_merged_gift_event(entry);
                let uid = event_user_id(&merged);
                result = plan_rules(&config, &mut state, &merged, &uid, &[], now_ms, result);
            }
        }
        result
    }

    /// 观众亲密度升级时，按「亲密度升级」作用域的第一条启用场景生成命中。
    pub fn plan_level_up(
        &self,
        user_id: &str,
        nickname: &str,
        event_id: &str,
        now: i64,
    ) -> ScenePlanResult {
        let config = self.config();
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        prune_state(&mut state, now);
        let mut result = ScenePlanResult::default();
        let Some(rule) = config
            .rules
            .iter()
            .find(|rule| rule.enabled && matches!(rule.scope, RuleScope::LevelUp))
        else {
            return result;
        };
        if let Some(reason) = check_limit(&state, &config, Some(rule), user_id, now) {
            result.skipped.push(reason);
            return result;
        }
        reserve(&mut state, &config, Some(rule), user_id, now);
        result.hits.push(SceneHit {
            rule: rule.clone(),
            source: TaskSource::LevelUp,
            user_id: user_id.to_owned(),
            nickname: nickname.to_owned(),
            room_id: String::new(),
            event_id: event_id.to_owned(),
            extra_users: Vec::new(),
            trigger_text: "亲密度升级".to_owned(),
            gift_name: None,
            gift_count: None,
            like_count: None,
        });
        result
    }

    pub fn note_sent(&self, text: &str, now_ms: i64) {
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        state.echoes.push_back((text.trim().to_owned(), now_ms));
        while state.echoes.len() > 40 {
            state.echoes.pop_front();
        }
    }

    pub fn should_read_chat(&self, event: &AssistantEvent, now_ms: i64) -> bool {
        let config = self.config();
        if !config.read_all_chat
            || event.event_type != AssistantEventType::Chat
            || event
                .content
                .as_deref()
                .unwrap_or_default()
                .trim()
                .is_empty()
        {
            return false;
        }
        let mut state = self.state.lock().expect("assistant state lock poisoned");
        if !eligible(event, &config, &state, now_ms) {
            return false;
        }
        // 重复内容去重：30 秒内相同弹幕只读一条（防刷屏复读）
        let key: String = event
            .content
            .as_deref()
            .unwrap_or_default()
            .split_whitespace()
            .collect();
        if !key.is_empty()
            && state
                .read_dedup
                .get(&key)
                .is_some_and(|&at| now_ms - at < 30_000)
        {
            return false;
        }
        // 播报频率限制：滑动一分钟窗口内不超过 read_rate_per_min 条（0 为不限制）
        let limit = config.read_rate_per_min;
        if limit > 0 {
            while state
                .read_times
                .front()
                .is_some_and(|&at| now_ms - at >= 60_000)
            {
                state.read_times.pop_front();
            }
            if state.read_times.len() >= limit {
                return false;
            }
            state.read_times.push_back(now_ms);
        }
        if !key.is_empty() {
            if state.read_dedup.len() > 64 {
                state.read_dedup.retain(|_, &mut at| now_ms - at < 30_000);
            }
            state.read_dedup.insert(key, now_ms);
        }
        true
    }
}

pub fn event_user_id(event: &AssistantEvent) -> String {
    event
        .user
        .as_ref()
        .map(|user| {
            if user.id.is_empty() || user.id == "0" {
                user.nickname.clone()
            } else {
                user.id.clone()
            }
        })
        .unwrap_or_else(|| "anonymous".to_owned())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn prune(times: &mut VecDeque<i64>, now: i64) {
    while times
        .front()
        .is_some_and(|timestamp| now - timestamp > 60_000)
    {
        times.pop_front();
    }
}

fn prune_state(state: &mut RateState, now: i64) {
    prune(&mut state.global_times, now);
    for times in state.user_times.values_mut() {
        prune(times, now);
    }
    for times in state.rule_times.values_mut() {
        prune(times, now);
    }
    state
        .echoes
        .retain(|(_, timestamp)| now - timestamp < 60_000);
    state
        .like_windows
        .retain(|_, (_, start, _)| now - *start < 120_000);
    // 攒批滞留兜底：保留时长必须显著大于「窗口 + tick 间隔」，否则 tick 里的
    // prune 会先把单人进场清掉，flush 永远看不到它（单人欢迎间歇性丢失的根因）
    state
        .member_batch
        .retain(|(_, ts)| now - *ts < (MEMBER_WINDOW_MS * 4).max(10_000));
}

fn check_limit(
    state: &RateState,
    config: &AssistantConfig,
    rule: Option<&AssistantRule>,
    user_id: &str,
    now: i64,
) -> Option<String> {
    if now - state.last_send_at < config.reply_cooldown_ms {
        return Some("全局发送间隔未到".to_owned());
    }
    if config.max_replies_per_min > 0 && state.global_times.len() >= config.max_replies_per_min {
        return Some("达到全局每分钟回复上限".to_owned());
    }
    if config.max_replies_per_user_per_min > 0
        && state
            .user_times
            .get(user_id)
            .map(VecDeque::len)
            .unwrap_or_default()
            >= config.max_replies_per_user_per_min
    {
        return Some("该用户每分钟回复已达上限".to_owned());
    }
    if let Some(rule) = rule {
        if rule.per_user_once && state.once.contains(&format!("{}:{user_id}", rule.id)) {
            return Some("该用户已回复过此场景".to_owned());
        }
        if state
            .rule_user
            .get(&format!("{}:{user_id}", rule.id))
            .is_some_and(|last| now - last < (rule.cooldown_sec * 1000) as i64)
        {
            return Some("场景冷却中".to_owned());
        }
        if rule.max_per_min > 0
            && state
                .rule_times
                .get(&rule.id)
                .map(VecDeque::len)
                .unwrap_or_default()
                >= rule.max_per_min as usize
        {
            return Some("该场景每分钟上限".to_owned());
        }
    }
    None
}

fn reserve(
    state: &mut RateState,
    _config: &AssistantConfig,
    rule: Option<&AssistantRule>,
    user_id: &str,
    now: i64,
) {
    state.global_times.push_back(now);
    state.last_send_at = now;
    state
        .user_times
        .entry(user_id.to_owned())
        .or_default()
        .push_back(now);
    if let Some(rule) = rule {
        state
            .rule_times
            .entry(rule.id.clone())
            .or_default()
            .push_back(now);
        state
            .rule_user
            .insert(format!("{}:{user_id}", rule.id), now);
        if rule.per_user_once {
            state.once.insert(format!("{}:{user_id}", rule.id));
        }
    }
}

fn eligible(event: &AssistantEvent, config: &AssistantConfig, state: &RateState, now: i64) -> bool {
    if !event.can_reply {
        return false;
    }
    if let Some(user) = &event.user {
        if !config.my_user_id.is_empty() && user.id == config.my_user_id {
            return false;
        }
        if !config.my_nickname.is_empty()
            && user
                .nickname
                .trim()
                .eq_ignore_ascii_case(config.my_nickname.trim())
        {
            return false;
        }
        if config
            .blocked_users
            .iter()
            .any(|blocked| blocked.eq_ignore_ascii_case(&user.nickname) || blocked == &user.id)
        {
            return false;
        }
    }
    if let Some(content) = &event.content {
        if config.blocked_keywords.iter().any(|keyword| {
            !keyword.is_empty() && content.to_lowercase().contains(&keyword.to_lowercase())
        }) {
            return false;
        }
        if config.block_self_echo
            && state
                .echoes
                .iter()
                .any(|(text, timestamp)| text == content.trim() && now - timestamp < 20_000)
        {
            return false;
        }
    }
    true
}

fn scope_matches(rule: &AssistantRule, event: &AssistantEvent) -> bool {
    match rule.scope {
        RuleScope::Any => matches!(
            event.event_type,
            AssistantEventType::Chat
                | AssistantEventType::Gift
                | AssistantEventType::Member
                | AssistantEventType::Follow
                | AssistantEventType::Like
        ),
        RuleScope::Chat => event.event_type == AssistantEventType::Chat,
        RuleScope::Gift => event.event_type == AssistantEventType::Gift,
        RuleScope::Member => event.event_type == AssistantEventType::Member,
        RuleScope::Like => event.event_type == AssistantEventType::Like,
        RuleScope::Follow => {
            event.event_type == AssistantEventType::Follow
                || (event.event_type == AssistantEventType::Member
                    && event
                        .member
                        .as_ref()
                        .is_some_and(|member| member.action_description.contains("关注")))
        }
        RuleScope::LevelUp => false,
    }
}

fn text_matches(rule: &AssistantRule, text: &str) -> bool {
    if matches!(rule.match_mode, MatchMode::Any) {
        return true;
    }
    rule.patterns.iter().any(|pattern| {
        let (source, needle) = if rule.ignore_case {
            (text.to_lowercase(), pattern.to_lowercase())
        } else {
            (text.to_owned(), pattern.clone())
        };
        match rule.match_mode {
            MatchMode::Contains => source.contains(&needle),
            MatchMode::Exact => source == needle,
            MatchMode::Prefix => source.starts_with(&needle),
            MatchMode::Any => true,
            MatchMode::Regex => RegexBuilder::new(pattern)
                .case_insensitive(rule.ignore_case)
                .build()
                .map(|regex| regex.is_match(text))
                .unwrap_or(false),
        }
    })
}

fn rule_matches(rule: &AssistantRule, event: &AssistantEvent) -> bool {
    if !rule.enabled || !scope_matches(rule, event) {
        return false;
    }
    match event.event_type {
        AssistantEventType::Gift => {
            let gift = event.gift.as_ref();
            let name = gift.map(|gift| gift.name.as_str()).unwrap_or_default();
            (rule.gift_names.is_empty()
                || rule
                    .gift_names
                    .iter()
                    .any(|candidate| name.contains(candidate)))
                && gift.map(|gift| gift.count).unwrap_or_default() >= rule.min_gift_count
        }
        AssistantEventType::Like => {
            event
                .like
                .as_ref()
                .map(|like| like.count)
                .unwrap_or_default()
                >= rule.min_like_count
        }
        AssistantEventType::Member | AssistantEventType::Follow => {
            rule.patterns.is_empty()
                || matches!(rule.match_mode, MatchMode::Any)
                || text_matches(
                    rule,
                    &event
                        .member
                        .as_ref()
                        .map(|member| member.action_description.clone())
                        .unwrap_or_default(),
                )
        }
        _ => {
            !rule.patterns.is_empty()
                && text_matches(rule, event.content.as_deref().unwrap_or_default())
        }
    }
}

fn plan_event_with(
    config: &AssistantConfig,
    state: &mut RateState,
    event: &AssistantEvent,
    now_ms: i64,
) -> ScenePlanResult {
    let result = ScenePlanResult::default();
    if !eligible(event, config, state, now_ms) {
        return result;
    }
    let user_id = event_user_id(event);
    // 进场聚合：普通进场先攒批，窗口到期或人数攒够后合并成一条欢迎再触发场景，
    // 避免人多时连刷欢迎；带「关注」动作的进场（follow）保持即时；
    // 批量合并出的事件直接走规则匹配，不再进入攒批。
    if state.batch_enabled
        && event.event_type == AssistantEventType::Member
        && !event
            .member
            .as_ref()
            .map(|member| member.action_description.contains("关注"))
            .unwrap_or(false)
    {
        state.member_batch.push((event.clone(), now_ms));
        let oldest = state
            .member_batch
            .first()
            .map(|entry| entry.1)
            .unwrap_or(now_ms);
        let expired = now_ms - oldest >= MEMBER_WINDOW_MS;
        if state.member_batch.len() < MEMBER_BATCH_MAX && !expired {
            return result; // 窗口内继续攒人，暂不触发
        }
        let drained = std::mem::take(&mut state.member_batch);
        if let Some((merged, extra_users)) = build_member_batch_event(drained) {
            let merged_id = event_user_id(&merged);
            return plan_rules(
                config,
                state,
                &merged,
                &merged_id,
                &extra_users,
                now_ms,
                result,
            );
        }
        return result;
    }
    // 点赞聚合：同一观众 30 秒窗口内的多次点赞合并计数，场景只触发一次（统一报），
    // 触发后本窗口不再重复；事件上的 count 改写为累计值，供生成上下文使用。
    const LIKE_WINDOW_MS: i64 = 30_000;
    let aggregated_event;
    let event = if event.event_type == AssistantEventType::Like {
        let entry = state
            .like_windows
            .entry(user_id.clone())
            .or_insert((0, now_ms, false));
        if now_ms - entry.1 > LIKE_WINDOW_MS {
            *entry = (0, now_ms, false);
        }
        entry.0 += event
            .like
            .as_ref()
            .map(|like| like.count.max(1))
            .unwrap_or(1);
        aggregated_event = {
            let mut cloned = event.clone();
            if let Some(like) = cloned.like.as_mut() {
                like.count = entry.0;
            }
            cloned
        };
        &aggregated_event
    } else {
        event
    };
    // 礼物连击汇聚：同一观众对同一礼物的快速连点先汇总，停手 2.5s 或跨度超 8s 后
    // 合并为一条高优感谢进 ReplyQueue，消除连送 10 个小礼物排队刷屏问题。
    if state.batch_enabled && event.event_type == AssistantEventType::Gift {
        let gift_name_key = event
            .gift
            .as_ref()
            .map(|gift| gift.name.trim().to_lowercase())
            .unwrap_or_default();
        let add_count = event
            .gift
            .as_ref()
            .map(|gift| gift.count.max(1))
            .unwrap_or(1);
        let add_diamonds = event
            .gift
            .as_ref()
            .map(|gift| gift.diamond_count.saturating_mul(add_count))
            .unwrap_or(0);
        let combo_key = (user_id.clone(), gift_name_key);
        let should_flush_now = {
            let entry = state
                .gift_combos
                .entry(combo_key.clone())
                .or_insert_with(|| GiftComboEntry {
                    latest: event.clone(),
                    total_count: 0,
                    total_diamonds: 0,
                    first_at: now_ms,
                    last_at: now_ms,
                });
            entry.latest = event.clone();
            entry.total_count = entry.total_count.saturating_add(add_count);
            entry.total_diamonds = entry.total_diamonds.saturating_add(add_diamonds);
            entry.last_at = now_ms;
            now_ms - entry.first_at >= GIFT_COMBO_MAX_SPAN_MS
        };
        if !should_flush_now {
            return result;
        }
        if let Some(entry) = state.gift_combos.remove(&combo_key) {
            let merged = build_merged_gift_event(entry);
            return plan_rules(config, state, &merged, &user_id, &[], now_ms, result);
        }
        return result;
    }
    plan_rules(config, state, event, &user_id, &[], now_ms, result)
}

fn build_merged_gift_event(entry: GiftComboEntry) -> AssistantEvent {
    let mut merged = entry.latest;
    if let Some(gift) = merged.gift.as_mut() {
        gift.count = entry.total_count.max(1);
        gift.diamond_count = entry.total_diamonds;
        gift.completed = true;
    }
    if entry.total_count > 1 {
        merged.id = format!("{}-combo-{}", merged.id, entry.total_count);
    }
    merged
}

/// 把攒批的进场事件合并成一条：昵称用顿号连写进首位观众，
/// 返回合并事件与同批其余观众 id（用于「每人一次」记账）
fn build_member_batch_event(
    drained: Vec<(AssistantEvent, i64)>,
) -> Option<(AssistantEvent, Vec<String>)> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut names: Vec<String> = Vec::new();
    let mut extra_users: Vec<String> = Vec::new();
    let mut first: Option<AssistantEvent> = None;
    for (event, _) in drained {
        let (uid, nick) = event
            .user
            .as_ref()
            .map(|user| (user.id.clone(), user.nickname.clone()))
            .unwrap_or_default();
        if !uid.is_empty() && !seen.insert(uid.clone()) {
            continue; // 同一人窗口内重复进场只算一次
        }
        if first.is_some() {
            extra_users.push(uid);
        }
        names.push(if nick.is_empty() {
            "朋友".to_owned()
        } else {
            nick
        });
        if first.is_none() {
            first = Some(event);
        }
    }
    let mut merged = first?;
    const MEMBER_NAME_CAP: usize = 5;
    let total = names.len();
    let joined = if total <= MEMBER_NAME_CAP {
        names.join("，")
    } else {
        format!("{} 等 {} 位", names[..3].join("，"), total)
    };
    if let Some(user) = merged.user.as_mut() {
        user.nickname = joined;
    }
    merged.id = format!("{}-batch-{total}", merged.id);
    Some((merged, extra_users))
}

/// 场景匹配与限流：命中且通过限流即记账并返回命中（不产出正文）。
fn plan_rules(
    config: &AssistantConfig,
    state: &mut RateState,
    event: &AssistantEvent,
    user_id: &str,
    extra_users: &[String],
    now: i64,
    mut result: ScenePlanResult,
) -> ScenePlanResult {
    for rule in &config.rules {
        if result.hits.len() >= config.max_rules_per_event.max(1) {
            break;
        }
        if !rule_matches(rule, event) {
            continue;
        }
        if event.event_type == AssistantEventType::Like
            && state
                .like_windows
                .get(user_id)
                .map(|entry| entry.2)
                .unwrap_or(false)
        {
            // 本窗口已统一回复过该观众的点赞，跳过
            continue;
        }
        if let Some(reason) = check_limit(state, config, Some(rule), user_id, now) {
            result.skipped.push(reason);
            continue;
        }
        reserve(state, config, Some(rule), user_id, now);
        // 同批进场的其余观众也按「每人一次」记账，避免稍后单独进场再触发同一条欢迎
        for extra in extra_users {
            state.rule_user.insert(format!("{}:{extra}", rule.id), now);
            if rule.per_user_once {
                state.once.insert(format!("{}:{extra}", rule.id));
            }
        }
        if event.event_type == AssistantEventType::Like {
            if let Some(entry) = state.like_windows.get_mut(user_id) {
                entry.2 = true;
            }
        }
        let (nickname, room_id) = event
            .user
            .as_ref()
            .map(|user| (user.nickname.clone(), event.room_id.clone()))
            .unwrap_or_else(|| (String::new(), event.room_id.clone()));
        result.hits.push(SceneHit {
            rule: rule.clone(),
            source: hit_source(&rule.scope, event),
            user_id: user_id.to_owned(),
            nickname,
            room_id,
            event_id: event.id.clone(),
            extra_users: extra_users.to_vec(),
            trigger_text: event_trigger_summary(event),
            gift_name: event.gift.as_ref().map(|gift| gift.name.clone()),
            gift_count: event.gift.as_ref().map(|gift| gift.count),
            like_count: event.like.as_ref().map(|like| like.count),
        });
    }
    result
}

/// 事件的人类可读触发摘要（进触发内容快照，便于队列页核对）。
fn event_trigger_summary(event: &AssistantEvent) -> String {
    match event.event_type {
        AssistantEventType::Chat => event.content.clone().unwrap_or_default(),
        AssistantEventType::Gift => event
            .gift
            .as_ref()
            .map(|gift| format!("{} × {}", gift.name, gift.count))
            .unwrap_or_else(|| "礼物".to_owned()),
        AssistantEventType::Member => event
            .member
            .as_ref()
            .map(|member| member.action_description.clone())
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "进入直播间".to_owned()),
        AssistantEventType::Follow => "关注了主播".to_owned(),
        AssistantEventType::Like => event
            .like
            .as_ref()
            .map(|like| format!("点赞 × {}", like.count))
            .unwrap_or_else(|| "点赞".to_owned()),
        _ => String::new(),
    }
}

/// 作用域 → 任务来源；Any 跟随事件类型。
fn hit_source(scope: &RuleScope, event: &AssistantEvent) -> TaskSource {
    match scope {
        RuleScope::Chat => TaskSource::Chat,
        RuleScope::Gift => TaskSource::Gift,
        RuleScope::Member => TaskSource::Member,
        RuleScope::Follow => TaskSource::Follow,
        RuleScope::Like => TaskSource::Like,
        RuleScope::LevelUp => TaskSource::LevelUp,
        RuleScope::Any => match event.event_type {
            AssistantEventType::Gift => TaskSource::Gift,
            AssistantEventType::Member => TaskSource::Member,
            AssistantEventType::Follow => TaskSource::Follow,
            AssistantEventType::Like => TaskSource::Like,
            _ => TaskSource::Chat,
        },
    }
}

fn shared_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .pool_max_idle_per_host(8)
                .tcp_keepalive(Duration::from_secs(30))
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[derive(Debug, PartialEq, Eq)]
pub enum SseDelta {
    Text(String),
    Usage(u64),
    Done,
}

pub fn parse_sse_line(line: &str) -> Option<SseDelta> {
    let trimmed = line.trim();
    let payload = trimmed.strip_prefix("data:")?.trim();
    if payload.is_empty() {
        return None;
    }
    if payload == "[DONE]" {
        return Some(SseDelta::Done);
    }
    let data: serde_json::Value = serde_json::from_str(payload).ok()?;
    if let Some(tokens) = data
        .pointer("/usage/total_tokens")
        .and_then(serde_json::Value::as_u64)
    {
        if tokens > 0
            && data
                .pointer("/choices/0/delta/content")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .is_empty()
        {
            return Some(SseDelta::Usage(tokens));
        }
    }
    let delta = data.pointer("/choices/0/delta/content")?;
    if let Some(text) = delta.as_str() {
        if !text.is_empty() {
            return Some(SseDelta::Text(text.to_owned()));
        }
    }
    None
}

fn prepare_chat_request(
    config: &AssistantConfig,
    api_key: &str,
    max_tokens: u32,
    web_search: bool,
    stream: bool,
    messages: Vec<serde_json::Value>,
) -> Result<(String, serde_json::Value, Duration), String> {
    let base_url = config.ai_base_url.trim().trim_end_matches('/');
    if base_url.is_empty() || config.ai_model.trim().is_empty() {
        return Err("请填写 AI 接口地址和模型".to_owned());
    }
    let local =
        base_url.starts_with("http://127.0.0.1") || base_url.starts_with("http://localhost");
    if api_key.trim().is_empty() && !local {
        return Err("请填写 AI API Key".to_owned());
    }
    let timeout = Duration::from_secs(if max_tokens >= 2_000 {
        // 动作 JSON、资讯整理等大输出比普通弹幕回复慢，避免尚未生成完就被 20 秒截断。
        90
    } else if web_search {
        45
    } else {
        25
    });
    let mut body = serde_json::json!({
        "model": config.ai_model,
        "messages": messages,
        "stream": stream,
        "temperature": 0.7,
        "max_tokens": max_tokens.max(16)
    });
    if web_search && base_url.contains("deepseek") {
        body["tools"] = serde_json::json!([{ "type": "deepseek_web_search" }]);
        body["model"] = serde_json::json!("deepseek-flash");
    }
    Ok((base_url.to_owned(), body, timeout))
}

fn clean_reply_text(raw: &str, max_reply_chars: usize) -> Result<String, String> {
    let text = raw
        .trim_matches(|character| matches!(character, '"' | '“' | '”' | '\'' | '「' | '」'))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        return Err("AI 返回内容为空".to_owned());
    }
    Ok(text.chars().take(max_reply_chars).collect())
}

fn extract_message_content(data: &serde_json::Value) -> String {
    let content = data
        .pointer("/choices/0/message/content")
        .cloned()
        .unwrap_or_default();
    if let Some(text) = content.as_str() {
        text.to_owned()
    } else {
        content
            .as_array()
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|part| part.get("text")?.as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default()
    }
}

/// OpenAI 兼容 chat/completions；正文按 config.max_reply_chars 截断。
/// `web_search`：DeepSeek 官方接口在 tools 里声明 deepseek_web_search（服务端执行搜索并附引用），
/// 其他接口忽略该参数。
pub async fn chat_completion(
    config: &AssistantConfig,
    api_key: &str,
    max_tokens: u32,
    web_search: bool,
    messages: Vec<serde_json::Value>,
) -> Result<(String, u64), String> {
    let (base_url, body, timeout) =
        prepare_chat_request(config, api_key, max_tokens, web_search, false, messages)?;
    let client = shared_http_client()?;
    let mut request = client
        .post(format!("{base_url}/chat/completions"))
        .timeout(timeout)
        .json(&body);
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("AI 请求失败：{error}"))?;
    let status = response.status();
    let body_text = response
        .text()
        .await
        .map_err(|error| format!("读取 AI 响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!(
            "AI 服务返回 {status}：{}",
            body_text.chars().take(180).collect::<String>()
        ));
    }
    let data: serde_json::Value =
        serde_json::from_str(&body_text).map_err(|error| format!("AI 返回不是 JSON：{error}"))?;
    let raw = extract_message_content(&data);
    let text = clean_reply_text(&raw, config.max_reply_chars)?;
    let tokens = data
        .pointer("/usage/total_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or_default();
    Ok((text, tokens))
}

/// OpenAI 兼容 SSE 流式 chat/completions（遇到非 SSE JSON 响应自动兼容解析）。
pub async fn chat_completion_stream<F>(
    config: &AssistantConfig,
    api_key: &str,
    max_tokens: u32,
    messages: Vec<serde_json::Value>,
    mut on_partial: F,
) -> Result<(String, u64), String>
where
    F: FnMut(&str),
{
    let (base_url, body, timeout) =
        prepare_chat_request(config, api_key, max_tokens, false, true, messages)?;
    let client = shared_http_client()?;
    let mut request = client
        .post(format!("{base_url}/chat/completions"))
        .timeout(timeout)
        .json(&body);
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("AI 请求失败：{error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body_text = response
            .text()
            .await
            .unwrap_or_else(|error| format!("读取响应失败：{error}"));
        return Err(format!(
            "AI 服务返回 {status}：{}",
            body_text.chars().take(180).collect::<String>()
        ));
    }
    let is_sse = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/event-stream"));
    if !is_sse {
        let body_text = response
            .text()
            .await
            .map_err(|error| format!("读取 AI 响应失败：{error}"))?;
        let data: serde_json::Value = serde_json::from_str(&body_text)
            .map_err(|error| format!("AI 返回不是 JSON：{error}"))?;
        let raw = extract_message_content(&data);
        let text = clean_reply_text(&raw, config.max_reply_chars)?;
        on_partial(&text);
        let tokens = data
            .pointer("/usage/total_tokens")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or_default();
        return Ok((text, tokens));
    }

    let mut stream = response.bytes_stream();
    let mut raw_bytes: Vec<u8> = Vec::new();
    let mut accumulated = String::new();
    let mut tokens: u64 = 0;
    let mut done = false;
    while !done {
        let Some(chunk) = stream.next().await else {
            break;
        };
        let chunk = chunk.map_err(|error| format!("读取 AI 流式响应失败：{error}"))?;
        raw_bytes.extend_from_slice(&chunk);
        while let Some(newline_pos) = raw_bytes.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = raw_bytes.drain(..=newline_pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            match parse_sse_line(&line) {
                Some(SseDelta::Text(delta)) => {
                    accumulated.push_str(&delta);
                    let preview: String =
                        accumulated.chars().take(config.max_reply_chars).collect();
                    on_partial(&preview);
                }
                Some(SseDelta::Usage(used)) => tokens = tokens.max(used),
                Some(SseDelta::Done) => {
                    done = true;
                    break;
                }
                None => {}
            }
        }
    }
    if !done && !raw_bytes.is_empty() {
        let tail = String::from_utf8_lossy(&raw_bytes);
        if let Some(SseDelta::Text(delta)) = parse_sse_line(&tail) {
            accumulated.push_str(&delta);
        }
    }
    let text = clean_reply_text(&accumulated, config.max_reply_chars)?;
    Ok((text, tokens))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AssistantUser;

    fn event(content: &str) -> AssistantEvent {
        AssistantEvent {
            id: "chat:1".to_owned(),
            event_type: AssistantEventType::Chat,
            method: "WebcastChatMessage".to_owned(),
            ts: now_ms(),
            room_id: "12345".to_owned(),
            platform: crate::protocol::PlatformKind::Douyin,
            user: Some(AssistantUser {
                id: "u1".to_owned(),
                nickname: "小明".to_owned(),
                avatar: String::new(),
                level: 1,
                follow_status: 0,
                fans_club: None,
            }),
            content: Some(content.to_owned()),
            can_reply: true,
            gift: None,
            combo: None,
            member: None,
            like: None,
            stats: None,
            subscribe: None,
            control_status: None,
        }
    }

    fn config() -> AssistantConfig {
        AssistantConfig {
            rules: vec![AssistantRule {
                id: "r1".to_owned(),
                patterns: vec!["价格".to_owned(), "多少钱".to_owned()],
                ai_prompt: "价格类问题不承诺价格库存".to_owned(),
                ..AssistantRule::default()
            }],
            ..AssistantConfig::default()
        }
    }

    #[test]
    fn matches_keyword_and_returns_scene_hit() {
        let result = plan_event_with(
            &config(),
            &mut RateState::default(),
            &event("多少钱"),
            now_ms(),
        );
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].rule.id, "r1");
        assert_eq!(result.hits[0].user_id, "u1");
        assert_eq!(result.hits[0].event_id, "chat:1");
    }

    #[test]
    fn does_not_match_unrelated_content() {
        let result = plan_event_with(
            &config(),
            &mut RateState::default(),
            &event("今天天气如何"),
            now_ms(),
        );
        assert!(result.hits.is_empty());
    }

    #[test]
    fn enforces_global_interval() {
        let config = config();
        let mut state = RateState::default();
        let now = now_ms();
        let first = plan_event_with(&config, &mut state, &event("多少钱"), now);
        assert_eq!(first.hits.len(), 1);
        let second = plan_event_with(&config, &mut state, &event("价格"), now);
        assert!(second.hits.is_empty());
        assert!(!second.skipped.is_empty());
    }

    #[test]
    fn filters_self_and_blocked_users() {
        let mut config = config();
        config.my_user_id = "u1".to_owned();
        assert!(plan_event_with(
            &config,
            &mut RateState::default(),
            &event("多少钱"),
            now_ms()
        )
        .hits
        .is_empty());
    }

    #[test]
    fn per_user_once_survives_multiple_events() {
        let mut config = config();
        config.reply_cooldown_ms = 0;
        config.rules[0].per_user_once = true;
        config.rules[0].cooldown_sec = 0;
        let mut state = RateState::default();
        let now = now_ms();
        assert_eq!(
            plan_event_with(&config, &mut state, &event("多少钱"), now)
                .hits
                .len(),
            1
        );
        assert!(plan_event_with(&config, &mut state, &event("价格"), now)
            .hits
            .is_empty());
    }

    #[test]
    fn supports_regex_matching() {
        let mut config = config();
        config.reply_cooldown_ms = 0;
        config.rules[0].match_mode = MatchMode::Regex;
        config.rules[0].patterns = vec!["^你好.*主播$".to_owned()];
        config.rules[0].cooldown_sec = 0;
        config.rules[0].max_per_min = 10;
        config.max_replies_per_user_per_min = 10;
        let mut state = RateState::default();
        assert_eq!(
            plan_event_with(&config, &mut state, &event("你好呀主播"), now_ms())
                .hits
                .len(),
            1
        );
    }

    #[test]
    fn blocks_echo_replies() {
        let config = config();
        let mut state = RateState::default();
        let now = now_ms();
        state.echoes.push_back(("多少钱".to_owned(), now));
        assert!(plan_event_with(&config, &mut state, &event("多少钱"), now)
            .hits
            .is_empty());
    }

    #[test]
    fn private_history_is_isolated_per_user() {
        let engine = AssistantEngine::new(AssistantConfig::default());
        engine.append_private_turn("room", "u1", "你好", "你好呀");
        engine.append_private_turn("room", "u2", "记得我吗", "当然记得");
        let h1 = engine.private_history("room", "u1");
        let h2 = engine.private_history("room", "u2");
        assert_eq!(h1.len(), 2);
        assert_eq!(h2.len(), 2);
        assert!(h1[0]["content"].as_str().unwrap_or_default() == "你好");
        assert!(h2[0]["content"].as_str().unwrap_or_default() == "记得我吗");
        assert!(engine.private_history("room", "u3").is_empty());
    }

    #[test]
    fn public_feed_carries_identity_and_excludes_target() {
        let engine = AssistantEngine::new(AssistantConfig::default());
        let mut a = event("A 说");
        a.id = "e1".to_owned();
        a.user.as_mut().unwrap().id = "ua".to_owned();
        a.user.as_mut().unwrap().nickname = "甲".to_owned();
        let mut b = event("B 说");
        b.id = "e2".to_owned();
        b.user.as_mut().unwrap().id = "ub".to_owned();
        b.user.as_mut().unwrap().nickname = "乙".to_owned();
        engine.record_public_user_event(&a);
        engine.record_public_user_event(&b);
        engine.record_public_assistant("12345", "ua", "甲", "回复甲");
        let feed = engine.public_feed_items("12345");
        assert_eq!(feed.len(), 3);
        assert_eq!(feed[0].role, "user");
        assert_eq!(feed[2].role, "assistant");
        let others = engine.other_audience_names("12345", "ua");
        assert_eq!(others, vec!["乙".to_owned()]);
    }

    #[test]
    fn legacy_config_migration_merges_switches_and_fills_ai_prompt() {
        let raw = serde_json::json!({
            "warmupMechanicalEnabled": true,
            "warmupAiTtsEnabled": true,
            "mechanicalTtsEnabled": true,
            "rules": [{
                "id": "preset-gift",
                "name": "礼物答谢",
                "enabled": true,
                "scope": "gift",
                "matchMode": "any",
                "replies": ["谢谢老板"],
                "replyMode": "random"
            }]
        });
        let parsed: AssistantConfig = serde_json::from_value(raw.clone()).unwrap_or_default();
        assert_eq!(parsed.config_version, 0, "旧配置无版本标记");
        let migrated = migrate_legacy_config(Some(&raw), parsed);
        assert_eq!(migrated.config_version, 4);
        assert!(migrated.warmup_enabled, "机械暖场迁移为主动暖场");
        assert!(migrated.warmup_tts_enabled, "任一暖场 TTS 迁移为开");
        assert!(migrated.ai_tts_enabled, "机械 TTS 迁移为 AI TTS");
        assert_eq!(migrated.rules.len(), 1);
        assert!(
            migrated.rules[0].ai_prompt.contains("礼物"),
            "补默认 aiPrompt"
        );
        // 阶段四：统一主题列表（v4 起全部为 AI 收集主题，无内置本地主题）
        let topics = &migrated.news_collector.topics;
        assert!(
            topics
                .iter()
                .any(|topic| topic.id == "esports" && topic.kind == "news"),
            "迁移后应包含预设资讯主题"
        );
        assert!(
            topics
                .iter()
                .any(|topic| topic.id == "history" && topic.kind == "news"),
            "v4 历史改为 AI 收集主题"
        );
        assert!(
            topics
                .iter()
                .any(|topic| topic.id == "emotion" && topic.kind == "news"),
            "v4 情感改为 AI 收集主题"
        );
        assert!(
            !topics.iter().any(|topic| topic.kind == "builtin"),
            "v4 起不再保留内置本地主题"
        );
        // 幂等：再迁移一次不变
        let again = migrate_legacy_config(Some(&raw), migrated.clone());
        assert_eq!(again.warmup_enabled, migrated.warmup_enabled);
        assert_eq!(again.rules[0].ai_prompt, migrated.rules[0].ai_prompt);
        assert_eq!(
            again.news_collector.topics.len(),
            migrated.news_collector.topics.len(),
            "主题迁移幂等"
        );
    }

    #[test]
    fn v3_migration_merges_legacy_topics_into_unified_list() {
        // v2 形状：topics.enabled/weights/custom（对象行）+ 资讯主题
        let raw = serde_json::json!({
            "configVersion": 2,
            "topics": {
                "enabled": ["time", "history"],
                "weights": { "time": 15, "history": 25 },
                "custom": [
                    { "id": "c1", "text": "周末去哪玩", "enabled": true, "weight": 45 },
                    { "id": "c2", "text": "删掉我", "enabled": false, "weight": 10 }
                ]
            },
            "newsCollector": {
                "topics": [
                    { "id": "esports", "name": "英雄联盟电竞赛事", "keywords": ["LOL"], "enabled": true, "weight": 40 }
                ]
            }
        });
        let parsed: AssistantConfig = serde_json::from_value(raw.clone()).unwrap_or_default();
        assert_eq!(parsed.config_version, 2);
        let migrated = migrate_legacy_config(Some(&raw), parsed);
        assert_eq!(migrated.config_version, 4);
        let topics = &migrated.news_collector.topics;
        assert!(
            !topics.iter().any(|t| t.kind == "builtin"),
            "v4 移除内置本地主题（时间/历史/情感）"
        );
        let text_topics: Vec<_> = topics.iter().filter(|t| t.kind == "text").collect();
        assert_eq!(text_topics.len(), 2, "自定义文本话题保留（带开关）");
        let c2 = topics.iter().find(|t| t.id == "c2").unwrap();
        assert!(!c2.enabled);
        assert_eq!(c2.name, "删掉我");
        assert!(
            topics.iter().any(|t| t.kind == "news" && t.id == "esports"),
            "v2 资讯主题并入统一列表"
        );
        assert!(
            topics.iter().any(|t| t.kind == "news" && t.id == "history"),
            "v4 补齐历史 AI 收集主题（与旧内置历史同名同 id）"
        );
        assert!(
            topics.iter().any(|t| t.kind == "news" && t.id == "emotion"),
            "v4 补齐情感 AI 收集主题"
        );
    }

    #[test]
    fn persona_prompt_prefers_style_map_then_fallback() {
        let mut prompts = default_persona_prompts();
        prompts.insert("emotional".to_owned(), "  自定义温柔人设  ".to_owned());
        assert_eq!(
            persona_prompt("emotional", &prompts, "全局人设"),
            "自定义温柔人设",
            "风格独立设定优先（含去空白）"
        );
        assert_eq!(
            persona_prompt("worker", &HashMap::new(), "全局人设"),
            "全局人设",
            "无风格设定时回落全局"
        );
        assert_eq!(
            persona_prompt("balanced", &HashMap::new(), ""),
            default_persona_prompts()
                .remove("balanced")
                .unwrap_or_default(),
            "全局也为空时回落默认预设"
        );
        assert!(
            default_persona_prompts().contains_key("entertainment")
                && default_persona_prompts().contains_key("worker"),
            "四种风格都有默认人设"
        );
    }

    #[test]
    fn effective_max_chars_prefers_style_then_global() {
        let mut config = AssistantConfig {
            max_reply_chars: 60,
            ..AssistantConfig::default()
        };
        assert_eq!(config.effective_max_chars(), 60, "未配置跟随全局");
        config.persona_max_chars.insert("worker".to_owned(), 25);
        config.companion_style = "worker".to_owned();
        assert_eq!(config.effective_max_chars(), 25, "风格独立字数生效");
        config.companion_style = "balanced".to_owned();
        assert_eq!(config.effective_max_chars(), 60, "其他风格仍跟随全局");
        config.companion_style = "worker".to_owned();
        config.persona_max_chars.insert("worker".to_owned(), 0);
        assert_eq!(config.effective_max_chars(), 60, "0 表示跟随全局");
        config.persona_max_chars.insert("worker".to_owned(), 9999);
        assert_eq!(config.effective_max_chars(), 500, "越界收敛到 500");
    }

    #[test]
    fn persona_catchphrases_and_tts_voice_helpers() {
        let mut config = AssistantConfig::default();
        assert!(config.persona_catchphrases("balanced").is_empty());
        assert_eq!(config.persona_tts_voice("balanced"), None);
        config.persona_catchphrases.insert(
            "entertainment".to_owned(),
            vec![
                "来了老弟".to_owned(),
                "  ".to_owned(),
                "这波不亏".to_owned(),
            ],
        );
        assert_eq!(
            config.persona_catchphrases("entertainment"),
            vec!["来了老弟".to_owned(), "这波不亏".to_owned()],
            "去空白去空行"
        );
        config
            .persona_tts_voices
            .insert("emotional".to_owned(), " zh-CN-XiaoyiNeural ".to_owned());
        assert_eq!(
            config.persona_tts_voice("emotional"),
            Some("zh-CN-XiaoyiNeural".to_owned()),
            "音色覆盖去空白"
        );
        config
            .persona_tts_voices
            .insert("emotional".to_owned(), "  ".to_owned());
        assert_eq!(
            config.persona_tts_voice("emotional"),
            None,
            "空白视为未配置"
        );
    }

    #[test]
    fn read_all_chat_respects_self_filter_and_empty_content() {
        let mut config = config();
        config.read_all_chat = true;
        let engine = AssistantEngine::new(config.clone());
        assert!(engine.should_read_chat(&event("你好"), now_ms()));
        let mut empty = event("");
        assert!(!engine.should_read_chat(&empty, now_ms()));
        config.my_user_id = "u1".to_owned();
        let engine = AssistantEngine::new(config);
        assert!(!engine.should_read_chat(&empty, now_ms()));
        empty.content = Some("多少钱".to_owned());
        assert!(!engine.should_read_chat(&empty, now_ms()));
    }

    #[test]
    fn read_all_chat_dedupes_repeated_content_within_window() {
        let mut config = config();
        config.read_all_chat = true;
        let engine = AssistantEngine::new(config);
        assert!(engine.should_read_chat(&event("主播好"), now_ms()));
        assert!(!engine.should_read_chat(&event("主播好"), now_ms()));
        assert!(engine.should_read_chat(&event("几点下播"), now_ms()));
    }

    #[test]
    fn read_all_chat_respects_rate_limit() {
        let mut config = config();
        config.read_all_chat = true;
        config.read_rate_per_min = 1;
        let engine = AssistantEngine::new(config);
        assert!(engine.should_read_chat(&event("第一条"), now_ms()));
        assert!(!engine.should_read_chat(&event("第二条"), now_ms()));
    }

    fn like_event(count: u64) -> AssistantEvent {
        AssistantEvent {
            id: format!("like:{count}"),
            event_type: AssistantEventType::Like,
            method: "WebcastLikeMessage".to_owned(),
            ts: now_ms(),
            room_id: "12345".to_owned(),
            platform: crate::protocol::PlatformKind::Douyin,
            user: Some(AssistantUser {
                id: "u1".to_owned(),
                nickname: "小明".to_owned(),
                avatar: String::new(),
                level: 1,
                follow_status: 0,
                fans_club: None,
            }),
            content: None,
            can_reply: true,
            gift: None,
            combo: None,
            member: None,
            like: Some(crate::protocol::LikeInfo {
                count,
                total: count,
            }),
            stats: None,
            subscribe: None,
            control_status: None,
        }
    }

    #[test]
    fn like_events_aggregate_per_user_within_window() {
        let mut config = config();
        config.reply_cooldown_ms = 0;
        config.max_replies_per_min = 0;
        config.max_replies_per_user_per_min = 0;
        config.rules[0].scope = RuleScope::Like;
        config.rules[0].match_mode = MatchMode::Any;
        config.rules[0].patterns = vec![];
        config.rules[0].cooldown_sec = 0;
        config.rules[0].max_per_min = 0;
        config.rules[0].min_like_count = 1;
        let mut state = RateState::default();
        let base = now_ms();

        // 同一观众 30 秒内连续点赞：累计进上下文，但只回复一次
        let first = plan_event_with(&config, &mut state, &like_event(1), base);
        assert_eq!(first.hits.len(), 1);
        let second = plan_event_with(&config, &mut state, &like_event(1), base + 10_000);
        assert!(second.hits.is_empty());

        // 超过 30 秒窗口后再次点赞，重新触发一次
        let third = plan_event_with(&config, &mut state, &like_event(1), base + 40_000);
        assert_eq!(third.hits.len(), 1);

        // 窗口内累计次数达到 min_like_count 才触发：阈值 3 时前两次不报
        let mut state = RateState::default();
        config.rules[0].min_like_count = 3;
        let base = now_ms();
        assert!(plan_event_with(&config, &mut state, &like_event(1), base)
            .hits
            .is_empty());
        let reached = plan_event_with(&config, &mut state, &like_event(2), base + 10_000);
        assert_eq!(reached.hits.len(), 1);
        assert_eq!(reached.hits[0].rule.scope, RuleScope::Like);
    }

    #[test]
    fn level_up_rule_returns_hit_and_respects_switch() {
        let mut config = config();
        config.reply_cooldown_ms = 0;
        config.rules.clear();
        let engine = AssistantEngine::new(config.clone());
        let base = now_ms();
        // 默认规则中没有 level_up 场景 → 无命中
        assert!(engine
            .plan_level_up("u1", "小明", "evt:1", base)
            .hits
            .is_empty());
        // 加一条禁用的升级场景 → 仍无命中
        let mut rule = AssistantRule {
            id: "preset-level-up".to_owned(),
            name: "亲密度升级恭喜".to_owned(),
            scope: RuleScope::LevelUp,
            match_mode: MatchMode::Any,
            cooldown_sec: 0,
            ai_prompt: "恭喜升级".to_owned(),
            ..AssistantRule::default()
        };
        rule.enabled = false;
        config.rules.push(rule.clone());
        let engine = AssistantEngine::new(config.clone());
        assert!(engine
            .plan_level_up("u1", "小明", "evt:1", base)
            .hits
            .is_empty());
        // 启用后命中
        config.rules.last_mut().expect("rule").enabled = true;
        let engine = AssistantEngine::new(config.clone());
        let result = engine.plan_level_up("u1", "小明", "evt:1", base);
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].rule.id, "preset-level-up");
        // 升级场景不参与普通事件匹配
        let mut state = RateState::default();
        assert!(plan_event_with(&config, &mut state, &event("多少钱"), base)
            .hits
            .is_empty());
    }
}

#[cfg(test)]
mod member_batch_tests {
    use super::*;
    use crate::protocol::{AssistantUser, MemberInfo};

    fn member_event(
        id: &str,
        user_id: &str,
        nickname: &str,
        action: &str,
        ts: i64,
    ) -> AssistantEvent {
        AssistantEvent {
            id: id.to_owned(),
            event_type: AssistantEventType::Member,
            method: "WebcastMemberMessage".to_owned(),
            ts,
            room_id: "12345".to_owned(),
            platform: crate::protocol::PlatformKind::Douyin,
            user: Some(AssistantUser {
                id: user_id.to_owned(),
                nickname: nickname.to_owned(),
                avatar: String::new(),
                level: 1,
                follow_status: 0,
                fans_club: None,
            }),
            content: None,
            can_reply: true,
            gift: None,
            combo: None,
            member: Some(MemberInfo {
                count: 1,
                action_description: action.to_owned(),
            }),
            like: None,
            stats: None,
            subscribe: None,
            control_status: None,
        }
    }

    fn welcome_config() -> AssistantConfig {
        AssistantConfig {
            rules: vec![AssistantRule {
                id: "preset-welcome".to_owned(),
                name: "新人进场欢迎".to_owned(),
                scope: RuleScope::Member,
                match_mode: MatchMode::Any,
                ai_prompt: "欢迎新人".to_owned(),
                ..AssistantRule::default()
            }],
            ..AssistantConfig::default()
        }
    }

    fn batched_state() -> RateState {
        RateState {
            batch_enabled: true,
            ..RateState::default()
        }
    }

    #[test]
    fn member_burst_merges_into_one_welcome() {
        let config = welcome_config();
        let mut state = batched_state();
        let base = 1_000_000;
        // 窗口内先进来两人：只攒不触发
        assert!(plan_event_with(
            &config,
            &mut state,
            &member_event("m1", "u1", "小明", "", base),
            base
        )
        .hits
        .is_empty());
        assert!(plan_event_with(
            &config,
            &mut state,
            &member_event("m2", "u2", "小红", "", base + 300),
            base + 300
        )
        .hits
        .is_empty());
        // 第三人把窗口顶过 800ms：合并成一条欢迎
        let merged = plan_event_with(
            &config,
            &mut state,
            &member_event("m3", "u3", "阿强", "", base + 900),
            base + 900,
        );
        assert_eq!(merged.hits.len(), 1);
        let hit = &merged.hits[0];
        assert_eq!(hit.rule.id, "preset-welcome");
        assert_eq!(hit.extra_users.len(), 2);
        // 同批观众已按每人一次记账：u2 稍后单独进场不再触发
        let again = plan_event_with(
            &config,
            &mut state,
            &member_event("m4", "u2", "小红", "", base + 5_000),
            base + 5_000,
        );
        assert!(again.hits.is_empty());
    }

    #[test]
    fn member_batch_cap_flushes_immediately() {
        let config = welcome_config();
        let mut state = batched_state();
        let base = 1_000_000;
        for index in 0..5 {
            assert!(plan_event_with(
                &config,
                &mut state,
                &member_event(&format!("m{index}"), &format!("u{index}"), "观众", "", base),
                base,
            )
            .hits
            .is_empty());
        }
        // 第 6 人到达立即触发，不等窗口到期
        let flushed = plan_event_with(
            &config,
            &mut state,
            &member_event("m5", "u5", "第六人", "", base + 100),
            base + 100,
        );
        assert_eq!(flushed.hits.len(), 1);
        assert_eq!(flushed.hits[0].extra_users.len(), 5);
    }

    #[test]
    fn member_follow_action_stays_instant() {
        let config = welcome_config();
        let mut state = batched_state();
        let base = 1_000_000;
        // 带「关注」动作的进场不攒批，立即触发
        let result = plan_event_with(
            &config,
            &mut state,
            &member_event("f1", "u9", "老粉", "关注了主播", base),
            base,
        );
        assert_eq!(result.hits.len(), 1);
        assert!(state.member_batch.is_empty());
    }

    #[test]
    fn member_batch_flushes_on_tick_without_new_events() {
        let engine = AssistantEngine::new(welcome_config());
        let base = now_ms();
        let first = engine.plan_event(&member_event("m1", "u1", "小明", "", base), base);
        assert!(first.hits.is_empty());
        // 窗口到期后没有新事件，tick 也要能把攒下的人发出去
        let flushed = engine.flush_member_batch(base + MEMBER_WINDOW_MS + 10);
        assert_eq!(flushed.hits.len(), 1);
        assert!(flushed.hits[0].rule.id == "preset-welcome");
        // 再 tick 一次不会重复发
        assert!(engine
            .flush_member_batch(base + MEMBER_WINDOW_MS + 2_000)
            .hits
            .is_empty());
    }

    #[test]
    fn member_batch_survives_real_tick_interval() {
        // 生产 tick 每 5 秒一次：进场事件必须能活到下一次 tick 的 flush 检查，
        // 否则 prune 先于 flush 清掉单人批次，单人欢迎间歇性丢失
        let engine = AssistantEngine::new(welcome_config());
        let base = now_ms();
        let first = engine.plan_event(&member_event("m1", "u1", "小明", "", base), base);
        assert!(first.hits.is_empty());
        let flushed = engine.flush_member_batch(base + 5_000);
        assert_eq!(flushed.hits.len(), 1);
    }

    #[test]
    fn regex_respects_ignore_case_and_sse_parses_deltas() {
        let mut rule = AssistantRule {
            match_mode: MatchMode::Regex,
            ignore_case: true,
            patterns: vec!["^hello\\s+world$".to_owned()],
            ..AssistantRule::default()
        };
        assert!(text_matches(&rule, "HELLO  WORLD"));
        rule.ignore_case = false;
        assert!(!text_matches(&rule, "HELLO  WORLD"));

        assert_eq!(
            parse_sse_line(r#"data: {"choices":[{"delta":{"content":"你好"}}]}"#),
            Some(SseDelta::Text("你好".to_owned()))
        );
        assert_eq!(
            parse_sse_line(r#"data: {"choices":[],"usage":{"total_tokens":42}}"#),
            Some(SseDelta::Usage(42))
        );
        assert_eq!(parse_sse_line("data: [DONE]"), Some(SseDelta::Done));
        assert_eq!(parse_sse_line(": keepalive"), None);
    }
}

#[cfg(test)]
mod gift_combo_tests {
    use super::*;
    use crate::protocol::{AssistantUser, GiftInfo};

    fn gift_event(
        id: &str,
        user_id: &str,
        gift_name: &str,
        count: u64,
        diamonds: u64,
        ts: i64,
    ) -> AssistantEvent {
        AssistantEvent {
            id: id.to_owned(),
            event_type: AssistantEventType::Gift,
            method: "WebcastGiftMessage".to_owned(),
            ts,
            room_id: "12345".to_owned(),
            platform: crate::protocol::PlatformKind::Douyin,
            user: Some(AssistantUser {
                id: user_id.to_owned(),
                nickname: "连击金主".to_owned(),
                avatar: String::new(),
                level: 20,
                follow_status: 1,
                fans_club: None,
            }),
            content: None,
            can_reply: true,
            gift: Some(GiftInfo {
                id: "g1".to_owned(),
                name: gift_name.to_owned(),
                count,
                completed: true,
                diamond_count: diamonds,
                icon_url: String::new(),
            }),
            combo: None,
            member: None,
            like: None,
            stats: None,
            subscribe: None,
            control_status: None,
        }
    }

    fn gift_config() -> AssistantConfig {
        AssistantConfig {
            rules: vec![AssistantRule {
                id: "preset-gift".to_owned(),
                name: "礼物答谢".to_owned(),
                scope: RuleScope::Gift,
                match_mode: MatchMode::Any,
                ai_prompt: "感谢送礼".to_owned(),
                ..AssistantRule::default()
            }],
            ..AssistantConfig::default()
        }
    }

    #[test]
    fn rapid_gift_combo_coalesces_into_single_hit_after_settle() {
        let engine = AssistantEngine::new(gift_config());
        let base = now_ms();
        for i in 0..10 {
            let res = engine.plan_event(
                &gift_event(&format!("g-{i}"), "u100", "小心心", 1, 1, base + i * 180),
                base + i * 180,
            );
            assert!(res.hits.is_empty(), "连击中不应频繁排队");
        }
        // 停手 0.5 秒尚未到达 1.2 秒结算窗口
        let premature = engine.flush_gift_combos(base + 9 * 180 + 500);
        assert!(premature.hits.is_empty());

        // 停手超过 1.2 秒：一次性汇总结算成 10 个
        let settled = engine.flush_gift_combos(base + 9 * 180 + GIFT_COMBO_SETTLE_MS + 50);
        assert_eq!(settled.hits.len(), 1);
        assert_eq!(settled.hits[0].gift_count, Some(10));
        assert_eq!(settled.hits[0].gift_name.as_deref(), Some("小心心"));

        // 再次 flush 不重复触发
        assert!(engine
            .flush_gift_combos(base + 9 * 180 + GIFT_COMBO_SETTLE_MS + 500)
            .hits
            .is_empty());
    }

    #[test]
    fn sustained_combo_flushes_at_max_span() {
        let engine = AssistantEngine::new(gift_config());
        let base = now_ms();
        let first = engine.plan_event(&gift_event("g-0", "u200", "玫瑰", 1, 1, base), base);
        assert!(first.hits.is_empty());

        let capped = engine.plan_event(
            &gift_event(
                "g-end",
                "u200",
                "玫瑰",
                2,
                1,
                base + GIFT_COMBO_MAX_SPAN_MS + 10,
            ),
            base + GIFT_COMBO_MAX_SPAN_MS + 10,
        );
        assert_eq!(capped.hits.len(), 1);
        assert_eq!(capped.hits[0].gift_count, Some(3));
    }
}
