//! 终端（PTY）：工作台终端与运行配置进程。输出由前端轮询 `poll_pty_output` 取走，
//! 退出经 [`EventSink`] 发 `pty-exit`。

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;

use crate::EventSink;

/// Per-session write-queue capacity. Bounded so a foreground process that
/// stops reading its stdin (hung / busy-loop) can neither grow memory without
/// bound nor block the caller — a full queue simply drops input.
const WRITE_QUEUE_CAP: usize = 256;

/// Shape of the `pty-exit` payload emitted when a session's child exits.
enum ExitPayload {
    /// `{"session_id": "..."}` — used by workbench-shell sessions.
    Plain,
    /// `{"session_id":"...","success":bool}` — used by run-config sessions,
    /// whose UI reports whether the command succeeded.
    Run,
}

/// `launch` 的启动参数——一次 PTY 启动的全部输入内聚成一簇
/// （会话身份 / 命令 / 终端尺寸 / 退出载荷形状），替代 7 个平铺位置参数。
struct LaunchParams<'a> {
    session_id: &'a str,
    cmd: CommandBuilder,
    /// spawn 失败报错用的人类可读名字（program / command）。
    label: &'a str,
    size: PtySize,
    events: Arc<dyn EventSink>,
    payload_kind: ExitPayload,
    startup_dir: Option<tempfile::TempDir>,
}

/// `open_pty` 的产物：PTY 句柄 + 子进程 + 共享输出缓冲。
struct OpenedPty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    reader: Box<dyn Read + Send>,
    child: Box<dyn Child + Send + Sync>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    output_buffer: Arc<Mutex<String>>,
}

/// waiter 线程的全部 move-in 输入：子进程所有权 + 会话注册表 + 退出载荷。
struct WaiterJob {
    child: Box<dyn Child + Send + Sync>,
    sessions: Arc<Mutex<HashMap<String, ShellSession>>>,
    sid: String,
    events: Arc<dyn EventSink>,
    payload_kind: ExitPayload,
    startup_dir: Option<tempfile::TempDir>,
    replaced: Arc<AtomicBool>,
    output_buffer: Arc<Mutex<String>>,
    exited_output: Arc<Mutex<HashMap<String, Arc<Mutex<String>>>>>,
}

struct ShellSession {
    master: Box<dyn MasterPty + Send>,
    /// Bounded sender into the session's writer thread. `shell_write` performs a
    /// non-blocking `try_send`, so a full queue (hung process) drops the input
    /// instead of stalling the Tauri main thread or the shared `sessions` mutex.
    writer_tx: SyncSender<String>,
    /// Cloned child-killer, split off before `child` moved into the waiter
    /// thread. Lets `kill_session` terminate the process from the main thread
    /// even while the waiter is blocked in `child.wait()`.
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    output_buffer: Arc<Mutex<String>>,
    replaced: Arc<AtomicBool>,
}

pub struct ShellManager {
    sessions: Arc<Mutex<HashMap<String, ShellSession>>>,
    exited_output: Arc<Mutex<HashMap<String, Arc<Mutex<String>>>>>,
    pending_sizes: PendingSizes,
}

/// 先于会话建立到达的 resize：桌面与 Host（`aide-host/src/session.rs`）都按"每条命令独立派发"
/// 执行，`pty_resize` 可能抢在 `pty_spawn_shell` 的阻塞启动完成之前到达，那时会话还没注册，
/// 旧实现直接丢掉这次 resize——PTY 就永远停在 spawn 时的占位尺寸（离屏宿主容器算出来的行数），
/// 全屏 TUI 按错误行数预留屏幕、画在旧内容上。这里先记下，`launch` 建会话时补上。
const MAX_PENDING_SIZES: usize = 64;

#[derive(Default)]
struct PendingSizes {
    by_session: Mutex<HashMap<String, (u16, u16)>>,
}

impl PendingSizes {
    fn record(&self, session_id: &str, rows: u16, cols: u16) {
        if rows == 0 || cols == 0 {
            return;
        }
        let Ok(mut map) = self.by_session.lock() else { return };
        if map.len() >= MAX_PENDING_SIZES && !map.contains_key(session_id) {
            if let Some(oldest) = map.keys().next().cloned() {
                map.remove(&oldest);
            }
        }
        map.insert(session_id.to_string(), (rows, cols));
    }

    fn take(&self, session_id: &str) -> Option<(u16, u16)> {
        self.by_session.lock().ok()?.remove(session_id)
    }

    fn forget(&self, session_id: &str) {
        if let Ok(mut map) = self.by_session.lock() {
            map.remove(session_id);
        }
    }
}

