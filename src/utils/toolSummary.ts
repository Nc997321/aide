/**
 * 把一次工具调用提炼成对话流里那一行的文案：头行摘要（调用了什么）与结果预览
 * （得到了什么）。`ToolCallBlock.vue` 是唯一消费者（顶层工具行与子代理时间线
 * 的工具步都经它渲染），规则集中在这里，避免改一处漏一处。
 */

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 头行摘要：把 input 写成人读的一句，而不是原始 JSON。 */
/** 头行工具名：内置子会话工具显示中文动作名（原始 MCP 名对用户没有意义），其余原样。 */
const TOOL_DISPLAY_NAMES: Record<string, string> = {
  "mcp__aide-sessions__session_spawn": "派出子会话",
  "mcp__aide-sessions__session_message": "追加指令",
  "mcp__aide-sessions__session_children": "查看子会话",
  "mcp__aide-computer__computer_windows": "列出窗口",
  "mcp__aide-computer__computer_read": "查看窗口",
  "mcp__aide-computer__computer_act": "操作电脑",
  "mcp__aide-computer__computer_wait": "等待界面",
  "mcp__aide-computer__computer_window": "窗口操作",
  "mcp__aide-watch__watch_start": "开始值守",
  "mcp__aide-watch__watch_stop": "停止值守",
  "mcp__aide-watch__watch_list": "查看值守",
  "mcp__aide-tasks__project_task_list": "查看项目任务",
  "mcp__aide-tasks__project_task_run": "运行项目任务",
  "mcp__aide-tasks__project_task_status": "查看任务状态",
  "mcp__aide-tasks__project_task_stop": "停止项目任务",
  "mcp__aide-tasks__project_task_update": "修改项目任务",
};

export function toolDisplayName(name: string): string {
  return TOOL_DISPLAY_NAMES[name] ?? name;
}

/**
 * 单文件类工具的目标文件：Read / Write / Edit / MultiEdit 用 file_path，
 * NotebookRead / NotebookEdit 用 notebook_path。其余工具（含 `@目录` 合成卡）返回 null。
 * 工具行的行首图标按它取文件类型图标；摘要文案也复用它。
 */
export function toolFilePath(name: string, input: unknown): string | null {
  const record = (input ?? {}) as Record<string, unknown>;
  if (name === "NotebookRead" || name === "NotebookEdit") return str(record.notebook_path) || null;
  if (["Read", "Write", "Edit", "MultiEdit"].includes(name)) return str(record.file_path) || null;
  return null;
}

export function summarizeToolInput(name: string, input: unknown): string {
  const record = (input ?? {}) as Record<string, unknown>;
  if (name === "Bash") return String(record.command ?? "");
  const file = toolFilePath(name, input);
  if (file) return file;
  if (name === "Grep" && str(record.pattern)) {
    const scope = str(record.path) || str(record.glob) || (str(record.type) && `*.${str(record.type)}`);
    return scope ? `"${str(record.pattern)}" in ${scope}` : `"${str(record.pattern)}"`;
  }
  if (name === "Glob" && str(record.pattern)) {
    return str(record.path) ? `${str(record.pattern)} in ${str(record.path)}` : str(record.pattern);
  }
  // 提问 / 计划：input 是整份问题表 / 计划正文，截断的 JSON 没法读——取问题文本、
  // 计划的首行标题。
  if (name === "AskUserQuestion") {
    const questions = Array.isArray(record.questions) ? record.questions : [];
    const first = str((questions[0] as Record<string, unknown> | undefined)?.question);
    return questions.length > 1 && first ? `${first} 等 ${questions.length} 个问题` : first;
  }
  if (name === "ExitPlanMode") return planTitle(str(record.plan));
  if (name === "WebFetch") return str(record.url);
  if (name === "WebSearch" || name === "ToolSearch") return str(record.query);
  if (name === "Agent" || name === "Task") return str(record.description);
  if (name === "Skill") return str(record.skill);
  if (name === "TodoWrite") return todoSummary(record.todos);
  // 子会话工具（aide-sessions）：派发看标题（缺省取任务首行），追加指令看正文
  if (name === "mcp__aide-sessions__session_spawn") {
    return str(record.title) || (str(record.task).split("\n").find((l) => l.trim()) ?? "").trim();
  }
  if (name === "mcp__aide-sessions__session_message") return str(record.text);
  // 电脑操作：做动作看目的，窗口操作看动作与对象，看 / 等看窗口与条件
  if (name === "mcp__aide-watch__watch_start") return str(record.title);
  if (name === "mcp__aide-watch__watch_stop") return str(record.id);
  if (name === "mcp__aide-computer__computer_act") return str(record.intent);
  if (name === "mcp__aide-computer__computer_window") {
    return str(record.action) === "launch" ? `启动 ${str(record.app)}` : `${str(record.action)} ${str(record.window_id)}`.trim();
  }
  if (name === "mcp__aide-computer__computer_read") return str(record.window_id) || "前台窗口";
  if (name === "mcp__aide-computer__computer_wait") {
    return str((record.condition as Record<string, unknown> | undefined)?.kind);
  }
  // 项目任务：run 看动作与任务 id，其余看任务 id
  if (name === "mcp__aide-tasks__project_task_run") {
    const action = str(record.action);
    const label = action === "package" ? "打包 " : action === "clean" ? "清理 " : "";
    return `${record.restart === true ? "重启 " : ""}${label}${str(record.id)}`.trim();
  }
  if (
    name === "mcp__aide-tasks__project_task_status" ||
    name === "mcp__aide-tasks__project_task_stop" ||
    name === "mcp__aide-tasks__project_task_update"
  ) {
    return str(record.id);
  }
  // 其余工具（MCP 等参数形态不定）：头行只留工具名，原始 JSON 没人读。
  return "";
}

