/**
 * 浏览器原生视图 ↔ 主区「页面」中标签的协调器（常驻订阅，App 安装一次）。
 *
 * 一个页面中标签 ↔ 一个原生视图（spec 2026-12-16）。职责：
 *   - 常驻订阅 browser-view / browser-nav / browser-focus / browser-new-window，把视图状态收进 `views`；
 *   - agent / 外部创建的视图 → 自动落成一张页面中标签（不抢前台）；
 *   - 关闭事件 → 摘掉对应页面标签；focus 请求 → 激活对应页面标签与分屏组；
 *   - 新窗口请求（target=_blank / window.open）→ 在 opener 旁边开一张新页面标签；
 *   - 用户首次导航创建视图走 `createViewForTab`（回调期间押后未知 created 回声，防重复标签）。
 *
 * 标签标题走「基名 + 实时标题」两层（与终端同款）：基名 = 视图 label 或 URL 标签（host），
 * 实时标题 = 页面 `document.title`（空则清掉、回退基名）。两者都只经 usePaneLayout 写。
 *
 * 原生视图的几何/显隐由各 BrowserPage 按自己的占位区同步（分屏时多个页面可同时可见）。
 */
import { reactive, ref } from "vue";
import { onBrowserFocus, onBrowserNav, onBrowserNewWindow, onBrowserView, useEmbeddedBrowser, type BrowserViewDto, type NavEventDto, type NavStateDto, type NewWindowEventDto, type ViewEventDto } from "./useEmbeddedBrowser";
import { usePaneLayout } from "../usePaneLayout";
import { findTabById, listGroups, type TabItem } from "../paneLayout/tree";
import { tabLabelOf, urlOfNav } from "../../utils/browser";
import { useBrowserHistory } from "./useBrowserHistory";

export interface BrowserViewSnapshot {
  id: string;
  nav: NavStateDto;
  canGoBack: boolean;
  canGoForward: boolean;
  label: string | null;
  origin: "user" | "agent";
}

const views = reactive<Record<string, BrowserViewSnapshot>>({});
const pendingFocusViewId = ref<string | null>(null);

let creating = 0;
let heldEvents: Array<() => void> = [];
let installed = false;
let subscribed = false;

function findPageTabByView(viewId: string): { groupId: string; tab: TabItem } | null {
  const pl = usePaneLayout();
  for (const g of listGroups(pl.layout.root)) {
    const tab = g.tabs.find((t) => (t.kind ?? "session") === "page" && t.viewId === viewId);
    if (tab) return { groupId: g.id, tab };
  }
  return null;
}

/**
 * 把导航状态落到页面标签：URL → pageUrl + 基名（有 label 用 label，否则 URL 标签），
 * 实时标题 → liveTitle（`ready` 才取，空串清掉回退基名；加载中保留旧标题，避免闪烁）。
 */
function applyTabIdentity(tabId: string, nav: NavStateDto | null, label: string | null | undefined) {
  const pl = usePaneLayout();
  const url = urlOfNav(nav);
  if (url) pl.updateMediumTab(tabId, { pageUrl: url });
  if (label) pl.setMediumTabTitle(tabId, label);
  else if (url) pl.setMediumTabTitle(tabId, tabLabelOf(url));
  if (nav?.state === "ready") pl.setMediumTabLiveTitle(tabId, nav.title.trim());
  else if (nav && nav.state !== "loading") pl.setMediumTabLiveTitle(tabId, "");
}

function snapshotFromDto(dto: BrowserViewDto): BrowserViewSnapshot {
  return {
    id: dto.id,
    nav: dto.nav,
    canGoBack: dto.can_go_back,
    canGoForward: dto.can_go_forward,
    label: dto.label,
    origin: dto.origin,
  };
}

function setSnapshot(id: string, patch: Partial<BrowserViewSnapshot>) {
  const cur = views[id];
  if (cur) {
    Object.assign(cur, patch);
  } else {
    views[id] = {
      id,
      nav: { state: "idle" },
      canGoBack: false,
      canGoForward: false,
      label: null,
      origin: "user",
      ...patch,
    };
  }
}

function applyViewSnapshot(dto: BrowserViewDto): BrowserViewSnapshot {
  const snap = snapshotFromDto(dto);
  views[dto.id] = snap;
  const hit = findPageTabByView(dto.id);
  if (hit) applyTabIdentity(hit.tab.id, dto.nav, snap.label);
  return snap;
}

