// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  cleanReleaseNotes,
  formatMB,
  formatReleaseDate,
  isNewer,
  pickDownloadUrl,
  pickInstaller,
  parseSemver,
  progressSummary,
  type UpdateProgressPayload,
} from "./useUpdate";

const mocks = vi.hoisted(() => ({
  updateDownload: vi.fn(),
  updateCancelDownload: vi.fn(),
  updatePrepareInstall: vi.fn(),
  quitApp: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    updateDownload: mocks.updateDownload,
    updateCancelDownload: mocks.updateCancelDownload,
    updatePrepareInstall: mocks.updatePrepareInstall,
    quitApp: mocks.quitApp,
  },
  listen: mocks.listen,
}));

const SHA = "a".repeat(64);

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

function latestRelease(
  tag: string,
  assets: {
    name: string;
    browser_download_url: string;
    size?: number;
    digest?: string | null;
  }[] = [],
  extra: { body?: string; published_at?: string } = {},
) {
  return {
    tag_name: tag,
    html_url: `https://github.com/Nc997321/aide/releases/tag/${tag}`,
    body: extra.body ?? "",
    published_at: extra.published_at ?? "2026-12-28T12:00:00",
    assets,
  };
}

function installerAsset(overrides: Partial<{ name: string; browser_download_url: string; size: number; digest: string | null }> = {}) {
  return {
    name: "Aide_2.8.0_x64-setup.exe",
    browser_download_url:
      "https://github.com/Nc997321/aide/releases/download/v2.8.0/Aide_2.8.0_x64-setup.exe",
    size: 206530946,
    digest: `sha256:${SHA}`,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function captureProgress() {
  let handler: ((e: { payload: UpdateProgressPayload }) => void) | null = null;
  mocks.listen.mockImplementation(async (_event: string, cb: (e: { payload: UpdateProgressPayload }) => void) => {
    handler = cb;
    return () => {};
  });
  return (payload: UpdateProgressPayload) => handler?.({ payload });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn());
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
  mocks.updateDownload.mockReset();
  mocks.updateCancelDownload.mockReset().mockResolvedValue(undefined);
  mocks.updatePrepareInstall.mockReset().mockResolvedValue(undefined);
  mocks.quitApp.mockReset().mockResolvedValue(undefined);
  mocks.listen.mockReset().mockResolvedValue(() => {});
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useUpdate 纯函数", () => {
  it("parseSemver 去 v 前缀并容错后缀", () => {
    expect(parseSemver("v2.7.2")).toEqual([2, 7, 2]);
    expect(parseSemver("2.10.0-beta.1")).toEqual([2, 10, 0]);
  });

  it("isNewer 按 semver 比较", () => {
    expect(isNewer("v2.7.3", "2.7.2")).toBe(true);
    expect(isNewer("v2.10.0", "v2.9.9")).toBe(true);
    expect(isNewer("v2.7.2", "2.7.2")).toBe(false);
    expect(isNewer("v2.6.9", "2.7.2")).toBe(false);
  });

  it("pickDownloadUrl 按平台优先挑安装包，找不到退回 release 页面", () => {
    const release = latestRelease("v2.7.3", [
      { name: "Aide_2.7.3_x64_en-US.msi", browser_download_url: "https://x/a.msi" },
      { name: "Aide_2.7.3_x64-setup.exe", browser_download_url: "https://x/a.exe" },
    ]);
    expect(pickDownloadUrl(release, { mac: false, windows: true })).toBe("https://x/a.exe");
    expect(pickDownloadUrl(release, { mac: true, windows: false })).toContain("/releases/tag/v2.7.3");
    expect(pickDownloadUrl(latestRelease("v2.7.3", []), { mac: false, windows: true })).toContain(
      "/releases/tag/v2.7.3",
    );
  });

  it("pickInstaller 只在 Windows 有带 sha256 的 .exe 时返回应用内安装信息", () => {
    const win = { mac: false, windows: true };
    const ok = pickInstaller(latestRelease("v2.8.0", [installerAsset()]), win);
    expect(ok).toEqual({
      url: installerAsset().browser_download_url,
      fileName: "Aide_2.8.0_x64-setup.exe",
      size: 206530946,
      sha256: SHA,
    });

    expect(pickInstaller(latestRelease("v2.8.0", [installerAsset({ digest: null })]), win)).toBeNull();
    expect(pickInstaller(latestRelease("v2.8.0", [installerAsset({ digest: "md5:abc" })]), win)).toBeNull();
    expect(
      pickInstaller(latestRelease("v2.8.0", [installerAsset({ browser_download_url: "http://x/a.exe" })]), win),
    ).toBeNull();
    expect(pickInstaller(latestRelease("v2.8.0", [installerAsset()]), { mac: true, windows: false })).toBeNull();
    expect(
      pickInstaller(
        latestRelease("v2.8.0", [installerAsset({ name: "Aide_2.8.0_x64_en-US.msi" })]),
        win,
      ),
    ).toBeNull();
  });

  it("cleanReleaseNotes 去掉 Full Changelog 行，留下真正的更新说明", () => {
    expect(cleanReleaseNotes("**Full Changelog**: https://github.com/x/compare/a...b")).toBe("");
    const body = "# Aide v2.8.0\r\n\r\n## 新功能\r\n- 应用内更新\r\n\r\n**Full Changelog**: https://x\r\n";
    expect(cleanReleaseNotes(body)).toBe("# Aide v2.8.0\n\n## 新功能\n- 应用内更新");
  });

  it("formatMB / formatReleaseDate 用真实量级与本地日期", () => {
    expect(formatMB(206530946)).toBe("197.0 MB");
    expect(formatMB(0)).toBe("0.0 MB");
    expect(formatReleaseDate("2026-12-28T12:00:00", new Date("2026-12-28T12:00:00"))).toBe(
      "发布于 12 月 28 日",
    );
    expect(formatReleaseDate("2025-12-28T12:00:00", new Date("2026-12-28T12:00:00"))).toBe(
      "发布于 2025 年 12 月 28 日",
    );
    expect(formatReleaseDate("")).toBe("");
    expect(formatReleaseDate("not-a-date")).toBe("");
  });

  it("progressSummary 算百分比、字节与剩余时间", () => {
    const total = 206530946; // 197.0 MB
    const downloaded = Math.round(total * 0.5);
    const speed = 23 * 1024 * 1024;
    const summary = progressSummary(downloaded, total, speed);
    expect(summary.percent).toBe(50);
    expect(summary.bytesText).toBe("98.5 / 197.0 MB");
    expect(summary.speedText).toBe("23.0 MB/s · 还剩约 5 秒");
    expect(progressSummary(0, 0, 0)).toEqual({ percent: 0, bytesText: "0.0 / 0.0 MB", speedText: "" });
  });
});

