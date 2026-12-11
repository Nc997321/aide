import { ref, shallowReactive, shallowRef, watch, nextTick } from "vue";
import { listen } from "../api";
import { Terminal } from "xterm";
import { FitAddon } from "xterm-addon-fit";
import { api } from "../api";
import type { TerminalSuggestionTurn } from "@aide/sdk/api";
import { useSettings } from "./useSettings";
import { registerSearch, unregisterSearch, useTerminalSearch } from "./useTerminalSearch";
import { buildXtermTheme } from "../utils/xterm";
import { isTerminalReply } from "../utils/terminalReply";
import { MONO_FONT_STACK } from "../utils/fonts";
import { windowsPtyConfig } from "../utils/platform";
import {
  setActiveWorkspace as coreSetActiveWorkspace,
  activeWorkspaceKey,
  genSessionId,
  addTab,
  removeTab,
  markExited,
  clearExited,
  killWorkspace,
  allSessionIds,
  workspaceKeyOf,
  setActiveTab,
  setShellName,
  tabs as coreTabs,
  activeId as coreActiveId,
  activeExited as coreActiveExited,
  resetWorkbenchState,
  type WbTabKind,
} from "./workbenchTerminalState";

/** SSH/WSL 嵌套 shell 的远端身份（会话内自持，随 ssh/wsl 进出更新）。 */
export interface TerminalRemoteShell {
  os: string;
  shell: string;
  guard: string;
}

/** 一条自然语言请求变成的终端任务：模型给出的每一条命令都要人工允许，
 *  执行结果回灌模型，失败后继续换命令，直到完成或用户拒绝。 */
export interface TerminalTask {
  id: number;
  sessionId: string;
  request: string;
  ssh?: TerminalRemoteShell;
  phase: "generating" | "review" | "executing" | "waiting" | "done" | "needs_details";
  generatingNext: boolean;
  command?: string;
  message?: string;
  /** 最近一次已执行命令的结果摘要——卡片盖住失败输出时，用户仍能一眼看到原因。 */
  lastResult?: { exitCode: number; outputTail: string };
  history: Map<number, TerminalSuggestionTurn>;
  currentTurn?: TerminalSuggestionTurn;
  seq: number;
  doneTimer?: ReturnType<typeof setTimeout>;
}

type TerminalMarker = NonNullable<ReturnType<Terminal["registerMarker"]>>;

interface TaskExecution {
  task: TerminalTask;
  marker?: TerminalMarker;
  resolve: (result: TaskExecutionResult) => void;
  tail: string;
  waiting: boolean;
}

interface TaskExecutionResult {
  code: number | null;
  output: string;
}

// 仅保留 xterm/div 物理对象；tab 元数据/分组/激活全在核心
interface WbSession {
  id: string;
  workspaceKey: string;   // 冗余存一份，便于 display 判断 & dispose
  kind: WbTabKind;
  shellName: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  div: HTMLDivElement;
  observer: ResizeObserver;
  spawned: boolean;
  inputToken?: string;
  awaitingInlineRequest?: boolean;
  ssh?: TerminalRemoteShell;
  task?: TerminalTask;
  execution?: TaskExecution;
}

const sessions = new Map<string, WbSession>();   // sessionId -> xterm/div
const activeTask = shallowRef<TerminalTask>();
let nextTaskId = 0;
/** 全局单调递增的模型轮次 id：新任务也从旧值继续，sidecar 才能复用同一个
 *  CLI 会话（`turn_id <= lastTurn` 会触发重建）。 */
let nextSuggestionTurnId = 0;

/** 单条命令回传模型的最大输出（尾部字符数）。 */
const MAX_COMMAND_OUTPUT = 3000;
/** 原始输出尾缓冲，用于识别 sudo 密码 / y-n 这类等待输入提示。 */
const MAX_OUTPUT_TAIL = 8000;

function closeSuggestions(conversation?: string) {
  if (conversation) {
    void api.ptyCloseSuggestions(conversation).catch(error => {
      console.warn("[terminal] closing suggestion CLI failed:", error);
    });
  }
}

function closeSessionSuggestions(session: WbSession) {
  closeSuggestions(session.inputToken);
  closeSuggestions(session.ssh?.guard);
}

function refreshActiveTask() {
  activeTask.value = sessions.get(coreActiveId.value)?.task;
}

watch(coreActiveId, refreshActiveTask);

