# 内置应用试点：把「项目任务」迁成普通 Aide 应用

> 状态：**已实现，未真机验收**（2026-12-24）。自动化测试、类型检查、前端构建通过；真机验收见 §8。前置：[侧栏应用设计](2026-10-09-sidebar-apps-design.md)、[应用平台能力扩展](2026-10-12-app-platform-capabilities-design.md)。
> 这是第一次做「内置面板 → 内置应用」的迁移，所以单出设计；Git、文件树等后续迁移按本文样板做，不再单出设计。
>
> 实现时的小落点（与正文的细微出入）：① `tasks.context` 一并返回 `workspaceRoot`（新建配置的默认工作目录要用它，应用只有 `tasks` 权限、读不到 `workspace.info`）；② `entries[].icon` 字段已校验但 v1 前端统一显示应用图标；③ 弹窗尺寸固定为 660px × `min(560px, 80vh)`；④ **已知行为差异**：旧面板点 ✕ / 遮罩关闭时会自动保存未保存的草稿，新外壳关闭即关闭（只走「保存更改」或运行前自动保存）。

## 1. 问题与目标

内置面板（Git、文件树、项目任务…）现在写死在桌面壳里：＋ 菜单的条目数组、`ChatInputBox` / `useTabOpeners` 的分派、`App.vue` 的全局挂载、各自的状态 composable。每做一块增强都要动壳，也享受不到应用平台的隔离与能力边界。

本次目标：

- 把「项目任务」（会话输入框 ＋ 菜单「打开」分组的运行配置对话框）改造成一个**普通 Aide 应用**：走清单、沙箱 iframe、桥、按 Host 归属那一整套。
- 入口保持在 ＋ 菜单原来的位置，菜单外观与打开后的行为尽量不变；原来的 Vue 面板删除。
- 内置应用随 Aide 版本更新；用户可禁用，覆盖的口径按结构清晰度来定。
- 给后续 Git / 文件树迁移立样板（它们之后直接照做）。

**不在本次范围**：Git、文件树；会话待办「计划」条（`TaskListPanel`，那是会话里的任务进度，不是「项目任务」）；手机端（`app_*` 命令不进 `aide-link` 暴露目录，行为不变）。

## 2. 现状（已对照代码核实）

### 2.1 项目任务现在的链路

| 层 | 现状 |
|---|---|
| 入口 | `ComposerPlusMenu.vue` 的 `OPEN_ITEMS` 写死一项 `{kind:"tasks", label:"项目任务"}`；`ChatInputBox` → `ChatPanel` → `PaneGroup.onOpenTool` → `useTabOpeners.openFromSession(id, "tasks")`，按会话工作区（会话 → 组 → 最近工作区）打开全局对话框 |
| 界面 | `App.vue` 里 `useProjectTasksDialog()` 的 target 挂 `RunConfigsDialog.vue`（660px 宽、`max-height:80vh` 的弹窗）；列表 / 编辑 / 识别结果三层都在这个组件里 |
| 状态 | `useRunConfigs.ts`（配置 CRUD）、`useRunProcess.ts`（运行状态、启动/停止/重启/打包/清理） |
| 数据 | Host 配置目录 `~/.aide/run_configs/<encode_key(wsKey)>.json`，按工作区；读取时自动迁移剥离 per-config `JAVA_HOME` |
| 识别 | `discover_project_tasks(cwd, subdirectory?)`：本地规则扫描 + 把证据分批交给 **Host 的模型运行时（Haiku）** 分析；异步、可能较久；带补扫目录 / 扫描上限 |
| 运行 | `useRunProcess.start`：`check_project_task` 校验 env 文件与必填变量 → `openRunTerminal` 复用/新开中标签终端（session id 固定 `run__<configId>`）→ `wb.attachSession` 拿真实行列 → `run_process_start`（PTY 起整条 shell 命令，注入配置 env、envFile、requiredEnv、工作区级 JDK）；状态由 `pty-exit` 回填；停止走 `run_process_stop` |
| 其它 | 展示工作区级 JDK（`settings.jdkRegistry` + workspace JDK）；保存时校验环境变量格式；配置里可能有环境变量值（含密钥，提示走环境文件） |

