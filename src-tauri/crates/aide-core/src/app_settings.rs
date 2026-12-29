//! 应用设置（`settings.json` 里的 `settings` 段）与 Host 运行时状态文件 `state.json`。
//!
//! 设置经 [`crate::settings::SettingsService`]（descriptor 体系 + 分层作用域）读写；
//! `state.json` 是应用自记账的运行时状态（非用户偏好），`with_state_mut` 保证读改写原子。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};


use crate::paths::state_path;
use crate::registry::{blocking, Command};
use crate::settings::{SettingsError, SettingsScope, SettingsService};
use crate::{command, Core};

/// 串行化所有 state「读→改→写」临界区的全局锁。单纯的原子写只能防崩溃半截
/// 文件，防不了两个写入方在杀软拖慢 `fs::write` 时互相覆盖——曾导致用户新增的
/// provider 被异步 `refresh_system_default_models` 的陈旧快照覆盖丢失。所有要改
/// state 并写回的命令必须走 `with_state_mut`；纯读用 `load_state`（原子写
/// 保证读到的是完整旧值或新值，不会读到半截）。
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Keybindings {
    #[serde(default = "default_search_open")]
    pub search_open: String,
    /// 聊天区：当前 tab 向右拆分
    #[serde(default = "default_pane_split_right")]
    pub pane_split_right: String,
    /// 聊天区：当前 tab 向下拆分
    #[serde(default = "default_pane_split_down")]
    pub pane_split_down: String,
    /// 聊天区：关闭当前 tab
    #[serde(default = "default_pane_close_tab")]
    pub pane_close_tab: String,
    /// 终端：在当前分屏组新开一张终端中标签
    #[serde(default = "default_terminal_new")]
    pub terminal_new: String,
    /// 终端：终端内查找
    #[serde(default = "default_terminal_search")]
    pub terminal_search: String,
    /// 文件树：重命名选中项
    #[serde(default = "default_file_tree_rename")]
    pub file_tree_rename: String,
    /// 文件树：删除选中项
    #[serde(default = "default_file_tree_delete")]
    pub file_tree_delete: String,
}

impl Default for Keybindings {
    fn default() -> Self {
        Self {
            search_open: default_search_open(),
            pane_split_right: default_pane_split_right(),
            pane_split_down: default_pane_split_down(),
            pane_close_tab: default_pane_close_tab(),
            terminal_new: default_terminal_new(),
            terminal_search: default_terminal_search(),
            file_tree_rename: default_file_tree_rename(),
            file_tree_delete: default_file_tree_delete(),
        }
    }
}

fn default_search_open() -> String {
    "Ctrl+P".to_string()
}
fn default_pane_split_right() -> String {
    "Ctrl+\\".to_string()
}
fn default_pane_split_down() -> String {
    "Ctrl+Shift+\\".to_string()
}
fn default_pane_close_tab() -> String {
    "Ctrl+W".to_string()
}
fn default_terminal_new() -> String {
    "Ctrl+`".to_string()
}
fn default_terminal_search() -> String {
    "Ctrl+F".to_string()
}
fn default_file_tree_rename() -> String {
    "F2".to_string()
}
fn default_file_tree_delete() -> String {
    "Delete".to_string()
}


/// 用户在全局设置里对某语言 LSP server 的显式覆盖（"用这个二进制 + 这些参数"）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, Default)]
pub struct ServerOverride {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
}

/// 全局 LSP 设置：按 language id 覆盖 server 二进制路径。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, Default)]
pub struct LspSettings {
    /// key = language id（"rust"/"typescript"/...），值 = 显式覆盖。
    #[serde(default)]
    pub servers: std::collections::HashMap<String, ServerOverride>,
    /// 语言服务器空闲多少分钟后休眠（停进程、开关不变、用到即唤醒）。缺省 30；0 = 永不休眠。
    #[serde(default, rename = "idleSleepMinutes", skip_serializing_if = "Option::is_none")]
    pub idle_sleep_minutes: Option<u32>,
}

/// 空闲休眠的缺省分钟数（见 `LspSettings::idle_sleep_minutes`）。
pub const DEFAULT_LSP_IDLE_SLEEP_MINUTES: u32 = 30;

/// Vim 键位映射条目（VSCodeVim 风格）：一个「按键（或键序列）→ 目标」。
/// 目标以 ":" 开头 = 内置 ex 命令（:w/:wq/:q/:q!，单键生效），否则 = vim 键
/// 序列（如 "<Esc>" / "gg"，多键 "jj" 由 vim-core partial-wait 处理）。
/// 前端 opaque 数据（录制/编辑/应用全在前端），Rust 只存取。
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct VimBinding {
    #[serde(default)]
    pub keys: String,
    #[serde(default)]
    pub to: String,
}

