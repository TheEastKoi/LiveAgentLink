use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub songmid: String,
    pub title: String,
    pub artist: String,
    pub duration_ms: u64,
    pub cover: String,
    pub web_url: String,
    pub requested_by: String,
    pub requester_id: String,
    pub priority: bool,
    /// listen = 听原唱；sing = 让 AI 唱
    #[serde(default = "default_play_mode")]
    pub play_mode: String,
    /// 是否来自歌单连播（观众点歌会把它顶掉）
    #[serde(default)]
    pub autoplay: bool,
    /// 本地演唱音源路径；非空时不走 QQ 音乐下载
    #[serde(default)]
    pub local_path: String,
    /// Phase 3：副歌高潮快唱起点与持续时长（毫秒；0 表示全曲）
    #[serde(default)]
    pub highlight_start_ms: u64,
    #[serde(default)]
    pub highlight_duration_ms: u64,
}

fn default_play_mode() -> String {
    "listen".to_owned()
}

const LOCAL_AUDIO_EXTENSIONS: [&str; 7] = ["wav", "flac", "mp3", "m4a", "aac", "mflac", "mp4"];

/// 从用户选择的本地文件构造演唱队列项。songmid 使用路径+大小+修改时间生成，
/// 同一文件后续会命中转换缓存，但重复选择仍会被队列判重。
pub fn local_sing_song(input: &str) -> Result<Song, String> {
    let path = Path::new(input.trim());
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_lowercase();
    if !LOCAL_AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        return Err("本地音源仅支持 WAV、FLAC、MP3、M4A、AAC 或普通 mflac 容器".to_owned());
    }
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法读取本地音源：{error}"))?;
    let metadata =
        std::fs::metadata(&canonical).map_err(|error| format!("无法读取本地音源：{error}"))?;
    if metadata.len() == 0 {
        return Err("本地音源文件为空".to_owned());
    }
    let modified_ms = metadata
        .modified()
        .ok()
        .map(|time| {
            time.duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let title = canonical
        .file_stem()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("本地音源")
        .to_owned();
    let fingerprint = format!(
        "{}|{}|{}|{}",
        canonical.display(),
        metadata.len(),
        modified_ms,
        extension
    );
    let digest = format!("{:x}", md5::compute(fingerprint.as_bytes()));
    let songmid = format!("local-{digest}");
    Ok(Song {
        id: songmid.clone(),
        songmid,
        title,
        artist: "本地音源".to_owned(),
        duration_ms: 0,
        cover: String::new(),
        web_url: String::new(),
        requested_by: String::new(),
        requester_id: String::new(),
        priority: false,
        play_mode: "sing".to_owned(),
        autoplay: false,
        local_path: canonical.to_string_lossy().into_owned(),
        highlight_start_ms: 0,
        highlight_duration_ms: 0,
    })
}

#[cfg(test)]
impl Song {
    pub fn requested(title: &str, artist: &str, user_id: &str, nickname: &str) -> Self {
        Self {
            id: format!("local-{title}"),
            songmid: String::new(),
            title: title.to_owned(),
            artist: artist.to_owned(),
            duration_ms: 240_000,
            cover: String::new(),
            web_url: "https://y.qq.com/".to_owned(),
            requested_by: nickname.to_owned(),
            requester_id: user_id.to_owned(),
            priority: false,
            play_mode: "listen".to_owned(),
            autoplay: false,
            local_path: String::new(),
            highlight_start_ms: 0,
            highlight_duration_ms: 0,
        }
    }
}

/// 一行歌词（来自 QQ 音乐 LRC，时间轴已换算成毫秒）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSnapshot {
    pub current: Option<Song>,
    pub queue: Vec<Song>,
    pub elapsed_ms: u64,
    pub last_error: String,
}

#[derive(Debug, Default)]
struct SongState {
    current: Option<Song>,
    queue: VecDequeSong,
    started_at: i64,
    last_error: String,
    /// 空闲自动播放用的歌单（来自 QQ 音乐歌单）
    playlist: Vec<Song>,
    playlist_cursor: usize,
    /// 用户是否已点击「播放歌单」
    playlist_playing: bool,
    /// 上次自动补歌的时间，防止每 tick 反复补歌造成列表闪动
    last_autoplay_at: i64,
}

type VecDequeSong = std::collections::VecDeque<Song>;

/// Live2D 演唱（SVC 歌声转换）连接配置
#[derive(Debug, Clone, Default)]
pub struct SingConfig {
    pub base_url: String,
    pub spk: String,
    pub pitch: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SingAudio {
    /// 缓存文件名，经桥接 /sing/ 静态路由访问
    pub file: String,
    /// true = 已用演唱引擎转换（SVC 音色）
    pub converted: bool,
}

/// 封面代理：浏览器直接 <img src> 会因跨域把 canvas 污染，前端就取不到主色调。
/// 这里由 Rust 下载后用 data URL 回传，前端解码出来是「同源」图片，能安全取样。
pub async fn fetch_cover(url: &str) -> Result<String, String> {
    use base64::Engine as _;
    use std::collections::HashMap;
    use std::sync::OnceLock;
    static CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    let url = url.trim();
    if !url.starts_with("https://") {
        return Err("封面地址无效".to_owned());
    }
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some(hit) = map.get(url) {
            return Ok(hit.clone());
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("下载封面失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("下载封面返回 {}", response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("读取封面失败：{error}"))?;
    if bytes.is_empty() || bytes.len() > 4_000_000 {
        return Err("封面数据异常".to_owned());
    }
    let mime = if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"RIFF") {
        "image/webp"
    } else {
        "image/jpeg"
    };
    let encoded = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    if let Ok(mut map) = cache.lock() {
        if map.len() < 64 {
            map.insert(url.to_owned(), encoded.clone());
        }
    }
    Ok(encoded)
}

/// 拉取 QQ 音乐歌词：接口返回 base64 编码的 LRC 文本，这里解码并解析成时间轴。
pub async fn fetch_lyrics(songmid: &str) -> Result<Vec<LyricLine>, String> {
    use base64::Engine as _;
    let songmid = songmid.trim();
    if songmid.is_empty() {
        return Err("这首歌缺少 songmid，没有歌词".to_owned());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())?;
    let body = serde_json::json!({
        "req_0": {
            "module": "music.musichallSong.PlayLyricInfo",
            "method": "GetPlayLyricInfo",
            "param": { "songMID": songmid, "songID": 0, "format": "json", "crypt": 0 }
        }
    });
    let data: serde_json::Value = client
        .post("https://u.y.qq.com/cgi-bin/musicu.fcg")
        .header("Referer", "https://y.qq.com/")
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("获取歌词失败：{error}"))?
        .json()
        .await
        .map_err(|error| format!("解析歌词失败：{error}"))?;
    let encoded = data
        .pointer("/req_0/data/lyric")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if encoded.is_empty() {
        return Err("这首歌暂无歌词".to_owned());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("歌词解码失败：{error}"))?;
    let raw = String::from_utf8_lossy(&bytes);
    let lines = parse_lrc(&raw);
    if lines.is_empty() {
        return Err("这首歌暂无歌词".to_owned());
    }
    Ok(lines)
}

/// 解析 LRC：一行可以带多个时间戳；[ti:]/[ar:] 这类标签会被自然忽略。
fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();
    for line in raw.lines() {
        let mut rest = line.trim_start();
        let mut stamps = Vec::new();
        while let Some(stripped) = rest.strip_prefix('[') {
            let Some(end) = stripped.find(']') else { break };
            if let Some(ms) = parse_stamp(&stripped[..end]) {
                stamps.push(ms);
            }
            rest = &stripped[end + 1..];
        }
        let text = rest.trim();
        if stamps.is_empty() || text.is_empty() {
            continue;
        }
        for time_ms in stamps {
            lines.push(LyricLine {
                time_ms,
                text: text.to_owned(),
            });
        }
    }
    lines.sort_by_key(|line| line.time_ms);
    lines.dedup_by(|a, b| a.time_ms == b.time_ms && a.text == b.text);
    lines
}

/// [mm:ss.xx] → 毫秒；不是时间戳就返回 None
fn parse_stamp(tag: &str) -> Option<i64> {
    let (minute, second) = tag.split_once(':')?;
    let minute: i64 = minute.trim().parse().ok()?;
    let second: f64 = second.trim().parse().ok()?;
    if !second.is_finite() {
        return None;
    }
    Some(minute * 60_000 + (second * 1000.0).round() as i64)
}