// ---- 任务生命周期 -----------------------------------------------------------

function startTask(session: WbSession, text: string) {
  if (!session.spawned) return;
  clearTask(session);
  const task = shallowReactive<TerminalTask>({
    id: ++nextTaskId,
    sessionId: session.id,
    request: text,
    ssh: session.ssh,
    phase: "generating",
    generatingNext: false,
    history: new Map(),
    seq: 0,
  });
  session.task = task;
  refreshActiveTask();
  void runSuggestion(session, task);
}

async function runSuggestion(session: WbSession, task: TerminalTask) {
  task.phase = "generating";
  task.generatingNext = task.seq > 0;
  const conversation = task.ssh?.guard ?? session.inputToken;
  if (!conversation) {
    showTaskMessage(session, task, "当前终端尚未就绪");
    return;
  }
  const previous = [...task.history.values()].sort((left, right) => left.id - right.id);
  task.seq += 1;
  const turnId = ++nextSuggestionTurnId;
  const turn: TerminalSuggestionTurn = { id: turnId, request: task.request, outcome: "suggested" };
  task.history.set(turnId, turn);
  task.currentTurn = turn;
  try {
    const result = await api.ptySuggestCommand(
      conversation,
      turnId,
      task.ssh?.shell ?? session.shellName,
      task.request,
      previous,
      task.ssh?.os,
    );
    if (session.task !== task) return;
    if (sessions.get(session.id) !== session || !session.spawned
      || conversation !== (session.ssh?.guard ?? session.inputToken)) {
      closeSuggestions(conversation);
      throw new Error("终端会话已切换或关闭");
    }
    if (result.kind === "command" && result.command) {
      turn.command = result.command;
      task.command = result.command;
      task.message = undefined;
      task.phase = "review";
      return;
    }
    task.history.delete(turnId);
    task.currentTurn = undefined;
    if (result.kind === "done") {
      finishTask(session, task, result.message ?? "任务完成。");
      return;
    }
    task.message = result.message ?? "模型没有给出可执行的命令。";
    task.phase = "needs_details";
  } catch (error) {
    if (session.task !== task) return;
    task.history.delete(turnId);
    task.currentTurn = undefined;
    task.message = error instanceof Error ? error.message : String(error);
    task.phase = "needs_details";
  }
}

async function approveTask(command: string) {
  const session = sessions.get(coreActiveId.value);
  const task = session?.task;
  if (!session || !task || task.phase !== "review" || !session.spawned || session.kind !== "shell") return;
  if (!visible.value || session.id !== coreActiveId.value) return;
  const value = command.trim();
  if (!value) return;
  if (session.terminal.buffer.active.type === "alternate") {
    showTaskMessage(session, task, "请先返回 shell 提示符");
    return;
  }
  const turn = task.currentTurn;
  if (turn) {
    turn.command = value;
    turn.submittedCommand = value;
    turn.outcome = "submitted";
  }
  task.command = value;
  task.phase = "executing";
  const exitPromise = supportsExitTracking(session) ? beginExecution(session, task) : undefined;
  session.terminal.options.disableStdin = true;
  try {
    await api.ptyExecuteSuggestion(
      session.id,
      value,
      session.terminal.modes.bracketedPasteMode,
      task.ssh?.guard,
    );
  } catch (error) {
    if (session.task === task) {
      settleExecution(session, null);
      showTaskMessage(session, task, error instanceof Error ? error.message : String(error));
    }
    return;
  } finally {
    if (sessions.get(session.id) === session) session.terminal.options.disableStdin = false;
  }
  if (session.task !== task) return;
  // 命令可能马上要 sudo 密码 / y-n：焦点留在终端，用户能直接输入。
  if (visible.value && coreActiveId.value === session.id) session.terminal.focus();
  if (!exitPromise) {
    // 这个 shell 没有退出码钩子（cmd/sh/fish…）：保留一发式行为，不假装能重试。
    clearTask(session, true);
    return;
  }
  const result = await exitPromise;
  if (result.code === null || session.task !== task) return;
  if (result.code === 130) {
    // 用户按了 Ctrl+C：循环到此为止，不再问模型「下一步换什么」。
    clearTask(session, true);
    return;
  }
  if (turn) {
    turn.exitCode = result.code;
    turn.output = result.output.slice(-MAX_COMMAND_OUTPUT);
  }
  task.lastResult = { exitCode: result.code, outputTail: lastOutputLine(result.output) };
  void runSuggestion(session, task);
}