/** 待办表：正在做的那一项；没有进行中的就报进度。 */
function todoSummary(todos: unknown): string {
  if (!Array.isArray(todos) || todos.length === 0) return "";
  const items = todos as Record<string, unknown>[];
  const active = items.find((t) => t?.status === "in_progress");
  if (active && str(active.content)) return str(active.content);
  const done = items.filter((t) => t?.status === "completed").length;
  return `${done}/${items.length} 项已完成`;
}

/** 计划正文的第一个非空行，去掉 markdown 标题 / 列表记号。 */
function planTitle(plan: string): string {
  const line = plan.split("\n").find((l) => l.trim()) ?? "";
  return line.trim().replace(/^(#+|[-*]|\d+\.)\s+/, "");
}

/** 工具行的结果预览：拐角下的几行正文。不配状态文字（"运行中" / "无匹配" / 行数
 *  摘要）——状态由圆点表达，结果由正文自己说话。 */
export interface ToolResultPreview {
  /** 预览行（1 ~ PREVIEW_LINES 行） */
  lines: string[];
  /** 预览之外还剩多少行 */
  rest: number;
}

export const PREVIEW_LINES = 3;

/** 单行预览的字符上限：一行压缩过的 JSON / minified 输出可能上 MB，预览只要开头。 */
const PREVIEW_LINE_CHARS = 240;

// CSI 序列（颜色/光标）。预览是纯文本节点，不剥掉会露出 "[32m" 这类残骸；
// 展开后的 Bash 全文走 xterm，由它自己解释。
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const clean = (line: string): string =>
  line.replace(ANSI_RE, "").replace(/\r/g, "").slice(0, PREVIEW_LINE_CHARS);

/** 不给正文预览的工具：Read 的结果就是文件内容，贴前三行是噪音。 */
const NO_PREVIEW: ReadonlySet<string> = new Set(["Read"]);

/**
 * 结果预览。只扫描不整段 split——流式 stdout 每来一段增量就会重算一次，
 * 大输出（构建/安装日志）整段切行是 O(累计)。
 *
 * tail = 取末尾几行（还在跑的命令：最新输出在尾部）；否则取开头几行。
 * 没有可预览的正文（还没结果 / 空输出 / 无匹配 / Read）→ null。
 */
export function previewToolResult(
  name: string,
  result: string | undefined,
  opts: { tail?: boolean } = {},
): ToolResultPreview | null {
  if (result === undefined || NO_PREVIEW.has(name)) return null;
  // 尾部空白不算行：命令输出几乎都以换行结尾
  let end = result.length;
  while (end > 0 && /\s/.test(result[end - 1])) end--;
  if (end === 0) return null;

  let total = 1;
  for (let i = result.indexOf("\n"); i !== -1 && i < end; i = result.indexOf("\n", i + 1)) total++;

  const head = result.slice(0, Math.min(end, 80));
  if (/^No (files|matches) found/.test(head)) return null;

  const take = Math.min(PREVIEW_LINES, total);
  const lines: string[] = [];
  if (opts.tail) {
    let hi = end;
    for (let n = 0; n < take; n++) {
      const lo = result.lastIndexOf("\n", hi - 1);
      lines.unshift(clean(result.slice(lo + 1, hi)));
      hi = lo;
    }
  } else {
    let lo = 0;
    for (let n = 0; n < take; n++) {
      const nl = result.indexOf("\n", lo);
      const hi = nl === -1 || nl > end ? end : nl;
      lines.push(clean(result.slice(lo, hi)));
      lo = hi + 1;
    }
  }
  return { lines, rest: total - take };
}