/// Vim 键位映射：normal/insert/visual 三模式各自的映射表。前端 opaque 数据。
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct VimBindings {
    #[serde(default)]
    pub normal: Vec<VimBinding>,
    #[serde(default)]
    pub insert: Vec<VimBinding>,
    #[serde(default)]
    pub visual: Vec<VimBinding>,
}

/// 代码编辑器设置（缩进、vim 模式开关与键位映射）。缩进字符固定为 Tab，
/// 缩进格数控制 Tab 显示列宽。vim 数据前端 opaque（录制/编辑/应用全在前端），
/// Rust 只存取——**editor 的未知字段会被 serde 丢弃**，新增编辑器设置必须
/// 在这里声明字段，否则「set_settings 落盘成功、get_settings 读回丢字段」
/// （曾导致 vimMode 重启回 false）。
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EditorSettings {
    /// Tab 字符的显示列宽（回车自动缩进与 Tab 键每层插入一个 \t），默认 4。
    #[serde(default = "default_indent_size")]
    pub indent_size: u32,
    /// Vim 模式总开关（@replit/codemirror-vim），默认关。
    #[serde(default)]
    pub vim_mode: bool,
    /// Vim 键位映射（normal/insert/visual 三表），默认全空。
    #[serde(default)]
    pub vim_keybindings: VimBindings,
}

