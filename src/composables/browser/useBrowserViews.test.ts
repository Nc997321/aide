// 浏览器原生视图 ↔ 页面中标签协调器：外部/agent 视图落成页面标签、导航更新标题、
// focus 激活对应标签、closed 摘标签；用户首次导航建视图不因 created 回声长出重复标签。
import { describe, it, expect, beforeEach, vi } from "vitest";
import { nextTick } from "vue";

const { invokeMock, listenMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), listenMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

import { __resetBrowserViewsForTest, useBrowserViews } from "./useBrowserViews";
import { __resetPaneLayoutForTest, usePaneLayout } from "../usePaneLayout";
import { listGroups } from "../paneLayout/tree";

function pageTabs() {
  return listGroups(usePaneLayout().layout.root).flatMap((g) => g.tabs).filter((t) => t.kind === "page");
}

beforeEach(() => {
  __resetBrowserViewsForTest();
  __resetPaneLayoutForTest();
  invokeMock.mockReset();
  listenMock.mockReset();
  listenMock.mockImplementation(async () => () => {});
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "browser_views_list") return [];
    if (cmd === "browser_create") {
      return {
        id: "view-new",
        nav: { state: "ready", url: "https://example.com/", title: "Example" },
        can_go_back: false,
        can_go_forward: false,
        bounds: { x: 0, y: 0, w: 800, h: 600 },
        displayed: true,
        label: null,
        origin: "user",
      };
    }
    return undefined;
  });
});

describe("useBrowserViews 协调器", () => {
  it("外部/agent 创建的视图落成一张页面中标签（不抢前台）", () => {
    const v = useBrowserViews();
    usePaneLayout().openBlankTab("新会话");
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: "巡检页", origin: "agent", displayed: false });
    const tabs = pageTabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0].viewId).toBe("browser-9");
    expect(tabs[0].title).toBe("巡检页");
    expect(usePaneLayout().layout.root).toBeTruthy();
  });

  it("导航事件更新页面标签的 URL、基名与实时标题", () => {
    const v = useBrowserViews();
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: null, origin: "agent", displayed: false });
    v.__handleNavForTest({ id: "browser-9", state: "ready", url: "https://docs.example/a", title: "文档页", can_go_back: false, can_go_forward: false });
    const tab = pageTabs()[0];
    expect(tab.title).toBe("docs.example");
    expect(tab.liveTitle).toBe("文档页");
    expect(tab.pageUrl).toBe("https://docs.example/a");
  });

  it("页面标题为空时清掉实时标题、回退 URL 基名", () => {
    const v = useBrowserViews();
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: null, origin: "agent", displayed: false });
    v.__handleNavForTest({ id: "browser-9", state: "ready", url: "https://a.example/x", title: "有标题", can_go_back: false, can_go_forward: false });
    expect(pageTabs()[0].liveTitle).toBe("有标题");
    v.__handleNavForTest({ id: "browser-9", state: "ready", url: "https://b.example/y", title: "", can_go_back: false, can_go_forward: false });
    const tab = pageTabs()[0];
    expect(tab.title).toBe("b.example");
    expect(tab.liveTitle).toBeUndefined();
  });

  it("新窗口请求在 opener 同组开一张新页面标签并激活", () => {
    const pl = usePaneLayout();
    const v = useBrowserViews();
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: "原页面", origin: "user", displayed: true });
    const opener = pageTabs()[0];
    opener.wsKey = "ws-1";
    opener.wsPath = "/proj";
    v.__handleNewWindowForTest({ opener_id: "browser-9", url: "https://next.example/p" });
    const tabs = pageTabs();
    expect(tabs).toHaveLength(2);
    const opened = tabs[1];
    expect(opened.title).toBe("next.example");
    expect(opened.pageUrl).toBe("https://next.example/p");
    expect(opened.wsKey).toBe("ws-1");
    const group = listGroups(pl.layout.root).find((g) => g.tabs.includes(opened));
    expect(group?.activeTabId).toBe(opened.id);
  });

  it("focus 请求激活对应页面标签（不因面板开合而 toggle）", () => {
    const v = useBrowserViews();
    usePaneLayout().openBlankTab("新会话");
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: "巡检页", origin: "agent", displayed: false });
    v.__handleFocusForTest({ id: "browser-9" });
    const groups = listGroups(usePaneLayout().layout.root);
    expect(groups.some((g) => g.activeTabId === pageTabs()[0].id)).toBe(true);
  });

  it("视图关闭事件摘掉对应页面标签", async () => {
    const v = useBrowserViews();
    v.__handleViewForTest({ id: "browser-9", kind: "created", label: "巡检页", origin: "agent", displayed: false });
    expect(pageTabs()).toHaveLength(1);
    v.__handleViewForTest({ id: "browser-9", kind: "closed", label: null, origin: "agent", displayed: false });
    await nextTick();
    expect(pageTabs()).toHaveLength(0);
  });

  it("createViewForTab 绑定 viewId，并押后自己 create 的 created 回声（不重复长标签）", async () => {
    const pl = usePaneLayout();
    const { tab } = pl.addMediumTab("page", { title: "新页面" });
    const v = useBrowserViews();
    const dto = await v.createViewForTab(tab.id, "https://example.com", { x: 0, y: 0, w: 800, h: 600 });
    // 回声在 create 期间到达（此时标签还没绑 id）→ 被押后，应答落地后回放命中同一个标签
    v.__handleViewForTest({ id: dto.id, kind: "created", label: null, origin: "user", displayed: true });
    await nextTick();
    expect(pageTabs()).toHaveLength(1);
    const bound = pageTabs()[0];
    expect(bound.viewId).toBe("view-new");
    expect(bound.title).toBe("example.com");
    expect(bound.liveTitle).toBe("Example");
    expect(v.views["view-new"]).toBeTruthy();
  });
});
