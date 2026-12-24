//! 内置应用：随 Host 二进制分发（`include_str!` 编进来），Host 启动时落到管理目录
//! `~/.aide/builtin-apps/<id>/`，之后与普通应用走同一套发现、资源服务与桥。
//!
//! 优先级：用户安装 / 工作区开发态都盖过内置（`store::Roots::app_dirs`）。内置应用视为已同意，
//! 仍可被禁用、仍受桥的权限裁决约束。更新随 Host 版本：每次启动重写（内容没变就不碰）。

use std::fs;
use std::path::Path;

/// 内置应用落在配置目录下的目录名（`apps::roots` 与这里共用）。
pub const DIR: &str = "builtin-apps";

struct BuiltinApp {
    id: &'static str,
    files: &'static [(&'static str, &'static str)],
}

const TASKS_FILES: &[(&str, &str)] = &[
    ("app.json", include_str!("builtin/tasks/app.json")),
    ("ui/index.html", include_str!("builtin/tasks/ui/index.html")),
    ("ui/app.js", include_str!("builtin/tasks/ui/app.js")),
    ("ui/style.css", include_str!("builtin/tasks/ui/style.css")),
    ("ui/icon.svg", include_str!("builtin/tasks/ui/icon.svg")),
];

const BUILTIN: &[BuiltinApp] = &[BuiltinApp { id: "tasks", files: TASKS_FILES }];

/// 把全部内置应用写到 `dir`。文件内容没变就不写（避免每次启动改 revision 让面板白重载）。
pub fn materialize(dir: &Path) -> Result<(), String> {
    for app in BUILTIN {
        let app_dir = dir.join(app.id);
        for (rel, text) in app.files {
            let path = app_dir.join(rel);
            if fs::read_to_string(&path).ok().as_deref() == Some(*text) {
                continue;
            }
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("写入内置应用失败（{}）：{e}", path.display()))?;
            }
            fs::write(&path, text).map_err(|e| format!("写入内置应用失败（{}）：{e}", path.display()))?;
        }
    }
    Ok(())
}

/// Host 启动时调用（`aide_core::host::start`）。失败只留痕、不阻断启动。
pub fn seed() {
    let dir = crate::paths::our_config_dir().join(DIR);
    if let Err(e) = materialize(&dir) {
        tracing::warn!("[apps] 内置应用落盘失败：{e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_builtin_manifest_parses_and_its_entry_is_embedded() {
        for app in BUILTIN {
            let files: std::collections::BTreeMap<&str, &str> = app.files.iter().copied().collect();
            let text = files.get("app.json").unwrap_or_else(|| panic!("{}: 缺 app.json", app.id));
            let manifest = super::super::manifest::parse(text, app.id).unwrap_or_else(|e| panic!("{}: {e}", app.id));
            assert!(files.contains_key(manifest.panel.entry.as_str()), "{}: 入口文件不在静态表里", app.id);
            if let Some(icon) = &manifest.icon {
                assert!(files.contains_key(icon.as_str()), "{}: 图标不在静态表里", app.id);
            }
            for entry in &manifest.entries {
                if let Some(icon) = &entry.icon {
                    assert!(files.contains_key(icon.as_str()), "{}: 入口图标不在静态表里", app.id);
                }
            }
        }
    }

    /// 源码目录里的每个文件都必须在静态表里——漏了的话，开发机上看起来是好的，
    /// 打包后却缺文件。
    #[test]
    fn the_embedded_table_covers_every_source_file() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/apps/builtin/tasks");
        let mut found = Vec::new();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else {
                    let rel = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
                    found.push(rel);
                }
            }
        }
        found.sort();
        let mut embedded: Vec<String> = TASKS_FILES.iter().map(|(rel, _)| rel.to_string()).collect();
        embedded.sort();
        assert_eq!(found, embedded);
    }

    #[test]
    fn materialize_writes_files_once_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("aide_builtin_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        materialize(&dir).unwrap();
        let manifest = dir.join("tasks/app.json");
        assert!(manifest.is_file());
        let first = fs::metadata(&manifest).unwrap().modified().unwrap();
        materialize(&dir).unwrap();
        let second = fs::metadata(&manifest).unwrap().modified().unwrap();
        assert_eq!(first, second, "内容没变时不应重写文件");
        let _ = fs::remove_dir_all(&dir);
    }
}
