//! 项目任务配置的 agent 工具桥（`tasks_query` 事件 → `tasks_result` 命令）。
//!
//! 形制同子会话查询（`subsession.rs`）：sidecar 只出工具面（`extensions/tasksMcp.ts`），
//! 工具 emit 一条带 request_id 的 `tasks_query` → 这里拦截执行 → 经 stdin 回
//! `tasks_result` → sidecar 按 id 结算。
//!
//! 五类 op 分两个归属（见 [`TaskOp::answered_by_host`]）：
//! - `list` / `update`：配置落在 Host 文件，Host 直接答（不需要桌面窗口）；
//! - `run` / `stop` / `status`：运行状态与运行终端缓冲区都在桌面窗口里，由桌面路由转给
//!   一扇窗口执行（`src-tauri/src/runtime/tasks_agent.rs`），这里只识别、不执行。
//!
//! 配置读写复用 `commands::run_configs`（同一份文件）；只允许操作该会话所在工作区的
//! 配置，不允许改 cwd / 名称 / 环境变量值（agent 改的是启动方式，不是密钥）。

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::process::ChildStdin;
use tokio::sync::Mutex as TokioMutex;

use crate::commands::run_configs::{
    load_configs, save_configs, valid_command, valid_key, RunConfig,
};

/// 项目任务工具的一次查询操作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskOp {
    List,
    Update,
    Run,
    Stop,
    Status,
}

impl TaskOp {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "list" => Some(Self::List),
            "update" => Some(Self::Update),
            "run" => Some(Self::Run),
            "stop" => Some(Self::Stop),
            "status" => Some(Self::Status),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::List => "list",
            Self::Update => "update",
            Self::Run => "run",
            Self::Stop => "stop",
            Self::Status => "status",
        }
    }

    /// 配置读写归 Host（无桌面窗口也能答）。
    pub fn answered_by_host(self) -> bool {
        matches!(self, Self::List | Self::Update)
    }

    /// 运行 / 停止 / 状态归桌面窗口（`useRunProcess` 状态与 xterm 缓冲区是窗口里的）。
    pub fn answered_by_gui(self) -> bool {
        !self.answered_by_host()
    }
}

/// sidecar 发来的项目任务查询（`tasks_query` 事件）。
#[derive(Debug, Clone)]
pub struct Query {
    pub request_id: String,
    pub op: TaskOp,
    /// 发起查询的会话（SessionManager 注入）；桌面窗口用它找会话工作区的 wsKey。
    pub session_id: Option<String>,
    /// 会话的工作目录（即任务所属工作区根）；sidecar 按会话 cwd 填入，不来自模型参数。
    pub workspace: String,
    pub args: Value,
}

