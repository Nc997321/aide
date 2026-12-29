//! 本机「另存为」导出（GUI 侧能力，留在桌面）：内容由前端从 Host 取好，这里只负责
//! 弹原生保存对话框并写本机文件。WSL / SSH 窗口也一样——导出文件永远落在用户眼前
//! 这台机器上（跨 Host 的字节传输由前端经 Host 能力完成）。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

/// 弹「另存为」把一段文本写到本机。取消返回 `Ok(None)`；成功返回保存路径。
#[tauri::command]
pub async fn save_text_file(
    app: AppHandle,
    suggested_name: String,
    content: String,
) -> Result<Option<String>, String> {
    let Some(target) = choose_target(&app, &suggested_name).await? else {
        return Ok(None);
    };
    let saved = target.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || write_text(&target, &content))
        .await
        .map_err(|e| format!("保存文件任务失败：{e}"))??;
    Ok(Some(saved))
}

async fn choose_target(app: &AppHandle, suggested_name: &str) -> Result<Option<PathBuf>, String> {
    let (sender, receiver) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("导出会话")
        .set_file_name(suggested_name)
        .add_filter("Markdown", &["md"])
        .save_file(move |selection| {
            if sender.send(selection).is_err() {
                tracing::debug!("save dialog completed after its request was cancelled");
            }
        });
    let selection = receiver
        .await
        .map_err(|error| format!("保存位置选择器已关闭：{error}"))?;
    selection
        .map(|file| file.into_path())
        .transpose()
        .map_err(|error| format!("无法读取所选保存位置：{error}"))
}

fn write_text(target: &Path, content: &str) -> Result<(), String> {
    fs::write(target, content.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_utf8_text_to_target() {
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("会话.md");
        write_text(&target, "# 标题\n\n正文").expect("write");
        assert_eq!(fs::read_to_string(&target).expect("read"), "# 标题\n\n正文");
    }
}
