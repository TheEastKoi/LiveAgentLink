//! 本地 Breeze TTS 2 服务检测与一键启停托管：
//! 检测推理代码目录（含 `.venv` 与 `breeze_infer`）及模型权重目录（含 `config.json` 与 `.safetensors`），
//! 在用户确认或自动探测通过后一键拉起 `breeze_infer.api` 子进程并转发状态/日志。

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_BREEZE_HOST: &str = "127.0.0.1";
pub const DEFAULT_BREEZE_PORT: u16 = 7860;
const MAX_LOG_LINES: usize = 40;
const RETURN_LOG_LINES: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreezeLocalStatus {
    pub repo_dir: String,
    pub model_dir: String,
    pub repo_found: bool,
    pub python_found: bool,
    pub model_found: bool,
    pub ready_to_start: bool,
    pub running: bool,
    pub managed_by_app: bool,
    pub starting: bool,
    pub healthy: bool,
    pub pid: Option<u32>,
    pub base_url: String,
    pub last_logs: Vec<String>,
    pub error: Option<String>,
    pub auto_detected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BreezeLogEvent {
    stream: &'static str,
    line: String,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    port: u16,
    base_url: String,
    logs: VecDeque<String>,
    error: Option<String>,
}

/// 本地 Breeze TTS 2 子进程管理器（可跨线程共享）
#[derive(Clone, Default)]
pub struct BreezeLocalService {
    inner: Arc<Mutex<Inner>>,
}

/// 标准化接口地址；为空时回落到默认本地地址
pub fn normalize_base_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        format!("http://{DEFAULT_BREEZE_HOST}:{DEFAULT_BREEZE_PORT}")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    }
}

/// 从 URL 解析 host 与端口，解析失败回退到 127.0.0.1:7860
pub fn parse_host_port(base_url: &str) -> (String, u16) {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return (DEFAULT_BREEZE_HOST.to_owned(), DEFAULT_BREEZE_PORT);
    }
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or("").trim();
    if authority.is_empty() {
        return (DEFAULT_BREEZE_HOST.to_owned(), DEFAULT_BREEZE_PORT);
    }
    // 处理 IPv6 `[::1]:7860`
    if let Some(rest) = authority.strip_prefix('[') {
        if let Some((host, after)) = rest.split_once(']') {
            let port = after
                .strip_prefix(':')
                .and_then(|p| p.parse::<u16>().ok())
                .unwrap_or(DEFAULT_BREEZE_PORT);
            return (host.to_owned(), port);
        }
    }
    if let Some((host, port_str)) = authority.rsplit_once(':') {
        if !host.is_empty() {
            if let Ok(port) = port_str.parse::<u16>() {
                return (host.to_owned(), port);
            }
            return (host.to_owned(), DEFAULT_BREEZE_PORT);
        }
    }
    (authority.to_owned(), DEFAULT_BREEZE_PORT)
}

/// 检查推理代码目录下是否存在可用的虚拟环境 Python
pub fn find_venv_python(repo_dir: &Path) -> Option<PathBuf> {
    if !repo_dir.is_dir() {
        return None;
    }
    let candidates = if cfg!(windows) {
        [
            repo_dir.join(".venv").join("Scripts").join("python.exe"),
            repo_dir.join("venv").join("Scripts").join("python.exe"),
        ]
    } else {
        [
            repo_dir.join(".venv").join("bin").join("python"),
            repo_dir.join("venv").join("bin").join("python"),
        ]
    };
    candidates.into_iter().find(|p| p.is_file())
}

/// 检查目录是否为有效的 Breeze 推理代码目录（包含 breeze_infer 包）
pub fn is_valid_repo_dir(repo_dir: &Path) -> bool {
    repo_dir.is_dir() && repo_dir.join("breeze_infer").is_dir()
}

/// 检查目录是否为有效的 Breeze 权重目录（含 config.json 与 safetensors）
pub fn is_valid_model_dir(model_dir: &Path) -> bool {
    if !model_dir.is_dir() || !model_dir.join("config.json").is_file() {
        return false;
    }
    if model_dir.join("model.safetensors.index.json").is_file() {
        return true;
    }
    let Ok(entries) = std::fs::read_dir(model_dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        path.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("safetensors"))
    })
}

fn push_unique(list: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !list.iter().any(|existing| existing == &candidate) {
        list.push(candidate);
    }
}

