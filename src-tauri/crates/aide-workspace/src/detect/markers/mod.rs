//! 项目 marker 探测器链（运行目标 + 项目涉及的 LSP 语言）。
//!
//! 从桌面 `src-tauri/src/commands/detectors/` 迁来（2026-09-29）：与 `languages` 同理，
//! 要能在远程工作区的目标机上跑。桌面旧路径 `crate::commands::detectors` 留 re-export 壳。

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

mod impls;
use super::maven::{pom_modules, spring_boot_jar_name};
use impls::*;

// -- Shared type (moved from run_configs.rs) --

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RunTarget {
    pub name: String,
    pub cwd: String,
    pub command: String,
}

// -- Template Method trait --

pub trait ProjectDetector: Send + Sync {
    fn priority(&self) -> u8;
    fn matches(&self, root: &Path) -> bool;
    fn build_targets(&self, root: &Path) -> Vec<RunTarget>;

    /// 项目语言声明，与运行命令是否生成无关。
    fn project_language_ids(&self, _root: &Path) -> Vec<&'static str> {
        Vec::new()
    }

    /// 默认复用项目匹配；仅运行入口不足以证明项目时，可单独收紧证据。
    fn has_project_evidence(&self, root: &Path) -> bool {
        self.matches(root)
    }

    // Skeleton -- concrete detectors do not override this.
    fn detect(&self, root: &Path) -> Option<Vec<RunTarget>> {
        if self.matches(root) {
            let targets = self.build_targets(root);
            if !targets.is_empty() {
                return Some(targets);
            }
        }
        None
    }
}

// -- Chain of Responsibility --

struct DetectorChain {
    detectors: Vec<Box<dyn ProjectDetector>>,
}

impl DetectorChain {
    fn build(mut detectors: Vec<Box<dyn ProjectDetector>>) -> Self {
        detectors.sort_by(|a, b| b.priority().cmp(&a.priority()));
        Self { detectors }
    }

    /// Leaf chain: single-directory detectors only. Used by SubdirScanDetector
    /// to avoid infinite recursion (no SubdirScanDetector inside itself).
    fn leaf_chain() -> Self {
        Self::build(vec![
            Box::new(TauriDetector),
            Box::new(SpringBootMavenDetector),
            Box::new(SpringBootGradleDetector),
            Box::new(JavaMavenDetector),
            Box::new(JavaGradleDetector),
            Box::new(NodeDetector),
            Box::new(CargoDetector),
            Box::new(GoDetector),
            Box::new(FlutterDetector),
            Box::new(DartDetector),
            Box::new(DotnetDetector),
            Box::new(DjangoDetector),
            Box::new(PythonDetector),
            Box::new(RailsDetector),
            Box::new(LaravelDetector),
            Box::new(ElixirDetector),
            Box::new(MakeDetector),
        ])
    }

    /// Full chain: includes multi-module detectors and subdir scan.
    /// Use as the main entry point.
    fn default_chain() -> Self {
        Self::build(vec![
            Box::new(TauriDetector),
            Box::new(MavenMultiModuleDetector),
            Box::new(GradleMultiProjectDetector),
            Box::new(SpringBootMavenDetector),
            Box::new(SpringBootGradleDetector),
            Box::new(JavaMavenDetector),
            Box::new(JavaGradleDetector),
            Box::new(NodeDetector),
            Box::new(CargoDetector),
            Box::new(GoDetector),
            Box::new(FlutterDetector),
            Box::new(DartDetector),
            Box::new(DotnetDetector),
            Box::new(DjangoDetector),
            Box::new(PythonDetector),
            Box::new(RailsDetector),
            Box::new(LaravelDetector),
            Box::new(ElixirDetector),
            Box::new(MakeDetector),
            Box::new(SubdirScanDetector {
                chain: Self::leaf_chain(),
            }),
        ])
    }

    fn detect_targets(&self, root: &Path) -> Vec<RunTarget> {
        for detector in &self.detectors {
            if let Some(targets) = detector.detect(root) {
                return targets;
            }
        }
        Vec::new()
    }

