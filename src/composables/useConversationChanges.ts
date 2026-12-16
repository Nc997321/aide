import { computed, reactive, watch, getCurrentScope, onScopeDispose } from "vue";
import { useSessionState, isSessionUntracked } from "./useSessionState";
import { useSessionWorkspaces } from "./useSessionWorkspaces";
import { isPendingSession, getLastDispatchedPrompt, resetPaginationForRevert } from "./useChatSession";
import { useModal } from "./useModal";
import { api, listen } from "../api";
import type { ChangeRound, ChangeFile, TouchedFile } from "../types";
import {
  createChangeAttribution,
  mergeTouches,
  toChangeFiles,
  type ChangeAttribution,
} from "./useChangeAttribution";

export type { ChangeRound, ChangeFile };

/** 文件事件防抖：后端已归集（300ms 静默 + 2s 冷却），前端 250ms trailing 合并即可。 */
const LIVE_REFRESH_DEBOUNCE = 250;

// ── 变更归属归集器（模块级单例）──
let attribution: ChangeAttribution | null = null;
let attributionAttached = false;

/** 会话所属工作区根——会话级事实，撤回/git 调用都从这里取，不随轮次漂移。 */
function sessionWsRoot(sid: string): string | null {
  return useSessionWorkspaces().workspaceOf(sid)?.wsPath || null;
}

function changeAttribution(): ChangeAttribution {
  if (!attribution) {
    attribution = createChangeAttribution({
      rootOf: sessionWsRoot,
      isTracked: (sid) => !isSessionUntracked(sid),
    });
  }
  if (!attributionAttached) {
    attributionAttached = true;
    void listen("chat-event", (e) => {
      attribution?.ingest((e.payload ?? {}) as Record<string, unknown>);
    }).catch(() => {
      console.warn("[changelog] chat-event subscribe failed, change attribution disabled");
    });
  }
  return attribution;
}

function applyTouches(round: ChangeRound, incoming: TouchedFile[]): void {
  round.touches = mergeTouches(round.touches ?? [], incoming);
  round.files = toChangeFiles(round.touches);
}

/** per-sid 轮次跟踪器：模块级共享——关闭会话后窄标签仍能读保留的记录。 */
interface RoundTracker {
  rounds: ChangeRound[];
  roundCounter: number;
  diskTailIndex: number;
  loaded: boolean;
  lastState: string;
  reverting: boolean;
  pendingRewindPosition: number | null;
  pendingOp: Promise<unknown>;
}

function stripRuntimeFields(r: ChangeRound): ChangeRound {
  const copy = { ...r };
  delete copy.pending;
  delete copy.touches;
  return copy;
}

function newTracker(): RoundTracker {
  return {
    rounds: [],
    roundCounter: 0,
    diskTailIndex: -1,
    loaded: false,
    lastState: "",
    reverting: false,
    pendingRewindPosition: null,
    pendingOp: Promise.resolve(),
  };
}

const trackers = reactive(new Map<string, RoundTracker>());

/** 取或建 tracker（建时惰性排队磁盘加载；返回 reactive 代理，所有变更走代理）。 */
function ensureTracker(sid: string): RoundTracker {
  let t = trackers.get(sid);
  if (t) return t;
  trackers.set(sid, newTracker());
  t = trackers.get(sid)!;
  const tr = t;
  tr.pendingOp = tr.pendingOp.then(async () => {
    try {
      const saved = await api.loadSessionChanges(sid);
      if (!tr.loaded) {
        const list = Array.isArray(saved) ? saved.map((r) => ({ ...r })) : [];
        tr.rounds = list;
        if (list.length > 0) {
          tr.roundCounter = list[list.length - 1].index;
          tr.diskTailIndex = list[list.length - 1].index;
        }
      }
    } catch (_) {
      if (!tr.loaded) tr.rounds = [];
    }
    tr.loaded = true;
  });
  return t;
}

