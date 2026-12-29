// 内嵌浏览器子系统（骨架阶段：纯核心+领域类型+端口签名已落地并单测；adapter/命令待
// 可视原型定 A/B 后填充）。私有模块，对外经 commands 暴露命令。
mod browser;
// commands/settings 公开给集成测试（tests/ 目录只能访问 crate 公开 API，
// 测试分离布局要求源文件零测试代码，集成测试是唯一测试面）
pub mod commands;
mod conversation;
mod diagnostics;
mod host_door;
mod host_recents;
mod host_window;
mod media;
mod resource_server;

/// 隔离媒体真机验收入口，不进入 release，不启动用户会话或 SDK。
#[cfg(debug_assertions)]
#[doc(hidden)]
pub fn run_media_probe(root: std::path::PathBuf, files: Vec<std::path::PathBuf>) -> Result<(), String> {
    media::probe::run(root, files)
}
// 远程 Host（WSL / SSH 目标机上的整个后端，GUI 留在桌面）。手机连 Host 走 Aide Link（`aide-core` 的 `link/`），
// 与它无关。
pub(crate) mod remote_workspace;
pub mod runtime;
mod settings;

use std::path::PathBuf;

use commands::file_assoc::PendingOpenFile;
use tauri::{Emitter, Manager};

fn init_logging() {
    let log_dir = commands::our_config_dir().join("log");
    let _ = std::fs::create_dir_all(&log_dir);
    let file_appender = tracing_appender::rolling::daily(&log_dir, "aide");
    let (non_blocking, _guard) = tracing_appender::non_blocking(file_appender);
    // Leak the guard so the writer lives for the lifetime of the app
    std::mem::forget(_guard);
    tracing_subscriber::fmt()
        .with_writer(non_blocking)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 本构建允不允许手机网关（Aide Link）连中继。
///
/// **dev 默认不连**（2026-09-19）：dev 与安装版共用 identifier（com.aide.app）与同一份 Host 密钥库
/// （Link 的 device_id 同源），双双注册会在 relay 路由表上互踢——2026-09-18 实测 ~500 注册/秒、六天
/// 6.5GB 日志，手机每次桥接几毫秒内被顶断。这与 `lib.rs` 里 single-instance 对 dev 的豁免是**一对**：
/// 豁免让两个实例能并存，这条闸门保证并存时不会两个都去 relay 抢同一台设备身份。改一个必须改另一个。
///
/// dev 里确实要连真中继（调试远程链路）：先退出安装版，再用 `AIDE_DEV_REMOTE=1 pnpm tauri dev` 启动。
fn relay_allowed_in_this_build() -> bool {
    if !cfg!(debug_assertions) {
        return true;
    }
    std::env::var("AIDE_DEV_REMOTE").is_ok_and(|v| !v.is_empty() && v != "0")
}

pub fn run() {
    init_logging();

    // Log panics before the crash dialog appears
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!("PANIC: {}", info);
        if let Some(loc) = info.location() {
            tracing::error!("  at {}:{}", loc.file(), loc.line());
        }
        default_hook(info);
    }));

    // 本机 Host 启动引导第一段（数据迁移 / 日常目录 / 恢复活动工作区）——与 aide-host serve
    // 共用同一份（aide_core::host）。
    let workspace_state = std::sync::Arc::new(aide_core::host::prepare_workspace());
    // 设置服务是 Host 自持状态：Tauri 与 aide-core 共享同一实例（密钥端口 = OS 钥匙串）。
    let settings_service = std::sync::Arc::new(settings::SettingsService::new(
        settings::SettingsPaths::new().expect("settings paths"),
        std::sync::Arc::new(settings::KeyringSecretStore::new()),
    ));

    let builder = tauri::Builder::default();
    // 单实例（**仅 release**）：二次启动唤出首实例窗口、转发 argv 后立即退出。
    //
    // dev 豁免（`#[cfg(not(debug_assertions))]`）是刻意保留的——开发期要与安装版
    // 并存。但它**与「dev 不连中继」是一对**：两个实例共用 identifier（com.aide.app）
    // 与同一份 Host 密钥库（Link 的 device_id 同源），双双注册会在 relay 上互踢——
    // 2026-09-18 实测 ~500 注册/秒、六天 6.5GB 日志，手机每次桥接几毫秒内被顶断。
    // 所以豁免的另一半挡在下面的 `relay_allowed_in_this_build()`（setup 里交给 Link 服务）：
    // **改这里必须同时看那里**，只改一边就会把互踢放回来。
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        // 资源管理器「打开方式 → Aide」以 `aide.exe <path>` 唤起：文件在 GUI 本机，只归
        // 本机 Host 窗口（路由到已有本机窗口 / 没有就新开一扇；不广播给 WSL/SSH 窗口）。
        if let Some(p) = argv.get(1).filter(|p| std::path::Path::new(p).is_file()) {
            host_window::open_local_file(app, p);
            return;
        }
        // 唤出当前窗口：二次启动的最小预期反馈（用户再点图标不该毫无反应）。
        // 窗口可能已被「点 X」隐藏到托盘：必须先 show 再 focus——set_focus
        // 对隐藏窗口无效。
        host_window::show_current_window(app);
    }));

    builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED
                        | tauri_plugin_window_state::StateFlags::FULLSCREEN,
                    // Exclude DECORATIONS — let tauri.conf.json be authoritative
                    //
                    // Exclude VISIBLE — 托盘化后「点 X = 隐藏窗口」，一旦把
                    // visible=false 持久化，下次启动 restore 会把窗口恢复成
                    // 不可见：只剩托盘图标、窗口怎么点都叫不出来。可见性一律
                    // 由 setup 里显式 show() 决定，不进持久化。
                )
                .build(),
        )
        .manage(diagnostics::DiagnosticsState::new())
        .manage(std::sync::Arc::clone(&settings_service))
        .manage(std::sync::Arc::clone(&workspace_state))
        .manage(host_window::HostWindows::default())
        .manage(PendingOpenFile(std::sync::Mutex::new(None)))
        // 点标题栏 X = 隐藏到托盘，进程常驻：automation 定时调度、agent runtime
        // （node 常驻）、remote 网关都需要 aide.exe 活着。真正退出的唯一出口是
        // 托盘菜单「退出 Aide」→ commands::app::quit_app，那里先杀常驻子进程
        // 再 exit(0)（Windows 无父子进程级联 kill，不显式收就留孤儿）。
        //
        // 隐藏是瞬时的：试过让前端播 CSS 收缩动画再 hide，但窗口是
        // decorations(false) + DWM 阴影，窗口矩形本身肉眼可见——CSS 只缩放了
        // WebView 内容，空框仍钉在原地，观感比没动画更怪。要真收缩得 Rust
        // 侧逐帧 set_size/set_position（内容还被裁不是缩放），代价远大于收益。
        .on_window_event(|window, event| {
            // 没有「主窗口」：所有窗口平等。关的是应用里**唯一**的一扇窗口 → 收进托盘（应用继续活着，
            // 本机 Host 的会话 / 手机网关不断）；还有别的窗口 → 真关（Host 窗口关掉会断开那台 Host）。
            //
            // 关最后一扇时做什么由用户选（commands::app::CloseBehavior）：缺省每次问——前端弹「关闭 Aide
            // 窗口？」卡片（收进托盘 / 退出应用 / 不再询问），卡片里的选择再回调 hide 或 quit_app。
            // 没有托盘（Linux 缺 libappindicator）时一律退出：藏起来就找不回了。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if app.windows().keys().all(|l| l == window.label()) {
                    use commands::app::{close_behavior, decide_close, quit_in_background, tray_ready, CloseAction};
                    api.prevent_close();
                    match decide_close(close_behavior(), tray_ready()) {
                        CloseAction::Hide => {
                            let _ = window.hide();
                        }
                        CloseAction::Quit => quit_in_background(app),
                        CloseAction::Ask => {
                            // 窗口可能已被藏起（极少见）：先亮出来再问，不然卡片没人看得见
                            let _ = window.show();
                            let _ = window.set_focus();
                            let target = tauri::EventTarget::webview_window(window.label());
                            if let Err(e) = app.emit_to(target, "close-requested", ()) {
                                tracing::warn!("close-requested emit failed: {e}；按收进托盘处理");
                                let _ = window.hide();
                            }
                        }
                    }
                }
            }
            if let tauri::WindowEvent::Focused(true) = event {
                window.app_handle().state::<host_window::HostWindows>().note_focus(window.label());
            }
            // Host 窗口关掉 = 真关（不进托盘）：解绑，必要时断开那台 Host
            if let tauri::WindowEvent::Destroyed = event {
                host_window::on_window_destroyed(window.app_handle(), window.label());
            }
        })
        // 内嵌浏览器：平台引擎（Windows=Webview2Engine）+ 领域视图注册表。
        .manage(std::sync::Arc::new(browser::adapter::PlatformEngine::new()))
        .manage(browser::state::BrowserState::new())
        .setup(move |app| {
            // 本机 Host 核心：与 Tauri 共享同一个活动工作区实例；事件经 Tauri 广播。
            app.manage(aide_core::Core::new(
                std::sync::Arc::clone(&workspace_state),
                std::sync::Arc::clone(&settings_service),
                std::sync::Arc::new(host_door::TauriSink(app.handle().clone())),
                std::sync::Arc::new(host_door::DesktopResources(app.handle().clone())),
            ));
            app.state::<std::sync::Arc<settings::SettingsService>>()
                .initialize_blocking()
                .map_err(|error| std::io::Error::other(error.to_string()))?;

            // 远程 Host 连接：manage 需要 AppHandle，只能在 setup 内注册。
            remote_workspace::manage(app);
            media::manage(app.handle());

            // 电脑操作执行器（aide-computer）：本机与远程 Host 的 agent 都由它操作这台电脑。
            runtime::computer_agent::manage(app.handle());

            // Create the main window programmatically so we can set file_drop_enabled = false.
            // On Windows, Tauri's built-in OLE Drop Target intercepts all drag-and-drop messages
            // at the Win32 level before WebView2 sees them, which prevents HTML5 dragover /
            // drop events from firing inside the WebView.  Disabling it lets WebView2 handle
            // drag-and-drop natively.  This setting cannot be applied via tauri.conf.json in
            // Tauri v2, so we must use the builder API.
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Aide")
            .inner_size(1400.0, 900.0)
            .min_inner_size(900.0, 600.0)
            .center()
            .decorations(false)
            // 托盘化后 window-state 不再持久化/恢复 VISIBLE（会把「隐藏到托盘」
            // 存成 visible=false，下次启动窗口叫不出来），可见性这里定死。
            .visible(true)
            .disable_drag_drop_handler()
            .build()?;

            if let Some(main) = app.get_webview_window("main") {
                style_window(&main);
            }

            // 卡死诊断黑匣子 watchdog（须在主窗口创建之后：要解析 HWND）
            diagnostics::start(app.handle());

            // 冻结报告现场完整性自检（仅 dev/诊断包；AIDE_FREEZE_SELFCHECK=<ms>）
            // ——注入真冻结后审报告，退出码即 verdict。见 selfcheck.rs 注释。
            #[cfg(any(debug_assertions, feature = "devtools"))]
            diagnostics::selfcheck::selfcheck_on_startup(app.handle());

            // 本机 Host 启动引导第二段（provider 迁移 / agent runtime / 自动化 / 内置插件）——与
            // aide-host serve 共用同一份（aide_core::host）。GUI 侧钩子（内嵌浏览器 / 冻结诊断）
            // 必须先挂上，runtime 起来后的第一条事件就要经过它。
            {
                let core = app.state::<std::sync::Arc<aide_core::Core>>().inner().clone();
                core.runtime
                    .set_hooks(Box::new(runtime::hooks::DesktopAgentHooks(app.handle().clone())));
                // 手机网关（Aide Link）：dev 构建默认不连中继，见 `relay_allowed_in_this_build`
                core.link.set_relay_allowed(relay_allowed_in_this_build());
                tauri::async_runtime::spawn(async move { aide_core::host::start(&core) });
            }

            // 冷启动带参：首次即被 `aide.exe <path>` 唤起时，single-instance 回调
            // 不会触发（首个实例），这里把路径暂存到 PendingOpenFile，前端 mount
            // 时通过 consume_pending_open_file 取走兜底；同时只投给本机窗口一份
            // （路径是本机文件，远程窗口读不到），若前端已就绪也能直接收到。
            if let Some(p) = std::env::args().nth(1) {
                if PathBuf::from(&p).is_file() {
                    if let Ok(mut g) = app.state::<PendingOpenFile>().0.lock() {
                        *g = Some(p.clone());
                    }
                    host_window::open_local_file(app.handle(), &p);
                }
            }

            // 托盘：点 X 隐藏窗口后的唯一出口（左键切换显示 / 右键菜单退出）。
            // 失败只记日志不阻断启动——Linux 缺 libappindicator 时 tray 不可用，
            // 托盘是增强项，不该让整个 app 起不来。
            if let Err(e) = setup_tray(app.handle()) {
                tracing::error!("tray setup failed: {e}（点 X 将退化为直接退出）");
            }

            Ok(())
        })
        // 分派链包在命令表外面：Host 窗口的 core 命令转发给它那台 Host（host_door::forward），
        // 本机窗口的 core 命令进程内直调（host_door::dispatch），其余交给 Tauri 命令表。
        .invoke_handler({
            let commands: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
                Box::new(tauri::generate_handler![
            commands::browser::browser_create,
            commands::browser::browser_navigate,
            commands::browser::browser_set_bounds,
            commands::browser::browser_set_displayed,
            commands::browser::browser_views_list,
            commands::browser::browser_go_back,
            commands::browser::browser_go_forward,
            commands::browser::browser_close,
            commands::browser::browser_snapshot,
            commands::browser::browser_bookmarks_list,
            commands::browser::browser_bookmarks_add,
            commands::browser::browser_bookmarks_remove,
            commands::browser::browser_bookmarks_move,
            commands::browser::browser_bookmarks_import,
            commands::browser::browser_favicons,
            commands::filesystem::file_open,
            commands::filesystem::file_gui_path,
            commands::file_assoc::consume_pending_open_file,
            commands::file_assoc::register_open_with,
            commands::file_assoc::unregister_open_with,
            commands::file_assoc::set_open_with_extensions,
            commands::filesystem::show_in_explorer,
            // 会话导出：原生另存为，把文本写本机（GUI 侧能力，不进 Host/Link）
            commands::export::save_text_file,
            // 工作区信任（Trusted Workspace）
            commands::settings::notify_send,
            commands::app::get_app_version,
            // 托盘菜单「退出 Aide」的出口。刻意不在 Link 的暴露目录里——手机
            // 不该有把桌面端进程干掉的能力。
            commands::app::quit_app,
            // 应用内更新（桌面外壳自己的能力，不进 Host/Link）：下载 / 取消 / 准备静默安装
            commands::update::update_download,
            commands::update::update_cancel_download,
            commands::update::update_prepare_install,
            // 关闭最后一扇窗口时的行为（询问 / 收进托盘 / 退出）：桌面外壳自己的偏好，不进 Link 目录
            commands::app::get_close_behavior,
            commands::app::set_close_behavior,
            // 侧栏应用：本窗口里某个应用的资源根地址（GUI 能力，资源本身向窗口所连的 Host 取）。
            commands::app_assets::app_frame_base,
            commands::media::media_preview_open,
            commands::media::media_feedback_ack,
            // 侧栏应用 P0 隔离实验（仅 AIDE_APP_PROBE=1 生效）。金丝雀不进 Link 暴露目录。
            commands::app_probe::app_probe_start,
            commands::app_probe::app_probe_canary,
            commands::app_probe::app_probe_hits,
            commands::app_probe::app_probe_report,
            // Customization commands
            // Provider commands
            // Marketplace commands
            // Run configuration commands
            // JDK registry (scan / resolve) — per-project JDK injection
            // Run process lifecycle commands
            // Clipboard paste (files / images) into the Claude TUI
            commands::clipboard::clipboard_read_files,
            commands::clipboard::clipboard_write_files,
            // Workspace FS watching: auto-refresh the file tree on external changes
            commands::clipboard::clipboard_read_image,
            // Stage an externally-dropped OS file to temp (drop-handler fallback
            // when WebView2 doesn't expose File.path)
            // Recent access
            // Chat (Agent SDK)
            // Knowledge base runtime credentials
            // (→ `~/.aide/` 下的凭据文件，名称随构建档位：dev = knowledge.dev.json，release = knowledge.json)
            // Plugin skills scanning
            // Code graph
            // 卡死诊断黑匣子
            diagnostics::log_frontend_error,
            diagnostics::diag_heartbeat,
            diagnostics::diag_freeze_supplement,
            #[cfg(any(debug_assertions, feature = "devtools"))]
            diagnostics::open_devtools,
            // 通知中心持久化
            // 一次性迁移：从用户系统 ~/.claude/ 拷到 Aide 自管理目录
            // LSP built-in
            // 工作区级代码索引开关（每工作区默认关，右侧栏面板读写）
            // 工作区级 JDK（一个工作区一个 JDK，所有运行配置共享）
            commands::lsp_guide::open_lsp_install_guide,
            remote_workspace::remote_ws_targets,
            remote_workspace::remote_ws_connect,
            remote_workspace::remote_ws_disconnect,
            remote_workspace::remote_ws_statuses,
            host_window::open_host_window,
            host_window::switch_window_host,
            host_recents::host_recents_record,
            host_recents::host_recents_list,
            host_recents::host_recents_forget,
            host_window::current_host,
            host_window::window_host,
            host_window::import_local_providers,
            host_window::upload_local_files,
            ]);
            // Host 窗口转发（远程 Host 的 serve）→ 本机 Host 命令表（aide-core）→ 其余 Tauri 命令。
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                match host_door::forward(invoke).and_then(host_door::dispatch) {
                    Some(invoke) => commands(invoke),
                    None => true,
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 托盘：点标题栏 X 隐藏窗口后的唯一出口。
///
/// - 左键单击：显示 ⇄ 隐藏 切换（最高频的恢复动作）
/// - 右键菜单：显示 Aide / 退出 Aide
///
/// `show_menu_on_left_click(false)` 是关键：默认左键也会弹菜单，那样左键切换
/// 这个动作就被吃掉了，只能靠右键菜单恢复。
fn setup_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = MenuItemBuilder::with_id("show", "显示 Aide").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出 Aide").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&show, &quit]).build()?;

    let mut builder = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Aide")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => host_window::show_current_window(app),
            // 退出前必须收常驻子进程（Windows 无级联 kill），收完再 exit(0)。
            "quit" => crate::commands::app::quit_in_background(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                if !tray_click_settled() {
                    return;
                }
                toggle_current_window(tray.app_handle());
            }
            // 双击 = 打开：Windows 的双击是「Up → DoubleClick → 再一个 Up」三个事件，只认 Click 的话
            // 第二个 Up 会把第一个 Up 刚显示的窗口又藏回去（表现为「双击托盘打不开」）。
            TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                tray_click_settled();
                host_window::show_current_window(tray.app_handle());
            }
            _ => {}
        });

    // 图标复用主窗口图标（generate_context! 已内嵌成 Image）。来源按平台分派：
    // Windows 取 bundle.icon 里第一个 .ico，其余平台取第一个 .png。
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    commands::app::mark_tray_ready();
    Ok(())
}

