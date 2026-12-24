//! 工作区「配得上」哪些 LSP 语言（下发给 sidecar 决定是否预热 / grep 顺带作答）。依赖 LSP 服务器
//! 解析（捆绑资源路径经 [`crate::resources::HostResources`]）。

/// 该工作区有哪几种语言**配得上语言服务器**——sidecar 预热与顺带作答的前提数据。
///
/// 「配得上」= detector 探到了该语言 + `registry::resolve` 能解析出 server 来源
/// （用户覆盖 > 捆绑 > PATH，三级优先级由 resolve 内部处理，不在这里重造）。
/// 两者缺一，预热与按名查询都注定空转——干脆不报，省掉无意义的探测。
///
/// 与 `trusted` 并列：都是「主进程算好、下发给 sidecar」的政策值。
///
/// **签名带 `core`**：`registry::resolve` 要它的资源端口解析捆绑资源路径。没有它就查不了
/// 捆绑 server，**不许**退化成「只查 PATH」——那会把一批用户误判成「没有 LSP」。
pub fn lsp_languages_for_path(core: &crate::Core, workspace_root: &str) -> Vec<String> {
    let langs = lsp_language_ids_of(workspace_root);
    if langs.is_empty() {
        return vec![]; // 探不到语言：连 settings 都不必读
    }
    let Ok(settings) = crate::app_settings::public_settings(&core.settings) else {
        return vec![];
    };
    langs
        .into_iter()
        .filter(|lang| crate::lsp::registry::resolve(*lang, &settings, core.resources.as_ref()).is_some())
        .map(|lang| lang.id_str().to_string())
        .collect()
}


/// 纯路径判定部分：该根广义发现到哪些语言。与 core 无关，故可单测。
fn lsp_language_ids_of(workspace_root: &str) -> Vec<crate::lsp::detector::LanguageId> {
    crate::lsp::detector::detect_workspace_languages(std::path::Path::new(workspace_root))
        .query_languages()
}


#[cfg(test)]
mod tests {
    use super::*;

    /// 不存在的路径不该 panic，也不该假装有语言。这条离开 Core 也能验，
    /// 故把纯路径部分拆成 `lsp_language_ids_of`。
    #[test]
    fn lsp_language_ids_unknown_path_is_empty() {
        assert!(lsp_language_ids_of("C:/definitely/not/here").is_empty());
    }

    /// 本仓库根目录应至少探到 Rust 与 TypeScript（有 src-tauri/Cargo.toml 与 src/*.ts）。
    /// 用真实仓库当夹具：若 detector 的探测规则被改坏，这条会红。
    #[test]
    fn lsp_language_ids_of_a_real_tree_is_not_empty() {
        let here = env!("CARGO_MANIFEST_DIR");
        assert!(!lsp_language_ids_of(here).is_empty(), "仓库根应探测到语言: {here}");
    }

    #[test]
    fn language_tool_mount_uses_project_and_source_union() {
        let root =
            std::env::temp_dir().join(format!("aide_lsp_tool_languages_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("scripts")).unwrap();
        std::fs::write(root.join("scripts/helper.py"), "").unwrap();

        let report = crate::lsp::detector::detect_workspace_languages(&root);
        assert!(report.project_languages.is_empty());
        assert!(report
            .source_languages
            .contains(&crate::lsp::detector::LanguageId::Python));
        assert!(lsp_language_ids_of(&root.to_string_lossy())
            .contains(&crate::lsp::detector::LanguageId::Python));
        std::fs::remove_dir_all(root).unwrap();
    }
}
