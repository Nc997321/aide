//! aide-host 入口：
//!
//! - `aide-host daemon`：常驻的 Host（aide-core：命令表 + agent runtime + 自动化 + LSP…），监听
//!   用户级套接字，多个客户端来去；进程整体跑在用户登录环境里
//! - `aide-host serve`：桌面一条连接与守护进程之间的桥（没有守护进程就拉起一个），协议见
//!   `protocol.rs`
//! - `aide-host version`：打印版本（桌面据此判断是否需要重装）

mod daemon;
mod dispatch;
mod kit;
mod login;
mod serve;
mod session;

use aide_host::protocol;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// 这份套件的**构建身份**：安装目录名 `<版本>-<内容哈希>`（桌面按 aide-host 与 runtime.js
/// 的内容算出、装进 `~/.aide/host/<身份>/`，见 src/remote_workspace/install.rs）。
///
/// 守护进程新旧只能按它判，不能按 [`VERSION`]：包版本号在两次发版之间不变，开发期每次重构建
/// 都还是 `0.8.0`——按它比，新部署的 `serve` 会把旧守护进程当同版直接接上，新加的 Host 命令
/// 一条都用不上（2026-10-04：语言包命令在 WSL 上「不存在」，就是旧守护进程在答）。
pub fn build_id() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|exe| build_id_from(&exe))
        .unwrap_or_else(|| VERSION.to_string())
}

/// 从可执行文件路径取构建身份：父目录名是套件目录名 `<版本>-<内容哈希>` 才算
/// （开发时 `cargo run` 的 target/debug 不是套件目录，回退版本号）。
///
/// **不能拿本 crate 的 [`VERSION`] 当目录前缀**：目录名里的版本是**桌面应用**版本
/// （见 `remote_workspace/install.rs` 的 `read_kit`），两个 crate 的版本号各走各的
/// （aide-host crate 停在 2.6.0 而应用已是 3.0.1）。按 crate 版本判会识别失败、全员退回
/// 裸版本号 "2.6.0"，新桥把旧守护进程当成"同代"直接接上——升级永远换不掉人
/// （2026-12-29 实锤：3.0.1 桌面接着 WSL 里 2.7.2 的旧守护进程跑，旧目录被清后
/// runtime.js 没了，发消息报 sidecar missing、关标签页停不掉）。
fn build_id_from(exe: &std::path::Path) -> Option<String> {
    let dir = exe.parent()?.file_name()?.to_str()?;
    is_kit_dir_name(dir).then(|| dir.to_string())
}

/// 套件安装目录名：`<x.y.z>-<12 位十六进制内容哈希>`（哈希取 6 字节 sha256）。
pub(crate) fn is_kit_dir_name(name: &str) -> bool {
    let Some((version, hash)) = name.rsplit_once('-') else { return false };
    let version_ok = version.split('.').count() == 3
        && version.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    let hash_ok = hash.len() == 12 && hash.chars().all(|c| c.is_ascii_hexdigit());
    version_ok && hash_ok
}

/// 守护进程的 tracing 落 stderr——`spawn_daemon` 已把 stderr 接到 `daemon.log`。
/// 桌面端自己装了文件 subscriber；守护进程之前没装，aide-core 的 WARN/INFO 全被丢弃。
fn init_daemon_logging() {
    let _ = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();
}

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_default();
    if mode == "daemon" {
        // Host 进程整体用用户登录环境：必须在建 tokio runtime（多线程）之前改进程环境。
        login::apply_login_env();
        init_daemon_logging();
    }
    let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("[aide-host] tokio runtime: {e}");
            std::process::exit(1);
        }
    };
    let code = rt.block_on(async {
        match mode.as_str() {
            "daemon" => daemon::run().await,
            "serve" => serve::run().await,
            "version" | "--version" => {
                println!("{VERSION} protocol={}", protocol::PROTOCOL_VERSION);
                0
            }
            _ => {
                eprintln!("usage: aide-host <daemon|serve|version>");
                2
            }
        }
    });
    std::process::exit(code);
}

#[cfg(test)]
mod build_id_tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn kit_dir_name_is_the_build_id() {
        // 目录名里的版本是桌面应用版本，与本 crate 的 VERSION 无关（常不相等）
        let exe = "/home/u/.aide/host/3.0.1-df962cc9e3f9/aide-host";
        assert_eq!(build_id_from(Path::new(exe)).as_deref(), Some("3.0.1-df962cc9e3f9"));
    }

    #[test]
    fn different_kit_generations_get_different_ids() {
        let old = build_id_from(Path::new("/home/u/.aide/host/2.7.2-dc77a94d5f74/aide-host"));
        let new = build_id_from(Path::new("/home/u/.aide/host/3.0.1-dc77a94d5f74/aide-host"));
        assert!(old.is_some() && new.is_some());
        assert_ne!(old, new);
    }

    #[test]
    fn dev_build_falls_back_to_version() {
        assert_eq!(build_id_from(Path::new("/repo/target/debug/aide-host")), None);
    }

    #[test]
    fn non_kit_dirs_are_rejected() {
        assert!(!is_kit_dir_name("deps"));
        assert!(!is_kit_dir_name("debug"));
        assert!(!is_kit_dir_name("3.0.1"));
        assert!(!is_kit_dir_name("3.0.1-xyz"));
        assert!(!is_kit_dir_name("a.b.c-dc77a94d5f74"));
        assert!(is_kit_dir_name("3.0.1-dc77a94d5f74"));
    }
}
