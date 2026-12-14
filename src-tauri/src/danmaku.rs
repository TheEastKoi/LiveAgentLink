//! 抖音弹幕直连客户端：软件自己连接抖音的 im/push WebSocket 收弹幕，
//! 不需要浏览器、不需要插件，延迟约 1 秒。
//!
//! 流程：绑定房间号 → 抓直播间页面解析真实 roomId → 用 X-MS-STUB 签名
//! 直连 wss://webcast3-ws-web-*.douyin.com/webcast/im/push/v2/ → 收 protobuf
//! 推送帧（与浏览器插件抓到的完全同构，复用 protocol::decode_frame 解码）
//! → 走桥接同一套分发逻辑。断线自动按 2/4/8…30 秒退避重连。
//!
//! 签名算法（X-MS-STUB → RC4 + 自定义 base64）移植自 2026 年仍在维护的
//! 开源抖音直播库（github.com/jwwsjlm/douyinLive 的纯原生实现）。

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use regex::Regex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, Notify};
use tokio_tungstenite::{
    connect_async, tungstenite::client::IntoClientRequest, tungstenite::http::HeaderValue,
    tungstenite::protocol::Message,
};

use crate::bridge::BridgeService;
use crate::protocol;

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SDK_VERSION: &str = "1.0.15";
const PUSH_HOSTS: &[&str] = &[
    "webcast5-ws-web-lf.douyin.com",
    "webcast3-ws-web-hl.douyin.com",
    "webcast5-ws-web-hl.douyin.com",
];
const HEARTBEAT_SECS: u64 = 10;
/// 自定义 base64 字母表（抖音签名专用，无填充）
const SIGN_ALPHABET: &[u8; 64] =
    b"Dkdpgh4ZKsQB80/Mfvw36XI1R25+WUAlEi7NLboqYTOPuzmFjJnryx9HVGcaStCe";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuStatus {
    pub state: String,
    pub detail: String,
}

impl Default for DanmakuStatus {
    fn default() -> Self {
        Self {
            state: "disconnected".to_owned(),
            detail: String::new(),
        }
    }
}

// ---------- WebSocket 签名（X-MS-STUB → RC4 + 自定义 base64） ----------

struct WsSigner {
    counter: u8,
}

impl WsSigner {
    fn new() -> Self {
        Self { counter: 0 }
    }

    /// 根据 32 位十六进制 MD5 stub 生成 16 字符签名
    fn sign(&mut self, stub_hex: &str) -> Option<String> {
        let stub_bytes = decode_hex(stub_hex)?;
        if stub_bytes.len() != 16 {
            return None;
        }
        let stub_digest = md5::compute(&stub_bytes);
        let empty_first = md5::compute(b"");
        let empty_digest = md5::compute(empty_first.as_ref());
        self.counter = self.counter.wrapping_add(1);

        let mut rng = rand::rng();
        let payload_random = rng.random_range(0u8..=254);
        let key_random = rng.random_range(0u8..=254);
        let random_flag = rng.random::<bool>();

        let mut payload = [0u8; 10];
        payload[0] = self.counter & 0x3f;
        payload[2] = 1; // 环境码
        payload[3] = 14; // 用户行为码
        payload[4] = empty_digest[14];
        payload[5] = empty_digest[15];
        payload[6] = stub_digest[14];
        payload[7] = stub_digest[15];
        payload[8] = payload_random;
        for index in 0..9 {
            payload[9] ^= payload[index];
        }

        let encrypted = rc4(&[key_random], &payload);
        let mut raw = Vec::with_capacity(12);
        raw.push(0x40 | if random_flag { 0x10 } else { 0 });
        raw.push(key_random);
        raw.extend_from_slice(&encrypted);
        Some(custom_base64(&raw))
    }
}

