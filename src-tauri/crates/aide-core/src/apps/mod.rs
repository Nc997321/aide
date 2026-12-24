//! 侧栏应用（Aide App）：用户与 agent 自己给 Aide 加功能。一个应用 = 清单 + 沙箱网页界面
//! （+ 可选后端）。应用归 Host，装在 `~/.aide/apps/<id>/`；受信任工作区的 `.aide/apps/<id>/`
//! 是开发态。设计见 docs/superpowers/specs/2026-10-09-sidebar-apps-design.md。
//!
//! 这些命令**不进 `aide-link` 暴露目录**：面板只在桌面。

pub mod bridge;
pub mod builtin;
pub mod jobs;
pub mod manifest;
mod market;
pub mod net;
pub mod process;
pub mod servers;
pub mod store;
pub mod wsfs;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::registry::{blocking, Command as HostCommand};
use crate::{command, Core};

use store::{AppInfo, Roots};

pub static COMMANDS: &[HostCommand] = &[
    command!("app_list", app_list),
    command!(bytes "app_asset", app_asset),
    command!("app_call", app_call),
    command!("app_consent", app_consent),
    command!("app_set_enabled", app_set_enabled),
    command!("app_set_placement", app_set_placement),
    command!("app_install", app_install),
    command!("app_market_list", app_market_list),
    command!("app_market_install", app_market_install),
    command!("app_market_uninstall", app_market_uninstall),
    command!("app_uninstall", app_uninstall),
    command!("app_process_list", app_process_list),
    command!("app_process_kill", app_process_kill),
];

/// 应用增删改后发的事件；面板据此重新 `app_list`（不做本地乐观更新）。
pub const APPS_CHANGED: &str = "apps-changed";
/// Host 发给某个应用面板的事件：`{ appId, workspace, channel, payload }`。GUI 只转给那个应用
/// 在那个工作区的面板。载荷刻意很小（后端事件有上限，进程只报序号）：它和对话事件走同一条总线。
pub const APP_EVENT: &str = "app-event";
/// 应用起的进程有增减；「正在运行」的清单据此重新 `app_process_list`。
pub const APP_PROCESSES_CHANGED: &str = "app-processes-changed";

/// 进程池与后端池往外说话的口子：落到 Host 的事件出口上。
struct CoreListener(Arc<dyn crate::EventSink>);

impl process::Listener for CoreListener {
    fn event(&self, app_id: &str, workspace: Option<&Path>, channel: &str, payload: Value) {
        self.0.emit(
            APP_EVENT,
            json!({ "appId": app_id, "workspace": workspace.map(|w| w.to_string_lossy()), "channel": channel, "payload": payload }),
        );
    }
    fn changed(&self) {
        self.0.emit(APP_PROCESSES_CHANGED, json!({}));
    }
}

/// Host 退出前收掉应用名下的一切子进程（给界面用的后端、应用起的进程、Host 作业）。**每扇前门退出时都要调**。
pub fn shutdown(core: &Core) {
    core.apps.stop_all();
    core.app_procs.kill_all_now();
    core.app_jobs.cancel_all();
}

/// 真实布局（不属于任何工作区的那一份：列清单、同意、启停）。开发态目录只认**受信任**的活动工作区——不受信任的仓库里放一个
/// `.aide/apps/x`，不能让它出现在 rail 上等用户误点同意。外加日常目录（恒受信任）：
/// 日常会话的 cwd 在那儿，而窗口的活动工作区可以是别的。
fn roots(core: &Core) -> Roots {
    let base = crate::paths::our_config_dir();
    let daily = crate::commands::workspace::daily::daily_path_in(&base);
    let daily_apps = Some(daily.join(".aide").join("apps"));
    let workspace_apps = core
        .workspace
        .active_root()
        .filter(|root| crate::commands::workspace::is_path_trusted(&root.to_string_lossy()))
        .map(|root| root.join(".aide").join("apps"));
    Roots {
        user_apps: base.join("apps"),
        workspace_apps,
        daily_apps,
        builtin_apps: base.join(builtin::DIR),
        workspace_root: None,
        workspace_trusted: false,
        data: base.join("app-data"),
    }
}