describe("useUpdate 检查流程", () => {
  it("远端更新 → available，并带上更新说明与安装包信息", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        latestRelease("v2.8.0", [installerAsset()], {
          body: "## 新功能\n- 应用内更新\n\n**Full Changelog**: https://x",
          published_at: "2026-12-28T12:00:00",
        }),
      ),
    );
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await expect(u.checkUpdate("2.7.2")).resolves.toBe("available");
    expect(u.updateAvailable.value).toBe(true);
    expect(u.latestVersion.value).toBe("v2.8.0");
    expect(u.currentVersion.value).toBe("2.7.2");
    expect(u.downloadUrl.value).toBe(installerAsset().browser_download_url);
    expect(u.installer.value?.sha256).toBe(SHA);
    expect(u.releaseNotes.value).toContain("应用内更新");
    expect(u.releaseUrl.value).toContain("/releases/tag/v2.8.0");
    expect(u.releasePublishedAt.value).toBe("2026-12-28T12:00:00");
    expect(u.phase.value).toBe("available");
    expect(u.dialogOpen.value).toBe(false);
    expect(u.checked.value).toBe(true);
    expect(u.checking.value).toBe(false);
  });

  it("同版本 → latest，且清掉之前的可更新状态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.8.0", [installerAsset()])));
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    expect(u.updateAvailable.value).toBe(true);

    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.8.0", [installerAsset()])));
    await expect(u.checkUpdate("2.8.0")).resolves.toBe("latest");
    expect(u.updateAvailable.value).toBe(false);
    expect(u.latestVersion.value).toBe("");
    expect(u.installer.value).toBeNull();
    expect(u.phase.value).toBe("idle");
  });

  it("接口失败/网络异常 → error，不误报更新", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({}, false));
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await expect(u.checkUpdate("2.7.2")).resolves.toBe("error");
    expect(u.updateAvailable.value).toBe(false);
    expect(u.checking.value).toBe(false);
    expect(u.checked.value).toBe(true);

    fetchMock.mockRejectedValueOnce(new Error("network"));
    await expect(u.checkUpdate("2.7.2")).resolves.toBe("error");
    expect(u.updateAvailable.value).toBe(false);
  });

  it("当前版本为空（未取到）→ error，不发请求", async () => {
    const fetchMock = vi.mocked(fetch);
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await expect(u.checkUpdate("")).resolves.toBe("error");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("非 Windows 平台没有应用内安装信息（退回发布页）", async () => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.8.0", [installerAsset()])));
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await expect(u.checkUpdate("2.7.2")).resolves.toBe("available");
    expect(u.installer.value).toBeNull();
    expect(u.downloadUrl.value).toContain("/releases/tag/v2.8.0");
  });
});

