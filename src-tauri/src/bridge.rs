use std::{
    collections::VecDeque,
    net::TcpListener,
    sync::{
        atomic::{AtomicI32, Ordering},
        Mutex,
    },
    time::Duration,
};

use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Json, Response},
    routing::{get, post},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::{
    live2d::SharedLive2dRoot,
    live3d::SharedLive3dRoot,
    protocol::{self, DecodeResult},
    AppState,
};

const MAX_QUEUE: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameEnvelope {
    pub b64: String,
    pub socket_url: String,
    pub page_url: String,
    pub title: String,
    pub tab_id: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedFrame {
    pub events: Vec<protocol::AssistantEvent>,
    pub unknown: Vec<String>,
    pub page_url: String,
    pub title: String,
    pub socket_url: String,
    pub tab_id: i32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindRequest {
    pub room_url: String,
    pub page_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageEnvelope {
    pub page_url: String,
    pub title: String,
    pub has_input: bool,
    pub tab_id: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingCommand {
    pub id: String,
    pub tab_id: i32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub id: String,
    pub ok: bool,
    pub method: Option<String>,
    pub warning: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeInfo {
    pub address: String,
    pub token: String,
}

/// 公屏 ticket 结果回调（ticket id, ok, detail），由 interaction 协调器注册，
/// 用于把发送结果按 ticketId→taskId 映射回统一回复队列。
type ResultHook = std::sync::Arc<dyn Fn(String, bool, String) + Send + Sync>;

#[derive(Clone)]
pub struct BridgeService {
    info: BridgeInfo,
    app: AppHandle,
    commands: std::sync::Arc<Mutex<VecDeque<OutgoingCommand>>>,
    notify: std::sync::Arc<Notify>,
    room_id: std::sync::Arc<std::sync::RwLock<String>>,
    latest_tab_id: std::sync::Arc<AtomicI32>,
    live2d_root: SharedLive2dRoot,
    live3d_root: SharedLive3dRoot,
    sing_root: std::path::PathBuf,
    result_hook: std::sync::Arc<Mutex<Option<ResultHook>>>,
}

impl BridgeService {
    pub fn new(
        app: AppHandle,
        token: String,
        live2d_root: SharedLive2dRoot,
        live3d_root: SharedLive3dRoot,
        sing_root: std::path::PathBuf,
    ) -> Self {
        Self {
            info: BridgeInfo {
                address: String::new(),
                token,
            },
            app,
            commands: std::sync::Arc::new(Mutex::new(VecDeque::new())),
            notify: std::sync::Arc::new(Notify::new()),
            room_id: std::sync::Arc::new(std::sync::RwLock::new(String::new())),
            latest_tab_id: std::sync::Arc::new(AtomicI32::new(0)),
            live2d_root,
            live3d_root,
            sing_root,
            result_hook: std::sync::Arc::new(Mutex::new(None)),
        }
    }

    /// 注册公屏发送结果回调；队列分发器据此回写 OutputRecord，不能只靠前端转发。
    pub fn set_result_hook(&self, hook: ResultHook) {
        *self
            .result_hook
            .lock()
            .expect("bridge result hook lock poisoned") = Some(hook);
    }

    fn notify_result(&self, result: &CommandResult) {
        let hook = self
            .result_hook
            .lock()
            .expect("bridge result hook lock poisoned")
            .clone();
        if let Some(hook) = hook {
            let detail = result
                .warning
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(result.error.as_deref().filter(|s| !s.trim().is_empty()))
                .unwrap_or_default()
                .to_owned();
            hook(result.id.clone(), result.ok, detail);
        }
    }

    pub fn start(mut self) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:8765")
            .or_else(|_| TcpListener::bind("127.0.0.1:0"))
            .map_err(|error| format!("无法监听本机桥接端口：{error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        let address = format!(
            "http://{}",
            listener.local_addr().map_err(|error| error.to_string())?
        );
        self.info.address = address;
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let listener =
                tokio::net::TcpListener::from_std(listener).expect("valid bridge listener");
            let router = Router::new()
                .route("/v1/health", get(health))
                .route("/v1/frames", post(receive_frame))
                .route("/v1/page", post(receive_page))
                .route("/v1/bind", post(bind_room))
                .route("/v1/commands", get(take_command))
                .route("/v1/results", post(receive_result))
                .route("/live2d/{*path}", get(serve_live2d))
                .route("/live3d/{*path}", get(serve_live3d))
                .route("/sing/{*path}", get(serve_sing))
                .layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024))
                .with_state(service);
            if let Err(error) = axum::serve(listener, router).await {
                eprintln!("LiveAgentLink bridge stopped: {error}");
            }
        });
        Ok(self)
    }

    pub fn info(&self) -> BridgeInfo {
        self.info.clone()
    }

    pub fn sing_root(&self) -> std::path::PathBuf {
        self.sing_root.clone()
    }

    pub fn latest_tab_id(&self) -> i32 {
        self.latest_tab_id.load(Ordering::Relaxed)
    }

    pub fn note_tab_id(&self, tab_id: i32, page_url: &str) {
        if tab_id <= 0 {
            return;
        }
        let bound = self
            .room_id
            .read()
            .map(|room| room.clone())
            .unwrap_or_default();
        if !bound.is_empty() && !page_url.is_empty() {
            let page_room = protocol::room_id_from_url(page_url);
            if !page_room.is_empty() && page_room != bound && !should_adopt_room(&bound, &page_room)
            {
                return;
            }
        }
        self.latest_tab_id.store(tab_id, Ordering::Relaxed);
    }

    pub fn set_room_url(&self, input: &str) -> Result<String, String> {
        if input.trim().is_empty() {
            *self.room_id.write().map_err(|error| error.to_string())? = String::new();
            return Ok(String::new());
        }
        let room_id = normalize_room_id(input)?;
        *self.room_id.write().map_err(|error| error.to_string())? = room_id.clone();
        Ok(room_id)
    }

    /// 帧里携带的真实房间号：优先取事件里的 room_id，其次 WebSocket 地址里的 room_id。
    fn frame_room_id(events: &[protocol::AssistantEvent], socket_url: &str) -> String {
        for event in events {
            if !event.room_id.is_empty() && event.room_id != "0" {
                return event.room_id.clone();
            }
        }
        protocol::room_id_from_url(socket_url)
    }

    /**
     * 自动识别真实房间号并切换绑定。
     * 只在这些情况下生效：帧里解析出 15 位以上的纯数字房间号，且当前绑定是
     * 短号/链接（<15 位）——即用户从地址栏复制的内容。已绑定长号时保持严格匹配，
     * 避免误连到其他房间；未绑定时不自动绑，避免绕过手动确认。
     */
    pub fn adopt_detected_room(&self, source: &str) -> bool {
        let mut bound = match self.room_id.write() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        if !should_adopt_room(&bound, source) {
            return false;
        }
        *bound = source.to_owned();
        true
    }

    /// 解码后帧的统一分发入口：浏览器插件（HTTP 桥接）与直连弹幕客户端共用。
    /// 完成房间号自动识别/升级、按绑定房间过滤，最后以 assistant-events 发给前端。
    pub async fn dispatch_decoded(
        &self,
        socket_url: &str,
        page_url: &str,
        title: &str,
        tab_id: i32,
        mut decoded: DecodeResult,
    ) -> Result<(), String> {
        let frame_room = Self::frame_room_id(&decoded.events, socket_url);
        if !frame_room.is_empty() && self.adopt_detected_room(&frame_room) {
            let _ = self.app.emit(
                "assistant-room-detected",
                serde_json::json!({ "roomId": frame_room }),
            );
        }
        decoded
            .events
            .retain(|event| self.accepts_event(event, socket_url));
        self.app
            .emit(
                "assistant-events",
                DecodedFrame {
                    events: decoded.events,
                    unknown: decoded.unknown,
                    page_url: page_url.to_owned(),
                    title: title.to_owned(),
                    socket_url: socket_url.to_owned(),
                    tab_id,
                },
            )
            .map_err(|error| error.to_string())
    }

    fn accepts_event(&self, event: &protocol::AssistantEvent, socket_url: &str) -> bool {
        let bound = self
            .room_id
            .read()
            .map(|room| room.clone())
            .unwrap_or_default();
        if bound.is_empty() {
            return false;
        }
        let source = if event.room_id.is_empty() || event.room_id == "0" {
            protocol::room_id_from_url(socket_url)
        } else {
            event.room_id.clone()
        };
        source == bound
    }

    pub fn enqueue(&self, tab_id: i32, text: String) -> Result<OutgoingCommand, String> {
        if self
            .room_id
            .read()
            .map(|room| room.is_empty())
            .unwrap_or(true)
        {
            return Err("请先绑定我的直播间".to_owned());
        }
        if tab_id <= 0 {
            return Err("直播间页面未连接，无法发送".to_owned());
        }
        let text = text.trim().to_owned();
        if text.is_empty() || text.chars().count() > 100 {
            return Err("公屏回复不能为空，且不能超过 100 个字符".to_owned());
        }
        let mut commands = self.commands.lock().map_err(|error| error.to_string())?;
        if commands.len() >= MAX_QUEUE {
            return Err("待发送队列已满，本次回复已丢弃".to_owned());
        }
        let command = OutgoingCommand {
            id: uuid::Uuid::new_v4().to_string(),
            tab_id,
            text,
        };
        commands.push_back(command.clone());
        drop(commands);
        self.notify.notify_one();
        Ok(command)
    }

    fn authorized(&self, headers: &HeaderMap) -> bool {
        headers
            .get("x-live-agent-token")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|token| token == self.info.token)
    }

    fn take(&self) -> Option<OutgoingCommand> {
        self.commands.lock().ok()?.pop_front()
    }
}

