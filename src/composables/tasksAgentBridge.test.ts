import { describe, expect, it, vi } from "vitest";
import type { RunConfig } from "@aide/sdk/types";
import {
  handleTasksQuery,
  type TasksBridgeDeps,
  type TasksQueryPayload,
} from "../utils/tasksAgentHandler";

const baseConfig: RunConfig = {
  id: "rc_1",
  name: "backend",
  cwd: "/ws/svc",
  command: "mvn spring-boot:run",
  packageCommand: "mvn package",
  cleanCommand: "mvn clean",
  envFile: ".env",
  requiredEnv: ["DB_URL"],
  env: { APP_KEY: "secret-value" },
};

function rig(over: Partial<TasksBridgeDeps> = {}) {
  const runStates: Record<string, string> = {};
  const pending = new Set<string>();
  const deps: TasksBridgeDeps = {
    listConfigs: vi.fn(async () => [baseConfig]),
    workspaceJdk: vi.fn(async () => "/jdk"),
    workspaceKey: vi.fn((_sid, ws) => `key:${ws}`),
    start: vi.fn(async () => "started" as const),
    runAction: vi.fn(async () => "started" as const),
    stop: vi.fn(async () => true),
    state: vi.fn((id) => runStates[id] as TasksBridgeDeps["state"] extends (id: string) => infer R ? R : never),
    isPending: vi.fn((id) => pending.has(id)),
    readOutputTail: vi.fn(() => ({ text: "last line", lines: 1, truncated: false })),
    settle: vi.fn(async () => {}),
    ...over,
  };
  return { deps, runStates, pending };
}

const query = (
  op: string,
  args: Record<string, unknown> = {},
  extra: Partial<TasksQueryPayload> = {},
): TasksQueryPayload => ({
  request_id: "req-1",
  session_id: "s-1",
  op,
  workspace: "/ws",
  args,
  ...extra,
});

describe("tasksAgentBridge · run", () => {
  it("run：复用运行配置链路（wsKey / jdk / appId=tasks），启动即返回 running", async () => {
    const { deps } = rig();
    const result = await handleTasksQuery(query("run", { id: "rc_1" }), deps);
    expect(result).toMatchObject({ cmd: "tasks_result", request_id: "req-1", ok: true });
    expect(deps.start).toHaveBeenCalledWith(
      baseConfig,
      { wsKey: "key:/ws", wsPath: "/ws", jdkHome: "/jdk", appId: "tasks" },
      false,
    );
    expect(result.data).toMatchObject({ id: "rc_1", name: "backend", started: true, state: "running" });
    expect(JSON.stringify(result.data)).not.toContain("secret-value");
  });

  it("已在运行不重复拉起；显式 restart 才重启", async () => {
    const { deps, runStates } = rig();
    runStates.rc_1 = "running";
    const first = await handleTasksQuery(query("run", { id: "rc_1" }), deps);
    expect(first.ok).toBe(true);
    expect(first.data).toMatchObject({ alreadyRunning: true, started: false, state: "running" });
    expect(deps.start).not.toHaveBeenCalled();

    await handleTasksQuery(query("run", { id: "rc_1", restart: true }), deps);
    expect(deps.start).toHaveBeenCalledWith(baseConfig, expect.anything(), true);
  });

  it("启动途中（pending）不重复拉起", async () => {
    const { deps, pending } = rig();
    pending.add("rc_1");
    const result = await handleTasksQuery(query("run", { id: "rc_1" }), deps);
    expect(result.data).toMatchObject({ pending: true, started: false });
    expect(deps.start).not.toHaveBeenCalled();
  });

  it("package / clean 走 runAction；没配对应命令报错", async () => {
    const { deps } = rig();
    const result = await handleTasksQuery(query("run", { id: "rc_1", action: "package" }), deps);
    expect(result.ok).toBe(true);
    expect(deps.runAction).toHaveBeenCalledWith(baseConfig, "package", expect.anything());
    expect(deps.start).not.toHaveBeenCalled();

    const { deps: noClean } = rig({
      listConfigs: vi.fn(async () => [{ ...baseConfig, cleanCommand: "" }]),
    });
    const failed = await handleTasksQuery(query("run", { id: "rc_1", action: "clean" }), noClean);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("清理命令");
  });

  it("缺 id / 任务不存在 / 拉起失败都回可读错误", async () => {
    const { deps } = rig();
    expect((await handleTasksQuery(query("run", {}), deps)).error).toContain("需要 id");
    const missing = await handleTasksQuery(query("run", { id: "nope" }), deps);
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("nope");
    expect(missing.error).toContain("backend (rc_1)");

    const { deps: failing } = rig({
      start: vi.fn(async () => {
        throw new Error("缺少必填环境变量：DB_URL");
      }),
    });
    const failed = await handleTasksQuery(query("run", { id: "rc_1" }), failing);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("缺少必填环境变量");
  });

  it("启动瞬间就退出：带回真实终态与输出尾巴", async () => {
    const { deps, runStates } = rig({
      start: vi.fn(async () => {
        runStates.rc_1 = "crashed";
        return "started" as const;
      }),
    });
    const result = await handleTasksQuery(query("run", { id: "rc_1" }), deps);
    expect(result.data).toMatchObject({ started: true, state: "crashed", outputTail: "last line" });
    expect(deps.settle).toHaveBeenCalled();
    expect(deps.readOutputTail).toHaveBeenCalledWith("run__rc_1", { maxLines: 60, maxChars: 4000 });
  });
});