async function save(sid: string) {
  if (!sid || isPendingSession(sid)) return;
  const t = trackers.get(sid);
  if (!t) return;
  const list = t.rounds.filter((r) => !r.pending).map(stripRuntimeFields);
  const tail = list[list.length - 1];
  try {
    if (tail && tail.index === t.diskTailIndex + 1) {
      await api.appendSessionChange(sid, tail);
    } else {
      await api.saveSessionChanges(sid, list);
    }
    t.diskTailIndex = tail ? tail.index : -1;
  } catch (e) {
    console.warn("[changelog] save session changes failed, rounds will be lost on session switch/restart:", e);
  }
}

function startRound(sid: string) {
  if (isPendingSession(sid)) return;
  const prompt = getLastDispatchedPrompt(sid) || undefined;
  const t = ensureTracker(sid);
  t.pendingOp = t.pendingOp.then(async () => {
    const stale = t.rounds.find((r) => r.pending);
    if (stale) stale.pending = false;
    try {
      t.pendingRewindPosition = await api.sessionJsonlSize(sid);
    } catch (_) {
      t.pendingRewindPosition = null;
    }
    let baseRev: string | undefined;
    const root = sessionWsRoot(sid);
    if (root) {
      try {
        baseRev = (await api.gitHeadRev(root)) ?? undefined;
      } catch (e) {
        console.warn("[changelog] read HEAD rev failed, this round has no baseline:", e);
      }
    }
    t.roundCounter += 1;
    t.rounds.push({
      index: t.roundCounter,
      time: new Date().toLocaleTimeString(),
      files: [],
      rewindTo: t.pendingRewindPosition ?? undefined,
      prompt,
      pending: true,
      baseRev,
    });
  });
}

function solidifyRound(sid: string) {
  const t = trackers.get(sid);
  if (!t) return;
  t.pendingOp = t.pendingOp.then(async () => {
    if (t.reverting) return;
    const touches = changeAttribution().drain(sid);
    const round = [...t.rounds].reverse().find((r) => r.pending);
    if (round) {
      applyTouches(round, touches?.files ?? []);
      round.pending = false;
    } else {
      t.roundCounter += 1;
      const created: ChangeRound = {
        index: t.roundCounter,
        time: new Date().toLocaleTimeString(),
        files: [],
        rewindTo: t.pendingRewindPosition ?? undefined,
        prompt: getLastDispatchedPrompt(sid) || undefined,
      };
      applyTouches(created, touches?.files ?? []);
      t.rounds.push(created);
    }
    t.pendingRewindPosition = null;
    await save(sid);
  });
}

// ── 全局状态监听（模块级只装一次）：所有会话（含后台）的轮次起止都走这里 ──
const { state: sessionState } = useSessionState();
watch(
  sessionState,
  () => {
    for (const sid of Object.keys(sessionState)) {
      const newState = sessionState[sid];
      if (!newState || isPendingSession(sid)) continue;
      const t = trackers.get(sid);
      const prev = t ? t.lastState : "";
      if (newState === prev) continue;
      if (!t && newState !== "running") continue;
      const tr = ensureTracker(sid);
      tr.lastState = newState;
      if (newState === "running" && prev !== "attention") startRound(sid);
      if ((newState === "waiting" || newState === "stopped") && (prev === "running" || prev === "attention")) {
        solidifyRound(sid);
      }
    }
  },
  { deep: true },
);

/** 测试钩子：丢弃归集器单例与全部 tracker。 */
export function __resetForTest(): void {
  attribution = null;
  trackers.clear();
}

