/**
 * 标签目录：中标签 / 窄标签的种类、单实例/多实例策略、归属规则都只写在这里。
 *
 * 打开一个标签前先问目录：
 *   - 中标签：openMode = "multi"（可多开，同名自动加序号）或 "single"（全局唯一，激活已有）
 *   - 窄标签：scope = "workspace" | "session" | "app"，按 kind + 归属去重
 * 以后要改单实例/多实例策略，只改本文件的表，不碰调用点。
 */

/** 主区中标签种类。会话（含空白新会话）是默认种类。 */
export type MediumTabKind =
  | "session"
  | "terminal"
  | "page"
  | "app"
  | "marketplace"
  | "observatory"
  | "kb"
  | "automation";

/** 右侧窄标签列的种类。 */
export type NarrowTabKind =
  | "files"
  | "changes"
  | "git"
  | "search"
  | "permissions"
  | "callhierarchy"
  | "app";

export type MediumOpenMode = "multi" | "single";
export type NarrowScopeType = "workspace" | "session" | "app";

export interface MediumKindSpec {
  /** multi = 每次打开新增一张（同名加序号）；single = 全局唯一，激活已有 */
  openMode: MediumOpenMode;
  /** 固定展示名（终端/页面/应用用标签自身的 title；一级视图用这个） */
  label?: string;
}

export interface NarrowKindSpec {
  label: string;
  scope: NarrowScopeType;
}

/** 非会话中标签的打开策略表。会话标签由会话打开规则（预览/全局唯一）单独管理。 */
export const MEDIUM_KIND_SPECS: Record<Exclude<MediumTabKind, "session">, MediumKindSpec> = {
  terminal: { openMode: "multi" },
  page: { openMode: "multi" },
  app: { openMode: "multi" },
  marketplace: { openMode: "single", label: "Aide 市场" },
  observatory: { openMode: "single", label: "记忆观测台" },
  kb: { openMode: "single", label: "资料库" },
  automation: { openMode: "single", label: "自动化" },
};

/** 窄标签种类表：归属类型决定去重 key 与「从哪打开」。 */
export const NARROW_KIND_SPECS: Record<NarrowTabKind, NarrowKindSpec> = {
  files: { label: "文件树", scope: "workspace" },
  changes: { label: "变更", scope: "session" },
  git: { label: "Git", scope: "workspace" },
  search: { label: "搜索", scope: "workspace" },
  permissions: { label: "权限", scope: "workspace" },
  callhierarchy: { label: "调用层级", scope: "workspace" },
  app: { label: "应用", scope: "app" },
};

/** 标签种类缺省值（旧快照/旧测试没有 kind 字段时按会话解释）。 */
export function mediumKindOf(tab: { kind?: MediumTabKind }): MediumTabKind {
  return tab.kind ?? "session";
}

export const MEDIUM_VIEW_KINDS = ["marketplace", "observatory", "kb", "automation"] as const;
export type MediumViewKind = (typeof MEDIUM_VIEW_KINDS)[number];

export function isMediumViewKind(kind: string): kind is MediumViewKind {
  return (MEDIUM_VIEW_KINDS as readonly string[]).includes(kind);
}

/** 窄标签的一个归属：决定「看谁的哪份数据」，落盘时随标签保存。 */
export interface NarrowScope {
  type: NarrowScopeType;
  /** 工作区级 / 带工作区上下文的应用 */
  wsKey?: string;
  wsPath?: string;
  wsLabel?: string;
  /** 会话级（变更）：已开始的会话 id */
  sessionId?: string | null;
  /** 会话级（变更）：还没开始的空白新会话标签 id */
  pendingTabId?: string | null;
  /** 应用级 */
  appId?: string;
  /** 标题快照（会话名 / 应用名），实时标题另有权威来源时以其为准 */
  title?: string;
}

export function workspaceScopeKey(scope: NarrowScope): string {
  return scope.wsKey || scope.wsPath || "";
}

/** 窄标签去重 key = kind + 归属。 */
export function narrowScopeKey(kind: NarrowTabKind, scope: NarrowScope): string {
  const spec = NARROW_KIND_SPECS[kind];
  if (spec.scope === "app") return `app:${scope.appId ?? ""}`;
  if (spec.scope === "session") {
    if (scope.sessionId) return `session:${scope.sessionId}`;
    return `pending:${scope.pendingTabId ?? ""}`;
  }
  return `ws:${workspaceScopeKey(scope)}`;
}