    /// 只匹配当前目录的项目证据，不在 marker 层递归扫描工作区。
    fn project_language_ids(&self, root: &Path) -> Vec<&'static str> {
        let mut out = Vec::new();
        for det in &self.detectors {
            if det.has_project_evidence(root) {
                for lang in det.project_language_ids(root) {
                    if !out.contains(&lang) {
                        out.push(lang);
                    }
                }
            }
        }
        out
    }

    fn detect_command(&self, root: &Path) -> Option<String> {
        self.detect_targets(root)
            .into_iter()
            .next()
            .map(|t| t.command)
    }
}

// -- Public interface (called by filesystem.rs and run_configs.rs) --

/// Returns all run targets for the given workspace root.
/// Tries multi-module detectors first, then single-root, then subdir scan.
pub fn detect_run_targets(root: &Path) -> Vec<RunTarget> {
    DetectorChain::default_chain().detect_targets(root)
}

/// Returns the single best run command for a leaf directory.
/// Used by filesystem.rs (detect_run_command Tauri command).
pub fn detect_command_for_path(root: &Path) -> Option<String> {
    DetectorChain::leaf_chain().detect_command(root)
}

// -- Shared helpers --

fn file_exists(root: &Path, name: &str) -> bool {
    root.join(name).exists()
}

fn read_file(root: &Path, name: &str) -> String {
    fs::read_to_string(root.join(name)).unwrap_or_default()
}

fn dir_name(root: &Path) -> String {
    root.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn gradlew_cmd(root: &Path) -> String {
    #[cfg(windows)]
    {
        if file_exists(root, "gradlew.bat") {
            ".\\gradlew.bat".into()
        } else {
            "gradle".into()
        }
    }
    #[cfg(not(windows))]
    {
        if file_exists(root, "gradlew") {
            "./gradlew".into()
        } else {
            "gradle".into()
        }
    }
}

/// Build the legacy `mvn spring-boot:run[ -Dspring-boot.run.main-class=<cls>]`
/// command. Used as the fallback when the fat-jar approach is not applicable
/// (no `spring-boot-maven-plugin`, or jar name cannot be predicted).
fn spring_boot_run_fallback(root: &Path) -> String {
    let main_flag = find_spring_boot_main_class(root)
        .map(|cls| format!(" -Dspring-boot.run.main-class={}", cls))
        .unwrap_or_default();
    format!("mvn spring-boot:run{}", main_flag)
}

fn extract_gradle_includes(content: &str) -> Vec<String> {
    let mut modules = Vec::new();
    let re = Regex::new(r#"['"](?::)?([a-zA-Z0-9_\-]+)['"]"#).unwrap();
    for line in content.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("include") {
            continue;
        }
        for cap in re.captures_iter(trimmed) {
            if let Some(m) = cap.get(1) {
                modules.push(m.as_str().to_string());
            }
        }
    }
    modules
}

fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules"
            | ".git"
            | "target"
            | "build"
            | "dist"
            | ".idea"
            | "__pycache__"
            | ".gradle"
            | "out"
            | "vendor"
            | ".next"
            | ".nuxt"
            | "coverage"
            | ".vscode"
    ) || name.starts_with('.')
}

/// Walk src/main/java (and src/main/kotlin) inside a Maven/Gradle module
/// looking for the class annotated with @SpringBootApplication.
/// Returns the fully-qualified class name, e.g. "com.example.MyApp".
fn find_spring_boot_main_class(module_root: &Path) -> Option<String> {
    for src_dir in &["src/main/java", "src/main/kotlin"] {
        let src = module_root.join(src_dir);
        if src.is_dir() {
            if let Some(cls) = scan_spring_main(&src) {
                return Some(cls);
            }
        }
    }
    None
}

