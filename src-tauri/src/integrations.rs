use std::collections::VecDeque;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

use crate::{assistant::AssistantConfig, protocol::AssistantEvent};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardItem {
    pub id: String,
    pub kind: String,
    pub nickname: String,
    pub text: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSnapshot {
    pub events: Vec<BoardItem>,
    pub replies: Vec<BoardItem>,
}

pub struct IntegrationEngine {
    http: reqwest::Client,
    events: std::sync::Mutex<VecDeque<BoardItem>>,
    replies: std::sync::Mutex<VecDeque<BoardItem>>,
}

impl IntegrationEngine {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(8))
                .build()
                .map_err(|error| error.to_string())?,
            events: std::sync::Mutex::new(VecDeque::new()),
            replies: std::sync::Mutex::new(VecDeque::new()),
        })
    }

    pub fn snapshot(&self) -> BoardSnapshot {
        BoardSnapshot {
            events: self
                .events
                .lock()
                .expect("integration lock poisoned")
                .iter()
                .cloned()
                .collect(),
            replies: self
                .replies
                .lock()
                .expect("integration lock poisoned")
                .iter()
                .cloned()
                .collect(),
        }
    }

    pub fn record_event(&self, event: &AssistantEvent, config: &AssistantConfig) {
        let text = event_text(event);
        let nickname = event
            .user
            .as_ref()
            .map(|user| user.nickname.clone())
            .unwrap_or_else(|| "直播间".to_owned());
        push(
            &self.events,
            BoardItem {
                id: event.id.clone(),
                kind: format!("{:?}", event.event_type).to_lowercase(),
                nickname: nickname.clone(),
                text: text.clone(),
                ts: event.ts,
            },
        );
        let http = self.http.clone();
        let config = config.clone();
        let event = event.clone();
        tauri::async_runtime::spawn(async move {
            if config.webhook_enabled && !config.webhook_url.is_empty() {
                let _ = http
                    .post(&config.webhook_url)
                    .json(&serde_json::json!({
                        "source": "live-agent-link",
                        "kind": "event",
                        "at": now_ms(),
                        "event": event,
                    }))
                    .send()
                    .await;
            }
            if config.pet_enabled {
                let text = match event.event_type {
                    crate::protocol::AssistantEventType::Gift => {
                        Some(format!("感谢 {nickname} 的礼物：{text}"))
                    }
                    crate::protocol::AssistantEventType::Follow => {
                        Some(format!("感谢 {nickname} 的关注"))
                    }
                    crate::protocol::AssistantEventType::Member => Some(format!("欢迎 {nickname}")),
                    _ => None,
                };
                if let Some(text) = text {
                    let _ = pet_broadcast(&http, &config, text).await;
                }
            }
        });
    }

    pub fn record_reply(&self, text: &str, config: &AssistantConfig) {
        push(
            &self.replies,
            BoardItem {
                id: uuid::Uuid::new_v4().to_string(),
                kind: "reply".to_owned(),
                nickname: "主播助手".to_owned(),
                text: text.to_owned(),
                ts: now_ms(),
            },
        );
        if config.pet_enabled {
            let http = self.http.clone();
            let config = config.clone();
            let text = text.to_owned();
            tauri::async_runtime::spawn(async move {
                let _ = pet_broadcast(&http, &config, text).await;
            });
        }
    }

    pub async fn test_pet(&self, config: &AssistantConfig) -> Result<String, String> {
        pet_broadcast(&self.http, config, "LiveAgentLink 桌宠连接测试".to_owned()).await
    }

    pub async fn list_pets(&self, config: &AssistantConfig) -> Result<Vec<String>, String> {
        validate_pet_url(&config.pet_base_url)?;
        let response = self
            .http
            .get(format!(
                "{}/dsh-pet-7340/config",
                config.pet_base_url.trim_end_matches('/')
            ))
            .send()
            .await
            .map_err(|error| format!("读取桌宠列表失败：{error}"))?;
        let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        Ok(data
            .as_object()
            .map(|items| items.keys().cloned().collect())
            .unwrap_or_default())
    }

    pub async fn pet_action(&self, config: &AssistantConfig, name: &str) -> Result<String, String> {
        validate_pet_url(&config.pet_base_url)?;
        let response = self
            .http
            .post(format!(
                "{}/dsh-pet-7340/anim?pet={}&surface=desktop",
                config.pet_base_url.trim_end_matches('/'),
                config.pet_id
            ))
            .json(&serde_json::json!({ "name": name }))
            .send()
            .await
            .map_err(|error| format!("桌宠动作失败：{error}"))?;
        let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
        if data.get("ok").and_then(serde_json::Value::as_bool) == Some(false) {
            return Err(data
                .get("message")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("桌宠拒绝动作")
                .to_owned());
        }
        Ok(format!("已发送桌宠动作：{name}"))
    }
}

fn push(queue: &std::sync::Mutex<VecDeque<BoardItem>>, item: BoardItem) {
    let mut queue = queue.lock().expect("integration lock poisoned");
    queue.push_front(item);
    while queue.len() > 100 {
        queue.pop_back();
    }
}

fn event_text(event: &AssistantEvent) -> String {
    if let Some(content) = &event.content {
        return content.clone();
    }
    if let Some(gift) = &event.gift {
        return format!("{} × {}", gift.name, gift.count);
    }
    if let Some(member) = &event.member {
        return member.action_description.clone();
    }
    if let Some(like) = &event.like {
        return format!("点赞 × {}", like.count);
    }
    if let Some(stats) = &event.stats {
        return format!("在线 {} · 累计观看 {}", stats.online, stats.cumulative);
    }
    "直播间动态".to_owned()
}

