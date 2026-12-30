/** 权限请求的展示形态判定（UI 无关纯逻辑）。
 *
 * 协议本身是通用的 {id, name, input} / (id, approved, answers?, nextMode?) 形状，
 * 前端按工具名特判的只是"用哪种 UI 展示"（把 answers 重组进 updatedInput 的
 * Claude 专属语义在 sidecar 的 permissions 层处理）。本模块沉淀桌面
 * PermissionDialog 与远程 PWA PermissionSheet 共用的判定、解析与打包逻辑——
 * 两个壳各自处理交互/样式，这里不碰 Vue 响应式（选择状态由调用方持有，
 * 函数式进出）。
 *
 * 刻意留在本层之外的能力（各壳自行决定要不要）：
 *  - 「允许并记住」规则推导（deriveRememberRule / filterRememberableDrafts，
 *    桌面 src/utils/permissionRuleDerivation）；
 *  - 会话级文件规则（deriveSessionFileRules，同上）；
 *  - 发送前确认（__sendConfirm__ 桌面本地合成请求，PWA 无此变体）。 */

/** ExitPlanMode：plan 模式的出口确认——呈现的是"批准这份计划"而非"允许一次
 *  工具调用"，计划正文按 Markdown 渲染，批准后 sidecar 自动切回默认模式。 */
export const PLAN_TOOL_NAME = "ExitPlanMode";

/** AskUserQuestion：模型提出的澄清问题——本质仍是一次 canUseTool 调用，但语义
 *  是"回答问题"而非"批准操作"，需要真正可选的问题/选项 UI。 */
export const QUESTION_TOOL_NAME = "AskUserQuestion";

export type PermissionKind = "plan" | "question" | "tool";

/** 工具名 → 弹窗形态。桌面另有本地合成的 __sendConfirm__（confirm）变体，
 *  由调用方在调本函数前自行特判——它不是 sidecar 协议的一部分。 */
export function judgePermissionKind(name: string | undefined | null): PermissionKind {
  if (name === PLAN_TOOL_NAME) return "plan";
  if (name === QUESTION_TOOL_NAME) return "question";
  return "tool";
}

