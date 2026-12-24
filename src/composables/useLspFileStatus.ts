/**
 * 单个文件对应的 LSP 状态（打开文件的头部语言标签用）：
 * 只读 Host 状态板（`lsp_status` 快照 + `lsp-status` 事件），**不主动 ensure**
 * （不等同于 useLspStatus 的全项目探测——那会拉起用户没打开过的语言的 server）。
 * 开关关着时直接是「未开启」；开启后由编辑器 didOpen 拉起的 server 会经状态板事件反映过来。
 */
import { computed, ref, watch, getCurrentScope, onScopeDispose } from "vue";
import { api, listen } from "../api";
import { sameRoot, useLsp } from "./useLsp";
import { boardNote, PHASE_STATUS, type LspBoardStatus, type LspServerStatus } from "./useLspStatus";

export function useLspFileStatus(getWorkspaceRoot: () => string, getLang: () => string | undefined) {
  const lsp = useLsp();
  const root = computed(() => getWorkspaceRoot());
  const lang = computed(() => getLang());
  const enabled = computed(() => !!root.value && lsp.isLspOn(root.value));

  /** 该语言的 Host 状态板条目；没被拉起过 / 关着 = null。 */
  const board = ref<LspBoardStatus | null>(null);
  const now = ref(Date.now());

  let disposed = false;
  let generation = 0;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let listening: Promise<void> | null = null;
  let unlistenBoard: (() => void) | null = null;
  let unlistenDead: (() => void) | null = null;

  function matches(b: { workspaceRoot: string; lang: string }): boolean {
    return sameRoot(b.workspaceRoot, root.value) && b.lang === lang.value;
  }

  function syncTicker() {
    const b = board.value;
    const busy =
      !!b &&
      (["starting", "loading", "indexing"].includes(b.phase) || (b.phase === "ready" && !!b.sleepAt));
    if (busy && !ticker) ticker = setInterval(() => (now.value = Date.now()), 1000);
    else if (!busy && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  async function ensureListening() {
    if (!listening) {
      listening = (async () => {
        unlistenBoard = await listen<LspBoardStatus>("lsp-status", (ev) => {
          if (disposed || !enabled.value || !matches(ev.payload)) return;
          board.value = ev.payload;
          syncTicker();
        });
        unlistenDead = await listen("lsp-server-dead", () => {
          if (!disposed) void refresh();
        });
        if (disposed) {
          unlistenBoard?.();
          unlistenDead?.();
        }
      })().catch(() => {
        unlistenBoard?.();
        unlistenDead?.();
        listening = null;
      });
    }
    await listening;
  }

  /** 重读快照（挂载 / 开关 / 语言变化 / server 死时调）。 */
  async function refresh() {
    const current = ++generation;
    const r = root.value;
    const l = lang.value;
    if (!r || !l || !enabled.value) {
      board.value = null;
      syncTicker();
      return;
    }
    await ensureListening();
    const snap = await api.lspStatus(r).catch(() => null);
    if (disposed || current !== generation) return;
    if (Array.isArray(snap)) {
      board.value = (snap as LspBoardStatus[]).find((b) => matches(b)) ?? null;
    }
    syncTicker();
  }

  /** 手动启动/重试该语言的 server（状态板没有它时用）。 */
  async function ensure(): Promise<void> {
    const r = root.value;
    const l = lang.value;
    if (!r || !l) return;
    await api.lspEnsureServer(r, l).catch(() => null);
    await refresh();
  }

  /** "未开启" 由 enabled 单独表达；这里开启后的状态。 */
  const status = computed<LspServerStatus>(() =>
    board.value ? PHASE_STATUS[board.value.phase] : "idle",
  );
  const note = computed(() => (board.value ? boardNote(board.value, now.value) : undefined));
  const memory = computed(() => board.value?.memory);
  const error = computed(() => board.value?.error);
  const progress = computed(() => board.value?.progress);

  watch(
    [root, lang, enabled],
    () => {
      board.value = null;
      syncTicker();
      const r = root.value;
      if (r) void lsp.refreshLspSwitch(r);
      void refresh();
    },
    { immediate: true },
  );

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      generation++;
      if (ticker) clearInterval(ticker);
      unlistenBoard?.();
      unlistenDead?.();
    });
  }

  return { enabled, status, note, memory, error, progress, board, refresh, ensure };
}
