/** 运行配置进程的状态（useRunProcess 的 runStates 值）。 */
export type RunStatus = "idle" | "running" | "stopped" | "crashed";

/** 进程退出回填状态：正常退出或用户/agent 主动停止 → stopped；其余 → crashed。
 *  （手工停止也走 pty-exit 的 success=false，靠 killedRuns 才能与真崩溃区分。） */
export function runStatusOnExit(success: boolean, killed: boolean): RunStatus {
  return success || killed ? "stopped" : "crashed";
}
