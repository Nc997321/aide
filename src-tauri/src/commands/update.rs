//! 桌面应用内更新：下载安装包（带进度事件）、SHA-256 校验、退出后静默安装并自动重开。
//!
//! 这是**桌面外壳**自己的能力（更新的是本机这份 Aide 进程，不是 Host 业务），按
//! docs/host-model.md §4.4 留在桌面前门——不进 aide-core 命令表，也不进 Link 暴露目录。
//! 下载走与语言包安装同一条代理探测链（`aide_core::proxy::detect_proxy`）。
//!
//! 交接顺序（与前端 `installUpdate` 配合）：
//!   1. `update_prepare_install` 先拉起一个隐藏助手，等本进程退出后再以
//!      `/S /UPDATE /R` 静默运行安装器（Tauri 的 NSIS 模板在 `.onInstSuccess` 认 `/R`，
//!      装完自动重新打开 Aide）；
//!   2. 前端展示「正在重启 Aide…」遮罩，停留片刻后调 `quit_app`（先收子进程再退出）；
//!   3. 助手看到进程退出 → 运行安装器 → 安装完成后由安装器拉起新版 Aide。

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

const PROGRESS_EVENT: &str = "update-download-progress";
const CHUNK_BYTES: usize = 64 * 1024;
const EMIT_INTERVAL: Duration = Duration::from_millis(100);
const CANCELLED_MESSAGE: &str = "已取消下载";

/// 下载进度（全局广播：`app.emit`，各窗口按窗口作用域监听都能收到）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    /// `downloading` | `verifying`
    phase: &'static str,
    downloaded: u64,
    total: u64,
    bytes_per_sec: u64,
}

struct ActiveDownload {
    id: u64,
    cancel: Arc<AtomicBool>,
}

struct ReadyUpdate {
    path: PathBuf,
}

static ACTIVE: Lazy<Mutex<Option<ActiveDownload>>> = Lazy::new(|| Mutex::new(None));
static READY: Lazy<Mutex<Option<ReadyUpdate>>> = Lazy::new(|| Mutex::new(None));
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn update_dir() -> PathBuf {
    std::env::temp_dir().join("aide-update")
}

// ── 校验（纯函数，单测覆盖）──

/// 只接受 GitHub 的 HTTPS 下载地址，避免前端（或被篡改的 Release 元数据）把下载器指向任意主机。
fn validate_download_url(raw: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| "更新下载地址无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("更新下载地址必须使用 HTTPS".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let allowed = host == "github.com"
        || host.ends_with(".github.com")
        || host == "githubusercontent.com"
        || host.ends_with(".githubusercontent.com");
    if !allowed {
        return Err("更新下载地址不在允许的来源内".to_string());
    }
    Ok(())
}

/// GitHub Release 的 `digest` 是 `sha256:<hex>`；也接受裸 hex。统一成小写 64 位十六进制。
fn normalize_sha256_hex(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let hex = trimmed
        .strip_prefix("sha256:")
        .or_else(|| trimmed.strip_prefix("SHA256:"))
        .unwrap_or(trimmed);
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("安装包校验值无效".to_string());
    }
    Ok(hex.to_ascii_lowercase())
}

