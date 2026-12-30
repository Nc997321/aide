import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@aide/sdk/types/apps";

vi.mock("@aide/sdk/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aide/sdk/api")>();
  return { ...actual, api: { ...actual.api, stopChatSession: vi.fn(async () => undefined) } };
});

import { __resetPaneLayoutForTest, usePaneLayout } from "./usePaneLayout";
import { __resetNarrowTabsForTest, useNarrowTabs } from "./useNarrowTabs";
import { useTabOpeners } from "./useTabOpeners";
import { useSessionWorkspaces } from "./useSessionWorkspaces";
import { useSessionNames } from "./useSessionNames";
import { useApps } from "./useApps";
import { useAppDialog } from "./useAppDialog";
import { listGroups } from "./paneLayout/tree";

const WS_A = { wsKey: "k-a", wsPath: "C:/aide" };
const WS_B = { wsKey: "k-b", wsPath: "C:/knowledge-server" };

const app = (id: string, name: string, over: Partial<AppInfo> = {}): AppInfo => ({
  id, name, version: "1", icon: null, placement: "right", entry: "index.html", permissions: [],
  hasServer: false, entries: [], source: "user", enabled: true, consented: true, grant: "", revision: 1,
  readOnlyTools: [], installed: false, alwaysVisible: false, error: null, ...over,
});

function allTabs() {
  return listGroups(usePaneLayout().layout.root).flatMap((g) => g.tabs);
}

beforeEach(() => {
  __resetPaneLayoutForTest();
  __resetNarrowTabsForTest();
  useSessionWorkspaces().clearAll();
  for (const k of Object.keys(useSessionNames().names)) useSessionNames().removeName(k);
  useApps().apps.value = [];
});

describe("新会话页打开（无归属）", () => {
  it("终端卡片：用户目录终端，标题「终端 · 用户目录」", () => {
    const pl = usePaneLayout();
    pl.openBlankTab("新会话");
    const openers = useTabOpeners();
    openers.openFromNewSession(allTabs()[0].id, "terminal");
    const term = allTabs().find((t) => t.kind === "terminal")!;
    expect(term.title).toBe("终端 · 用户目录");
    expect(term.terminalHome).toBe(true);
    expect(term.wsPath).toBeUndefined();
  });

  it("没有最近会话时文件树卡片不开（不显示空树）；有最近会话后开在最近工作区", async () => {
    const pl = usePaneLayout();
    pl.openBlankTab("新会话");
    const openers = useTabOpeners();
    expect(openers.openFromNewSession(allTabs()[0].id, "files")).toBeNull();
    expect(useNarrowTabs().tabs.value).toHaveLength(0);

    // 另开一个已开始的会话并激活它 → 「最近打开的工作区」= 它所属的工作区；回到新会话页再点文件树卡片
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    pl.openSessionInNewTab("s-a");
    expect(pl.recentWorkspace.value?.label).toBe("aide");
    pl.openBlankTab("新会话 2");
    const blank = allTabs().find((t) => t.sessionId === null && t.pendingName === "新会话 2")!;
    openers.openFromNewSession(blank.id, "files");
    expect(useNarrowTabs().tabs.value[0].kind).toBe("files");
    expect(useNarrowTabs().tabs.value[0].scope.wsPath).toBe(WS_A.wsPath);
  });

  it("页面卡片落当前标签组", () => {
    const pl = usePaneLayout();
    pl.openBlankTab("新会话");
    useTabOpeners().openFromNewSession(allTabs()[0].id, "page");
    expect(allTabs().filter((t) => t.kind === "page")).toHaveLength(1);
  });
});

describe("会话内 ＋ 菜单打开（归这个会话）", () => {
  it("终端 / 页面每次新开一张；文件树 / Git 按工作区去重；变更按会话去重", async () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    pl.openSession("s-a");
    const sid = allTabs().find((t) => t.sessionId === "s-a")!.id;
    const openers = useTabOpeners();

    openers.openFromSession(sid, "terminal");
    openers.openFromSession(sid, "terminal");
    openers.openFromSession(sid, "page");
    openers.openFromSession(sid, "page");
    expect(allTabs().filter((t) => t.kind === "terminal")).toHaveLength(2);
    expect(allTabs().filter((t) => t.kind === "page")).toHaveLength(2);
    expect(allTabs().filter((t) => t.kind === "terminal")[0].wsPath).toBe(WS_A.wsPath);

    openers.openFromSession(sid, "files");
    openers.openFromSession(sid, "files");
    openers.openFromSession(sid, "git");
    expect(useNarrowTabs().tabs.value.map((t) => t.kind)).toEqual(["files", "git"]);
    expect(useNarrowTabs().tabs.value[0].scope.wsPath).toBe(WS_A.wsPath);

    openers.openFromSession(sid, "changes");
    openers.openFromSession(sid, "changes");
    const changes = useNarrowTabs().tabs.value.filter((t) => t.kind === "changes");
    expect(changes).toHaveLength(1);
    expect(changes[0].scope.sessionId).toBe("s-a");
  });

  it("应用声明的入口（open-app:<id>）：按该会话所属工作区打开应用弹窗，不新开标签", () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    pl.openSession("s-a");
    const sid = allTabs().find((t) => t.sessionId === "s-a")!.id;
    useApps().apps.value = [
      app("tasks", "项目任务", {
        placement: "dialog",
        permissions: ["tasks"],
        source: "builtin",
        entries: [{ slot: "composer-plus", label: "项目任务", icon: null }],
      }),
    ];
    const dialog = useAppDialog();
    dialog.close();
    useTabOpeners().openFromSession(sid, "open-app:tasks");
    expect(dialog.dialog.value).toMatchObject({
      appId: "tasks",
      label: "项目任务",
      ws: { wsKey: "k-a", wsPath: "C:/aide" },
    });
    expect(allTabs()).toHaveLength(1);
    dialog.close();
    // 禁用的应用入口不打开
    useApps().apps.value = [{ ...useApps().apps.value[0], enabled: false }];
    useTabOpeners().openFromSession(sid, "open-app:tasks");
    expect(dialog.dialog.value).toBeNull();
  });

  it("两个工作区的会话各开各的窄标签；关闭会话不自动关任何窄标签", async () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    useSessionWorkspaces().setWorkspace("s-b", WS_B);
    pl.openSession("s-a");
    const tabA = allTabs().find((t) => t.sessionId === "s-a")!;
    pl.openSessionInSplit("s-b", "horizontal");
    const openers = useTabOpeners();
    const hitA = pl.findTab(tabA.id)!;
    openers.openFromSession(tabA.id, "files");
    const sidB = allTabs().find((t) => t.sessionId === "s-b")!.id;
    openers.openFromSession(sidB, "files");
    expect(useNarrowTabs().tabs.value.map((t) => t.scope.wsLabel)).toEqual(["aide", "knowledge-server"]);

    openers.openFromSession(tabA.id, "changes");
    const changesTab = useNarrowTabs().tabs.value.find((t) => t.kind === "changes")!;
    await pl.closeTab(hitA.group.id, tabA.id);
    expect(useNarrowTabs().tabs.value.some((t) => t.id === changesTab.id)).toBe(true);
    expect(useNarrowTabs().tabs.value.filter((t) => t.kind === "files")).toHaveLength(2);
  });
});

