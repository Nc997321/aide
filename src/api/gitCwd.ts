/**
 * 桌面壳本地 git 调用层：Host 的 git 命令全都接受可选 `cwd`（会话/标签所属工作区），
 * 但 `@aide/sdk` 的 `api.git*` 封装大多没把 cwd 透出来。窄标签列里多个工作区的
 * Git 标签要各看各的仓库，就在这里经 transport 把 cwd 带上去（不改 SDK / Rust）。
 *
 * 走 `getTransport().invoke`，与 `useEmbeddedBrowser` 同属桌面专属封装；调用点只
 * 经 `useGit(cwd)` 消费，不直接散 invoke。
 */
import { getTransport } from "@aide/sdk";
import type {
  BranchInfo,
  CommitDetail,
  CommitEntry,
  CompareResult,
  DiffEntry,
  FetchPullOutcome,
  GitStatusEntry,
  StashEntry,
  AheadBehind,
  TagEntry,
} from "../types";

type Args = Record<string, unknown>;

function invoke<T>(cmd: string, cwd: string | undefined, args: Args = {}): Promise<T> {
  return getTransport().invoke<T>(cmd, { ...args, cwd: cwd ?? null });
}

export function createGitApi(cwd?: string) {
  return {
    gitBranches: () => invoke<BranchInfo[]>("git_branches", cwd),
    gitLog: (limit: number | null, branch: string | null, skip: number | null) =>
      invoke<CommitEntry[]>("git_log", cwd, { limit, branch, skip }),
    gitStatus: () => invoke<{ entries: GitStatusEntry[] }>("git_status", cwd),
    gitUnpushedCommits: () => invoke<string[]>("git_unpushed_commits", cwd),
    gitStashList: () => invoke<StashEntry[]>("git_stash_list", cwd),
    gitAheadBehind: () => invoke<AheadBehind>("git_ahead_behind", cwd),
    gitTags: () => invoke<TagEntry[]>("git_tags", cwd),
    gitCompareBranches: (head: string, base?: string | null) =>
      invoke<CompareResult>("git_compare_branches", cwd, { head, base: base ?? null }),
    gitShow: (hash: string) => invoke<CommitDetail>("git_show", cwd, { hash }),
    gitCheckout: (branch: string) => invoke<void>("git_checkout", cwd, { branch }),
    gitCreateBranch: (name: string) => invoke<void>("git_create_branch", cwd, { name }),
    gitDeleteBranch: (name: string, force: boolean) =>
      invoke<void>("git_delete_branch", cwd, { name, force }),
    gitStageFile: (path: string) => invoke<void>("git_stage_file", cwd, { path }),
    gitUnstageFile: (path: string) => invoke<void>("git_unstage_file", cwd, { path }),
    gitStageAll: () => invoke<void>("git_stage_all", cwd),
    gitUnstageAll: () => invoke<void>("git_unstage_all", cwd),
    gitCommit: (message: string, amend: boolean) =>
      invoke<string>("git_commit", cwd, { message, amend }),
    gitFetch: () => invoke<FetchPullOutcome>("git_fetch", cwd),
    gitPush: (force: boolean) => invoke<void>("git_push", cwd, { force }),
    gitPull: () => invoke<FetchPullOutcome>("git_pull", cwd),
    gitStash: (message: string | null) => invoke<void>("git_stash", cwd, { message }),
    gitStashApply: (index: number) => invoke<void>("git_stash_apply", cwd, { index }),
    gitStashPop: (index: number | null) => invoke<void>("git_stash_pop", cwd, { index }),
    gitStashDrop: (index: number) => invoke<void>("git_stash_drop", cwd, { index }),
    gitRevertFile: (path: string) => invoke<void>("git_revert_file", cwd, { path }),
    gitDiscardAll: () => invoke<void>("git_discard_all", cwd),
    gitDiffFiles: () => invoke<DiffEntry[]>("git_diff_files", cwd),
    gitFingerprint: () => invoke<string>("git_fingerprint", cwd),
    gitHeadRev: () => invoke<string | null>("git_head_rev", cwd),
    gitRemoteUrl: () => invoke<string | null>("git_remote_url", cwd),
    gitClone: (input: { url: string; parentPath: string; directoryName: string }) =>
      invoke<string>("git_clone", cwd, input),
  };
}