fn should_adopt_room(bound: &str, source: &str) -> bool {
    !bound.is_empty()
        && bound.len() < 15
        && source.len() >= 15
        && bound != source
        && source.chars().all(|character| character.is_ascii_digit())
}

fn normalize_room_id(input: &str) -> Result<String, String> {
    let text = input.trim();
    if text.chars().all(|character| character.is_ascii_digit()) && text.len() >= 5 {
        return Ok(text.to_owned());
    }
    let remainder = text
        .strip_prefix("https://live.douyin.com/")
        .ok_or_else(|| "请输入有效的抖音直播间地址".to_owned())?;
    let room_id: String = remainder.chars().take_while(char::is_ascii_digit).collect();
    if room_id.len() < 5 {
        return Err("直播间地址必须包含有效的数字房间号".to_owned());
    }
    Ok(room_id)
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "name": "LiveAgentLink", "version": env!("CARGO_PKG_VERSION") }))
}

/// Live2D 模型文件静态服务：仅 GET、仅本机回环、仅模型根目录内文件。
/// WebView 跨源 fetch / WebGL 贴图 / `<video>` Range 寻址需要 CORS 与 Byte-Range 头。
async fn serve_live2d(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    axum::extract::Path(rel): axum::extract::Path<String>,
) -> Response {
    let root = match service.live2d_root.read() {
        Ok(guard) => guard.clone(),
        Err(_) => return static_not_found(),
    };
    serve_static_file(&root, &rel, true, &headers).await
}