/// 略长于 Windows 默认双击间隔（500ms）。
const TRAY_GESTURE: std::time::Duration = std::time::Duration::from_millis(600);

/// 纯核：距上一次已处理的托盘点击不足一个手势间隔的，视为同一次手势的尾巴（双击里的第二个 Up）。
fn gesture_settled(last: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    last.is_none_or(|t| now.duration_since(t) >= TRAY_GESTURE)
}

/// 托盘左键的去抖：返回 `true` = 该处理这次点击；同时把「现在」记为最近一次托盘手势。
fn tray_click_settled() -> bool {
    use std::sync::{Mutex, OnceLock, PoisonError};
    static LAST: OnceLock<Mutex<Option<std::time::Instant>>> = OnceLock::new();
    let mut last = LAST.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(PoisonError::into_inner);
    let now = std::time::Instant::now();
    let settled = gesture_settled(*last, now);
    *last = Some(now);
    settled
}

/// 左键切换：当前窗口已显示且聚焦 → 隐藏；否则显示并聚焦。
fn toggle_current_window(app: &tauri::AppHandle) {
    if let Some(w) = host_window::current_window(app) {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
            let _ = w.hide();
        } else {
            host_window::show_current_window(app);
        }
    }
}

/// Apply Catppuccin Mocha dark theme to the Windows title bar via DWM.
///
/// 1. Sets the window theme to Dark (→ `DWMWA_USE_IMMERSIVE_DARK_MODE` on Windows).
/// 2. Sets `DWMWA_CAPTION_COLOR` (Win 11) so the title bar matches the app's
///    background (#1e1e2e) instead of generic dark gray.
///
/// 主窗口与 Host 窗口共用（无边框窗口的同一套外观）；非 Windows 为空操作。
pub(crate) fn style_window(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    apply_window_theme(window);
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

#[cfg(target_os = "windows")]
fn apply_window_theme(window: &tauri::WebviewWindow) {
    // Ensure decorations are off (tauri.conf.json sets this, but
    // window-state plugin may have restored stale state — belt-and-suspenders)
    let _ = window.set_decorations(false);

    // Enable dark theme for system dialogs etc.
    let _ = window.set_theme(Some(tauri::Theme::Dark));

    // Enable window shadow for borderless window (decorations: false)
    let _ = window.set_shadow(true);

    // HWND is a newtype struct from the `windows` crate; extract the raw handle
    let hwnd_raw: *mut std::ffi::c_void = match window.hwnd() {
        Ok(h) => h.0,
        Err(_) => return,
    };

    // DWMWA_CAPTION_COLOR = 35 — available since Windows 11 22H2.
    // On older Windows, the call fails silently and we keep the default dark title bar.
    // COLORREF: 0x00BBGGRR → Catppuccin Mocha base #1e1e2e = 0x002e1e1e
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const CATPPUCCIN_BASE: u32 = 0x002e1e1e;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut std::ffi::c_void,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    unsafe {
        let _hr = DwmSetWindowAttribute(
            hwnd_raw,
            DWMWA_CAPTION_COLOR,
            &CATPPUCCIN_BASE as *const u32 as *const std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

#[cfg(test)]
mod tray_gesture_tests {
    use super::{gesture_settled, TRAY_GESTURE};
    use std::time::{Duration, Instant};

    #[test]
    fn a_double_click_is_one_gesture() {
        let t0 = Instant::now();
        // 第一个 Up：之前没有手势 → 处理
        assert!(gesture_settled(None, t0));
        // 双击里的 DoubleClick / 第二个 Up 紧随其后 → 吞掉（否则第二个 Up 把刚显示的窗口又藏回去）
        assert!(!gesture_settled(Some(t0), t0 + Duration::from_millis(120)));
        assert!(!gesture_settled(Some(t0), t0 + Duration::from_millis(450)));
    }

    #[test]
    fn a_later_click_is_a_new_gesture() {
        let t0 = Instant::now();
        assert!(gesture_settled(Some(t0), t0 + TRAY_GESTURE));
        assert!(gesture_settled(Some(t0), t0 + Duration::from_secs(5)));
    }
}