两个要记住的差异：

- `run_process_start` **不校验工作区信任**（现状如此）；应用桥的 `process.run` 要求工作区受信任。迁移若改走进程池，会平白多一道门槛、改变现有行为。
- `app_call` 现在整条是同步的（`blocking(... bridge::call ...)`），装不下 `discover` 这种异步、要等模型运行时的调用。

### 2.2 应用平台现状

- 清单 `app.json`：`id / name / version / icon / panel{entry, placement} / permissions / server`；`placement` 只有 `right`（右栏窄标签）和 `main`（主区中标签）。
- 来源：受信任工作区 `.aide/apps`（开发态，活动工作区 > 日常目录）> `~/.aide/apps`（用户安装）。没有内置来源。
- 同意：按清单 `grant`（权限集合 + 后端入口）记在 Host `app-data/state.json`；`AppPanel` 未同意时显示同意卡片。
- 桥：`aide-core/src/apps/bridge.rs` 的方法表是唯一权限裁决点；屏幕上的事（主题、通知、角标、填输入框、编辑器打开、会话事件）由 GUI 侧按清单判。现有能力：存储/密钥/网络/工作区文件/搜索/进程池/后端工具。
- 面板按工作区作用域：`AppPanel` 只对带 `workspace:read` / `workspace:write` / `process` 权限的应用绑定 `workspaceRoot`，调用时显式带给 Host，Host 校验是已登记且还在的工作区。
- 应用管理入口：Aide 市场「应用」页（`MarketplaceApps.vue`）列出市场目录与本地应用，可启用/禁用/卸载。

### 2.3 缺口

| 缺口 | 说明 |
|---|---|
| 入口声明与弹窗形态 | 清单只有 right / main；＋ 菜单、「打开」分组写死；没有按会话工作区打开的弹窗宿主 |
| 内置来源 | 没有「随安装包分发、随版本更新」的应用来源 |
| 项目任务能力未开桥 | 配置读写、识别、运行、停止、JDK 信息都只有宿主内部链路，应用够不着 |
| 异步桥方法 | `app_call` 同步分发装不下 `tasks.discover` |
| 工作区权限类目 | `WORKSPACE_PERMISSIONS` 只认 `workspace:read` / `workspace:write` / `process`，新权限不在里面会拿不到工作区根 |

## 3. 总方案

一句话：**应用是新的界面和入口，领域逻辑、数据、执行都留在 Host 与外壳现成的那条链路上。**

| 角色 | 负责 |
|---|---|
| 内置应用 `tasks` | 画界面（配置列表、编辑表单、识别结果、JDK 只读展示），把用户动作翻译成桥调用；不带后端（无 Node server） |
| 外壳（GUI） | ＋ 菜单动态列出应用入口；弹窗外壳（遮罩、标题、关闭）；运行/停止（复用 `useRunProcess` + 终端中标签）；运行状态与 JDK 信息；按清单判 GUI 侧权限 |
| Host | 应用清单与资源、沙箱资源服务、桥的权限裁决；`tasks.list / save / discover` 落到现有 `run_configs` / `project_tasks` 命令；执行仍走现有 `run_process_start / stop` |

原则：

1. **内置 ≠ 特权。** 内置应用和第三方应用同清单、同沙箱 iframe、同桥，权限照旧在桥上一处裁决；内置只是「来源随 Aide 分发」。
2. **复用不重写。** 不在应用里重写项目任务探测、环境解析、进程管理。
3. **数据不搬家。** 任务配置继续存 Host `run_configs/*.json`，老用户的配置零迁移；工作区级 JDK 继续用 Host 设置。
4. **工作区边界不放松。** 应用经桥读写的任务配置里的 `cwd` 必须落在面板所在的工作区内（现有对话框手输任意路径的口子，在桥上收紧）。