// ── AskUserQuestion：问题规约与答案打包 ──

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionSpec {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

/** 从权限请求 input 解析问题列表；形状不对（缺 questions / 非数组）返回 []，
 *  弹窗退空态、提交门关死。 */
export function parseQuestions(input: unknown): QuestionSpec[] {
  const r = input as { questions?: QuestionSpec[] } | undefined | null;
  return Array.isArray(r?.questions) ? r!.questions! : [];
}

/** 选项点击的纯选择切换：单选覆盖、多选增删；与自由文本的互斥清空由调用方
 *  负责（它持有 useFreeText 状态）。 */
export function toggleQuestionSelection(
  current: readonly string[],
  label: string,
  multiSelect?: boolean,
): string[] {
  if (multiSelect) {
    return current.includes(label) ? current.filter((l) => l !== label) : [...current, label];
  }
  return [label];
}

/** 全部问题已作答（选项至少选一个 / 自由文本非空白）；零问题返回 false。
 *  selections / freeText / useFreeText 的形状与两个壳的选择状态机一致：
 *  下标 → 选中的 label 列表 / 自由文本 / 是否走自由文本（与选项选择互斥）。 */
export function canSubmitQuestions(
  questions: QuestionSpec[],
  selections: Record<number, string[]>,
  freeText: Record<number, string>,
  useFreeText: Record<number, boolean>,
): boolean {
  return (
    questions.length > 0 &&
    questions.every((_, i) =>
      useFreeText[i]
        ? (freeText[i]?.trim().length ?? 0) > 0
        : (selections[i]?.length ?? 0) > 0,
    )
  );
}

/** 打包 answers：question 文本 → 选中的 label 列表 join ", "（多选）/ 自由文本
 *  trim。仅在 canSubmitQuestions 通过后调用（freeText[i] 由该门保证非空白）。 */
export function packQuestionAnswers(
  questions: QuestionSpec[],
  selections: Record<number, string[]>,
  freeText: Record<number, string>,
  useFreeText: Record<number, boolean>,
): Record<string, string> {
  const answers: Record<string, string> = {};
  questions.forEach((q, i) => {
    answers[q.question] = useFreeText[i]
      ? freeText[i].trim()
      : (selections[i] ?? []).join(", ");
  });
  return answers;
}

// ── 「进入自动模式」：编辑类工具的一劳永逸选项 ──

/** 会改文件的内置工具：手动模式下逐条弹窗最烦，切 auto 一次解渴
 *  （aide 不提供 acceptEdits——编辑的「不再逐条问」由 auto 承担）。 */
export const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function isEditToolName(name: string | undefined | null): boolean {
  return !!name && EDIT_TOOL_NAMES.has(name);
}

/** 编辑工具 + 当前不在自动/最高权限模式 → 显示「进入自动模式」（切过去后编辑
 *  不再逐条询问）。已在自动/最高权限模式时弹窗本就不该为编辑出现（出现了说明是
 *  ask 规则等例外），此时该选项隐藏、露出「允许并记住」。模式空串（清单未就位）
 *  按手动模式处理。 */
export function canEnterAutoMode(
  name: string | undefined | null,
  currentMode: string | undefined,
): boolean {
  return isEditToolName(name) && !["auto", "bypassPermissions"].includes(currentMode ?? "");
}

// ── 工具输入展示 ──

export interface PermissionInputRow {
  label: string;
  value: string;
}

/** 常见工具的输入拆成"标签 + 值"两列（桌面 PermissionDialog 用）；认不出的
 *  工具名返回 null，调用方退回原始 JSON 展示。 */
export function permissionInputRows(name: string, input: unknown): PermissionInputRow[] | null {
  const r = input as Record<string, unknown> | undefined | null;
  if (name === "Bash") return [{ label: "命令", value: String(r?.command ?? "") }];
  if (name === "Write" || name === "Edit") return [{ label: "文件", value: String(r?.file_path ?? "") }];
  if (name === "WebFetch") return [{ label: "URL", value: String(r?.url ?? "") }];
  if (name === "mcp__aide-computer__computer_act") return computerActRows(r);
  if (name === "mcp__aide-watch__watch_start") return watchStartRows(r);
  if (name === "mcp__aide-computer__computer_window") {
    const action = String(r?.action ?? "");
    return action === "launch"
      ? [{ label: "启动应用", value: String(r?.app ?? "") }]
      : [{ label: WINDOW_ACTIONS[action] ?? action, value: `窗口 ${String(r?.window_id ?? "")}` }];
  }
  if (name === "mcp__aide-tasks__project_task_run") return taskRunRows(r);
  if (name === "mcp__aide-tasks__project_task_update") return taskUpdateRows(r);
  return null;
}

// 项目任务：运行看清「跑哪条任务、运行/打包/清理/重启」；改配置看清要改成什么。
const TASK_ACTION_LABELS: Record<string, string> = { run: "运行", package: "打包", clean: "清理" };

function taskRunRows(r: Record<string, unknown> | undefined | null): PermissionInputRow[] {
  const action = String(r?.action ?? "run");
  return [
    { label: "任务", value: String(r?.id ?? "") },
    { label: "动作", value: `${TASK_ACTION_LABELS[action] ?? action}${r?.restart === true ? "（重启）" : ""}` },
  ];
}

function taskUpdateRows(r: Record<string, unknown> | undefined | null): PermissionInputRow[] {
  const rows: PermissionInputRow[] = [{ label: "任务", value: String(r?.id ?? "") }];
  const fields: [string, string][] = [
    ["command", "运行命令"],
    ["packageCommand", "打包命令"],
    ["cleanCommand", "清理命令"],
    ["envFile", "环境文件"],
  ];
  for (const [key, label] of fields) {
    if (typeof r?.[key] === "string") rows.push({ label, value: r[key] || "（清除）" });
  }
  if (Array.isArray(r?.requiredEnv)) {
    rows.push({ label: "必填环境变量", value: r.requiredEnv.map(String).join(", ") || "（无）" });
  }
  return rows;
}

// 电脑操作：审批时要看清「要做什么」——目的、哪个窗口、每一步（含要输入的全文），不能截断成 JSON。
const WINDOW_ACTIONS: Record<string, string> = {
  focus: "切到前台",
  minimize: "最小化",
  maximize: "最大化",
  restore: "还原",
  close: "关闭",
};

function computerTarget(t: unknown): string {
  const r = (t ?? {}) as Record<string, unknown>;
  if (typeof r.ref === "string") return `元素 ${r.ref}`;
  if (typeof r.name === "string") return `「${r.name}」${typeof r.role === "string" ? `（${r.role}）` : ""}`;
  if (typeof r.x === "number") return `截图坐标 (${r.x}, ${String(r.y)})`;
  return "当前焦点";
}

const SCROLL_DIRS: Record<string, string> = { up: "向上", down: "向下", left: "向左", right: "向右" };

export function describeComputerStep(step: unknown): string {
  const s = (step ?? {}) as Record<string, unknown>;
  switch (s.do) {
    case "click":
      return `点击 ${computerTarget(s.target)}`;
    case "double_click":
      return `双击 ${computerTarget(s.target)}`;
    case "right_click":
      return `右键点击 ${computerTarget(s.target)}`;
    case "type":
      return `输入「${String(s.text ?? "")}」${s.target ? ` 到 ${computerTarget(s.target)}` : ""}`;
    case "press":
      return `按键 ${String(s.keys ?? "")}`;
    case "scroll":
      return `${SCROLL_DIRS[String(s.direction)] ?? String(s.direction)}滚动 ${String(s.amount ?? 3)} 格${s.target ? `（在 ${computerTarget(s.target)}）` : ""}`;
    case "set_value":
      return `把 ${computerTarget(s.target)} 设为「${String(s.value ?? "")}」`;
    default:
      return JSON.stringify(step);
  }
}

// 开始值守：审批时看清盯什么、多久一次、多久结束——命令来源之后会无人确认地反复执行。
function watchStartRows(r: Record<string, unknown> | undefined | null): PermissionInputRow[] {
  const every = Number(r?.every_seconds ?? 0);
  const minutes = Number(r?.max_minutes ?? 120);
  const source =
    typeof r?.command === "string"
      ? { label: "反复执行的命令", value: r.command }
      : { label: "盯的窗口", value: `${String(r?.window_id ?? "")}${typeof r?.scope === "string" ? `（只看 ${r.scope}）` : ""}` };
  return [
    { label: "值守", value: String(r?.title ?? "") },
    { label: "关注", value: String(r?.focus ?? "") },
    source,
    {
      label: "节奏",
      value: `每 ${every} 秒看一次 · ${r?.mode === "every" ? "每次都汇报" : "有变化才汇报"} · ${minutes} 分钟后自动结束`,
    },
  ];
}

function computerActRows(r: Record<string, unknown> | undefined | null): PermissionInputRow[] {
  const steps = Array.isArray(r?.steps) ? r.steps : [];
  return [
    { label: "目的", value: String(r?.intent ?? "") },
    { label: "窗口", value: String(r?.window_id ?? "") },
    ...steps.map((step, i) => ({ label: `第 ${i + 1} 步`, value: describeComputerStep(step) })),
  ];
}

/** 摘要字段优先级：命中第一个非空 string 字段就返回。 */
const SUMMARY_FIELDS = ["command", "file_path", "pattern", "path", "url"] as const;

/** 任意工具输入按字段优先级提取一行摘要（PWA PermissionSheet 用）；提取不到
 *  返回 ""（调用方不渲染摘要行）。超长截断加省略号。 */
export function permissionSummaryLine(input: unknown, maxLen = 120): string {
  if (input && typeof input === "object") {
    const r = input as Record<string, unknown>; // JSON 边界：sidecar 透传的工具输入
    for (const k of SUMMARY_FIELDS) {
      const v = r[k];
      if (typeof v === "string" && v) {
        return v.length > maxLen ? v.slice(0, maxLen) + "…" : v;
      }
    }
  }
  return "";
}

/** 输入 → JSON 文本兜底：string 直返，序列化异常退 String()。截断是 UI 决策
 *  （桌面弹窗防溢出截 200、PWA details 折叠不截），由调用方自理。 */
export function permissionInputJson(input: unknown): string {
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}