/// 一次应用调用的布局：在 [`roots`] 上加上**面板带来的**工作区。
///
/// 不取 Host 当下的活动工作区：窗口里多个工作区并存，「活动」只是文件树此刻显示哪个，
/// 调用落地时现取就可能读写到另一个工程里（会话侧踩过的「跑错项目」）。面板带来的路径也不能
/// 照单全收——必须是用户登记过的工作区，且目录还在。
fn roots_at(core: &Core, workspace: Option<&str>) -> Result<Roots, String> {
    let mut roots = roots(core);
    let Some(path) = workspace.map(str::trim).filter(|p| !p.is_empty()) else { return Ok(roots) };
    // 登记与信任都记在 state.json 里：读一次，两样一起判（这条路径每次应用调用都走）
    let state = crate::app_settings::load_state();
    let daily = crate::commands::workspace::daily::daily_path_in(&crate::paths::our_config_dir());
    if !crate::commands::workspace::is_known_workspace_in(&state, &daily, path) {
        return Err(format!("「{path}」不是已打开过的工作区"));
    }
    let root = PathBuf::from(path);
    if !crate::workspace::present(&root) {
        return Err(format!("工作区「{path}」已经不在了"));
    }
    roots.workspace_trusted = crate::commands::workspace::is_path_trusted_in(&state, &daily, path);
    roots.workspace_root = Some(root);
    Ok(roots)
}

/// 跑应用后端用的 Node。找到一次就记住（`find` 每次都要起子进程问版本，`app_list` 是被轮询的）。
static NODE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// `download` = 找不到时去下载一份（只在用户点同意时这么做；平时找不到就如实说）。
fn node(core: &Core, download: bool) -> Result<PathBuf, String> {
    let mut cached = NODE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(path) = cached.as_ref().filter(|p| p.is_file()) {
        return Ok(path.clone());
    }
    let found = if download {
        crate::lsp::packs::node::ensure(core.resources.as_ref())
    } else {
        crate::lsp::packs::node::find(core.resources.as_ref()).ok_or_else(|| "这台 Host 上没有可用的 Node.js（18+）".to_string())
    }?;
    *cached = Some(found.clone());
    Ok(found)
}

/// 某个应用后端里免确认的工具。要起后端问一次 `tools/list`，所以按（应用，版本）记住——
/// 问失败了也记（空）：`app_list` 是被轮询的，不能每两秒重起一次坏掉的后端。
fn read_only_tools(core: &Core, roots: &Roots, node: &std::path::Path, id: &str) -> Vec<String> {
    static CACHE: Mutex<Option<std::collections::HashMap<String, (u64, Vec<String>)>>> = Mutex::new(None);
    let Ok(app) = store::locate(roots, id) else { return Vec::new() };
    // 开发态不认只读声明（见 store::read_only_tools）：连后端都不用起
    if app.source != store::Source::User {
        return Vec::new();
    }
    let Some(spec) = app.server_spec(roots, node) else { return Vec::new() };
    {
        let cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((revision, tools)) = cache.as_ref().and_then(|c| c.get(id)) {
            if *revision == spec.revision {
                return tools.clone();
            }
        }
    }
    let tools = match core.apps.request(&spec, "tools/list", json!({}), &servers::silent()) {
        Ok(list) => store::read_only_tools(app.source, &list),
        Err(e) => {
            tracing::warn!("[apps] 问不到应用「{id}」的工具清单，它的工具全部逐次确认：{e}");
            Vec::new()
        }
    };
    CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get_or_insert_with(Default::default)
        .insert(id.to_string(), (spec.revision, tools.clone()));
    tools
}

/// 重写给 sidecar 读的那份「哪些应用后端挂进会话」，返回每个应用免确认的工具。
/// 失败只记日志：它不该挡住界面。
fn sync_mcp_file(core: &Core, roots: &Roots) -> std::collections::HashMap<String, Vec<String>> {
    let mut read_only = std::collections::HashMap::new();
    let wanted = store::list(roots).iter().any(|a| a.error.is_none() && a.enabled && a.consented && a.has_server);
    let entries = match wanted.then(|| node(core, false)) {
        Some(Ok(node)) => {
            let seen = std::cell::RefCell::new(&mut read_only);
            store::mcp_entries(roots, &node, &|id| {
                let tools = read_only_tools(core, roots, &node, id);
                seen.borrow_mut().insert(id.to_string(), tools.clone());
                tools
            })
        }
        Some(Err(e)) => {
            tracing::warn!("[apps] 应用后端不会挂进会话：{e}");
            Vec::new()
        }
        None => Vec::new(),
    };
    if let Err(e) = store::write_mcp_file(roots, &entries) {
        tracing::warn!("[apps] 写 {} 失败：{e}", store::MCP_FILE);
    }
    read_only
}

