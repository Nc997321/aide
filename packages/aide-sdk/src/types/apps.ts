/** 应用声明的宿主入口（例如会话输入框 ＋ 菜单的「打开」分组）。 */
export interface AppEntry {
  /** 宿主提供的槽位名；第一批只有 `composer-plus`。 */
  slot: string;
  label: string;
  /** 入口图标（应用目录内的相对路径）；缺省用应用图标。 */
  icon: string | null;
}

/** 侧栏应用（Aide App）。字段与 Host 的 `apps::store::AppInfo` 同形（camelCase）。 */
export interface AppInfo {
  id: string;
  name: string;
  version: string;
  /** 应用目录内的图标路径（未经同意也可取）。 */
  icon: string | null;
  /** right = 右栏 rail 的一个 tab；main = 左侧栏导航组里的一行，点开占主区；
   *  dialog = 只从清单声明的入口（entries）打开（例如会话 ＋ 菜单里打开的弹窗）。
   *  清单给初值，用户在面板上挪过就是用户挪到的那个。 */
  placement: "right" | "main" | "dialog";
  /** 界面入口（应用目录内的相对路径）。 */
  entry: string;
  permissions: string[];
  hasServer: boolean;
  /** 清单声明的宿主入口。 */
  entries: AppEntry[];
  /** user = 已安装（`~/.aide/apps`）；workspace = 受信任工作区里的开发态；builtin = Aide 内置（随版本更新）。 */
  source: "user" | "workspace" | "builtin";
  enabled: boolean;
  /** 用户已同意**当前这份**权限与后端入口。 */
  consented: boolean;
  /** 同意的对象，原样回传给 `consent`：保证用户同意的就是他看到的那一份。 */
  grant: string;
  /** 应用文件的最新修改时刻；变了面板就重载。 */
  revision: number;
  /** 后端里 agent 调用时免确认的工具：安装版应用自己标成只读的。开发态恒为空（全部逐次确认）。 */
  readOnlyTools: string[];
  /** 这个 id 有安装版。开发态 + installed = 装过之后又改了（面板提示「更新安装」）。 */
  installed: boolean;
  /** 不管开着哪个工作区都看得见：安装版，或放在日常目录里的开发态。 */
  alwaysVisible: boolean;
  /** 清单有问题时的说明（此时其余字段不可信）。 */
  error: string | null;
}

/** 应用活动清单的一项：应用起的 OS 进程（`apps::process::ProcessInfo`），或 Host 替它做的作业
 *  （`apps::jobs::JobInfo`，例如项目任务识别），或宿主代跑的任务（运行配置的终端运行）。 */
export interface AppProcess {
  runId: string;
  appId: string;
  /** 所属工作区的根路径。 */
  workspace: string;
  /** 给人看的命令行（作业填标题）。 */
  command: string;
  /** 相对工作区根；空串 = 根。 */
  cwd: string;
  /** 毫秒时间戳。 */
  startedAt: number;
  running: boolean;
  /** 退出码；还在跑、或被信号结束、或是取消的作业是 `null`。 */
  code: number | null;
  /** 是被结束 / 取消的（用户点了结束 / 应用被停用），不是自己跑完的。 */
  killed: boolean;
  endedAt: number | null;
  /** `process` = OS 进程；`job` = Host 作业 / 宿主代跑的任务（带进度、可取消）。缺省当 process。 */
  kind?: "process" | "job";
  /** 作业的显示名（进程为空）。 */
  title?: string;
  /** 进行中的进度（作业可选）：`{ label, ratio? }`。 */
  progress?: { label: string; ratio?: number } | null;
  /** 作业能否取消（running 时有意义）。 */
  cancellable?: boolean;
  /** 作业结果：done / failed / cancelled（running 时为 null）。 */
  outcome?: "done" | "failed" | "cancelled" | null;
}
