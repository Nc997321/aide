// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";

// AppLogo 顶层 `import iconUrl from "/icon.png"` 在 vitest 下解析成 file:///icon.png 触发 fs 报错。
vi.mock("./AppLogo.vue", () => ({
  default: { name: "AppLogo", template: '<div class="app-logo-stub" />' },
}));

const mocks = vi.hoisted(() => ({
  updateDownload: vi.fn(),
  updateCancelDownload: vi.fn(),
  updatePrepareInstall: vi.fn(),
  quitApp: vi.fn(),
  openExternal: vi.fn(),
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
  openExternal: mocks.openExternal,
}));

const SHA = "b".repeat(64);
const RELEASE = {
  tag_name: "v2.8.0",
  html_url: "https://github.com/Nc997321/aide/releases/tag/v2.8.0",
  body: "## 新功能\n- 应用内更新\n\n**Full Changelog**: https://example.com/compare",
  published_at: "2026-12-28T12:00:00",
  assets: [
    {
      name: "Aide_2.8.0_x64-setup.exe",
      browser_download_url: "https://github.com/Nc997321/aide/releases/download/v2.8.0/Aide_2.8.0_x64-setup.exe",
      size: 206530946,
      digest: `sha256:${SHA}`,
    },
  ],
};

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function mountDialog(UpdateDialog: any) {
  return mount(UpdateDialog, {
    attachTo: document.body,
    global: {
      stubs: {
        Teleport: { template: "<div><slot /></div>" },
      },
    },
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => RELEASE }));
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
  mocks.updateDownload.mockReset().mockResolvedValue(undefined);
  mocks.updateCancelDownload.mockReset().mockResolvedValue(undefined);
  mocks.updatePrepareInstall.mockReset().mockResolvedValue(undefined);
  mocks.quitApp.mockReset().mockResolvedValue(undefined);
  mocks.openExternal.mockReset().mockResolvedValue(undefined);
  mocks.listen.mockReset().mockResolvedValue(() => {});
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("UpdateDialog", () => {
  it("发现更新：展示版本、更新说明与操作，稍后关闭卡片", async () => {
    const { useUpdate } = await import("../composables/useUpdate");
    const UpdateDialog = (await import("./UpdateDialog.vue")).default;
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    u.openUpdateDialog();

    const wrapper = mountDialog(UpdateDialog);
    await nextTick();

    expect(wrapper.find(".update-dialog").exists()).toBe(true);
    expect(wrapper.text()).toContain("Aide 更新");
    expect(wrapper.find(".ver-chip").text()).toBe("v2.7.2");
    expect(wrapper.find(".ver-chip.new").text()).toBe("v2.8.0");
    expect(wrapper.find(".notes-md").text()).toContain("应用内更新");
    expect(wrapper.find(".notes-md").text()).not.toContain("Full Changelog");
    expect(wrapper.text()).toContain("下载并安装");

    const later = wrapper.findAll("button").find((b) => b.text() === "稍后");
    expect(later).toBeTruthy();
    await later!.trigger("click");
    await nextTick();
    expect(u.dialogOpen.value).toBe(false);
    expect(wrapper.find(".update-dialog").exists()).toBe(false);
    wrapper.unmount();
  });

  it("就绪后点「重启并安装」→ 交接遮罩接管", async () => {
    vi.useFakeTimers();
    const { useUpdate } = await import("../composables/useUpdate");
    const UpdateDialog = (await import("./UpdateDialog.vue")).default;
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    await u.startDownload();

    const wrapper = mountDialog(UpdateDialog);
    await nextTick();
    expect(wrapper.text()).toContain("更新已就绪");

    const install = wrapper.findAll("button").find((b) => b.text() === "重启并安装");
    expect(install).toBeTruthy();
    await install!.trigger("click");
    await flush();
    await nextTick();

    expect(u.phase.value).toBe("handoff");
    expect(wrapper.find(".update-handoff-overlay").exists()).toBe(true);
    expect(wrapper.text()).toContain("正在重启 Aide…");
    expect(wrapper.find(".update-dialog").exists()).toBe(false);
    wrapper.unmount();
  });

  it("下载失败：展示错误原因与重试按钮", async () => {
    mocks.updateDownload.mockRejectedValueOnce("无法连接下载服务器，请检查网络后重试");
    const { useUpdate } = await import("../composables/useUpdate");
    const UpdateDialog = (await import("./UpdateDialog.vue")).default;
    const u = useUpdate();
    await u.checkUpdate("2.7.2");
    await u.startDownload();

    const wrapper = mountDialog(UpdateDialog);
    await nextTick();
    expect(wrapper.find(".state-card.err").exists()).toBe(true);
    expect(wrapper.text()).toContain("下载没有完成");
    expect(wrapper.text()).toContain("无法连接下载服务器，请检查网络后重试");
    expect(wrapper.text()).toContain("重试下载");
    wrapper.unmount();
  });
});
