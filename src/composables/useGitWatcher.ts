import { watch } from "vue";
import { api } from "../api";
import { createGitApi } from "../api/gitCwd";
import { listGitStores } from "./useGit";
import { useWindowFocus } from "./useWindowFocus";

const FINGERPRINT_INTERVAL = 3000;  // .git 元数据指纹：便宜（mtime 扫描）
const STATUS_INTERVAL = 10000;      // 工作区状态：抓文件保存（保存不改 .git 指纹）
const MAX_CONSECUTIVE_FAILURES = 3; // 无项目/非 git 仓库时退避

let started = false;
// 每个 useGit(cwd) 实例各记一份上一轮指纹：窄标签列可同时开多个工作区的 Git 标签
const lastFingerprints = new Map<string, string>();

let fingerprintTimer: ReturnType<typeof setTimeout> | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;
let backedOff = false;

/** 默认实例（__active__）走 Host 活动工作区；显式 cwd 实例带 cwd 查自己的仓库。 */
function fingerprintOf(cwd: string | undefined): Promise<string> {
  return cwd ? createGitApi(cwd).gitFingerprint() : api.gitFingerprint();
}

export function useGitWatcher() {
  if (started) return;
  started = true;

  const { isFocused } = useWindowFocus();

  /** 轮询只在「窗口可见且聚焦」且未退避时进行。 */
  function pollingActive(): boolean {
    return !backedOff && document.visibilityState === "visible" && isFocused.value;
  }

  async function checkFingerprints() {
    try {
      for (const { key, cwd, store } of listGitStores()) {
        const fp = await fingerprintOf(cwd);
        const prev = lastFingerprints.get(key);
        lastFingerprints.set(key, fp);
        if (prev && fp !== prev) {
          await store.loadAll();
        }
      }
      consecutiveFailures = 0;
    } catch (e) {
      consecutiveFailures++;
      console.warn(`[useGitWatcher] fingerprint failed (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}):`, e);
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        backedOff = true;
        stopTimers();
        console.warn("[useGitWatcher] 连续失败，暂停轮询直至窗口重新聚焦");
      }
    }
  }

  async function refreshStatus() {
    for (const { store } of listGitStores()) {
      try {
        await store.loadStatus();
      } catch (_) {
        // loadStatus 内部已 console.error；这里不计入指纹退避
      }
    }
    consecutiveFailures = 0;
  }

  function scheduleFingerprint() {
    if (fingerprintTimer) clearTimeout(fingerprintTimer);
    fingerprintTimer = setTimeout(async () => {
      if (pollingActive()) {
        await checkFingerprints();
        scheduleFingerprint();
      }
    }, FINGERPRINT_INTERVAL);
  }

  function scheduleStatus() {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(async () => {
      if (pollingActive()) {
        await refreshStatus();
        scheduleStatus();
      }
    }, STATUS_INTERVAL);
  }

  function stopTimers() {
    if (fingerprintTimer) { clearTimeout(fingerprintTimer); fingerprintTimer = null; }
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  }

  function resume() {
    if (fingerprintTimer || statusTimer) return; // 已在跑
    scheduleFingerprint();
    scheduleStatus();
  }

  /** 从暂停/退避/隐藏中恢复：立即刷一次并重启轮询。 */
  async function resumeAndRefresh() {
    backedOff = false;
    consecutiveFailures = 0;
    for (const { key, cwd, store } of listGitStores()) {
      try {
        const fp = await fingerprintOf(cwd);
        const prev = lastFingerprints.get(key);
        lastFingerprints.set(key, fp);
        // 先查指纹：变了 loadAll（含 status），没变只 loadStatus —— 避免 git_status 重复请求
        if (prev && fp !== prev) {
          await store.loadAll();
        } else {
          await store.loadStatus();
        }
      } catch (e) {
        console.warn("[useGitWatcher] resume refresh failed:", e);
      }
    }
    resume();
  }

  // 窗口焦点恢复 → 立即刷新（工作区改动不改 .git 指纹，所以指纹没变也要刷 status）
  watch(isFocused, async (focused, wasFocused) => {
    if (focused && wasFocused === false && document.visibilityState === "visible") {
      await resumeAndRefresh();
    } else if (!focused) {
      stopTimers();
    }
  });

  // 页面隐藏（最小化/切虚拟桌面）→ 完全停止；恢复可见 → 立即刷新
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      stopTimers();
    } else if (isFocused.value) {
      void resumeAndRefresh();
    }
  });

  resumeAndRefresh();
}
