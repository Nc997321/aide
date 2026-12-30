//! sidecar stdout 泵：心跳看门狗 + 事件分发 + LSP / 浏览器桥拦截。
//!
//! 从 `spawn_runtime` 抽出。一个 Host 一个 sidecar 进程，一条泵（WSL / SSH 工作区的会话跑在
//! 那台 Host 自己的泵里，见 docs/host-model.md）。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout};
use tokio::sync::Mutex as TokioMutex;

use super::emit_runtime_dead;
use crate::Core;

pub struct Pump {
    pub core: Arc<Core>,
    pub stdout: ChildStdout,
    pub stderr: ChildStderr,
    /// 桥查询的回写通道（与命令写入同一个 stdin）。
    pub stdin: Arc<TokioMutex<ChildStdin>>,
    pub child: Arc<TokioMutex<Child>>,
    pub killed: Arc<AtomicBool>,
}

/// 账号级供应商用量的自动刷新节流（秒）。与 sidecar 的 RateLimitReporter 15s 节流
/// 同理，但这里是 HTTP 查外部接口，放宽到 60s；设置页主动点「查看用量」不受此限。
const USAGE_REFRESH_SECS: u64 = 60;
static LAST_USAGE_REFRESH: AtomicU64 = AtomicU64::new(0);