function lastOutputLine(output: string): string {
  const lines = output.split("\n").map(line => line.trim()).filter(Boolean);
  const line = lines[lines.length - 1] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

function rejectTask() {
  const session = sessions.get(coreActiveId.value);
  const task = session?.task;
  if (!session || !task || task.phase !== "review") return;
  if (task.currentTurn) task.currentTurn.outcome = "rejected";
  clearTask(session, true);
}

function dismissTask() {
  const session = sessions.get(coreActiveId.value);
  const task = session?.task;
  if (!session || !task) return;
  if (task.phase === "done" || task.phase === "needs_details") clearTask(session, true);
}

function stopTask() {
  const session = sessions.get(coreActiveId.value);
  const task = session?.task;
  if (!session || !task || task.phase !== "waiting") return;
  api.ptyWrite(session.id, "\x03").catch((error) => {
    console.warn("[terminal] stopping waiting command failed:", error);
  });
  clearTask(session, true);
}

function finishTask(session: WbSession, task: TerminalTask, message: string) {
  if (session.task !== task) return;
  task.phase = "done";
  task.message = message;
  task.doneTimer = setTimeout(() => {
    if (session.task === task && task.phase === "done") clearTask(session);
  }, 6000);
}

function showTaskMessage(session: WbSession, task: TerminalTask, message: string) {
  if (session.task !== task) return;
  task.message = message;
  task.phase = "needs_details";
}

function clearTask(session: WbSession, focus = false) {
  const task = session.task;
  if (!task) return;
  if (task.doneTimer) clearTimeout(task.doneTimer);
  session.task = undefined;
  settleExecution(session, null);
  refreshActiveTask();
  if (focus && visible.value && coreActiveId.value === session.id) session.terminal.focus();
}

// ---- 命令执行 / 退出码 ------------------------------------------------------

/** 只有带 Aide 退出码钩子的 shell 才走「执行→看结果→换命令」循环；其余退化成
 *  一发式。钩子注入见 terminal_input（bash/zsh/pwsh + SSH/WSL 嵌套 shell）。 */
function supportsExitTracking(session: WbSession): boolean {
  if (session.kind !== "shell") return false;
  if (session.ssh) return session.ssh.shell === "bash" || session.ssh.shell === "zsh";
  const raw = (session.shellName || "").toLowerCase();
  const name = raw.replace(/\.exe$/, "");
  if (name === "pwsh" || name === "powershell") return true;
  // Windows 上的 Git Bash 是 bash.exe，不经过 Unix rc 注入，没有退出码钩子。
  if (name === "bash" || name === "zsh") return !raw.endsWith(".exe");
  return false;
}

function beginExecution(session: WbSession, task: TerminalTask): Promise<TaskExecutionResult> {
  const marker = session.terminal.registerMarker();
  return new Promise((resolve) => {
    session.execution = { task, marker, resolve, tail: "", waiting: false };
  });
}

function settleExecution(session: WbSession, code: number | null) {
  const execution = session.execution;
  if (!execution) return;
  session.execution = undefined;
  const output = readExecutionOutput(session, execution);
  execution.marker?.dispose();
  execution.resolve({ code, output });
}

function readExecutionOutput(session: WbSession, execution: TaskExecution): string {
  const marker = execution.marker;
  if (!marker) return stripTerminalControl(execution.tail).slice(-MAX_COMMAND_OUTPUT);
  const buffer = session.terminal.buffer.active;
  const end = buffer.baseY + buffer.cursorY;
  const start = Math.min(Math.max(marker.line + 1, buffer.baseY), end);
  const lines: string[] = [];
  for (let line = start; line <= end; line += 1) {
    const row = buffer.getLine(line);
    if (row) lines.push(row.translateToString(true));
  }
  return lines.join("\n").trim().slice(-MAX_COMMAND_OUTPUT);
}

const TERMINAL_CONTROL = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g;

function stripTerminalControl(text: string): string {
  return text.replace(TERMINAL_CONTROL, "").replace(/\r/g, "");
}

const WAITING_INPUT = /(?:\[sudo\]\s*)?password(?:\s+for\s+[^:\n]+)?:\s*$|(?:\(|\[)(?:y\/n|y\/N|Y\/n|Y\/N)(?:\)|\])\s*:?\s*$|press\s+any\s+key|are\s+you\s+sure[^\n]*\?/i;

function noteExecutionOutput(session: WbSession, execution: TaskExecution, data: string) {
  execution.tail = (execution.tail + data).slice(-MAX_OUTPUT_TAIL);
  if (execution.waiting || execution.task.phase !== "executing") return;
  const tail = stripTerminalControl(execution.tail).slice(-400).trimEnd();
  if (tail && WAITING_INPUT.test(tail)) {
    execution.waiting = true;
    execution.task.phase = "waiting";
  }
}

function handleExitFrame(session: WbSession, code: number) {
  settleExecution(session, code);
}

// 工作台可见性门控轮询频率:展开 100ms 保持实时,隐藏 500ms 降频。
// 隐藏期不停轮询:ConPTY 内核输出缓冲有限,完全不抽会让持续输出的子进程写满
// 缓冲后被背压阻塞(卡住构建/长输出);500ms 仍抽,IPC 量砍 80% 且无背压风险。
const POLL_INTERVAL_VISIBLE = 100;
const POLL_INTERVAL_HIDDEN = 500;

const visible = ref(false);
let containerEl: HTMLDivElement | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollTimerInterval = 0;
let unlistenExit: (() => void) | null = null;

let settingsRef: ReturnType<typeof useSettings>["settings"] | null = null;
let watchersInitialized = false;

function ensureSettingsWatchers() {
  if (watchersInitialized) return;
  watchersInitialized = true;
  const { settings } = useSettings();
  settingsRef = settings;
  watch(() => settings.fontSize, (v) => {
    for (const [, s] of sessions) {
      s.terminal.options.fontSize = v;
      s.fitAddon.fit();
    }
  });
  watch(() => settings.terminalFontFamily, (v) => {
    for (const [, s] of sessions) {
      s.terminal.options.fontFamily = v || MONO_FONT_STACK;
    }
  });
  watch(() => settings.theme, async () => {
    await nextTick();
    for (const [, s] of sessions) {
      if (s.terminal) {
        s.terminal.options.theme = buildXtermTheme();
      }
    }
    useTerminalSearch().refreshTheme();
  });
}

function deriveShellName(path: string): string {
  if (!path) return "";
  const base = path.split(/[\\/]/).pop() || path;
  const lower = base.toLowerCase();
  if (lower === "pwsh.exe" || lower === "pwsh") return "PowerShell 7";
  if (lower === "powershell.exe" || lower === "powershell") return "PowerShell";
  if (lower === "bash.exe" || lower === "bash") return "bash";
  if (lower === "sh") return "sh";
  if (lower === "zsh") return "zsh";
  return base;
}

function currentPollInterval(): number {
  return visible.value ? POLL_INTERVAL_VISIBLE : POLL_INTERVAL_HIDDEN;
}

function ensurePolling() {
  const want = currentPollInterval();
  if (pollTimer && pollTimerInterval === want) return;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    for (const [, s] of sessions) {
      if (!s.spawned) continue;
      try {
        const data = await api.pollPtyOutput(s.id);
        if (!data) continue;
        s.terminal.write(data);
        if (s.execution) noteExecutionOutput(s, s.execution, data);
      } catch (_) { /* ignore */ }
    }
  }, want);
  pollTimerInterval = want;
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; pollTimerInterval = 0; }
}