fn default_indent_size() -> u32 {
    4
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            indent_size: 4,
            vim_mode: false,
            vim_keybindings: VimBindings::default(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_font_size")]
    pub font_size: u32,
    /// 界面字体（font-family 栈）：控制界面正文（按钮/标签/面板）与聊天区。
    /// 默认与编辑器/终端同栈；前端在未设置（默认栈字面量）时让 UI 正文保持 Inter。
    #[serde(default = "default_font_family")]
    pub font_family: String,
    /// 文件编辑器字体（font-family 栈）。空 = 未设置，前端回退 font_family。
    #[serde(default)]
    pub editor_font_family: String,
    /// 工作台终端字体（font-family 栈）。空 = 未设置，前端回退 font_family。
    #[serde(default)]
    pub terminal_font_family: String,
    #[serde(default = "default_notifications_enabled")]
    pub notifications_enabled: bool,
    /// 对话里显示 agent 的思考内容。默认关：模型照常思考，界面只在思考期间留一行
    /// 「正在思考…」。纯显示开关，不影响请求。
    #[serde(default)]
    pub show_thinking: bool,
    /// （原「启用思考」设置项已删除，2026-09-19；旧配置里残留的 `thinkingEnabled`
    /// 键会被 serde 忽略，下次写盘自然消失。思考现在恒开。）
    /// 输出样式（Claude Code 内置样式名，见 DEFAULT_OUTPUT_STYLE 说明）。空串 =
    /// 未设置，按默认处理。生效时机：值随每条 send 下发，但
    /// sidecar 只在**新建会话**（建 query）时落地——改动对已在跑的会话无效。
    #[serde(default = "default_output_style")]
    pub output_style: String,
    #[serde(default)]
    pub proxy: String,
    #[serde(default)]
    pub shell_path: String,
    #[serde(default)]
    pub workbench_height: u32,
    #[serde(default)]
    pub keybindings: Keybindings,
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 已注册到 Windows「打开方式」的扩展名（小写、无前导点）。
    /// 持久化于此，`set_open_with_extensions` 负责同步注册表。
    #[serde(default)]
    pub open_with_extensions: Vec<String>,
    /// 「最近访问」每类列表保留条数（会话与文件共用），默认 10。
    #[serde(default = "default_recent_limit")]
    pub recent_limit: u32,
    /// 聊天区分屏布局快照——前端不透明数据，Rust 只负责存取。界面状态，落 state.json
    /// （见 [`UI_STATE_KEYS`]，下面的 workbench_height / jdk_prompt_dismissed /
    /// left_sidebar_pinned / onboarded 同此）。
    #[serde(default)]
    pub pane_layouts: Value,
    /// 已启用的固定市场源 source_id 列表（默认空；前端首次进入可写默认两条）。
    #[serde(default)]
    pub enabled_marketplaces: Vec<String>,
    /// 已装插件的启用开关：key = "<plugin>@<market>"。
    #[serde(default)]
    pub enabled_plugins: std::collections::BTreeMap<String, bool>,
    /// JDK 注册表：本机已登记的 JDK（扫描 + 手动添加），供运行配置按项目选
    /// JDK 版本。机器级资源（非按工作区）。前端 settings 管理；Rust 只存取。
    #[serde(default)]
    pub jdk_registry: Vec<crate::commands::jdk::JdkEntry>,
    /// 「检测到 Java 项目但运行配置未选 JDK」提示的「稍后」关闭记录——按工作区
    /// 路径键控。落盘到 settings.json（非 localStorage），重启不丢。Rust 只存取，
    /// 语义/判定全在前端。一旦该工作区任一 Java 运行配置选了 JDK，前端即不再提示。
    #[serde(default)]
    pub jdk_prompt_dismissed: Vec<String>,
    /// 左侧会话栏「钉子」固定状态：false（默认）= QQ 式自动隐藏（贴左边缘悬浮
    /// 滑出、覆盖内容），true = 常驻 dock 推开内容。纯 UI 状态，Rust 只存取。
    #[serde(default)]
    pub left_sidebar_pinned: bool,
    /// 侧栏「项目」置顶列表：工作区 key（编码路径）。前端把置顶项目排到最前、
    /// 折叠时恒露出；用户显式声明，落 settings.json。Rust 只存取。
    #[serde(default)]
    pub pinned_projects: Vec<String>,
    /// 右侧窄标签列宽度（px）；0 = 未设，前端用默认（宽屏 340、窄屏 210）。
    /// 拖出来的界面状态，落 state.json（见 [`UI_STATE_KEYS`]）。
    #[serde(default)]
    pub narrow_dock_width: u32,
    /// 侧栏会话列表样式："card"（渐变卡片，默认）/ "row"（行式）。
    /// 纯 UI 皮肤开关，Rust 只存取。
    #[serde(default = "default_session_list_style")]
    pub session_list_style: String,
    /// 首次安装引导是否已完成。首启动若为 false 则前端弹全屏向导；完成/「跳过引导」后置 true，不再二次弹。
    /// 存于 values.settings.onboarded（set_settings 落盘路径与描述符 settings.onboarded 对齐）。
    #[serde(default)]
    pub onboarded: bool,
    /// 全局 LSP 设置：按 language id 覆盖 server 二进制路径。
    #[serde(default)]
    pub lsp: LspSettings,
    /// 代码编辑器设置（缩进等）。默认 4 空格缩进。前端 settings 管理；Rust 只存取。
    #[serde(default)]
    pub editor: EditorSettings,
    /// 手机网关（Aide Link）的设置：中继地址与远程会话默认权限模式。启停与配对状态不在设置里，在 Host 的密钥库
    /// （`link/`）。旧版的 `enabled` / `deviceId` 随旧网关退役而删除（文件里残留的同名键被忽略）。
    #[serde(default)]
    pub remote: RemoteSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSettings {
    #[serde(default = "default_remote_permission_mode")]
    pub permission_mode: String,
}

// 手动 Default（非 derive）：AppSettings.remote 字段缺失时 serde 用
// RemoteSettings::default()，derive 的 Default 不会调用
// default_remote_permission_mode，permission_mode 会落成 ""。
impl Default for RemoteSettings {
    fn default() -> Self {
        Self {
            permission_mode: default_remote_permission_mode(),
        }
    }
}

fn default_remote_permission_mode() -> String {
    "auto".to_string()
}

fn default_font_size() -> u32 {
    14
}
fn default_font_family() -> String {
    // 与前端 utils/fonts.ts UI_FONT_STACK 保持一致：界面默认跟随系统 UI 字体
    // （Windows 11 = Segoe UI Variable + 微软雅黑 UI）。中文回退必须显式垫在
    // 西文字体之后，否则 WebView2 会把中文落到宋体（控制台风格的老字体）。
    // 代码/编辑器/终端的等宽栈另见前端 MONO_FONT_STACK。
    "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Ubuntu', 'Droid Sans', 'Helvetica Neue', Arial, sans-serif".to_string()
}
fn default_notifications_enabled() -> bool {
    true
}
/// 输出样式的唯一真相源：serde 默认值与 chat.rs 读设置失败时的兜底共用同一常量。
/// 取值是 Claude Code 内置样式名——"default"（不改变默认行为）/ "Proactive" /
/// "Concise" / "Explanatory" / "Learning"。自定义样式走插件通道（plugin 的
/// output-styles 目录），不在本字段的值域内。
pub const DEFAULT_OUTPUT_STYLE: &str = "default";

fn default_output_style() -> String {
    DEFAULT_OUTPUT_STYLE.to_string()
}
fn default_theme() -> String {
    "glass".to_string()
}
fn default_recent_limit() -> u32 {
    10
}
fn default_session_list_style() -> String {
    "card".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            font_size: default_font_size(),
            font_family: default_font_family(),
            editor_font_family: String::new(),
            terminal_font_family: String::new(),
            notifications_enabled: default_notifications_enabled(),
            show_thinking: false,
            output_style: default_output_style(),
            proxy: String::new(),
            shell_path: String::new(),
            workbench_height: 0,
            keybindings: Keybindings::default(),
            theme: default_theme(),
            open_with_extensions: Vec::new(),
            recent_limit: default_recent_limit(),
            pane_layouts: Value::Null,
            enabled_marketplaces: Vec::new(),
            enabled_plugins: std::collections::BTreeMap::new(),
            jdk_registry: Vec::new(),
            jdk_prompt_dismissed: Vec::new(),
            left_sidebar_pinned: false,
            pinned_projects: Vec::new(),
            narrow_dock_width: 0,
            session_list_style: default_session_list_style(),
            onboarded: false,
            lsp: LspSettings::default(),
            editor: EditorSettings::default(),
            remote: RemoteSettings::default(),
        }
    }
}

