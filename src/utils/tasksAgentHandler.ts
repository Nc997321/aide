/**
 * 项目任务工具（aide-tasks）的窗口侧处理器（纯逻辑，deps 注入便于单测）。
 *
 * 桌面把 run / stop / status 查询以自定义事件 `tasks-query` 只投给一扇窗口
 * → 这里复用《项目任务》的同一套运行链路（useRunProcess + 运行终端标签）执行 →
 * 由 `tasksAgentBridge.ts` 用 `agent_tool_result` 把 `tasks_result` 写回 Host 的 sidecar。
 * 配置读写（list / update）由 Host 直接答（aide-core/src/tasks_agent.rs），不经过这里。
 */
import type { RunConfig } from "@aide/sdk/types";
import type { RunContext, RunStartOutcome } from "../composables/useRunProcess";
import type { RunStatus } from "./runStatus";

/** 桌面投来的查询（只含 run / stop / status）。 */
export interface TasksQueryPayload {
  request_id: string;
  session_id?: string | null;
  op: string;
  workspace: string;
  args?: Record<string, unknown>;
}

/** 给模型看的任务配置摘要（只给环境变量名，不给值）。 */
export interface TaskSummary {
  id: string;
  name: string;
  cwd: string;
  command: string;
  packageCommand: string;
  cleanCommand: string;
  envFile: string;
  requiredEnv: string[];
  envKeys: string[];
}

export interface OutputTailLike {
  text: string;
  lines: number;
  truncated: boolean;
}

