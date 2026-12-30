/**
 * 标签打开入口（UI → 布局/窄标签列的薄编排层）。
 *
 * 所有「从哪打开什么」的归属判定都收在这里：
 *   - 新会话页卡片：终端 = 用户目录，页面 = 当前标签组，文件树 = 最近打开的工作区；
 *   - 会话内 ＋ 菜单：归这个会话（终端/页面落该会话所在组；文件树/Git 按工作区；变更按会话）；
 *   - 左侧栏应用：窄应用进窄标签列，中应用进主区；带工作区权限的应用归最近会话的工作区；
 *   - 一级视图：中标签（单实例策略来自 catalog 表）。
 */
import { dailyWorkspaceBind, workspaceDisplayName } from "@aide/sdk/utils/dailyWorkspace";
import type { AppInfo } from "@aide/sdk/types/apps";
import { usePaneLayout, tabWorkspaceOf, groupWorkspaceOf, type WorkspaceRef } from "./usePaneLayout";
import { useNarrowTabs } from "./useNarrowTabs";
import { useApps } from "./useApps";
import { useSessionNames } from "./useSessionNames";
import { useWorkspaces } from "./useWorkspaces";
import { useSessionWorkspaces } from "./useSessionWorkspaces";
import { findGroup, listGroups, type TabItem } from "./paneLayout/tree";
import type { NarrowTabKind, MediumViewKind } from "./paneLayout/catalog";
import { workspaceLabelFromPath } from "@aide/sdk/composables/useSessionWorkspaces";
import { tabLabelOf } from "../utils/browser";
import { genSessionId } from "./workbenchTerminalState";
import { useCallHierarchy } from "./useCallHierarchy";
import { useFileTreeReveal } from "./useFileTreeReveal";
import { useLanguageEnvReveal } from "./useLanguageEnvReveal";
import { useAppDialog } from "./useAppDialog";

export type SessionOpenAction =
  | "terminal"
  | "page"
  | "files"
  | "changes"
  | "git"
  | "permissions"
  | `open-app:${string}`;
export type NewSessionOpenAction = "terminal" | "page" | "files";

const WORKSPACE_PERMISSIONS = ["workspace:read", "workspace:write", "process", "tasks"];

export function hasWorkspacePermissions(app: Pick<AppInfo, "permissions">): boolean {
  return app.permissions.some((p) => WORKSPACE_PERMISSIONS.includes(p));
}

function activeWorkspaceFallback(): WorkspaceRef | null {
  const { activeKey, workspaces } = useWorkspaces();
  const ws = workspaces.value.find((w) => w.key === activeKey.value);
  if (!ws || ws.missing) return null;
  return { wsKey: ws.key, wsPath: ws.name, label: workspaceDisplayName(ws.name) };
}

export function workspaceRefFromPath(path: string): WorkspaceRef {
  const { workspaces } = useWorkspaces();
  const ws = workspaces.value.find((w) => w.name === path);
  return {
    wsKey: ws?.key ?? path,
    wsPath: path,
    label: workspaceDisplayName(path),
  };
}

function focusedGroup() {
  const pl = usePaneLayout();
  return findGroup(pl.layout.root, pl.layout.focusedGroupId) ?? listGroups(pl.layout.root)[0];
}

/** 从某标签（不传 = 聚焦组）所在的上下文取工作区。 */
function contextWorkspaceOfTab(ownerTabId?: string | null): WorkspaceRef | null {
  const pl = usePaneLayout();
  if (ownerTabId) {
    const hit = pl.findTab(ownerTabId);
    if (hit) return tabWorkspaceOf(hit.tab);
  }
  return groupWorkspaceOf(focusedGroup()) ?? pl.recentWorkspace.value ?? activeWorkspaceFallback();
}

function sessionDisplayName(tab: { sessionId: string | null; pendingName?: string }): string {
  if (tab.sessionId) {
    const names = useSessionNames().names;
    return names[tab.sessionId] || tab.pendingName || "会话";
  }
  return tab.pendingName || "新会话";
}

function openNarrowWorkspace(kind: NarrowTabKind, ws: WorkspaceRef) {
  useNarrowTabs().openNarrow(kind, {
    type: "workspace",
    wsKey: ws.wsKey,
    wsPath: ws.wsPath,
    wsLabel: ws.label,
  });
}

function openNarrowChangesForTab(tab: TabItem) {
  const ws = tabWorkspaceOf(tab);
  useNarrowTabs().openNarrow("changes", {
    type: "session",
    sessionId: tab.sessionId,
    pendingTabId: tab.sessionId ? null : tab.id,
    wsKey: ws?.wsKey,
    wsPath: ws?.wsPath,
    wsLabel: ws?.label,
    title: sessionDisplayName(tab),
  });
}

