import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../engine/types.js";
import {
  TASKS_ALLOW_RULES,
  TASKS_INSTRUCTIONS,
  TASKS_TOOL_NAMES,
  formatTaskList,
  formatTaskRun,
  formatTaskStatus,
  formatTaskStop,
  formatTaskUpdate,
  queryTasks,
  resolveTasksResult,
  tasksMcpRegistration,
} from "./tasksMcp.js";

const gate = { trusted: true, automation: false, cwd: "/ws", env: {} as NodeJS.ProcessEnv };
const noopEmit = () => {};

describe("aide-tasks 门控", () => {
  it("受信任、非自动化、有 cwd 才挂；off / untrusted / automation / 空 cwd 都不挂", () => {
    expect(tasksMcpRegistration(gate, noopEmit)).toHaveProperty("aide-tasks");
    expect(tasksMcpRegistration({ ...gate, trusted: false }, noopEmit)).toBeNull();
    expect(tasksMcpRegistration({ ...gate, automation: true }, noopEmit)).toBeNull();
    expect(tasksMcpRegistration({ ...gate, cwd: "" }, noopEmit)).toBeNull();
    expect(tasksMcpRegistration({ ...gate, env: { AIDE_TASKS_TOOLS: "off" } }, noopEmit)).toBeNull();
  });

  it("放行规则只含 list / status / stop（运行与改配置走权限确认），且是工具级规则", () => {
    expect(TASKS_ALLOW_RULES).toEqual([
      "mcp__aide-tasks__project_task_list",
      "mcp__aide-tasks__project_task_status",
      "mcp__aide-tasks__project_task_stop",
    ]);
    for (const rule of TASKS_ALLOW_RULES) expect(rule).not.toBe("mcp__aide-tasks");
    expect(TASKS_TOOL_NAMES).toEqual([
      "project_task_list",
      "project_task_run",
      "project_task_status",
      "project_task_stop",
      "project_task_update",
    ]);
    for (const tool of TASKS_TOOL_NAMES) expect(TASKS_INSTRUCTIONS).toContain(tool);
  });
});

describe("queryTasks 桥", () => {
  it("emit tasks_query（带 workspace）并按 request_id 结算", async () => {
    const events: ChatEvent[] = [];
    const pending = queryTasks("run", { id: "rc_1" }, { emit: (e) => events.push(e), workspace: "/ws" });
    expect(events).toHaveLength(1);
    const query = events[0] as Extract<ChatEvent, { type: "tasks_query" }>;
    expect(query).toMatchObject({ type: "tasks_query", op: "run", workspace: "/ws", args: { id: "rc_1" } });
    resolveTasksResult({ request_id: query.request_id, ok: true, data: { started: true } });
    await expect(pending).resolves.toMatchObject({ ok: true, data: { started: true } });
  });

  it("未知 request_id 静默丢弃；超时给可读错误（run 提醒结果未知、先查状态）", async () => {
    resolveTasksResult({ request_id: "nope", ok: true });
    vi.useFakeTimers();
    try {
      const pending = queryTasks("run", { id: "rc_1" }, { emit: noopEmit, workspace: "/ws" });
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.error).toContain("结果未知");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("结果格式化", () => {
  const config = {
    id: "rc_1",
    name: "backend",
    cwd: "/ws/svc",
    command: "mvn spring-boot:run",
    packageCommand: "",
    cleanCommand: "",
    envFile: ".env",
    requiredEnv: ["DB_URL"],
    envKeys: ["APP_KEY"],
  };

  it("list：列配置、只给环境变量名不给值", () => {
    const text = formatTaskList({ configs: [config] });
    expect(text).toContain("backend (id rc_1)");
    expect(text).toContain("DB_URL");
    expect(text).toContain("APP_KEY");
    expect(formatTaskList({ configs: [] })).toContain("no saved project task configs");
  });

  it("run：启动即返回的说明；已在运行 / 启动中不误报为启动", () => {
    const started = formatTaskRun({ id: "rc_1", name: "backend", started: true, state: "running" });
    expect(started).toContain("Started project task");
    expect(started).toContain("Do not wait for it or poll it");
    expect(formatTaskRun({ id: "rc_1", name: "backend", alreadyRunning: true })).toContain("already running");
    expect(formatTaskRun({ id: "rc_1", name: "backend", pending: true })).toContain("already starting");
  });

  it("status：状态 + 输出围栏；无 id 列全部状态；无输出给原因", () => {
    const one = formatTaskStatus({
      task: config,
      state: "crashed",
      pending: false,
      output: { available: true, text: "boom", truncated: true },
    });
    expect(one).toContain("is crashed");
    expect(one).toContain("```\nboom\n```");
    expect(one).toContain("truncated");
    const all = formatTaskStatus({ tasks: [{ ...config, state: "running", pending: false }] });
    expect(all).toContain("backend (id rc_1): running");
    expect(formatTaskStatus({ task: config, state: "idle", output: { available: false, reason: "closed" } })).toContain("closed");
  });

  it("stop / update 文案", () => {
    expect(formatTaskStop({ id: "rc_1", name: "backend", requested: true })).toContain("Stop requested");
    expect(formatTaskStop({ id: "rc_1", name: "backend", requested: false, state: "idle" })).toContain("not running");
    expect(formatTaskUpdate({ config: { ...config, command: "java -jar target/app.jar" } })).toContain(
      "java -jar target/app.jar",
    );
  });
});
