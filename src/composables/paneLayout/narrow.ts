/**
 * 窄标签列的纯结构：类型、去重 key、快照序列化/校验（不依赖 Vue / Tauri）。
 */
import {
  NARROW_KIND_SPECS,
  narrowScopeKey,
  type NarrowScope,
  type NarrowTabKind,
} from "./catalog";

export interface NarrowTabItem {
  id: string;
  kind: NarrowTabKind;
  scopeKey: string;
  scope: NarrowScope;
}

export interface NarrowSnapshotTab {
  kind: NarrowTabKind;
  scope: NarrowScope;
}

export interface NarrowSnapshot {
  version: 1;
  tabs: NarrowSnapshotTab[];
  /** 激活项在 tabs 里的下标；-1 = 无激活项 */
  active: number;
}

function cloneScope(scope: NarrowScope): NarrowScope {
  const out: NarrowScope = { type: scope.type };
  if (scope.wsKey !== undefined) out.wsKey = scope.wsKey;
  if (scope.wsPath !== undefined) out.wsPath = scope.wsPath;
  if (scope.wsLabel !== undefined) out.wsLabel = scope.wsLabel;
  if (scope.sessionId !== undefined) out.sessionId = scope.sessionId;
  if (scope.pendingTabId !== undefined) out.pendingTabId = scope.pendingTabId;
  if (scope.appId !== undefined) out.appId = scope.appId;
  if (scope.title !== undefined) out.title = scope.title;
  return out;
}

export function toNarrowSnapshot(tabs: NarrowTabItem[], activeId: string | null): NarrowSnapshot | null {
  if (tabs.length === 0) return null;
  const active = tabs.findIndex((t) => t.id === activeId);
  return {
    version: 1,
    tabs: tabs.map((t) => ({ kind: t.kind, scope: cloneScope(t.scope) })),
    active,
  };
}

function isKind(v: unknown): v is NarrowTabKind {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(NARROW_KIND_SPECS, v);
}

function parseScope(v: unknown): NarrowScope | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const type = o["type"];
  if (type !== "workspace" && type !== "session" && type !== "app") return null;
  const scope: NarrowScope = { type };
  for (const key of ["wsKey", "wsPath", "wsLabel", "title"] as const) {
    if (typeof o[key] === "string") scope[key] = o[key] as string;
  }
  if (typeof o["sessionId"] === "string" && o["sessionId"]) scope.sessionId = o["sessionId"];
  if (typeof o["pendingTabId"] === "string" && o["pendingTabId"]) scope.pendingTabId = o["pendingTabId"];
  if (typeof o["appId"] === "string" && o["appId"]) scope.appId = o["appId"];
  if (scope.type === "app" && !scope.appId) return null;
  if (scope.type === "workspace" && !scope.wsKey && !scope.wsPath) return null;
  if (scope.type === "session" && !scope.sessionId && !scope.pendingTabId) return null;
  return scope;
}

/** 结构校验：非法条目跳过；全部非法/版本不符 → null。 */
export function parseNarrowSnapshot(v: unknown): NarrowSnapshot | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o["version"] !== 1) return null;
  const rawTabs = o["tabs"];
  if (!Array.isArray(rawTabs)) return null;
  const tabs: NarrowSnapshotTab[] = [];
  const seen = new Set<string>();
  for (const raw of rawTabs) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isKind(r["kind"])) continue;
    const scope = parseScope(r["scope"]);
    if (!scope) continue;
    const key = narrowScopeKey(r["kind"], scope);
    if (seen.has(key)) continue;
    seen.add(key);
    tabs.push({ kind: r["kind"], scope });
  }
  if (tabs.length === 0) return null;
  const activeRaw = o["active"];
  const active = typeof activeRaw === "number" && Number.isInteger(activeRaw) && activeRaw >= 0 && activeRaw < tabs.length
    ? activeRaw
    : tabs.length - 1;
  return { version: 1, tabs, active };
}