/// 演唱缓存文件名：原始试听音频与 SVC 转换结果分开缓存
pub fn sing_cache_name(songmid: &str, converted: bool) -> String {
    if songmid.is_empty() {
        return String::new();
    }
    if converted {
        format!("{songmid}.svc.wav")
    } else {
        format!("{songmid}.m4a")
    }
}

/// 带说话人与升降调参数的 SVC 缓存文件名：避免切换 spk / pitch 命中旧声线缓存
pub fn sing_svc_cache_name(songmid: &str, spk: &str, pitch: i32) -> String {
    if songmid.is_empty() {
        return String::new();
    }
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in spk.trim().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{songmid}.svc.{hash:08x}.{pitch}.wav")
}

/// 本地音源目录支持的音频扩展名（与 pick_local_sing_source 的文件过滤保持一致）。
pub const LOCAL_SOURCE_EXTS: [&str; 6] = ["wav", "flac", "mp3", "m4a", "aac", "mflac"];

/// 本地音源对应的 AI 成品路径：与音源同目录、同主名，加 `_AI.wav` 后缀。
/// 转换完成后成品存到这里，下次同一首歌直接从目录复用，不再走引擎。
pub fn cover_path_for(source: &Path) -> PathBuf {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    source.with_file_name(format!("{stem}_AI.wav"))
}

/// 音源目录里的一个可演唱文件。
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalSourceInfo {
    pub path: String,
    pub name: String,
    /// 目录里是否已有对应的 AI 成品（可直接播放，无需重新转换）。
    pub converted: bool,
    pub highlight_start_ms: u64,
    pub highlight_duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SafeLibraryManifestEntry {
    pub file: String,
    pub title: String,
    pub artist: String,
    pub highlight_start_ms: u64,
    pub highlight_duration_ms: u64,
    pub dmca_safe: bool,
}

fn load_safe_manifest(dir: &Path) -> Vec<SafeLibraryManifestEntry> {
    let manifest_path = dir.join("manifest.json");
    let Ok(raw) = std::fs::read_to_string(manifest_path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SafeLibraryManifestEntry>>(&raw).unwrap_or_default()
}

/// 音源提供方抽象（Phase 3）：区分国内 QQ 音乐与海外无版权本地曲库
#[allow(dead_code)]
pub trait MusicProvider: Send + Sync {
    fn name(&self) -> &'static str;
    fn search<'a>(
        &'a self,
        title: &'a str,
        artist: Option<&'a str>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Song>, String>> + Send + 'a>>;
}

#[allow(dead_code)]
pub struct QqMusicProvider<'a> {
    pub manager: &'a SongManager,
}

impl<'a> MusicProvider for QqMusicProvider<'a> {
    fn name(&self) -> &'static str {
        "qq"
    }

    fn search<'b>(
        &'b self,
        title: &'b str,
        artist: Option<&'b str>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Song>, String>> + Send + 'b>>
    {
        Box::pin(self.manager.search_candidates(title, artist))
    }
}

pub struct LocalSafeLibraryProvider {
    pub dir: PathBuf,
}

impl LocalSafeLibraryProvider {
    pub fn search_sync(&self, title: &str, artist: Option<&str>) -> Result<Vec<Song>, String> {
        let sources = list_local_sources(&self.dir)?;
        let manifest = load_safe_manifest(&self.dir);
        let q = title.trim().to_lowercase();
        let a = artist.map(|v| v.trim().to_lowercase()).unwrap_or_default();
        let mut results = Vec::new();
        for src in sources {
            let meta = manifest
                .iter()
                .find(|entry| entry.file.eq_ignore_ascii_case(&src.name));
            let display_title = meta
                .map(|m| m.title.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    Path::new(&src.name)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&src.name)
                        .to_owned()
                });
            let display_artist = meta
                .map(|m| m.artist.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "DMCA-Free 安全曲库".to_owned());
            let haystack =
                format!("{} {} {}", src.name, display_title, display_artist).to_lowercase();
            if !q.is_empty() && !haystack.contains(&q) && (a.is_empty() || !haystack.contains(&a)) {
                continue;
            }
            if let Ok(mut song) = local_sing_song(&src.path) {
                song.title = display_title;
                song.artist = display_artist;
                song.highlight_start_ms = meta
                    .map(|m| m.highlight_start_ms)
                    .unwrap_or(src.highlight_start_ms);
                song.highlight_duration_ms = meta
                    .map(|m| m.highlight_duration_ms)
                    .unwrap_or(src.highlight_duration_ms);
                results.push(song);
            }
        }
        Ok(results)
    }
}

impl MusicProvider for LocalSafeLibraryProvider {
    fn name(&self) -> &'static str {
        "local_safe"
    }

    fn search<'a>(
        &'a self,
        title: &'a str,
        artist: Option<&'a str>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Song>, String>> + Send + 'a>>
    {
        let title = title.to_owned();
        let artist = artist.map(str::to_owned);
        Box::pin(async move { self.search_sync(&title, artist.as_deref()) })
    }
}

/// 扫描本地音源目录：列出支持的音频文件（`_AI.wav` 成品除外），按文件名排序。
pub fn list_local_sources(dir: &Path) -> Result<Vec<LocalSourceInfo>, String> {
    let entries = std::fs::read_dir(dir).map_err(|error| format!("读取音源目录失败:{error}"))?;
    let manifest = load_safe_manifest(dir);
    let mut sources = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let extension = match path.extension().and_then(|extension| extension.to_str()) {
            Some(extension) => extension.to_lowercase(),
            None => continue,
        };
        if !LOCAL_SOURCE_EXTS.contains(&extension.as_str()) {
            continue;
        }
        let stem = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if stem.ends_with("_ai") {
            continue;
        }
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let meta = manifest
            .iter()
            .find(|entry| entry.file.eq_ignore_ascii_case(&name));
        sources.push(LocalSourceInfo {
            path: path.to_string_lossy().into_owned(),
            name,
            converted: cover_path_for(&path).is_file(),
            highlight_start_ms: meta.map(|m| m.highlight_start_ms).unwrap_or(0),
            highlight_duration_ms: meta.map(|m| m.highlight_duration_ms).unwrap_or(0),
        });
    }
    sources.sort_by_key(|source| source.name.to_lowercase());
    Ok(sources)
}

/// 本地原唱缓存保留真实扩展名；经 SVC 转换后统一为 WAV。
fn local_sing_cache_name(songmid: &str, local_path: &str, converted: bool) -> String {
    if converted {
        return format!("{songmid}.svc.wav");
    }
    let extension = Path::new(local_path)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("bin")
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let extension = if extension.is_empty() {
        "bin".to_owned()
    } else {
        extension
    };
    format!("{songmid}.{extension}")
}