/// 开发态应用的清单问题记进它的开发日志——只在问题变了的时候记（`app_list` 是被轮询的）。
fn log_manifest_problems(roots: &Roots, apps: &[AppInfo]) {
    static LAST: Mutex<Option<std::collections::HashMap<String, String>>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
    let last = last.get_or_insert_with(Default::default);
    for app in apps.iter().filter(|a| a.source == store::Source::Workspace) {
        // 与 list 同一个优先级：第一个有这个文件夹的开发态目录
        let Some(app_dir) = roots
            .app_dirs()
            .into_iter()
            .filter(|(source, _)| *source == store::Source::Workspace)
            .map(|(_, dir)| dir.join(&app.id))
            .find(|dir| dir.is_dir())
        else {
            continue;
        };
        let key = app_dir.to_string_lossy().into_owned();
        let now = app.error.clone().unwrap_or_default();
        // 第一次见到也记（哪怕是 ok）：agent 靠这一行知道「Aide 已经看到这个应用了」
        if last.get(&key).is_some_and(|before| *before == now) {
            continue;
        }
        let line = if now.is_empty() { "manifest: ok".to_string() } else { format!("manifest: {now}") };
        store::append_dev_log(&app_dir, &line);
        last.insert(key, now);
    }
}

/// 多久看一次应用目录。
const WATCH_EVERY: std::time::Duration = std::time::Duration::from_millis(2500);