/// Live3D 静态路由与 Live2D 根目录完全分离，VRM/VRMA/GLB 按二进制返回。
async fn serve_live3d(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    axum::extract::Path(rel): axum::extract::Path<String>,
) -> Response {
    let root = match service.live3d_root.read() {
        Ok(guard) => guard.clone(),
        Err(_) => return static_not_found(),
    };
    serve_static_file(&root, &rel, true, &headers).await
}

/// 演唱音频缓存静态服务：前端 <audio> 应用内播放，带 CORS 供 Web Audio 分析
async fn serve_sing(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    axum::extract::Path(rel): axum::extract::Path<String>,
) -> Response {
    serve_static_file(&service.sing_root, &rel, false, &headers).await
}

fn static_not_found() -> Response {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(axum::body::Body::empty())
        .expect("static response")
}

/// 解析单个 HTTP `Range: bytes=...` 请求头；支持 `start-`、`start-end`、`-suffix`。
pub(crate) fn parse_byte_range(header_val: &str, total: usize) -> Option<(usize, usize)> {
    if total == 0 {
        return None;
    }
    let spec = header_val.trim().strip_prefix("bytes=")?.trim();
    if spec.contains(',') {
        return None;
    }
    let (raw_start, raw_end) = spec.split_once('-')?;
    let raw_start = raw_start.trim();
    let raw_end = raw_end.trim();
    if raw_start.is_empty() {
        let suffix: usize = raw_end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: usize = raw_start.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if raw_end.is_empty() {
        total - 1
    } else {
        let parsed: usize = raw_end.parse().ok()?;
        if parsed < start {
            return None;
        }
        parsed.min(total - 1)
    };
    Some((start, end))
}

async fn serve_static_file(
    root: &std::path::Path,
    rel: &str,
    model_mimes: bool,
    headers: &HeaderMap,
) -> Response {
    if rel.contains('\\')
        || rel.contains(':')
        || rel.starts_with('/')
        || rel
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return static_not_found();
    }
    let Ok(canon_root) = std::fs::canonicalize(root) else {
        return static_not_found();
    };
    let Ok(canon_path) = std::fs::canonicalize(root.join(rel)) else {
        return static_not_found();
    };
    if !canon_path.starts_with(&canon_root) || !canon_path.is_file() {
        return static_not_found();
    }
    let Ok(bytes) = tokio::fs::read(&canon_path).await else {
        return static_not_found();
    };
    let mime = match canon_path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_lowercase()
        .as_str()
    {
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "moc3" if model_mimes => "application/octet-stream",
        _ => "application/octet-stream",
    };
    let total = bytes.len();
    if let Some(range_header) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_byte_range(range_header, total) {
            let slice = bytes[start..=end].to_vec();
            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"))
                .header(header::CONTENT_LENGTH, slice.len().to_string())
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                )
                .header(
                    header::ACCESS_CONTROL_ALLOW_ORIGIN,
                    HeaderValue::from_static("*"),
                )
                .header(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"))
                .body(axum::body::Body::from(slice))
                .expect("partial static response");
        }
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .header(
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            )
            .body(axum::body::Body::empty())
            .expect("unsatisfiable range response");
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"))
        .header(header::CONTENT_LENGTH, total.to_string())
        .header(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        )
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"))
        .body(axum::body::Body::from(bytes))
        .expect("static response")
}

