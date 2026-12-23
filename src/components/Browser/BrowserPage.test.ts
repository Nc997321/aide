// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick, reactive } from "vue";

const { invokeMock, listenMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), listenMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

import BrowserPage from "./BrowserPage.vue";
import { __resetPaneLayoutForTest, usePaneLayout } from "../../composables/usePaneLayout";
import { __resetBrowserViewsForTest, useBrowserViews } from "../../composables/browser/useBrowserViews";
import { __resetBrowserHistoryForTest } from "../../composables/browser/useBrowserHistory";
import { useBrowserBookmarks } from "../../composables/browser/useBrowserBookmarks";
import type { TabItem } from "../../composables/paneLayout/tree";

const rect = {
  left: 100, top: 100, width: 800, height: 600, right: 900, bottom: 700, x: 100, y: 100,
  toJSON: () => ({}),
} as DOMRect;

const created = {
  id: "view-1",
  nav: { state: "ready", url: "https://example.com/", title: "Example" },
  can_go_back: false,
  can_go_forward: false,
  bounds: { x: 100, y: 100, w: 800, h: 600 },
  displayed: true,
  label: null,
  origin: "user",
};

function callsOf(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd);
}

function mountPage(tab: TabItem) {
  return mount(BrowserPage, {
    props: { tab, active: true },
    global: {
      directives: { tooltip: () => {} },
      stubs: {
        BrowserStartPage: true,
        BrowserMenu: true,
        BrowserLibraryDialog: true,
        BrowserCreationDialog: true,
        BookmarkFolderMenu: true,
        BookmarkActions: true,
        FilePickerDialog: true,
        Icon: true,
      },
    },
  });
}

beforeEach(() => {
  __resetPaneLayoutForTest();
  __resetBrowserViewsForTest();
  __resetBrowserHistoryForTest();
  useBrowserBookmarks().bookmarks.value = [];
  useBrowserBookmarks().favicons.value = {};
  localStorage.clear();
  invokeMock.mockReset();
  listenMock.mockReset();
  listenMock.mockImplementation(async () => () => {});
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "browser_create") return created;
    if (cmd === "browser_views_list") return [];
    if (cmd === "browser_bookmarks_list") return [];
    return undefined;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

describe("BrowserPage 单页中标签", () => {
  it("外部 URL 页面标签挂载后自动建原生视图，并把 viewId 绑回标签", async () => {
    const pl = usePaneLayout();
    const { tab } = pl.addMediumTab("page", { title: "新页面", pageUrl: "https://example.com" });
    const w = mountPage(tab);
    await flushPromises();
    await nextTick();
    await flushPromises();
    const create = callsOf("browser_create");
    expect(create).toHaveLength(1);
    expect((create[0][1] as { dto: { url: string } }).dto.url).toBe("https://example.com");
    expect(pl.findTab(tab.id)?.tab.viewId).toBe("view-1");
    expect(pl.findTab(tab.id)?.tab.title).toBe("example.com");
    expect(pl.findTab(tab.id)?.tab.liveTitle).toBe("Example");
    expect(callsOf("browser_set_displayed").some((c) => (c[1] as { displayed: boolean }).displayed === true)).toBe(true);
    w.unmount();
  });

  it("已有 viewId 的页面（agent 创建）挂载即接管显隐，不重复 create", async () => {
    const pl = usePaneLayout();
    const { tab } = pl.addMediumTab("page", { title: "巡检页", viewId: "view-9" });
    const coord = useBrowserViews();
    coord.views["view-9"] = {
      id: "view-9",
      nav: { state: "ready", url: "https://agent.example/", title: "巡检" },
      canGoBack: false,
      canGoForward: false,
      label: "巡检页",
      origin: "agent",
    };
    const w = mountPage(tab);
    await flushPromises();
    await nextTick();
    expect(callsOf("browser_create")).toHaveLength(0);
    expect(callsOf("browser_set_bounds").length).toBeGreaterThan(0);
    w.unmount();
  });

  it("关闭页面标签（布局里已移除）时销毁原生视图", async () => {
    const pl = usePaneLayout();
    const { tab } = pl.addMediumTab("page", { title: "巡检页", viewId: "view-9" });
    const w = mountPage(tab);
    await flushPromises();
    const group = pl.findTab(tab.id)!.group;
    await pl.closeTab(group.id, tab.id);
    await nextTick();
    w.unmount();
    await flushPromises();
    expect(callsOf("browser_close").some((c) => (c[1] as { id: string }).id === "view-9")).toBe(true);
  });
});

// 避免未使用告警
void reactive;