function openTerminalInGroup(
  groupId: string | undefined,
  ownerTabId: string | null,
  ws: WorkspaceRef | null,
): string {
  const pl = usePaneLayout();
  const home = !ws;
  const { tab } = pl.addMediumTab(
    "terminal",
    {
      title: home ? "终端 · 用户目录" : "终端",
      terminalId: genSessionId(ws?.wsKey || "__home__"),
      terminalHome: home,
      terminalKind: "shell",
      wsKey: ws?.wsKey,
      wsPath: ws?.wsPath,
    },
    { groupId, ownerTabId },
  );
  return tab.id;
}

function openPageInGroup(
  groupId: string | undefined,
  ownerTabId: string | null,
  ws: WorkspaceRef | null,
  pageUrl?: string,
): string {
  const pl = usePaneLayout();
  const { tab } = pl.addMediumTab(
    "page",
    {
      title: pageUrl ? tabLabelOf(pageUrl) : "新页面",
      ...(pageUrl ? { pageUrl } : {}),
      wsKey: ws?.wsKey,
      wsPath: ws?.wsPath,
    },
    { groupId, ownerTabId },
  );
  return tab.id;
}

function openApp(
  appId: string,
  opts: { ownerTabId?: string | null; fromSidebar?: boolean; ws?: WorkspaceRef } = {},
): void {
  const apps = useApps();
  const app = apps.apps.value.find((a) => a.id === appId);
  if (!app) return;
  const pl = usePaneLayout();
  const ws = hasWorkspacePermissions(app)
    ? (opts.ws ?? (opts.ownerTabId
      ? (() => {
          const hit = pl.findTab(opts.ownerTabId!);
          return hit ? tabWorkspaceOf(hit.tab) : null;
        })()
      : (opts.fromSidebar ? pl.recentWorkspace.value : contextWorkspaceOfTab(null))))
    : null;
  if (app.placement === "dialog") {
    // dialog 形态的应用（如项目任务）走应用弹窗，绑定到调用方给的工作区
    if (!app.enabled || app.error) return;
    if (hasWorkspacePermissions(app) && !ws) return;
    const entry = app.entries.find((e) => e.slot === "composer-plus");
    useAppDialog().open(app.id, ws, entry?.label || app.name);
    return;
  }
  const title = app.name + (ws ? ` · ${ws.label}` : "");
  if (app.placement === "right") {
    // 原 placement: right → 窄应用（窄标签列，按应用 id 去重）
    useNarrowTabs().openNarrow("app", {
      type: "app",
      appId: app.id,
      wsKey: ws?.wsKey,
      wsPath: ws?.wsPath,
      wsLabel: ws?.label,
      title,
    });
    return;
  }
  // 原 placement: main → 中应用（可多开，同名自动加序号）
  pl.addMediumTab(
    "app",
    { title, appId: app.id, wsKey: ws?.wsKey, wsPath: ws?.wsPath },
    { ownerTabId: opts.ownerTabId ?? null },
  );
}

/** 应用声明的「打开」入口（`entries[].slot = "composer-plus"`）：按该会话所属工作区打开应用弹窗。 */
function openAppFromSession(ownerTabId: string, appId: string): void {
  const pl = usePaneLayout();
  const hit = pl.findTab(ownerTabId);
  if (!hit) return;
  const app = useApps().apps.value.find((a) => a.id === appId);
  if (!app || !app.enabled || app.error) return;
  const entry = app.entries.find((e) => e.slot === "composer-plus");
  const ws = tabWorkspaceOf(hit.tab) ?? groupWorkspaceOf(hit.group) ?? pl.recentWorkspace.value;
  if (hasWorkspacePermissions(app) && !ws) return;
  useAppDialog().open(app.id, ws ?? null, entry?.label || app.name);
}

function openFromSession(ownerTabId: string, action: SessionOpenAction): string | null {
  const pl = usePaneLayout();
  const hit = pl.findTab(ownerTabId);
  if (!hit) return null;
  if (action.startsWith("open-app:")) {
    if (hit.tab.sessionId) openAppFromSession(ownerTabId, action.slice("open-app:".length));
    return null;
  }
  const owner = hit.tab;
  if (!owner.sessionId) {
    // 还没开始的空白会话没有归属：按新会话页语义走（正常入口不会显示「打开」分组）
    if (action === "terminal" || action === "page" || action === "files") return openFromNewSession(ownerTabId, action);
    return openFromNewSession(ownerTabId, "files");
  }
  const ws = tabWorkspaceOf(owner);
  const groupId = hit.group.id;
  switch (action) {
    case "terminal":
      return openTerminalInGroup(groupId, ownerTabId, ws);
    case "page":
      return openPageInGroup(groupId, ownerTabId, ws);
    case "files":
    case "git":
    case "permissions": {
      if (!ws) return null;
      openNarrowWorkspace(action, ws);
      return null;
    }
    case "changes":
      openNarrowChangesForTab(owner);
      return null;
  }
  return null;
}

