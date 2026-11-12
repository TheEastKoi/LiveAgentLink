use std::{path::Path, process::Command, sync::Mutex};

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
        }
    }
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
    let file_name = sing_cache_name(&song.songmid, use_svc);
    let target = cache.join(&file_name);
    if target.is_file() && target.metadata().map(|meta| meta.len() > 0).unwrap_or(false) {
        return Ok(SingAudio {
            file: file_name,
            converted: use_svc,
        });
    }
    std::fs::create_dir_all(cache).map_err(|error| format!("无法创建演唱缓存目录:{error}"))?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|error| error.to_string())?;
    let source_path = cache.join(sing_cache_name(&song.songmid, false));
    let source_bytes = if source_path.is_file()
        && source_path
            .metadata()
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
        if let Err(error) = std::fs::write(&source_path, &bytes) {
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
    std::fs::write(&target, &converted)
        .map_err(|error| format!("写入演唱缓存失败:{error}"))?;
    Ok(SingAudio {
        file: file_name,
        converted: true,
    })
}

/// QQ 音乐 vkey 解析：拿到可直接播放的试听地址（purl 为空 = VIP 不可试听）
async fn resolve_qq_play_url(client: &reqwest::Client, songmid: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "req_0": {
            "module": "vkey.GetVkey",
            "method": "UrlGetVkey",
            "param": {
                "guid": "1234567890",
                "songmid": [songmid],
                "songtype": [0],
                "uin": "0",
                "platform": "20"
            }
        }
    });
    let data: serde_json::Value = client
        .post("https://u.y.qq.com/cgi-bin/musicu.fcg")
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("解析试听地址失败:{error}"))?
        .json()
        .await
        .map_err(|error| format!("解析试听地址失败:{error}"))?;
    let purl = data
        .pointer("/req_0/data/midurlinfo/0/purl")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if purl.is_empty() {
        return Err("这首歌无试听权限（可能是 VIP 专享），无法演唱".to_owned());
    }
    Ok(format!("http://ws.stream.qqmusic.qq.com/{purl}"))
}

/// 演唱引擎（Applio/RVC 适配层，so-vits-svc 兼容协议）：POST {base}/wav，表单字段 spk / f0_up_key + wav 文件，返回 wav
async fn convert_with_svc(
    client: &reqwest::Client,
    svc: &SingConfig,
    wav_bytes: Vec<u8>,
) -> Result<Vec<u8>, String> {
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

    pub async fn search_qq(&self, query: &str) -> Result<Song, String> {
        let query = query.trim();
        if query.is_empty() {
            return Err("歌名不能为空".to_owned());
        }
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
        let list = data
            .pointer("/data/song/list")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default();
        let item = list
            .first()
            .ok_or_else(|| "QQ 音乐没有搜到这首歌".to_owned())?;
        Ok(Song {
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
        })
    }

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
        if song.duration_ms == 0 {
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

    pub fn skip(&self, now: i64, force: bool, min_play_sec: u64) -> Result<SongSnapshot, String> {
        let mut state = self.state.lock().expect("song lock poisoned");
        if !force && state.current.is_some() && now - state.started_at < min_play_sec as i64 * 1000
        {
            return Err(format!("当前歌曲至少播放 {min_play_sec} 秒"));
        }
        state.current = state.queue.pop_front();
        state.started_at = now;
        Ok(snapshot(&state, now))
    }

    pub fn tick(&self, now: i64) -> bool {
        let mut state = self.state.lock().expect("song lock poisoned");
        let finished = state.current.as_ref().is_some_and(|song| {
            song.duration_ms > 0 && now - state.started_at >= song.duration_ms as i64
        });
        if !finished {
            return false;
        }
        state.current = state.queue.pop_front();
        state.started_at = now;
        true
    }

    pub fn snapshot(&self, now: i64) -> SongSnapshot {
        snapshot(&self.state.lock().expect("song lock poisoned"), now)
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

#[cfg(target_os = "windows")]
fn find_qq_music() -> Option<std::path::PathBuf> {
    let mut candidates = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            std::path::PathBuf::from(&local)
                .join("Programs")
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
        candidates.push(
            std::path::PathBuf::from(local)
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
    }
    if let Some(program) = std::env::var_os("ProgramFiles") {
        candidates.push(
            std::path::PathBuf::from(&program)
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
    }
    if let Some(program) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(
            std::path::PathBuf::from(&program)
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
    }
    if let Some(found) = candidates.iter().find(|path| path.is_file()) {
        return Some(found.clone());
    }
    // 其余盘符（如装在 E:\Program Files (x86)）：扫所有固定盘
    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", letter as char);
        if !std::path::Path::new(&drive).exists() {
            continue;
        }
        for folder in ["Program Files", "Program Files (x86)"] {
            let path = std::path::PathBuf::from(format!("{drive}{folder}"))
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe");
            if path.is_file() {
                return Some(path);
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
        assert!(manager.skip(30_000, false, 60).is_err());
        assert_eq!(
            manager.skip(60_000, false, 60).unwrap().current.unwrap().id,
            "2"
        );
    }

    #[test]
    fn elapsed_time_is_reported() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 1000).unwrap();
        assert_eq!(manager.snapshot(6000).elapsed_ms, 5000);
    }

    #[test]
    fn sing_cache_name_separates_raw_and_converted() {
        assert_eq!(sing_cache_name("001abc", false), "001abc.m4a");
        assert_eq!(sing_cache_name("001abc", true), "001abc.svc.wav");
        assert_eq!(sing_cache_name("", true), "");
    }
}