/// 准备一首歌曲的演唱音频：缓存命中直接复用，否则解析 QQ 试听地址下载，
/// 配置了演唱引擎时再做 SVC 音色转换，结果落盘缓存。
pub async fn prepare_sing(
    song: &Song,
    svc: &SingConfig,
    cache: &Path,
) -> Result<SingAudio, String> {
    if song.songmid.is_empty() {
        return Err("这首歌缺少 songmid，无法准备演唱音频".to_owned());
    }
    let use_svc = !svc.base_url.trim().is_empty();
    let file_name = if !song.local_path.is_empty() {
        if use_svc {
            sing_svc_cache_name(&song.songmid, &svc.spk, svc.pitch)
        } else {
            local_sing_cache_name(&song.songmid, &song.local_path, false)
        }
    } else if use_svc {
        sing_svc_cache_name(&song.songmid, &svc.spk, svc.pitch)
    } else {
        sing_cache_name(&song.songmid, false)
    };
    let target = cache.join(&file_name);
    if target.is_file()
        && tokio::fs::metadata(&target)
            .await
            .map(|meta| meta.len() > 0)
            .unwrap_or(false)
    {
        return Ok(SingAudio {
            file: file_name,
            converted: use_svc,
        });
    }
    tokio::fs::create_dir_all(cache)
        .await
        .map_err(|error| format!("无法创建演唱缓存目录:{error}"))?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|error| error.to_string())?;

    if !song.local_path.is_empty() {
        // 目录优先：同目录已有 AI 成品（<歌名>_AI.wav）且未指定不同说话人时直接复用；
        // 若显式更改了 pitch/spk，则走带参数的缓存与转换
        if use_svc {
            let cover = cover_path_for(Path::new(&song.local_path));
            if cover.is_file()
                && tokio::fs::metadata(&cover)
                    .await
                    .map(|meta| meta.len() > 0)
                    .unwrap_or(false)
            {
                let bytes = tokio::fs::read(&cover)
                    .await
                    .map_err(|error| format!("读取 AI 成品失败:{error}"))?;
                tokio::fs::write(&target, &bytes)
                    .await
                    .map_err(|error| format!("写入演唱缓存失败:{error}"))?;
                return Ok(SingAudio {
                    file: file_name,
                    converted: true,
                });
            }
        }
        let source_bytes = tokio::fs::read(&song.local_path)
            .await
            .map_err(|error| format!("读取本地音源失败：{error}"))?;
        if source_bytes.is_empty() {
            return Err("本地音源文件为空".to_owned());
        }
        if !use_svc {
            tokio::fs::write(&target, &source_bytes)
                .await
                .map_err(|error| format!("写入本地音源缓存失败：{error}"))?;
            return Ok(SingAudio {
                file: file_name,
                converted: false,
            });
        }
        let converted = convert_with_svc(&client, svc, source_bytes).await?;
        tokio::fs::write(&target, &converted)
            .await
            .map_err(|error| format!("写入演唱缓存失败:{error}"))?;
        // 成品存回音源目录，下次直接复用；保存失败不阻断本次播放
        let cover = cover_path_for(Path::new(&song.local_path));
        if let Err(error) = tokio::fs::write(&cover, &converted).await {
            eprintln!("save AI cover to source folder failed: {error}");
        }
        return Ok(SingAudio {
            file: file_name,
            converted: true,
        });
    }

    let source_path = cache.join(sing_cache_name(&song.songmid, false));
    let source_bytes = if source_path.is_file()
        && tokio::fs::metadata(&source_path)
            .await
            .map(|meta| meta.len() > 0)
            .unwrap_or(false)
    {
        tokio::fs::read(&source_path)
            .await
            .map_err(|error| format!("读取演唱缓存失败:{error}"))?
    } else {
        let url = resolve_qq_play_url(&client, &song.songmid).await?;
        let bytes = client
            .get(&url)
            .send()
            .await
            .map_err(|error| format!("下载试听音频失败:{error}"))?
            .error_for_status()
            .map_err(|error| format!("下载试听音频失败:{error}"))?
            .bytes()
            .await
            .map_err(|error| error.to_string())?
            .to_vec();
        if bytes.is_empty() {
            return Err("下载的试听音频为空".to_owned());
        }
        if let Err(error) = tokio::fs::write(&source_path, &bytes).await {
            eprintln!("sing cache write failed: {error}");
        }
        bytes
    };
    if !use_svc {
        return Ok(SingAudio {
            file: file_name,
            converted: false,
        });
    }
    let converted = convert_with_svc(&client, svc, source_bytes).await?;
    tokio::fs::write(&target, &converted)
        .await
        .map_err(|error| format!("写入演唱缓存失败:{error}"))?;
    Ok(SingAudio {
        file: file_name,
        converted: true,
    })
}

/// QQ 音乐 vkey 解析：拿到可直接播放的试听地址。
/// 旧 UrlGetVkey 已会返回 500003；网页端使用 GetVkeyServer/CgiGetVkey，
/// 且必须带 comm、filename 与 loginflag。匿名不可用的 VIP 曲目会返回 104003。
async fn resolve_qq_play_url(client: &reqwest::Client, songmid: &str) -> Result<String, String> {
    let body = qq_play_url_request(songmid);
    let data: serde_json::Value = client
        .post("https://u.y.qq.com/cgi-bin/musicu.fcg")
        .header("Referer", "https://y.qq.com/")
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("解析试听地址失败:{error}"))?
        .json()
        .await
        .map_err(|error| format!("解析试听地址失败:{error}"))?;
    let request_data = data.pointer("/req_0/data");
    let info = request_data.and_then(|value| value.pointer("/midurlinfo/0"));
    let purl = info
        .and_then(|value| value.get("purl"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if purl.is_empty() {
        let result = info
            .and_then(|value| value.get("result"))
            .and_then(serde_json::Value::as_i64)
            .or_else(|| {
                data.pointer("/req_0/code")
                    .and_then(serde_json::Value::as_i64)
            })
            .unwrap_or_default();
        return Err(if result == 104003 {
            "这首歌无试听权限（可能是 VIP 专享），无法演唱".to_owned()
        } else {
            format!("QQ 音乐未返回可用试听地址（错误码 {result}）")
        });
    }
    if purl.starts_with("https://") || purl.starts_with("http://") {
        return Ok(purl.to_owned());
    }
    // 实测部分 sip 节点会对有效 purl 返回 404，ws.stream 节点兼容性更好；
    // check_sing_source 还会实际请求一次，失败可继续尝试其他候选。
    Ok(format!("http://ws.stream.qqmusic.qq.com/{purl}"))
}

fn qq_play_url_request(songmid: &str) -> serde_json::Value {
    serde_json::json!({
        "comm": { "uin": 0, "format": "json", "ct": 24, "cv": 0 },
        "req_0": {
            "module": "vkey.GetVkeyServer",
            "method": "CgiGetVkey",
            "param": {
                "filename": [format!("C400{songmid}.m4a")],
                "guid": "9667980348",
                "songmid": [songmid],
                "songtype": [0],
                "uin": "0",
                "loginflag": 1,
                "platform": "20"
            }
        }
    })
}

/// 通过文件头识别常见音频容器；本地 `.mflac` 若实际是 QQ 加密格式会在这里失败，
/// 而不是把无法解码的数据继续交给 RVC。
fn sniff_audio_extension(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"RIFF") {
        "wav"
    } else if bytes.starts_with(b"fLaC") {
        "flac"
    } else if bytes.starts_with(b"ID3")
        || bytes.first().is_some_and(|byte| {
            *byte == 0xFF && bytes.get(1).is_some_and(|byte| *byte & 0xE0 == 0xE0)
        })
    {
        "mp3"
    } else {
        "m4a"
    }
}

/// 把下载或本地的 M4A/AAC/WAV/FLAC/MP3 解码成 RVC 能稳定读取的 16-bit PCM WAV。
/// Applio 的精简环境未必安装 FFmpeg，不能直接把扩展名改成 .wav 后交给它。
fn decode_audio_to_wav(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use symphonia::core::{
        audio::SampleBuffer,
        codecs::{DecoderOptions, CODEC_TYPE_NULL},
        errors::Error as SymphoniaError,
        formats::FormatOptions,
        io::{MediaSourceStream, MediaSourceStreamOptions},
        meta::MetadataOptions,
        probe::Hint,
    };

    let source = std::io::Cursor::new(bytes.to_vec());
    let stream = MediaSourceStream::new(Box::new(source), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    hint.with_extension(sniff_audio_extension(bytes));
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|error| format!("识别下载音频失败：{error}"))?;
    let mut format = probed.format;
    let (track_id, codec_params) = format
        .tracks()
        .iter()
        .find(|track| track.codec_params.codec != CODEC_TYPE_NULL)
        .map(|track| (track.id, track.codec_params.clone()))
        .ok_or_else(|| "下载音频中没有可解码的音轨".to_owned())?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|error| format!("创建音频解码器失败：{error}"))?;
    let mut sample_rate = 0_u32;
    let mut channel_count = 0_usize;
    let mut samples = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(error) => return Err(format!("读取音频数据失败：{error}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                sample_rate = spec.rate;
                channel_count = spec.channels.count();
                let mut buffer = SampleBuffer::<i16>::new(decoded.capacity() as u64, spec);
                buffer.copy_interleaved_ref(decoded);
                samples.extend_from_slice(buffer.samples());
            }
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(error) => return Err(format!("解码下载音频失败：{error}")),
        }
    }
    if samples.is_empty() || sample_rate == 0 || channel_count == 0 {
        return Err("下载音频解码后没有有效声音数据".to_owned());
    }

    let channels = u16::try_from(channel_count).map_err(|_| "音频声道数异常".to_owned())?;
    let data_len = u32::try_from(samples.len() * std::mem::size_of::<i16>())
        .map_err(|_| "解码后的音频过大".to_owned())?;
    let block_align = channels * 2;
    let byte_rate = sample_rate * u32::from(block_align);
    let mut wav = Vec::with_capacity(44 + data_len as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16_u32.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&16_u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(wav)
}

