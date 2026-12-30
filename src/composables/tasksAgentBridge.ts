/**
 * 项目任务工具（aide-tasks）的窗口侧接线：桌面把 run / stop / status 查询以自定义事件
 * `tasks-query` 只投给一扇窗口 → 用《项目任务》的同一套运行链路执行（纯逻辑在
 * utils/tasksAgentHandler.ts）→ 用 `agent_tool_result` 把 `tasks_result` 写回本窗口所连
 * Host 的 sidecar。`startTasksAgentBridge()` 在 App.vue setup 里调一次（单例）。
 */
import { api, listen } from "@aide/sdk";
import { useRunProcess } from "./useRunProcess";
import { useWorkbenchTerminal } from "./useWorkbenchTerminal";
import { useSessionWorkspaces } from "./useSessionWorkspaces";
import { useWorkspaces } from "./useWorkspaces";
import {
  handleTasksQuery,
  type TasksBridgeDeps,
  type TasksQueryPayload,
} from "../utils/tasksAgentHandler";

export * from "../utils/tasksAgentHandler";

function normalizedPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

let started = false;

/** App.vue setup 里调一次：注册窗口作用域的 `tasks-query` 监听，执行后经 `agent_tool_result` 回写。 */
export function startTasksAgentBridge(): void {
  if (started) return;
  started = true;
  const runProcess = useRunProcess();
  const { workspaces } = useWorkspaces();
  const deps: TasksBridgeDeps = {
    listConfigs: (workspace) => api.listRunConfigs(workspace),
    workspaceJdk: (workspace) => api.workspaceGetJdk(workspace),
    workspaceKey: (sessionId, workspace) => {
      const bound = sessionId ? useSessionWorkspaces().workspaceOf(sessionId)?.wsKey : undefined;
      if (bound) return bound;
      const target = normalizedPath(workspace);
      const found = workspaces.value.find((w) => normalizedPath(w.name) === target)?.key;
      return found ?? workspace;
    },
    start: (config, ctx, restart) => runProcess.start(config, ctx, restart),
    runAction: (config, action, ctx) => Promise.resolve(runProcess.runAction(config, action, ctx)),
    stop: (id) => runProcess.stop(id),
    state: (id) => runProcess.runStates.value[id],
    isPending: (id) => runProcess.isPending(id),
    readOutputTail: (terminalId, opts) => useWorkbenchTerminal().readOutputTail(terminalId, opts),
    settle: () => new Promise((resolve) => setTimeout(resolve, 50)),
  };
  void listen<TasksQueryPayload>("tasks-query", (event) => {
    void handleTasksQuery(event.payload, deps)
      .then((result) => api.agentToolResult({ ...result }))
      .catch((error) => console.warn("[tasks-agent] reply failed:", error));
  }).catch((error) => console.warn("[tasks-agent] subscribe tasks-query failed:", error));
}