describe("tasksAgentBridge · stop / status", () => {
  it("stop：在跑才真请求；没在跑如实说没东西可停", async () => {
    const { deps, runStates } = rig();
    const idle = await handleTasksQuery(query("stop", { id: "rc_1" }), deps);
    expect(idle.data).toMatchObject({ requested: false, state: "idle" });
    expect(deps.stop).not.toHaveBeenCalled();

    runStates.rc_1 = "running";
    const running = await handleTasksQuery(query("stop", { id: "rc_1" }), deps);
    expect(deps.stop).toHaveBeenCalledWith("rc_1");
    expect(running.data).toMatchObject({ requested: true, state: "stopping" });
  });

  it("status 带 id：返回配置摘要（无 env 值）、状态与输出尾巴；终态先等一拍", async () => {
    const { deps, runStates } = rig();
    runStates.rc_1 = "crashed";
    const result = await handleTasksQuery(query("status", { id: "rc_1", tailLines: 20 }), deps);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      state: "crashed",
      pending: false,
      output: { available: true, text: "last line", lines: 1, truncated: false },
    });
    expect(deps.settle).toHaveBeenCalled();
    expect(deps.readOutputTail).toHaveBeenCalledWith("run__rc_1", { maxLines: 20, maxChars: 8000 });
    const data = result.data as { task: Record<string, unknown> };
    expect(data.task.envKeys).toEqual(["APP_KEY"]);
    expect(JSON.stringify(result.data)).not.toContain("secret-value");
  });

  it("status 不带 id：列全部任务的状态", async () => {
    const { deps, runStates, pending } = rig();
    runStates.rc_1 = "running";
    pending.add("rc_1");
    const result = await handleTasksQuery(query("status", {}), deps);
    expect(result.data).toMatchObject({
      tasks: [{ id: "rc_1", state: "running", pending: true }],
    });
  });

  it("终端已关（无输出）如实标注；未知 op 拒绝", async () => {
    const { deps } = rig({ readOutputTail: vi.fn(() => null) });
    const closed = await handleTasksQuery(query("status", { id: "rc_1" }), deps);
    expect(closed.data).toMatchObject({ output: { available: false } });
    const list = await handleTasksQuery(query("list"), deps);
    expect(list.ok).toBe(false);
    expect(list.error).toContain("Host 直接应答");
  });
});
