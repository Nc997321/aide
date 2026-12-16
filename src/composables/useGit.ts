import { ref, computed } from "vue";
import { api } from "../api";
import { createGitApi } from "../api/gitCwd";
import type { CommitEntry, CommitDetail, BranchInfo, GitStatusEntry, StashEntry, AheadBehind, FetchPullOutcome, TagEntry, CompareResult } from "../types";

/**
 * Git 状态 per 工作区实例：`useGit(cwd)` 按 cwd 缓存（不传 = Host 活动工作区）。
 * 窄标签列可同时开多个工作区的 Git 标签，各看各的（经 `createGitApi(cwd)` 把 cwd
 * 带给 Host 的 git 命令）。GitPanel 用显式 cwd；App 标题栏与 watcher 用默认实例。
 */

const LOG_PAGE_SIZE = 50;

function createGitStore(cwd?: string) {
    const git = createGitApi(cwd);

    const commits = ref<CommitEntry[]>([]);
    const branches = ref<BranchInfo[]>([]);
    const currentBranch = ref("");
    const detachedAt = ref("");
    const statusEntries = ref<GitStatusEntry[]>([]);
    const unpushedHashes = ref<Set<string>>(new Set());
    const projectRoot = ref(cwd ?? "");
    const loading = ref(false);
    const hasMoreCommits = ref(false);
    const loadingMore = ref(false);
    const expandedCommit = ref<string | null>(null);
    const commitDetail = ref<CommitDetail | null>(null);
    const detailLoading = ref(false);
    const pushing = ref(false);
    const pushError = ref("");
    const pulling = ref(false);
    const pullError = ref("");
    const fetching = ref(false);
    const fetchError = ref("");
    const stashes = ref<StashEntry[]>([]);
    const aheadBehind = ref<AheadBehind>({ ahead: 0, behind: 0, hasUpstream: false });

    const tags = ref<TagEntry[]>([]);
    const tagsLoading = ref(false);
    const compare = ref<CompareResult | null>(null);
    const compareLoading = ref(false);
    const compareError = ref("");

    let loadEpoch = 0;
    function isStale(epoch: number): boolean {
        return epoch !== loadEpoch;
    }

    const unstagedFiles = computed(() => statusEntries.value.filter((e) => !e.staged));
    const stagedFiles = computed(() => statusEntries.value.filter((e) => e.staged));
    const hasChanges = computed(() => statusEntries.value.length > 0);
    const hasUnpushed = computed(() => unpushedHashes.value.size > 0);
    const unpushedCount = computed(() => unpushedHashes.value.size);
    const conflictFiles = computed(() => statusEntries.value.filter((e) => e.status === "C"));
    const hasConflicts = computed(() => conflictFiles.value.length > 0);

    const isWindowsRoot = computed(() => /^[A-Za-z]:[\\/]/.test(projectRoot.value));

    function normalizeSlashes(p: string): string {
        return p.replace(/\\/g, "/");
    }

    function normalizeKey(p: string): string {
        const s = normalizeSlashes(p);
        return isWindowsRoot.value ? s.toLowerCase() : s;
    }

    function toRelKey(absPath: string): string | null {
        const root = projectRoot.value;
        if (!root) return null;
        const normRoot = normalizeKey(root).replace(/\/+$/, "");
        const normPath = normalizeKey(absPath);
        if (!normPath.startsWith(normRoot + "/")) return null;
        return normPath.slice(normRoot.length + 1);
    }

    function toAbsPath(relPath: string): string {
        const root = projectRoot.value;
        if (!root) return relPath;
        const sep = root.includes("\\") ? "\\" : "/";
        return root.replace(/[\\/]+$/, "") + sep + relPath.replace(/[\\/]/g, sep);
    }

    const statusByPath = computed(() => {
        const m = new Map<string, GitStatusEntry>();
        for (const e of statusEntries.value) m.set(normalizeKey(e.path), e);
        return m;
    });

    const STATUS_PRIORITY: Record<string, number> = { C: 5, D: 4, M: 3, R: 3, A: 2, "?": 1 };

    const dirtyDirs = computed(() => {
        const m = new Map<string, string>();
        for (const e of statusEntries.value) {
            const parts = normalizeKey(e.path).split("/");
            for (let i = 1; i < parts.length; i++) {
                const dir = parts.slice(0, i).join("/");
                const cur = m.get(dir);
                if (!cur || (STATUS_PRIORITY[e.status] ?? 0) > (STATUS_PRIORITY[cur] ?? 0)) {
                    m.set(dir, e.status);
                }
            }
        }
        return m;
    });

    function fileGitStatus(absPath: string): GitStatusEntry | null {
        const key = toRelKey(absPath);
        return key ? statusByPath.value.get(key) ?? null : null;
    }

    function dirGitStatus(absPath: string): string | null {
        const key = toRelKey(absPath);
        return key ? dirtyDirs.value.get(key) ?? null : null;
    }

    async function loadBranches(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        try {
            const list = await git.gitBranches();
            if (isStale(eff)) return;
            branches.value = list;
            const cur = list.find((b) => b.is_current);
            const name = cur?.name ?? "";
            const m = name.match(/^\(HEAD detached (?:at|from) (.+)\)$/);
            if (m) {
                detachedAt.value = m[1];
                currentBranch.value = "";
            } else {
                detachedAt.value = "";
                currentBranch.value = name;
            }
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadBranches failed:", e);
        }
    }

    async function loadCommits(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        loading.value = true;
        try {
            const page = await git.gitLog(LOG_PAGE_SIZE, currentBranch.value || null, 0);
            if (isStale(eff)) return;
            commits.value = page;
            hasMoreCommits.value = page.length >= LOG_PAGE_SIZE;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadCommits failed:", e);
            commits.value = [];
            hasMoreCommits.value = false;
        } finally {
            if (!isStale(eff)) loading.value = false;
        }
    }

    async function loadMoreCommits() {
        if (loadingMore.value || !hasMoreCommits.value) return;
        loadingMore.value = true;
        const eff = loadEpoch;
        try {
            const page = await git.gitLog(LOG_PAGE_SIZE, currentBranch.value || null, commits.value.length);
            if (isStale(eff)) return;
            commits.value = [...commits.value, ...page];
            hasMoreCommits.value = page.length >= LOG_PAGE_SIZE;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadMoreCommits failed:", e);
        } finally {
            loadingMore.value = false;
        }
    }

    async function loadStatus(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        try {
            const s = await git.gitStatus();
            if (isStale(eff)) return;
            statusEntries.value = s.entries;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadStatus failed:", e);
            statusEntries.value = [];
        }
    }

    async function loadUnpushed(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        try {
            const hashes = await git.gitUnpushedCommits();
            if (isStale(eff)) return;
            unpushedHashes.value = new Set(hashes);
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadUnpushed failed:", e);
            unpushedHashes.value = new Set();
        }
    }

    async function loadProjectRoot(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        if (cwd) {
            projectRoot.value = cwd;
            return;
        }
        try {
            const info = await api.getProjectInfo();
            if (isStale(eff)) return;
            projectRoot.value = info.root;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadProjectRoot failed:", e);
        }
    }

    async function loadStashes(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        try {
            const list = await git.gitStashList();
            if (isStale(eff)) return;
            stashes.value = list;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadStashes failed:", e);
            stashes.value = [];
        }
    }

    async function loadAheadBehind(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        try {
            const ab = await git.gitAheadBehind();
            if (isStale(eff)) return;
            aheadBehind.value = ab;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadAheadBehind failed:", e);
            aheadBehind.value = { ahead: 0, behind: 0, hasUpstream: false };
        }
    }

    async function loadTags(epoch?: number) {
        const eff = epoch ?? loadEpoch;
        tagsLoading.value = true;
        try {
            const list = await git.gitTags();
            if (isStale(eff)) return;
            tags.value = list;
        } catch (e) {
            if (isStale(eff)) return;
            console.error("[useGit] loadTags failed:", e);
            tags.value = [];
        } finally {
            tagsLoading.value = false;
        }
    }

    async function loadCompare(head: string, base?: string): Promise<void> {
        const eff = loadEpoch;
        compareLoading.value = true;
        compareError.value = "";
        try {
            const result = await git.gitCompareBranches(head, base ?? null);
            if (isStale(eff)) return;
            compare.value = result;
        } catch (e) {
            if (isStale(eff)) return;
            compareError.value = typeof e === "string" ? e : (e as Error).message || "对比加载失败";
            compare.value = null;
        } finally {
            compareLoading.value = false;
        }
    }

    function clearCompare() {
        compare.value = null;
        compareError.value = "";
    }

    async function loadAll(epoch?: number) {
        const eff = epoch ?? ++loadEpoch;
        await loadBranches(eff);
        await Promise.all([
            loadProjectRoot(eff),
            loadCommits(eff),
            loadStatus(eff),
            loadUnpushed(eff),
            loadStashes(eff),
            loadAheadBehind(eff),
        ]);
    }

    async function refreshAfterAction() {
        await Promise.all([loadCommits(), loadStatus(), loadUnpushed(), loadStashes(), loadAheadBehind()]);
    }

    async function loadCommitDetail(hash: string): Promise<CommitDetail> {
        return git.gitShow(hash);
    }

    async function toggleCommit(hash: string) {
        if (expandedCommit.value === hash) {
            expandedCommit.value = null;
            commitDetail.value = null;
            return;
        }
        expandedCommit.value = hash;
        detailLoading.value = true;
        try {
            commitDetail.value = await loadCommitDetail(hash);
        } catch (_) {
            commitDetail.value = null;
        } finally {
            detailLoading.value = false;
        }
    }

    async function switchBranch(branch: string) {
        await git.gitCheckout(branch);
        await loadAll();
    }

    async function createBranch(name: string) {
        await git.gitCreateBranch(name);
        await loadAll();
    }

    async function deleteBranch(name: string, force = false) {
        await git.gitDeleteBranch(name, force);
        await loadBranches();
    }

    async function doStageFile(path: string) {
        try { await git.gitStageFile(path); } catch (e) { console.error("[useGit] stageFile:", e); }
        await loadStatus();
    }

    async function doUnstageFile(path: string) {
        try { await git.gitUnstageFile(path); } catch (e) { console.error("[useGit] unstageFile:", e); }
        await loadStatus();
    }

    async function doStageAll() {
        try { await git.gitStageAll(); } catch (e) { console.error("[useGit] stageAll:", e); }
        await loadStatus();
    }

    async function doUnstageAll() {
        try { await git.gitUnstageAll(); } catch (e) { console.error("[useGit] unstageAll:", e); }
        await loadStatus();
    }

    async function doCommit(message: string, amend = false): Promise<string> {
        const hash = await git.gitCommit(message, amend);
        await refreshAfterAction();
        return hash;
    }

    async function doFetch(): Promise<FetchPullOutcome> {
        fetching.value = true;
        fetchError.value = "";
        try {
            const outcome = await git.gitFetch();
            await Promise.all([loadAheadBehind(), loadUnpushed(), loadBranches()]);
            return outcome;
        } catch (e) {
            fetchError.value = typeof e === "string" ? e : (e as Error).message || "Fetch failed";
            throw e;
        } finally {
            fetching.value = false;
        }
    }

    function clearFetchError() { fetchError.value = ""; }

    async function doStashPush(message?: string): Promise<void> {
        await git.gitStash(message?.trim() || null);
        await Promise.all([loadStatus(), loadStashes()]);
    }

    async function doStashApply(index: number): Promise<void> {
        await git.gitStashApply(index);
        await loadStatus();
    }

    async function doStashPop(index: number): Promise<void> {
        await git.gitStashPop(index);
        await Promise.all([loadStatus(), loadStashes()]);
    }

    async function doStashDrop(index: number): Promise<void> {
        await git.gitStashDrop(index);
        await loadStashes();
    }

    async function doRevertFile(path: string) {
        try { await git.gitRevertFile(path); } catch (e) { console.error("[useGit] revertFile:", e); }
        await loadStatus();
    }

    async function doPush(force?: boolean): Promise<void> {
        pushing.value = true;
        pushError.value = "";
        try {
            await git.gitPush(force ?? false);
            await refreshAfterAction();
        } catch (e) {
            pushError.value = typeof e === "string" ? e : (e as Error).message || "Push failed";
            throw e;
        } finally {
            pushing.value = false;
        }
    }

    async function doForcePush(): Promise<void> {
        return doPush(true);
    }

    async function doPull(): Promise<FetchPullOutcome> {
        pulling.value = true;
        pullError.value = "";
        try {
            const outcome = await git.gitPull();
            await refreshAfterAction();
            await loadBranches();
            return outcome;
        } catch (e) {
            pullError.value = typeof e === "string" ? e : (e as Error).message || "Pull failed";
            throw e;
        } finally {
            pulling.value = false;
        }
    }

    function clearPullError() { pullError.value = ""; }
    function clearPushError() { pushError.value = ""; }

    return {
        commits, branches, currentBranch, detachedAt, statusEntries,
        unstagedFiles, stagedFiles, hasChanges, conflictFiles, hasConflicts,
        unpushedHashes, hasUnpushed, unpushedCount, projectRoot,
        loading, hasMoreCommits, loadingMore, expandedCommit, commitDetail, detailLoading,
        statusByPath, dirtyDirs, fileGitStatus, dirGitStatus, toAbsPath,
        loadAll, loadCommits, loadMoreCommits, loadStatus, loadBranches, loadUnpushed,
        loadStashes, loadAheadBehind, refreshAfterAction,
        toggleCommit, switchBranch, createBranch, deleteBranch,
        doStageFile, doUnstageFile, doStageAll, doUnstageAll, doCommit, doRevertFile,
        doPush, doForcePush, doPull, doFetch,
        doStashPush, doStashApply, doStashPop, doStashDrop,
        pushing, pushError, pulling, pullError, fetching, fetchError,
        stashes, aheadBehind,
        tags, tagsLoading, compare, compareLoading, compareError,
        loadTags, loadCompare, clearCompare, loadCommitDetail,
        clearPushError, clearPullError, clearFetchError,
    };
}

export type GitStore = ReturnType<typeof createGitStore>;

const stores = new Map<string, GitStore>();

function storeKey(cwd?: string): string {
  return cwd || "__active__";
}

/** 取某工作区的 Git 状态实例（同 cwd 复用一份）。 */
export function useGit(cwd?: string): GitStore {
  const key = storeKey(cwd);
  let store = stores.get(key);
  if (!store) {
    store = createGitStore(cwd);
    stores.set(key, store);
  }
  return store;
}

/** watcher 用：列出已创建的实例（含各自的 cwd key；__active__ 传 undefined）。 */
export function listGitStores(): Array<{ key: string; cwd: string | undefined; store: GitStore }> {
  return [...stores.entries()].map(([key, store]) => ({
    key,
    cwd: key === "__active__" ? undefined : key,
    store,
  }));
}

/** 仅测试：清空实例缓存。 */
export function __resetGitStoresForTest() {
  stores.clear();
}
