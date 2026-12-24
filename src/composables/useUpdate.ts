import { ref } from "vue";
import { isMac, isWindows } from "../utils/platform";

/**
 * Aide 新版本检测：查 GitHub 公开镜像的最新 Release，只告知 + 跳转下载（不自动安装）。
 *
 * 仓库写死——旧实现从活动工作区的 git remote 推断仓库，普通用户读到的是自己的仓库。
 * 启动时静默查一次；侧栏底栏左侧的更新入口可手动再查。
 */
const REPO = "Nc997321/aide";
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const CHECK_TIMEOUT_MS = 10_000;

export type UpdateCheckOutcome = "available" | "latest" | "error";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface GitHubRelease {
  tag_name: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

// ── Module-level state ──

const updateAvailable = ref(false);
const latestVersion = ref("");
const downloadUrl = ref("");
const checking = ref(false);
const checked = ref(false);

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

// ── Actions ──

async function checkUpdate(currentVersion: string): Promise<UpdateCheckOutcome> {
  if (checking.value) return "error";
  if (!currentVersion.trim()) {
    checked.value = true;
    return "error";
  }
  checking.value = true;
  try {
    const release = await fetchLatestRelease();
    if (!release || !release.tag_name) return "error";

    if (isNewer(release.tag_name, currentVersion)) {
      latestVersion.value = release.tag_name.replace(/^v/i, "v");
      downloadUrl.value = pickDownloadUrl(release);
      updateAvailable.value = true;
      return "available";
    }

    updateAvailable.value = false;
    latestVersion.value = "";
    downloadUrl.value = "";
    return "latest";
  } finally {
    checking.value = false;
    checked.value = true;
  }
}

// ── Export ──

export function useUpdate() {
  return {
    updateAvailable,
    latestVersion,
    downloadUrl,
    checking,
    checked,
    checkUpdate,
  };
}
