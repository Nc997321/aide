import { ref } from "vue";
import { api, listen } from "../api";
import { isMac, isWindows } from "../utils/platform";

/**
 * Aide 新版本检测与应用内更新。
 *
 * - 检测：查 GitHub 公开镜像的最新 Release（仓库写死——旧实现从活动工作区的 git remote 推断仓库，
 *   普通用户读到的是自己的仓库）。启动时静默查一次；侧栏底栏左侧的更新入口可手动再查。
 * - 更新：Windows 上找到带 `sha256` 校验值的 `.exe` 安装包时走应用内流程——
 *   更新卡片看更新说明 → 下载（进度事件 `update-download-progress`）→ 校验 → 一键重启安装
 *   （退出后由隐藏助手静默安装并自动重开）。其他平台 / 缺安装包时退回打开 Release 页面。
 */
const REPO = "Nc997321/aide";
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const CHECK_TIMEOUT_MS = 10_000;

/** 重启交接遮罩停留时长：给用户看清提示，再退出进程交给安装助手。 */
export const HANDOFF_DWELL_MS = 2000;
/** 重启后用来提示「已更新到 vX」的一次性标记（当前版本匹配才消费）。 */
export const UPDATE_PENDING_STORAGE_KEY = "aide:update-pending-version";
const PROGRESS_EVENT = "update-download-progress";

export type UpdateCheckOutcome = "available" | "latest" | "error";
export type UpdatePhase =
  | "idle"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "handoff"
  | "error";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  digest?: string | null;
}

export interface GitHubRelease {
  tag_name: string;
  html_url?: string;
  body?: string | null;
  published_at?: string;
  assets?: ReleaseAsset[];
}

export interface InstallerInfo {
  url: string;
  fileName: string;
  size: number;
  /** 小写 64 位十六进制 SHA-256 */
  sha256: string;
}

export interface UpdateProgressPayload {
  phase: "downloading" | "verifying";
  downloaded: number;
  total: number;
  bytesPerSec: number;
}

// ── Module-level state ──

const updateAvailable = ref(false);
const latestVersion = ref("");
const downloadUrl = ref("");
const checking = ref(false);
const checked = ref(false);
const currentVersion = ref("");

const releaseNotes = ref("");
const releaseUrl = ref("");
const releasePublishedAt = ref("");
const installer = ref<InstallerInfo | null>(null);

const dialogOpen = ref(false);
const phase = ref<UpdatePhase>("idle");
const downloaded = ref(0);
const totalBytes = ref(0);
const bytesPerSec = ref(0);
const errorMessage = ref("");
const errorStage = ref<"download" | "install">("download");

// ── Helpers（纯函数，导出给单测）──

export function parseSemver(v: string): number[] {
  const core = v.trim().replace(/^v/i, "").split("-")[0];
  return core.split(".").map((n) => Number(n) || 0);
}