/// Host 自己盯着应用目录：有变化就记开发日志、发 [`APPS_CHANGED`]。Host 启动时调一次。
///
/// 为什么不靠界面轮询 `app_list`：agent 干活时用户多半在看别的窗口，被遮住的窗口定时器是停的——
/// 应用写好了没人扫，开发日志不出现，agent 只能瞎猜（2026-10-10 真机：它转头去搭假桥、开浏览器自测）。
/// 「Aide 看到这个应用了没有」不能取决于有没有一块亮着的屏幕。Core 没了线程自己退。
pub fn start(core: &Arc<Core>) {
    let core = Arc::downgrade(core);
    let spawned = std::thread::Builder::new().name("aide-apps-watch".into()).spawn(move || {
        let mut before = String::new();
        loop {
            std::thread::sleep(WATCH_EVERY);
            let Some(core) = core.upgrade() else { return };
            let roots = roots(&core);
            let apps = store::list(&roots);
            log_manifest_problems(&roots, &apps);
            // 应用不在了（卸载、禁用、开发态应用随它的工作区切走）：它起的进程与作业一并结束
            let gone = |id: &str| !apps.iter().any(|a| a.id == id && a.error.is_none() && a.enabled && a.consented);
            core.app_procs.stop_where(&|id, _| gone(id));
            core.app_jobs.stop_where(&gone);
            let now = serde_json::to_string(&apps).unwrap_or_default();
            if now != before {
                // 第一轮只是记下起点：界面挂载时自己会 list 一次
                if !before.is_empty() {
                    core.emit(APPS_CHANGED, json!({}));
                }
                before = now;
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("[apps] 起不了应用目录的监视线程，开发态应用不会自动出现：{e}");
    }
}

async fn app_list(core: Arc<Core>, _a: crate::commands::NoArgs) -> Result<Vec<AppInfo>, String> {
    blocking(move || {
        let roots = roots(&core);
        let mut apps = store::list(&roots);
        log_manifest_problems(&roots, &apps);
        let mut read_only = sync_mcp_file(&core, &roots);
        for app in &mut apps {
            app.read_only_tools = read_only.remove(&app.id).unwrap_or_default();
        }
        Ok(apps)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAssetArgs {
    app_id: String,
    path: String,
}

async fn app_asset(core: Arc<Core>, a: AppAssetArgs) -> Result<Vec<u8>, String> {
    blocking(move || store::asset(&roots(&core), &a.app_id, &a.path)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppCallArgs {
    app_id: String,
    method: String,
    #[serde(default)]
    params: Value,
    /// 面板所在的工作区根（外层 GUI 带来的，不是应用自己说的）。没有打开工作区时不带。
    #[serde(default)]
    workspace: Option<String>,
}

/// 把一个作业事件推给应用（经 Host 事件总线，载荷小：进度 / 终态；正文由 `jobs.result` 取），
/// 同时通知界面刷新「应用活动清单」。
fn push_job_event(core: &Core, app_id: &str, workspace: &str, job_id: &str, payload: Value) {
    core.emit(
        APP_EVENT,
        json!({
            "appId": app_id,
            "workspace": workspace,
            "channel": format!("job:{job_id}"),
            "payload": payload,
        }),
    );
    core.emit(APP_PROCESSES_CHANGED, json!({}));
}

async fn app_call(core: Arc<Core>, a: AppCallArgs) -> Result<Value, String> {
    // 识别项目任务要走模型运行时（异步、可能较久）：权限与工作区校验仍在桥一处做完，
    // 再登记为应用作业并立即返回 jobId；进度与终态经 `job:<id>` 事件推给应用。
    if a.method == "tasks.discover" {
        let c = Arc::clone(&core);
        let workspace = a.workspace.clone();
        let app_id = a.app_id.clone();
        // 扫盘用规范化路径；作业与事件里的工作区留着面板带来的原样写法——GUI 按它匹配面板
        // （Windows 上 canonicalize 会带 `\\?\`，与前端传的路径对不上）。
        let (root, ws_raw) = blocking(move || -> Result<(PathBuf, PathBuf), String> {
            let roots = roots_at(&c, workspace.as_deref())?;
            bridge::authorize(&roots, &app_id, "tasks.discover")?;
            let ws = roots.workspace_root.ok_or("没有打开的工作区")?;
            let root = ws.canonicalize().map_err(|e| format!("工作区不可用：{e}"))?;
            Ok((root, ws))
        })
        .await?;
        let subdirectory = a
            .params
            .get("subdirectory")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        let title = match &subdirectory {
            Some(sub) => format!("识别项目任务 · {}", sub.trim()),
            None => "识别项目任务".to_string(),
        };
        let workspace_text = ws_raw.to_string_lossy().into_owned();
        let job = core.app_jobs.start(&a.app_id, &ws_raw, title, true);
        let job_id = job.id().to_string();
        core.emit(APP_PROCESSES_CHANGED, json!({}));

        let c = Arc::clone(&core);
        let app_id = a.app_id.clone();
        let hooks = crate::commands::run_configs::DiscoverHooks {
            progress: Arc::new({
                let (c, app_id, workspace_text, job_id, job) =
                    (Arc::clone(&c), app_id.clone(), workspace_text.clone(), job_id.clone(), job.clone());
                move |label: &str, ratio: Option<f64>| {
                    job.progress(label, ratio);
                    push_job_event(&c, &app_id, &workspace_text, &job_id, json!({ "type": "progress", "label": label, "ratio": ratio }));
                }
            }),
            cancelled: Arc::new({
                let job = job.clone();
                move || job.is_cancelled()
            }),
        };
        let job_id_for_task = job_id.clone();
        let root_text = root.to_string_lossy().into_owned();
        tokio::spawn(async move {
            let result = crate::commands::run_configs::discover_project_tasks_for_app(
                Arc::clone(&c),
                root_text,
                subdirectory,
                Some(hooks),
            )
            .await;
            let cancelled = job.is_cancelled();
            let failure = result.as_ref().err().cloned();
            job.finish(result);
            let payload = if cancelled {
                json!({ "type": "cancelled" })
            } else if let Some(error) = failure {
                json!({ "type": "error", "error": error })
            } else {
                json!({ "type": "done" })
            };
            push_job_event(&c, &app_id, &workspace_text, &job_id_for_task, payload);
        });
        return Ok(json!({ "jobId": job_id }));
    }
    blocking(move || {
        let roots = roots_at(&core, a.workspace.as_deref())?;
        let ctx = bridge::Ctx {
            roots: &roots,
            secrets: core.settings.secrets().as_ref(),
            servers: &core.apps,
            processes: &core.app_procs,
            jobs: &core.app_jobs,
            listener: Arc::new(CoreListener(core.events())),
            node: &|| node(&core, false),
        };
        bridge::call(&ctx, &a.app_id, &a.method, &a.params)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConsentArgs {
    app_id: String,
    grant: String,
}

async fn app_consent(core: Arc<Core>, a: AppConsentArgs) -> Result<(), String> {
    let (c, id) = (core.clone(), a.app_id.clone());
    blocking(move || {
        let roots = roots(&c);
        // 带后端的应用：同意时就把 Node 备好（可能要下载），备不好就别让用户以为它能用
        if store::locate(&roots, &a.app_id)?.manifest.server.is_some() {
            node(&c, true).map_err(|e| format!("这个应用带后端，但没能准备好 Node.js：{e}"))?;
        }
        store::consent(&roots, &a.app_id, &a.grant)?;
        sync_mcp_file(&c, &roots);
        Ok(())
    })
    .await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSetEnabledArgs {
    app_id: String,
    enabled: bool,
}

async fn app_set_enabled(core: Arc<Core>, a: AppSetEnabledArgs) -> Result<(), String> {
    let (c, id) = (core.clone(), a.app_id.clone());
    blocking(move || {
        let roots = roots(&c);
        store::set_enabled(&roots, &a.app_id, a.enabled)?;
        if !a.enabled {
            c.apps.stop(&a.app_id);
            c.app_procs.stop_app(&a.app_id);
            c.app_jobs.stop_app(&a.app_id);
        }
        sync_mcp_file(&c, &roots);
        Ok(())
    })
    .await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSetPlacementArgs {
    app_id: String,
    placement: manifest::Placement,
}

async fn app_set_placement(core: Arc<Core>, a: AppSetPlacementArgs) -> Result<(), String> {
    let (c, id) = (core.clone(), a.app_id.clone());
    blocking(move || store::set_placement(&roots(&c), &a.app_id, a.placement)).await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIdArgs {
    app_id: String,
}

async fn app_install(core: Arc<Core>, a: AppIdArgs) -> Result<(), String> {
    let (c, id) = (core.clone(), a.app_id.clone());
    blocking(move || store::install(&roots(&c), &a.app_id)).await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

async fn app_market_list(core: Arc<Core>, _a: crate::commands::NoArgs) -> Result<market::MarketListing, String> {
    blocking(move || market::list(&roots(&core))).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppMarketInstallArgs {
    app_id: String,
    version: String,
    previous_version: Option<String>,
}

async fn app_market_install(core: Arc<Core>, a: AppMarketInstallArgs) -> Result<(), String> {
    let id = a.app_id.clone();
    let c = core.clone();
    blocking(move || market::install(&roots(&c), &a.app_id, &a.version, a.previous_version.as_deref())).await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppMarketUninstallArgs {
    app_id: String,
    version: String,
}

async fn app_market_uninstall(core: Arc<Core>, a: AppMarketUninstallArgs) -> Result<(), String> {
    let id = a.app_id.clone();
    let c = core.clone();
    blocking(move || market::uninstall(&roots(&c), &a.app_id, &a.version)).await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}

async fn app_uninstall(core: Arc<Core>, a: AppIdArgs) -> Result<(), String> {
    let (c, id) = (core.clone(), a.app_id.clone());
    blocking(move || {
        let roots = roots(&c);
        c.apps.stop(&a.app_id);
        c.app_procs.stop_app(&a.app_id);
        c.app_jobs.stop_app(&a.app_id);
        store::uninstall(&roots, &a.app_id)?;
        sync_mcp_file(&c, &roots);
        Ok::<(), String>(())
    })
    .await?;
    core.emit(APPS_CHANGED, json!({ "appId": id }));
    Ok(())
}


/// 所有应用、所有工作区正在跑（和刚结束）的进程与 Host 作业：Aide 自己的「应用活动」清单用，
/// 让用户不依赖应用的界面也能看到并结束 / 取消它们。条目用 `kind` 区分 `process` / `job`。
async fn app_process_list(core: Arc<Core>, _a: crate::commands::NoArgs) -> Result<Vec<Value>, String> {
    let mut items: Vec<Value> = core
        .app_procs
        .list_all()
        .into_iter()
        .filter_map(|p| {
            let mut value = serde_json::to_value(p).ok()?;
            value.as_object_mut()?.insert("kind".into(), json!("process"));
            Some(value)
        })
        .collect();
    items.extend(
        core.app_jobs
            .list_all()
            .into_iter()
            .filter_map(|j| serde_json::to_value(j).ok()),
    );
    items.sort_by_key(|v| v.get("startedAt").and_then(Value::as_u64).unwrap_or(0));
    Ok(items)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppProcessKillArgs {
    run_id: String,
}

async fn app_process_kill(core: Arc<Core>, a: AppProcessKillArgs) -> Result<(), String> {
    blocking(move || {
        // 进程在进程池里；否则当作业取消（同一个 id 空间不会撞）。
        match core.app_procs.kill_any(&a.run_id) {
            Ok(()) => Ok(()),
            Err(process_err) => core.app_jobs.cancel_any(&a.run_id).map_err(|_| process_err),
        }
    })
    .await
}