impl ShellManager {
    pub fn new() -> Self {
        ShellManager {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            exited_output: Arc::new(Mutex::new(HashMap::new())),
            pending_sizes: PendingSizes::default(),
        }
    }

    /// Common launch path shared by `spawn_shell` and `spawn_run_command`.
    /// 骨架：杀旧会话 → 建 PTY+spawn 子进程 → 注册会话 → 起三个 worker 线程。
    fn launch(&self, mut params: LaunchParams) -> Result<(), String> {
        self.kill_session_inner(params.session_id, true);
        if let Ok(mut exited) = self.exited_output.lock() {
            exited.remove(params.session_id);
        }
        if let Some((rows, cols)) = self.pending_sizes.take(params.session_id) {
            params.size.rows = rows;
            params.size.cols = cols;
        }

        let OpenedPty {
            master,
            writer,
            reader,
            child,
            killer,
            output_buffer,
        } = open_pty(params.cmd, params.size, params.label)?;

        let (writer_tx, writer_rx) = mpsc::sync_channel::<String>(WRITE_QUEUE_CAP);
        let replaced = Arc::new(AtomicBool::new(false));
        {
            let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            sessions.insert(
                params.session_id.to_string(),
                ShellSession {
                    master,
                    writer_tx,
                    killer,
                    output_buffer: output_buffer.clone(),
                    replaced: replaced.clone(),
                },
            );
        }

        spawn_reader(reader, output_buffer.clone());
        spawn_writer(writer, writer_rx);
        spawn_waiter(WaiterJob {
            child,
            sessions: self.sessions.clone(),
            sid: params.session_id.to_string(),
            events: params.events,
            payload_kind: params.payload_kind,
            startup_dir: params.startup_dir,
            replaced,
            output_buffer,
            exited_output: self.exited_output.clone(),
        });
        Ok(())
    }