## 4. 内置应用机制

### 4.1 来源与优先级

`Source` 增加 `Builtin`，优先级最低：**活动工作区开发态 > 日常目录开发态 > 用户安装（`~/.aide/apps`）> 内置**。

- 应用 id 规则不变。内置应用 id 直接叫 `tasks` 这类干净名字；市场目录不得提供与内置同 id 的应用（安装时判重拒绝），避免「市场版无声盖掉内置版」。
- 同 id 的用户安装 / 开发态应用按现有优先级天然覆盖内置版（机制免费得到；v1 不在界面上宣传）。

### 4.2 分发与更新

- 内置应用的文件**编进 Host 二进制**（`aide-core` 里 `include_bytes!` 静态表），不依赖安装包资源目录、不联网。桌面本机、WSL、SSH 三类 Host 都靠各自的 Host 二进制自带同一版本，符合「无系统 C 库、单静态二进制」红线。
- Host 启动时（`aide_core::host::start`，与 `prepare_workspace` 同处，桌面 setup 与 `aide-host serve` 共用）把内置应用**全量重写到 Host 管理的目录** `~/.aide/builtin-apps/<id>/`。文件很小，每次启动重写即可，不需要版本戳或差异比较；天然幂等，也保证用户手改这些文件不会留下脏状态（下次启动即复原）。
- 更新即随 Host 版本：桌面升级 / 远程 Host 二进制更新后自然生效；内置应用自身不单独发版、不进市场更新链路。
- 应用私有数据仍按 id 存 `app-data/<id>/`（与应用目录分离），更新不丢。本次项目任务不用应用数据（配置留在 Host run_configs）。

### 4.3 信任与同意

内置应用由 Aide 自己的发布流程打包，视为**已同意**：`store::describe` 对 `Source::Builtin` 恒给 `consented = true`，不弹同意卡片，不写同意记录；桥的权限检查照常生效。若某个版本给内置应用加了权限，随发布说明交代，不二次询问。

（备选：像第三方应用一样首次弹同意卡片。但这会把一个既有内置功能变成「先申请权限」，是体验倒退，且旧对话框本来就在跑同样的命令；不推荐。）

### 4.4 禁用与覆盖

- **禁用**：走现有 `app_set_enabled` / `disabled` 列表，对内置应用同样有效；禁用后 ＋ 菜单入口、面板都不出现，其运行中的任务照现有规则收尾。入口在 Aide 市场「应用」页：内置应用显示为「内置 · 随 Aide 更新」，带「禁用 / 启用」开关，**没有卸载按钮**。
- **覆盖**：见 4.1，靠优先级实现，不新增存储；市场禁装同 id。
- 面板顶栏的「移到主区 / 移到右栏」对 `dialog` 定位的应用不显示（它没有这两个位置）。

### 4.5 代码与产物位置

- 内置应用源码放 `src-tauri/crates/aide-core/src/apps/builtin/<id>/`（`app.json` + `ui/*`），旁边 `builtin.rs` 列静态文件表并负责落盘；单测校验清单合法、入口存在、静态表覆盖目录内全部文件。
- 运行时目录：`~/.aide/builtin-apps/<id>/`，作为 `Roots` 的又一个应用目录参与发现（`Roots` 增 `builtin_apps: PathBuf`），资源服务、revision、图标加载全部复用现有代码，不再为内置开读取分支。

## 5. 清单扩展与入口

### 5.1 清单新增

```json
{
  "id": "tasks",
  "name": "项目任务",
  "version": "1.0.0",
  "icon": "ui/icon.svg",
  "panel": { "entry": "ui/index.html", "placement": "dialog" },
  "entries": [
    { "slot": "composer-plus", "label": "项目任务", "icon": "ui/plus-icon.svg" }
  ],
  "permissions": ["tasks"]
}
```

