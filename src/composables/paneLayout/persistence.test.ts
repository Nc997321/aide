import { describe, expect, it, vi } from "vitest";
import { nextTick, reactive } from "vue";

const mocks = vi.hoisted(() => ({
  settings: { paneLayouts: {} as Record<string, unknown> },
  update: vi.fn(async (patch: Record<string, unknown>) => {
    Object.assign(mocks.settings, patch);
  }),
  listSessionsForWorkspace: vi.fn(async () => [{ id: "s-a" }]),
  listSessions: vi.fn(async () => []),
}));

vi.mock("../useSettings", () => ({
  useSettings: () => ({ settings: reactive(mocks.settings), update: mocks.update }),
}));
vi.mock("../../api", () => ({
  api: {
    listSessionsForWorkspace: mocks.listSessionsForWorkspace,
    listSessions: mocks.listSessions,
  },
}));
vi.mock("@aide/sdk/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aide/sdk/api")>();
  return { ...actual, api: { ...actual.api, stopChatSession: vi.fn(async () => undefined) } };
});

import { usePaneLayout, __resetPaneLayoutForTest } from "../usePaneLayout";
import { useNarrowTabs, __resetNarrowTabsForTest } from "../useNarrowTabs";
import { useSessionWorkspaces } from "../useSessionWorkspaces";
import { useSessionNames } from "../useSessionNames";
import { usePaneLayoutPersistence } from "./persistence";
import { listGroups } from "./tree";

describe("布局持久化（会话中标签 + 窄标签列）", () => {
  it("落盘只保留会话中标签；窄标签列随归属保存；恢复时重建窄标签并重算最近工作区", async () => {
    vi.useFakeTimers();
    __resetPaneLayoutForTest();
    __resetNarrowTabsForTest();
    useSessionWorkspaces().clearAll();
    for (const k of Object.keys(useSessionNames().names)) useSessionNames().removeName(k);

    const pl = usePaneLayout();
    useSessionNames().setName("s-a", "修复登录超时");
    useSessionWorkspaces().setWorkspace("s-a", { wsKey: "k-a", wsPath: "C:/aide" });
    pl.openSessionInNewTab("s-a");
    pl.addMediumTab("terminal", { title: "终端" });
    pl.addMediumTab("page", { title: "新页面", pageUrl: "https://example.com" });
    const narrow = useNarrowTabs();
    narrow.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    narrow.openNarrow("changes", { type: "session", sessionId: "s-a", wsKey: "k-a", wsPath: "C:/aide", title: "修复登录超时" });

    const persistence = usePaneLayoutPersistence();
    persistence.install();
    // 触发一次 deep watch 落盘（debounce 500ms）
    pl.addMediumTab("page", { title: "新页面 2" });
    await nextTick();
    vi.advanceTimersByTime(600);
    expect(mocks.update).toHaveBeenCalled();
    const saved = mocks.update.mock.calls[mocks.update.mock.calls.length - 1][0] as { paneLayouts: Record<string, unknown> };
    const layoutSnap = saved.paneLayouts["__global__"] as { root: unknown };
    expect(layoutSnap).toBeTruthy();
    expect(JSON.stringify(layoutSnap)).toContain("s-a");
    expect(JSON.stringify(layoutSnap)).not.toContain("terminal");
    expect(JSON.stringify(layoutSnap)).not.toContain("https://example.com");
    expect(saved.paneLayouts["__narrow__"]).toBeTruthy();

    // 模拟重启：清空内存态，用落盘的快照恢复
    __resetPaneLayoutForTest();
    __resetNarrowTabsForTest();
    useSessionWorkspaces().clearAll();
    for (const k of Object.keys(useSessionNames().names)) useSessionNames().removeName(k);
    mocks.settings.paneLayouts = saved.paneLayouts;
    await persistence.restoreAtStartup();

    const tabs = listGroups(usePaneLayout().layout.root).flatMap((g) => g.tabs);
    expect(tabs).toHaveLength(1);
    expect(tabs[0].sessionId).toBe("s-a");
    expect(tabs.some((t) => t.kind === "terminal" || t.kind === "page")).toBe(false);
    expect(usePaneLayout().recentWorkspace.value?.label).toBe("aide");
    expect(useNarrowTabs().tabs.value.map((t) => t.kind)).toEqual(["files", "changes"]);
    expect(useNarrowTabs().tabs.value[1].scope.sessionId).toBe("s-a");
    vi.useRealTimers();
  });
});