/// 演唱引擎（Applio/RVC 适配层，so-vits-svc 兼容协议）：POST {base}/wav，表单字段 spk / f0_up_key + wav 文件，返回 wav
async fn convert_with_svc(
    client: &reqwest::Client,
    svc: &SingConfig,
    wav_bytes: Vec<u8>,
) -> Result<Vec<u8>, String> {
    let wav_bytes = tokio::task::spawn_blocking(move || decode_audio_to_wav(&wav_bytes))
        .await
        .map_err(|error| format!("解码任务中断：{error}"))??;
    let base = svc.base_url.trim().trim_end_matches('/');
    let part = reqwest::multipart::Part::bytes(wav_bytes)
        .file_name("sing.wav")
        .mime_str("audio/wav")
        .map_err(|error| error.to_string())?;
    let form = reqwest::multipart::Form::new()
        .text("spk", svc.spk.clone())
        .text("f0_up_key", svc.pitch.to_string())
        .part("wav", part);
    let response = client
        .post(format!("{base}/wav"))
        .multipart(form)
        .send()
        .await
        .map_err(|error| format!("连接演唱引擎失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("演唱引擎返回 {}", response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("读取转换结果失败:{error}"))?
        .to_vec();
    if bytes.len() < 44 {
        return Err("演唱引擎返回的音频无效".to_owned());
    }
    Ok(bytes)
}

pub struct SongManager {
    state: Mutex<SongState>,
    http: reqwest::Client,
}

impl SongManager {
    pub fn new() -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            state: Mutex::new(SongState::default()),
            http,
        })
    }

    /// 唱歌入队前确认音源可用，避免不可试听曲目进入队列后被静默跳过。
    pub async fn check_sing_source(&self, song: &Song) -> Result<(), String> {
        if song.songmid.is_empty() {
            return Err("这首歌缺少 songmid，无法准备演唱音频".to_owned());
        }
        let url = resolve_qq_play_url(&self.http, &song.songmid).await?;
        // 有些候选会返回 purl，但 CDN 实际为 404；只请求响应头/首段，不下载整首歌。
        let response = self
            .http
            .get(url)
            .header(reqwest::header::RANGE, "bytes=0-1023")
            .header(reqwest::header::REFERER, "https://y.qq.com/")
            .send()
            .await
            .map_err(|error| format!("检查试听音频失败：{error}"))?;
        if !response.status().is_success() {
            return Err(format!("试听音频下载返回 {}", response.status()));
        }
        Ok(())
    }

    /// 返回按匹配度排序的候选（最多 12 首）。唱歌会逐个验证试听可用性，
    /// 热门 VIP 原唱常排在前面，需要给后面的可试听版本留机会。
    pub async fn search_candidates(
        &self,
        title: &str,
        artist: Option<&str>,
    ) -> Result<Vec<Song>, String> {
        let title = title.trim();
        if title.is_empty() {
            return Err("歌名不能为空".to_owned());
        }
        let artist = artist.map(str::trim).filter(|value| !value.is_empty());
        let mut queries: Vec<String> = Vec::new();
        if let Some(artist) = artist {
            queries.push(format!("{artist} {title}"));
        }
        queries.push(title.to_owned());
        if let Some(artist) = artist {
            queries.push(format!("{title} {artist}"));
        }
        queries.dedup();

        let mut scored: Vec<(Song, f64)> = Vec::new();
        for query in &queries {
            for item in self.fetch_song_list(query).await? {
                let song = song_from_item(&item);
                if song.title.is_empty() {
                    continue;
                }
                let mut score = song_match_score(query, &song.title, &song.artist);
                if let Some(artist) = artist {
                    let candidate = normalize(&song.artist);
                    if candidate.contains(&normalize(artist)) {
                        score += 0.2;
                    } else {
                        score -= 0.15;
                    }
                }
                scored.push((song, score));
            }
        }
        scored.sort_by(|left, right| {
            right
                .1
                .partial_cmp(&left.1)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        scored.dedup_by(|left, right| {
            if !left.0.id.is_empty() && !right.0.id.is_empty() {
                left.0.id == right.0.id
            } else {
                same_song(&left.0, &right.0)
            }
        });
        let best = scored.first().map(|(_, score)| *score).unwrap_or(0.0);
        if best < 0.45 {
            return Err("QQ 音乐没有搜到这首歌".to_owned());
        }
        Ok(scored
            .into_iter()
            .filter(|(_, score)| *score >= 0.45)
            .map(|(song, _)| song)
            .take(12)
            .collect())
    }

    async fn fetch_song_list(&self, query: &str) -> Result<Vec<serde_json::Value>, String> {
        let response = self
            .http
            .get("https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp")
            .query(&[("format", "json"), ("p", "1"), ("n", "20"), ("w", query)])
            .header("Referer", "https://y.qq.com/")
            .send()
            .await
            .map_err(|error| format!("QQ 音乐搜索失败：{error}"))?;
        if !response.status().is_success() {
            return Err(format!("QQ 音乐搜索返回 {}", response.status()));
        }
        let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        Ok(data
            .pointer("/data/song/list")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    /// 把「歌单 id / 分享长链 / 分享短链」统一解析成 disstid。
    pub async fn resolve_disstid(&self, input: &str) -> Result<String, String> {
        let text = input.trim().to_owned();
        if text.is_empty() {
            return Err("请填入歌单 id 或分享链接".to_owned());
        }
        if let Some(id) = extract_disstid(&text) {
            return Ok(id);
        }
        if !text.starts_with("http") {
            return Err("没识别出歌单 id，请粘贴完整的分享链接".to_owned());
        }
        let response = self
            .http
            .get(&text)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .send()
            .await
            .map_err(|error| format!("打开分享链接失败：{error}"))?;
        if let Some(id) = extract_disstid(response.url().as_str()) {
            return Ok(id);
        }
        let body = response.text().await.unwrap_or_default();
        extract_disstid(&body)
            .ok_or_else(|| "分享链接里没有歌单 id，请改用歌单页面的链接".to_owned())
    }

    /// 从 QQ 音乐歌单（disstid）拉取歌曲列表。
    pub async fn fetch_playlist(&self, disstid: &str) -> Result<Vec<Song>, String> {
        let payload = serde_json::json!({
            "comm": { "ct": 24, "cv": 0 },
            "req": {
                "module": "music.srfDissInfo.DissInfo",
                "method": "CgiGetDiss",
                "param": { "disstid": disstid.parse::<i64>().unwrap_or(0), "dirid": 0, "tag": 1, "song_begin": 0, "song_num": 1000 }
            }
        });
        let response = self
            .http
            .post("https://u.y.qq.com/cgi-bin/musicu.fcg")
            .header("Referer", "https://y.qq.com/")
            .json(&payload)
            .send()
            .await
            .map_err(|error| format!("读取歌单失败：{error}"))?;
        if !response.status().is_success() {
            return Err(format!("读取歌单返回 {}", response.status()));
        }
        let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        let items = data
            .pointer("/req/data/songlist")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut songs: Vec<Song> = Vec::new();
        for item in &items {
            if let Some(song) = song_from_playlist_item(item) {
                if !songs.iter().any(|existing| same_song(existing, &song)) {
                    songs.push(song);
                }
            }
        }
        if songs.is_empty() {
            return Err("歌单为空或无法读取，请确认歌单是公开分享的".to_owned());
        }
        Ok(songs)
    }

    pub fn set_playlist(&self, songs: Vec<Song>) -> usize {
        let mut state = self.state.lock().expect("song lock poisoned");
        state.playlist = songs;
        state.playlist_cursor = 0;
        state.playlist.len()
    }

    pub fn playlist_len(&self) -> usize {
        self.state
            .lock()
            .expect("song lock poisoned")
            .playlist
            .len()
    }

    /// 标记歌单播放状态
    pub fn set_playlist_playing(&self, playing: bool) {
        let mut state = self.state.lock().expect("song lock poisoned");
        state.playlist_playing = playing;
        if playing {
            state.last_autoplay_at = 0;
        }
    }

    pub fn playlist_playing(&self) -> bool {
        self.state
            .lock()
            .expect("song lock poisoned")
            .playlist_playing
    }

    /// 停止歌单连播：只是不再自动补歌，当前曲继续放完
    pub fn stop_playlist(&self) {
        let mut state = self.state.lock().expect("song lock poisoned");
        state.playlist_playing = false;
    }

    /// 丢弃当前曲（仅当它来自歌单连播时用），让观众点歌可以立刻顶上。
    pub fn drop_current_if_autoplay(&self) -> bool {
        let mut state = self.state.lock().expect("song lock poisoned");
        let from_playlist = state
            .current
            .as_ref()
            .map(|song| song.autoplay)
            .unwrap_or(false);
        if from_playlist {
            state.current = None;
            state.started_at = 0;
        }
        from_playlist
    }

    #[cfg(test)]
    pub fn add_song(&self, mut song: Song, now: i64) -> Result<SongSnapshot, String> {
        let mut state = self.state.lock().expect("song lock poisoned");
        if state
            .current
            .as_ref()
            .is_some_and(|current| same_song(current, &song))
            || state.queue.iter().any(|queued| same_song(queued, &song))
        {
            return Err("这首歌正在播放或已在队列中".to_owned());
        }
        if state.queue.len() >= 30 {
            return Err("点歌队列已满 30 首".to_owned());
        }
        // 本地文件的播放时长由浏览器音频自然结束决定，duration 保持 0，避免被统一切歌规则提前截断。
        if song.duration_ms == 0 && song.local_path.is_empty() {
            song.duration_ms = 240_000;
        }
        if state.current.is_none() {
            state.current = Some(song);
            state.started_at = now;
        } else if song.priority {
            state.queue.push_front(song);
        } else {
            state.queue.push_back(song);
        }
        Ok(snapshot(&state, now))
    }

    /// 观众/主播点歌入队（或顶掉正在连播的背景歌单曲目），保留原歌单连播开关，
    /// 以便整组点歌队列播完后自动切回原有歌单。返回值 `(snapshot, should_start_immediately)`。
    pub fn add_requested_song(
        &self,
        mut song: Song,
        now: i64,
    ) -> Result<(SongSnapshot, bool), String> {
        song.autoplay = false;
        let mut state = self.state.lock().expect("song lock poisoned");
        let duplicate_current = state
            .current
            .as_ref()
            .is_some_and(|current| !current.autoplay && same_song(current, &song));
        if duplicate_current || state.queue.iter().any(|queued| same_song(queued, &song)) {
            return Err("这首歌正在播放或已在队列中".to_owned());
        }
        if state.queue.len() >= 30 {
            return Err("点歌队列已满 30 首".to_owned());
        }
        if song.duration_ms == 0 && song.local_path.is_empty() {
            song.duration_ms = 240_000;
        }
        let preempt = state
            .current
            .as_ref()
            .is_none_or(|current| current.autoplay);
        if preempt {
            state.current = Some(song);
            state.started_at = now;
            state.last_autoplay_at = 0;
        } else if song.priority {
            state.queue.push_front(song);
        } else {
            state.queue.push_back(song);
        }
        Ok((snapshot(&state, now), preempt))
    }

    /// 当点歌队列播完空闲且原有歌单处于开启状态时，无缝切回并续播下一首原歌单曲目。
    pub fn resume_playlist_if_idle(&self, now: i64) -> Option<SongSnapshot> {
        let mut state = self.state.lock().expect("song lock poisoned");
        let total = state.playlist.len();
        if !state.playlist_playing
            || state.current.is_some()
            || !state.queue.is_empty()
            || total == 0
        {
            return None;
        }
        if state.last_autoplay_at > 0 && now - state.last_autoplay_at < 1500 {
            return None;
        }
        let index = state.playlist_cursor % total;
        state.playlist_cursor = state.playlist_cursor.wrapping_add(1);
        let mut song = state.playlist[index].clone();
        song.autoplay = true;
        if song.duration_ms == 0 && song.local_path.is_empty() {
            song.duration_ms = 240_000;
        }
        state.current = Some(song);
        state.started_at = now;
        state.last_autoplay_at = now;
        Some(snapshot(&state, now))
    }

    /// 切歌。`expected` 为调用方期望切掉的当前曲（id 或 songmid）：
    /// 后端 tick 与前端自然播完回执都会驱动切歌，若另一方已先行切走，
    /// 期望不匹配时返回 `(当前快照, false)` 且不再触发重播，避免连跳或重放刚切换的下一首。
    pub fn skip(
        &self,
        now: i64,
        force: bool,
        min_play_sec: u64,
        expected: Option<&str>,
    ) -> Result<(SongSnapshot, bool), String> {
        let mut state = self.state.lock().expect("song lock poisoned");
        if let Some(expected) = expected.map(str::trim).filter(|value| !value.is_empty()) {
            let matches_current = state
                .current
                .as_ref()
                .is_some_and(|song| song.id == expected || song.songmid == expected);
            if !matches_current {
                return Ok((snapshot(&state, now), false));
            }
        }
        if !force && state.current.is_some() && now - state.started_at < min_play_sec as i64 * 1000
        {
            return Err(format!("当前歌曲至少播放 {min_play_sec} 秒"));
        }
        state.current = state.queue.pop_front();
        state.started_at = now;
        if state.current.is_none() {
            state.last_autoplay_at = 0;
        }
        Ok((snapshot(&state, now), true))
    }

    pub fn tick(&self, now: i64, min_play_sec: u64, full_play: bool) -> bool {
        let mut state = self.state.lock().expect("song lock poisoned");
        let finished = state.current.as_ref().is_some_and(|song| {
            if song.duration_ms == 0 {
                return false;
            }
            // 完整播放：等唱/放完；否则到「每首最少播放」时间就切歌
            let limit = if full_play {
                song.duration_ms as i64
            } else {
                (min_play_sec as i64 * 1000)
                    .max(15_000)
                    .min(song.duration_ms as i64)
            };
            now - state.started_at >= limit
        });
        if !finished {
            return false;
        }
        state.current = state.queue.pop_front();
        state.started_at = now;
        if state.current.is_none() {
            state.last_autoplay_at = 0;
        }
        true
    }

    pub fn snapshot(&self, now: i64) -> SongSnapshot {
        snapshot(&self.state.lock().expect("song lock poisoned"), now)
    }

    /// 演唱音频实际开始播放时重置计时起点，避免 RVC 转换耗时占用播放时长导致提前切歌
    pub fn reset_current_started_at(&self, now: i64) {
        let mut state = self.state.lock().expect("song lock poisoned");
        if state.current.is_some() {
            state.started_at = now;
        }
    }

    pub fn play_current(&self) -> Result<String, String> {
        let song = self
            .state
            .lock()
            .expect("song lock poisoned")
            .current
            .clone()
            .ok_or_else(|| "当前没有可播放的歌曲".to_owned())?;
        let Some(exe) = find_qq_music() else {
            return Err("未检测到本机 QQ 音乐客户端".to_owned());
        };
        if song.id.is_empty() || !song.id.chars().all(|character| character.is_ascii_digit()) {
            return Err("QQ 音乐歌曲 ID 无效".to_owned());
        }
        Command::new(exe)
            .args([
                "/playbysongid",
                &format!("cmd_count==1&&id_0=={}&&songtype_0==0", song.id),
            ])
            .spawn()
            .map_err(|error| format!("QQ 音乐启动失败：{error}"))?;
        Ok("已调用 QQ 音乐客户端".to_owned())
    }
}

#[cfg(test)]
mod lyric_tests {
    use super::parse_lrc;

    #[test]
    #[cfg(target_os = "windows")]
    fn finds_exe_inside_version_directory() {
        let root = std::env::temp_dir().join("qqmusic-find-test");
        let version = root.join("QQMusic2281.01.20.00");
        std::fs::create_dir_all(&version).expect("mkdir");
        std::fs::write(version.join("QQMusic.exe"), b"").expect("touch exe");
        let found = super::find_qq_music_in(&root);
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(found, Some(version.join("QQMusic.exe")));
    }

    #[test]
    fn playlist_item_keeps_numeric_id_and_marks_autoplay() {
        let item = serde_json::json!({
            "id": 383279457,
            "mid": "0039MnYb0qxYhV",
            "name": "晴天",
            "interval": 269,
            "singer": [{ "name": "周杰伦" }],
            "album": { "mid": "000MkMni19ClKG" }
        });
        let song = super::song_from_playlist_item(&item).expect("song");
        assert_eq!(song.id, "383279457");
        assert_eq!(song.songmid, "0039MnYb0qxYhV");
        assert_eq!(song.title, "晴天");
        assert_eq!(song.artist, "周杰伦");
        assert_eq!(song.duration_ms, 269_000);
        assert!(song.cover.contains("000MkMni19ClKG"));
        assert!(song.autoplay);
    }

    #[test]
    fn playlist_item_without_numeric_id_is_skipped() {
        let item = serde_json::json!({ "mid": "0039MnYb0qxYhV", "name": "晴天" });
        assert!(super::song_from_playlist_item(&item).is_none());
    }

    #[test]
    fn parses_lrc_with_tags_and_multiple_stamps() {
        let raw = "[ti:晴天]\n[ar:周杰伦]\n[offset:0]\n[00:00.00]晴天 - 周杰伦\n[00:02.25]词：周杰伦\n[00:13.50][00:20.00]副歌\n";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].time_ms, 0);
        assert_eq!(lines[0].text, "晴天 - 周杰伦");
        assert_eq!(lines[1].time_ms, 2250);
        assert_eq!(lines[2].time_ms, 13500);
        assert_eq!(lines[3].time_ms, 20000);
    }

    #[tokio::test]
    #[ignore = "需要联网访问 QQ 音乐"]
    async fn fetches_live_lyrics() {
        let lines = super::fetch_lyrics("0039MnYb0qxYhV").await.expect("lyrics");
        assert!(lines.len() > 10, "歌词行数太少：{}", lines.len());
        assert!(lines
            .windows(2)
            .all(|pair| pair[0].time_ms <= pair[1].time_ms));
        assert!(!lines[0].text.is_empty());
    }
}

fn song_from_item(item: &serde_json::Value) -> Song {
    Song {
        id: item
            .get("songid")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or_default()
            .to_string(),
        songmid: item
            .get("songmid")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        title: decode_entities(
            item.get("songname")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default(),
        ),
        artist: item
            .get("singer")
            .and_then(serde_json::Value::as_array)
            .map(|singers| {
                singers
                    .iter()
                    .filter_map(|singer| singer.get("name")?.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            })
            .filter(|artist| !artist.is_empty())
            .unwrap_or_else(|| "未知歌手".to_owned()),
        duration_ms: item
            .get("interval")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or_default()
            * 1000,
        cover: item
            .get("albummid")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("https://y.gtimg.cn/music/photo_new/T002R300x300M000{id}.jpg"))
            .unwrap_or_default(),
        web_url: item
            .get("songmid")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("https://y.qq.com/n/ryqq/songDetail/{id}"))
            .unwrap_or_else(|| "https://y.qq.com/".to_owned()),
        requested_by: String::new(),
        requester_id: String::new(),
        priority: false,
        play_mode: default_play_mode(),
        autoplay: false,
        local_path: String::new(),
        highlight_start_ms: 0,
        highlight_duration_ms: 0,
    }
}