fn decode_hex(input: &str) -> Option<Vec<u8>> {
    if input.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(input.len() / 2);
    let bytes = input.as_bytes();
    for pair in bytes.chunks(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

/// 单字节密钥 RC4
fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s: [u8; 256] = core::array::from_fn(|index| index as u8);
    let mut j: usize = 0;
    for i in 0..256 {
        j = (j + s[i] as usize + key[i % key.len()] as usize) % 256;
        s.swap(i, j);
    }
    let mut i: usize = 0;
    j = 0;
    data.iter()
        .map(|byte| {
            i = (i + 1) % 256;
            j = (j + s[i] as usize) % 256;
            s.swap(i, j);
            byte ^ s[(s[i] as usize + s[j] as usize) % 256]
        })
        .collect()
}

/// 抖音签名专用 base64：自定义字母表、无填充
fn custom_base64(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(SIGN_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(SIGN_ALPHABET[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(SIGN_ALPHABET[((n >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(SIGN_ALPHABET[(n & 63) as usize] as char);
        }
    }
    out
}

/// 签名输入：规范化逗号串的 MD5
fn xms_stub(room_id: &str, user_unique_id: &str) -> String {
    let joined = format!(
        "live_id=1,aid=6383,version_code=180800,webcast_sdk_version={SDK_VERSION},\
         room_id={room_id},sub_room_id=,sub_channel_id=,did_rule=3,\
         user_unique_id={user_unique_id},device_platform=web,device_type=,ac=,identity=audience"
    );
    to_hex(md5::compute(joined.as_bytes()).as_ref())
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

// ---------- 会话 Cookie、房间状态与页面抓取 ----------

#[derive(Debug, Default, Clone)]
struct CookieJar(BTreeMap<String, String>);

impl CookieJar {
    fn absorb(&mut self, headers: &reqwest::header::HeaderMap) {
        for value in headers.get_all(reqwest::header::SET_COOKIE) {
            let Ok(text) = value.to_str() else { continue };
            let Some(pair) = text.split(';').next().map(str::trim) else {
                continue;
            };
            let Some((name, val)) = pair.split_once('=') else {
                continue;
            };
            let name = name.trim();
            let val = val.trim();
            if !name.is_empty() && !val.is_empty() {
                self.0.insert(name.to_owned(), val.to_owned());
            }
        }
    }

    fn header_value(&self) -> Option<String> {
        if self.0.is_empty() {
            return None;
        }
        Some(
            self.0
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; "),
        )
    }

    fn has_ttwid(&self) -> bool {
        self.0.contains_key("ttwid")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WebEnterInfo {
    room_id: String,
    is_live: bool,
    title: String,
    user_id: String,
}

fn parse_web_enter_response(body: &str) -> Option<WebEnterInfo> {
    let root: serde_json::Value = serde_json::from_str(body).ok()?;
    let data = root.get("data")?;
    let room_status = data.get("room_status").and_then(|v| v.as_i64());
    let first_room = data
        .get("data")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first());
    let first_status = first_room
        .and_then(|r| r.get("status"))
        .and_then(|v| v.as_i64());
    let room_id = first_room
        .and_then(|r| r.get("id_str"))
        .and_then(|v| v.as_str())
        .filter(|s| s.len() >= 15 && s.chars().all(|c| c.is_ascii_digit()))
        .or_else(|| {
            data.get("enter_room_id")
                .and_then(|v| v.as_str())
                .filter(|s| s.len() >= 15 && s.chars().all(|c| c.is_ascii_digit()))
        })
        .unwrap_or_default()
        .to_owned();
    let is_live = first_status == Some(2) || (first_status.is_none() && room_status == Some(0));
    let title = first_room
        .and_then(|r| r.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_owned();
    let user_id = data
        .get("user")
        .and_then(|u| u.get("id_str"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_owned();
    if room_id.is_empty() && first_room.is_none() && room_status.is_none() {
        return None;
    }
    Some(WebEnterInfo {
        room_id,
        is_live,
        title,
        user_id,
    })
}

/// 引导匿名会话 Cookie：先访问直播首页拿 `ttwid` + `UIFID_TEMP`，缺失 `ttwid` 时回退 union/register。
async fn bootstrap_session(http: &reqwest::Client, cookies: &mut CookieJar) {
    if let Ok(response) = http
        .get("https://live.douyin.com/")
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
    {
        cookies.absorb(response.headers());
    }
    if !cookies.has_ttwid() {
        if let Ok(response) = http
            .post("https://ttwid.bytedance.com/ttwid/union/register/")
            .header("Content-Type", "application/json")
            .body(
                r#"{"region":"cn","aid":1768,"needFid":false,"service":"www.ixigua.com","migrate_info":{"ticket":"","source":"node"},"cbUrlProtocol":"https","union":true}"#,
            )
            .send()
            .await
        {
            cookies.absorb(response.headers());
        }
    }
}

async fn fetch_web_enter(
    http: &reqwest::Client,
    cookies: &mut CookieJar,
    web_rid: &str,
) -> Result<WebEnterInfo, String> {
    let url = format!(
        "https://live.douyin.com/webcast/room/web/enter/?aid=6383&app_name=douyin_web&live_id=1\
         &device_platform=web&language=zh-CN&enter_from=web_live&cookie_enabled=true\
         &screen_width=1920&screen_height=1080&browser_language=zh-CN&browser_platform=Win32\
         &browser_name=Chrome&browser_version=131.0.0.0&web_rid={web_rid}"
    );
    let mut req = http
        .get(&url)
        .header("Referer", format!("https://live.douyin.com/{web_rid}"))
        .header("Accept", "application/json");
    if let Some(cookie) = cookies.header_value() {
        req = req.header("Cookie", cookie);
    }
    let response = req
        .send()
        .await
        .map_err(|error| format!("请求房间状态接口失败：{error}"))?;
    cookies.absorb(response.headers());
    if !response.status().is_success() {
        return Err(format!("房间状态接口返回 HTTP {}", response.status()));
    }
    let body = response
        .text()
        .await
        .map_err(|error| format!("读取房间状态失败：{error}"))?;
    parse_web_enter_response(&body).ok_or_else(|| "房间状态响应缺少有效数据".to_owned())
}

/// 从绑定输入提取 web_rid（地址栏短号）
fn web_rid_of(room_url: &str) -> String {
    let input = room_url.trim();
    if input.is_empty() {
        return String::new();
    }
    if let Some(captures) = Regex::new(r"live\.douyin\.com/([0-9A-Za-z_-]+)")
        .expect("valid rid regex")
        .captures(input)
    {
        return captures[1].to_owned();
    }
    input
        .split('/')
        .next_back()
        .unwrap_or(input)
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .collect()
}

/// 抓直播间页面（携带会话 Cookie）：获取与当前会话绑定的 `user_unique_id` 与 SSR HTML。
async fn fetch_live_page(
    http: &reqwest::Client,
    cookies: &mut CookieJar,
    web_rid: &str,
) -> Result<(String, Option<String>), String> {
    let url = format!("https://live.douyin.com/{web_rid}");
    let mut req = http
        .get(&url)
        .header("Referer", "https://live.douyin.com/")
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("Accept-Language", "zh-CN,zh;q=0.9");
    if let Some(cookie) = cookies.header_value() {
        req = req.header("Cookie", cookie);
    }
    let response = req
        .send()
        .await
        .map_err(|error| format!("请求直播间页面失败：{error}"))?;
    cookies.absorb(response.headers());
    if !response.status().is_success() {
        return Err(format!(
            "直播间页面返回 HTTP {}，可能被风控验证",
            response.status()
        ));
    }
    let html = response
        .text()
        .await
        .map_err(|error| format!("读取页面失败：{error}"))?;
    let user_unique_id = extract_user_unique_id(&html);
    Ok((html, user_unique_id))
}

/// 从直播页 SSR 数据提取 user_unique_id（优先匹配带引号键，并跳过以 0 开头的非 ID 数字片段）
fn extract_user_unique_id(html: &str) -> Option<String> {
    let quoted_re = Regex::new(r#"user_unique_id[\\]{0,2}"\s*:\s*[\\]{0,2}"(\d{10,25})"#)
        .expect("valid uid regex");
    for captures in quoted_re.captures_iter(html) {
        let candidate = &captures[1];
        if !candidate.starts_with('0') {
            return Some(candidate.to_owned());
        }
    }
    let marker = "user_unique_id";
    let mut start = 0;
    while let Some(rel) = html[start..].find(marker) {
        let idx = start + rel + marker.len();
        if idx >= html.len() {
            break;
        }
        let tail: String = html[idx..].chars().take(80).collect();
        let digits: String = tail
            .chars()
            .skip_while(|ch| !ch.is_ascii_digit())
            .take_while(|ch| ch.is_ascii_digit())
            .collect();
        if digits.len() >= 10 && !digits.starts_with('0') {
            return Some(digits);
        }
        start = idx;
    }
    None
}

/// 从 SSR 数据里解析真实房间号（与浏览器插件同一套配对规则）。
fn resolve_room_id_from_html(web_rid: &str, html: &str) -> Option<String> {
    // SSR JSON 双重转义，引号前可能有 0~2 个反斜杠
    let pattern = Regex::new(
        r#"[\\]{0,2}"roomId[\\]{0,2}"\s*:\s*[\\]{0,2}"(\d{15,25})[\\]{0,2}"\s*,\s*[\\]{0,2}"web_rid[\\]{0,2}"\s*:\s*[\\]{0,2}"(\d{5,25})[\\]{0,2}""#,
    )
    .expect("valid room regex");
    let mut fallback = String::new();
    for captures in pattern.captures_iter(html) {
        if fallback.is_empty() {
            fallback = captures[1].to_owned();
        }
        if &captures[2] == web_rid {
            return Some(captures[1].to_owned());
        }
    }
    if !fallback.is_empty() {
        Some(fallback)
    } else {
        None
    }
}

/// 抓直播间页面，从 SSR 数据里解析真实房间号。
async fn resolve_room_id(
    http: &reqwest::Client,
    cookies: &mut CookieJar,
    web_rid: &str,
    html: Option<&str>,
) -> Result<String, String> {
    if web_rid.len() >= 15 && web_rid.chars().all(|ch| ch.is_ascii_digit()) {
        return Ok(web_rid.to_owned());
    }
    let owned_html;
    let html_str = match html {
        Some(html) => html,
        None => {
            let (fetched, _) = fetch_live_page(http, cookies, web_rid).await?;
            owned_html = fetched;
            &owned_html
        }
    };
    resolve_room_id_from_html(web_rid, html_str).ok_or_else(|| {
        "页面里没有找到房间信息（可能被风控验证，可稍后重试或改用浏览器插件模式）".to_owned()
    })
}

// ---------- WebSocket URL ----------

fn build_ws_url(
    host: &str,
    room_id: &str,
    user_unique_id: &str,
    signer: &mut WsSigner,
    cursor: &str,
    internal_ext: &str,
) -> String {
    let now = now_ms();
    // 与 Go 参考库回退值一致：抓包实测的 PC 客户端首连 cursor。
    // 自造 `t-{now}_r-1_d-1_u-1_h-1` 会导致服务端只推 Stats 不下发弹幕。
    let cursor = if cursor.is_empty() {
        "d-1_u-1_fh-7383731312643626035_t-1719159695790_r-1".to_owned()
    } else {
        cursor.to_owned()
    };
    let internal_ext = if internal_ext.is_empty() {
        format!(
            "internal_src:dim|wss_push_room_id:{room_id}|wss_push_did:{user_unique_id}|\
             first_req_ms:{now}|fetch_time:{now}|seq:1|wss_info:0-{now}-0-0|\
             wrds_v:7382620942951772256"
        )
    } else {
        internal_ext.to_owned()
    };
    let signature = signer
        .sign(&xms_stub(room_id, user_unique_id))
        .unwrap_or_default();
    // 查询串中 + / : | 必须百分号编码，否则服务端解码会破坏签名/参数
    let signature = signature.replace('+', "%2B").replace('/', "%2F");
    let cursor = encode_query_value(&cursor);
    let internal_ext = encode_query_value(&internal_ext);
    let browser_version = "5.0%20(Windows%20NT%2010.0;%20Win64;%20x64)%20AppleWebKit/537.36%20(KHTML,%20like%20Gecko)%20Chrome/131.0.0.0%20Safari/537.36";
    format!(
        "wss://{host}/webcast/im/push/v2/?\
         app_name=douyin_web&version_code=180800&webcast_sdk_version={SDK_VERSION}&\
         update_version_code={SDK_VERSION}&compress=gzip&device_platform=web&cookie_enabled=true&\
         screen_width=1920&screen_height=1080&browser_language=zh-CN&browser_platform=Win32&\
         browser_name=Mozilla&browser_version={browser_version}&browser_online=true&\
         tz_name=Asia/Shanghai&cursor={cursor}&internal_ext={internal_ext}&\
         host=https://live.douyin.com&aid=6383&live_id=1&did_rule=3&endpoint=live_pc&\
         support_wrds=1&user_unique_id={user_unique_id}&im_path=/webcast/im/fetch/&\
         identity=audience&need_persist_msg_count=0&insert_task_id=&live_reason=&\
         room_id={room_id}&heartbeatDuration=0&signature={signature}"
    )
}

fn encode_query_value(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            '|' => "%7C".to_owned(),
            ':' => "%3A".to_owned(),
            ' ' => "%20".to_owned(),
            other => other.to_string(),
        })
        .collect()
}

/// 构造带浏览器画像的 WS 握手请求。
/// 实测缺少 User-Agent/Origin 时，抖音边缘节点把升级请求当普通 HTTP 处理，直接返回 200。
fn build_ws_request(
    url: &str,
    web_rid: &str,
    cookie_header: Option<&str>,
) -> Result<tokio_tungstenite::tungstenite::http::Request<()>, String> {
    let mut request = url
        .into_client_request()
        .map_err(|error| error.to_string())?;
    let headers = request.headers_mut();
    headers.insert(
        "Origin",
        HeaderValue::from_static("https://live.douyin.com"),
    );
    headers.insert(
        "Referer",
        HeaderValue::from_str(&format!("https://live.douyin.com/{web_rid}"))
            .map_err(|error| error.to_string())?,
    );
    headers.insert("User-Agent", HeaderValue::from_static(USER_AGENT));
    if let Some(cookie) = cookie_header.filter(|value| !value.is_empty()) {
        headers.insert(
            "Cookie",
            HeaderValue::from_str(cookie).map_err(|error| error.to_string())?,
        );
    }
    Ok(request)
}

// ---------- 客户端主管：启停 / 重连 / 状态广播 ----------

#[derive(Clone, Default)]
pub struct DanmakuHandle {
    generation: Arc<AtomicU64>,
    stop_notify: Arc<Notify>,
    task: Arc<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>>,
    last_status: Arc<RwLock<DanmakuStatus>>,
}

impl DanmakuHandle {
    pub fn status(&self) -> DanmakuStatus {
        self.last_status
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn set_status(&self, app: &AppHandle, state: &str, detail: String) {
        let status = DanmakuStatus {
            state: state.to_owned(),
            detail,
        };
        if let Ok(mut guard) = self.last_status.write() {
            *guard = status.clone();
        }
        let _ = app.emit("assistant-danmaku-status", status);
    }

    /// 停止当前直连客户端（如有）
    pub async fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.stop_notify.notify_waiters();
        if let Some(task) = self.task.lock().await.take() {
            task.abort();
        }
        if let Ok(mut guard) = self.last_status.write() {
            *guard = DanmakuStatus::default();
        }
    }

    /// (重)启动直连客户端：旧实例立即作废
    pub async fn restart(
        &self,
        app: AppHandle,
        bridge: BridgeService,
        room_url: String,
        user_unique_id: String,
    ) {
        let mut guard = self.task.lock().await;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.stop_notify.notify_waiters();
        if let Some(task) = guard.take() {
            task.abort();
        }
        let generation = self.generation.load(Ordering::SeqCst);
        let notify = self.stop_notify.clone();
        let task = tauri::async_runtime::spawn(client_loop(
            app,
            bridge,
            room_url,
            user_unique_id,
            generation,
            notify,
        ));
        *guard = Some(task);
    }
}

async fn sleep_or_stop(secs: u64, stop_notify: &Notify) {
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_secs(secs)) => {}
        _ = stop_notify.notified() => {}
    }
}

async fn client_loop(
    app: AppHandle,
    bridge: BridgeService,
    room_url: String,
    user_unique_id: String,
    generation: u64,
    stop_notify: Arc<Notify>,
) {
    let handle = match app.try_state::<crate::AppState>() {
        Some(state) => state.danmaku.clone(),
        None => return,
    };
    let web_rid = web_rid_of(&room_url);
    if web_rid.is_empty() {
        handle.set_status(&app, "disconnected", "请先绑定我的直播间".to_owned());
        return;
    }
    let http = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap_or_default();
    let mut signer = WsSigner::new();
    let mut cookies = CookieJar::default();
    let mut cursor = String::new();
    let mut internal_ext = String::new();
    let mut active_room_id = String::new();
    let mut backoff_secs = 2u64;
    let mut host_idx = 0usize;
    let mut consecutive_failures = 0u32;

    loop {
        if handle.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        handle.set_status(
            &app,
            "connecting",
            format!("正在解析直播间 {web_rid} 的状态与房间号…"),
        );
        if !cookies.has_ttwid() || consecutive_failures >= 2 {
            cookies = CookieJar::default();
            bootstrap_session(&http, &mut cookies).await;
        }

        let is_short_rid = web_rid.len() < 15 && web_rid.chars().all(|ch| ch.is_ascii_digit());
        let enter_info = if is_short_rid {
            fetch_web_enter(&http, &mut cookies, &web_rid).await.ok()
        } else {
            None
        };
        if let Some(info) = enter_info.as_ref().filter(|info| !info.is_live) {
            let label = if info.title.is_empty() {
                web_rid.as_str()
            } else {
                info.title.as_str()
            };
            handle.set_status(
                &app,
                "disconnected",
                format!("直播间「{label}」当前未开播，15 秒后自动检测…"),
            );
            cursor.clear();
            internal_ext.clear();
            active_room_id.clear();
            backoff_secs = 2;
            consecutive_failures = 0;
            sleep_or_stop(15, &stop_notify).await;
            continue;
        }

        let page = fetch_live_page(&http, &mut cookies, &web_rid).await.ok();
        let page_html = page.as_ref().map(|(html, _)| html.as_str());
        let room_title = enter_info
            .as_ref()
            .map(|info| info.title.clone())
            .unwrap_or_default();
        let resolved = match enter_info
            .as_ref()
            .map(|info| info.room_id.clone())
            .filter(|id| id.len() >= 15)
        {
            Some(id) => Ok(id),
            None => resolve_room_id(&http, &mut cookies, &web_rid, page_html).await,
        };

        let session_uid = page
            .as_ref()
            .and_then(|(_, uid)| uid.clone())
            .unwrap_or_else(|| user_unique_id.clone());

        match resolved {
            Ok(room_id) => {
                if room_id != active_room_id {
                    cursor.clear();
                    internal_ext.clear();
                    active_room_id = room_id.clone();
                }
                let host = PUSH_HOSTS[host_idx % PUSH_HOSTS.len()];
                let url = build_ws_url(
                    host,
                    &room_id,
                    &session_uid,
                    &mut signer,
                    &cursor,
                    &internal_ext,
                );
                handle.set_status(
                    &app,
                    "connecting",
                    format!("正在连接抖音弹幕服务器（房间 {room_id}）…"),
                );
                let cookie_hdr = cookies.header_value();
                match build_ws_request(&url, &web_rid, cookie_hdr.as_deref()) {
                    Ok(request) => match connect_async(request).await {
                        Ok((stream, _)) => {
                            let detail = if room_title.is_empty() {
                                format!("直连成功（房间 {room_id}），等待弹幕数据…")
                            } else {
                                format!("直连成功（{room_title} · 房间 {room_id}）")
                            };
                            handle.set_status(&app, "connected", detail);
                            backoff_secs = 2;
                            consecutive_failures = 0;
                            let frames = run_connection(
                                &app,
                                &handle,
                                &bridge,
                                stream,
                                host,
                                &room_id,
                                &room_title,
                                &mut cursor,
                                &mut internal_ext,
                                &stop_notify,
                            )
                            .await;
                            if frames == 0 {
                                host_idx = host_idx.wrapping_add(1);
                                consecutive_failures += 1;
                                if consecutive_failures >= 3 {
                                    cursor.clear();
                                    internal_ext.clear();
                                }
                            }
                            handle.set_status(
                                &app,
                                "disconnected",
                                format!("连接已断开，{backoff_secs} 秒后自动重连…"),
                            );
                        }
                        Err(error) => {
                            host_idx = host_idx.wrapping_add(1);
                            consecutive_failures += 1;
                            handle.set_status(
                                &app,
                                "disconnected",
                                format!("连接失败：{error}，{backoff_secs} 秒后重试…"),
                            );
                        }
                    },
                    Err(error) => {
                        consecutive_failures += 1;
                        handle.set_status(
                            &app,
                            "disconnected",
                            format!("构造连接请求失败:{error}，{backoff_secs} 秒后重试…"),
                        );
                    }
                }
            }
            Err(error) => {
                consecutive_failures += 1;
                handle.set_status(
                    &app,
                    "disconnected",
                    format!("{error}，{backoff_secs} 秒后重试…"),
                );
            }
        }
        sleep_or_stop(backoff_secs, &stop_notify).await;
        backoff_secs = (backoff_secs * 2).min(30);
    }
}

/// 单条连接的生命周期：收帧解码分发 + 定时心跳，直到断开返回收到的有效帧数
#[allow(clippy::too_many_arguments)]
async fn run_connection<S>(
    app: &AppHandle,
    handle: &DanmakuHandle,
    bridge: &BridgeService,
    stream: S,
    host: &str,
    room_id: &str,
    room_title: &str,
    cursor: &mut String,
    internal_ext: &mut String,
    stop_notify: &Notify,
) -> u64
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error>
        + Unpin,
{
    let socket_url = format!("wss://{host}/webcast/im/push/v2/?room_id={room_id}");
    let (mut write, mut read) = stream.split();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(HEARTBEAT_SECS));
    let mut frame_count = 0u64;
    // 立即发一次心跳，尽快暴露半开连接
    heartbeat.tick().await;
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if write.send(Message::Binary(protocol::encode_hb_frame().into())).await.is_err() {
                    return frame_count;
                }
            }
            message = read.next() => {
                match message {
                    Some(Ok(Message::Binary(data))) => {
                        match protocol::decode_frame(&data) {
                            Ok(decoded) => {
                                frame_count += 1;
                                if frame_count == 1 || frame_count % 50 == 0 {
                                    eprintln!(
                                        "[danmaku] frame#{frame_count} host={host} type={} events={} unknown={:?}",
                                        decoded.payload_type,
                                        decoded.events.len(),
                                        decoded.unknown,
                                    );
                                }
                                if decoded.payload_type == "close" {
                                    eprintln!("[danmaku] 服务端下发 close 帧（payload_type=close），准备重连");
                                    handle.set_status(app, "disconnected", "抖音服务器关闭了连接，即将重连…".to_owned());
                                    return frame_count;
                                }
                                if !decoded.cursor.is_empty() {
                                    *cursor = decoded.cursor.clone();
                                }
                                if !decoded.internal_ext.is_empty() {
                                    *internal_ext = decoded.internal_ext.clone();
                                }
                                if decoded.need_ack {
                                    // 与网页端一致：ack 帧回传 Response 的 internal_ext + log_id
                                    let _ = write
                                        .send(Message::Binary(
                                            protocol::encode_ack_frame(&decoded.internal_ext, decoded.log_id).into(),
                                        ))
                                        .await;
                                }
                                let _ = bridge
                                    .dispatch_decoded(&socket_url, "", room_title, 0, decoded)
                                    .await;
                            }
                            Err(error) => {
                                eprintln!("[danmaku] 帧解码失败：{error}");
                                continue;
                            }
                        }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        eprintln!("[danmaku] 收到 WS Close：{frame:?}");
                        return frame_count;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(error)) => {
                        eprintln!("[danmaku] 读取失败：{error}");
                        return frame_count;
                    }
                    None => {
                        eprintln!("[danmaku] 服务端关闭连接（无错误），准备重连");
                        return frame_count;
                    }
                }
            }
            _ = stop_notify.notified() => return frame_count,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RC4 经典测试向量：key="Key"，plaintext="Plaintext" → BBF316E8D940AF0AD3
    #[test]
    fn rc4_matches_reference_vector() {
        let encrypted = rc4(b"Key", b"Plaintext");
        assert_eq!(to_hex(&encrypted), "bbf316e8d940af0ad3");
    }

    #[test]
    fn custom_base64_matches_custom_alphabet() {
        // 与标准 base64 相同索引位，但字母表换成抖音自定义版
        assert_eq!(custom_base64(b""), "");
        assert_eq!(custom_base64(&[0x00]), "DD");
        assert_eq!(custom_base64(&[0xff, 0xff]), "eeS");
        // 长度 12 → 16 字符（无填充）
        let data: Vec<u8> = (0..12).collect();
        assert_eq!(custom_base64(&data).len(), 16);
    }

    #[test]
    fn sign_output_shape_and_alphabet() {
        let stub = to_hex(md5::compute(b"live_id=1,aid=6383").as_ref());
        let signature = WsSigner::new().sign(&stub).expect("sign ok");
        assert_eq!(signature.len(), 16);
        assert!(signature
            .chars()
            .all(|ch| SIGN_ALPHABET.contains(&(ch as u8))));
        // 自增计数器：两次签名不同但仍合法
        let mut signer = WsSigner::new();
        let first = signer.sign(&stub).unwrap();
        let second = signer.sign(&stub).unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn xms_stub_is_32_hex() {
        let stub = xms_stub("7706555218732944168", "7340188135290095119");
        assert_eq!(stub.len(), 32);
        assert!(stub.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn web_rid_extraction() {
        assert_eq!(
            web_rid_of(
                "https://live.douyin.com/662972931699?anchor_id=1&room_id=7705498392906304299"
            ),
            "662972931699"
        );
        assert_eq!(web_rid_of("7706555218732944168"), "7706555218732944168");
        assert_eq!(web_rid_of(""), "");
    }

    #[test]
    fn extract_user_unique_id_handles_multibyte_utf8() {
        let padding = "中".repeat(30);
        let html = format!("prefix user_unique_id{padding}\"1234567890123\"");
        assert_eq!(
            extract_user_unique_id(&html).as_deref(),
            Some("1234567890123")
        );
    }

    #[test]
    fn extract_user_unique_id_prefers_quoted_session_uid() {
        let html = r#"other user_unique_id="00197842175503" ... \"user_unique_id\":\"7715500735957747209\""#;
        assert_eq!(
            extract_user_unique_id(html).as_deref(),
            Some("7715500735957747209")
        );
    }

    #[test]
    fn cookie_jar_absorbs_and_formats_sorted() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.append(
            reqwest::header::SET_COOKIE,
            "ttwid=abc123; Path=/; HttpOnly".parse().unwrap(),
        );
        headers.append(
            reqwest::header::SET_COOKIE,
            "UIFID_TEMP=xyz789; Path=/".parse().unwrap(),
        );
        headers.append(
            reqwest::header::SET_COOKIE,
            "empty=; Path=/".parse().unwrap(),
        );
        let mut jar = CookieJar::default();
        jar.absorb(&headers);
        assert!(jar.has_ttwid());
        assert_eq!(
            jar.header_value().as_deref(),
            Some("UIFID_TEMP=xyz789; ttwid=abc123")
        );
    }

    #[test]
    fn parse_web_enter_response_distinguishes_live_and_offline() {
        let live_json = r#"{
            "status_code": 0,
            "data": {
                "room_status": 0,
                "enter_room_id": "7715403672838408994",
                "user": { "id_str": "4195355415549012" },
                "data": [{ "id_str": "7715403672838408994", "status": 2, "title": "测试直播间" }]
            }
        }"#;
        let live = parse_web_enter_response(live_json).unwrap();
        assert!(live.is_live);
        assert_eq!(live.room_id, "7715403672838408994");
        assert_eq!(live.title, "测试直播间");

        let offline_json = r#"{
            "status_code": 0,
            "data": {
                "room_status": 2,
                "enter_room_id": "7709859634064345892",
                "data": [{ "id_str": "7709859634064345892", "status": 4, "title": "离线房间" }]
            }
        }"#;
        let offline = parse_web_enter_response(offline_json).unwrap();
        assert!(!offline.is_live);
        assert_eq!(offline.title, "离线房间");
    }

    #[ignore]
    #[tokio::test]
    async fn live_smoke_connects_to_douyin_room() {
        let web_rid = std::env::var("DOUYIN_TEST_RID").expect("DOUYIN_TEST_RID env required");
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap();
        let mut cookies = CookieJar::default();
        bootstrap_session(&http, &mut cookies).await;
        assert!(cookies.has_ttwid(), "expected ttwid cookie from Douyin");
        let info = fetch_web_enter(&http, &mut cookies, &web_rid)
            .await
            .expect("web/enter ok");
        assert!(info.is_live, "room {web_rid} is offline");
        let (html, uid_opt) = fetch_live_page(&http, &mut cookies, &web_rid)
            .await
            .expect("live page ok");
        let room_id = if info.room_id.len() >= 15 {
            info.room_id
        } else {
            resolve_room_id_from_html(&web_rid, &html).expect("room_id resolved")
        };
        let uid = uid_opt.unwrap_or_else(|| "7340188135290095119".to_owned());
        let mut signer = WsSigner::new();
        let ws_url = build_ws_url(PUSH_HOSTS[0], &room_id, &uid, &mut signer, "", "");
        let request = build_ws_request(&ws_url, &web_rid, cookies.header_value().as_deref())
            .expect("ws request");
        let (stream, resp) = connect_async(request).await.expect("ws connect");
        assert_eq!(resp.status().as_u16(), 101);
        let (mut write, mut read) = stream.split();
        let mut decoded_frames = 0usize;
        let mut event_count = 0usize;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_secs(2), read.next()).await {
                Ok(Some(Ok(Message::Binary(bytes)))) => {
                    if let Ok(decoded) = protocol::decode_frame(&bytes) {
                        decoded_frames += 1;
                        event_count += decoded.events.len();
                        if decoded.need_ack {
                            let _ = write
                                .send(Message::Binary(
                                    protocol::encode_ack_frame(
                                        &decoded.internal_ext,
                                        decoded.log_id,
                                    )
                                    .into(),
                                ))
                                .await;
                        }
                        if decoded_frames >= 3 {
                            break;
                        }
                    }
                }
                Ok(Some(Ok(_))) => {}
                _ => break,
            }
        }
        println!("live_smoke decoded_frames={decoded_frames} event_count={event_count}");
        assert!(decoded_frames >= 1, "expected at least 1 decoded frame");
    }

    /// 礼物探针：匿名直连房间，统计 PROBE_SECS 秒内收到的全部消息类型，
    /// 用于验证「抖音是否向直连通道下发礼物消息」。运行：
    /// DOUYIN_TEST_RID=短号 PROBE_SECS=120 cargo test live_gift_probe -- --ignored --nocapture
    #[ignore]
    #[tokio::test]
    async fn live_gift_probe() {
        let web_rid = std::env::var("DOUYIN_TEST_RID").expect("DOUYIN_TEST_RID env required");
        let secs: u64 = std::env::var("PROBE_SECS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(120);
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap();
        let mut cookies = CookieJar::default();
        bootstrap_session(&http, &mut cookies).await;
        let info = fetch_web_enter(&http, &mut cookies, &web_rid)
            .await
            .expect("web/enter ok");
        assert!(info.is_live, "room {web_rid} is offline");
        let (html, uid_opt) = fetch_live_page(&http, &mut cookies, &web_rid)
            .await
            .expect("live page ok");
        let room_id = if info.room_id.len() >= 15 {
            info.room_id
        } else {
            resolve_room_id_from_html(&web_rid, &html).expect("room_id resolved")
        };
        let uid = uid_opt.unwrap_or_else(|| "7340188135290095119".to_owned());
        let mut signer = WsSigner::new();
        let ws_url = build_ws_url(PUSH_HOSTS[0], &room_id, &uid, &mut signer, "", "");
        let request = build_ws_request(&ws_url, &web_rid, cookies.header_value().as_deref())
            .expect("ws request");
        let (stream, _resp) = connect_async(request).await.expect("ws connect");
        let (mut write, mut read) = stream.split();
        let mut method_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
        println!("probe: connected room {room_id}, listening {secs}s ...");
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_secs(5), read.next()).await {
                Ok(Some(Ok(Message::Binary(bytes)))) => {
                    if let Ok(decoded) = protocol::decode_frame(&bytes) {
                        for event in &decoded.events {
                            *method_counts.entry(event.method.clone()).or_default() += 1;
                            if event.event_type == protocol::AssistantEventType::Gift {
                                println!(
                                    "probe: GIFT! user={} gift={:?}",
                                    event
                                        .user
                                        .as_ref()
                                        .map(|user| user.nickname.clone())
                                        .unwrap_or_default(),
                                    event.gift.as_ref().map(|gift| gift.name.clone()),
                                );
                            }
                        }
                        for method in &decoded.unknown {
                            *method_counts.entry(format!("unknown:{method}")).or_default() += 1;
                        }
                        if decoded.need_ack {
                            let _ = write
                                .send(Message::Binary(
                                    protocol::encode_ack_frame(
                                        &decoded.internal_ext,
                                        decoded.log_id,
                                    )
                                    .into(),
                                ))
                                .await;
                        }
                    }
                }
                Ok(Some(Ok(_))) => {}
                Ok(Some(Err(error))) => {
                    println!("probe: ws error {error}");
                    break;
                }
                Ok(None) => break,
                Err(_) => {}
            }
        }
        println!("probe: method counts = {method_counts:?}");
    }
}