/// 安装包文件名只允许裸文件名（无路径分隔符 / 盘符 / 保留字符），且必须是 .exe。
fn safe_file_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() || name.len() > 160 || name.starts_with('.') {
        return Err("安装包文件名无效".to_string());
    }
    if name
        .chars()
        .any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0') || c.is_control())
    {
        return Err("安装包文件名无效".to_string());
    }
    if !name.to_ascii_lowercase().ends_with(".exe") {
        return Err("只支持 .exe 安装包".to_string());
    }
    Ok(name.to_string())
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn download_agent() -> ureq::Agent {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .redirects(10)
        .user_agent(concat!("Aide-Updater/", env!("CARGO_PKG_VERSION")));
    if let Some(proxy_url) = aide_core::proxy::detect_proxy() {
        if let Ok(proxy) = ureq::Proxy::new(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build()
}

fn emit_progress(app: &AppHandle, phase: &'static str, downloaded: u64, total: u64, bytes_per_sec: u64) {
    let _ = app.emit(
        PROGRESS_EVENT,
        UpdateProgress {
            phase,
            downloaded,
            total,
            bytes_per_sec,
        },
    );
}

fn download_blocking(
    app: &AppHandle,
    url: &str,
    expected_sha: &str,
    file_name: &str,
    id: u64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let dir = update_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新临时目录：{e}"))?;
    // 每次尝试一个独立的 .part：取消后立刻重试也不会和上一轮收尾中的文件互相踩。
    let part_path = dir.join(format!("{file_name}.{id}.part"));
    let final_path = dir.join(file_name);
    let _ = fs::remove_file(&part_path);

    let cleanup_part = || {
        let _ = fs::remove_file(&part_path);
    };

    let response = download_agent().get(url).call().map_err(|e| {
        tracing::warn!(url, error = %e, "[update] download request failed");
        match e {
            ureq::Error::Status(404, _) => "下载地址已失效，请稍后重试或前往发布页手动下载".to_string(),
            ureq::Error::Status(code, _) => format!("下载服务器返回错误（HTTP {code}），请稍后重试"),
            ureq::Error::Transport(_) => "无法连接下载服务器，请检查网络后重试".to_string(),
        }
    })?;

    let declared_total = response
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let mut reader = response.into_reader();
    let mut file = File::create(&part_path).map_err(|e| format!("无法写入更新安装包：{e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK_BYTES];
    let mut downloaded: u64 = 0;
    let mut last_tick = Instant::now();
    let mut last_bytes: u64 = 0;

    emit_progress(app, "downloading", 0, declared_total, 0);

    let outcome: Result<(), String> = loop {
        if cancel.load(Ordering::Relaxed) {
            break Err(CANCELLED_MESSAGE.to_string());
        }
        match reader.read(&mut buf) {
            Ok(0) => break Ok(()),
            Ok(n) => {
                if let Err(e) = file.write_all(&buf[..n]) {
                    break Err(format!("写入更新安装包失败：{e}"));
                }
                hasher.update(&buf[..n]);
                downloaded += n as u64;
                if last_tick.elapsed() >= EMIT_INTERVAL {
                    let secs = last_tick.elapsed().as_secs_f64().max(0.001);
                    let speed = ((downloaded - last_bytes) as f64 / secs) as u64;
                    emit_progress(app, "downloading", downloaded, declared_total, speed);
                    last_tick = Instant::now();
                    last_bytes = downloaded;
                }
            }
            Err(e) => break Err(format!("下载中断：{e}")),
        }
    };

    let total = if declared_total > 0 { declared_total } else { downloaded };
    if let Err(message) = outcome {
        drop(file);
        cleanup_part();
        return Err(message);
    }
    if total > 0 && downloaded < total {
        drop(file);
        cleanup_part();
        return Err("下载中断：连接提前结束，请重试".to_string());
    }
    if let Err(e) = file.flush() {
        drop(file);
        cleanup_part();
        return Err(format!("写入更新安装包失败：{e}"));
    }
    drop(file);

    if cancel.load(Ordering::Relaxed) {
        cleanup_part();
        return Err(CANCELLED_MESSAGE.to_string());
    }
    emit_progress(app, "downloading", total, total, 0);
    emit_progress(app, "verifying", total, total, 0);

    // hasher.finalize() 已经是整份文件的 SHA-256 摘要，只做十六进制编码；
    // 再丢进 sha256_hex 会变成「对摘要再哈希」（双哈希），与 GitHub 的 digest 永远对不上。
    let actual = hex_encode(&hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected_sha) {
        cleanup_part();
        tracing::warn!(expected = expected_sha, actual = %actual, "[update] sha256 mismatch");
        return Err("安装包校验失败：文件可能不完整或被篡改，请重试".to_string());
    }
    if cancel.load(Ordering::Relaxed) {
        cleanup_part();
        return Err(CANCELLED_MESSAGE.to_string());
    }

    let _ = fs::remove_file(&final_path);
    fs::rename(&part_path, &final_path).map_err(|e| {
        cleanup_part();
        format!("保存更新安装包失败：{e}")
    })?;
    *lock(&READY) = Some(ReadyUpdate { path: final_path });
    Ok(())
}

/// 下载并校验更新安装包。进度经 `update-download-progress` 广播；成功返回时安装包已校验并
/// 记在后台（`update_prepare_install` 才能使用）。
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    url: String,
    sha256: String,
    file_name: String,
) -> Result<(), String> {
    validate_download_url(&url)?;
    let expected_sha = normalize_sha256_hex(&sha256)?;
    let file_name = safe_file_name(&file_name)?;

    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = lock(&ACTIVE);
        if let Some(current) = active.as_ref() {
            // 上一轮已请求取消、但还卡在某次读上：允许新下载接管（旧线程回来只清自己的 id）。
            if !current.cancel.load(Ordering::Relaxed) {
                return Err("已有更新正在下载，请稍候".to_string());
            }
        }
        *active = Some(ActiveDownload {
            id,
            cancel: cancel.clone(),
        });
        *lock(&READY) = None;
    }

    let app_handle = app.clone();
    let result = match tauri::async_runtime::spawn_blocking(move || {
        download_blocking(&app_handle, &url, &expected_sha, &file_name, id, &cancel)
    })
    .await
    {
        Ok(result) => result,
        Err(e) => Err(format!("下载任务异常中止：{e}")),
    };

    {
        let mut active = lock(&ACTIVE);
        if active.as_ref().map(|a| a.id) == Some(id) {
            *active = None;
        }
    }
    result
}

/// 取消正在进行的下载（下载线程在下一个数据块前退出并删掉未完成文件）。
#[tauri::command]
pub fn update_cancel_download() -> Result<(), String> {
    if let Some(active) = lock(&ACTIVE).as_ref() {
        active.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

fn prepare_install_blocking() -> Result<(), String> {
    let path = lock(&READY)
        .as_ref()
        .map(|ready| ready.path.clone())
        .ok_or_else(|| "没有可安装的更新，请重新下载".to_string())?;
    if !path.is_file() {
        *lock(&READY) = None;
        return Err("安装包已不存在，请重新下载".to_string());
    }
    spawn_install_helper(&path)?;
    *lock(&READY) = None;
    Ok(())
}

/// 退出前准备安装：拉起等待本进程退出后再静默安装的隐藏助手。调用方随后 `quit_app`。
#[tauri::command]
pub async fn update_prepare_install() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(prepare_install_blocking)
        .await
        .map_err(|e| format!("启动安装程序失败：{e}"))?
}

/// PowerShell `-EncodedCommand` 要求 UTF-16LE + base64。
#[cfg_attr(not(windows), allow(dead_code))]
fn encode_powershell_utf16le(script: &str) -> String {
    use base64::Engine as _;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// 拉起隐藏的 PowerShell 助手：等当前 Aide 进程退出 → 静默运行 NSIS 安装器。
///
/// `/S` 静默安装；`/UPDATE` 保留用户数据与快捷方式（Tauri NSIS 模板的更新模式）；
/// `/R` 让安装器在安装成功后自动重新打开 Aide（模板 `.onInstSuccess` 认这个开关）。
/// 助手用 `-EncodedCommand` 传脚本，避免路径里的空格/引号打错；Windows 上必须带
/// `CREATE_NO_WINDOW`（CLAUDE.md 红线），否则每个子进程都会闪控制台窗口。
#[cfg(windows)]
fn spawn_install_helper(installer: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let pid = std::process::id();
    let path = installer.to_string_lossy().replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference='SilentlyContinue'; \
         Wait-Process -Id {pid} -Timeout 120; \
         Start-Process -FilePath '{path}' -ArgumentList '/S','/UPDATE','/R' -WindowStyle Hidden"
    );
    let encoded = encode_powershell_utf16le(&script);

    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-EncodedCommand",
            &encoded,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("无法启动安装程序：{e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn spawn_install_helper(_installer: &Path) -> Result<(), String> {
    Err("当前系统暂不支持应用内安装，请前往发布页手动下载".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_url_only_accepts_github_https() {
        assert!(validate_download_url("https://github.com/Nc997321/aide/releases/download/v2.8.0/Aide.exe").is_ok());
        assert!(validate_download_url("https://objects.githubusercontent.com/x").is_ok());
        assert!(validate_download_url("http://github.com/x").is_err());
        assert!(validate_download_url("https://evilgithub.com/x").is_err());
        assert!(validate_download_url("https://github.com.evil.example/x").is_err());
        assert!(validate_download_url("not a url").is_err());
    }

    #[test]
    fn sha256_hex_normalizes_prefix_and_case() {
        let hex = "A".repeat(64);
        assert_eq!(normalize_sha256_hex(&hex).unwrap(), "a".repeat(64));
        assert_eq!(normalize_sha256_hex(&format!("sha256:{hex}")).unwrap(), "a".repeat(64));
        assert!(normalize_sha256_hex("abc").is_err());
        assert!(normalize_sha256_hex(&"z".repeat(64)).is_err());
    }

    #[test]
    fn file_name_is_a_bare_exe_name() {
        assert_eq!(safe_file_name("Aide_2.8.0_x64-setup.exe").unwrap(), "Aide_2.8.0_x64-setup.exe");
        assert_eq!(safe_file_name("AIDE.EXE").unwrap(), "AIDE.EXE");
        assert!(safe_file_name("../evil.exe").is_err());
        assert!(safe_file_name("a/b.exe").is_err());
        assert!(safe_file_name("a\\b.exe").is_err());
        assert!(safe_file_name("C:a.exe").is_err());
        assert!(safe_file_name(".hidden.exe").is_err());
        assert!(safe_file_name("Aide.msi").is_err());
        assert!(safe_file_name("").is_err());
    }

    #[test]
    fn powershell_script_encodes_as_utf16le_base64() {
        assert_eq!(encode_powershell_utf16le("A"), "QQA=");
    }

    #[test]
    fn streamed_sha256_matches_known_vector() {
        let mut hasher = Sha256::new();
        hasher.update(b"ab");
        hasher.update(b"c");
        assert_eq!(
            hex_encode(&hasher.finalize()),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