- `placement` 增 `dialog`：不占右栏 rail、不进左侧栏「应用」区、不进命令面板的应用段；只能从声明的 `entries` 打开。
- `entries[]`：应用声明想在哪个宿主的槽位开一个入口。第一批只定义一个槽位 `composer-plus`（会话输入框 ＋ 菜单的「打开」分组）；`label` 必填，`icon` 可选（缺省用应用图标）。校验与 `safe_rel` 同口径。
- 第三方应用同样可以用这套声明；市场 / 技能文档后续按需补充说明。

### 5.2 ＋ 菜单接入

- `OPEN_ITEMS` 删掉写死的 `tasks` 一项，其余静态项（终端 / 页面 / 文件树 / 变更 / Git）不动。
- 「打开」分组 = 静态项 + 所有**已启用、清单声明了 `composer-plus` 槽位**的应用（顺序接在静态项后，正是原来「项目任务」的位置）；菜单元件、样式、键盘行为不变，条目数据从 `useApps()` 的列表来。
- 是否要求有工作区：沿用现有 `needsWs` 语义——应用申请了任何需要工作区的权限（含新权限 `tasks`）就视为需要工作区，没有工作区时隐藏。
- 「打开」分组只在已有会话里出现（`canOpen`）的规则不变；新会话页不受影响。

### 5.3 打开语义

点击应用条目时：按现有 `openFromSession` 的解析顺序取该会话的工作区（会话自持归属 → 所在组 → 最近工作区），把它作为一个 `WorkspaceRef`（`wsKey + wsPath`）交给新的全局对话框状态 `useAppDialog().open(appId, ws)`。

- 弹窗绑定这份工作区，**不跟随窗口当下的活动工作区**，也不因用户切换显示的工作区而重载（与旧对话框行为一致）。工作区切换后的作用域问题由「每次调用显式带工作区根」保证。
- 同一时间只开一个应用弹窗（再点另一个入口就替换）；应用被禁用 / 卸载时弹窗关闭。

### 5.4 弹窗外壳

新增 `AppDialog.vue`（全局单例，挂在 `App.vue`，替换原来 `RunConfigsDialog` 的挂载位置）：

- 遮罩（点遮罩关闭）、居中容器、顶部标题栏（应用图标 + 条目 label + 关闭 ✕）、Esc 关闭；尺寸先照旧对话框：宽 660px、最大高 80vh，内容区填满剩余空间。
- 内容区就是一个 `<AppPanel :app="app" :workspace-root="ws.wsPath" />`——同意态、沙箱 iframe、主题注入、桥全部复用，不另起一套。
- 新增 GUI 侧桥方法 `ui.close`：应用能关掉自己的弹窗（当前流程里「开始运行后关闭弹窗」由它完成）。

## 6. 桥能力

### 6.1 新权限 `tasks`

`PERMISSIONS` 加 `tasks`。含义（同意卡片文案）：**「读取、识别和修改当前工作区的项目任务配置（含其中的环境变量），并在工作区里启动 / 停止这些任务」**。`workspace:read` 等不需要。

`WORKSPACE_PERMISSIONS`（`AppPanel.vue`）与 `hasWorkspacePermissions`（`useTabOpeners.ts`）同步把 `tasks` 算进「需要工作区」的权限，否则面板拿不到工作区根、桥调用会落到「没有打开工作区」。

### 6.2 方法表