async fn pet_broadcast(
    http: &reqwest::Client,
    config: &AssistantConfig,
    text: String,
) -> Result<String, String> {
    validate_pet_url(&config.pet_base_url)?;
    let response = http
        .post(format!(
            "{}/dsh-pet-7340/broadcast?pet={}&surface=desktop",
            config.pet_base_url.trim_end_matches('/'),
            config.pet_id
        ))
        .json(&serde_json::json!({ "text": text, "duration": 8000, "anim": true }))
        .send()
        .await
        .map_err(|error| format!("桌宠连接失败：{error}"))?;
    let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
    if data.get("ok").and_then(serde_json::Value::as_bool) == Some(false) {
        return Err(data
            .get("message")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("桌宠拒绝气泡")
            .to_owned());
    }
    Ok("桌宠气泡已发送".to_owned())
}

fn validate_pet_url(url: &str) -> Result<(), String> {
    if url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost") {
        Ok(())
    } else {
        Err("桌宠地址只允许本机回环地址".to_owned())
    }
}

type ObsSocket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

pub async fn ensure_obs_virtual_camera(config: &AssistantConfig) -> Result<String, String> {
    if !config.obs_enabled {
        return Err("OBS 虚拟摄像头自愈未启用".to_owned());
    }
    let address = format!("ws://127.0.0.1:{}", config.obs_port);
    let (mut socket, _) = connect_async(&address)
        .await
        .map_err(|error| format!("无法连接 OBS WebSocket：{error}"))?;
    let hello = read_json(&mut socket).await?;
    if hello.get("op").and_then(serde_json::Value::as_u64) != Some(0) {
        return Err("OBS 握手失败".to_owned());
    }
    let mut identify = serde_json::json!({ "rpcVersion": 1, "eventSubscriptions": 0 });
    if let Some(auth) = hello.pointer("/d/authentication") {
        let salt = auth
            .get("salt")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let challenge = auth
            .get("challenge")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let secret = STANDARD.encode(Sha256::digest(format!("{}{}", config.obs_password, salt)));
        identify["authentication"] = serde_json::Value::String(
            STANDARD.encode(Sha256::digest(format!("{secret}{challenge}"))),
        );
    }
    send_json(&mut socket, serde_json::json!({ "op": 1, "d": identify })).await?;
    let identified = read_json(&mut socket).await?;
    if identified.get("op").and_then(serde_json::Value::as_u64) != Some(2) {
        return Err("OBS 鉴权失败，请检查密码".to_owned());
    }
    let active = obs_request(&mut socket, "GetVirtualCamStatus", 1)
        .await?
        .pointer("/d/responseData/outputActive")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if active {
        return Ok("OBS 虚拟摄像头已在运行".to_owned());
    }
    obs_request(&mut socket, "StartVirtualCam", 2).await?;
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let active = obs_request(&mut socket, "GetVirtualCamStatus", 3)
        .await?
        .pointer("/d/responseData/outputActive")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if active {
        Ok("已自动开启 OBS 虚拟摄像头".to_owned())
    } else {
        Err("StartVirtualCam 已执行，但输出仍未开启".to_owned())
    }
}

async fn obs_request(
    socket: &mut ObsSocket,
    request_type: &str,
    id: u64,
) -> Result<serde_json::Value, String> {
    let request_id = format!("live-agent-{id}");
    send_json(
        socket,
        serde_json::json!({
            "op": 6,
            "d": { "requestType": request_type, "requestId": request_id, "requestData": {} }
        }),
    )
    .await?;
    loop {
        let response = read_json(socket).await?;
        if response
            .pointer("/d/requestId")
            .and_then(serde_json::Value::as_str)
            == Some(request_id.as_str())
        {
            if response
                .pointer("/d/requestStatus/result")
                .and_then(serde_json::Value::as_bool)
                != Some(true)
            {
                return Err(response
                    .pointer("/d/requestStatus/comment")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("OBS 请求失败")
                    .to_owned());
            }
            return Ok(response);
        }
    }
}

async fn send_json(socket: &mut ObsSocket, value: serde_json::Value) -> Result<(), String> {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .map_err(|error| error.to_string())
}

async fn read_json(socket: &mut ObsSocket) -> Result<serde_json::Value, String> {
    let message = tokio::time::timeout(std::time::Duration::from_secs(8), socket.next())
        .await
        .map_err(|_| "OBS 请求超时".to_owned())?
        .ok_or_else(|| "OBS 连接已关闭".to_owned())?
        .map_err(|error| error.to_string())?;
    serde_json::from_str(message.to_text().map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AssistantUser;

    #[test]
    fn board_keeps_latest_events_and_replies() {
        let engine = IntegrationEngine::new().unwrap();
        let config = AssistantConfig::default();
        let event = AssistantEvent {
            id: "chat:1".to_owned(),
            event_type: crate::protocol::AssistantEventType::Chat,
            method: "test".to_owned(),
            ts: 1,
            room_id: "1".to_owned(),
            user: Some(AssistantUser {
                id: "u1".to_owned(),
                nickname: "小明".to_owned(),
                avatar: String::new(),
                level: 0,
                follow_status: 0,
                fans_club: None,
            }),
            content: Some("你好".to_owned()),
            can_reply: true,
            gift: None,
            member: None,
            like: None,
            stats: None,
            control_status: None,
        };
        engine.record_event(&event, &config);
        engine.record_reply("你好呀", &config);
        let snapshot = engine.snapshot();
        assert_eq!(snapshot.events[0].text, "你好");
        assert_eq!(snapshot.replies[0].text, "你好呀");
    }

    #[test]
    fn pet_url_rejects_remote_hosts() {
        assert!(validate_pet_url("http://127.0.0.1:64864").is_ok());
        assert!(validate_pet_url("https://example.com").is_err());
    }
}