fn authorize(service: &BridgeService, headers: &HeaderMap) -> Result<(), StatusCode> {
    if service.authorized(headers) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn receive_frame(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    Json(frame): Json<FrameEnvelope>,
) -> Result<StatusCode, StatusCode> {
    authorize(&service, &headers)?;
    service.note_tab_id(frame.tab_id, &frame.page_url);
    let bytes = STANDARD
        .decode(frame.b64.as_bytes())
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    let decoded = protocol::decode_frame(&bytes).map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)?;
    service
        .dispatch_decoded(
            &frame.socket_url,
            &frame.page_url,
            &frame.title,
            frame.tab_id,
            decoded,
        )
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::ACCEPTED)
}

async fn receive_page(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    Json(page): Json<PageEnvelope>,
) -> Result<StatusCode, StatusCode> {
    authorize(&service, &headers)?;
    service.note_tab_id(page.tab_id, &page.page_url);
    service
        .app
        .emit("assistant-page", page)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::ACCEPTED)
}

/// 扩展「链接直播间」：更新桥接房间过滤 + 助手配置持久化 + 通知前端绑定框。
async fn bind_room(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    Json(payload): Json<BindRequest>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    authorize(&service, &headers)?;
    let room_url = payload.room_url.trim().to_owned();
    if room_url.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let room_id = service
        .set_room_url(&room_url)
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    if let Some(state) = service.app.try_state::<AppState>() {
        let mut config = state.assistant.config();
        config.room_url = room_url.clone();
        if let Ok(value) = serde_json::to_value(&config) {
            let _ = state
                .repository
                .save_json_setting("assistant_config", &value);
        }
        state.assistant.update_config(config.clone());
        // 插件「一键链接」也视为绑定变化：直连模式下同步重启弹幕客户端
        if config.danmaku_source == "direct" {
            let handle = state.danmaku.clone();
            let app = service.app.clone();
            let bridge = service.clone();
            let device_id = state.danmaku_device_id.clone();
            let room_url = config.room_url.clone();
            tauri::async_runtime::spawn(async move {
                handle.restart(app, bridge, room_url, device_id).await;
            });
        }
    }
    let _ = service.app.emit(
        "assistant-room-bound",
        serde_json::json!({
            "roomUrl": room_url,
            "roomId": room_id,
            "pageUrl": payload.page_url.unwrap_or_default(),
        }),
    );
    Ok(Json(serde_json::json!({ "ok": true, "roomId": room_id })))
}