| 方法 | 答复方 | 权限 | 复用 / 落地 | 约束 |
|---|---|---|---|---|
| `tasks.list` | Host 桥 | `tasks` | `commands::run_configs::list_run_configs`；由面板带来的工作区根按 `path_to_key` 算 wsKey（与前端 wsKey、workspace JDK 同一口径） | 无工作区即报错 |
| `tasks.save` | Host 桥 | `tasks` | `save_run_configs`（同样的文件与迁移逻辑） | 结构校验同现有；每个 `cwd` 规范化后必须落在工作区根内，否则拒 |
| `tasks.discover` | Host 桥（作业） | `tasks` | 登记 `apps::jobs::JobPool` 应用作业并立即返回 `{ jobId }`；后台跑 `commands::project_tasks::discover`（带进度 / 取消钩子）；进度与终态经 `job:<id>` 事件推给应用，正文由 `jobs.result(jobId)` 取；作业带进度、可取消，出现在应用活动清单（标题栏徽标 / 面板顶条） | `cwd` 固定为工作区根；`subdirectory` 限工作区内，沿用现有排除范围与上限；结果形状与原来一致（candidates / warning / scanLimited / pendingDirectories） |
| `jobs.cancel` / `jobs.result` | Host 桥 | 无（只认自己名下的作业） | `apps::jobs::JobPool`：置取消标志；取结果 `{ status, result?, error? }` | `jobId` 必填；别的应用的作业按「没有这个任务」拒 |
| `tasks.run / stop` 的活动登记 | GUI | `tasks` | `useRunProcess` 启动终端运行成功时登记进应用活动清单（`useAppProcesses().trackLocal`，`kind: "job"`），退出时按 `pty-exit` 收尾；清单上的「取消」走 `run_process_stop` | 复用现有终端中标签，不改运行配置链路 |
| `tasks.run` | GUI | `tasks` | `useRunProcess().start/restart/runAction`（内部仍调 `check_project_task` + `run_process_start`，开 / 复用 `run__<id>` 中标签终端） | 动作 `run` / `package` / `clean`；重启走 `restart`；弹窗关掉任务照跑（终端中标签在） |
| `tasks.stop` | GUI | `tasks` | `useRunProcess().stop` | 按 configId（含 `__package` / `__clean` 变体） |
| `tasks.state` | GUI | `tasks` | `useRunProcess().runStates` 快照 | 返回 `{ [runId]: "running" \| "stopped" \| "crashed" }`；状态变化时 GUI 往该应用推 `tasks:state` 事件 |
| `tasks.context` | GUI | `tasks` | `useSettings()` 的 JDK 注册表 + 工作区 JDK 绑定 | 返回 `{ jdk: { home, label } }`，用于只读展示 |

说明：

- **运行仍走现有终端链路，不用应用进程池。** 这样行为与现在完全一致：终端中标签、真实 PTY 尺寸、JDK / envFile / requiredEnv 注入、退出状态、打包清理变体都原样；应用进程池只留给需要「面板内日志」的应用。应用进程池、`process` 权限都不参与本次迁移。
- **GUI 侧方法与现有 `editor.open` / `composer.fill` 同一套口径**：在 `appBridge.ts` 里按清单权限判，然后调外壳现成的能力。敏感的「起进程」最终仍由 Host 的 `run_process_start` 执行，Host 侧还会重新解析并校验 env（现有逻辑）。
- **作业化探测（2026-12-24 补充）**：`tasks.discover` 不再同步等到结果——从 `bridge::call` 抽出「定位应用 + 校验方法 + 判权限」为共用函数，`app_call` 校验后登记一个 Host 作业（`apps::jobs::JobPool`，与进程池并列合成「应用活动清单」：`app_process_list` 返回 `kind: process | job` 的条目，标题栏徽标、应用面板顶条、`AppProcessList` 读同一份）。作业立即返回 `jobId`，后台跑 `discover`（带进度 / 取消钩子：扫描工程文件 → 模型分析 N/M → 整理结果）；进度与终态经 `job:<id>` 事件推给应用，正文由 `jobs.result` 取（不进事件总线）；取消走 `jobs.cancel`（或清单里的「取消」→ `app_process_kill` 兜底），作业在下一个检查点收尾。应用被禁用 / 卸载 / 退出时一并取消其作业。
- **运行 / 打包 / 清理的登记**：仍走终端中标签；`useRunProcess` 在启动成功时把这次运行登记进前端活动清单（`useAppProcesses().trackLocal`，`kind: "job"`，只在本窗口），退出按 `pty-exit` 收尾，清单上的「取消」走 `run_process_stop`。Host 进程 / 作业是 Host 级（跨窗口），宿主代跑的终端运行是窗口级——两者共用同一份展示。
- **环境变量里的密钥**：`tasks.save` 会把配置里的 env 原样交给应用界面显示编辑，这是旧对话框的既有行为；文案继续提示密钥走环境文件。第三方应用若申请 `tasks`，同意卡片已写明含环境变量。