    /// Spawn an arbitrary shell program in a PTY (for the workbench terminal).
    /// `program` must already be a resolved path (e.g. from `which`).
    pub fn spawn_shell(
        &self,
        session_id: &str,
        program: &str,
        input_token: Option<&str>,
        cwd: &PathBuf,
        rows: u16,
        cols: u16,
        events: Arc<dyn EventSink>,
    ) -> Result<(), String> {
        let mut cmd = CommandBuilder::new(program);
        let startup_dir = crate::terminal_input::configure(&mut cmd, program, input_token);
        cmd.cwd(cwd);

        self.launch(LaunchParams {
            session_id,
            cmd,
            label: program,
            size: PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            },
            events,
            payload_kind: ExitPayload::Plain,
            startup_dir,
        })
    }

    /// Spawn a user run-config command in a PTY via the system shell.
    /// On Windows: `cmd /c <command>`. On Unix: `sh -c <command>`.
    /// The waiter thread emits `pty-exit` with `{"session_id":"...","success":bool}`.
    ///
    /// `env`：注入子进程的环境变量（覆盖继承的系统值）。目前用于按项目选 JDK：
    /// 含 `JAVA_HOME` 时自动把 `<JAVA_HOME>/bin` 前置到 `PATH`，让裸 `java -jar`
    /// 和 `mvn`（mvn.cmd 用 JAVA_HOME 找 java）都解析到该 JDK；若 env 已显式带
    /// `PATH` 则不干预，尊重调用方。无 env 时子进程原样继承系统环境（旧行为）。
    pub fn spawn_run_command(
        &self,
        session_id: &str,
        cwd: &PathBuf,
        command: &str,
        env: &BTreeMap<String, String>,
        rows: u16,
        cols: u16,
        events: Arc<dyn EventSink>,
    ) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        let (shell_bin, shell_args): (String, Vec<String>) = (
            std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()),
            // chcp 65001：与工作台终端同一 UTF-8 方案（见 commands/shell.rs
            // utf8_console_args），防中文机器 GBK 代码页下运行输出乱码。
            // `&` 连接不影响最终退出码（取最后一条命令的）。
            vec!["/c".into(), format!("chcp 65001 >nul & {}", command)],
        );
        #[cfg(not(target_os = "windows"))]
        let (shell_bin, shell_args): (String, Vec<String>) =
            ("/bin/sh".into(), vec!["-c".into(), command.into()]);

        let mut cmd = CommandBuilder::new(&shell_bin);
        cmd.args(&shell_args);
        cmd.cwd(cwd);

        for (k, v) in env {
            cmd.env(k, v);
        }
        if !env.contains_key("PATH") {
            if let Some(jh) = env.get("JAVA_HOME").filter(|s| !s.is_empty()) {
                let sep = if cfg!(windows) { ";" } else { ":" };
                let cur_path = std::env::var("PATH").unwrap_or_default();
                let new_path = prepend_java_bin_to_path(jh, &cur_path, sep);
                cmd.env("PATH", new_path);
            }
        }

        self.launch(LaunchParams {
            session_id,
            cmd,
            label: command,
            size: PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            },
            events,
            payload_kind: ExitPayload::Run,
            startup_dir: None,
        })
    }

    /// Resize the PTY for a specific session. 会话尚未建立时记下这次尺寸，`launch` 会补用。
    pub fn resize(&self, session_id: &str, rows: u16, cols: u16) -> Result<(), String> {
        if rows == 0 || cols == 0 {
            return Ok(());
        }
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        match sessions.get(session_id) {
            Some(session) => session
                .master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| format!("Resize failed: {}", e)),
            None => {
                drop(sessions);
                self.pending_sizes.record(session_id, rows, cols);
                Ok(())
            }
        }
    }

    /// Write to the PTY for a specific session (non-blocking).
    pub fn write(&self, session_id: &str, data: &str) -> Result<(), String> {
        let tx = {
            let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            match sessions.get(session_id) {
                Some(session) => session.writer_tx.clone(),
                None => return Ok(()), // session already gone — ignore silently
            }
        };
        let _ = tx.try_send(data.to_string());
        Ok(())
    }

    /// Confirmed command insertion reports a closed terminal or full input queue.
    pub(crate) fn write_checked(&self, session_id: &str, data: String) -> Result<(), String> {
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        let session = sessions.get(session_id).ok_or("终端已关闭")?;
        session.writer_tx.try_send(data).map_err(|error| match error {
            mpsc::TrySendError::Full(_) => "终端输入队列已满，请稍后重试".into(),
            mpsc::TrySendError::Disconnected(_) => "终端已关闭".into(),
        })
    }

    /// Kill a specific session's PTY.
    pub fn kill_session(&self, session_id: &str) {
        self.kill_session_inner(session_id, false);
        self.pending_sizes.forget(session_id);
    }

    fn kill_session_inner(&self, session_id: &str, replacing: bool) {
        let session = {
            let mut sessions = match self.sessions.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            let session = sessions.remove(session_id);
            if let Some(session) = &session {
                session.replaced.store(replacing, Ordering::Relaxed);
            }
            session
        };
        if let Some(session) = session {
            if let Ok(mut killer) = session.killer.lock() {
                let _ = killer.kill();
            }
        }
    }

    /// Drain accumulated PTY output for a session.
    /// Returns the buffered data and clears the buffer.
    pub fn poll_output(&self, session_id: &str) -> Result<String, String> {
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(session) = sessions.get(session_id) {
            let mut output = session.output_buffer.lock().map_err(|e| e.to_string())?;
            let data = std::mem::take(&mut *output);
            Ok(data)
        } else {
            let buffer = self.exited_output.lock().map_err(|e| e.to_string())?.remove(session_id);
            match buffer {
                Some(buffer) => Ok(std::mem::take(&mut *buffer.lock().map_err(|e| e.to_string())?)),
                None => Ok(String::new()),
            }
        }
    }
}

/// openpty + spawn 子进程，返回组装好的句柄集。失败返回带 `label` 的报错。
fn open_pty(cmd: CommandBuilder, size: PtySize, label: &str) -> Result<OpenedPty, String> {
    let pty_system = native_pty_system();
    let pty_pair = pty_system
        .openpty(size)
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let child = pty_pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn {}: {}", label, e))?;
    drop(pty_pair.slave);

    let killer = Arc::new(Mutex::new(child.clone_killer()));
    let master = pty_pair.master;
    let writer = master
        .take_writer()
        .map_err(|e| format!("Failed to take writer: {}", e))?;
    let reader = master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone reader: {}", e))?;
    let output_buffer = Arc::new(Mutex::new(String::new()));
    Ok(OpenedPty {
        master,
        writer,
        reader,
        child,
        killer,
        output_buffer,
    })
}

/// Reader 线程——把 PTY 输出追加进共享缓冲，前端经 `poll_pty_output` 轮询。
fn spawn_reader(mut reader: Box<dyn Read + Send>, output_buffer: Arc<Mutex<String>>) {
    thread::spawn(move || {
        let mut buf = [0u8; 65536];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]);
                    if let Ok(mut output) = output_buffer.lock() {
                        output.push_str(&data);
                    }
                }
            }
        }
    });
}

