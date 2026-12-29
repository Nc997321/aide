import { beforeEach, describe, expect, it } from "vitest";
import { __resetNarrowTabsForTest, narrowTabTitle, useNarrowTabs } from "./useNarrowTabs";
import { parseNarrowSnapshot, toNarrowSnapshot } from "./paneLayout/narrow";
import { useSessionNames } from "./useSessionNames";

beforeEach(() => {
  __resetNarrowTabsForTest();
  for (const key of Object.keys(useSessionNames().names)) useSessionNames().removeName(key);
});

describe("useNarrowTabs 窄标签列", () => {
  it("工作区级窄标签按 kind + 工作区去重：已存在则激活，不新开；标题写明归属", () => {
    const n = useNarrowTabs();
    const a = n.openNarrow("files", { type: "workspace", wsKey: "k-aide", wsPath: "C:/aide", wsLabel: "aide" });
    n.openNarrow("git", { type: "workspace", wsKey: "k-aide", wsPath: "C:/aide", wsLabel: "aide" });
    const again = n.openNarrow("files", { type: "workspace", wsKey: "k-aide", wsPath: "C:/aide", wsLabel: "aide" });
    expect(again).toBe(a);
    expect(n.tabs.value).toHaveLength(2);
    expect(n.activeId.value).toBe(a);
    expect(narrowTabTitle(n.tabs.value[0])).toBe("文件树 · aide");
  });

  it("不同工作区的同种窄标签同时存在，内容/标题各归各的", () => {
    const n = useNarrowTabs();
    n.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    n.openNarrow("files", { type: "workspace", wsKey: "k-b", wsPath: "C:/kb", wsLabel: "knowledge-server" });
    expect(n.tabs.value.map(narrowTabTitle)).toEqual(["文件树 · aide", "文件树 · knowledge-server"]);
  });

  it("变更按会话归属去重；会话标题跟注册表实时更新", () => {
    const n = useNarrowTabs();
    n.openNarrow("changes", { type: "session", sessionId: "s1", title: "旧名" });
    useSessionNames().setName("s1", "修复登录超时");
    expect(narrowTabTitle(n.tabs.value[0])).toBe("变更 · 修复登录超时");
    const again = n.openNarrow("changes", { type: "session", sessionId: "s1" });
    expect(n.tabs.value).toHaveLength(1);
    expect(again).toBe(n.tabs.value[0].id);
  });

  it("空白会话绑定临时 id、临时 id → 真实 id 时变更窄标签跟着改绑", () => {
    const n = useNarrowTabs();
    n.openNarrow("changes", { type: "session", sessionId: null, pendingTabId: "tab-1", title: "新会话" });
    n.bindPendingSession("tab-1", "temp-1");
    expect(n.tabs.value[0].scope.sessionId).toBe("temp-1");
    expect(n.tabs.value[0].scopeKey).toBe("session:temp-1");
    n.rebindSession("temp-1", "real-1");
    expect(n.tabs.value[0].scope.sessionId).toBe("real-1");
    expect(n.tabs.value[0].scopeKey).toBe("session:real-1");
  });

  it("只关激活项时激活相邻标签；全部关闭后列收起（hasTabs 为假）", () => {
    const n = useNarrowTabs();
    const a = n.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    const b = n.openNarrow("git", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    expect(n.hasTabs.value).toBe(true);
    n.closeNarrow(b);
    expect(n.activeId.value).toBe(a);
    n.closeNarrow(a);
    expect(n.hasTabs.value).toBe(false);
  });

  it("关闭其他只留指定标签并激活；关闭全部清空、列收起", () => {
    const n = useNarrowTabs();
    const a = n.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    const b = n.openNarrow("git", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    const c = n.openNarrow("git", { type: "workspace", wsKey: "k-b", wsPath: "C:/kb", wsLabel: "knowledge-server" });
    n.closeOtherNarrow(a);
    expect(n.tabs.value.map((t) => t.id)).toEqual([a]);
    expect(n.activeId.value).toBe(a);
    n.closeOtherNarrow("missing");
    expect(n.tabs.value.map((t) => t.id)).toEqual([a]);
    n.openNarrow("files", { type: "workspace", wsKey: "k-b", wsPath: "C:/kb", wsLabel: "knowledge-server" });
    n.closeAllNarrow();
    expect(n.tabs.value).toHaveLength(0);
    expect(n.activeId.value).toBeNull();
    expect(n.hasTabs.value).toBe(false);
    expect(b).not.toBe(c);
  });

  it("快照进出：保存归属与激活项，恢复时按归属重建", () => {
    const n = useNarrowTabs();
    n.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    n.openNarrow("changes", { type: "session", sessionId: null, pendingTabId: "tab-1", title: "新会话" });
    const snap = n.serializeNarrow()!;
    expect(parseNarrowSnapshot(JSON.parse(JSON.stringify(snap)))).toBeTruthy();
    __resetNarrowTabsForTest();
    n.restoreNarrow(JSON.parse(JSON.stringify(snap)));
    expect(n.tabs.value).toHaveLength(2);
    expect(n.tabs.value.map((t) => t.kind)).toEqual(["files", "changes"]);
    expect(n.activeTab.value?.kind).toBe("changes");
  });

  it("解析非法快照：跳过非法条目；全非法/版本不符回 null", () => {
    expect(parseNarrowSnapshot({ version: 1, tabs: [{ kind: "nope", scope: {} }], active: 0 })).toBeNull();
    const parsed = parseNarrowSnapshot({
      version: 1,
      tabs: [
        { kind: "files", scope: { type: "workspace", wsKey: "k", wsPath: "/a" } },
        { kind: "files", scope: { type: "workspace", wsKey: "k", wsPath: "/a" } },
      ],
      active: 0,
    });
    expect(parsed?.tabs).toHaveLength(1);
  });

  it("toNarrowSnapshot：空表 → null；active 下标正确", () => {
    expect(toNarrowSnapshot([], null)).toBeNull();
    const tab = { id: "n1", kind: "git" as const, scopeKey: "ws:k", scope: { type: "workspace" as const, wsKey: "k" } };
    expect(toNarrowSnapshot([tab], "n1")?.active).toBe(0);
  });
});