describe("应用与一级视图", () => {
  it("窄应用进窄标签列（按应用 id 去重），中应用进主区（可多开），带工作区权限写归属", () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    pl.openSession("s-a");
    useApps().apps.value = [
      app("inspect", "资料库巡检", { placement: "right", permissions: ["workspace:read"] }),
      app("board", "发布看板", { placement: "main" }),
    ];
    const openers = useTabOpeners();
    openers.openApp("inspect", { fromSidebar: true });
    openers.openApp("inspect", { fromSidebar: true });
    expect(useNarrowTabs().tabs.value).toHaveLength(1);
    expect(useNarrowTabs().tabs.value[0].scope.title).toBe("资料库巡检 · aide");

    openers.openApp("board", { fromSidebar: true });
    openers.openApp("board", { fromSidebar: true });
    expect(allTabs().filter((t) => t.kind === "app")).toHaveLength(2);
    expect(allTabs().filter((t) => t.kind === "app")[0].title).toBe("发布看板");
  });

  it("一级视图单实例：再点激活已有标签，不新开", () => {
    const pl = usePaneLayout();
    const openers = useTabOpeners();
    const a = openers.openView("marketplace");
    const b = openers.openView("marketplace");
    expect(b).toBe(a);
    expect(allTabs().filter((t) => t.kind === "marketplace")).toHaveLength(1);
    openers.openView("kb");
    expect(allTabs().filter((t) => t.kind === "kb")).toHaveLength(1);
  });
});

describe("项目菜单入口（按工作区打开）", () => {
  it("openTerminalForWorkspace：在当前组新开归属该工作区的终端中标签，不改最近打开的工作区", () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    pl.openSession("s-a");
    expect(pl.recentWorkspace.value?.wsKey).toBe("k-a");
    const id = useTabOpeners().openTerminalForWorkspace({ wsKey: "k-b", wsPath: "C:/knowledge-server", label: "knowledge-server" });
    const term = allTabs().find((t) => t.id === id)!;
    expect(term.kind).toBe("terminal");
    expect(term.terminalKind).toBe("shell");
    expect(term.wsKey).toBe("k-b");
    expect(term.wsPath).toBe("C:/knowledge-server");
    expect(pl.recentWorkspace.value?.wsKey).toBe("k-a");
  });

  it("openApp 传 ws：dialog 形态应用（项目任务）直接开弹窗并绑定该工作区；禁用时不打开", () => {
    useApps().apps.value = [
      app("tasks", "项目任务", {
        placement: "dialog",
        permissions: ["tasks"],
        source: "builtin",
        entries: [{ slot: "composer-plus", label: "项目任务", icon: null }],
      }),
    ];
    const dialog = useAppDialog();
    dialog.close();
    const ws = { wsKey: "k-b", wsPath: "C:/knowledge-server", label: "knowledge-server" };
    useTabOpeners().openApp("tasks", { ws });
    expect(dialog.dialog.value).toMatchObject({ appId: "tasks", label: "项目任务", ws });
    expect(allTabs()).toHaveLength(0);
    dialog.close();
    useApps().apps.value = [{ ...useApps().apps.value[0], enabled: false }];
    useTabOpeners().openApp("tasks", { ws });
    expect(dialog.dialog.value).toBeNull();
  });
});

describe("最近打开的工作区", () => {
  it("只由会话激活/开始更新；打开终端/页面/窄标签都不更新", () => {
    const pl = usePaneLayout();
    useSessionWorkspaces().setWorkspace("s-a", WS_A);
    useSessionWorkspaces().setWorkspace("s-b", WS_B);
    pl.openSession("s-a");
    expect(pl.recentWorkspace.value?.wsKey).toBe("k-a");
    const openers = useTabOpeners();
    const tabA = allTabs().find((t) => t.sessionId === "s-a")!;
    openers.openFromSession(tabA.id, "terminal");
    openers.openFromSession(tabA.id, "page");
    openers.openFromSession(tabA.id, "files");
    expect(pl.recentWorkspace.value?.wsKey).toBe("k-a");
    pl.openSession("s-b");
    expect(pl.recentWorkspace.value?.wsKey).toBe("k-b");
  });
});