### 6.3 `aide-app.js` 暴露

`aide.tasks.list / save / discover / run / stop / state / context`、`aide.jobs.cancel / result` 与 `aide.ui.close`；`aide.on("tasks:state", ...)`、`aide.on("job:<id>", ...)`。技能文档 `appSkill.ts` 补一句 `tasks` 权限与作业接口（主要给将来写同类应用的人看，内置应用不走 agent 生成）。

## 7. 改动点清单

| 位置 | 改什么 |
|---|---|
| `aide-core/src/apps/manifest.rs` | `Placement` 加 `Dialog`；`Manifest` 加 `entries: Vec<Entry>`（槽位白名单 `composer-plus`、label / icon 校验）；权限白名单加 `tasks` |
| `aide-core/src/apps/store.rs` | `Source::Builtin`；`Roots.builtin_apps`；`app_dirs` 末尾追加内置目录；`describe` 对内置 `consented=true`、`always_visible=true`、`installed` 语义；`AppInfo` 加 `builtin: bool`（或看 `source`）；state 键 `builtin:<id>` |
| `aide-core/src/apps/builtin.rs`（新）+ `builtin/tasks/**` | 静态文件表（`include_bytes!`）、`materialize(dir)` 落盘、清单自检测试 |
| `aide-core/src/host.rs` | 启动时调 `apps::builtin::materialize`（桌面与 `aide-host serve` 同一条路） |
| `aide-core/src/apps/mod.rs` | `roots` 填 `builtin_apps`；`app_call` 对 `tasks.discover` 走作业分支；`app_process_list` 返回进程 + 作业（活动清单）；`app_process_kill` 兜底取消作业；`app_jobs` 接入停用/卸载/退出清理；列表命令透出 `builtin` |
| `aide-core/src/apps/jobs.rs`（新） | Host 作业池：登记 / 进度 / 完成 / 取消 / 结果，与进程池合流进应用活动清单 |
| `aide-core/src/apps/bridge.rs` | 方法表加 `tasks.list / save / discover`；抽共用鉴权函数；`tasks.save` 的 cwd 范围校验（复用 wsfs 的规范化 / 越界判定） |
| `src-tauri/src/commands/aide_app.js` | `aide.tasks.*`、`aide.ui.close` |
| `src/composables/appBridge.ts` | `tasks.run / stop / state / context`、`ui.close` 的 GUI 侧处理（按清单判权限）；转发 `tasks:state` |
| `src/components/apps/AppPanel.vue` | `WORKSPACE_PERMISSIONS` 加 `tasks`；`dialog` 形态（无移位置按钮）；`host` 增 tasks 能力；权限文案 |
| `src/components/apps/AppDialog.vue`（新）+ `composables/useAppDialog.ts`（新） | 弹窗外壳与全局单例状态 |
| `src/components/ChatPanel/ComposerPlusMenu.vue`、`composerPlus.ts`、`ChatInputBox.vue`、`ChatPanel.vue`、`PaneGroup.vue` | 静态项删 `tasks`；动态列出声明 `composer-plus` 的应用；动作 `open-app:<id>` 一路传到新 `useTabOpeners.openAppFromSession(ownerTabId, appId)`（按现有顺序解析会话工作区后 `useAppDialog().open`） |
| `src/composables/useTabOpeners.ts` | 删 `openFromSession` 的 `tasks` 分支；加 `openAppFromSession`；`hasWorkspacePermissions` 加 `tasks` |
| `src/App.vue` | 卸载 `RunConfigsDialog` 与 `useProjectTasksDialog`，改挂 `AppDialog` |
| 删除 | `src/components/RunConfigsDialog.vue`、`src/composables/useRunConfigs.ts`、`src/composables/useProjectTasksDialog.ts` |
| 保留 | `useRunProcess.ts`、`useTabOpeners.openRunTerminal`、Host 的 `run_configs / project_tasks / run_process_*` 命令（被应用链路复用） |
| `src/components/marketplace/MarketplaceApps.vue` | 列出内置应用（标「内置 · 随 Aide 更新」、可禁用 / 启用、无卸载）；市场同 id 禁装 |
| `packages/aide-sdk/src/types/apps.ts` | `source` 加 `"builtin"`、`entries` 等字段（只加类型，手机端不改） |
| 测试 | `ComposerPlusMenu.test.ts`（静态项不再含 tasks、动态项出现/禁用消失）、`useTabOpeners.test.ts`（tasks 分支改走应用弹窗）、manifest / store / bridge（内置发现、免同意、禁用、优先级、tasks 方法缺权限必拒、cwd 越界必拒）、内置应用清单自检 |