function openFromNewSession(ownerTabId: string | null, action: NewSessionOpenAction): string | null {
  const pl = usePaneLayout();
  const hit = ownerTabId ? pl.findTab(ownerTabId) : null;
  const groupId = hit?.group.id;
  switch (action) {
    case "terminal":
      return openTerminalInGroup(groupId, ownerTabId, null);
    case "page":
      return openPageInGroup(groupId, ownerTabId, hit ? tabWorkspaceOf(hit.tab) : null);
    case "files": {
      // 新会话页没有会话归属：文件树开在最近打开的工作区；没有最近会话就不显示卡片
      const recent = pl.recentWorkspace.value;
      if (!recent) return null;
      openNarrowWorkspace("files", recent);
      return null;
    }
  }
}

function openPageUrl(url: string, opts: { ownerTabId?: string | null } = {}): string {
  const pl = usePaneLayout();
  const hit = opts.ownerTabId ? pl.findTab(opts.ownerTabId) : null;
  const ws = hit ? tabWorkspaceOf(hit.tab) : contextWorkspaceOfTab(null);
  return openPageInGroup(hit?.group.id, opts.ownerTabId ?? null, ws, url);
}

function openPermissionsNarrow(): string | null {
  const ws = contextWorkspaceOfTab(null);
  if (!ws) return null;
  openNarrowWorkspace("permissions", ws);
  return null;
}

function openCallHierarchyNarrow(workspaceRoot: string) {
  if (!workspaceRoot) return;
  openNarrowWorkspace("callhierarchy", workspaceRefFromPath(workspaceRoot));
}

function openTerminalForFocused(): string {
  const pl = usePaneLayout();
  const fg = focusedGroup();
  const active = fg?.tabs.find((t) => t.id === fg.activeTabId);
  // 空白新会话 / 欢迎态：终端开在用户目录（与新会话页卡片一致）
  if (!active || (active.kind ?? "session") === "session" && !active.sessionId) {
    return openTerminalInGroup(fg?.id, null, null);
  }
  const ws = tabWorkspaceOf(active) ?? groupWorkspaceOf(fg) ?? pl.recentWorkspace.value ?? activeWorkspaceFallback();
  return openTerminalInGroup(fg?.id, null, ws);
}

/** 在某工作区开一张终端中标签（侧栏项目菜单「打开终端」；不经会话、不改活动工作区）。 */
function openTerminalForWorkspace(ws: WorkspaceRef): string {
  return openTerminalInGroup(focusedGroup()?.id, null, ws);
}

/** 为已开始的会话打开/聚焦其变更窄标签（TurnChangeCard 的「变更面板 ↗」用）。 */
function openChangesForSession(sessionId: string) {
  if (!sessionId) return;
  const names = useSessionNames().names;
  const ws = useSessionWorkspaces().workspaceOf(sessionId);
  useNarrowTabs().openNarrow("changes", {
    type: "session",
    sessionId,
    wsKey: ws?.wsKey,
    wsPath: ws?.wsPath,
    wsLabel: ws?.wsPath ? workspaceDisplayName(ws.wsPath) : undefined,
    title: names[sessionId] || "会话",
  });
}

function openView(kind: MediumViewKind): string {
  const pl = usePaneLayout();
  const ws = contextWorkspaceOfTab(null) ?? pl.recentWorkspace.value ?? activeWorkspaceFallback();
  return pl.openViewTab(kind, {
    fields: {
      wsKey: ws?.wsKey,
      wsPath: ws?.wsPath,
    },
  });
}


/** 文件树定位：找到包含该文件的已登记工作区，打开/聚焦它的文件树窄标签并定位。 */
function revealInFileTree(filePath: string) {
  const pl = usePaneLayout();
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const target = norm(filePath);
  const candidates: WorkspaceRef[] = [];
  for (const w of useWorkspaces().workspaces.value) {
    candidates.push({ wsKey: w.key, wsPath: w.name, label: workspaceDisplayName(w.name) });
  }
  for (const ws of pl.distinctWorkspaces.value) candidates.push(ws);
  if (pl.recentWorkspace.value) candidates.push(pl.recentWorkspace.value);
  let best: WorkspaceRef | null = null;
  for (const ws of candidates) {
    const root = norm(ws.wsPath);
    if (target === root || target.startsWith(`${root}/`)) {
      if (!best || ws.wsPath.length > best.wsPath.length) best = ws;
    }
  }
  const ws = best ?? pl.recentWorkspace.value ?? activeWorkspaceFallback();
  if (!ws) return;
  openNarrowWorkspace("files", ws);
  useFileTreeReveal().requestFileTreeReveal(ws.wsPath, filePath);
}