async fn take_command(
    State(service): State<BridgeService>,
    headers: HeaderMap,
) -> Result<Json<Option<OutgoingCommand>>, StatusCode> {
    authorize(&service, &headers)?;
    if let Some(command) = service.take() {
        return Ok(Json(Some(command)));
    }
    let _ = tokio::time::timeout(Duration::from_secs(15), service.notify.notified()).await;
    Ok(Json(service.take()))
}

async fn receive_result(
    State(service): State<BridgeService>,
    headers: HeaderMap,
    Json(result): Json<CommandResult>,
) -> Result<StatusCode, StatusCode> {
    authorize(&service, &headers)?;
    service.notify_result(&result);
    service
        .app
        .emit("assistant-reply-result", result)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::ACCEPTED)
}

#[cfg(test)]
mod tests {
    use super::should_adopt_room;

    #[test]
    fn adopts_when_bound_is_short_id() {
        assert!(should_adopt_room("109993403832", "7705394009933794088"));
    }

    #[test]
    fn adopts_when_bound_is_longer_short_id() {
        assert!(should_adopt_room("580228156772", "7705394009933794088"));
    }

    #[test]
    fn rejects_when_bound_is_already_long_id() {
        // 已绑定真实房间号时保持严格匹配，不自动切换
        assert!(!should_adopt_room(
            "7705394009933794088",
            "7711111111111111111"
        ));
    }

    #[test]
    fn rejects_when_bound_is_empty() {
        // 未绑定时不自动绑，避免绕过手动确认
        assert!(!should_adopt_room("", "7705394009933794088"));
    }

    #[test]
    fn rejects_short_or_non_digit_source() {
        assert!(!should_adopt_room("109993403832", "12345"));
        assert!(!should_adopt_room("109993403832", "77053940099337abc88"));
        assert!(!should_adopt_room("109993403832", ""));
    }

    #[test]
    fn rejects_same_source() {
        assert!(!should_adopt_room(
            "7705394009933794088",
            "7705394009933794088"
        ));
    }

    #[test]
    fn parse_byte_range_handles_open_bounded_suffix_and_invalid() {
        use super::parse_byte_range;
        assert_eq!(parse_byte_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_byte_range("bytes=50-500", 100), Some((50, 99)));
        assert_eq!(parse_byte_range("bytes=-12", 100), Some((88, 99)));
        assert_eq!(parse_byte_range("bytes=-200", 100), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=100-", 100), None);
        assert_eq!(parse_byte_range("bytes=20-10", 100), None);
        assert_eq!(parse_byte_range("bytes=-0", 100), None);
        assert_eq!(parse_byte_range("bytes=0-", 0), None);
        assert_eq!(parse_byte_range("bytes=0-1,2-3", 100), None);
    }
}