pub fn parse_query(event: &Value) -> Option<Query> {
    if event.get("type").and_then(Value::as_str) != Some("tasks_query") {
        return None;
    }
    let text = |key: &str| {
        event
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    Some(Query {
        request_id: text("request_id")?,
        op: TaskOp::parse(&text("op")?)?,
        session_id: text("session_id"),
        workspace: text("workspace")?,
        args: event.get("args").cloned().unwrap_or(Value::Null),
    })
}

/// 执行一条 Host 查询并把结果写回 sidecar stdin（`tasks_result` 命令）。
pub async fn handle(query: Query, stdin: Arc<TokioMutex<ChildStdin>>) {
    let request_id = query.request_id.clone();
    let result = tokio::task::spawn_blocking(move || execute(query))
        .await
        .unwrap_or_else(|error| Err(format!("项目任务查询执行失败：{error}")));
    reply(&stdin, &request_id, result).await;
}

/// 把一条查询结果写回 sidecar stdin（`tasks_result` 命令）。桌面路由回错误时也用它。
pub async fn reply(
    stdin: &Arc<TokioMutex<ChildStdin>>,
    request_id: &str,
    result: Result<Value, String>,
) {
    let payload = match result {
        Ok(data) => json!({ "cmd": "tasks_result", "request_id": request_id, "ok": true, "data": data }),
        Err(error) => json!({ "cmd": "tasks_result", "request_id": request_id, "ok": false, "error": error }),
    };
    if let Ok(mut line) = serde_json::to_string(&payload) {
        line.push('\n');
        let mut guard = stdin.lock().await;
        let _ = guard.write_all(line.as_bytes()).await;
    }
}

fn execute(query: Query) -> Result<Value, String> {
    let workspace = query.workspace.trim();
    if workspace.is_empty() || !std::path::Path::new(workspace).is_dir() {
        return Err("会话的工作目录不存在，找不到对应的项目任务配置".into());
    }
    match query.op {
        TaskOp::List => {
            let configs = load_configs(workspace)?;
            Ok(json!({ "configs": configs.iter().map(config_summary).collect::<Vec<_>>() }))
        }
        TaskOp::Update => {
            let mut configs = load_configs(workspace)?;
            let index = apply_update(&mut configs, &query.args)?;
            save_configs(workspace, &configs)?;
            Ok(json!({ "config": config_summary(&configs[index]) }))
        }
        other => Err(format!("{} 由桌面窗口执行，Host 不处理", other.as_str())),
    }
}

/// 给模型看的摘要：只列环境变量的**名字**，值（可能是密钥）不进对话。
fn config_summary(config: &RunConfig) -> Value {
    json!({
        "id": config.id,
        "name": config.name,
        "cwd": config.cwd,
        "command": config.command,
        "packageCommand": config.tasks.package_command,
        "cleanCommand": config.tasks.clean_command,
        "envFile": config.tasks.env_file,
        "requiredEnv": config.tasks.required_env,
        "envKeys": config.env.keys().cloned().collect::<Vec<_>>(),
    })
}

/// 把一次 update 补丁应用到配置表上，返回被改的配置下标。
/// 先校验、再落到克隆体上——任一项校验失败都不留下半改的配置。
fn apply_update(configs: &mut [RunConfig], args: &Value) -> Result<usize, String> {
    let id = args
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or("project_task_update 需要 id（先用 project_task_list 查看）")?;
    let index = configs
        .iter()
        .position(|config| config.id == id)
        .ok_or_else(|| format!("当前工作区没有 id 为 {id} 的项目任务"))?;
    let mut updated = configs[index].clone();
    let mut changed = false;

    if let Some(command) = string_field(args, "command")? {
        if !valid_command(&command) {
            return Err("运行命令不能为空，且必须是单行（≤ 8192 字符）".into());
        }
        updated.command = command;
        changed = true;
    }
    if let Some(command) = string_field(args, "packageCommand")? {
        if !command.is_empty() && !valid_command(&command) {
            return Err("打包命令必须是单行（≤ 8192 字符），或用空字符串清除".into());
        }
        updated.tasks.package_command = command;
        changed = true;
    }
    if let Some(command) = string_field(args, "cleanCommand")? {
        if !command.is_empty() && !valid_command(&command) {
            return Err("清理命令必须是单行（≤ 8192 字符），或用空字符串清除".into());
        }
        updated.tasks.clean_command = command;
        changed = true;
    }
    if let Some(env_file) = string_field(args, "envFile")? {
        validate_env_file(&env_file)?;
        updated.tasks.env_file = env_file;
        changed = true;
    }
    if let Some(value) = args.get("requiredEnv").filter(|value| !value.is_null()) {
        updated.tasks.required_env = parse_required_env(value)?;
        changed = true;
    }
    if !changed {
        return Err(
            "没有给出要修改的字段（command / packageCommand / cleanCommand / envFile / requiredEnv）"
                .into(),
        );
    }
    configs[index] = updated;
    Ok(index)
}

fn string_field(args: &Value, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(format!("{key} 必须是字符串")),
    }
}

fn parse_required_env(value: &Value) -> Result<Vec<String>, String> {
    let list = value.as_array().ok_or("requiredEnv 必须是环境变量名数组")?;
    let mut required: Vec<String> = Vec::new();
    for item in list {
        let key = item.as_str().ok_or("requiredEnv 必须是环境变量名数组")?.trim();
        if !valid_key(key) {
            return Err(format!("必填环境变量名无效：{key}"));
        }
        if !required.iter().any(|existing| existing == key) {
            required.push(key.to_owned());
        }
    }
    Ok(required)
}