function activatePageTab(tabId: string) {
  const pl = usePaneLayout();
  const hit = findTabById(pl.layout.root, tabId);
  if (!hit) return;
  activateTabAndGroup(hit.group.id, tabId);
}

function activateTabAndGroup(groupId: string, tabId: string) {
  const pl = usePaneLayout();
  pl.setActiveTab(groupId, tabId);
}

function adoptView(
  viewId: string,
  info: { label?: string | null; origin?: "user" | "agent" },
  activate: boolean,
): TabItem | null {
  const pl = usePaneLayout();
  const existing = findPageTabByView(viewId);
  if (existing) {
    if (activate) activatePageTab(existing.tab.id);
    return existing.tab;
  }
  const title = info.label || "新页面";
  const { tab, group } = pl.addMediumTab(
    "page",
    { title, viewId, ...(info.origin === "agent" ? {} : {}) },
    { activate: false },
  );
  if (activate) activateTabAndGroup(group.id, tab.id);
  return tab;
}

function deferWhileCreating(replay: () => void) {
  if (creating === 0) return false;
  heldEvents.push(replay);
  return true;
}

function flushHeldEvents() {
  if (creating > 0) return;
  const pending = heldEvents;
  heldEvents = [];
  for (const replay of pending) replay();
  applyPendingFocus();
}

function handleView(e: ViewEventDto) {
  if (e.kind === "created") {
    setSnapshot(e.id, { label: e.label, origin: e.origin });
    const existing = findPageTabByView(e.id);
    if (existing) return;
    if (deferWhileCreating(() => handleView(e))) return;
    const shouldActivate = pendingFocusViewId.value === e.id;
    const tab = adoptView(e.id, { label: e.label, origin: e.origin }, shouldActivate);
    if (shouldActivate && tab) pendingFocusViewId.value = null;
    return;
  }
  // closed
  delete views[e.id];
  if (pendingFocusViewId.value === e.id) pendingFocusViewId.value = null;
  const hit = findPageTabByView(e.id);
  if (hit) {
    const pl = usePaneLayout();
    pl.updateMediumTab(hit.tab.id, { viewId: undefined });
    void pl.closeTab(hit.groupId, hit.tab.id);
  }
}

function handleNav(e: NavEventDto) {
  const nav: NavStateDto = e.state === "idle"
    ? { state: "idle" }
    : e.state === "loading"
      ? { state: "loading", url: e.url }
      : e.state === "ready"
        ? { state: "ready", url: e.url, title: e.title }
        : { state: "failed", url: e.url, reason: e.reason };
  setSnapshot(e.id, { nav, canGoBack: e.can_go_back, canGoForward: e.can_go_forward });
  const hit = findPageTabByView(e.id);
  if (!hit) {
    if (deferWhileCreating(() => handleNav(e))) return;
    const label = views[e.id]?.label ?? null;
    const tab = adoptView(e.id, { label }, false);
    if (!tab) return;
    applyTabIdentity(tab.id, nav, label);
    return;
  }
  applyTabIdentity(hit.tab.id, nav, views[e.id]?.label ?? null);
}

function applyPendingFocus() {
  const want = pendingFocusViewId.value;
  if (!want) return;
  let hit = findPageTabByView(want);
  if (!hit && views[want]) {
    const tab = adoptView(want, { label: views[want].label, origin: views[want].origin }, true);
    if (tab) {
      applyTabIdentity(tab.id, views[want].nav, views[want].label);
      hit = findPageTabByView(want);
    }
  }
  if (!hit) return;
  activatePageTab(hit.tab.id);
  pendingFocusViewId.value = null;
}

/**
 * 页面请求开新窗口（target=_blank / window.open）：在 opener 标签同组、同工作区开一张
 * 新页面标签并激活（base 名先取 URL 标签，页面标题到了再由 liveTitle 覆盖）。
 */
function handleNewWindow(e: NewWindowEventDto) {
  const pl = usePaneLayout();
  const opener = findPageTabByView(e.opener_id);
  const fields: Partial<TabItem> = { title: tabLabelOf(e.url), pageUrl: e.url };
  if (opener) {
    fields.wsKey = opener.tab.wsKey;
    fields.wsPath = opener.tab.wsPath;
  }
  pl.addMediumTab("page", fields, { ownerTabId: opener?.tab.id ?? null });
}

