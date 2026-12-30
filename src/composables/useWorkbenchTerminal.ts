import { ref, shallowReactive, reactive, watch, nextTick } from "vue";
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
  genSessionId,
  addTab,
  removeTab,
  markExited,
  clearExited,
  allSessionIds,
  setShellName,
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

interface WbSession {
  id: string;
  workspaceKey: string;
  kind: WbTabKind;
  shellName: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  div: HTMLDivElement;
  observer: ResizeObserver | null;
  spawned: boolean;
  mounted: boolean;
  inputToken?: string;
  awaitingInlineRequest?: boolean;
  ssh?: TerminalRemoteShell;
  task?: TerminalTask;
  execution?: TaskExecution;
}

const sessions = new Map<string, WbSession>();
const sessionVersion = ref(0);
const shellNames = reactive<Record<string, string>>({});
/** 程序经 OSC 0/2 设的标题（Claude Code / Qoder 等的旋转符 + 状态）。空 = 回退 shell 名。 */
const oscTitles = reactive<Record<string, string>>({});
const exitedMap = reactive<Record<string, boolean>>({});
const tasks = shallowReactive<Record<string, TerminalTask | undefined>>({});
let nextTaskId = 0;
let nextSuggestionTurnId = 0;

const MAX_COMMAND_OUTPUT = 3000;
const MAX_OUTPUT_TAIL = 8000;

function bump() { sessionVersion.value++; }

const MAX_OSC_TITLE = 200;

/** 终端标题清洗：去控制字符、修剪空白、限长；清洗后为空返回空串（调用方回退 shell 名）。 */
function normalizeOscTitle(raw: string): string {
  const clean = raw.replace(/[\x00-\x1f\x7f]/g, "").trim();
  return clean.length > MAX_OSC_TITLE ? clean.slice(0, MAX_OSC_TITLE) : clean;
}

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

function syncTask(session: WbSession) {
  tasks[session.id] = session.task;
}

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
  syncTask(session);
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

function resolveSession(sessionId?: string): WbSession | undefined {
  if (sessionId) return sessions.get(sessionId);
  for (const s of sessions.values()) if (s.task) return s;
  return undefined;
}