/// 环境文件只允许工作目录内的相对路径（空串 = 清除）。
fn validate_env_file(value: &str) -> Result<(), String> {
    if value.chars().any(char::is_control) || value.len() > 512 {
        return Err("环境文件路径无效".into());
    }
    if value.is_empty() {
        return Ok(());
    }
    let path = std::path::Path::new(value);
    let escapes = path.is_absolute()
        || path.components().any(|part| {
            matches!(
                part,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        });
    if escapes {
        return Err("环境文件必须是任务工作目录内的相对路径".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(id: &str, command: &str) -> RunConfig {
        RunConfig {
            id: id.into(),
            name: "svc".into(),
            cwd: "/ws/svc".into(),
            command: command.into(),
            env: std::collections::BTreeMap::from([("APP_KEY".into(), "secret".into())]),
            tasks: Default::default(),
        }
    }

    #[test]
    fn ops_split_between_host_and_gui() {
        let host: Vec<_> = ["list", "update"]
            .iter()
            .map(|op| TaskOp::parse(op).unwrap())
            .collect();
        assert!(host.iter().all(|op| op.answered_by_host()));
        let gui: Vec<_> = ["run", "stop", "status"]
            .iter()
            .map(|op| TaskOp::parse(op).unwrap())
            .collect();
        assert!(gui.iter().all(|op| op.answered_by_gui()));
        assert!(TaskOp::parse("nope").is_none());
    }

    #[test]
    fn parse_query_reads_all_known_ops_and_requires_workspace() {
        let event = json!({
            "type": "tasks_query", "session_id": "s1", "request_id": "r1",
            "op": "update", "workspace": "/ws", "args": { "id": "rc_1" }
        });
        let query = parse_query(&event).unwrap();
        assert_eq!(query.request_id, "r1");
        assert_eq!(query.op, TaskOp::Update);
        assert_eq!(query.session_id.as_deref(), Some("s1"));
        assert_eq!(query.workspace, "/ws");
        assert_eq!(query.args["id"], "rc_1");
        let run = parse_query(&json!({
            "type": "tasks_query", "request_id": "r2", "op": "run", "workspace": "/ws"
        }))
        .unwrap();
        assert!(run.op.answered_by_gui());
        assert!(parse_query(&json!({"type": "subsession_query"})).is_none());
        assert!(parse_query(&json!({"type": "tasks_query", "request_id": "r", "op": "list"})).is_none());
        assert!(parse_query(&json!({
            "type": "tasks_query", "request_id": "r", "op": "bogus", "workspace": "/ws"
        }))
        .is_none());
    }

    #[test]
    fn update_patches_fields_and_rejects_bad_values() {
        let mut configs = vec![config("rc_1", "mvn spring-boot:run")];
        let index = apply_update(
            &mut configs,
            &json!({
                "id": "rc_1",
                "command": "java -jar target/app.jar",
                "packageCommand": "",
                "envFile": ".env.local",
                "requiredEnv": ["DB_URL", "DB_URL"]
            }),
        )
        .unwrap();
        assert_eq!(index, 0);
        let updated = &configs[0];
        assert_eq!(updated.command, "java -jar target/app.jar");
        assert_eq!(updated.tasks.package_command, "");
        assert_eq!(updated.tasks.env_file, ".env.local");
        assert_eq!(updated.tasks.required_env, vec!["DB_URL"]);

        assert!(apply_update(&mut configs, &json!({"id": "nope", "command": "x"})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "command": ""})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "command": "a\nb"})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "envFile": "/etc/passwd"})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "envFile": "../.env"})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "requiredEnv": ["BAD KEY"]})).is_err());
        assert!(apply_update(&mut configs, &json!({"id": "rc_1"})).is_err());
        // 校验失败不留下半改的配置
        assert!(apply_update(&mut configs, &json!({"id": "rc_1", "command": "next", "envFile": "/abs"})).is_err());
        assert_eq!(configs[0].command, "java -jar target/app.jar");
    }

    #[test]
    fn config_summary_hides_env_values() {
        let summary = config_summary(&config("rc_1", "run"));
        assert_eq!(summary["envKeys"], json!(["APP_KEY"]));
        assert!(summary.get("env").is_none());
        assert!(!summary.to_string().contains("secret"));
    }
}