fn scan_spring_main(dir: &Path) -> Option<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return None;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            if let Some(cls) = scan_spring_main(&path) {
                return Some(cls);
            }
        } else {
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if ext != "java" && ext != "kt" {
                continue;
            }
            let content = fs::read_to_string(&path).unwrap_or_default();
            if !content.contains("@SpringBootApplication") {
                continue;
            }
            // Java/Kotlin: public class name always equals file stem.
            let class_name = path.file_stem()?.to_str()?.to_string();
            let pkg_re = Regex::new(r"^package\s+([\w.]+)").unwrap();
            let package = content
                .lines()
                .find_map(|l| {
                    pkg_re
                        .captures(l.trim())
                        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
                })
                .unwrap_or_default();
            return Some(if package.is_empty() {
                class_name
            } else {
                format!("{}.{}", package, class_name)
            });
        }
    }
    None
}

// -- Composite: SubdirScanDetector --
// Holds a leaf_chain() to avoid infinite recursion.

struct SubdirScanDetector {
    chain: DetectorChain,
}

/// 遍历**一层**子目录（跳过表 + 文件名排序 = run target 同一份纪律），逐个交给 `f`。
fn for_each_subdir(root: &Path, mut f: impl FnMut(&Path)) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if should_skip_dir(&name) {
            continue;
        }
        f(&path);
    }
}

impl ProjectDetector for SubdirScanDetector {
    fn priority(&self) -> u8 {
        5
    }
    fn matches(&self, root: &Path) -> bool {
        root.is_dir()
    }
    fn build_targets(&self, root: &Path) -> Vec<RunTarget> {
        let mut targets = Vec::new();
        for_each_subdir(root, |path| targets.extend(self.chain.detect_targets(path)));
        targets
    }
}