function handleFocus(e: { id: string }) {
  pendingFocusViewId.value = e.id;
  applyPendingFocus();
  if (pendingFocusViewId.value) void reconcile();
}

function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  void onBrowserView(handleView).catch((error) => console.warn("浏览器标签订阅失败", error));
  void onBrowserFocus(handleFocus).catch((error) => console.warn("浏览器聚焦订阅失败", error));
  void onBrowserNav(handleNav).catch((error) => console.warn("浏览器导航订阅失败", error));
  void onBrowserNewWindow(handleNewWindow).catch((error) => console.warn("浏览器新窗口订阅失败", error));
  void onBrowserNav((nav) => useBrowserHistory().recordNavigation(nav))
    .catch((error) => console.warn("浏览器历史订阅失败", error));
}

let reconcileInflight: Promise<void> | null = null;

/** 对账：拉一次视图清单，补齐没标签的视图、摘掉视图已不在的页面标签（并发调用合并成一次）。 */
function reconcile(): Promise<void> {
  if (reconcileInflight) return reconcileInflight;
  reconcileInflight = doReconcile().finally(() => { reconcileInflight = null; });
  return reconcileInflight;
}

async function doReconcile() {
  const browser = useEmbeddedBrowser();
  try {
    const list = await browser.listViews();
    const alive = new Set(list.map((v) => v.id));
    for (const v of list) {
      views[v.id] = snapshotFromDto(v);
      const hit = findPageTabByView(v.id);
      if (hit) {
        applyTabIdentity(hit.tab.id, v.nav, v.label);
      } else if (creating === 0) {
        const tab = adoptView(v.id, { label: v.label, origin: v.origin }, pendingFocusViewId.value === v.id);
        if (tab) applyTabIdentity(tab.id, v.nav, v.label);
      }
    }
    for (const g of listGroups(usePaneLayout().layout.root)) {
      for (const tab of [...g.tabs]) {
        if ((tab.kind ?? "session") !== "page" || !tab.viewId) continue;
        if (alive.has(tab.viewId)) continue;
        usePaneLayout().updateMediumTab(tab.id, { viewId: undefined });
        void usePaneLayout().closeTab(g.id, tab.id);
      }
    }
    applyPendingFocus();
  } catch (error) {
    console.warn("浏览器视图对账失败", error);
  }
}

/** 用户页面首次导航：建原生视图并把 id 绑定到标签（押后自己 create 的 created 回声）。 */
async function createViewForTab(tabId: string, url: string, bounds: { x: number; y: number; w: number; h: number }): Promise<BrowserViewDto> {
  const browser = useEmbeddedBrowser();
  creating += 1;
  try {
    const dto = await browser.create(url, bounds);
    applyViewSnapshot(dto);
    const urlStr = urlOfNav(dto.nav) || url;
    usePaneLayout().updateMediumTab(tabId, { viewId: dto.id, pageUrl: urlStr });
    applyTabIdentity(tabId, dto.nav, dto.label);
    return dto;
  } finally {
    creating -= 1;
    flushHeldEvents();
  }
}

/** 页面标签被关闭（组件卸载）时收口协调器状态（原生视图由调用方关闭）。 */
function forgetView(viewId: string) {
  delete views[viewId];
  if (pendingFocusViewId.value === viewId) pendingFocusViewId.value = null;
}

function resetForTest() {
  for (const k of Object.keys(views)) delete views[k];
  pendingFocusViewId.value = null;
  creating = 0;
  heldEvents = [];
  reconcileInflight = null;
  installed = false;
  subscribed = false;
}

export function useBrowserViews() {
  if (!installed) {
    installed = true;
    ensureSubscribed();
  }
  return {
    views,
    pendingFocusViewId,
    reconcile,
    createViewForTab,
    applyViewSnapshot,
    forgetView,
    /** 测试用：免事件桥直接投递载荷。 */
    __handleViewForTest: handleView,
    __handleNavForTest: handleNav,
    __handleNewWindowForTest: handleNewWindow,
    __handleFocusForTest: handleFocus,
  };
}

export function __resetBrowserViewsForTest() {
  resetForTest();
}
