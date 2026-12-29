/**
 * 右侧窄标签列（文件树 / 变更 / Git / 权限 / 调用层级 / 窄应用）的状态主人。
 *
 * 规则（spec §2）：
 *   - 按 kind + 归属去重，同归属已存在则激活已有标签；
 *   - 所有标签手动关闭，归属只决定「看谁的哪份数据」，不决定生命周期；
 *   - 关闭会话不自动收走它的变更标签；会话临时 id → 真实 id 时同步改绑；
 *   - 只有手动关闭到一张不剩，窄标签列才收起（hasTabs 为假）。
 */
import { computed, reactive } from "vue";
import { newId } from "./paneLayout/tree";
import {
  NARROW_KIND_SPECS,
  narrowScopeKey,
  type NarrowScope,
  type NarrowTabKind,
} from "./paneLayout/catalog";
import {
  parseNarrowSnapshot,
  toNarrowSnapshot,
  type NarrowSnapshot,
  type NarrowTabItem,
} from "./paneLayout/narrow";
import { workspaceLabelFromPath } from "@aide/sdk/composables/useSessionWorkspaces";
import { useSessionNames } from "./useSessionNames";

const state = reactive<{
  tabs: NarrowTabItem[];
  activeId: string | null;
}>({ tabs: [], activeId: null });

function cloneScope(scope: NarrowScope): NarrowScope {
  return { ...scope };
}

/** 打开窄标签：同 kind + 归属已存在则激活已有标签，否则追加并激活。 */
function openNarrow(kind: NarrowTabKind, scope: NarrowScope): string {
  const key = narrowScopeKey(kind, scope);
  const existing = state.tabs.find((t) => t.kind === kind && t.scopeKey === key);
  if (existing) {
    // 已有标签：刷新归属快照（工作区名/会话名可能更新），但不去重出第二张
    existing.scope = { ...existing.scope, ...cloneScope(scope) };
    state.activeId = existing.id;
    return existing.id;
  }
  const tab: NarrowTabItem = {
    id: newId(),
    kind,
    scopeKey: key,
    scope: cloneScope(scope),
  };
  state.tabs.push(tab);
  state.activeId = tab.id;
  return tab.id;
}

function activateNarrow(id: string) {
  if (state.tabs.some((t) => t.id === id)) state.activeId = id;
}

function closeNarrow(id: string) {
  const idx = state.tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  state.tabs.splice(idx, 1);
  if (state.activeId === id) {
    const next = state.tabs[idx] ?? state.tabs[idx - 1] ?? null;
    state.activeId = next ? next.id : null;
  }
}

/** 关闭除指定标签外的所有窄标签，并把指定标签设为激活。 */
function closeOtherNarrow(id: string) {
  if (!state.tabs.some((t) => t.id === id)) return;
  state.tabs = state.tabs.filter((t) => t.id === id);
  state.activeId = id;
}

/** 关闭全部窄标签（窄标签列随之收起）。 */
function closeAllNarrow() {
  state.tabs = [];
  state.activeId = null;
}

/** 空白会话标签第一次拿到临时会话 id：把绑定到 pendingTabId 的变更标签改绑到 sessionId。 */
function bindPendingSession(pendingTabId: string, sessionId: string) {
  const tab = state.tabs.find((t) => t.kind === "changes" && t.scope.pendingTabId === pendingTabId);
  if (!tab) return;
  tab.scope.pendingTabId = null;
  tab.scope.sessionId = sessionId;
  mergeOrReindex(tab);
}

/** 临时会话 id → SDK 真实 id（含空白改绑）：所有指向旧 id 的会话级窄标签跟着走。 */
function rebindSession(oldSessionId: string, newSessionId: string) {
  if (!oldSessionId || oldSessionId === newSessionId) return;
  for (const tab of [...state.tabs]) {
    if (tab.kind !== "changes" || tab.scope.sessionId !== oldSessionId) continue;
    tab.scope.sessionId = newSessionId;
    mergeOrReindex(tab);
  }
}