/// 仅供统一语言 detector 调用的单目录 matcher；不可变链可共享，不缓存文件系统事实。
pub(super) fn project_language_ids(root: &Path) -> Vec<&'static str> {
    static CHAIN: std::sync::OnceLock<DetectorChain> = std::sync::OnceLock::new();
    CHAIN
        .get_or_init(DetectorChain::leaf_chain)
        .project_language_ids(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_pom(dir: &Path, content: &str) {
        fs::write(dir.join("pom.xml"), content).unwrap();
    }

    #[test]
    fn spring_boot_detector_uses_fat_jar_when_plugin_present() {
        let tmp = std::env::temp_dir().join("aide_det_test_fatjar");
        fs::remove_dir_all(&tmp).ok();
        fs::create_dir_all(&tmp).unwrap();
        let pom = format!(
            r#"<project>
  <parent>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <artifactId>demo</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <build>
    <plugins><plugin>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-maven-plugin</artifactId>
    </plugin></plugins>
  </build>
</project>"#
        );
        write_pom(&tmp, &pom);

        let targets = SpringBootMavenDetector.build_targets(&tmp);
        assert_eq!(targets.len(), 1);
        // No quotes around the jar path: quoting breaks `java -jar` under
        // cmd.exe /c (portable_pty escapes + cmd strip -> JLI malformed path).
        assert_eq!(
            targets[0].command,
            "mvn -DskipTests package && java -jar target/demo-0.0.1-SNAPSHOT.jar"
        );
        fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn spring_boot_detector_falls_back_without_plugin() {
        let tmp = std::env::temp_dir().join("aide_det_test_fallback");
        fs::remove_dir_all(&tmp).ok();
        fs::create_dir_all(&tmp).unwrap();
        // spring-boot dependency but no spring-boot-maven-plugin.
        let pom = r#"<project>
  <artifactId>demo</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <dependencies>
    <dependency><artifactId>spring-boot-starter-web</artifactId></dependency>
  </dependencies>
</project>"#;
        write_pom(&tmp, pom);

        let targets = SpringBootMavenDetector.build_targets(&tmp);
        assert_eq!(targets.len(), 1);
        assert!(
            targets[0].command.starts_with("mvn spring-boot:run"),
            "expected fallback, got {}",
            targets[0].command
        );
        fs::remove_dir_all(&tmp).ok();
    }

    fn write_java_main(dir: &Path, pkg: &str, class: &str) {
        // dir = the module root; writes src/main/java/<pkg path>/<class>.java
        let mut pkg_dir = dir.join("src/main/java");
        for seg in pkg.split('.') {
            pkg_dir = pkg_dir.join(seg);
        }
        fs::create_dir_all(&pkg_dir).unwrap();
        fs::write(
            pkg_dir.join(format!("{class}.java")),
            format!("package {pkg};\n@SpringBootApplication\npublic class {class} {{}}\n"),
        )
        .unwrap();
    }

    #[test]
    fn multi_module_skips_library_without_main_class() {
        let tmp = std::env::temp_dir().join("aide_det_test_multi_skip");
        fs::remove_dir_all(&tmp).ok();
        fs::create_dir_all(&tmp).unwrap();
        // Root aggregator pom listing two modules: a runnable app + a common SDK.
        write_pom(
            &tmp,
            r#"<project>
  <artifactId>iotPlatform</artifactId>
  <version>1.0-SNAPSHOT</version>
  <packaging>pom</packaging>
  <modules><module>app</module><module>common</module></modules>
</project>"#,
        );
        // app: real Spring Boot app with the repackage plugin -> fat-jar target.
        let app = tmp.join("app");
        fs::create_dir_all(&app).unwrap();
        write_pom(
            &app,
            r#"<project>
  <artifactId>app</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <build><plugins><plugin>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-maven-plugin</artifactId>
  </plugin></plugins></build>
</project>"#,
        );
        // common: only depends on spring-boot, no plugin, no main class -> MUST be skipped.
        let common = tmp.join("common");
        fs::create_dir_all(&common).unwrap();
        write_pom(
            &common,
            r#"<project>
  <artifactId>common</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <dependencies>
    <dependency><artifactId>spring-boot-starter</artifactId></dependency>
  </dependencies>
</project>"#,
        );

        let targets = MavenMultiModuleDetector.build_targets(&tmp);
        // Only `app` should appear; `common` is a library and must be filtered out.
        assert_eq!(targets.len(), 1, "got {targets:?}");
        assert_eq!(targets[0].name, "app");
        assert!(targets[0].command.contains("java -jar app/target/"));
        fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn multi_module_spring_boot_run_when_main_class_but_no_plugin() {
        let tmp = std::env::temp_dir().join("aide_det_test_multi_mainclass");
        fs::remove_dir_all(&tmp).ok();
        fs::create_dir_all(&tmp).unwrap();
        write_pom(
            &tmp,
            r#"<project>
  <artifactId>iotPlatform</artifactId>
  <version>1.0-SNAPSHOT</version>
  <packaging>pom</packaging>
  <modules><module>app</module></modules>
</project>"#,
        );
        let app = tmp.join("app");
        fs::create_dir_all(&app).unwrap();
        // spring-boot dependency, NO spring-boot-maven-plugin, but has a main class.
        write_pom(
            &app,
            r#"<project>
  <artifactId>app</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <dependencies>
    <dependency><artifactId>spring-boot-starter-web</artifactId></dependency>
  </dependencies>
</project>"#,
        );
        write_java_main(&app, "com.example", "App");

        let targets = MavenMultiModuleDetector.build_targets(&tmp);
        assert_eq!(targets.len(), 1, "got {targets:?}");
        assert_eq!(
            targets[0].command,
            "mvn -pl app -am spring-boot:run -Dspring-boot.run.main-class=com.example.App"
        );
        fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn languages_does_not_break_detect_run_targets() {
        let tmp = std::env::temp_dir().join("aide_det_lang_regression");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("src-tauri")).unwrap();
        std::fs::write(tmp.join("package.json"), "{}").unwrap();
        std::fs::write(tmp.join("src-tauri/Cargo.toml"), "").unwrap();
        std::fs::write(tmp.join("pnpm-lock.yaml"), "").unwrap();
        let targets = detect_run_targets(&tmp);
        assert_eq!(targets.len(), 1);
        assert!(
            targets[0].command.contains("tauri dev"),
            "{}",
            targets[0].command
        );
        let langs = project_language_ids(&tmp);
        assert!(langs.contains(&"rust"));
        std::fs::remove_dir_all(&tmp).ok();
    }
}
