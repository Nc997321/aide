//! Maven POM 解析与多模块反应堆（reactor）定位。
//!
//! 项目任务里“打包某个模块”必须带上反应堆上下文（`-f <聚合根 pom> -pl :<artifactId> -am`），
//! 否则 Maven 只在模块目录里解析它自己，同仓兄弟模块没有 `install` 到本地仓库就会报缺依赖。
//! 这里用确定性解析回答“这个模块属于哪个聚合根、在反应堆里的 artifactId 是什么，
//! 以及它是否产出 Spring Boot 可执行 fat jar”，不依赖模型输出。

use regex::Regex;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// 单个 POM 文件读取上限：POM 是构建声明，正常远小于 1 MiB。
const POM_LIMIT: usize = 1024 * 1024;

/// 模块在 Maven 反应堆中的位置。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReactorModule {
    /// 模块自身的 artifactId（`-pl :<artifactId>` 选择器）。
    pub artifact_id: String,
    /// 聚合根目录（含顶层 `pom.xml`）。
    pub reactor_root: PathBuf,
    /// 模块目录到聚合根 pom 的相对路径（POSIX 分隔符），如 `../pom.xml`。
    pub root_pom: String,
    /// 模块自身就是聚合根（`pom` 打包的聚合模块）。
    pub is_root: bool,
    /// 模块声明了 `spring-boot-maven-plugin` 时可预测的 fat jar 名（不含 `.jar`）。
    pub spring_boot_jar: Option<String>,
}

/// 定位模块在工作区内的 Maven 反应堆位置；不是多模块反应堆成员时返回 `None`。
///
/// - 单模块项目、非 Maven 目录返回 `None`。
/// - 顶层聚合模块返回 `is_root: true`。
/// - 子模块返回 `is_root: false`，`root_pom` 指向聚合根 pom。
pub fn locate(workspace_root: &Path, module_dir: &Path) -> Option<ReactorModule> {
    let root = canonical_dir(workspace_root)?;
    let dir = canonical_dir(module_dir)?;
    if !dir.starts_with(&root) {
        return None;
    }
    let pom = read_pom(&dir.join("pom.xml"))?;
    let artifact_id = pom_artifact_id(&pom)?;
    let reactor_root = enclosing_aggregator(&root, &dir);
    if let Some(reactor_root) = reactor_root {
        let root_pom = relative_path(&dir, &reactor_root.join("pom.xml"))?;
        return Some(ReactorModule {
            artifact_id,
            reactor_root,
            root_pom,
            is_root: false,
            spring_boot_jar: spring_boot_jar_from_pom(&pom),
        });
    }
    if pom_modules(&pom).is_empty() {
        return None;
    }
    Some(ReactorModule {
        artifact_id,
        reactor_root: dir.clone(),
        root_pom: "pom.xml".into(),
        is_root: true,
        spring_boot_jar: None,
    })
}

fn canonical_dir(path: &Path) -> Option<PathBuf> {
    let canonical = fs::canonicalize(path).ok()?;
    canonical.is_dir().then_some(canonical)
}