export function isNewer(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

/** 按平台挑安装包：Windows 先 .exe 再 .msi；macOS 先 .dmg 再 .pkg；都没有 → release 页面。 */
export function pickDownloadUrl(
  release: GitHubRelease,
  plat: { mac: boolean; windows: boolean } = { mac: isMac(), windows: isWindows() },
): string {
  const assets = release.assets ?? [];
  const preferred = plat.mac
    ? [".dmg", ".pkg"]
    : plat.windows
      ? [".exe", ".msi"]
      : [];
  for (const ext of preferred) {
    const hit = assets.find((a) => a.name.toLowerCase().endsWith(ext));
    if (hit) return hit.browser_download_url;
  }
  return release.html_url || RELEASES_PAGE;
}

/**
 * 应用内更新只支持 Windows 的 `.exe` 安装包，且必须有 `sha256` 校验值（GitHub Release 的
 * `digest` 字段）。缺任一项 → null：走原来的「打开发布页手动下载」，不拿没校验过的文件去装。
 */
export function pickInstaller(
  release: GitHubRelease,
  plat: { mac: boolean; windows: boolean } = { mac: isMac(), windows: isWindows() },
): InstallerInfo | null {
  if (!plat.windows) return null;
  const assets = release.assets ?? [];
  const exe = assets.find((a) => a.name.toLowerCase().endsWith(".exe"));
  if (!exe) return null;
  if (!/^https:\/\//i.test(exe.browser_download_url)) return null;
  const digest = String(exe.digest ?? "").trim();
  const match = /^sha256:([0-9a-fA-F]{64})$/.exec(digest);
  if (!match) return null;
  return {
    url: exe.browser_download_url,
    fileName: exe.name,
    size: typeof exe.size === "number" && exe.size > 0 ? exe.size : 0,
    sha256: match[1].toLowerCase(),
  };
}

/** 去掉 GitHub 自动附带的 Full Changelog 行（发布页按钮已经在卡片里），剩下真正的更新说明。 */
export function cleanReleaseNotes(raw: string | null | undefined): string {
  return String(raw ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\*{0,2}Full Changelog\*{0,2}\s*:/i.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatMB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatReleaseDate(iso: string | undefined | null, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const monthDay = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return date.getFullYear() === now.getFullYear()
    ? `发布于 ${monthDay}`
    : `发布于 ${date.getFullYear()} 年 ${monthDay}`;
}

export interface ProgressSummary {
  percent: number;
  bytesText: string;
  speedText: string;
}

export function progressSummary(
  downloadedBytes: number,
  total: number,
  bytesPerSecond: number,
): ProgressSummary {
  const percent =
    total > 0 ? Math.max(0, Math.min(100, Math.floor((downloadedBytes / total) * 100))) : 0;
  const bytesText = `${formatMB(downloadedBytes).replace(/ MB$/, "")} / ${formatMB(total)}`;
  let speedText = "";
  if (bytesPerSecond > 0) {
    const remaining = total > downloadedBytes ? Math.max(1, Math.ceil((total - downloadedBytes) / bytesPerSecond)) : 0;
    speedText = remaining > 0 ? `${formatMB(bytesPerSecond)}/s · 还剩约 ${remaining} 秒` : `${formatMB(bytesPerSecond)}/s`;
  }
  return { percent, bytesText, speedText };
}

function errorText(err: unknown): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message) return err.message;
  return String(err ?? "") || "请稍后重试";
}

async function fetchLatestRelease(): Promise<GitHubRelease | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as GitHubRelease;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── 下载会话状态机 ──

let runToken = 0;
let progressUnlisten: (() => void) | null = null;
let progressListening: Promise<void> | null = null;

function resetDownloadSession(): void {
  runToken += 1;
  dialogOpen.value = false;
  phase.value = "idle";
  downloaded.value = 0;
  totalBytes.value = 0;
  bytesPerSec.value = 0;
  errorMessage.value = "";
  errorStage.value = "download";
}

function resetRelease(): void {
  updateAvailable.value = false;
  latestVersion.value = "";
  downloadUrl.value = "";
  releaseNotes.value = "";
  releaseUrl.value = "";
  releasePublishedAt.value = "";
  installer.value = null;
  resetDownloadSession();
}

/** 只装一次全局进度监听（模块级）；即使监听失败，下载也会由 invoke 的 Promise 结果收尾。 */
function ensureProgressListener(): Promise<void> {
  if (progressUnlisten) return Promise.resolve();
  if (!progressListening) {
    progressListening = listen<UpdateProgressPayload>(PROGRESS_EVENT, (e) => {
      if (phase.value !== "downloading" && phase.value !== "verifying") return;
      const p = e.payload;
      if (!p) return;
      const total = p.total > 0 ? p.total : (installer.value?.size ?? 0);
      downloaded.value = p.downloaded;
      if (total > 0) totalBytes.value = total;
      bytesPerSec.value = p.bytesPerSec ?? 0;
      if (p.phase === "verifying") phase.value = "verifying";
    })
      .then((unlisten) => {
        progressUnlisten = unlisten;
      })
      .catch(() => {
        /* 监听失败不阻断下载 */
      })
      .finally(() => {
        progressListening = null;
      });
  }
  return progressListening;
}

// ── Actions ──

async function checkUpdate(version: string): Promise<UpdateCheckOutcome> {
  if (checking.value) return "error";
  const trimmed = version.trim();
  if (!trimmed) {
    checked.value = true;
    return "error";
  }
  currentVersion.value = trimmed.replace(/^v/i, "");
  checking.value = true;
  try {
    const release = await fetchLatestRelease();
    if (!release || !release.tag_name) return "error";

    if (isNewer(release.tag_name, trimmed)) {
      const normalizedVersion = `v${release.tag_name.replace(/^v/i, "")}`;
      const nextInstaller = pickInstaller(release);
      const changed =
        latestVersion.value !== normalizedVersion ||
        (installer.value?.url ?? "") !== (nextInstaller?.url ?? "");
      if (changed) resetDownloadSession();

      latestVersion.value = normalizedVersion;
      downloadUrl.value = pickDownloadUrl(release);
      releaseNotes.value = release.body ?? "";
      releaseUrl.value = release.html_url || RELEASES_PAGE;
      releasePublishedAt.value = release.published_at ?? "";
      installer.value = nextInstaller;
      updateAvailable.value = true;
      if (phase.value === "idle") phase.value = "available";
      return "available";
    }

    resetRelease();
    return "latest";
  } finally {
    checking.value = false;
    checked.value = true;
  }
}

function openUpdateDialog(): void {
  if (!updateAvailable.value || !installer.value) return;
  if (phase.value === "handoff") return;
  if (phase.value === "idle") phase.value = "available";
  dialogOpen.value = true;
}

function closeUpdateDialog(): void {
  if (phase.value === "downloading" || phase.value === "verifying" || phase.value === "handoff") return;
  dialogOpen.value = false;
}

async function startDownload(): Promise<void> {
  const info = installer.value;
  if (!info || !updateAvailable.value) return;
  if (phase.value === "downloading" || phase.value === "verifying" || phase.value === "handoff") return;

  await ensureProgressListener();
  const token = ++runToken;
  phase.value = "downloading";
  dialogOpen.value = true;
  downloaded.value = 0;
  totalBytes.value = info.size;
  bytesPerSec.value = 0;
  errorMessage.value = "";
  errorStage.value = "download";

  try {
    await api.updateDownload({ url: info.url, sha256: info.sha256, fileName: info.fileName });
    if (token !== runToken) return;
    phase.value = "ready";
    bytesPerSec.value = 0;
  } catch (err) {
    if (token !== runToken) return;
    errorStage.value = "download";
    errorMessage.value = errorText(err);
    phase.value = "error";
  }
}

async function cancelDownload(): Promise<void> {
  runToken += 1;
  phase.value = "available";
  dialogOpen.value = true;
  downloaded.value = 0;
  totalBytes.value = installer.value?.size ?? 0;
  bytesPerSec.value = 0;
  errorMessage.value = "";
  try {
    await api.updateCancelDownload();
  } catch {
    /* 下载可能恰好已经结束 */
  }
}

async function installUpdate(): Promise<void> {
  if (phase.value !== "ready") return;
  phase.value = "handoff";
  dialogOpen.value = false;
  errorMessage.value = "";
  try {
    await api.updatePrepareInstall();
  } catch (err) {
    errorStage.value = "install";
    errorMessage.value = errorText(err);
    phase.value = "error";
    dialogOpen.value = true;
    return;
  }

  try {
    localStorage.setItem(UPDATE_PENDING_STORAGE_KEY, latestVersion.value.replace(/^v/i, ""));
  } catch {
    /* 提示标记失败不影响更新 */
  }

  const token = ++runToken;
  window.setTimeout(() => {
    if (token !== runToken) return;
    api.quitApp().catch((err) => {
      if (token !== runToken) return;
      errorStage.value = "install";
      errorMessage.value = errorText(err);
      phase.value = "error";
      dialogOpen.value = true;
    });
  }, HANDOFF_DWELL_MS);
}

export function useUpdate() {
  return {
    updateAvailable,
    latestVersion,
    downloadUrl,
    checking,
    checked,
    currentVersion,
    releaseNotes,
    releaseUrl,
    releasePublishedAt,
    installer,
    dialogOpen,
    phase,
    downloaded,
    totalBytes,
    bytesPerSec,
    errorMessage,
    errorStage,
    checkUpdate,
    openUpdateDialog,
    closeUpdateDialog,
    startDownload,
    cancelDownload,
    installUpdate,
  };
}