/// 借事件泵的活跃度做 tick：有会话在跑才刷，60s 全局节流（多泵共享一个 CAS），
/// 查询和广播都 spawn 出去，绝不堵 sidecar stdout 的事件循环。
fn maybe_refresh_provider_usage(core: &Arc<Core>) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = LAST_USAGE_REFRESH.load(Ordering::Relaxed);
    if now.saturating_sub(last) < USAGE_REFRESH_SECS {
        return;
    }
    if LAST_USAGE_REFRESH
        .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let core = Arc::clone(core);
    tokio::spawn(async move {
        let query_core = Arc::clone(&core);
        let result: Result<Option<crate::provider::usage::ProviderUsage>, String> =
            tokio::task::spawn_blocking(move || {
                let cfg = query_core
                    .settings
                    .resolve_active_runtime_provider()
                    .map_err(|e| e.to_string())?;
                if !crate::provider::usage::supports(cfg.kind) {
                    return Ok(None); // Anthropic 订阅用量由 sidecar 自己广播，不在这里查
                }
                Ok(Some(crate::provider::usage::fetch_usage(cfg.kind, &cfg)?))
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        if let Ok(Some(usage)) = result {
            core.emit(
                "chat-event",
                crate::provider::usage::to_chat_event(&usage),
            );
        }
    });
}

pub fn start(p: Pump) {
    let Pump {
        core,
        stdout,
        stderr,
        stdin: stdin_for_agent,
        child: child_for_kill,
        killed: killed_clone,
    } = p;
    // stderr 尾部缓冲
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let tail_for_reader = Arc::clone(&stderr_tail);
    let tail_for_stderr = Arc::clone(&stderr_tail);

    tokio::spawn(async move {
        let stderr_tail = tail_for_reader;
        const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(15);
        let mut reader = BufReader::new(stdout).lines();
        let reason: &str = loop {
            match tokio::time::timeout(HEARTBEAT_TIMEOUT, reader.next_line()).await {
                Ok(Ok(Some(line))) => {
                    let Ok(mut event) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if core.runtime.receive_terminal_suggestion(&event) {
                        continue;
                    }
                    // agent LSP 查询：Rust ↔ Runtime 的内部 request/response，**不转发 Vue**。
                    // LspManager 就在本进程，直接就地派发。执行体在 `runtime/lsp_agent.rs`——这里只做
                    // 「拦截 + 派发」，业务不内联（同 browser 的理由：本文件有 1000 行拆分线）。
                    if let Some(req) = crate::lsp::agent_bridge::parse_lsp_query(&event) {
                        let core2 = core.clone();
                        let stdin2 = stdin_for_agent.clone();
                        tokio::spawn(async move {
                            super::lsp_agent::handle(core2, stdin2, req).await;
                        });
                        continue;
                    }
                    // 子会话请求（派发 / 追加指令 / 列子会话）：Host 就地执行（建会话要走发送管线），
                    // 结果经 stdin 回 `subsession_result`，**不转发 Vue**。见 subsession.rs。
                    if let Some(q) = crate::subsession::parse_query(&event) {
                        let svc = Arc::clone(&core.subsessions);
                        tokio::spawn(svc.handle(core.clone(), stdin_for_agent.clone(), q));
                        continue;
                    }
                    // 项目任务配置的 agent 工具查询：配置读写（list/update）Host 就地执行，结果经
                    // stdin 回 `tasks_result`，**不转发 Vue**；运行/停止/状态（run/stop/status）留给
                    // 桌面路由（本机 hooks / 远程 Host 的 chat-event 拦截）。见 tasks_agent.rs。
                    if let Some(q) = crate::tasks_agent::parse_query(&event) {
                        if q.op.answered_by_host() {
                            tokio::spawn(crate::tasks_agent::handle(q, stdin_for_agent.clone()));
                            continue;
                        }
                    }
                    // 宿主认领的工具查询（内嵌浏览器——GUI 能力，见 ports::AgentHooks）：
                    // Rust ↔ Runtime 的内部 request/response，**不转发 Vue**。
                    if let Some(hooks) = core.runtime.hooks() {
                        if hooks.intercept(&event, &stdin_for_agent) {
                            continue;
                        }
                    }
                    // 心跳只喂看门狗，不转发前端
                    if event.get("type").and_then(|t| t.as_str()) == Some("heartbeat") {
                        continue;
                    }
                    // session_init 事件：SDK 的 session_id 是真实会话 ID，
                    // _routing_id 是 SessionManager 的路由键（临时 key）。
                    // 还原旧行为：session_id = 路由键（前端路由），sdk_session_id = 真 ID。
                    if let Some(obj) = event.as_object_mut() {
                        if obj.get("type").and_then(|t| t.as_str()) == Some("session_init") {
                            if let (Some(id), Some(profile)) = (
                                obj.get("session_id").and_then(|v| v.as_str()),
                                obj.get("session_profile").and_then(|v| v.as_str()),
                            ) {
                                if matches!(profile, "chat" | "assistant") {
                                    let id = id.to_string();
                                    let profile = profile.to_string();
                                    let saved = tokio::task::spawn_blocking(move || {
                                        crate::commands::session::write_session_meta_blocking(&id,
                                            &crate::commands::session::SessionMetaPatch {
                                                session_profile: crate::commands::session::MetaField::Set { value: profile },
                                                ..Default::default()
                                            })
                                    }).await;
                                    if !matches!(saved, Ok(Ok(()))) {
                                        tracing::error!(?saved, "session profile persistence failed");
                                    }
                                }
                            }
                            if let Some(sdk_sid) = obj.get("session_id").cloned() {
                                obj.insert("sdk_session_id".to_string(), sdk_sid);
                            }
                            if let Some(routing_id) = obj.get("_routing_id").cloned() {
                                obj.insert("session_id".to_string(), routing_id);
                            }
                        }
                    }
                    // 模型名册：sidecar 在 spawn 坐实时随 models_available 带回 SDK 原始清单
                    // （sdk_roster）。官方会话的那份记下来，并把算好的别名标签挂回事件——
                    // 前端当场给「新会话」的静态别名下拉贴版本，不必等下次拉供应商列表。
                    adopt_model_roster(&core, &mut event);
                    // 旁路观察（诊断黑匣子计量与留痕）：GUI 宿主的事，经钩子。
                    if let Some(hooks) = core.runtime.hooks() {
                        hooks.observe(&event, line.len());
                    }
                    // 自动化运行终态观测：非活跃会话/非终态事件立即返回，
                    // 终态落盘在内部 spawn 出去做，不堵事件泵。
                    core.automation.observe_chat_event(&event);
                    // 子会话运行态（谁在跑 / 在等批准）与回报投递：判定只做内存操作，投递 spawn 出去。
                    core.subsessions.observe(&core, &event);
                    // 后台任务注册表：远程快照源（list_bg_tasks RPC）。桌面常驻
                    // 在线、是唯一看全 bg_task_* 流的一端；手机打开会话/重连时
                    // 对账离线期间错过的任务。进程级死亡兜底见 emit_runtime_dead。
                    core.runtime.bg_tasks.feed(&event);
                    core.runtime.pending_permissions.feed(&event);
                    // 会话存活表：session_init 登记 / session_dead、session_slept（子会话空闲休眠）移除。远程端
                    // 判断「跟随全局还是锁定会话供应商」的唯一权威来源（前端的
                    // useSessionState 在 Rust 侧拿不到）。
                    {
                        let mgr = &core.runtime;
                        let ety = event.get("type").and_then(|t| t.as_str()).unwrap_or("");
                        if ety == "session_init" || ety == "session_dead" || ety == "session_slept" {
                            if let Some(sid) = event.get("session_id").and_then(|s| s.as_str())
                            {
                                if ety == "session_init" {
                                    mgr.mark_session_alive(sid);
                                } else {
                                    mgr.mark_session_dead(sid);
                                }
                            }
                        }
                    }
                    // 账号级用量刷新（内部 60s 节流 + spawn，不阻塞本循环）。
                    maybe_refresh_provider_usage(&core);
                    core.emit("chat-event", event);
                }
                Ok(Ok(None)) | Ok(Err(_)) => break "exit",
                Err(_) => break "heartbeat_timeout",
            }
        };

        // 先交还句柄、再上报：前端收到 runtime_dead 后用户重发的那条必须看到「没在跑」，
        // 才会重新拉起，而不是写进这条已经没人读的管道。
        core.runtime.release_exited(&stdin_for_agent);
        let report = |core: &Core| emit_runtime_dead(core, &stderr_tail, reason);
        if reason == "heartbeat_timeout" {
            report(&core);
            killed_clone.store(true, Ordering::Relaxed);
            let mut c = child_for_kill.lock().await;
            let _ = c.start_kill();
        } else if !killed_clone.load(Ordering::Relaxed) {
            report(&core);
        }
    });

    // stderr 只进日志与尾部缓冲
    let tail_writer = tail_for_stderr;
    tokio::spawn(async move {
        let mut reader = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            if line.is_empty() {
                continue;
            }
            eprintln!("[runtime stderr] {}", line);
            let mut buf = tail_writer.lock().unwrap();
            if buf.len() >= 8 {
                buf.pop_front();
            }
            buf.push_back(line);
        }
    });
}

/// `models_available.sdk_roster` → 名册缓存 + `catalog_labels`。`sdk_roster` 是给宿主的，
/// 不往前端送（恒摘掉）；非官方会话的清单不采纳，也不挂标签。
fn adopt_model_roster(core: &Core, event: &mut serde_json::Value) {
    use crate::provider::roster_cache;
    let Some(obj) = event.as_object_mut() else { return };
    if obj.get("type").and_then(|t| t.as_str()) != Some("models_available") {
        return;
    }
    let Some(roster) = obj.remove("sdk_roster") else { return };
    let sid = obj.get("session_id").and_then(|s| s.as_str()).unwrap_or("");
    if !core.runtime.is_catalog_session(sid) {
        return;
    }
    if roster_cache::remember(roster_cache::rows_from_event(&roster)) {
        tokio::task::spawn_blocking(roster_cache::persist);
    }
    obj.insert(
        "catalog_labels".to_string(),
        serde_json::json!(roster_cache::system_default_labels()),
    );
}