async function approveTask(command: string, sessionId?: string) {
  const session = resolveSession(sessionId);
  const task = session?.task;
  if (!session || !task || task.phase !== "review" || !session.spawned || session.kind !== "shell") return;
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
  if (session.mounted) session.terminal.focus();
  if (!exitPromise) {
    clearTask(session, true);
    return;
  }
  const result = await exitPromise;
  if (result.code === null || session.task !== task) return;
  if (result.code === 130) {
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

function rejectTask(sessionId?: string) {
  const session = resolveSession(sessionId);
  const task = session?.task;
  if (!session || !task || task.phase !== "review") return;
  if (task.currentTurn) task.currentTurn.outcome = "rejected";
  clearTask(session, true);
}

function dismissTask(sessionId?: string) {
  const session = resolveSession(sessionId);
  const task = session?.task;
  if (!session || !task) return;
  if (task.phase === "done" || task.phase === "needs_details") clearTask(session, true);
}

function stopTask(sessionId?: string) {
  const session = resolveSession(sessionId);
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
  syncTask(session);
  settleExecution(session, null);
  if (focus && session.mounted) session.terminal.focus();
}

// ---- 命令执行 / 退出码 ------------------------------------------------------

function supportsExitTracking(session: WbSession): boolean {
  if (session.kind !== "shell") return false;
  if (session.ssh) return session.ssh.shell === "bash" || session.ssh.shell === "zsh";
  const raw = (session.shellName || "").toLowerCase();
  const name = raw.replace(/\.exe$/, "");
  if (name === "pwsh" || name === "powershell") return true;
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

export interface OutputTailOptions {
  maxLines?: number;
  maxChars?: number;
}

export interface OutputTail {
  text: string;
  lines: number;
  truncated: boolean;
}

/** 读某个终端缓冲区末尾（最多 maxLines 行 / maxChars 字符）：给 agent 的 project_task_status 看
 *  运行输出用。终端会话不存在（标签已关 / 还没开）返回 null。软换行续行会接回上一行。 */
function readOutputTail(id: string, opts: OutputTailOptions = {}): OutputTail | null {
  const s = sessions.get(id);
  if (!s) return null;
  const maxLines = Math.max(1, Math.floor(opts.maxLines ?? 80));
  const maxChars = Math.max(100, Math.floor(opts.maxChars ?? 8000));
  const buffer = s.terminal.buffer.active;
  const total = buffer.length;
  const lines: string[] = [];
  for (let i = total - 1; i >= 0 && lines.length < maxLines; i -= 1) {
    const row = buffer.getLine(i);
    if (!row) continue;
    const text = row.translateToString(true);
    if (row.isWrapped && lines.length > 0) lines[lines.length - 1] = text + lines[lines.length - 1];
    else lines.push(text);
  }
  lines.reverse();
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  const joined = stripTerminalControl(lines.join("\n")).trimEnd();
  const truncated = total > maxLines || joined.length > maxChars;
  const text = joined.length > maxChars ? joined.slice(-maxChars) : joined;
  return { text, lines: text ? text.split("\n").length : 0, truncated };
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

const POLL_INTERVAL = 100;

let hostEl: HTMLDivElement | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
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
      if (s.terminal) s.terminal.options.theme = buildXtermTheme();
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

function ensurePolling() {
  if (pollTimer) return;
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
  }, POLL_INTERVAL);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function ensureExitListener() {
  if (unlistenExit) return;
  listen<string>("pty-exit", (event) => {
    try {
      const p = JSON.parse(event.payload) as { session_id: string; success?: boolean };
      const s = sessions.get(p.session_id);
      if (s) {
        clearTask(s);
        s.spawned = false;
        exitedMap[s.id] = true;
        closeSessionSuggestions(s);
        if (s.kind === "run") {
          void api.pollPtyOutput(s.id).then((tail) => {
            if (tail) s.terminal.write(tail);
            const result = p.success === true ? "执行完成" : p.success === false ? "进程异常退出" : "进程已退出";
            s.terminal.write(`\r\n\x1b[36m[${result}]\x1b[0m\r\n`);
          });
        }
      }
      markExited(p.session_id);
      bump();
    } catch (_) { /* ignore */ }
  }).then((fn) => { unlistenExit = fn; });
}

function createTerminalDiv() {
  const div = document.createElement("div");
  div.className = "wb-term-pane";
  div.style.display = "";
  const target = hostEl ?? document.body;
  target.appendChild(div);
  return div;
}

/** 按容器实际尺寸适配 xterm 并把行列数回报给 PTY。容器不可见（display:none，尺寸为 0）时
 *  跳过——否则 FitAddon 会把终端压成 2×1 并把假尺寸发给 PTY，隐藏标签里的 TUI 会被重排冲坏。 */
function fitMountedTerminal(s: WbSession): boolean {
  if (s.div.clientWidth === 0 || s.div.clientHeight === 0) return false;
  s.fitAddon.fit();
  if (s.terminal.rows > 0 && s.terminal.cols > 0) {
    api.ptyResize(s.id, s.terminal.rows, s.terminal.cols).catch(() => {});
  }
  return true;
}

function wireTerminal(id: string, terminal: Terminal, div: HTMLDivElement, observerRef: { current: ResizeObserver | null }) {
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  registerSearch(id, terminal);
  terminal.open(div);
  fitAddon.fit();
  const observer = new ResizeObserver(() => {
    const s = sessions.get(id);
    if (!s?.mounted) return;
    fitMountedTerminal(s);
  });
  observer.observe(div);
  observerRef.current = observer;
  return fitAddon;
}

export function useWorkbenchTerminal() {
  ensureSettingsWatchers();

  /** App 挂载一个常驻宿主容器（离屏），新会话的 xterm div 先落在这里，标签挂载后搬进标签容器。 */
  function init(container: HTMLDivElement) {
    hostEl = container;
  }

  function newTerminal(): Terminal {
    const stg = settingsRef!;
    const wpCfg = windowsPtyConfig();
    return new Terminal({
      cursorBlink: true,
      fontSize: stg.fontSize,
      fontFamily: stg.terminalFontFamily || MONO_FONT_STACK,
      theme: buildXtermTheme(),
      allowProposedApi: true,
      ...(wpCfg ? { windowsPty: wpCfg } : {}),
    });
  }

  /** 建/取一个 shell 会话的 xterm 与标签（id 可由中标签预先生成）；PTY 进程不在这里起——
   *  等标签挂进真实容器、xterm 按真实尺寸适配好之后再调 {@link startShellSession}。返回 id。 */
  function ensureShellSession(id: string, opts: { workspaceKey: string; cwd: string; initialCommand?: string }): string {
    const existing = sessions.get(id);
    if (existing) return id;
    const terminal = newTerminal();
    const div = createTerminalDiv();
    const observerRef = { current: null as ResizeObserver | null };
    const fitAddon = wireTerminal(id, terminal, div, observerRef);
    const session: WbSession = {
      id,
      workspaceKey: opts.workspaceKey,
      kind: "shell",
      shellName: "",
      terminal,
      fitAddon,
      div,
      observer: observerRef.current,
      spawned: false,
      mounted: false,
    };
    sessions.set(id, session);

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
      if (!s?.inputToken || !s.spawned || !s.awaitingInlineRequest || !s.mounted) return true;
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
      } catch { /* ignore malformed */ }
      return true;
    });

    // 程序经 OSC 0/2 设标题（Claude Code 等用它演旋转符 + 状态）→ 跟系统终端一样反映到标签
    terminal.onTitleChange((raw) => {
      const clean = normalizeOscTitle(raw);
      if (clean) oscTitles[id] = clean;
      else delete oscTitles[id];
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
        const sess = sessions.get(id);
        if (sess && sess.spawned) {
          console.warn("[terminal] ptyWrite failed:", id, e);
          sess.terminal.writeln("\r\n\x1b[31m[终端写入失败]\x1b[0m");
        }
      });
    });

    addTab(opts.workspaceKey, { id, label: opts.initialCommand || "", shellName: "", exited: false, kind: "shell" });
    ensurePolling();
    ensureExitListener();
    bump();
    return id;
  }

  /** 起 shell 进程。必须在 xterm 已挂进真实容器并完成首次适配之后调用：PTY 从第一帧起
   *  就要拿到真实行列数，否则全屏 TUI 会按错误行数「预留」屏幕、画在旧内容上。 */
  function startShellSession(id: string, cwd: string, initialCommand?: string): void {
    void spawnShell(id, cwd, initialCommand);
  }

  function hasSession(id: string): boolean {
    return sessions.has(id);
  }

  /** 把一个会话的 xterm div 搬进标签容器并适配尺寸。同步先适配一次（可见容器），
   *  spawn 要立刻拿到真实行列数；nextTick 再补一次布局稳定后的适配与聚焦。 */
  function attachContainer(id: string, container: HTMLElement) {
    const s = sessions.get(id);
    if (!s) return false;
    if (s.div.parentElement !== container) {
      container.appendChild(s.div);
    }
    s.mounted = true;
    fitMountedTerminal(s);
    nextTick(() => {
      if (sessions.get(id) !== s) return;
      fitMountedTerminal(s);
      s.terminal.focus();
    });
    return true;
  }

  /** 标签卸载：只摘挂载态，不销毁会话（标签跨分屏组移动时复用原会话）。 */
  function detachContainer(id: string) {
    const s = sessions.get(id);
    if (!s) return;
    s.mounted = false;
    if (s.div.parentElement && hostEl) {
      hostEl.appendChild(s.div);
    }
  }

  function shellNameOf(id: string): string {
    void sessionVersion.value;
    return shellNames[id] ?? "";
  }

  /** 程序经 OSC 0/2 设的标题（空 = 没设 / 已清空）。 */
  function oscTitleOf(id: string): string {
    void sessionVersion.value;
    return oscTitles[id] || "";
  }

  function isExited(id: string): boolean {
    void sessionVersion.value;
    return exitedMap[id] === true;
  }

  function taskOf(id: string): TerminalTask | undefined {
    return tasks[id];
  }

  function closeSession(id: string) {
    const s = sessions.get(id);
    if (!s) return;
    clearTask(s);
    closeSessionSuggestions(s);
    api.ptyKill(id).catch((e) => console.warn("[terminal] ptyKill failed:", id, e));
    s.observer?.disconnect();
    s.terminal.dispose();
    s.div.remove();
    sessions.delete(id);
    unregisterSearch(id);
    delete shellNames[id];
    delete oscTitles[id];
    delete exitedMap[id];
    delete tasks[id];
    removeTab(id);
    bump();
    if (allSessionIds().length === 0) stopPolling();
  }

  async function spawnShell(id: string, cwd: string, initialCommand?: string) {
    const s = sessions.get(id);
    if (!s || s.spawned) return;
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
      const name = deriveShellName(s.shellName);
      shellNames[id] = name;
      setShellName(id, name);
      bump();
      if (initialCommand) {
        await new Promise<void>(r => setTimeout(r, 400));
        await api.ptyWrite(id, initialCommand + "\r");
      }
    } catch (e) {
      s.terminal.writeln(`\r\nFailed to start shell: ${e}`);
      markExited(id);
      exitedMap[id] = true;
      bump();
    }
  }

  /** attach 一个 run 专用终端会话（PTY 由调用方 runProcessStart 拉起）。 */
  function attachSession(workspaceKey: string, id: string, label: string, clearFirst = false): { rows: number; cols: number } | null {
    ensureSettingsWatchers();
    const stg = settingsRef!;
    const dimsOf = (t: Terminal) => ({ rows: Math.max(2, t.rows), cols: Math.max(10, t.cols) });
    const existing = sessions.get(id);
    if (existing) {
      existing.spawned = true;
      delete exitedMap[id];
      clearExited(id);
      if (clearFirst) existing.terminal.clear();
      ensurePolling();
      bump();
      return dimsOf(existing.terminal);
    }
    const terminal = newTerminal();
    const div = createTerminalDiv();
    const observerRef = { current: null as ResizeObserver | null };
    const fitAddon = wireTerminal(id, terminal, div, observerRef);
    const session: WbSession = {
      id,
      workspaceKey,
      kind: "run",
      shellName: "",
      terminal,
      fitAddon,
      div,
      observer: observerRef.current,
      spawned: false,
      mounted: false,
    };
    sessions.set(id, session);
    terminal.onData((data) => {
      api.ptyWrite(id, data).catch((e) => {
        const sess = sessions.get(id);
        if (sess && sess.spawned) {
          console.warn("[terminal] ptyWrite failed:", id, e);
          sess.terminal.writeln("\r\n\x1b[31m[终端写入失败]\x1b[0m");
        }
      });
    });
    addTab(workspaceKey, { id, label, shellName: "", exited: false, kind: "run" });
    ensurePolling();
    ensureExitListener();
    void stg;
    bump();
    return dimsOf(terminal);
  }

  function markSpawned(id: string) {
    const s = sessions.get(id);
    if (s) { s.spawned = true; bump(); }
  }

  function clear(id: string) {
    sessions.get(id)?.terminal.clear();
  }

  async function restart(id: string, cwd: string) {
    const s = sessions.get(id);
    if (!s || s.kind !== "shell") return;
    clearTask(s);
    delete oscTitles[id];
    delete exitedMap[id];
    clearExited(id);
    bump();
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
      s.observer?.disconnect();
      s.terminal.dispose();
      s.div.remove();
      unregisterSearch(id);
      delete shellNames[id];
      delete oscTitles[id];
      delete exitedMap[id];
      delete tasks[id];
    }
    sessions.clear();
    resetWorkbenchState();
    hostEl = null;
  }

  function killWorkspaceTerminals(workspaceKey: string) {
    const ids: string[] = [];
    for (const [id, s] of sessions) if (s.workspaceKey === workspaceKey) ids.push(id);
    for (const id of ids) closeSession(id);
  }

  return {
    sessionVersion,
    init,
    genSessionId,
    ensureShellSession,
    startShellSession,
    hasSession,
    attachSession,
    attachContainer,
    detachContainer,
    markSpawned,
    shellNameOf,
    oscTitleOf,
    isExited,
    readOutputTail,
    taskOf,
    closeSession,
    clear,
    restart,
    approveTask,
    rejectTask,
    dismissTask,
    stopTask,
    dispose,
    killWorkspaceTerminals,
  };
}