export function useConversationChanges(
  sessionId: () => string,
  cwdOverride?: () => string | undefined,
) {
  void changeAttribution();
  const modal = useModal();
  const viewSid = () => sessionId() || "";

  // ── 实时刷新：本视图存在 pending 轮 → 订阅 file-tree-changed 事件 ──
  let unlistenFs: (() => void) | null = null;
  let fsRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  const hasViewPending = computed(() => {
    const sid = viewSid();
    const t = sid ? trackers.get(sid) : undefined;
    return !!t && t.rounds.some((r) => r.pending);
  });

  watch(hasViewPending, (on) => {
    if (on) void attachLiveRefresh();
    else detachLiveRefresh();
  });

  async function attachLiveRefresh() {
    if (unlistenFs) return;
    try {
      unlistenFs = await listen<string[]>("file-tree-changed", () => scheduleLiveRefresh());
    } catch (_) {
      unlistenFs = null;
    }
  }

  function detachLiveRefresh() {
    unlistenFs?.();
    unlistenFs = null;
    if (fsRefreshTimer) {
      clearTimeout(fsRefreshTimer);
      fsRefreshTimer = null;
    }
  }

  function scheduleLiveRefresh() {
    if (fsRefreshTimer) clearTimeout(fsRefreshTimer);
    fsRefreshTimer = setTimeout(async () => {
      fsRefreshTimer = null;
      const sid = viewSid();
      const t = sid ? trackers.get(sid) : undefined;
      if (!t) return;
      const round = [...t.rounds].reverse().find((r) => r.pending);
      if (!round) return;
      const touches = changeAttribution().drain(sid);
      if (!touches) return;
      applyTouches(round, touches.files);
    }, LIVE_REFRESH_DEBOUNCE);
  }

  // 视图切入某会话时补建/加载它的 tracker
  watch(
    () => sessionId(),
    (newSid) => {
      if (!newSid || isPendingSession(newSid)) return;
      ensureTracker(newSid);
    },
    { immediate: true },
  );

  const rounds = computed<ChangeRound[]>(() => trackers.get(viewSid())?.rounds ?? []);

  function sessionCwd(sid: string): string | undefined {
    return cwdOverride?.() ?? sessionWsRoot(sid) ?? undefined;
  }

  async function revertFile(sid: string, filePath: string) {
    const cwd = sessionCwd(sid);
    try {
      await api.gitRevertFile(filePath, cwd);
    } catch (e) {
      console.error("[changelog] revert file failed:", filePath, e);
      throw e;
    }
  }

  async function revertRound(round: ChangeRound) {
    const sid = viewSid();
    const curState = sid ? sessionState[sid] : undefined;
    const active = !!curState && curState !== "stopped";
    const ok = await modal.confirm(
      "撤回到此处",
      active
        ? "Aide 正在运行，回滚将强制终止进程。对话与文件将回滚到该轮开始之前，此操作不可撤销。确定继续？"
        : "对话与文件将回滚到该轮开始之前，此操作不可撤销。确定继续？",
      "撤回",
      true,
    );
    if (!ok) return;

    const t = trackers.get(sid);
    if (!t) return;
    t.reverting = true;
    try {
      if (active) await api.stopChatSession(sid);
      if (typeof round.rewindTo === "number" && sid) {
        try {
          await api.truncateSessionJsonl(sid, round.rewindTo);
        } catch (e) {
          console.error("[changelog] truncate session jsonl failed, revert aborted (no files were restored):", e);
          throw e;
        }
      }
      for (const r of t.rounds) {
        if (r.index < round.index) continue;
        for (const f of r.files) await revertFile(sid, f.path);
      }
    } finally {
      t.reverting = false;
      t.pendingRewindPosition = null;
    }
    t.rounds = t.rounds.filter((r) => r.index < round.index);
    t.roundCounter = t.rounds.length;
    if (sid) resetPaginationForRevert(sid);
    await save(sid);
  }

  async function revertSingleFile(round: ChangeRound, filePath: string) {
    const sid = viewSid();
    await revertFile(sid, filePath);
    round.files = round.files.filter((f) => f.path !== filePath);
    if (round.touches) round.touches = round.touches.filter((f) => f.path !== filePath);
    if (sid) await save(sid);
  }

  async function revertFileGlobally(filePath: string) {
    const sid = viewSid();
    await revertFile(sid, filePath);
    const t = trackers.get(sid);
    if (!t) return;
    for (const r of t.rounds) {
      r.files = r.files.filter((f) => f.path !== filePath);
      if (r.touches) r.touches = r.touches.filter((f) => f.path !== filePath);
    }
    if (sid) await save(sid);
  }

  if (getCurrentScope()) onScopeDispose(detachLiveRefresh);

  return { rounds, revertRound, revertSingleFile, revertFileGlobally };
}