export interface TasksResult {
  cmd: "tasks_result";
  request_id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface TasksBridgeDeps {
  listConfigs(workspace: string): Promise<RunConfig[]>;
  workspaceJdk(workspace: string): Promise<string>;
  workspaceKey(sessionId: string | null | undefined, workspace: string): string;
  start(config: RunConfig, ctx: RunContext, restart: boolean): Promise<RunStartOutcome>;
  runAction(config: RunConfig, action: "package" | "clean", ctx: RunContext): Promise<RunStartOutcome | undefined>;
  stop(configId: string): Promise<boolean>;
  state(configId: string): RunStatus | undefined;
  isPending(configId: string): boolean;
  readOutputTail(terminalId: string, opts?: { maxLines?: number; maxChars?: number }): OutputTailLike | null;
  /** 终态后短等一拍，让退出收尾的末尾 PTY poll 落进终端缓冲区。 */
  settle(): Promise<void>;
}

export function taskSummary(config: RunConfig): TaskSummary {
  return {
    id: config.id,
    name: config.name,
    cwd: config.cwd,
    command: config.command,
    packageCommand: config.packageCommand ?? "",
    cleanCommand: config.cleanCommand ?? "",
    envFile: config.envFile ?? "",
    requiredEnv: config.requiredEnv ?? [],
    envKeys: Object.keys(config.env ?? {}),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonEmptyId(value: unknown, message: string): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id) throw new Error(message);
  return id;
}

async function loadConfig(deps: TasksBridgeDeps, workspace: string, id: string): Promise<RunConfig> {
  const configs = await deps.listConfigs(workspace);
  const config = configs.find((c) => c.id === id);
  if (!config) {
    const names = configs.map((c) => `${c.name} (${c.id})`).join("、") || "（无）";
    throw new Error(`当前工作区没有 id 为 ${id} 的项目任务；已保存的任务：${names}`);
  }
  return config;
}

async function runContext(deps: TasksBridgeDeps, query: TasksQueryPayload): Promise<RunContext> {
  const wsPath = query.workspace.trim();
  const jdkHome = await deps.workspaceJdk(wsPath).catch(() => "");
  return {
    wsKey: deps.workspaceKey(query.session_id, wsPath),
    wsPath,
    jdkHome,
    // 与弹窗运行同口径：登记进「项目任务」应用活动清单（标题栏徽标可见、可停止）。
    appId: "tasks",
  };
}

async function handleRun(query: TasksQueryPayload, deps: TasksBridgeDeps): Promise<unknown> {
  const args = query.args ?? {};
  const id = nonEmptyId(args.id, "project_task_run 需要 id（先用 project_task_list 查看）");
  const action: "run" | "package" | "clean" =
    args.action === "package" || args.action === "clean" ? args.action : "run";
  const restart = args.restart === true;
  const config = await loadConfig(deps, query.workspace, id);
  const ctx = await runContext(deps, query);
  const targetId = action === "run" ? config.id : `${config.id}__${action}`;
  const identity = taskSummary(config);
  const stateBefore = deps.state(targetId);
  if (deps.isPending(targetId)) {
    return { ...identity, action, started: false, pending: true, state: "running" };
  }
  if (action === "run" && stateBefore === "running" && !restart) {
    return { ...identity, action, started: false, alreadyRunning: true, state: "running" };
  }
  if (action !== "run") {
    const command = action === "package" ? config.packageCommand : config.cleanCommand;
    if (!command) throw new Error(`任务「${config.name}」没有配置${action === "package" ? "打包" : "清理"}命令`);
  }
  let outcome: RunStartOutcome | undefined;
  try {
    outcome =
      action === "run"
        ? await deps.start(config, ctx, restart)
        : await deps.runAction(config, action, ctx);
  } catch (error) {
    throw new Error(errorText(error));
  }
  if (outcome === "pending") return { ...identity, action, started: false, pending: true, state: "running" };
  if (outcome === "already-running") {
    return { ...identity, action, started: false, alreadyRunning: true, state: "running" };
  }
  if (outcome === undefined) throw new Error(`任务「${config.name}」没有可执行的命令`);
  // 启动已发起：若瞬间就退出（快退失败），把真实终态与输出尾巴一道带回，省一次 status 往返。
  const stateAfter = deps.state(targetId) ?? "running";
  const result: Record<string, unknown> = {
    ...identity,
    action,
    started: true,
    alreadyRunning: false,
    pending: false,
    state: stateAfter,
  };
  if (stateAfter !== "running") {
    await deps.settle();
    const tail = deps.readOutputTail(`run__${targetId}`, { maxLines: 60, maxChars: 4000 });
    if (tail?.text) result.outputTail = tail.text;
  }
  return result;
}

async function handleStop(query: TasksQueryPayload, deps: TasksBridgeDeps): Promise<unknown> {
  const args = query.args ?? {};
  const id = nonEmptyId(args.id, "project_task_stop 需要 id（先用 project_task_list 查看）");
  const config = await loadConfig(deps, query.workspace, id);
  const identity = taskSummary(config);
  const state = deps.state(config.id);
  const pending = deps.isPending(config.id);
  if (!pending && state !== "running") return { ...identity, requested: false, state: state ?? "idle" };
  const requested = await deps.stop(config.id);
  return { ...identity, requested, state: requested ? "stopping" : state ?? "idle" };
}

async function handleStatus(query: TasksQueryPayload, deps: TasksBridgeDeps): Promise<unknown> {
  const args = query.args ?? {};
  const configs = await deps.listConfigs(query.workspace);
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!id) {
    return {
      tasks: configs.map((c) => ({
        ...taskSummary(c),
        state: deps.state(c.id) ?? "idle",
        pending: deps.isPending(c.id),
      })),
    };
  }
  const config = configs.find((c) => c.id === id);
  if (!config) throw new Error(`当前工作区没有 id 为 ${id} 的项目任务`);
  const state = deps.state(config.id) ?? "idle";
  const pending = deps.isPending(config.id);
  if (state === "crashed" || state === "stopped") await deps.settle();
  const tailLines =
    typeof args.tailLines === "number" && Number.isFinite(args.tailLines)
      ? Math.max(1, Math.min(200, Math.floor(args.tailLines)))
      : 80;
  const tail = deps.readOutputTail(`run__${config.id}`, { maxLines: tailLines, maxChars: 8000 });
  const output = tail
    ? { available: true, text: tail.text, lines: tail.lines, truncated: tail.truncated }
    : { available: false, reason: "终端标签已关闭或尚未打开" };
  return { task: taskSummary(config), state, pending, output };
}

export async function handleTasksQuery(query: TasksQueryPayload, deps: TasksBridgeDeps): Promise<TasksResult> {
  const base = { cmd: "tasks_result" as const, request_id: query.request_id ?? "" };
  try {
    if (!query.workspace?.trim()) throw new Error("查询缺少工作区路径");
    let data: unknown;
    switch (query.op) {
      case "run":
        data = await handleRun(query, deps);
        break;
      case "stop":
        data = await handleStop(query, deps);
        break;
      case "status":
        data = await handleStatus(query, deps);
        break;
      default:
        throw new Error(`桌面不处理 ${query.op}（list / update 由 Host 直接应答）`);
    }
    return { ...base, ok: true, data };
  } catch (error) {
    return { ...base, ok: false, error: errorText(error) };
  }
}
