use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::registry::blocking;
use crate::Core;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SuggestArgs {
    shell: String,
    conversation: String,
    turn_id: u64,
    request: String,
    remote_os: Option<String>,
    #[serde(default)]
    history: Vec<HistoryTurn>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryTurn {
    id: u64,
    request: String,
    command: Option<String>,
    submitted_command: Option<String>,
    outcome: HistoryOutcome,
    /// 命令执行完的退出码（仅 submitted 轮）。0 = 成功。
    exit_code: Option<i32>,
    /// 命令输出尾部（已由前端截断、去掉控制序列）。
    output: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum HistoryOutcome {
    Suggested,
    Submitted,
    Rejected,
    NeedsDetails,
}

/// 模型这一轮的产出：下一条命令、完成、或需要用户补充信息。
/// 前端按 `kind` 分派——`command` 进建议卡，`done` 收尾，`needs_details`
/// 显示原话并让循环停住等用户。
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SuggestResult {
    kind: SuggestKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum SuggestKind {
    Command,
    Done,
    NeedsDetails,
}

pub(super) fn validate_command(command: &str) -> Result<&str, String> {
    let command = command.trim_matches(' ');
    if command.is_empty()
        || command.starts_with("```")
        || command.len() > 8192
        || command.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return Err("命令必须是一行可见文本".into());
    }
    Ok(command)
}

pub(super) fn execution_input(command: &str, bracketed_paste: bool) -> Result<String, String> {
    let command = validate_command(command)?;
    Ok(if bracketed_paste {
        format!("\x1b[200~{command}\x1b[201~\r")
    } else {
        format!("{command}\r")
    })
}

pub(super) async fn suggest(core: Arc<Core>, args: SuggestArgs) -> Result<SuggestResult, String> {
    validate_conversation(&args.conversation)?;
    let request = args.request.trim();
    if request.is_empty() || request.chars().count() > 1000 || args.shell.len() > 256 {
        return Err("请输入 1～1000 字的终端指令".into());
    }
    let settings = core.settings.clone();
    let (provider_id, env) = blocking(move || {
        let provider = settings.resolve_active_runtime_provider().map_err(|e| e.to_string())?;
        let env = crate::runtime::env::build_runtime_env_vars(
            &provider,
            &crate::app_settings::public_settings(&settings)?.proxy,
        );
        Ok((provider.id, env))
    })
    .await?;
    crate::runtime::start(&core).await?;
    let mut budget = 32_000usize;
    let mut history: Vec<_> = args.history.iter().rev().take_while(|turn| {
        let bytes = turn.request.len()
            .saturating_add(turn.command.as_ref().map_or(0, String::len))
            .saturating_add(turn.submitted_command.as_ref().map_or(0, String::len))
            .saturating_add(turn.output.as_ref().map_or(0, String::len))
            .saturating_add(96);
        if bytes > budget { return false; }
        budget -= bytes;
        true
    }).collect();
    history.reverse();
    let result = core
        .runtime
        .suggest_terminal_command(json!({
            "cmd": "suggest_terminal_command",
            "conversation": args.conversation,
            "turn_id": args.turn_id,
            "shell": args.shell,
            "os": args.remote_os.as_deref().filter(|os| matches!(*os, "linux" | "macos")).unwrap_or(std::env::consts::OS),
            "request": request,
            "history": history,
            "provider_id": provider_id,
            "env": env,
        }))
        .await?;
    Ok(parse_suggestion(&result))
}

/// 把模型输出解析成三种结果。协议之外的文本（多行说明、拒绝写命令）按
/// `needs_details` 原样显示，而不是让前端报一条无信息的红字。
pub(super) fn parse_suggestion(result: &str) -> SuggestResult {
    let text = normalize_model_text(result);
    if let Some(rest) = take_marker(text, "NO_COMMAND") {
        return SuggestResult {
            kind: SuggestKind::NeedsDetails,
            command: None,
            message: Some(clean_message(rest).unwrap_or_else(|| "需要你补充信息。".into())),
        };
    }
    if let Some(rest) = take_marker(text, "DONE") {
        return SuggestResult {
            kind: SuggestKind::Done,
            command: None,
            message: Some(clean_message(rest).unwrap_or_else(|| "任务完成。".into())),
        };
    }
    match validate_command(text) {
        Ok(command) => SuggestResult {
            kind: SuggestKind::Command,
            command: Some(command.to_owned()),
            message: None,
        },
        Err(_) => SuggestResult {
            kind: SuggestKind::NeedsDetails,
            command: None,
            message: Some(clean_message(text).unwrap_or_else(|| "需要你补充信息。".into())),
        },
    }
}

/// 识破 `DONE:` / `NO_COMMAND:` 前缀；后面的内容可以是空的或冒号/空白开头。
fn take_marker<'a>(text: &'a str, marker: &str) -> Option<&'a str> {
    if !text.get(..marker.len())?.eq_ignore_ascii_case(marker) {
        return None;
    }
    let rest = &text[marker.len()..];
    let boundary = rest.is_empty()
        || rest.starts_with(':')
        || rest.starts_with('：')
        || rest.chars().next().is_some_and(char::is_whitespace);
    boundary.then_some(rest)
}

