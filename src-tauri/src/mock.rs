//! 本地弹幕模拟服务（mock）的进程管理：软件里一键启停，输出转进「运行日志」页。
//!
//! 只在开发期使用：真正干活的是仓库里的 `mock/live-mock.cjs`（Node 脚本），
//! 这里负责找 node、找脚本、起进程、把 stdout/stderr 转发成 `mock-log` 事件。

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// mock 默认监听端口，与 mock/live-mock.cjs 的 MOCK_PORT 保持一致
pub const DEFAULT_PORT: u16 = 8790;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MockState {
    pub running: bool,
    pub port: u16,
    pub script: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MockLog {
    stream: &'static str,
    line: String,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    port: u16,
    script: Option<String>,
    error: Option<String>,
}

/// 模拟服务句柄：进程 + 运行状态，整体可跨线程共享
#[derive(Clone, Default)]
pub struct MockService {
    inner: Arc<Mutex<Inner>>,
}

/// 由已加锁的内部状态组装对外快照（调用方必须已持锁）
fn state_of(inner: &Inner) -> MockState {
    MockState {
        running: inner.child.is_some(),
        port: if inner.port == 0 {
            DEFAULT_PORT
        } else {
            inner.port
        },
        script: inner.script.clone(),
        error: inner.error.clone(),
    }
}

impl MockService {
    pub fn state(&self) -> MockState {
        let mut inner = self.inner.lock().expect("mock lock poisoned");
        // 进程没了就把状态收回来，前端轮询即可看到「已退出」
        if let Some(child) = inner.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    inner.child = None;
                    inner.error = Some(format!("模拟服务已退出（{status}）"));
                }
                Ok(None) => {}
                Err(error) => {
                    inner.child = None;
                    inner.error = Some(format!("模拟服务状态异常：{error}"));
                }
            }
        }
        state_of(&inner)
    }

    /// 启动模拟服务；已在运行则直接返回当前状态
    ///
    /// 整段持锁：开关被连点两次时，若「查 child」与「写 child」之间放开锁，
    /// 两次调用会各起一个 node，后一个因端口占用立刻退出，前一个就变成孤儿进程
    /// （表现为界面上写着「未启动」，8790 却还在占着）。
    pub fn start(&self, app: &AppHandle, port: Option<u16>) -> Result<MockState, String> {
        let port = port.unwrap_or(DEFAULT_PORT);
        let mut inner = self.inner.lock().expect("mock lock poisoned");
        if inner.child.is_some() {
            return Ok(state_of(&inner));
        }
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
            return Err(format!("端口 {port} 已被占用，先关掉占用的进程或换个端口"));
        }
        let script = find_script()
            .ok_or_else(|| "没找到 mock/live-mock.cjs（需要在源码目录里运行软件）".to_owned())?;
        let node = find_node()
            .ok_or_else(|| "没找到 node，可装 Node.js 或设置环境变量 MOCK_NODE".to_owned())?;

        let mut command = Command::new(&node);
        command
            .arg(&script)
            .env("MOCK_PORT", port.to_string())
            .current_dir(
                script
                    .parent()
                    .and_then(|parent| parent.parent())
                    .unwrap_or_else(|| std::path::Path::new(".")),
            )
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // 不弹黑色控制台窗口
            command.creation_flags(0x0800_0000);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("启动模拟服务失败：{error}"))?;

        if let Some(stdout) = child.stdout.take() {
            spawn_reader(app.clone(), "out", stdout, true);
        }
        if let Some(stderr) = child.stderr.take() {
            // 两条管道都会在进程结束时关闭，只让 stdout 那条补一句「进程已结束」
            spawn_reader(app.clone(), "err", stderr, false);
        }

        write_pid(child.id());
        inner.child = Some(child);
        inner.port = port;
        inner.script = Some(script.display().to_string());
        inner.error = None;
        Ok(state_of(&inner))
    }

    /// 停止模拟服务（没有在运行也算成功）
    pub fn stop(&self) -> MockState {
        let (taken, port) = {
            let mut inner = self.inner.lock().expect("mock lock poisoned");
            let child = inner.child.take();
            if child.is_some() {
                inner.error = None;
            }
            let port = if inner.port == 0 {
                DEFAULT_PORT
            } else {
                inner.port
            };
            (child, port)
        };
        if let Some(mut child) = taken {
            // Windows 上 node 可能是个包装器（node.exe → node.cmd → 真正的 node），
            // 只杀父进程会留下还在监听端口的孙子进程，所以整棵进程树一起收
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
        // taskkill 是异步的：刚关掉就再开，端口可能还没放出来
        wait_port_free(port);
        self.state()
    }
}

/// 记录 mock 进程号，供软件异常退出后下次启动兜底清理
fn pid_file() -> PathBuf {
    std::env::temp_dir().join("live-agent-link-mock.pid")
}

fn write_pid(pid: u32) {
    let _ = std::fs::write(pid_file(), pid.to_string());
}

fn clear_pid() {
    let _ = std::fs::remove_file(pid_file());
}

/// 端口在超时时间内是否已经放开（最多等 3 秒）
fn wait_port_free(port: u16) {
    for _ in 0..30 {
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// 上次运行残留的 mock：软件被强杀 / 崩溃时 RunEvent::Exit 不会触发，
/// 启动时按上次记下的 pid 兜底收掉（先确认是 node.exe，避免 pid 复用误杀）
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
        if !listing.contains("node.exe") {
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

fn spawn_reader<R: std::io::Read + Send + 'static>(
    app: AppHandle,
    stream: &'static str,
    source: R,
    emit_end: bool,
) {
    thread::spawn(move || {
        for line in BufReader::new(source).lines() {
            match line {
                Ok(line) => {
                    let _ = app.emit("mock-log", MockLog { stream, line });
                }
                Err(_) => break,
            }
        }
        if !emit_end {
            return;
        }
        // 管道关闭 = 进程结束；等状态回收线程把 running 改掉
        thread::sleep(Duration::from_millis(120));
        let _ = app.emit(
            "mock-log",
            MockLog {
                stream: "out",
                line: "[mock] 进程已结束".to_owned(),
            },
        );
    });
}

/// 找 mock 脚本：环境变量 → 当前目录 → 可执行文件所在目录及其上几级 → 源码目录
fn find_script() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("MOCK_SCRIPT") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(PathBuf::from);
        let mut depth = 0;
        while let Some(current) = dir {
            roots.push(current.clone());
            dir = current.parent().map(PathBuf::from);
            depth += 1;
            if depth > 5 {
                break;
            }
        }
    }
    roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
    roots
        .into_iter()
        .map(|root| root.join("mock").join("live-mock.cjs"))
        .find(|path| path.is_file())
}

/// 找 node：环境变量 → PATH → 常见安装位置
fn find_node() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("MOCK_NODE") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    // 只认显式存在的 node.exe：直接 spawn "node" 时 Windows 可能解析到 node.cmd，
    // 于是我们持有的是 cmd.exe，停服务时留下的 node 进程会继续占着端口
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let candidate = dir.join("node.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(key) {
            let base = PathBuf::from(base);
            candidates.push(base.join("nodejs").join("node.exe"));
            candidates.push(base.join("Programs").join("nodejs").join("node.exe"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}