/** 打开某工作区的「语言环境」面板：确保文件树窄标签在前台，并让它里面的入口自动展开。 */
function openWorkspaceLanguageEnv(wsPath: string) {
  if (!wsPath) return;
  const ws = workspaceRefFromPath(wsPath);
  openNarrowWorkspace("files", ws);
  useLanguageEnvReveal().requestOpen(ws.wsPath);
}

/** 快捷键 Ctrl+1/2/3… 打开/聚焦对应窄标签（变更跟随当前激活会话；其余跟当前工作区上下文）。 */
function openNarrowShortcut(kind: NarrowTabKind) {
  if (kind === "changes") {
    const sid = usePaneLayout().highlightedSessionId.value;
    if (sid) openChangesForSession(sid);
    return;
  }
  if (kind === "callhierarchy") {
    const q = useCallHierarchy().rootQuery.value;
    if (q) {
      openCallHierarchyNarrow(q.workspaceRoot);
      return;
    }
  }
  const ws = contextWorkspaceOfTab(null) ?? usePaneLayout().recentWorkspace.value ?? activeWorkspaceFallback();
  if (!ws) return;
  if (kind === "files" || kind === "git" || kind === "permissions" || kind === "callhierarchy") {
    openNarrowWorkspace(kind, ws);
  }
}

/** 在当前组新开一张空白页面中标签（Ctrl+Shift+B / 命令面板）。 */
function openPageFocused(): string {
  const fg = focusedGroup();
  const ws = contextWorkspaceOfTab(null) ?? usePaneLayout().recentWorkspace.value;
  return openPageInGroup(fg?.id, null, ws);
}

/** 关闭某个一级视图的中标签（面板内的关闭按钮走它）。 */
function closeView(kind: MediumViewKind) {
  const pl = usePaneLayout();
  const hit = pl.findMediumTab(kind);
  if (hit) void pl.closeTab(hit.group.id, hit.tab.id);
}

/** 项目任务运行终端：同一配置复用一张 run 中标签（没有则新开并激活），归属任务所在工作区。 */
function openRunTerminal(
  config: { id: string; name: string },
  ws: { wsKey: string; wsPath: string },
): { terminalId: string; tabId: string } {
  const pl = usePaneLayout();
  const runId = `run__${config.id}`;
  for (const g of listGroups(pl.layout.root)) {
    const existing = g.tabs.find((t) => t.kind === "terminal" && t.runConfigId === config.id);
    if (existing) {
      pl.setActiveTab(g.id, existing.id);
      return { terminalId: existing.terminalId ?? runId, tabId: existing.id };
    }
  }
  const { tab } = pl.addMediumTab("terminal", {
    title: config.name,
    terminalId: runId,
    terminalKind: "run",
    runConfigId: config.id,
    wsKey: ws.wsKey,
    wsPath: ws.wsPath,
  });
  return { terminalId: runId, tabId: tab.id };
}

/** 文件树在窄标签里通过 path-bar 切换工作区：切到目标工作区的文件树窄标签（不篡改当前归属）。 */
function switchFilesWorkspaceTo(wsKey: string) {
  const { workspaces } = useWorkspaces();
  const ws = workspaces.value.find((w) => w.key === wsKey);
  const daily = dailyWorkspaceBind();
  const wsPath = ws?.name ?? (daily && daily.wsKey === wsKey ? daily.wsPath : wsKey);
  openNarrowWorkspace("files", {
    wsKey,
    wsPath,
    label: ws ? workspaceDisplayName(ws.name) : workspaceDisplayName(wsPath),
  });
}

export function useTabOpeners() {
  return {
    openFromSession,
    openFromNewSession,
    openPageUrl,
    openApp,
    openAppFromSession,
    openView,
    openPermissionsNarrow,
    openCallHierarchyNarrow,
    openChangesForSession,
    revealInFileTree,
    openWorkspaceLanguageEnv,
    openNarrowShortcut,
    openPageFocused,
    openTerminalForFocused,
    openTerminalForWorkspace,
    openRunTerminal,
    closeView,
    switchFilesWorkspaceTo,
    isDailyWorkspace: (tabId: string | null) => {
      if (!tabId) return false;
      const hit = usePaneLayout().findTab(tabId);
      const ws = hit ? tabWorkspaceOf(hit.tab) : null;
      return !ws;
    },
  };
}
