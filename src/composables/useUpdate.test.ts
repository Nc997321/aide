// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isNewer, pickDownloadUrl, parseSemver } from "./useUpdate";

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

function latestRelease(tag: string, assets: { name: string; browser_download_url: string }[] = []) {
  return {
    tag_name: tag,
    html_url: `https://github.com/Nc997321/aide/releases/tag/${tag}`,
    assets,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn());
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
});

afterEach(() => {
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
});

describe("useUpdate 检查流程", () => {
  it("远端更新 → available，并给出下载地址", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        latestRelease("v2.7.3", [
          { name: "Aide_2.7.3_x64-setup.exe", browser_download_url: "https://x/a.exe" },
        ]),
      ),
    );
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await expect(u.checkUpdate("2.7.2")).resolves.toBe("available");
    expect(u.updateAvailable.value).toBe(true);
    expect(u.latestVersion.value).toBe("v2.7.3");
    expect(u.downloadUrl.value).toBe("https://x/a.exe");
    expect(u.checked.value).toBe(true);
    expect(u.checking.value).toBe(false);
  });

  it("同版本 → latest，且清掉之前的可更新状态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.7.3", [])));
    const { useUpdate } = await import("./useUpdate");
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    expect(u.updateAvailable.value).toBe(true);

    fetchMock.mockResolvedValueOnce(jsonResponse(latestRelease("v2.7.3", [])));
    await expect(u.checkUpdate("2.7.3")).resolves.toBe("latest");
    expect(u.updateAvailable.value).toBe(false);
    expect(u.latestVersion.value).toBe("");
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
});