fn repo_candidates() -> Vec<PathBuf> {
    let mut list = Vec::new();
    for base in [
        r"E:\models\breeze-tts",
        r"D:\models\breeze-tts",
        r"C:\models\breeze-tts",
    ] {
        push_unique(&mut list, PathBuf::from(base));
    }
    for env_key in ["USERPROFILE", "HOME"] {
        if let Some(home) = std::env::var_os(env_key) {
            let home = PathBuf::from(home);
            push_unique(&mut list, home.join("models").join("breeze-tts"));
            push_unique(&mut list, home.join("breeze-tts"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        push_unique(&mut list, cwd.join("models").join("breeze-tts"));
        push_unique(&mut list, cwd.join("breeze-tts"));
    }
    list
}

fn model_candidates(detected_repo: &str) -> Vec<PathBuf> {
    let mut list = Vec::new();
    let repo_trim = detected_repo.trim();
    if !repo_trim.is_empty() {
        let repo_path = Path::new(repo_trim);
        if let Some(parent) = repo_path.parent() {
            push_unique(&mut list, parent.join("breeze-tts-2"));
        }
        push_unique(&mut list, repo_path.join("models").join("breeze-tts-2"));
        push_unique(&mut list, repo_path.join("breeze-tts-2"));
    }
    for base in [
        r"E:\models\breeze-tts-2",
        r"D:\models\breeze-tts-2",
        r"C:\models\breeze-tts-2",
    ] {
        push_unique(&mut list, PathBuf::from(base));
    }
    for env_key in ["USERPROFILE", "HOME"] {
        if let Some(home) = std::env::var_os(env_key) {
            let home = PathBuf::from(home);
            push_unique(&mut list, home.join("models").join("breeze-tts-2"));
            push_unique(&mut list, home.join("breeze-tts-2"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        push_unique(&mut list, cwd.join("models").join("breeze-tts-2"));
        push_unique(&mut list, cwd.join("breeze-tts-2"));
    }
    list
}

/// 自动探测或校验用户配置的 Breeze 推理代码目录与权重目录。
/// 返回 `(repo_dir, model_dir, auto_detected)`。
pub fn detect_breeze_paths(configured_repo: &str, configured_model: &str) -> (String, String, bool) {
    let mut auto_detected = false;
    let repo_dir = {
        let trimmed = configured_repo.trim();
        if !trimmed.is_empty() {
            trimmed.to_owned()
        } else {
            let candidates = repo_candidates();
            let picked = candidates
                .iter()
                .find(|p| is_valid_repo_dir(p) && find_venv_python(p).is_some())
                .or_else(|| candidates.iter().find(|p| is_valid_repo_dir(p)));
            if let Some(found) = picked {
                auto_detected = true;
                found.to_string_lossy().into_owned()
            } else {
                String::new()
            }
        }
    };
    let model_dir = {
        let trimmed = configured_model.trim();
        if !trimmed.is_empty() {
            trimmed.to_owned()
        } else {
            let candidates = model_candidates(&repo_dir);
            if let Some(found) = candidates.into_iter().find(|p| is_valid_model_dir(p)) {
                auto_detected = true;
                found.to_string_lossy().into_owned()
            } else {
                String::new()
            }
        }
    };
    (repo_dir, model_dir, auto_detected)
}

/// 探测本地 Breeze `/health` 接口（强制绕过系统代理）
pub async fn check_health(base_url: &str) -> bool {
    let normalized = normalize_base_url(base_url);
    let url = format!("{normalized}/health");
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .no_proxy()
        .build()
    else {
        return false;
    };
    matches!(client.get(url).send().await, Ok(resp) if resp.status().is_success())
}

impl BreezeLocalService {
    /// 获取本地 Breeze 服务与环境检测状态
    pub async fn status(
        &self,
        configured_repo: &str,
        configured_model: &str,
        base_url: &str,
    ) -> BreezeLocalStatus {
        let normalized_url = normalize_base_url(base_url);
        let healthy = check_health(&normalized_url).await;
        let (repo_dir, model_dir, auto_detected) =
            detect_breeze_paths(configured_repo, configured_model);
        let repo_path = Path::new(&repo_dir);
        let model_path = Path::new(&model_dir);
        let repo_found = !repo_dir.is_empty() && is_valid_repo_dir(repo_path);
        let python_found = !repo_dir.is_empty() && find_venv_python(repo_path).is_some();
        let model_found = !model_dir.is_empty() && is_valid_model_dir(model_path);
        let ready_to_start = repo_found && python_found && model_found;

        let mut inner = self.inner.lock().expect("breeze local lock poisoned");
        let mut pid = None;
        if let Some(child) = inner.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    inner.child = None;
                    if !status.success() {
                        inner.error = Some(format!("本地 Breeze 服务已退出（{status}）"));
                    }
                }
                Ok(None) => {
                    pid = Some(child.id());
                }
                Err(err) => {
                    inner.child = None;
                    inner.error = Some(format!("本地 Breeze 服务状态异常：{err}"));
                }
            }
        }
        let managed_by_app = inner.child.is_some();
        let starting = managed_by_app && !healthy;
        let running = managed_by_app || healthy;
        let last_logs: Vec<String> = inner
            .logs
            .iter()
            .rev()
            .take(RETURN_LOG_LINES)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();

        BreezeLocalStatus {
            repo_dir,
            model_dir,
            repo_found,
            python_found,
            model_found,
            ready_to_start,
            running,
            managed_by_app,
            starting,
            healthy,
            pid,
            base_url: normalized_url,
            last_logs,
            error: inner.error.clone(),
            auto_detected,
        }
    }

    /// 一键启动本地 Breeze TTS 2 服务
    pub async fn start(
        &self,
        app: &AppHandle,
        configured_repo: &str,
        configured_model: &str,
        base_url: &str,
        fast_mode: bool,
    ) -> Result<BreezeLocalStatus, String> {
        let normalized_url = normalize_base_url(base_url);
        if check_health(&normalized_url).await {
            return Ok(self
                .status(configured_repo, configured_model, &normalized_url)
                .await);
        }

        let (repo_dir, model_dir, _auto) = detect_breeze_paths(configured_repo, configured_model);
        let repo_path = PathBuf::from(&repo_dir);
        let model_path = PathBuf::from(&model_dir);
        if repo_dir.is_empty() || !is_valid_repo_dir(&repo_path) {
            return Err(
                "未检测到有效的 Breeze 推理代码目录（需包含 breeze_infer 文件夹）".to_owned(),
            );
        }
        let python = find_venv_python(&repo_path).ok_or_else(|| {
            "推理代码目录下未找到虚拟环境 Python（需存在 .venv\\Scripts\\python.exe）".to_owned()
        })?;
        if model_dir.is_empty() || !is_valid_model_dir(&model_path) {
            return Err(
                "未检测到有效的 Breeze TTS 2 模型目录（需包含 config.json 与 .safetensors 权重文件）"
                    .to_owned(),
            );
        }

        let (host, port) = parse_host_port(&normalized_url);

        {
            let mut inner = self.inner.lock().expect("breeze local lock poisoned");
            if let Some(child) = inner.child.as_mut() {
                if matches!(child.try_wait(), Ok(None)) {
                    // 已经在托管启动中
                    return Ok(BreezeLocalStatus {
                        repo_dir,
                        model_dir,
                        repo_found: true,
                        python_found: true,
                        model_found: true,
                        ready_to_start: true,
                        running: true,
                        managed_by_app: true,
                        starting: true,
                        healthy: false,
                        pid: Some(child.id()),
                        base_url: normalized_url,
                        last_logs: inner.logs.iter().cloned().collect(),
                        error: inner.error.clone(),
                        auto_detected: false,
                    });
                }
                inner.child = None;
            }

            if matches!(
                host.as_str(),
                "127.0.0.1" | "localhost" | "0.0.0.0" | "::1"
            ) {
                let bind_host = if host == "localhost" { "127.0.0.1" } else { &host };
                if std::net::TcpListener::bind((bind_host, port)).is_err() {
                    return Err(format!(
                        "端口 {port} 已被占用，请更换接口端口或关闭占用进程"
                    ));
                }
            }

            let mut command = Command::new(&python);
            command
                .arg("-m")
                .arg("breeze_infer.api")
                .arg(&model_path)
                .arg("--host")
                .arg(&host)
                .arg("--port")
                .arg(port.to_string());
            if fast_mode {
                command
                    .arg("--fast-backbone-decode")
                    .arg("--fast-depth-decoder");
            }
            command
                .current_dir(&repo_path)
                .env("HF_HUB_OFFLINE", "1")
                .env("TRANSFORMERS_OFFLINE", "1")
                .env("TOKENIZERS_PARALLELISM", "false")
                .env("TORCHINDUCTOR_USE_STATIC_CUDA_LAUNCHER", "0")
                .env("PYTHONUNBUFFERED", "1")
                .env("PYTHONIOENCODING", "utf-8")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x0800_0000);
            }

            let mut child = command
                .spawn()
                .map_err(|err| format!("启动本地 Breeze 服务失败：{err}"))?;

            inner.logs.clear();
            inner.error = None;
            inner.port = port;
            inner.base_url = normalized_url.clone();

            let shared = Arc::clone(&self.inner);
            if let Some(stdout) = child.stdout.take() {
                spawn_reader(app.clone(), Arc::clone(&shared), "out", stdout);
            }
            if let Some(stderr) = child.stderr.take() {
                spawn_reader(app.clone(), shared, "err", stderr);
            }

            write_pid(child.id());
            inner.child = Some(child);
        }

        Ok(self
            .status(&repo_dir, &model_dir, &normalized_url)
            .await)
    }

    /// 停止由本软件拉起的本地 Breeze 服务
    pub fn stop(&self) {
        let (taken, port) = {
            let mut inner = self.inner.lock().expect("breeze local lock poisoned");
            let child = inner.child.take();
            if child.is_some() {
                inner.error = None;
            }
            let port = if inner.port == 0 {
                DEFAULT_BREEZE_PORT
            } else {
                inner.port
            };
            (child, port)
        };
        if let Some(mut child) = taken {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .creation_flags(0x0800_0000)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        clear_pid();
        wait_port_free(port);
    }
}

fn spawn_reader<R: std::io::Read + Send + 'static>(
    app: AppHandle,
    inner: Arc<Mutex<Inner>>,
    stream: &'static str,
    source: R,
) {
    thread::spawn(move || {
        for line in BufReader::new(source).lines() {
            match line {
                Ok(raw) => {
                    let trimmed = raw.trim().to_owned();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(mut guard) = inner.lock() {
                        if guard.logs.len() >= MAX_LOG_LINES {
                            guard.logs.pop_front();
                        }
                        guard.logs.push_back(trimmed.clone());
                    }
                    let _ = app.emit(
                        "breeze-local-log",
                        BreezeLogEvent {
                            stream,
                            line: trimmed,
                        },
                    );
                }
                Err(_) => break,
            }
        }
    });
}

fn pid_file() -> PathBuf {
    std::env::temp_dir().join("live-agent-link-breeze.pid")
}

fn write_pid(pid: u32) {
    let _ = std::fs::write(pid_file(), pid.to_string());
}

fn clear_pid() {
    let _ = std::fs::remove_file(pid_file());
}

fn wait_port_free(port: u16) {
    for _ in 0..30 {
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// 兜底清理上次软件异常退出遗留的托管 Breeze 进程（仅按 PID 文件且确认映像为 python.exe）
pub fn cleanup_orphan() {
    let Ok(text) = std::fs::read_to_string(pid_file()) else {
        return;
    };
    clear_pid();
    let Ok(pid) = text.trim().parse::<u32>() else {
        return;
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let Ok(output) = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .output()
        else {
            return;
        };
        let listing = String::from_utf8_lossy(&output.stdout).to_lowercase();
        if !listing.contains("python") {
            return;
        }
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "liveagentlink_breeze_test_{}_{}_{}",
            tag,
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parses_host_and_port_variants() {
        assert_eq!(
            parse_host_port("http://127.0.0.1:7860"),
            ("127.0.0.1".to_owned(), 7860)
        );
        assert_eq!(
            parse_host_port("https://localhost:9001/v1/"),
            ("localhost".to_owned(), 9001)
        );
        assert_eq!(
            parse_host_port("127.0.0.1"),
            ("127.0.0.1".to_owned(), DEFAULT_BREEZE_PORT)
        );
        assert_eq!(
            parse_host_port(""),
            (DEFAULT_BREEZE_HOST.to_owned(), DEFAULT_BREEZE_PORT)
        );
    }

    #[test]
    fn validates_repo_and_model_dirs_and_sibling_discovery() {
        let root = temp_test_dir("valid");
        let repo = root.join("breeze-tts");
        let model = root.join("breeze-tts-2");
        std::fs::create_dir_all(repo.join("breeze_infer")).unwrap();
        let py_path = if cfg!(windows) {
            repo.join(".venv").join("Scripts").join("python.exe")
        } else {
            repo.join(".venv").join("bin").join("python")
        };
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        std::fs::write(&py_path, b"").unwrap();

        std::fs::create_dir_all(&model).unwrap();
        std::fs::write(model.join("config.json"), b"{}").unwrap();
        std::fs::write(model.join("model.safetensors"), b"").unwrap();

        assert!(is_valid_repo_dir(&repo));
        assert!(find_venv_python(&repo).is_some());
        assert!(is_valid_model_dir(&model));

        // 传入 repo 目录，模型留空时应能自动发现同级 breeze-tts-2
        let (detected_repo, detected_model, auto) =
            detect_breeze_paths(&repo.to_string_lossy(), "");
        assert_eq!(detected_repo, repo.to_string_lossy());
        assert_eq!(detected_model, model.to_string_lossy());
        assert!(auto);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_incomplete_repo_or_model_dirs() {
        let root = temp_test_dir("invalid");
        let repo = root.join("breeze-tts");
        let model = root.join("breeze-tts-2");
        std::fs::create_dir_all(repo.join("breeze_infer")).unwrap();
        std::fs::create_dir_all(&model).unwrap();
        std::fs::write(model.join("config.json"), b"{}").unwrap();

        assert!(is_valid_repo_dir(&repo));
        assert!(find_venv_python(&repo).is_none());
        assert!(!is_valid_model_dir(&model));

        let _ = std::fs::remove_dir_all(&root);
    }
}