function ensureExitListener() {
  if (unlistenExit) return;
  listen<string>("pty-exit", (event) => {
    try {
      const p = JSON.parse(event.payload) as { session_id: string; success?: boolean };
      // 物理对象：标记并清理 DOM
      const s = sessions.get(p.session_id);
      if (s) {
        clearTask(s);
        s.spawned = false;
        closeSessionSuggestions(s);
        // run tab：不套 shell 的退出覆盖层（覆盖层会盖住程序输出且要交互重启），
        // 改为在 xterm 末尾直接写一行退出提示——程序自己的 BUILD SUCCESS/FAILURE
        // 已说明成败，这里只标「进程到此结束」的边界，让用户一眼看出已退出而非卡死。
        // 先尽力冲刷尾部输出再写退出行：Rust waiter 是先移除 session 再 emit，尾部
        // 可能尚未经过 100ms 轮询；spawned=false 后轮询不再碰此 session，由这里收尾。
        if (s.kind === "run") {
          void api.pollPtyOutput(s.id).then((tail) => {
            if (tail) s.terminal.write(tail);
            const result = p.success === true ? "执行完成" : p.success === false ? "进程异常退出" : "进程已退出";
            s.terminal.write(`\r\n\x1b[36m[${result}]\x1b[0m\r\n`);
          });
        }
      }
      // 元数据：标 exited（核心 tabs 反映）
      markExited(p.session_id);
    } catch (_) { /* ignore */ }
  }).then((fn) => { unlistenExit = fn; });
}