/// Writer thread — owns the PTY writer and drains the bounded queue.
fn spawn_writer(mut writer: Box<dyn Write + Send>, writer_rx: Receiver<String>) {
    thread::spawn(move || {
        while let Ok(data) = writer_rx.recv() {
            if writer.write_all(data.as_bytes()).is_err() || writer.flush().is_err() {
                break;
            }
        }
    });
}

/// Waiter thread — blocking `wait()` for instant, reliable exit detection.
/// 退出后从注册表移除会话，并 emit `pty-exit`（Plain 或 Run 载荷）。
fn spawn_waiter(job: WaiterJob) {
    thread::spawn(move || {
        let WaiterJob {
            mut child,
            sessions,
            sid,
            events,
            payload_kind,
            startup_dir,
            replaced,
            output_buffer,
            exited_output,
        } = job;
        let success = child.wait().ok().map(|s| s.success()).unwrap_or(false);
        drop(startup_dir);

        if let Ok(mut map) = sessions.lock() {
            if replaced.load(Ordering::Relaxed)
                || map.get(&sid).is_some_and(|session| !Arc::ptr_eq(&session.replaced, &replaced))
            {
                return;
            }
            map.remove(&sid);
            if matches!(payload_kind, ExitPayload::Run) {
                if let Ok(mut exited) = exited_output.lock() {
                    if exited.len() >= 32 {
                        if let Some(key) = exited.keys().next().cloned() {
                            exited.remove(&key);
                        }
                    }
                    exited.insert(sid.clone(), output_buffer);
                }
            }
        }
        let payload = match payload_kind {
            ExitPayload::Plain => serde_json::json!({ "session_id": &sid }).to_string(),
            ExitPayload::Run => {
                serde_json::json!({ "session_id": &sid, "success": success }).to_string()
            }
        };
        // 载荷沿用桌面既有形态：JSON **字符串**（前端按字符串 parse）。
        events.emit("pty-exit", serde_json::Value::String(payload));
    });
}

/// 把 `<java_home>/bin` 前置到现有 `PATH`，使子进程解析 `java`/`mvn` 等命令时
/// 优先命中该 JDK 的可执行文件。纯函数（无 IO），便于单测。
/// `sep` 是平台路径分隔符：Windows `;`、Unix `:`。
pub fn prepend_java_bin_to_path(java_home: &str, cur_path: &str, sep: &str) -> String {
    let bin = PathBuf::from(java_home).join("bin");
    match cur_path.is_empty() {
        false => format!("{}{}{}", bin.display(), sep, cur_path),
        true => bin.display().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepend_java_bin_to_path_windows_sep() {
        // 用 PathBuf 计算期望值，使断言与平台实际分隔符一致（Windows `\`）
        let bin = PathBuf::from("C:\\jdks\\jdk-21").join("bin");
        let expected = format!("{};{}", bin.display(), "C:\\Windows;C:\\other");
        assert_eq!(
            prepend_java_bin_to_path("C:\\jdks\\jdk-21", "C:\\Windows;C:\\other", ";"),
            expected
        );
    }

    #[test]
    fn prepend_java_bin_to_path_unix_sep() {
        let bin = PathBuf::from("/jdks/jdk-21").join("bin");
        let expected = format!("{}:{}", bin.display(), "/usr/bin:/bin");
        assert_eq!(
            prepend_java_bin_to_path("/jdks/jdk-21", "/usr/bin:/bin", ":"),
            expected
        );
    }

    #[test]
    fn prepend_java_bin_to_path_empty_current() {
        // 空现有 PATH 时不能留尾随分隔符
        let bin = PathBuf::from("/jdks/jdk-8").join("bin");
        assert_eq!(
            prepend_java_bin_to_path("/jdks/jdk-8", "", ":"),
            bin.display().to_string()
        );
    }

    #[test]
    fn resize_before_spawn_is_remembered_for_launch() {
        let mgr = ShellManager::new();
        mgr.resize("early-resize", 33, 120).unwrap();
        assert_eq!(mgr.pending_sizes.take("early-resize"), Some((33, 120)));
        assert_eq!(mgr.pending_sizes.take("early-resize"), None);

        mgr.resize("early-resize", 0, 120).unwrap();
        mgr.resize("early-resize", 33, 0).unwrap();
        assert_eq!(mgr.pending_sizes.take("early-resize"), None);
    }

    #[test]
    fn kill_session_forgets_pending_size() {
        let mgr = ShellManager::new();
        mgr.resize("closed", 33, 120).unwrap();
        mgr.kill_session("closed");
        assert_eq!(mgr.pending_sizes.take("closed"), None);
    }
}
