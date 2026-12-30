//! aide-core agent runtime 的 GUI 侧钩子（`aide_core::runtime::ports::AgentHooks`）：
//! 内嵌浏览器 / 电脑操作的 agent 工具查询、冻结诊断黑匣子——都是桌面进程的东西。

use std::sync::Arc;

use aide_core::runtime::ports::{AgentHooks, AgentStdin};
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub struct DesktopAgentHooks(pub AppHandle);

impl AgentHooks for DesktopAgentHooks {
    /// 内嵌浏览器查询：执行体在 `runtime/browser_agent.rs`，这里只做「拦截 + 派发」。
    fn intercept(&self, event: &Value, stdin: &AgentStdin) -> bool {
        // 项目任务查询（run/stop/status）：桌面只投给一扇窗口执行，见 `runtime/tasks_agent.rs`。
        if super::tasks_agent::intercept_local(&self.0, event, stdin) {
            return true;
        }
        // 电脑操作查询：执行体在 aide-computer，接线在 `runtime/computer_agent.rs`。
        if super::computer_agent::intercept_local(&self.0, event, stdin) {
            return true;
        }
        let Some(req) = crate::browser::agent_bridge::parse_browser_query(event) else {
            return false;
        };
        let app = self.0.clone();
        let stdin = Arc::clone(stdin);
        tokio::spawn(async move {
            let window = super::browser_agent::local_window(&app);
            super::browser_agent::handle(app, &window, stdin, req).await;
        });
        true
    }

    fn observe(&self, event: &Value, raw_len: usize) {
        // 电脑操作：用户新消息解除「接管暂停」、一轮结束放锁。
        super::computer_agent::observe(&self.0, event);
        let event_type = event.get("type").and_then(|t| t.as_str()).unwrap_or("unknown");
        // 诊断黑匣子：chat-event 出口按秒计量。session_init 的路由键在 _routing_id，其余事件
        // 的 session_id 即路由键。
        if let Some(diag) = self.0.try_state::<crate::diagnostics::DiagnosticsState>() {
            let sid = event
                .get("_routing_id")
                .or_else(|| event.get("session_id"))
                .and_then(|s| s.as_str())
                .unwrap_or("unknown");
            diag.record_chat_event(sid, event_type, raw_len as u64);
        }
        crate::diagnostics::trace::record("emit", event_type, "worker");
    }

    fn runtime_dead(&self, reason: &str) {
        crate::diagnostics::trace::record("runtime", reason, "worker");
    }
}