fn read_pom(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > POM_LIMIT as u64 {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// 从模块目录逐层向上找最外层聚合根。
///
/// 每上一级要求该级聚合 pom 的 `<modules>` 列出当前链节点（或直接列出模块目录），
/// 这样不会把“父 pom 恰好是聚合根但没把该子模块纳入反应堆”的目录误判进来。
fn enclosing_aggregator(root: &Path, module_dir: &Path) -> Option<PathBuf> {
    let mut listed = module_dir.to_path_buf();
    let mut found = None;
    let mut ancestor = module_dir.parent()?;
    loop {
        if !ancestor.starts_with(root) {
            break;
        }
        if includes_module(ancestor, &listed, module_dir) {
            found = Some(ancestor.to_path_buf());
            listed = ancestor.to_path_buf();
        }
        if ancestor == root {
            break;
        }
        let Some(parent) = ancestor.parent() else {
            break;
        };
        ancestor = parent;
    }
    found
}

fn includes_module(ancestor: &Path, listed: &Path, module_dir: &Path) -> bool {
    let Some(pom) = read_pom(&ancestor.join("pom.xml")) else {
        return false;
    };
    pom_modules(&pom).iter().any(|entry| {
        fs::canonicalize(ancestor.join(entry.trim()))
            .ok()
            .is_some_and(|target| target == listed || target == module_dir)
    })
}

/// 从 `from` 目录到 `to` 文件的相对路径，统一用 `/` 分隔。
fn relative_path(from: &Path, to: &Path) -> Option<String> {
    let from_parts: Vec<_> = from.components().collect();
    let to_parts: Vec<_> = to.components().collect();
    let common = from_parts
        .iter()
        .zip(&to_parts)
        .take_while(|(left, right)| left == right)
        .count();
    if common == 0 {
        return None;
    }
    let mut parts = Vec::new();
    for _ in common..from_parts.len() {
        parts.push("..".to_owned());
    }
    for component in &to_parts[common..] {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

// ── POM 文本解析（共享给 markers 与项目任务） ──────────────────────────────

/// 剥掉 XML 注释：注释是给人看的，不是构建声明。
pub(crate) fn strip_xml_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        let Some(end) = rest[start + 4..].find("-->") else {
            return out;
        };
        rest = &rest[start + 4 + end + 3..];
    }
    out.push_str(rest);
    out
}

/// 删除指定 XML 元素块（连同内容），如 `<parent>…</parent>`。
fn strip_element(text: &str, tag: &str) -> String {
    let pattern = format!(r"(?is)<{tag}\b[^>]*>.*?</{tag}\s*>");
    Regex::new(&pattern)
        .map(|re| re.replace_all(text, "").into_owned())
        .unwrap_or_else(|_| text.to_owned())
}

fn decode_entities(text: &str) -> String {
    text.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// 读 `<tag>value</tag>` 的第一个出现值。
pub(crate) fn pom_field(content: &str, tag: &str) -> Option<String> {
    let pattern = format!(r"(?is)<{tag}\b[^>]*>\s*([^<]+?)\s*</{tag}\s*>");
    let re = Regex::new(&pattern).ok()?;
    re.captures(content)
        .and_then(|capture| capture.get(1))
        .map(|value| decode_entities(value.as_str().trim()))
        .filter(|value| !value.is_empty())
}

/// 去掉 `<parent>` 块后读取项目自身的 `<artifactId>` 与父版本。
///
/// 父块里的 artifactId 是父工程（如 `spring-boot-starter-parent`），不是本模块。
pub(crate) fn strip_parent(content: &str) -> (String, Option<String>) {
    let cleaned = strip_xml_comments(content);
    let parent_re = Regex::new(r"(?is)<parent\b[^>]*>(.*?)</parent\s*>").unwrap();
    let parent_block = parent_re
        .captures(&cleaned)
        .and_then(|capture| capture.get(1))
        .map(|block| block.as_str().to_owned());
    let body = parent_re.replace_all(&cleaned, "").into_owned();
    let parent_version = parent_block
        .as_deref()
        .and_then(|block| pom_field(block, "version"));
    (body, parent_version)
}

/// 模块自身的 artifactId（已跳过 `<parent>` 与 `<profiles>` 里的声明）。
fn pom_artifact_id(content: &str) -> Option<String> {
    let (body, _) = strip_parent(content);
    let body = strip_element(&body, "profiles");
    pom_field(&body, "artifactId")
}

/// 聚合 pom 顶层 `<modules>` 列出的模块路径（忽略注释与 profiles 里的条件模块）。
pub(crate) fn pom_modules(content: &str) -> Vec<String> {
    let cleaned = strip_xml_comments(content);
    let cleaned = strip_element(&cleaned, "profiles");
    let Ok(blocks) = Regex::new(r"(?is)<modules\b[^>]*>(.*?)</modules\s*>") else {
        return Vec::new();
    };
    let Ok(item) = Regex::new(r"(?is)<module\b[^>]*>\s*([^<]+?)\s*</module\s*>") else {
        return Vec::new();
    };
    let mut modules = Vec::new();
    for block in blocks.captures_iter(&cleaned) {
        let Some(body) = block.get(1) else {
            continue;
        };
        for module in item.captures_iter(body.as_str()) {
            if let Some(value) = module.get(1) {
                let name = decode_entities(value.as_str().trim());
                if !name.is_empty() {
                    modules.push(name);
                }
            }
        }
    }
    modules
}

/// 预测 `mvn package` 产出的 Spring Boot fat jar 文件名（不含 `.jar`）。
///
/// 优先级：`<finalName>` > `<artifactId>-<version>`（无 version 时继承父版本）。
pub fn spring_boot_jar_name(pom_content: &str) -> Option<String> {
    let (body, parent_version) = strip_parent(pom_content);
    if let Some(final_name) = pom_field(&body, "finalName") {
        return Some(final_name);
    }
    let artifact_id = pom_field(&body, "artifactId")?;
    let version = pom_field(&body, "version").or(parent_version);
    Some(match version {
        Some(version) => format!("{artifact_id}-{version}"),
        None => artifact_id,
    })
}

fn spring_boot_jar_from_pom(pom: &str) -> Option<String> {
    let (body, _) = strip_parent(pom);
    if !body.contains("spring-boot-maven-plugin") {
        return None;
    }
    spring_boot_jar_name(pom)
}

#[cfg(test)]
mod tests {
    use super::*;

    const POM_WITH_PARENT: &str = r#"<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>"#;

    const POM_INHERIT_VERSION: &str = r#"<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <dependencies></dependencies>
</project>"#;

    const POM_FINAL_NAME: &str = r#"<project>
  <parent>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <artifactId>demo</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <build><finalName>myapp</finalName></build>
</project>"#;

    #[test]
    fn strip_parent_then_field_skips_parent_artifact_id() {
        let (body, parent_ver) = strip_parent(POM_WITH_PARENT);
        assert_eq!(pom_field(&body, "artifactId"), Some("demo".into()));
        assert_eq!(parent_ver, Some("3.2.0".into()));
    }

    #[test]
    fn spring_boot_jar_name_uses_artifact_and_version() {
        assert_eq!(
            spring_boot_jar_name(POM_WITH_PARENT),
            Some("demo-0.0.1-SNAPSHOT".into())
        );
    }

    #[test]
    fn spring_boot_jar_name_inherits_parent_version() {
        assert_eq!(
            spring_boot_jar_name(POM_INHERIT_VERSION),
            Some("demo-3.2.0".into())
        );
    }

    #[test]
    fn spring_boot_jar_name_prefers_final_name() {
        assert_eq!(spring_boot_jar_name(POM_FINAL_NAME), Some("myapp".into()));
    }

    fn write_file(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn temp_workspace(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aide_maven_{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn locates_child_module_through_aggregator_modules() {
        let root = temp_workspace("child");
        write_file(
            &root.join("pom.xml"),
            r#"<project>
              <parent><artifactId>spring-boot-starter-parent</artifactId><version>3.2.0</version></parent>
              <artifactId>parent</artifactId>
              <packaging>pom</packaging>
              <modules><module>service</module><module>common</module></modules>
            </project>"#,
        );
        write_file(
            &root.join("service/pom.xml"),
            r#"<project>
              <parent><artifactId>parent</artifactId><version>1.0</version></parent>
              <artifactId>service-artifact</artifactId>
              <build><plugins><plugin>
                <artifactId>spring-boot-maven-plugin</artifactId>
              </plugin></plugins></build>
            </project>"#,
        );
        let located = locate(&root, &root.join("service")).expect("应识别为反应堆子模块");
        assert_eq!(located.artifact_id, "service-artifact");
        assert_eq!(located.root_pom, "../pom.xml");
        assert_eq!(located.reactor_root, root);
        assert!(!located.is_root);
        assert_eq!(located.spring_boot_jar, Some("service-artifact-1.0".into()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn locates_nested_module_from_topmost_aggregator() {
        let root = temp_workspace("nested");
        write_file(
            &root.join("pom.xml"),
            r#"<project><artifactId>root</artifactId><modules><module>group</module></modules></project>"#,
        );
        write_file(
            &root.join("group/pom.xml"),
            r#"<project><artifactId>group</artifactId><modules><module>app</module></modules></project>"#,
        );
        write_file(
            &root.join("group/app/pom.xml"),
            r#"<project><artifactId>app</artifactId></project>"#,
        );
        let located = locate(&root, &root.join("group/app")).expect("嵌套模块应归到最外层聚合根");
        assert_eq!(located.reactor_root, root);
        assert_eq!(located.root_pom, "../../pom.xml");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn top_level_aggregator_is_root_and_unlisted_sibling_is_not_reactor_member() {
        let root = temp_workspace("unlisted");
        write_file(
            &root.join("pom.xml"),
            r#"<project><artifactId>root</artifactId><modules><module>in</module></modules></project>"#,
        );
        write_file(
            &root.join("in/pom.xml"),
            r#"<project><artifactId>in</artifactId></project>"#,
        );
        write_file(
            &root.join("out/pom.xml"),
            r#"<project><artifactId>out</artifactId></project>"#,
        );
        let top = locate(&root, &root).expect("顶层聚合模块应识别为 is_root");
        assert!(top.is_root);
        assert!(locate(&root, &root.join("in")).is_some());
        assert!(
            locate(&root, &root.join("out")).is_none(),
            "未被 <modules> 列入的目录不是反应堆成员"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn commented_and_profile_modules_are_ignored() {
        let root = temp_workspace("comments");
        write_file(
            &root.join("pom.xml"),
            r#"<project><artifactId>root</artifactId>
              <!-- <modules><module>ghost</module></modules> -->
              <profiles><profile><modules><module>profile-only</module></modules></profile></profiles>
              <modules><module>real</module></modules>
            </project>"#,
        );
        write_file(
            &root.join("real/pom.xml"),
            r#"<project><artifactId>real</artifactId></project>"#,
        );
        write_file(
            &root.join("ghost/pom.xml"),
            r#"<project><artifactId>ghost</artifactId></project>"#,
        );
        write_file(
            &root.join("profile-only/pom.xml"),
            r#"<project><artifactId>profile-only</artifactId></project>"#,
        );
        assert!(locate(&root, &root.join("real")).is_some());
        assert!(locate(&root, &root.join("ghost")).is_none());
        assert!(locate(&root, &root.join("profile-only")).is_none());
        let _ = fs::remove_dir_all(&root);
    }
}