fn snapshot(state: &SongState, now: i64) -> SongSnapshot {
    SongSnapshot {
        current: state.current.clone(),
        queue: state.queue.iter().cloned().collect(),
        elapsed_ms: if state.current.is_some() {
            (now - state.started_at).max(0) as u64
        } else {
            0
        },
        last_error: state.last_error.clone(),
    }
}

fn same_song(a: &Song, b: &Song) -> bool {
    if !a.id.is_empty() && !b.id.is_empty() {
        return a.id == b.id;
    }
    normalize(&a.title) == normalize(&b.title) && normalize(&a.artist) == normalize(&b.artist)
}

fn normalize(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

fn decode_entities(text: &str) -> String {
    text.replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&#39;", "'")
}

/// 匹配用的归一化：转小写，去掉空白与常见中英标点
fn normalize_match_text(raw: &str) -> String {
    raw.chars()
        .filter(|character| {
            !character.is_whitespace()
                && !matches!(
                    character,
                    '《' | '》'
                        | '，'
                        | '。'
                        | '！'
                        | '？'
                        | '、'
                        | '·'
                        | '（'
                        | '）'
                        | ','
                        | '.'
                        | '!'
                        | '?'
                        | ';'
                        | ':'
                        | '"'
                        | '\''
                        | '('
                        | ')'
                        | '-'
                        | '_'
                        | '&'
                        | '+'
                        | '/'
                        | '~'
                )
        })
        .flat_map(|character| character.to_lowercase())
        .collect()
}

/// 二元组 Dice 系数，用来衡量两个名字的相似程度（0..1）
fn bigram_dice(left: &str, right: &str) -> f64 {
    let left_chars = left.chars().collect::<Vec<_>>();
    let right_chars = right.chars().collect::<Vec<_>>();
    if left_chars.len() < 2 || right_chars.len() < 2 {
        return if left == right { 1.0 } else { 0.0 };
    }
    let mut used = vec![false; right_chars.len()];
    let mut hit = 0usize;
    for index in 0..left_chars.len() - 1 {
        for start in 0..right_chars.len() - 1 {
            if !used[start]
                && left_chars[index] == right_chars[start]
                && left_chars[index + 1] == right_chars[start + 1]
            {
                used[start] = true;
                hit += 1;
                break;
            }
        }
    }
    let total = (left_chars.len() - 1) + (right_chars.len() - 1);
    (2.0 * hit as f64) / total as f64
}

/// 歌名相似度：完全一致最高，包含关系按覆盖比例给分，其余走二元组相似
fn title_similarity(query: &str, title: &str) -> f64 {
    if query == title {
        return 1.0;
    }
    let query_len = query.chars().count() as f64;
    let title_len = title.chars().count() as f64;
    let dice = bigram_dice(query, title);
    // 查询里包含歌名：歌名至少占一半才认为点的是这首，否则只是碰巧带了几个字
    if title_len >= 2.0 && query.contains(title) && title_len * 2.0 >= query_len {
        return dice.max(0.55 + 0.35 * (title_len / query_len));
    }
    // 查询是歌名的一部分（少打了几个字）
    if title.contains(query) {
        return dice.max(0.82);
    }
    dice
}

/// 给搜索结果打分：歌名越像分越高，命中歌手名再加分
fn song_match_score(query: &str, title: &str, artist: &str) -> f64 {
    let query = normalize_match_text(query);
    let title = normalize_match_text(title);
    let artist = normalize_match_text(artist);
    if query.is_empty() || title.is_empty() {
        return 0.0;
    }
    let mut score = title_similarity(&query, &title);
    if !artist.is_empty() && (query.contains(&artist) || artist.contains(&query)) {
        // 「歌名 歌手」这种输入：去掉歌手再比一次歌名
        let stripped = query.replace(&artist, "");
        if !stripped.is_empty() {
            score = score.max(title_similarity(&stripped, &title));
        }
        score = (score + 0.12).min(1.0);
    }
    score
}

/// 在安装目录里找 QQMusic.exe：既支持根目录直接放 exe，也支持
/// `QQMusic<版本号>\QQMusic.exe` 这种带版本子目录的装法。
#[cfg(target_os = "windows")]
fn find_qq_music_in(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let direct = dir.join("QQMusic.exe");
    if direct.is_file() {
        return Some(direct);
    }
    let mut versions: Vec<std::path::PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    // 版本目录形如 QQMusic2281.01.20.00，倒序取最新的那个。
    versions.sort();
    versions.reverse();
    for version in versions {
        let exe = version.join("QQMusic.exe");
        if exe.is_file() {
            return Some(exe);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn find_qq_music() -> Option<std::path::PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push(
            std::path::PathBuf::from(&local)
                .join("Programs")
                .join("Tencent")
                .join("QQMusic"),
        );
        roots.push(
            std::path::PathBuf::from(local)
                .join("Tencent")
                .join("QQMusic"),
        );
    }
    if let Some(program) = std::env::var_os("ProgramFiles") {
        roots.push(
            std::path::PathBuf::from(program)
                .join("Tencent")
                .join("QQMusic"),
        );
    }
    if let Some(program) = std::env::var_os("ProgramFiles(x86)") {
        roots.push(
            std::path::PathBuf::from(&program)
                .join("Tencent")
                .join("QQMusic"),
        );
    }
    if let Some(found) = roots.iter().find_map(|root| find_qq_music_in(root)) {
        return Some(found);
    }
    // 其余盘符（如装在 E:\Program Files (x86)）：扫所有固定盘
    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", letter as char);
        if !std::path::Path::new(&drive).exists() {
            continue;
        }
        for folder in ["Program Files", "Program Files (x86)"] {
            let root = std::path::PathBuf::from(format!("{drive}{folder}"))
                .join("Tencent")
                .join("QQMusic");
            if let Some(found) = find_qq_music_in(&root) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn find_qq_music() -> Option<std::path::PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(id: &str, user: &str) -> Song {
        Song {
            id: id.to_owned(),
            ..Song::requested("晴天", "周杰伦", user, "观众")
        }
    }

    #[test]
    fn first_song_plays_and_later_songs_queue() {
        let manager = SongManager::new().unwrap();
        let now = 1000;
        assert_eq!(
            manager
                .add_song(song("1", "u1"), now)
                .unwrap()
                .current
                .unwrap()
                .id,
            "1"
        );
        let state = manager.add_song(song("2", "u2"), now).unwrap();
        assert_eq!(state.queue.len(), 1);
        assert_eq!(state.current.unwrap().id, "1");
    }

    #[test]
    fn duplicate_song_is_rejected() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 0).unwrap();
        assert!(manager.add_song(song("1", "u2"), 0).is_err());
    }

    #[test]
    fn minimum_play_time_blocks_early_skip() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 0).unwrap();
        manager.add_song(song("2", "u2"), 0).unwrap();
        assert!(manager.skip(30_000, false, 60, None).is_err());
        let (snap, advanced) = manager.skip(60_000, false, 60, None).unwrap();
        assert!(advanced);
        assert_eq!(snap.current.unwrap().id, "2");
    }

    #[test]
    fn elapsed_time_is_reported() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 1000).unwrap();
        assert_eq!(manager.snapshot(6000).elapsed_ms, 5000);
    }

    #[test]
    fn skip_with_stale_expected_does_not_double_advance() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 0).unwrap();
        manager.add_song(song("2", "u2"), 0).unwrap();
        manager.add_song(song("3", "u3"), 0).unwrap();
        // 后端 tick 已先把 1 切成 2
        assert!(manager.tick(300_000, 60, true));
        assert_eq!(manager.snapshot(300_000).current.unwrap().id, "2");
        // 前端拿着「刚播完的 1」来切歌：期望不匹配，不再推进，2 不会被一闪而过
        let (snap, advanced) = manager.skip(301_000, true, 60, Some("1")).unwrap();
        assert!(!advanced);
        assert_eq!(snap.current.unwrap().id, "2");
        // 期望匹配（按 id 或 songmid）时正常切歌
        let (snap, advanced) = manager.skip(302_000, true, 60, Some("2")).unwrap();
        assert!(advanced);
        assert_eq!(snap.current.unwrap().id, "3");
    }

    #[test]
    fn requested_queue_preempts_playlist_and_auto_resumes_after_finishing() {
        let manager = SongManager::new().unwrap();
        let mut p1 = song("p1", "playlist");
        p1.autoplay = true;
        let mut p2 = song("p2", "playlist");
        p2.autoplay = true;
        manager.set_playlist(vec![p1, p2]);
        manager.set_playlist_playing(true);

        // 1. 歌单开始播放第一首 P1
        let start = manager.resume_playlist_if_idle(1000).expect("starts p1");
        assert_eq!(start.current.as_ref().unwrap().id, "p1");
        assert!(start.current.as_ref().unwrap().autoplay);

        // 2. 观众连续点歌 R1、R2：R1 立即顶掉 P1，R2 排队；原歌单状态保持开启
        let (snap1, start1) = manager.add_requested_song(song("r1", "u1"), 2000).unwrap();
        assert!(start1);
        assert_eq!(snap1.current.as_ref().unwrap().id, "r1");
        assert!(manager.playlist_playing());

        let (snap2, start2) = manager.add_requested_song(song("r2", "u2"), 2100).unwrap();
        assert!(!start2);
        assert_eq!(snap2.queue.len(), 1);
        assert_eq!(snap2.queue[0].id, "r2");

        // 3. R1 到时切 R2；R2 播完后队列清空，立刻无缝切回原歌单 P2
        assert!(manager.tick(250_000, 60, true));
        assert_eq!(manager.snapshot(250_000).current.unwrap().id, "r2");
        assert!(manager.resume_playlist_if_idle(250_100).is_none());

        assert!(manager.tick(500_000, 60, true));
        assert!(manager.snapshot(500_000).current.is_none());
        let resumed = manager
            .resume_playlist_if_idle(500_000)
            .expect("auto resumes playlist after requested queue ends");
        assert_eq!(resumed.current.as_ref().unwrap().id, "p2");
        assert!(resumed.current.as_ref().unwrap().autoplay);
    }

    #[test]
    fn skip_last_requested_song_resumes_playlist_unless_explicitly_stopped() {
        let manager = SongManager::new().unwrap();
        let mut p1 = song("p1", "playlist");
        p1.autoplay = true;
        manager.set_playlist(vec![p1]);
        manager.set_playlist_playing(true);
        assert!(manager.resume_playlist_if_idle(1000).is_some());

        // 同名点歌抢占正在播放的歌单曲目，不应误报重复
        let mut same_as_p1 = song("p1", "viewer");
        same_as_p1.autoplay = true; // 即便入参意外带 true，也会强制清为 false
        let (snap, started) = manager.add_requested_song(same_as_p1, 2000).unwrap();
        assert!(started);
        assert!(!snap.current.unwrap().autoplay);

        // 跳过最后一首点歌：清掉防抖，立即恢复原歌单
        let (skipped, advanced) = manager.skip(2200, true, 60, None).unwrap();
        assert!(advanced);
        assert!(skipped.current.is_none());
        let resumed = manager
            .resume_playlist_if_idle(2200)
            .expect("skipping last request immediately resumes playlist");
        assert_eq!(resumed.current.unwrap().id, "p1");

        // 只有主播显式暂停歌单后，播完/跳过才不再自动续播
        manager.stop_playlist();
        let (after_stop, advanced2) = manager.skip(3000, true, 60, None).unwrap();
        assert!(advanced2);
        assert!(after_stop.current.is_none());
        assert!(manager.resume_playlist_if_idle(5000).is_none());
    }

    #[test]
    fn match_score_prefers_exact_title() {
        assert_eq!(song_match_score("晴天", "晴天", "周杰伦"), 1.0);
        assert!(song_match_score("晴天 周杰伦", "晴天", "周杰伦") > 0.9);
        assert!(song_match_score("起飞了", "晴天", "周杰伦") < 0.2);
        assert!(song_match_score("这首歌根本不存在xyz", "XY&Z", "松本梨香") < 0.45);
    }

    #[test]
    fn sing_cache_name_separates_raw_and_converted() {
        assert_eq!(sing_cache_name("001abc", false), "001abc.m4a");
        assert_eq!(sing_cache_name("001abc", true), "001abc.svc.wav");
        assert_eq!(sing_cache_name("", true), "");
        let a = sing_svc_cache_name("001abc", "spkA", 0);
        let b = sing_svc_cache_name("001abc", "spkB", 0);
        let c = sing_svc_cache_name("001abc", "spkA", 2);
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_eq!(sing_svc_cache_name("", "spkA", 0), "");
    }

    #[test]
    fn qq_play_url_request_uses_vkey_server_with_required_fields() {
        let body = super::qq_play_url_request("001abc");
        assert_eq!(
            body.pointer("/req_0/module")
                .and_then(|value| value.as_str()),
            Some("vkey.GetVkeyServer")
        );
        assert_eq!(
            body.pointer("/req_0/method")
                .and_then(|value| value.as_str()),
            Some("CgiGetVkey")
        );
        assert_eq!(
            body.pointer("/req_0/param/filename/0")
                .and_then(|value| value.as_str()),
            Some("C400001abc.m4a")
        );
        assert_eq!(
            body.pointer("/req_0/param/loginflag")
                .and_then(|value| value.as_i64()),
            Some(1)
        );
        assert!(body.pointer("/comm").is_some());
    }

    #[test]
    fn local_sing_song_keeps_natural_duration() {
        let path = std::env::temp_dir().join(format!(
            "liveagent-local-source-{}-测试.wav",
            std::process::id()
        ));
        std::fs::write(&path, b"fake-audio").unwrap();
        let song = local_sing_song(path.to_str().unwrap()).unwrap();
        assert!(song.songmid.starts_with("local-"));
        assert_eq!(song.duration_ms, 0);
        assert_eq!(song.play_mode, "sing");
        assert!(!song.local_path.is_empty());
        let _ = std::fs::remove_file(&path);
        assert!(local_sing_song("not-a-supported-song.txt").is_err());
    }

    #[test]
    fn sniff_audio_extension_detects_common_containers() {
        assert_eq!(sniff_audio_extension(b"RIFF....WAVE"), "wav");
        assert_eq!(sniff_audio_extension(b"fLaC...."), "flac");
        assert_eq!(sniff_audio_extension(&[0xFF, 0xFB, 0x90, 0x00]), "mp3");
        assert_eq!(sniff_audio_extension(b"ID3...."), "mp3");
        assert_eq!(sniff_audio_extension(b"....ftypM4A "), "m4a");
    }

    #[test]
    fn cover_path_uses_ai_suffix_next_to_source() {
        let source = Path::new(r"E:\music\song.mp3");
        assert_eq!(cover_path_for(source), Path::new(r"E:\music\song_AI.wav"));
    }

    #[test]
    fn list_local_sources_filters_and_marks_converted() {
        let dir = std::env::temp_dir().join(format!("liveagent-src-list-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.mp3"), b"x").unwrap();
        std::fs::write(dir.join("a.flac"), b"x").unwrap();
        std::fs::write(dir.join("c.txt"), b"x").unwrap();
        std::fs::write(dir.join("a_AI.wav"), b"x").unwrap();
        std::fs::write(dir.join("note.md"), b"x").unwrap();

        let sources = list_local_sources(&dir).expect("list sources");
        let names: Vec<&str> = sources.iter().map(|source| source.name.as_str()).collect();
        assert_eq!(names, vec!["a.flac", "b.mp3"]);
        assert!(sources[0].converted);
        assert!(!sources[1].converted);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn prepares_local_sing_reuses_cover_from_source_folder() {
        // 目录里已有 _AI.wav 成品时，即使引擎不可达也必须直接成功
        let dir = std::env::temp_dir().join(format!("liveagent-src-cover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("song.mp3"), b"fake").unwrap();
        std::fs::write(dir.join("song_AI.wav"), b"RIFFfakecover").unwrap();

        let song = local_sing_song(&dir.join("song.mp3").to_string_lossy()).expect("local song");
        let cache =
            std::env::temp_dir().join(format!("liveagent-cover-cache-{}", std::process::id()));
        let svc = SingConfig {
            base_url: "http://127.0.0.1:9".to_owned(), // 不可达
            spk: "maobailing_rvc".to_owned(),
            pitch: 0,
        };
        let prepared = prepare_sing(&song, &svc, &cache)
            .await
            .expect("reuse cover without engine");
        assert!(prepared.converted);
        assert_eq!(
            std::fs::read(cache.join(&prepared.file)).unwrap(),
            b"RIFFfakecover"
        );

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[tokio::test]
    #[ignore = "本机端到端诊断，需要 Applio 引擎和 LIVEAGENT_TEST_LOCAL_WAV"]
    async fn prepares_local_sing_with_live_engine() {
        let path = std::env::var("LIVEAGENT_TEST_LOCAL_WAV").expect("test local wav");
        let song = local_sing_song(&path).expect("local song");
        let cache =
            std::env::temp_dir().join(format!("liveagent-local-sing-cache-{}", std::process::id()));
        let svc = SingConfig {
            base_url: "http://127.0.0.1:1145".to_owned(),
            spk: "maobailing_rvc".to_owned(),
            pitch: 0,
        };
        let prepared = prepare_sing(&song, &svc, &cache)
            .await
            .expect("prepare local sing");
        assert!(prepared.converted);
        assert!(cache.join(prepared.file).is_file());
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    #[ignore = "本机真实 M4A 解码诊断，需要 LIVEAGENT_TEST_M4A"]
    fn decodes_local_m4a_fixture() {
        let input = std::env::var("LIVEAGENT_TEST_M4A").expect("test input");
        let output = std::env::var("LIVEAGENT_TEST_WAV").expect("test output");
        let bytes = std::fs::read(input).expect("read fixture");
        let wav = super::decode_audio_to_wav(&bytes).expect("decode m4a");
        assert!(wav.starts_with(b"RIFF"));
        assert!(wav.len() > 44);
        std::fs::write(output, wav).expect("write decoded wav");
    }

    #[test]
    fn tick_does_not_panic_when_song_shorter_than_15s() {
        let manager = SongManager::new().unwrap();
        let short_song = Song {
            id: "short-1".to_owned(),
            songmid: "short-mid-1".to_owned(),
            title: "短间奏".to_owned(),
            artist: "测试".to_owned(),
            duration_ms: 8_000,
            cover: String::new(),
            web_url: String::new(),
            requested_by: "u1".to_owned(),
            requester_id: "u1".to_owned(),
            priority: false,
            play_mode: "player".to_owned(),
            autoplay: false,
            local_path: String::new(),
            highlight_start_ms: 0,
            highlight_duration_ms: 0,
        };
        {
            let mut state = manager.state.lock().expect("song lock poisoned");
            state.current = Some(short_song);
            state.started_at = 1_000;
        }
        assert!(!manager.tick(5_000, 60, false));
        assert!(manager.tick(10_000, 60, false));
    }
}

/// 从文本中提取歌单 id：支持 `disstid=123`、`"disstid":123`、`"dissid":"123"` 与纯数字。
pub fn extract_disstid(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Some(trimmed.to_owned());
    }
    for marker in [
        "/playlist/",
        "disstid=",
        "disstid%3D",
        "\"disstid\":",
        "\"disstid\" :",
        "\"dissid\":",
        "\"dissid\" :",
        "disstid%22%3A",
    ] {
        if let Some(index) = text.find(marker) {
            let rest = &text[index + marker.len()..];
            let rest = rest.trim_start_matches(['"', ' ', ':']);
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    None
}

/// 兼容新旧两种 QQ 音乐歌单条目结构。
fn song_from_playlist_item(item: &serde_json::Value) -> Option<Song> {
    let text = |key: &str| {
        item.get(key)
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    // QQ 音乐进程只认数字 id（/playbysongid），mid 仅供页面链接与封面使用。
    let numeric = |key: &str| match item.get(key) {
        Some(serde_json::Value::Number(value)) => value.as_i64().map(|id| id.to_string()),
        Some(serde_json::Value::String(value)) if value.chars().all(|c| c.is_ascii_digit()) => {
            Some(value.clone())
        }
        _ => None,
    };
    let id = numeric("id").or_else(|| numeric("songid"))?;
    let mid = {
        let mid = text("mid");
        if mid.is_empty() {
            text("songmid")
        } else {
            mid
        }
    };
    let title = {
        let name = text("name");
        if name.is_empty() {
            text("songname")
        } else {
            name
        }
    };
    if title.is_empty() {
        return None;
    }
    let artist = item
        .get("singer")
        .and_then(serde_json::Value::as_array)
        .map(|singers| {
            singers
                .iter()
                .filter_map(|singer| singer.get("name").and_then(serde_json::Value::as_str))
                .collect::<Vec<_>>()
                .join("、")
        })
        .filter(|name: &String| !name.is_empty())
        .unwrap_or_else(|| "未知歌手".to_owned());
    let duration_ms = item
        .get("interval")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0)
        * 1000;
    let album_mid = item
        .get("album")
        .and_then(|album| album.get("mid"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_owned();
    let cover = if album_mid.is_empty() {
        String::new()
    } else {
        format!("https://y.gtimg.cn/music/photo_new/T002R300x300M000{album_mid}.jpg")
    };
    let web_url = if mid.is_empty() {
        String::new()
    } else {
        format!("https://y.qq.com/n/ryqq/songDetail/{mid}")
    };
    Some(Song {
        id,
        songmid: mid,
        title,
        artist,
        duration_ms: duration_ms.max(0) as u64,
        cover,
        web_url,
        requested_by: String::new(),
        requester_id: String::new(),
        priority: false,
        play_mode: default_play_mode(),
        autoplay: true,
        local_path: String::new(),
        highlight_start_ms: 0,
        highlight_duration_ms: 0,
    })
}

#[cfg(test)]
mod provider_tests {
    use super::*;

    #[test]
    fn local_safe_provider_reads_manifest_and_chorus_highlights() {
        let dir =
            std::env::temp_dir().join(format!("liveagent-safe-music-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("lofi_beat.mp3"), b"fake-mp3-data").unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"[{"file":"lofi_beat.mp3","title":"Midnight Lo-Fi","artist":"SafeTunes","highlightStartMs":42000,"highlightDurationMs":20000,"dmcaSafe":true}]"#,
        )
        .unwrap();

        let provider = LocalSafeLibraryProvider { dir: dir.clone() };
        let matches = provider.search_sync("Midnight", None).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].title, "Midnight Lo-Fi");
        assert_eq!(matches[0].artist, "SafeTunes");
        assert_eq!(matches[0].highlight_start_ms, 42_000);
        assert_eq!(matches[0].highlight_duration_ms, 20_000);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
