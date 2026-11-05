use std::{process::Command, sync::Mutex};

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

    pub fn prioritize_user(&self, user_id: &str, now: i64) -> bool {
        let mut state = self.state.lock().expect("song lock poisoned");
        let Some(index) = state
            .queue
            .iter()
            .position(|song| song.requester_id == user_id)
        else {
            return false;
        };
        let Some(mut song) = state.queue.remove(index) else {
            return false;
        };
        song.priority = true;
        state.queue.push_front(song);
        state.started_at = state.started_at.max(now - 1);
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
        if let Some(exe) = find_qq_music() {
            if song.id.chars().all(|character| character.is_ascii_digit()) && !song.id.is_empty() {
                Command::new(exe)
                    .args([
                        "/playbysongid",
                        &format!("cmd_count==1&&id_0=={}&&songtype_0==0", song.id),
                    ])
                    .spawn()
                    .map_err(|error| format!("QQ 音乐启动失败：{error}"))?;
                return Ok("已调用 QQ 音乐客户端".to_owned());
            }
        }
        #[cfg(target_os = "windows")]
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &song.web_url])
            .spawn()
            .map_err(|error| format!("无法打开播放页面：{error}"))?;
        Ok("已打开歌曲播放页面".to_owned())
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
            std::path::PathBuf::from(program)
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
    }
    if let Some(program) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(
            std::path::PathBuf::from(program)
                .join("Tencent")
                .join("QQMusic")
                .join("QQMusic.exe"),
        );
    }
    candidates.into_iter().find(|path| path.is_file())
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
    fn gift_priority_moves_existing_request_to_front() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 0).unwrap();
        manager.add_song(song("2", "u2"), 0).unwrap();
        manager.add_song(song("3", "u3"), 0).unwrap();
        assert!(manager.prioritize_user("u3", 0));
        assert_eq!(
            manager.skip(60_000, true, 60).unwrap().current.unwrap().id,
            "3"
        );
    }

    #[test]
    fn elapsed_time_is_reported() {
        let manager = SongManager::new().unwrap();
        manager.add_song(song("1", "u1"), 1000).unwrap();
        assert_eq!(manager.snapshot(6000).elapsed_ms, 5000);
    }
}