export function useWorkbenchTerminal() {
  ensureSettingsWatchers();

  function init(container: HTMLDivElement) {
    containerEl = container;
  }

  function createSession(workspaceKey: string, cwd: string, initialCommand?: string): string {
    if (!containerEl) return "";
    const id = genSessionId(workspaceKey);
    // ensureSettingsWatchers 在 useWorkbenchTerminal() 入口已执行，settingsRef 契约非空
    const stg = settingsRef!;

    const wpCfg = windowsPtyConfig();
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: stg.fontSize,
      fontFamily: stg.terminalFontFamily || MONO_FONT_STACK,
      theme: buildXtermTheme(),
      allowProposedApi: true,
      ...(wpCfg ? { windowsPty: wpCfg } : {}),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    registerSearch(id, terminal);

    const div = document.createElement("div");
    div.className = "wb-term-pane";
    div.style.display = "none";
    containerEl.appendChild(div);
    div.style.display = "";
    terminal.open(div);
    fitAddon.fit();

    terminal.parser.registerOscHandler(633, (data) => {
      const s = sessions.get(id);
      const parts = data.split(";");
      const kind = parts[0];
      const token = parts[1];
      if (kind === "AideExit") {
        if (s && s.inputToken && token === s.inputToken) {
          const code = Number.parseInt(parts[2] ?? "", 10);
          if (Number.isInteger(code)) handleExitFrame(s, code);
        }
        return true;
      }
      if (s && token === s.inputToken && (kind === "AideSshStart" || kind === "AideSshEnd")) {
        closeSuggestions(s.ssh?.guard);
        clearTask(s);
        const [, , remoteOs, remoteShell, guard] = parts;
        if (kind === "AideSshStart" && (remoteOs === "linux" || remoteOs === "macos")
          && (remoteShell === "bash" || remoteShell === "zsh")
          && guard !== undefined && /^[0-9a-f]{32}$/.test(guard)) {
          s.ssh = { os: remoteOs, shell: remoteShell, guard };
        } else {
          s.ssh = undefined;
        }
        return true;
      }
      const prefix = "AideInputBlock;";
      if (!data.startsWith(prefix)) return false;
      if (!s?.inputToken || !s.spawned || !s.awaitingInlineRequest || !visible.value || coreActiveId.value !== id) return true;
      const marker = prefix + s.inputToken + ";";
      if (!data.startsWith(marker)) return true;
      const payload = data.slice(marker.length);
      if (payload.length > 5500) return true;
      try {
        const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text && text.length <= 1000 && !/[\x00-\x1f\x7f]/.test(text)) {
          s.awaitingInlineRequest = false;
          startTask(s, text);
        }
      } catch {
        // Ignore malformed terminal output.
      }
      return true;
    });

    terminal.onData((data) => {
      if (!isTerminalReply(data)) {
        const session = sessions.get(id);
        if (session) {
          session.awaitingInlineRequest = data === "\r";
          const task = session.task;
          if (task && !session.execution && task.phase !== "executing" && task.phase !== "waiting") {
            clearTask(session);
          }
        }
      }
      api.ptyWrite(id, data).catch((e) => {
        // 高频路径静默 = 键击无声丢失，用户以为 shell 还活着。失败且 shell
        // 未被标记退出时，warn + 在 xterm 写一行可见反馈。
        const sess = sessions.get(id);
        if (sess && sess.spawned) {
          console.warn("[terminal] ptyWrite failed:", id, e);
          sess.terminal.writeln("\r\n\x1b[31m[终端写入失败]\x1b[0m");
        }
      });
    });
    const observer = new ResizeObserver(() => {
      fitAddon.fit();
      api.ptyResize(id, terminal.rows, terminal.cols).catch(() => {});
    });
    observer.observe(div);

    const session: WbSession = { id, workspaceKey, kind: "shell", shellName: "", terminal, fitAddon, div, observer, spawned: false };
    sessions.set(id, session);
    addTab(workspaceKey, { id, label: initialCommand || "", shellName: "", exited: false, kind: "shell" });
    switchTo(id);
    spawnShell(id, cwd, initialCommand);
    ensurePolling();
    ensureExitListener();
    return id;
  }

  function switchTo(id: string) {
    for (const [, s] of sessions) s.div.style.display = "none";
    const wk = workspaceKeyOf(id);
    if (wk) setActiveTab(wk, id);
    const s = sessions.get(id);
    if (s && wk === activeWorkspaceKey() && visible.value) {
      s.div.style.display = "";
      s.fitAddon.fit();
      s.terminal.focus();
    }
  }

  function closeSession(id: string) {
    const s = sessions.get(id);
    if (!s) return;
    clearTask(s);
    closeSessionSuggestions(s);
    const wk = s.workspaceKey;            // 先存，removeTab 后 workspaceKeyOf 查不到
    api.ptyKill(id).catch((e) => console.warn("[terminal] ptyKill failed:", id, e));
    s.observer.disconnect();
    s.terminal.dispose();
    s.div.remove();
    sessions.delete(id);
    unregisterSearch(id);
    removeTab(id);
    // 若删的是当前激活工作空间的 tab，切到该组剩下的最后一个（核心已回退 activeId；同步显示）
    const newActive = coreActiveId.value;
    if (newActive && wk === activeWorkspaceKey()) switchTo(newActive);
    refreshActiveTask();
    if (allSessionIds().length === 0) {
      stopPolling();
      visible.value = false;
    }
  }

  async function spawnShell(id: string, cwd: string, initialCommand?: string) {
    const s = sessions.get(id);
    if (!s || s.spawned) return;
    // 同 createSession：入口 ensureSettingsWatchers 已保证非空
    const stg = settingsRef!;
    try {
      closeSessionSuggestions(s);
      clearTask(s);
      s.inputToken = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, "0")).join("");
      s.awaitingInlineRequest = false;
      s.ssh = undefined;
      s.shellName = await api.ptySpawnShell(
        id, s.terminal.rows, s.terminal.cols, cwd, stg.shellPath ?? "", s.inputToken,
      );
      s.spawned = true;
      setShellName(id, deriveShellName(s.shellName));
      if (initialCommand) {
        // Give the shell a moment to print its prompt before we send input
        await new Promise<void>(r => setTimeout(r, 400));
        await api.ptyWrite(id, initialCommand + "\r");
      }
    } catch (e) {
      s.terminal.writeln(`\r\nFailed to start shell: ${e}`);
      markExited(id);
    }
  }

  // attach 一个 run 专用终端 tab 到一个即将 spawn 的 PTY session（run 流程专用）。
  // 与 createSession 不同：此处 **不 spawn PTY**——run 流程的 spawn 由调用方
  // （useRunProcess）在拿到本函数返回的真实 cols 后再发起，让 ConPTY 从第一帧
  // 起即与 xterm 列宽一致，避免用固定 80 列 spawn 导致 spawn→resize 窗口期内
  // 长行被提前 wrap 割裂（割裂的输出会永久留在 buffer 里）。
  // 返回 fit 出的 {rows, cols}（下限 clamp），容器无宽度时返回 null。
  function attachSession(workspaceKey: string, id: string, label: string, clearFirst = false): { rows: number; cols: number } | null {
    ensureSettingsWatchers();
    const dimsOf = (t: Terminal) => ({ rows: Math.max(2, t.rows), cols: Math.max(10, t.cols) });
    const existing = sessions.get(id);
    if (existing) {
      existing.spawned = true;
      clearExited(id); // run 重启时把 exited 复位（核心已导出 clearExited）
      if (clearFirst) existing.terminal.clear();
      setActiveTab(workspaceKey, id);
      switchTo(id);
      ensurePolling();
      return dimsOf(existing.terminal);
    }
    if (!containerEl) return null;
    // 同 createSession：入口 ensureSettingsWatchers 已保证非空
    const stg = settingsRef!;
    const wpCfg2 = windowsPtyConfig();
    const terminal = new Terminal({
      cursorBlink: true, fontSize: stg.fontSize, fontFamily: stg.terminalFontFamily || MONO_FONT_STACK,
      theme: buildXtermTheme(), allowProposedApi: true,
      ...(wpCfg2 ? { windowsPty: wpCfg2 } : {}),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    registerSearch(id, terminal);
    const div = document.createElement("div");
    div.className = "wb-term-pane";
    containerEl.appendChild(div);
    div.style.display = "";
    terminal.open(div);
    fitAddon.fit();
    terminal.onData((data) => {
      api.ptyWrite(id, data).catch((e) => {
        // 同 createSession：高频路径失败必须有可见反馈，防键击无声丢失。
        const sess = sessions.get(id);
        if (sess && sess.spawned) {
          console.warn("[terminal] ptyWrite failed:", id, e);
          sess.terminal.writeln("\r\n\x1b[31m[终端写入失败]\x1b[0m");
        }
      });
    });
    const observer = new ResizeObserver(() => {
      fitAddon.fit(); api.ptyResize(id, terminal.rows, terminal.cols).catch(() => {});
    });
    observer.observe(div);
    // spawned=false：PTY 尚未 spawn（调用方稍后 runProcessStart + markSpawned）。
    // ensurePolling 自动跳过未 spawn session；poll_pty_output 对不存在 session
    // 返回空字符串，无写入副作用。
    const session: WbSession = { id, workspaceKey, kind: "run", shellName: "", terminal, fitAddon, div, observer, spawned: false };
    sessions.set(id, session);
    addTab(workspaceKey, { id, label, shellName: "", exited: false, kind: "run" });
    switchTo(id);
    ensurePolling();
    ensureExitListener();
    return dimsOf(terminal);
  }

  // run 流程 spawn 成功后由 useRunProcess 调用：开启该 session 的输出轮询。
  // 在 attachSession 之后再调，保证 ConPTY 用真实 cols 创建后才取数。
  function markSpawned(id: string) {
    const s = sessions.get(id);
    if (s) s.spawned = true;
  }

  async function show() {
    visible.value = true;
    ensurePolling();
    setTimeout(() => {
      const s = sessions.get(coreActiveId.value);
      if (s) { s.fitAddon.fit(); s.terminal.focus(); }
    }, 200);
  }

  function hide() {
    visible.value = false;
    ensurePolling();   // 切到隐藏低频:visible 已 false,ensurePolling 检测到频率变化重建 timer
  }

  function toggle() {
    if (visible.value) hide();
    else show();
  }

  function clear() {
    const s = sessions.get(coreActiveId.value);
    if (s) s.terminal.clear();
  }

  async function restart(id: string, cwd: string) {
    const s = sessions.get(id);
    if (!s || s.kind !== "shell") return;   // run tab 不在此重启
    clearTask(s);
    clearExited(id);
    await spawnShell(id, cwd);
    s.terminal.focus();
  }

  function dispose() {
    stopPolling();
    unlistenExit?.();
    unlistenExit = null;
    for (const [id, s] of sessions) {
      clearTask(s);
      closeSessionSuggestions(s);
      api.ptyKill(id).catch((e) => console.warn("[terminal] ptyKill failed:", id, e));
      s.observer.disconnect();
      s.terminal.dispose();
      s.div.remove();
      unregisterSearch(id);
    }
    sessions.clear();
    refreshActiveTask();
    resetWorkbenchState();
    containerEl = null;
  }

  function killWorkspaceTerminals(workspaceKey: string) {
    const ids = killWorkspace(workspaceKey); // 核心返回待 kill 的 id
    for (const id of ids) {
      const s = sessions.get(id);
      if (s) {
        clearTask(s);
        closeSessionSuggestions(s);
        api.ptyKill(id).catch((e) => console.warn("[terminal] ptyKill failed:", id, e));
        s.observer.disconnect();
        s.terminal.dispose();
        s.div.remove();
        sessions.delete(id);
        unregisterSearch(id);
      }
    }
    refreshActiveTask();
  }

  return {
    visible,
    activeTask,
    tabs: coreTabs,
    activeId: coreActiveId,
    activeExited: coreActiveExited,
    init,
    createSession,
    attachSession,
    markSpawned,
    switchTo,
    closeSession,
    show,
    hide,
    toggle,
    clear,
    restart,
    approveTask,
    rejectTask,
    dismissTask,
    stopTask,
    dispose,
    killWorkspaceTerminals,
    setActiveWorkspace: coreSetActiveWorkspace,
  };
}