/// Read the state JSON (`state.json`). Returns Value::Null if the file doesn't exist.
///
/// 纯读不取锁——`save_state` 走 temp+rename 原子替换，读到的要么是完整的旧值
/// 要么是完整的新值，绝不会读到半截。要改并写回必须用 `with_state_mut`。
pub fn load_state() -> Value {
    load_json_at(&state_path())
}

/// Write the state JSON back to disk atomically（temp + rename）。
///
/// 崩溃/强杀不会留下半截损坏的 state.json——原文件只在 rename 成功的一刻被
/// 替换。杀软锁定目标文件时 rename 重试几次（锁通常瞬态）；仍失败则保留原文件
/// 并报错，最坏是本次改动没保存，而不是把整个 state 写坏。**不取锁**——并发
/// 安全由 `with_state_mut` 在外层临界区保证；直接成对调用 `load_state` +
/// `save_state` 是不安全的，应改用 `with_state_mut`。
pub fn save_state(v: &Value) -> Result<(), String> {
    save_json_at(&state_path(), v)
}

fn load_json_at(path: &Path) -> Value {
    if path.exists() {
        if let Ok(content) = fs::read_to_string(path) {
            if let Ok(v) = serde_json::from_str::<Value>(&content) {
                return v;
            }
        }
    }
    Value::Null
}