describe("useUpdate 更新会话", () => {
  async function prepareAvailable() {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.8.0", [installerAsset()])));
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    return u;
  }

  it("下载 → 进度事件 → 校验 → 就绪", async () => {
    const u = await prepareAvailable();
    const emitProgress = captureProgress();
    const download = deferred<void>();
    mocks.updateDownload.mockReturnValueOnce(download.promise);

    u.openUpdateDialog();
    expect(u.dialogOpen.value).toBe(true);
    const pending = u.startDownload();
    await flush();

    expect(mocks.listen).toHaveBeenCalledWith("update-download-progress", expect.any(Function));
    expect(mocks.updateDownload).toHaveBeenCalledWith({
      url: installerAsset().browser_download_url,
      sha256: SHA,
      fileName: "Aide_2.8.0_x64-setup.exe",
    });
    expect(u.phase.value).toBe("downloading");

    emitProgress({
      phase: "downloading",
      downloaded: Math.round(206530946 * 0.42),
      total: 206530946,
      bytesPerSec: 23 * 1024 * 1024,
    });
    expect(u.downloaded.value).toBe(Math.round(206530946 * 0.42));
    expect(u.totalBytes.value).toBe(206530946);
    expect(u.bytesPerSec.value).toBe(23 * 1024 * 1024);

    emitProgress({ phase: "verifying", downloaded: 206530946, total: 206530946, bytesPerSec: 0 });
    expect(u.phase.value).toBe("verifying");

    download.resolve();
    await pending;
    expect(u.phase.value).toBe("ready");
    expect(u.dialogOpen.value).toBe(true);
  });

  it("下载失败 → error 卡片带原因，可重试", async () => {
    const u = await prepareAvailable();
    captureProgress();
    mocks.updateDownload.mockRejectedValueOnce("无法连接下载服务器，请检查网络后重试");
    await u.startDownload();
    expect(u.phase.value).toBe("error");
    expect(u.errorStage.value).toBe("download");
    expect(u.errorMessage.value).toBe("无法连接下载服务器，请检查网络后重试");
    expect(u.dialogOpen.value).toBe(true);

    // 重试走同一条下载路径
    mocks.updateDownload.mockResolvedValueOnce(undefined);
    await u.startDownload();
    expect(u.phase.value).toBe("ready");
    expect(u.errorMessage.value).toBe("");
  });

  it("取消下载 → 回到发现更新，旧下载的失败结果不再影响状态", async () => {
    const u = await prepareAvailable();
    captureProgress();
    const download = deferred<void>();
    mocks.updateDownload.mockReturnValueOnce(download.promise);
    const pending = u.startDownload();
    await flush();
    expect(u.phase.value).toBe("downloading");

    await u.cancelDownload();
    expect(mocks.updateCancelDownload).toHaveBeenCalledOnce();
    expect(u.phase.value).toBe("available");
    expect(u.dialogOpen.value).toBe(true);
    expect(u.downloaded.value).toBe(0);

    download.reject("已取消下载");
    await pending;
    expect(u.phase.value).toBe("available");
    expect(u.errorMessage.value).toBe("");
  });

  it("稍后关闭卡片但保留就绪状态；下载中不能关闭", async () => {
    const u = await prepareAvailable();
    captureProgress();
    const download = deferred<void>();
    mocks.updateDownload.mockReturnValueOnce(download.promise);
    const pending = u.startDownload();
    await flush();
    u.closeUpdateDialog();
    expect(u.dialogOpen.value).toBe(true); // 下载中只能点取消

    download.resolve();
    await pending;
    expect(u.phase.value).toBe("ready");
    u.closeUpdateDialog();
    expect(u.dialogOpen.value).toBe(false);
    // 药丸再点开仍回到就绪卡片
    u.openUpdateDialog();
    expect(u.dialogOpen.value).toBe(true);
    expect(u.phase.value).toBe("ready");
  });

  it("重启并安装 → 交接遮罩 → 停留后退出；记下待确认版本", async () => {
    vi.useFakeTimers();
    const u = await prepareAvailable();
    captureProgress();
    mocks.updateDownload.mockResolvedValueOnce(undefined);
    await u.startDownload();
    expect(u.phase.value).toBe("ready");

    await u.installUpdate();
    expect(mocks.updatePrepareInstall).toHaveBeenCalledOnce();
    expect(u.phase.value).toBe("handoff");
    expect(u.dialogOpen.value).toBe(false);
    expect(localStorage.getItem("aide:update-pending-version")).toBe("2.8.0");
    expect(mocks.quitApp).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2000);
    await flush();
    expect(mocks.quitApp).toHaveBeenCalledOnce();
  });

  it("安装助手起不来 → 回到错误卡片，不退出", async () => {
    const u = await prepareAvailable();
    captureProgress();
    mocks.updateDownload.mockResolvedValueOnce(undefined);
    await u.startDownload();
    mocks.updatePrepareInstall.mockRejectedValueOnce("无法启动安装程序：拒绝访问");

    await u.installUpdate();
    expect(u.phase.value).toBe("error");
    expect(u.errorStage.value).toBe("install");
    expect(u.errorMessage.value).toBe("无法启动安装程序：拒绝访问");
    expect(u.dialogOpen.value).toBe(true);
    expect(mocks.quitApp).not.toHaveBeenCalled();
  });
});