## 8. 验收

自动化：上表测试全绿；Windows 下 `cargo test` 应用相关模块通过；前端 typecheck / vitest 通过。

真机（本机 + WSL 或 SSH Host 各一遍）：

1. 已有会话 ＋ 菜单「打开」分组里「项目任务」仍在原位，外观无明显变化。
2. 点开弹窗、列表与旧面板一致：老配置（含 env、envFile、requiredEnv、打包/清理命令）都在，无需迁移。
3. 「识别项目任务」能跑完（本地规则 + Haiku），补扫目录、保存选中项正常。
4. 运行：弹窗关闭，开 / 复用终端中标签，输出滚动、停止 / 重启 / 打包 / 清理、崩溃状态回填正常。
5. 工作区级 JDK 展示与注入不变；环境文件与必填变量校验不变。
6. 应用弹窗在无工作区 / 未打开工作区时不出错；切换窗口工作区不影响已开的弹窗。
7. 市场「应用」页可见内置应用并可禁用 / 启用；禁用后 ＋ 菜单入口消失、正在跑的任务收尾；再次启用恢复。
8. 旧面板代码删除后无残留引用；手机端无变化。

## 9. 待拍板

1. **内置应用免同意**（本稿取法）还是首次弹同意卡片？推荐免——它替代的是既有功能，权限仍受沙箱与桥约束。
2. **运行仍走「运行配置 + 终端中标签」**（本稿取法）还是改成应用进程池、日志在面板内？推荐前者：行为不变、复用现成链路；后者是一次额外的体验改动，可留给真正需要面板内日志的应用。
3. **弹窗外壳**：外壳画标题 / 关闭（本稿取法，视觉与旧面板一致）还是应用自画全部（只能留遮罩与关闭）？推荐外壳画，保持内置与第三方弹窗一致。
4. **禁用 / 覆盖**：v1 开「禁用」（市场列表可见可切），市场禁装同 id，开发态同名覆盖机制天然存在但不宣传（本稿取法）。若希望 v1 完全不开放禁用，可去掉市场那一条。
5. **运行是否加工作区信任门槛**：现状 `run_process_start` 不校验信任，`process.run` 校验。迁移保持现状（本稿取法）还是这次顺带对齐？推荐本次不动，避免无关行为变化。

## 10. 后续

Git、文件树按本样板迁移（清单 `entries` 槽位可继续扩；文件树 / Git 需要的 `git:read`、目录监听等能力按平台能力扩展文档 §4 的口径逐项开桥），不再单出设计。Git 的增强作为应用迭代在迁移之后做。