fn save_json_at(path: &Path, v: &Value) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| "state path has no parent".to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create state dir: {}", e))?;
    let json = serde_json::to_string_pretty(v).map_err(|e| format!("Serialize state: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    // 先写临时文件——失败说明磁盘/权限问题，不碰原文件。
    fs::write(&tmp, &json).map_err(|e| format!("Failed to write state temp: {}", e))?;
    if let Err(e) = persist_file(&tmp, path) {
        // rename 始终失败：清理临时文件，原文件未动。
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// 原子替换：同文件系统 rename 是原子的。Windows 上杀软锁目标文件时 rename
/// 失败，重试几次（锁通常瞬态）；都失败则保留原文件。
pub fn persist_file(tmp: &Path, dest: &Path) -> Result<(), String> {
    if let Err(e) = fs::rename(tmp, dest) {
        #[cfg(windows)]
        {
            for _ in 0..4 {
                std::thread::sleep(std::time::Duration::from_millis(30));
                if fs::rename(tmp, dest).is_ok() {
                    return Ok(());
                }
            }
        }
        return Err(format!(
            "Failed to atomically replace config (file may be locked by antivirus): {}",
            e
        ));
    }
    Ok(())
}

/// 在一把全局锁内完成 load → modify → save，把「读旧值→改→写回」做成临界区。
/// 防止两个 state 写入方在杀软拖慢写盘时互相覆盖（曾导致新增的 provider 被异步
/// refresh 的陈旧快照覆盖丢失）。闭包返回的值原样透传。`state` 为空时初始化为
/// `{}`，闭包可直接 `state["key"] = ...`。
pub fn with_state_mut<F, R>(f: F) -> Result<R, String>
where
    F: FnOnce(&mut Value) -> Result<R, String>,
{
    let _guard = CONFIG_LOCK.lock().map_err(|e| e.to_string())?;
    let mut state = load_state_for_update(&state_path())?;
    let r = f(&mut state)?;
    save_state(&state)?;
    Ok(r)
}

/// 「改并写回」用的读：只有**文件真不在**才从 `{}` 起步。文件在却读不出来（杀软/索引器
/// 瞬时占用）时重试几次，仍失败就报错、本次改动不落盘——绝不能把「暂时读不到」当成
/// 「空状态」写回去，那会把工作区登记、信任、布局一并清掉（settings.json 2026-10-14
/// 就是这样被整份重置的）。内容损坏则留一份 `.corrupt` 副本再从空白开始。
fn load_state_for_update(path: &Path) -> Result<Value, String> {
    let mut last_error = String::new();
    for attempt in 0..5 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        match fs::read_to_string(path) {
            Ok(content) if content.trim().is_empty() => return Ok(serde_json::json!({})),
            Ok(content) => {
                return Ok(match serde_json::from_str::<Value>(&content) {
                    Ok(Value::Null) => serde_json::json!({}),
                    Ok(v) => v,
                    Err(e) => {
                        let backup = path.with_extension("json.corrupt");
                        let _ = fs::write(&backup, &content);
                        tracing::warn!(path = %path.display(), error = %e, backup = %backup.display(), "state file is corrupt; starting from an empty state");
                        serde_json::json!({})
                    }
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(serde_json::json!({})),
            Err(e) => last_error = e.to_string(),
        }
    }
    Err(format!("{}: unreadable, state not modified: {last_error}", path.display()))
}

/// **设置 vs 状态的边界**（`settings.json` vs `state.json`）：
/// - 设置 = 用户**声明**的偏好：在设置界面里明确选的，换台机器值得原样带走，
///   「恢复默认」对它有意义（主题、字体、代理、快捷键、供应商、插件开关…）。
/// - 状态 = 应用**用出来**的记录：界面停在哪、拖到多大、哪条提示点过「稍后」、
///   引导走完没有。用户从不为它打开设置页，丢了只是回到初始样子。
///
/// 下面这几项按这条线属于状态，落在 `state.json` 的 `ui` 对象里。对前端的契约不变——
/// 仍随 `get_settings` / `set_settings` 的同名字段进出（[`AppSettings`] 只是进出口），
/// 换的只是落点：高频的界面记录不再去碰存着供应商的那份文档。
/// 新增字段先过这条线；属于状态的加进本表，**不要**加设置描述符。
pub const UI_STATE_KEYS: &[&str] = &[
    // 分屏与标签布局：开关标签、切聚焦就变，500ms 一存
    "paneLayouts",
    // 底部工作台高度：拖出来的
    "workbenchHeight",
    // 侧栏钉住与否：界面当前形态
    "leftSidebarPinned",
    // 右侧窄标签列宽度：拖出来的
    "narrowDockWidth",
    // 「检测到 Java 项目」提示点过「稍后」的工作区
    "jdkPromptDismissed",
    // 首次引导走完没有（与 state.json 里的 claudeMigrationDone 同类）
    "onboarded",
];

const UI_STATE_ROOT: &str = "ui";

/// 从 `set_settings` 入参里摘出属于状态的项（入参里剩下的才是设置）。
fn split_ui_state(incoming: &mut serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    UI_STATE_KEYS
        .iter()
        .filter_map(|key| Some((key.to_string(), incoming.remove(*key)?)))
        .collect()
}

fn write_ui_state(state: &mut Value, entries: serde_json::Map<String, Value>) {
    if !state[UI_STATE_ROOT].is_object() {
        state[UI_STATE_ROOT] = serde_json::json!({});
    }
    for (key, value) in entries {
        state[UI_STATE_ROOT][key] = value;
    }
}

/// 把 state.json 里的界面状态盖到给前端的设置视图上。state 里没有的项保留原值
/// （= 旧版本留在 settings.json 里的，或默认值）——迁移没跑成也读得到。
fn overlay_ui_state(settings: &mut Value, state: &Value) {
    let (Some(target), Some(ui)) = (settings.as_object_mut(), state[UI_STATE_ROOT].as_object())
    else {
        return;
    };
    for key in UI_STATE_KEYS {
        if let Some(value) = ui.get(*key).filter(|v| !v.is_null()) {
            target.insert(key.to_string(), value.clone());
        }
    }
}

/// 旧版本存在 settings.json 里的界面状态 → state.json（state 已有的不覆盖）。
/// 返回旧文档里是否还留着这些键（调用方据此决定要不要清）。
fn adopt_legacy_ui_state(state: &mut Value, legacy_settings: &serde_json::Map<String, Value>) -> bool {
    let mut legacy = legacy_settings.clone();
    let mut found = split_ui_state(&mut legacy);
    let present = !found.is_empty();
    found.retain(|key, value| !value.is_null() && state[UI_STATE_ROOT].get(key).is_none());
    write_ui_state(state, found);
    present
}

/// 一次性迁移（幂等，Host 启动时调）：界面状态搬出 settings.json。先落 state.json，
/// 成功后才从设置文档里删——中途失败最坏是两边都有，读取以 state 为准，下次启动再清。
pub fn migrate_ui_state_out_of_settings(service: &SettingsService) -> Result<(), String> {
    let legacy = service
        .effective_document_blocking(None)
        .map_err(|error| error.to_string())?
        .values
        .get("settings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if !UI_STATE_KEYS.iter().any(|key| legacy.contains_key(*key)) {
        return Ok(());
    }
    with_state_mut(|state| {
        adopt_legacy_ui_state(state, &legacy);
        Ok(())
    })?;
    service
        .mutate_scope_blocking(SettingsScope::User, None, |document| {
            if let Some(target) = document.values.get_mut("settings").and_then(Value::as_object_mut) {
                for key in UI_STATE_KEYS {
                    target.remove(*key);
                }
            }
            Ok(())
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// 给前端的设置视图：设置文档 + state.json 里的界面状态。
fn settings_view(service: &SettingsService) -> Result<AppSettings, String> {
    let effective = service
        .effective_document_blocking(None)
        .map_err(|error| error.to_string())?;
    let mut value = effective
        .values
        .get("settings")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    overlay_ui_state(&mut value, &load_state());
    serde_json::from_value(value).map_err(|error| format!("Failed to deserialize settings: {error}"))
}

pub fn public_settings(service: &SettingsService) -> Result<AppSettings, String> {
    let effective = service
        .effective_document_blocking(None)
        .map_err(|error| error.to_string())?;
    let value = effective
        .values
        .get("settings")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    serde_json::from_value(value).map_err(|error| format!("Failed to deserialize settings: {error}"))
}

pub static COMMANDS: &[Command] = &[
    command!("get_settings", get_settings),
    command!("set_settings", set_settings),
];

async fn get_settings(core: Arc<Core>, _: crate::commands::NoArgs) -> Result<AppSettings, String> {
    blocking(move || settings_view(&core.settings)).await
}

#[derive(Deserialize)]
pub struct SetSettingsArgs {
    settings: Value,
}

async fn set_settings(core: Arc<Core>, a: SetSettingsArgs) -> Result<(), String> {
    blocking(move || {
        let service = &core.settings;
        let mut incoming = a.settings;
        let fields = incoming
            .as_object_mut()
            .ok_or_else(|| "settings must be an object".to_string())?;
        // 界面状态走 state.json；只动了它的话，settings.json 一个字节都不碰。
        let ui_state = split_ui_state(fields);
        if !ui_state.is_empty() {
            with_state_mut(move |state| {
                write_ui_state(state, ui_state);
                Ok(())
            })?;
        }
        if fields.is_empty() {
            return Ok(());
        }
        service
            .mutate_scope_blocking(SettingsScope::User, None, |document| {
                let target = document
                    .values
                    .entry("settings".to_string())
                    .or_insert_with(|| serde_json::json!({}));
                let target = target.as_object_mut().ok_or_else(|| {
                    SettingsError::Validation("settings must be an object".to_string())
                })?;
                for (key, value) in incoming.as_object().ok_or_else(|| {
                    SettingsError::Validation("settings must be an object".to_string())
                })? {
                    target.insert(key.clone(), value.clone());
                }
                Ok(())
            })
            .map(|_| ())
            .map_err(|error| error.to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_tmp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("aide_seed_test_{}", name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn set_settings_input_splits_into_ui_state_and_real_settings() {
        let mut incoming = serde_json::json!({
            "paneLayouts": {"__global__": {}}, "workbenchHeight": 320, "theme": "glass"
        });
        let ui = split_ui_state(incoming.as_object_mut().unwrap());
        assert_eq!(ui.len(), 2);
        assert_eq!(incoming, serde_json::json!({"theme": "glass"}));

        let mut state = serde_json::json!({"workspaces": ["a"]});
        write_ui_state(&mut state, ui);
        assert_eq!(state["ui"]["workbenchHeight"], 320);
        assert_eq!(state["workspaces"][0], "a");
    }

    #[test]
    fn settings_view_prefers_state_and_falls_back_to_the_legacy_value() {
        // onboarded 只在旧设置文档里、leftSidebarPinned 两边都有：state 赢，没有的沿用旧值。
        let mut view = serde_json::json!({"onboarded": true, "leftSidebarPinned": false, "theme": "glass"});
        overlay_ui_state(&mut view, &serde_json::json!({"ui": {"leftSidebarPinned": true, "theme": "x"}}));
        assert_eq!(view, serde_json::json!({"onboarded": true, "leftSidebarPinned": true, "theme": "glass"}));
    }

    #[test]
    fn narrow_dock_width_is_ui_state_and_round_trips_camel_case() {
        let mut incoming = serde_json::json!({"narrowDockWidth": 360, "theme": "glass"});
        let ui = split_ui_state(incoming.as_object_mut().unwrap());
        assert_eq!(ui.get("narrowDockWidth"), Some(&serde_json::json!(360)));
        assert_eq!(incoming, serde_json::json!({"theme": "glass"}));

        // Rust 结构体漏声明会让 serde 静默丢字段（重启回默认）——必须 round-trip 得住。
        let s: AppSettings = serde_json::from_str(r#"{"narrowDockWidth":360}"#).unwrap();
        assert_eq!(s.narrow_dock_width, 360);
        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"narrowDockWidth\":360"), "{out}");
    }

    #[test]
    fn legacy_ui_state_is_adopted_without_overwriting_newer_state() {
        let legacy = serde_json::json!({"onboarded": true, "workbenchHeight": 100, "theme": "glass"});
        let mut state = serde_json::json!({"ui": {"workbenchHeight": 400}});
        assert!(adopt_legacy_ui_state(&mut state, legacy.as_object().unwrap()));
        assert_eq!(state, serde_json::json!({"ui": {"workbenchHeight": 400, "onboarded": true}}));
        let none = serde_json::json!({"theme": "glass"});
        assert!(!adopt_legacy_ui_state(&mut state, none.as_object().unwrap()));
    }

    #[test]
    fn state_read_for_update_starts_empty_only_when_the_file_is_absent() {
        let tmp = seed_tmp("read_for_update");
        let path = tmp.join("state.json");
        assert_eq!(load_state_for_update(&path).unwrap(), serde_json::json!({}));
        fs::write(&path, r#"{"workspaces":["a"]}"#).unwrap();
        assert_eq!(load_state_for_update(&path).unwrap()["workspaces"][0], "a");
    }

    #[test]
    fn state_read_for_update_refuses_an_unreadable_file_instead_of_resetting_it() {
        // 目录占着这个路径 = 「在，但读不出来」：必须报错，不能当空状态写回去。
        let tmp = seed_tmp("read_for_update_unreadable");
        let path = tmp.join("state.json");
        fs::create_dir_all(&path).unwrap();
        assert!(load_state_for_update(&path).is_err());
    }

    #[test]
    fn state_read_for_update_keeps_a_copy_of_a_corrupt_file() {
        let tmp = seed_tmp("read_for_update_corrupt");
        let path = tmp.join("state.json");
        fs::write(&path, "{ not json").unwrap();
        assert_eq!(load_state_for_update(&path).unwrap(), serde_json::json!({}));
        assert_eq!(fs::read_to_string(tmp.join("state.json.corrupt")).unwrap(), "{ not json");
    }

    /// `set_settings` 收的是 `serde_json::Value`，Tauri 不转换 Value 内部 key，
    /// 前端发 camelCase 就以 camelCase 落盘。`AppSettings` 用 `rename_all = "camelCase"`
    /// 后，`get_settings` 必须能按 camelCase 反序列化多词字段，且再序列化仍出 camelCase。
    #[test]
    fn app_settings_round_trips_camel_case() {
        let json = r#"{
            "fontSize": 16,
            "fontFamily": "mono",
            "notificationsEnabled": false,
            "proxy": "p",
            "shellPath": "s",
            "workbenchHeight": 100,
            "keybindings": { "searchOpen": "Ctrl+P" },
            "theme": "warm-dark",
            "openWithExtensions": [".rs"],
            "recentLimit": 3
        }"#;
        let s: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(s.font_size, 16);
        assert_eq!(s.workbench_height, 100);
        assert_eq!(s.recent_limit, 3);
        assert_eq!(s.open_with_extensions, vec![".rs".to_string()]);
        assert_eq!(s.keybindings.search_open, "Ctrl+P");

        // 再序列化必须仍是 camelCase（前端按 camelCase 读）
        let out = serde_json::to_string(&s).unwrap();
        assert!(
            out.contains("\"fontSize\":16"),
            "fontSize key must be camelCase: {out}"
        );
        assert!(out.contains("\"workbenchHeight\":100"), "{out}");
        assert!(out.contains("\"recentLimit\":3"), "{out}");
        assert!(out.contains("\"openWithExtensions\""), "{out}");
        assert!(out.contains("\"searchOpen\":\"Ctrl+P\""), "{out}");
        // 不应出现 snake_case 多词键
        assert!(!out.contains("font_size"));
        assert!(!out.contains("workbench_height"));
        assert!(!out.contains("recent_limit"));
    }

    /// Vim 设置随 AppSettings 落盘/读取：vimMode/vimKeybindings camelCase 一致、
    /// 缺字段回填默认。核心回归：serde 未知字段会被静默丢弃——editor 的新字段
    /// 若只在前端加而 Rust EditorSettings 漏声明，set_settings 落盘成功但
    /// get_settings 读回丢字段（vimMode 曾因此重启回 false）。
    #[test]
    fn editor_vim_settings_round_trip_and_default() {
        // 缺 editor 块 → 默认（缩进 4、vim 关、三表空）
        let s: AppSettings = serde_json::from_str(r#"{"fontSize":14}"#).unwrap();
        assert_eq!(s.editor.indent_size, 4);
        assert!(!s.editor.vim_mode);
        assert!(s.editor.vim_keybindings.normal.is_empty());
        assert!(s.editor.vim_keybindings.insert.is_empty());
        assert!(s.editor.vim_keybindings.visual.is_empty());

        // 完整 vim 配置 round-trip（用户真实落盘形态：insert 模式 jj → <Esc>）
        let json = r#"{
            "fontSize": 14,
            "editor": {
                "indentSize": 5,
                "vimMode": true,
                "vimKeybindings": {
                    "normal": [],
                    "insert": [{ "keys": "jj", "to": "<Esc>" }],
                    "visual": []
                }
            }
        }"#;
        let s: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(s.editor.indent_size, 5);
        assert!(s.editor.vim_mode);
        assert_eq!(s.editor.vim_keybindings.insert.len(), 1);
        assert_eq!(s.editor.vim_keybindings.insert[0].keys, "jj");
        assert_eq!(s.editor.vim_keybindings.insert[0].to, "<Esc>");

        // 再序列化必须仍是 camelCase（前端按 camelCase 读）
        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"vimMode\":true"), "{out}");
        assert!(out.contains("\"vimKeybindings\""), "{out}");
        assert!(out.contains("\"keys\":\"jj\""), "{out}");
        assert!(out.contains("\"to\":\"<Esc>\""), "{out}");
    }

    /// 市场源启用字段 round-trip + 缺省回填。
    #[test]
    fn marketplace_enabled_fields_round_trip() {
        let json = r#"{"fontSize":14,"enabledMarketplaces":["claude-plugins-official"],"enabledPlugins":{"github@claude-plugins-official":true}}"#;
        let s: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(s.enabled_marketplaces, vec!["claude-plugins-official"]);
        assert_eq!(
            s.enabled_plugins.get("github@claude-plugins-official"),
            Some(&true)
        );
        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"enabledMarketplaces\""), "{out}");
        assert!(out.contains("\"enabledPlugins\""), "{out}");
        // 缺字段回填默认
        let s2: AppSettings = serde_json::from_str(r#"{"fontSize":14}"#).unwrap();
        assert!(s2.enabled_marketplaces.is_empty());
        assert!(s2.enabled_plugins.is_empty());
    }

    /// JDK 注册表随 AppSettings 落盘/读取，camelCase 一致；缺字段回填空。
    #[test]
    fn jdk_registry_round_trip_and_default() {
        // 缺 jdkRegistry → 默认空
        let s: AppSettings = serde_json::from_str(r#"{"fontSize":14}"#).unwrap();
        assert!(s.jdk_registry.is_empty());

        let json = r#"{
            "fontSize": 14,
            "jdkRegistry": [
                {"name":"jdk-21","version":"21","path":"C:\\Program Files\\Java\\jdk-21"},
                {"name":"jdk-8","version":"8","path":"C:\\Program Files\\Java\\jdk-8"}
            ]
        }"#;
        let s: AppSettings = serde_json::from_str(json).unwrap();
        assert_eq!(s.jdk_registry.len(), 2);
        assert_eq!(s.jdk_registry[0].version, "21");
        assert_eq!(s.jdk_registry[1].name, "jdk-8");

        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"jdkRegistry\""), "{out}");
        assert!(
            out.contains("\"path\":\"C:\\\\Program Files\\\\Java\\\\jdk-21\""),
            "{out}"
        );
    }

    /// 项目置顶列表随 AppSettings 落盘/读取，camelCase 一致；缺字段回填空。
    #[test]
    fn pinned_projects_round_trip_and_default() {
        let s: AppSettings = serde_json::from_str(r#"{"fontSize":14}"#).unwrap();
        assert!(s.pinned_projects.is_empty());

        let s: AppSettings = serde_json::from_str(r#"{"pinnedProjects":["k1","k2"]}"#).unwrap();
        assert_eq!(s.pinned_projects, vec!["k1", "k2"]);
        let out = serde_json::to_string(&s).unwrap();
        assert!(out.contains("\"pinnedProjects\":[\"k1\",\"k2\"]"), "{out}");
    }
}