/** 改绑后重算去重 key；若已存在指向同一新会话的变更标签，两张合一（保留已有那张）。 */
function mergeOrReindex(tab: NarrowTabItem) {
  const key = narrowScopeKey(tab.kind, tab.scope);
  const duplicate = state.tabs.find((t) => t !== tab && t.kind === tab.kind && t.scopeKey === key);
  if (duplicate) {
    const wasActive = state.activeId === tab.id;
    const dupActive = state.activeId === duplicate.id;
    state.tabs = state.tabs.filter((t) => t !== tab);
    if ((wasActive || dupActive) && state.tabs.length > 0) state.activeId = duplicate.id;
    return;
  }
  tab.scopeKey = key;
}

/** 刷新某张标签的归属快照（例如会话改名/工作区名变化），不改 key。 */
function touchScope(id: string, patch: Partial<NarrowScope>) {
  const tab = state.tabs.find((t) => t.id === id);
  if (tab) tab.scope = { ...tab.scope, ...patch };
}

function updateScope(id: string, scope: NarrowScope) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return;
  tab.scope = cloneScope(scope);
  tab.scopeKey = narrowScopeKey(tab.kind, tab.scope);
}

// ── 标题 ──────────────────────────────────────────────────────────────────────

/** 会话名实时来源：注册表里的名字 > 快照标题 > 兜底。 */
function sessionTitleOf(scope: NarrowScope): string {
  const names = useSessionNames().names;
  if (scope.sessionId && names[scope.sessionId]) return names[scope.sessionId];
  return scope.title || "会话";
}

/** 工作区展示名：快照里的 label > 路径末段 > key。 */
function workspaceTitleOf(scope: NarrowScope): string {
  if (scope.wsLabel) return scope.wsLabel;
  if (scope.wsPath) return workspaceLabelFromPath(scope.wsPath);
  return scope.wsKey || "工作区";
}

export function narrowTabTitle(tab: NarrowTabItem): string {
  const spec = NARROW_KIND_SPECS[tab.kind];
  if (tab.kind === "changes") return `${spec.label} · ${sessionTitleOf(tab.scope)}`;
  if (tab.kind === "app") return tab.scope.title || spec.label;
  return `${spec.label} · ${workspaceTitleOf(tab.scope)}`;
}

/** 供组件判断会话级窄标签的实时标题。 */
export function narrowScopeSessionTitle(scope: NarrowScope): string {
  return sessionTitleOf(scope);
}

// ── 快照 ──────────────────────────────────────────────────────────────────────

function serializeNarrow(): NarrowSnapshot | null {
  return toNarrowSnapshot(state.tabs, state.activeId);
}

function restoreNarrow(snapshot: NarrowSnapshot | null | undefined) {
  const parsed = parseNarrowSnapshot(snapshot);
  if (!parsed) return false;
  state.tabs = parsed.tabs.map((t) => ({
    id: newId(),
    kind: t.kind,
    scopeKey: narrowScopeKey(t.kind, t.scope),
    scope: cloneScope(t.scope),
  }));
  state.activeId = state.tabs[parsed.active]?.id ?? state.tabs[state.tabs.length - 1]?.id ?? null;
  return true;
}

const hasNarrowTabs = computed(() => state.tabs.length > 0);
const activeNarrowTab = computed(() => state.tabs.find((t) => t.id === state.activeId) ?? state.tabs[0] ?? null);

export function useNarrowTabs() {
  return {
    state,
    tabs: computed(() => state.tabs),
    activeId: computed(() => state.activeId),
    activeTab: activeNarrowTab,
    hasTabs: hasNarrowTabs,
    openNarrow,
    activateNarrow,
    closeNarrow,
    closeOtherNarrow,
    closeAllNarrow,
    bindPendingSession,
    rebindSession,
    touchScope,
    updateScope,
    serializeNarrow,
    restoreNarrow,
  };
}

/** 仅测试：重置模块单例。 */
export function __resetNarrowTabsForTest() {
  state.tabs = [];
  state.activeId = null;
}
