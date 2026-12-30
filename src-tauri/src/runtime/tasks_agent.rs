//! 项目任务 agent 工具查询的桌面路由（run / stop / status：需要桌面窗口里的运行终端与状态）。
//!
//! 形制同内嵌浏览器 / 电脑操作查询：sidecar 发 `tasks_query` → 本机 Host 经 runtime 钩子进来、
//! 远程 Host 经 Host 事件进来 → 桌面只投给**一扇**窗口（自定义 Tauri 事件 `tasks-query`，
//! 不广播成 chat-event：避免多窗口重复执行，也不发给手机）→ 窗口执行后用 `agent_tool_result`
//! 把 `tasks_result` 写回该 Host 的 sidecar。配置读写（list / update）由 Host 的
//! `aide_core::tasks_agent` 直接答，不经过这里。

use std::sync::Arc;

use aide_core::runtime::ports::AgentStdin;
use aide_core::tasks_agent::{parse_query, reply, Query};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, EventTarget, Manager};

use crate::remote_workspace::path::HostId;
use crate::remote_workspace::RemoteWorkspaces;

/// 桌面 → 窗口的项目任务查询事件名（窗口作用域，只投给选中的那一扇）。
pub const QUERY_EVENT: &str = "tasks-query";

fn is_tasks_query(event: &Value) -> bool {
    event.get("type").and_then(Value::as_str) == Some("tasks_query")
}

fn request_id_of(event: &Value) -> Option<String> {
    event
        .get("request_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

fn error_payload(request_id: &str, error: impl Into<String>) -> Value {
    json!({ "cmd": "tasks_result", "request_id": request_id, "ok": false, "error": error.into() })
}

/// 窗口要执行的查询载荷（原样带上会话 / 工作区 / 参数）。
fn window_payload(query: &Query) -> Value {
    json!({
        "request_id": query.request_id,
        "session_id": query.session_id,
        "op": query.op.as_str(),
        "workspace": query.workspace,
        "args": query.args,
    })
}

/// 解析并校验一条 GUI 查询；Host 自己处理的 op 到这里说明路由错了。
fn gui_query(event: &Value) -> Result<Query, String> {
    let query =
        parse_query(event).ok_or("项目任务查询格式无效（缺 request_id / op / workspace）")?;
    if !query.op.answered_by_gui() {
        return Err(format!(
            "{} 应由 Host 处理，不该转给桌面窗口",
            query.op.as_str()
        ));
    }
    Ok(query)
}

fn emit_to_window(app: &AppHandle, label: &str, payload: &Value) -> Result<(), String> {
    app.emit_to(EventTarget::webview_window(label), QUERY_EVENT, payload)
        .map_err(|error| format!("项目任务查询投递窗口失败：{error}"))
}

/// 本机 Host：runtime 钩子拦到 `tasks_query` 就路由给本机的一扇窗口，回包由窗口经
/// `agent_tool_result` 写回本 Host 的 sidecar stdin。返回 `true` = 是本桥事件（不透传）。
pub fn intercept_local(app: &AppHandle, event: &Value, stdin: &AgentStdin) -> bool {
    if !is_tasks_query(event) {
        return false;
    }
    let outcome = gui_query(event).and_then(|query| {
        let label = crate::host_window::local_window(app)
            .ok_or("没有可用的 Aide 窗口来执行项目任务操作")?;
        emit_to_window(app, &label, &window_payload(&query))
    });
    if let Err(error) = outcome {
        let Some(request_id) = request_id_of(event) else {
            return true;
        };
        let stdin = Arc::clone(stdin);
        tauri::async_runtime::spawn(async move {
            reply(&stdin, &request_id, Err(error)).await;
        });
    }
    true
}

/// 远程 Host：Host 事件里拦到 `tasks_query` 就路由给连着这台 Host 的一扇窗口；无窗口时经
/// `agent_tool_result` 把错误写回那台 Host 的 sidecar。返回 `true` = 已认领，不转发前端。
pub fn intercept_remote(app: &AppHandle, host: &HostId, event: &Value) -> bool {
    if !is_tasks_query(event) {
        return false;
    }
    let outcome = gui_query(event).and_then(|query| {
        let label = crate::host_window::host_window_of(app, host)
            .ok_or("没有连着这台 Host 的 Aide 窗口来执行项目任务操作")?;
        emit_to_window(app, &label, &window_payload(&query))
    });
    if let Err(error) = outcome {
        let Some(request_id) = request_id_of(event) else {
            return true;
        };
        let app = app.clone();
        let host = host.clone();
        tauri::async_runtime::spawn(async move {
            send_remote_reply(&app, &host, error_payload(&request_id, error)).await;
        });
    }
    true
}

async fn send_remote_reply(app: &AppHandle, host: &HostId, payload: Value) {
    let svc = app.state::<Arc<RemoteWorkspaces>>().inner().clone();
    let sent = async {
        svc.connection(host)
            .await?
            .invoke("agent_tool_result", json!({ "payload": payload }))
            .await
    }
    .await;
    if let Err(error) = sent {
        tracing::warn!(host = %host, "tasks query error reply failed: {error}");
    }
}