/// 模型常见的三种包装：整段 Markdown 围栏、行内反引号、伪提示符 `$ `。
/// 只剥最外层，内部内容一概不改。
fn normalize_model_text(text: &str) -> &str {
    let text = strip_outer_fence(text.trim()).trim();
    let text = text.strip_prefix("$ ").unwrap_or(text).trim();
    if text.len() > 2 && text.starts_with('`') && text.ends_with('`') {
        let inner = &text[1..text.len() - 1];
        if !inner.contains('`') {
            return inner.trim();
        }
    }
    text
}

/// 模型偶尔仍会带 Markdown 围栏；只剥外层，不猜内部内容。
fn strip_outer_fence(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("```") else { return text; };
    let rest = ["bash", "sh", "powershell", "pwsh"]
        .iter()
        .find_map(|lang| rest.strip_prefix(lang))
        .unwrap_or(rest)
        .trim_start_matches(['\r', '\n'])
        .trim_end();
    rest.strip_suffix("```").map_or(text, str::trim)
}

const MAX_MESSAGE_CHARS: usize = 1200;

/// 给用户看的说明：保留换行，去掉其余控制字符并截断。
fn clean_message(raw: &str) -> Option<String> {
    let trimmed = raw.trim_matches(|c: char| c == ':' || c == '：' || c.is_whitespace());
    if trimmed.is_empty() {
        return None;
    }
    let cleaned: String = trimmed
        .chars()
        .filter(|c| *c == '\n' || *c == '\t' || !c.is_control())
        .take(MAX_MESSAGE_CHARS)
        .collect();
    let cleaned = cleaned.trim();
    (!cleaned.is_empty()).then(|| cleaned.to_owned())
}

fn validate_conversation(key: &str) -> Result<(), String> {
    if key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("终端会话标识无效".into())
    }
}

#[derive(Deserialize)]
pub(super) struct CloseArgs {
    conversation: String,
}

pub(super) async fn close(core: Arc<Core>, args: CloseArgs) -> Result<(), String> {
    validate_conversation(&args.conversation)?;
    if core.runtime.is_running() {
        core.runtime.send_to_runtime(&json!({
            "cmd": "close_terminal_suggestions",
            "conversation": args.conversation,
        })).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(cmd: &str) -> SuggestResult {
        SuggestResult { kind: SuggestKind::Command, command: Some(cmd.into()), message: None }
    }

    fn message(kind: SuggestKind, text: &str) -> SuggestResult {
        SuggestResult { kind, command: None, message: Some(text.into()) }
    }

    #[test]
    fn submits_one_line_after_paste_finishes() {
        assert_eq!(execution_input("cd ..", false).unwrap(), "cd ..\r");
        assert_eq!(execution_input("cd ..", true).unwrap(), "\x1b[200~cd ..\x1b[201~\r");
        assert!(execution_input("cd ..\rwhoami", true).is_err());
    }

    #[test]
    fn rejects_terminal_control_input() {
        for command in ["ls\n", "ls\r", "ls\x1b[201~", "ls\u{202e}", "   "] {
            assert!(validate_command(command).is_err(), "{command:?}");
        }
    }

    #[test]
    fn parses_command_done_and_needs_details() {
        assert_eq!(parse_suggestion("ls -la"), command("ls -la"));
        assert_eq!(parse_suggestion("done：容器已启动"), message(SuggestKind::Done, "容器已启动"));
        assert_eq!(
            parse_suggestion("NO_COMMAND: 请告诉我用 apt 还是 docker"),
            message(SuggestKind::NeedsDetails, "请告诉我用 apt 还是 docker")
        );
        assert_eq!(parse_suggestion("DONE"), message(SuggestKind::Done, "任务完成。"));
        assert_eq!(parse_suggestion("NO_COMMAND"), message(SuggestKind::NeedsDetails, "需要你补充信息。"));
    }

    #[test]
    fn strips_a_code_fence_and_treats_prose_as_a_message() {
        assert_eq!(parse_suggestion("```bash\nls -la\n```"), command("ls -la"));
        let prose = parse_suggestion("我先说明一下：\n需要 Docker 才能安装");
        assert_eq!(prose.kind, SuggestKind::NeedsDetails);
        assert!(prose.message.unwrap().contains("需要 Docker"));
    }

    #[test]
    fn strips_common_model_wrappers() {
        assert_eq!(parse_suggestion("$ ls -la"), command("ls -la"));
        assert_eq!(parse_suggestion("`ls -la`"), command("ls -la"));
        assert_eq!(parse_suggestion("$ `ls -la`"), command("ls -la"));
    }

    /// 前端按 `kind` 分派（command / done / needs_details）——序列化形状是接口契约。
    #[test]
    fn serializes_the_frontend_contract() {
        assert_eq!(
            serde_json::to_value(parse_suggestion("ls")).unwrap(),
            json!({ "kind": "command", "command": "ls" })
        );
        assert_eq!(
            serde_json::to_value(parse_suggestion("DONE: 好了")).unwrap(),
            json!({ "kind": "done", "message": "好了" })
        );
        assert_eq!(
            serde_json::to_value(parse_suggestion("NO_COMMAND: 用哪个包管理器？")).unwrap(),
            json!({ "kind": "needs_details", "message": "用哪个包管理器？" })
        );
    }
}
