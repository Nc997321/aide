<script setup lang="ts">
import { ref, computed, onMounted, watch } from "vue";
import { timeAgo } from "../utils/time";
import { useContextMenu } from "../composables/useContextMenu";
import { useSessionState } from "../composables/useSessionState";
import { sessionContinuations } from "@aide/sdk/composables/useSessionContinuations";
import { UPDATE_PENDING_STORAGE_KEY, useUpdate } from "../composables/useUpdate";
import { useRecent } from "../composables/useRecent";
import { useNarrowTabs } from "../composables/useNarrowTabs";
import { useSessionNames } from "../composables/useSessionNames";
import { seedFromSessions } from "../composables/useSubsessions";
import { useSidebarNesting } from "../composables/useSidebarNesting";
import { useSessionWorkspaces } from "../composables/useSessionWorkspaces";
import { sessionMenuItems, sessionSectionMenuItems, workspaceMenuItems } from "../menus/contextMenus";
import { useWorkspaces } from "../composables/useWorkspaces";
import { useTabOpeners } from "../composables/useTabOpeners";
import { useApps } from "../composables/useApps";
import type { WorkspaceRef } from "../composables/usePaneLayout";
import { useSettings } from "../composables/useSettings";
import { useWorkspaceTrust } from "../composables/useWorkspaceTrust";
import { api, openExternal } from "../api";
import { hostApi, parseRemotePath } from "@aide/sdk";
import AToast from "../ui/AToast.vue";
import AppLogo from "./AppLogo.vue";
import AutomationSidebarSection from "./automation/AutomationSidebarSection.vue";
import SidebarDailySection from "./SidebarDailySection.vue";
import SidebarNavGroup from "./SidebarNavGroup.vue";
import SidebarSectionHead from "./SidebarSectionHead.vue";
import LinkConnectPopover from "./LinkConnectPopover.vue";
import { dailyWorkspaceBind, ensureDailyWorkspace, workspaceDisplayName } from "@aide/sdk/utils/dailyWorkspace";
import { useToast } from "../composables/useToast";
import type { Session, WorkspaceInfo } from "../types";
import { orderByRecency, orderWithPinned, collapseProjects } from "../utils/projectRecency";
import { vOverlayLayer } from "../directives/overlayLayer";

const props = defineProps<{
  activeSessionId: string;
  /** 钉子固定状态（App.vue 持久化到 settings.leftSidebarPinned）：
   *  false = 悬浮自动隐藏模式（侧栏此刻是 overlay），true = 常驻 dock。 */
  pinned?: boolean;
}>();

const emit = defineEmits<{
  "session-changed": [id: string];
  /** ws 缺省 = 用活动工作区；给了 = 在该工作区新建（不改活动工作区） */
  "new-session": [name: string, ws?: { wsKey: string; wsPath: string }];
  "workspace-changed": [path: string];
  /** 项目分区 ⋯「新建项目」：请 App 打开登记目录弹窗（确认后回调 openWorkspaceFolder）。 */
  "new-project": [];
  "remove-workspace": [ws: WorkspaceInfo];
  "open-settings": [];
  "toggle-pin": [];
  /** 品牌行放大镜：请 App 打开全局搜索浮层（与快捷键同一个入口） */
  "open-search": [];
}>();

const { workspaces, activeKey: wsActiveKey, refresh: refreshWorkspaces, openFolder, removeWorkspace: removeWs } = useWorkspaces();
const openers = useTabOpeners();
const { apps } = useApps();
/** 内置「项目任务」应用（id = tasks）：禁用 / 出错时项目菜单里不给入口。 */
const tasksAvailable = computed(() => apps.value.some((a) => a.id === "tasks" && a.enabled && !a.error));
const { untrustedPaths, isTrusted, refreshFor: refreshTrust, trust, shouldPrompt, markPrompted } = useWorkspaceTrust();
const { settings, update: updateSettings } = useSettings();
const sessionsByWorkspace = ref<Record<string, Session[]>>({});
const activeWorkspace = ref("");
const expandedWorkspaces = ref(new Set<string>());
const searchQuery = ref("");
// 加载态按层级隔离：workspacesLoading 只覆盖启动时的工作区清单（全局占位仅此一处）；
// sessionsLoading 按工作区 key 各自标记——点哪个工作区只有哪个的展开区显示骨架，
// 不再全局「加载中...」连坐隐藏整表（旧写法点大会话量的工作区时全侧栏空白）。
const workspacesLoading = ref(true);
const sessionsLoading = ref(new Set<string>());
/** 品牌区版本号（onMounted 里 getVersion 拉取，与更新检查共用一次调用）。 */
const appVersion = ref("");
/** 「会话」分区折叠态（与自动化分区平级，VS Code 资源管理器语义）。
 *  注意与下方 sessionsCollapsed(wsKey)（「另外 N 个」分页折叠）是两回事。 */
const sessionsSectionCollapsed = ref(false);
/** 全工作区会话总数（会话分区头的计数徽标）。 */
// 「项目」分区的计数：日常会话也住 sessionsByWorkspace（见 loadDailySessions 说明），
// 但它们不属于这个分区，别数进来。
const totalSessionCount = computed(() =>
  Object.entries(sessionsByWorkspace.value)
    .filter(([key]) => key !== dailyKey.value)
    .reduce((n, [, list]) => n + list.length, 0),
);

// ── 工作区信任提示（Variant A 居中模态）── trustPrompt 非 null 时显示。
// 不信任工作区首次激活时弹一次（maybePromptTrust），「暂不」后本会话不再弹；
// 工作区行 ⋯ 菜单的「信任此工作区」项可重开（openTrustPrompt = 回收路径）。
const trustPrompt = ref<{ path: string; name: string } | null>(null);

/** 检查信任态：不信任且本会话未弹过 → 弹模态。幂等（markPrompted 去重）。 */
async function maybePromptTrust(ws: WorkspaceInfo): Promise<void> {
  if (ws.missing || !ws.name) return;
  if (!shouldPrompt(ws.name)) return;
  markPrompted(ws.name); // 先标记，避免并发激活重复弹
  const trusted = await isTrusted(ws.name);
  if (!trusted) trustPrompt.value = { path: ws.name, name: workspaceLabel(ws) };
}

function openTrustPrompt(ws: WorkspaceInfo): void {
  if (ws.missing || !ws.name) return;
  trustPrompt.value = { path: ws.name, name: workspaceLabel(ws) };
}

function closeTrustPrompt(): void {
  trustPrompt.value = null;
}

/** 信任此工作区：持久化 + 自动写入安全命令白名单 + 刷新徽标。 */
async function confirmTrust(): Promise<void> {
  const p = trustPrompt.value;
  if (!p) return;
  trustPrompt.value = null;
  const { ok, added } = await trust(p.path);
  if (ok) {
    void refreshTrust(workspaces.value.map((w) => w.name).filter(Boolean));
    if (added > 0) {
      showToast(`已信任工作区，已添加 ${added} 条安全命令白名单`, "success");
    }
  }
}

/** 暂不信任：本会话不再弹（徽标仍在，可点击重开）。 */
function declineTrust(): void {
  const p = trustPrompt.value;
  if (p) markPrompted(p.path);
  trustPrompt.value = null;
}

// Current active workspace's sessions (backward compat for external callers)
const sessions = computed(() => sessionsByWorkspace.value[activeWorkspace.value] ?? []);

function workspaceLabel(ws: WorkspaceInfo): string {
  if (ws.missing) {
    // Strip drive prefix (e.g. "C--") and show the rest as a best-effort label
    return ws.key.replace(/^[A-Za-z]--/, "");
  }
  const parts = ws.name.replace(/[/\\]+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || ws.name;
}

/** 远程工作区（WSL / SSH）的机器标签；本机工作区 → null。 */
function remoteOf(ws: WorkspaceInfo) {
  return ws.missing ? null : parseRemotePath(ws.name);
}

const filteredWorkspaces = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return workspaces.value;
  return workspaces.value.filter(
    (ws) => workspaceLabel(ws).toLowerCase().includes(q) || ws.name.toLowerCase().includes(q),
  );
});

// ── 项目折叠（2026-10-17）：项目按最近会话活动倒序，只露前 N 个（同「最近访问保留条数」），
// 其余收进「另外 N 个」；搜索时全部命中都露出；当前项目永远露出。
// 活动时间 = Host 给的 lastActive（转录最大 mtime）与本窗口里观察到的发送（会话转入 running）取大，
// 所以在某个项目里发消息，它立刻浮到最上面，不用等下次刷新列表。
const wsTouched = ref<Record<string, number>>({});
const showAllProjects = ref(false);

function wsActivity(ws: WorkspaceInfo): number {
  return Math.max(ws.lastActive ?? 0, wsTouched.value[ws.key] ?? 0);
}

// ── 项目置顶（2026-12-29）：工作区 ⋯ 菜单「置顶项目 / 取消置顶」，落 settings.pinnedProjects
// （Host 侧 settings.json）。置顶项恒排最前、折叠时恒露出；列表里带图钉标记。 ──
const pinnedProjects = computed(() => new Set(settings.pinnedProjects ?? []));

function isProjectPinned(wsKey: string): boolean {
  return pinnedProjects.value.has(wsKey);
}

function toggleProjectPin(wsKey: string) {
  const cur = settings.pinnedProjects ?? [];
  const next = cur.includes(wsKey) ? cur.filter((k) => k !== wsKey) : [...cur, wsKey];
  void updateSettings({ pinnedProjects: next });
}

const projectView = computed(() => {
  const ordered = orderWithPinned(
    orderByRecency(filteredWorkspaces.value, wsActivity),
    (ws) => pinnedProjects.value.has(ws.key),
  );
  if (searchQuery.value.trim() || showAllProjects.value) return { shown: ordered, hidden: 0 };
  return collapseProjects(
    ordered,
    settings.recentLimit,
    (ws) => ws.key === activeWorkspace.value || pinnedProjects.value.has(ws.key),
  );
});

// Sessions for a specific workspace (for template use, respects search filter)
// 子会话不在顶层出现：挂在父会话行下（见 useSidebarNesting）。搜索时平铺全部命中。
function wsSessions(wsKey: string): Session[] {
  const list = sessionsByWorkspace.value[wsKey] ?? [];
  const q = searchQuery.value.trim().toLowerCase();
  if (q) return list.filter((s) => (sessionNames.names[s.id] || s.name).toLowerCase().includes(q));
  return nesting.topLevel(list);
}

const nesting = useSidebarNesting(() => props.activeSessionId ?? "");

// ── 会话折叠（VS Code 式）：每个工作区默认只露前 N 条，其余收进
// 「另外 N 个」展开行；搜索时展示全部命中，折叠只作用于默认视图。
// N 跟随设置「最近访问保留条数」（settings.recentLimit，1..50），改设置即时生效。
const showAllSessions = ref(new Set<string>());

function sessionsCollapsed(wsKey: string): boolean {
  return !searchQuery.value.trim() && !showAllSessions.value.has(wsKey);
}

function visibleSessions(wsKey: string): Session[] {
  const list = wsSessions(wsKey);
  return sessionsCollapsed(wsKey) ? list.slice(0, settings.recentLimit) : list;
}

function hiddenSessionCount(wsKey: string): number {
  return sessionsCollapsed(wsKey)
    ? Math.max(0, wsSessions(wsKey).length - settings.recentLimit)
    : 0;
}

function toggleShowAllSessions(wsKey: string) {
  if (showAllSessions.value.has(wsKey)) {
    showAllSessions.value.delete(wsKey);
  } else {
    showAllSessions.value.add(wsKey);
  }
}

async function loadWorkspaces() {
  try {
    await refreshWorkspaces();
  } finally {
    workspacesLoading.value = false;
  }
}

async function loadSessions() {
  // 先捕获再标记：await 期间用户可能又切了工作区，结果与骨架都跟着捕获的 key 走
  const wsKey = activeWorkspace.value;
  sessionsLoading.value.add(wsKey);

  try {
    const loaded = await api.listSessions();
    sessionsByWorkspace.value[wsKey] = loaded;
    sessionNames.setFromSessions(loaded);
    registerSessionWs(loaded, wsKey);
  } catch (_e) {
    sessionsByWorkspace.value[wsKey] = [];
  } finally {
    sessionsLoading.value.delete(wsKey);
  }

  const list = sessionsByWorkspace.value[wsKey] ?? [];
  if (list.length === 0) {
    newSession();
    return;
  }
  if (!props.activeSessionId) {
    emit("session-changed", list[0].id);
  }
}

// Load sessions for a specific (non-active) workspace
async function loadWsSessions(wsKey: string) {
  try {
    const loaded = await api.listSessionsForWorkspace(wsKey);
    sessionsByWorkspace.value[wsKey] = loaded;
    sessionNames.setFromSessions(loaded);
    registerSessionWs(loaded, wsKey);
  } catch (_e) {
    sessionsByWorkspace.value[wsKey] = [];
  }
}

// 任何客户端接续成功，都按 Host 事件刷新那个工作区的会话列表。
watch(() => Object.keys(sessionContinuations), (ids, before) => {
  for (const id of ids) if (!before.includes(id)) void loadWsSessions(sessionContinuations[id].wsKey);
});

// ── 日常分区（与「项目」「自动化」平级的第三个根分区）──────────────────────────
/** 日常归属 key；装载前为空串（分区显示空态）。它不在 workspaces 列表里（SDK 已过滤），
 *  所以这里单独持有 —— 但会话**仍住同一个 sessionsByWorkspace**：这样 addSession /
 *  重命名 / 删除 / 乐观移除全都自动生效，不用维护第二套列表。 */
const dailyKey = ref("");
const dailyCollapsed = ref(false);
/** 自动化分区的折叠态（v-model 进 AutomationSidebarSection）：提到这里是为了「全部折叠/展开」一键统管三个根分区 */
const autoCollapsed = ref(false);

/** 三个根分区（日常 / 项目 / 自动化）是否全部折叠。只动分区这一层——各工作区自己的展开态原样保留，
 *  所以「全部展开」回来时看到的还是折叠前的样子。 */
const allSectionsCollapsed = computed(
  () => dailyCollapsed.value && sessionsSectionCollapsed.value && autoCollapsed.value,
);

function toggleAllSections() {
  const next = !allSectionsCollapsed.value;
  dailyCollapsed.value = next;
  sessionsSectionCollapsed.value = next;
  autoCollapsed.value = next;
}

const dailySessions = computed(() =>
  dailyKey.value ? (sessionsByWorkspace.value[dailyKey.value] ?? []) : [],
);

/** 拉日常会话：先确保归属可用（懒加载一次），再按 key 拉。失败只降级为空列表 + warn
 *  （远程端没有这条命令、或 state 异常），不阻塞侧栏其余部分渲染。 */
async function loadDailySessions() {
  if (!(await ensureDailyWorkspace())) return;
  const bind = dailyWorkspaceBind();
  if (!bind) return;
  dailyKey.value = bind.wsKey;
  try {
    const loaded = await api.listSessionsForWorkspace(bind.wsKey);
    sessionsByWorkspace.value[bind.wsKey] = loaded;
    sessionNames.setFromSessions(loaded);
    registerSessionWs(loaded, bind.wsKey);
  } catch (e) {
    console.warn("[sidebar] 日常会话列表拉取失败，日常分区暂显示为空", e);
    sessionsByWorkspace.value[bind.wsKey] = [];
  }
}

const { show } = useContextMenu();
const { toastState, showToast } = useToast();
const sessionNames = useSessionNames();
const sessionWs = useSessionWorkspaces();
const { state: sessionState, dotTone } = useSessionState();

// 会话新转入 running = 刚发了消息：给它所属的项目记一笔活动时间（项目排序用）
let runningBefore = new Set<string>();
watch(
  () => Object.keys(sessionState).filter((id) => sessionState[id] === "running"),
  (running) => {
    const now = Date.now();
    for (const id of running) {
      if (runningBefore.has(id)) continue;
      const wsKey = sessionWs.workspaceOf(id)?.wsKey;
      if (wsKey) wsTouched.value = { ...wsTouched.value, [wsKey]: now };
    }
    runningBefore = new Set(running);
  },
);

/** 把某工作区的一批会话记入归属注册表（tab 后缀标识 / sidecar cwd 依赖它），
 *  顺带回种子会话的父子关系（Session.parentId，见 useSubsessions）。 */
function registerSessionWs(list: Session[], wsKey: string) {
  seedFromSessions(list);
  const wsPath = workspaces.value.find((w) => w.key === wsKey)?.name ?? "";
  if (!wsPath) return;
  sessionWs.setMany(list, { wsKey, wsPath });
}
const {
  updateAvailable,
  latestVersion,
  downloadUrl,
  checking,
  checked,
  checkUpdate,
  phase,
  installer,
  openUpdateDialog,
} = useUpdate();
const updateLabel = computed(() => {
  if (phase.value === "downloading" || phase.value === "verifying") return "正在下载更新…";
  if (phase.value === "ready" || phase.value === "handoff") return "更新已就绪";
  if (checking.value) return "检查更新中…";
  if (updateAvailable.value) return `有可用更新 ${latestVersion.value}`;
  return checked.value ? "已是最新" : "检查更新";
});
const updateTooltip = computed(() => {
  if (phase.value === "ready") return `点击重启并安装 ${latestVersion.value}`;
  if (phase.value === "downloading" || phase.value === "verifying") return "正在下载更新";
  if (updateAvailable.value) {
    return installer.value ? `查看并安装 ${latestVersion.value}` : `点击下载 ${latestVersion.value}`;
  }
  return "点击检查更新";
});
const { setCurrentWs } = useRecent();

// 从（可能非活动的）工作区打开会话：只打开，不切换活动工作区。
// 会话自带归属（useSessionWorkspaces 注册表：发消息 cwd / tab 后缀 / 归属校验
// 都走它），后端按全局唯一 session id 定位 JSONL，均不依赖活动工作区；
// 文件树 / git / run 面板仍跟随活动工作区不动。
// 切工作区的入口只剩三处：侧栏工作区头部点击（switchWorkspace）、文件树切换器
// （switchToWorkspaceByKey）、打开目录（openWorkspaceFolder）。
// 仅预览，不记录最近会话——只有真正"启动"（Agent SDK send_message）的会话才入列，
// 记录在 App.onNewSession 完成。
function selectSessionFromWorkspace(_wsKey: string, sessionId: string) {
  emit("session-changed", sessionId);
}

/** 底栏更新入口：应用内更新可用时打开更新卡片；否则退回打开下载页 / 手动检查。 */
async function onUpdateClick() {
  if (checking.value) return;
  if (phase.value === "downloading" || phase.value === "verifying" || phase.value === "ready") {
    openUpdateDialog();
    return;
  }
  if (updateAvailable.value) {
    if (installer.value) openUpdateDialog();
    else if (downloadUrl.value) openExternal(downloadUrl.value);
    return;
  }
  const outcome = await checkUpdate(appVersion.value);
  if (outcome === "available") {
    if (installer.value) {
      openUpdateDialog();
    } else {
      showToast(`发现新版本 ${latestVersion.value}，再次点击下载`, "success");
    }
  } else if (outcome === "latest") {
    showToast("已是最新版本", "info");
  } else if (outcome === "error") {
    showToast("检查更新失败，请稍后重试", "danger");
  }
}

function switchWorkspace(ws: WorkspaceInfo) {
  // 工作区头部点击 = 纯展开/收起开关，与激活态无关（VS Code 语义）：
  // 展开/查看列表不改变活动工作区——与点会话只打开同一逻辑，工作区上下文
  // 只由文件树 path-bar 切换器（switchToWorkspaceByKey）与打开目录改变。
  // 展开非活动工作区时补加载其会话列表（未加载过才拉，避免每次展开都请求）。
  if (expandedWorkspaces.value.has(ws.key)) {
    expandedWorkspaces.value.delete(ws.key);
    return;
  }
  expandedWorkspaces.value.add(ws.key);
  if (!sessionsByWorkspace.value[ws.key]) {
    void loadWsSessions(ws.key);
  }
}

/** 真正把某个工作区设为活动：setWorkspace + 更新本地状态 + 广播 workspace-changed。
 *  唯一入口是文件树 path-bar 切换器（switchToWorkspaceByKey）。 */
async function activateWorkspace(ws: WorkspaceInfo): Promise<boolean> {
  if (ws.missing) return false;
  // 旧版登记的远程工作区（`\\wsl.localhost\…` / `\\aide-ssh.invalid\…`）：一个窗口 = 一个
  // Host，它属于那台 Host → 在那台 Host 的窗口里打开，而不是在本机窗口里逐命令转发。
  const remote = remoteOf(ws);
  if (remote) {
    try {
      await hostApi.openWindow(remote.host, remote.posix);
    } catch (e) {
      console.warn("open host window failed", e);
    }
    return false;
  }
  try {
    await api.setWorkspace(ws.key, ws.name);
  } catch (_e) {
    return false;
  }
  activeWorkspace.value = ws.key;
  wsActiveKey.value = ws.key;   // 同步共享 activeKey，供终端分组/run tab 归属等消费方感知切换
  expandedWorkspaces.value.add(ws.key);
  emit("workspace-changed", ws.name);
  await setCurrentWs(ws.key, ws.name);
  await loadSessions();
  void maybePromptTrust(ws);
  void refreshTrust(workspaces.value.map((w) => w.name).filter(Boolean));
  return true;
}

/** 供文件树 path-bar 切换器调用：按 key 激活工作区（已是活动则忽略）。 */
async function switchToWorkspaceByKey(wsKey: string) {
  if (wsKey === activeWorkspace.value) return;
  // 日常目录不在 workspaces 里（SDK 已过滤），但它可以被切成活动工作区：文件树/搜索/终端
  // 指过去，恒受信任所以不弹信任提示（用户 2026-10-10 定，改掉了「日常永不激活」）。
  const daily = dailyWorkspaceBind();
  const ws =
    daily && wsKey === daily.wsKey
      ? { key: daily.wsKey, name: daily.wsPath, missing: false }
      : workspaces.value.find((w) => w.key === wsKey);
  if (ws) await activateWorkspace(ws);
}

/** 「日常」分区 ⋯：新建之外多一项「切到日常目录」。 */
function onDailySectionMenu(e: MouseEvent) {
  // 菜单项叫「查看日常文件」：切过去之后把文件树亮出来（打开日常工作区的文件树窄标签）
  const switchTo = dailyKey.value
    ? () => {
        const key = dailyKey.value!;
        void switchToWorkspaceByKey(key);
        const bind = dailyWorkspaceBind();
        useNarrowTabs().openNarrow("files", {
          type: "workspace",
          wsKey: key,
          wsPath: bind?.wsPath ?? key,
          wsLabel: bind?.wsPath ? workspaceDisplayName(bind.wsPath) : undefined,
        });
      }
    : undefined;
  show(e.clientX, e.clientY, sessionSectionMenuItems(newSession, switchTo));
}

/** 「新建项目」确认后调用：登记目录为工作区 → 激活 → 广播 workspace-changed。
 *  由 App.vue 经 defineExpose 触发。 */
async function openWorkspaceFolder(path: string): Promise<boolean> {
  let info: WorkspaceInfo;
  try {
    info = await openFolder(path);
  } catch (e) {
    throw e;
  }
  activeWorkspace.value = info.key;
  expandedWorkspaces.value.add(info.key);
  emit("workspace-changed", info.name);
  await setCurrentWs(info.key, info.name);
  await loadSessions();
  void maybePromptTrust(info);
  void refreshTrust(workspaces.value.map((w) => w.name).filter(Boolean));
  return true;
}

/** 移除工作区（hide/delete）。delete 前检查该工作区是否有 running 会话。 */
async function removeWorkspaceByKey(key: string, mode: "hide" | "delete"): Promise<boolean> {
  if (mode === "delete") {
    // 阻止删除有正在运行会话的工作区
    const list = sessionsByWorkspace.value[key] ?? [];
    if (list.some(s => sessionState[s.id] === "running")) {
      return false;
    }
  }
  const wasActive = key === activeWorkspace.value;
  await removeWs(key, mode);
  // 从本地 UI 状态清理
  expandedWorkspaces.value.delete(key);
  delete sessionsByWorkspace.value[key];
  if (wasActive) {
    activeWorkspace.value = "";
    // 回落空态：清当前会话预览
    emit("session-changed", "");
  }
  return true;
}

async function renameSession(wsKey: string, id: string, name: string) {
  try {
    await api.renameSession(id, name);
    // Update in-memory list directly — avoids a full reload that would
    // clobber any optimistic state not yet persisted on disk.
    const list = sessionsByWorkspace.value[wsKey] ?? [];
    const idx = list.findIndex(s => s.id === id);
    if (idx !== -1) {
      list.splice(idx, 1, { ...list[idx], name });
      sessionsByWorkspace.value[wsKey] = [...list];
    } else {
      await loadWsSessions(wsKey);
    }
    sessionNames.setName(id, name);
  } catch (e) {
    // 乐观更新失败 → UI 与磁盘脱节：报错 + 重新拉取该工作区真实列表恢复
    console.error("[SidebarLeft] rename failed:", e);
    showToast("重命名失败，列表已恢复", "danger");
    await loadWsSessions(wsKey);
  }
}

/** 本地移除会话卡片（乐观删除）：不动滚动、不整表重载，离场动画由 TransitionGroup 播。 */
function removeSessionLocally(wsKey: string, id: string) {
  const list = sessionsByWorkspace.value[wsKey] ?? [];
  const idx = list.findIndex(s => s.id === id);
  if (idx === -1) return;
  list.splice(idx, 1);
  sessionsByWorkspace.value[wsKey] = [...list];
  // 删空活动工作区时维持 loadSessions 的原行为：自动开一个空白会话
  if (wsKey === activeWorkspace.value && list.length === 0) newSession();
}

/** 乐观删除失败回滚：重新拉取该工作区的真实列表 + toast 报错。 */
function onSessionDeleteFailed(wsKey: string) {
  loadWsSessions(wsKey);
  showToast("删除会话失败，列表已恢复", "danger");
}

/**
 * 离场收拢起点校准：CSS 无法预知真实卡片高度。在 leave 钩子（先于 leave-active
 * 类生效）把真实高度写进 CSS 变量，让 max-height 从精确值收拢到 0——若从固定
 * 上界（如 100px）起播，前段数值大于真实高度时视觉空跑、收拢被压进末段，
 * 收尾会有顿挫感。
 */
function onSessionAnimLeave(el: Element) {
  (el as HTMLElement).style.setProperty("--session-leave-h", `${(el as HTMLElement).offsetHeight}px`);
}

function onSessionContextMenu(e: MouseEvent, wsKey: string, id: string) {
  e.preventDefault();
  // 混合 tab 布局：任何工作区的会话都可以直接开 tab/分屏（cwd 跟会话走）
  show(
    e.clientX,
    e.clientY,
    sessionMenuItems(id, {
      onRenamed: (name: string) => renameSession(wsKey, id, name),
      onOptimisticRemove: () => removeSessionLocally(wsKey, id),
      onDeleteFailed: () => onSessionDeleteFailed(wsKey),
      onExported: (path) => showToast(`已导出到 ${path}`, "success"),
    }),
  );
}

/** 「项目」分区 ⋯：新建项目（原标题栏「打开目录」）+ 新建会话入口。 */
function onSessionSectionMenu(e: MouseEvent) {
  show(e.clientX, e.clientY, sessionSectionMenuItems(newSession, undefined, () => emit("new-project")));
}

/** 日常会话行右键：与工作区里的会话行同一份菜单，归属 key 换成日常的。 */
function onDailySessionContextMenu(payload: { event: MouseEvent; sid: string }) {
  onSessionContextMenu(payload.event, dailyKey.value, payload.sid);
}

function onWorkspaceContextMenu(e: MouseEvent, ws: WorkspaceInfo) {
  e.preventDefault();
  e.stopPropagation();
  const remote = remoteOf(ws);
  // 远程登记的工作区属于另一台 Host 的窗口：本机窗口里不在它下面开会话 / 开标签 / 开终端 / 开应用
  const local = !ws.missing && !remote;
  const wsRef: WorkspaceRef = { wsKey: ws.key, wsPath: ws.name, label: workspaceLabel(ws) };
  show(
    e.clientX,
    e.clientY,
    workspaceMenuItems(ws, {
      onRemove: () => emit("remove-workspace", ws),
      // 不受信任工作区：行内不再放「不受信任」文字徽标，信任入口收进此菜单
      onTrust: !ws.missing && untrustedPaths.value.has(ws.name) ? () => openTrustPrompt(ws) : undefined,
      onNewSession: remote ? undefined : () => newSessionIn(ws),
      onOpenNarrow: local ? (kind) => openWorkspaceNarrow(kind, ws) : undefined,
      onOpenTerminal: local ? () => openers.openTerminalForWorkspace(wsRef) : undefined,
      onOpenProjectTasks: local && tasksAvailable.value ? () => openers.openApp("tasks", { ws: wsRef }) : undefined,
      onTogglePin: () => toggleProjectPin(ws.key),
      pinned: isProjectPinned(ws.key),
    }),
  );
}

/** 工作区 ⋯ 菜单「打开文件树 / 打开 Git」：不经会话，直接打开该工作区的窄标签。 */
function openWorkspaceNarrow(kind: "files" | "git", ws: WorkspaceInfo) {
  useNarrowTabs().openNarrow(kind, {
    type: "workspace",
    wsKey: ws.key,
    wsPath: ws.name,
    wsLabel: workspaceLabel(ws),
  });
}

function newSession() {
  const name = `新会话 ${new Date().toLocaleTimeString()}`;
  emit("new-session", name);
}

/** 工作区 ⋯ 菜单「新增会话」：归属显式绑到被点的工作区，而不是落到发送时的活动工作区
 *  （「跑错项目」的来源）。 */
function newSessionIn(ws: WorkspaceInfo) {
  const name = `新会话 ${new Date().toLocaleTimeString()}`;
  emit("new-session", name, { wsKey: ws.key, wsPath: ws.name });
}

onMounted(async () => {
  await loadWorkspaces();
  // Find active workspace: match by encoded key derived from get_project_info
  try {
    const info = await api.getProjectInfo();
    let activeWs: WorkspaceInfo | null = null;
    // 上次把活动工作区切到了日常目录：它不在 workspaces 里，单独认（否则共享 activeKey 为空，
    // 首个终端被归到空 key）。恒受信任，不走 maybePromptTrust。
    const daily = (await ensureDailyWorkspace()) ? dailyWorkspaceBind() : null;
    if (daily && info.root === daily.wsPath) {
      activeWorkspace.value = daily.wsKey;
      wsActiveKey.value = daily.wsKey;
      await setCurrentWs(daily.wsKey, daily.wsPath);
    }
    for (const ws of workspaces.value) {
      if (ws.name === info.root) {
        activeWorkspace.value = ws.key;
        wsActiveKey.value = ws.key;   // 同步共享 activeKey：启动时若只设本地 ref，
        // 首个终端会被归到空 key（activeWorkspaceKey 仍为 null → :workspace-key="''"），
        // 之后首次侧栏切换才真正设 activeKey，把那个终端遗弃成孤儿——切回去就"没了"。
        expandedWorkspaces.value.add(ws.key);
        await setCurrentWs(ws.key, ws.name);
        activeWs = ws;
        break;
      }
    }
    if (activeWs) void maybePromptTrust(activeWs);
  } catch (_) { /* ignore */ }
  await loadDailySessions();
  await loadSessions();
  void refreshTrust(workspaces.value.map((w) => w.name).filter(Boolean));

  try {
    appVersion.value = await api.appVersion();
    try {
      // 上次是应用内更新重启的：版本号对上了就补一条「已更新到 vX」提示
      const pending = localStorage.getItem(UPDATE_PENDING_STORAGE_KEY);
      if (pending) {
        localStorage.removeItem(UPDATE_PENDING_STORAGE_KEY);
        if (pending.replace(/^v/i, "") === appVersion.value) {
          showToast(`已更新到 v${appVersion.value}`, "success", 3600);
        }
      }
    } catch (_) { /* localStorage 不可用不影响更新 */ }
    void checkUpdate(appVersion.value); // 启动静默检查，失败不打扰
  } catch (_) { /* non-critical */ }
});

/**
 * Add a newly-created session to the top of its own workspace list.
 * Called by App.vue's onSessionCreated once the SDK has confirmed a real
 * session id (see CLAUDE.md「会话 ID 生命周期」) — sessions never appear here
 * before that, so there's no draft id to swap out later.
 * 归属读注册表（首发时 seed 的创建时绑定快照）：session_init 在途期间用户
 * 可能已切走工作区，不能用回调时刻的 activeWorkspace。
 */
function addSession(session: Session) {
  const wsKey = sessionWs.workspaceOf(session.id)?.wsKey ?? activeWorkspace.value;
  const list = sessionsByWorkspace.value[wsKey] ?? [];
  if (!list.some(s => s.id === session.id)) {
    list.unshift(session);
    sessionsByWorkspace.value[wsKey] = [...list];
  }
  sessionNames.setName(session.id, session.name);
  registerSessionWs([session], wsKey);
}

defineExpose({ newSession, loadSessions, addSession, selectSessionFromWorkspace, switchToWorkspaceByKey, sessionsByWorkspace, openWorkspaceFolder, removeWorkspaceByKey });
</script>

<template>
  <div class="sidebar-left">
    <!-- 品牌区（WorkBuddy 式：logo + 名称 + 版本号，固定不随列表滚动） -->
    <div class="brand">
      <AppLogo :size="34" />
      <div>
        <div class="brand-name">Aide</div>
        <div class="brand-ver">{{ appVersion ? `v${appVersion}` : "" }}</div>
      </div>
      <!-- 侧栏级操作：作用于整个侧栏而非某一分区，所以放品牌行右侧 -->
      <div class="brand-actions">
        <button
          class="status-bar-btn search"
          v-tooltip="`搜索 (${settings.keybindings?.searchOpen || 'Ctrl+P'})`"
          @click="emit('open-search')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
        </button>
        <button
          class="status-bar-btn collapse-all"
          v-tooltip="allSectionsCollapsed ? '全部展开' : '全部折叠'"
          @click="toggleAllSections"
        >
          <!-- 全部折叠态显示「展开」字形（上下箭头外指），否则显示「折叠」字形（箭头内聚） -->
          <svg v-if="allSectionsCollapsed" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m7 15 5 5 5-5"/>
            <path d="m7 9 5-5 5 5"/>
          </svg>
          <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m7 20 5-5 5 5"/>
            <path d="m7 4 5 5 5-5"/>
          </svg>
        </button>
        <button
          class="status-bar-btn pin"
          :class="{ pinned: props.pinned }"
          v-tooltip="props.pinned ? '取消固定（恢复自动隐藏）' : '固定侧栏'"
          @click="emit('toggle-pin')"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 17v5"/>
            <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/>
          </svg>
        </button>
      </div>
    </div>

    <!-- 顶部导航组（品牌区之下、分区树之上，WorkBuddy 式）：「新增会话」+ 三个
         无子树功能入口；插件/观测台/知识库原先钉在侧栏底部，收进这里与分区树
         同区滚动，底部不再另起一条导航带。 -->
    <SidebarNavGroup @new-session="newSession" />

    <!-- 导航区 ↔ 分区树 的分界（见 .nav-sep 注释） -->
    <div class="nav-sep" aria-hidden="true" />

    <!-- 分区树：日常（第一个根分区）+ 工作区树「项目」+ 自动化。三个根分区同区滚动。
         session-style-* 挂会话列表样式皮肤（card/row，设置「主题样式」tab 切换） -->
    <div class="session-list" :class="`session-style-${settings.sessionListStyle ?? 'card'}`">
      <!-- 日常分区：分区树的第一个根分区，**独立一档**（用户 2026-09-21 定）。上边界是
           导航区那条分界线，下边界是紧随其后的 .sec-sep —— 中间只夹着日常，自成一段。
           会话直接挂它下面，没有工作区那一层。 -->
      <SidebarDailySection
        :sessions="dailySessions"
        :active-session-id="props.activeSessionId"
        :collapsed="dailyCollapsed"
        :limit="settings.recentLimit"
        @toggle="dailyCollapsed = !dailyCollapsed"
        @menu="onDailySectionMenu"
        @select="(sid: string) => emit('session-changed', sid)"
        @contextmenu="onDailySessionContextMenu"
      />
      <!-- 日常 ↔ 项目 的分界：与导航区那条（.nav-sep）同一语言——两端化开的 1px 渐隐线 -->
      <div class="sec-sep" aria-hidden="true" />

      <SidebarSectionHead
        label="项目"
        :count="totalSessionCount || undefined"
        :expanded="!sessionsSectionCollapsed"
        @toggle="sessionsSectionCollapsed = !sessionsSectionCollapsed"
        @menu="onSessionSectionMenu"
      >
        <template #icon>
          <svg viewBox="0 0 24 24" fill="none"><path d="M21 15C21 15.53 20.79 16.04 20.41 16.41C20.04 16.79 19.53 17 19 17H7L3 21V5C3 4.47 3.21 3.96 3.59 3.59C3.96 3.21 4.47 3 5 3H19C19.53 3 20.04 3.21 20.41 3.59C20.79 3.96 21 4.47 21 5V15Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </template>
      </SidebarSectionHead>

      <template v-if="!sessionsSectionCollapsed">
      <!-- 子树容器：沿分区头 chevron 中轴右移 + 1px 引导线（v3.1 层级修正方案A），
           让「会话 > 工作区 > 会话行」的父子关系在视觉上成立 -->
      <div class="sec-subtree">
      <div v-if="workspacesLoading" class="session-empty muted">加载中...</div>

      <template v-else v-for="ws in projectView.shown" :key="ws.key">
        <!-- Workspace row -->
        <div
          class="workspace-item"
          :class="{
            expanded: expandedWorkspaces.has(ws.key),
            missing: ws.missing,
          }"
          v-tooltip="ws.missing ? `路径不存在，目录可能已被移动或删除：${ws.key}` : ''"
          @click="ws.missing ? undefined : switchWorkspace(ws)"
          @contextmenu="onWorkspaceContextMenu($event, ws)"
        >
          <svg v-if="!ws.missing" class="ws-chevron" :class="{ expanded: expandedWorkspaces.has(ws.key) }" width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M4.5 2.5L8 6L4.5 9.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <svg v-if="ws.missing" class="ws-warn-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
          <!-- 不受信任工作区：碎盾图标替代层叠图标（恒警示色），信任入口收进行尾 ⋯ 菜单 -->
          <svg v-if="!ws.missing && untrustedPaths.has(ws.name)" class="ws-icon ws-shield-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"
            v-tooltip="'工作区不受信任，⋯ 菜单可信任'">
            <path d="M12 3L19 5.8V11c0 4.2-2.8 7.1-7 8.5C7.8 18.1 5 15.2 5 11V5.8L12 3Z"/>
            <path d="M12 6.8L10.5 9.6L13.2 11.5L11.2 14.6"/>
          </svg>
          <svg v-else-if="!ws.missing" class="ws-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3L21.5 7.8L12 12.6L2.5 7.8L12 3Z"/>
            <path d="M2.5 12.3L12 17.1L21.5 12.3"/>
            <path d="M2.5 16.8L12 21.6L21.5 16.8"/>
          </svg>
          <span class="ws-name" v-tooltip="ws.missing ? '' : workspaceLabel(ws)">{{ workspaceLabel(ws) }}</span>
          <svg
            v-if="isProjectPinned(ws.key)"
            class="ws-pin"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
            stroke-linejoin="round"
            v-tooltip="'已置顶'"
          >
            <path d="M5.6 2.5h4.8l-.5 3.1 1.6 1.6v1.1H4.5V7.2l1.6-1.6z"/>
            <path d="M8 8.3v5.2"/>
          </svg>
          <span v-if="remoteOf(ws)" class="ws-remote" v-tooltip="`${remoteOf(ws)!.label}  ${remoteOf(ws)!.posix}`">{{ remoteOf(ws)!.label }}</span>
          <!-- 右槽位：计数 ⇄ ⋯（hover 互换）；⋯ 与右键同一份 workspaceMenuItems -->
          <span class="ws-slot" @click.stop>
            <span v-if="!ws.missing && (sessionsByWorkspace[ws.key] ?? []).length > 0" class="ws-count">{{ (sessionsByWorkspace[ws.key] ?? []).length }}</span>
            <button class="row-dots" v-tooltip="'更多操作'" @click="onWorkspaceContextMenu($event, ws)">
              <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
            </button>
          </span>
        </div>

        <!-- Sessions (for any expanded workspace) -->
        <template v-if="expandedWorkspaces.has(ws.key)">
          <!-- 会话加载按工作区隔离：骨架只占本工作区展开区，其余工作区原地不动 -->
          <div v-if="sessionsLoading.has(ws.key)" class="session-skel-list">
            <div v-for="i in 2" :key="i" class="session-skel-card">
              <div class="session-skel-line session-skel-title"></div>
            </div>
          </div>
          <div
            v-else-if="wsSessions(ws.key).length === 0"
            class="session-empty muted"
          >
            暂无会话
          </div>
          <template v-else>
            <TransitionGroup name="session-anim" tag="div" class="session-anim-group" @leave="onSessionAnimLeave">
              <!-- 会话条目：状态点已移除，状态（颜色/脉动逻辑）整体搬到左缘流光——
                   绿=running / 蓝=waiting（回复完成待输入）/ 黄=attention（权限等待）/
                   红=warning / 橙=stalled，dead 无流光；右槽位 时间⇄⋯ 与右键同一份菜单 -->
              <div
                v-for="s in nesting.rows(visibleSessions(ws.key), !!searchQuery.trim())"
                :key="s.id"
                class="session-row"
                :class="[{ on: props.activeSessionId === s.id, 'session-row--child': s.child }, 'status-glow', `tone-${s.child ? dotTone(s.id) : nesting.rowTone(s.id)}`]"
                @click="selectSessionFromWorkspace(ws.key, s.id)"
                @contextmenu.prevent="onSessionContextMenu($event, ws.key, s.id)"
              >
                <div class="session-row-r1">
                  <span class="session-name">{{ sessionNames.names[s.id] || s.name }}</span>
                  <button
                    v-if="!s.child && nesting.childBadge(s.id)"
                    type="button"
                    class="session-kids"
                    :aria-expanded="nesting.isExpanded(s.id)"
                    v-tooltip="nesting.isExpanded(s.id) ? '收起子会话（在跑 / 总数）' : '展开子会话（在跑 / 总数）'"
                    @click.stop="nesting.toggle(s.id)"
                  >{{ nesting.childBadge(s.id) }}</button>
                  <span class="session-slot" @click.stop>
                    <span v-if="!s.child" class="session-time">{{ timeAgo(s.timestamp) }}</span>
                    <button class="row-dots" v-tooltip="'更多操作'" @click="onSessionContextMenu($event, ws.key, s.id)">
                      <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
                    </button>
                  </span>
                </div>
              </div>
            </TransitionGroup>
            <div
              v-if="hiddenSessionCount(ws.key) > 0"
              class="session-more"
              @click="toggleShowAllSessions(ws.key)"
            >
              另外 {{ hiddenSessionCount(ws.key) }} 个
            </div>
            <div
              v-else-if="showAllSessions.has(ws.key) && wsSessions(ws.key).length > settings.recentLimit"
              class="session-more"
              @click="toggleShowAllSessions(ws.key)"
            >
              收起
            </div>
          </template>
        </template>
      </template>
      <!-- 项目折叠：只露最近活动的前 N 个（同「最近访问保留条数」） -->
      <div
        v-if="!workspacesLoading && projectView.hidden > 0"
        class="session-more project-more"
        @click="showAllProjects = true"
      >
        另外 {{ projectView.hidden }} 个项目
      </div>
      <div
        v-else-if="!workspacesLoading && showAllProjects && !searchQuery.trim() && filteredWorkspaces.length > settings.recentLimit"
        class="session-more project-more"
        @click="showAllProjects = false"
      >
        收起项目
      </div>
      </div>
      </template>

      <!-- 自动化分区：分区树的第三个根分区（日常、工作区树之下，同区滚动），
           选中任务由 App.vue 把主区切成 AutomationMain（PaneLayout v-show 保活） -->
      <AutomationSidebarSection v-model:collapsed="autoCollapsed" />

    </div>

    <!-- Status bar: 左侧更新入口 + 右侧 actions（供应商切换已搬到标题栏 ProviderSwitcher；pin 已挪到品牌行右侧） -->
    <div class="status-bar">
      <button
        class="update-status"
        :class="{ available: updateAvailable, checking }"
        :disabled="checking"
        v-tooltip="updateTooltip"
        @click="onUpdateClick"
      >
        <svg class="update-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="7 10 12 15 17 10"/>
          <line x1="12" y1="15" x2="12" y2="3"/>
        </svg>
        <span>{{ updateLabel }}</span>
      </button>
      <div class="status-bar-actions">
<LinkConnectPopover @open-settings="emit('open-settings')" />
        <button class="status-bar-btn" v-tooltip="'设置'" @click="emit('open-settings')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
        </button>
      </div>
    </div>

    <AToast :state="toastState" />

    <Teleport to="body">
      <div v-if="trustPrompt" class="trust-overlay" v-overlay-layer @click.self="closeTrustPrompt">
        <div class="trust-modal" role="dialog" aria-modal="true" @click.stop>
          <div class="trust-shield">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          </div>
          <h3 class="trust-title">是否信任此工作区？</h3>
          <p class="trust-path">{{ trustPrompt.path }}</p>
          <p class="trust-desc">不受信任的工作区将以下功能受限：</p>
          <ul class="trust-list">
            <li><span class="dot"></span>项目 <code>CLAUDE.md</code> 指令</li>
            <li><span class="dot"></span>项目 <code>.aide/claude/</code>（技能与子代理）与 <code>.mcp.json</code></li>
          </ul>
          <p class="trust-note">Claude 对话本身不受影响。</p>
          <div class="trust-actions">
            <button class="btn secondary" @click="declineTrust">暂不信任</button>
            <button class="btn primary" @click="confirmTrust">信任此工作区</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style>
/* ── 会话行的视觉（**刻意不 scoped**，2026-09-21）────────────────────────
   两棵树共用这一份：项目树（SidebarLeft 自己的模板）与「日常」树（SidebarDailySection
   —— 独立组件）。Vue 的 scoped 只把父级作用域加到子组件的**根元素**上，行内部的
   .session-name / .session-time / .row-dots 一律够不着，于是日常分区渲染成没有样式的
   裸文本（实机：空态文案贴着引导线、行没有卡片底和状态流光）。这里把「会话行 + 空态
   + 子树容器」的语言整体挪到 scoped 之外，两棵树吃同一份定义——而不是在子组件里再抄
   一遍（抄一遍就是两份皮肤/流光/动画，漂移只是时间问题）。

   前提是这些类名全仓唯一（session-* / row-dots / sec-subtree 只出现在侧栏）。新增用到
   它们的组件要意识到：这里的规则对它的元素同样生效。 */
.session-slot {
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.session-row:hover .session-time {
  opacity: 0;
}
.session-row:hover .row-dots {
  opacity: 1;
}

/* ── 分区子树（v3.1 层级修正方案A：缩进 + 引导线）──
   分区头 chevron 中轴 ≈ margin 10 + padding 12 + chevron 半宽 6.5 = 28.5px，
   引导线落在 28px 与 chevron 同轴；子级行随之右移，父子层级一眼可读。 */
.sec-subtree {
  margin-left: 28px;
  border-left: 1px solid var(--aide-border-subtle);
}

.row-dots {
  position: absolute;
  /* 垂直方向不能依赖槽位高度：无计数时槽位 0 高，inset:0 会把按钮压成
     0 高、网格轨道从槽位顶边起排，图标整体偏下半颗身位；
     横向铺满槽位 + 固定高度 + 中线变换，槽位有无内容都锁定行中线 */
  left: 0;
  right: 0;
  top: 50%;
  height: 22px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s;
}
.row-dots svg {
  width: 15px;
  height: 15px;
}
.row-dots:hover {
  background: var(--aide-surface-active);
  color: var(--aide-text-primary);
}

/* ── Session card 公共布局（两档皮肤共享：间距/圆角骨架/流光/动画）──
   皮肤差异（底色/描边/阴影/选中表达）拆到 .session-style-card / .session-style-row
   两档，由设置「主题样式 → 会话列表样式」切换；布局共享保证切换时列表不跳动。 */

.session-row {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  /* 2026-10-17 收紧：会话行原先上下 12px + 卡片投影，比项目头还高还重，层级倒挂。
     现在比项目头矮一档、左侧缩进挂在项目下 */
  padding: 7px 12px;
  margin: 2px 8px 0 16px;
  cursor: pointer;
  border: 1px solid transparent;
  overflow: hidden; /* running 流光贴左缘，收进圆角内 */
  transition: all var(--aide-ease-t);
}

/* 皮肤·卡片（默认）：未选中透明底（跟侧栏底色走，不再逐行挂卡片，减拥挤），
   悬停淡底提示可点；选中才出描边 + 135° accent 渐变卡片。悬停不做位移
   （位移会让底缘脱离光标形成振荡）。 */
.session-style-card .session-row {
  background: transparent;
  border-color: transparent;
  border-radius: var(--aide-radius-md);
}
.session-style-card .session-row:hover {
  background: var(--aide-surface-hover);
}
.session-style-card .session-row.on {
  border-color: var(--aide-control-selected-border);
  background: var(--aide-control-selected-bg);
}

/* 皮肤·行式：surface 淡底 + hover 加深 + 选中 accent-subtle 底 + 名称转 accent。
   选中不再用左侧 accent 竖条——引导线（.sec-subtree border-left）已是同位置的
   层级线语言，再叠一条竖条会形成「双线」拥挤；左缘只保留 running 绿色流光。 */
.session-style-row .session-row {
  background: var(--aide-surface-default);
  border-radius: var(--aide-radius-md);
}
.session-style-row .session-row:hover {
  background: var(--aide-surface-hover);
}
.session-style-row .session-row.on {
  background: var(--aide-control-selected-bg);
}
.session-style-row .session-row.on .session-name {
  color: var(--aide-control-selected-text);
}

/* ── 状态流光（左缘 2px 竖条）：规则已提到 global.css 的 .status-glow，
   会话行与会话 tab 共用同一套颜色/动效（原 AStatusDot 的语义一比一保留）── */

/* ── 会话行进出场 / 补位动画（TransitionGroup session-anim）──
   删除 = 乐观本地移除：行淡出+左滑+高度收拢，兄弟行平滑上移补位，
   不再整表 loadSessions（旧写法 loading 闪「加载中...」且 scrollTop 被钳回顶部）。
   新建会话插入顶部走同一条渲染路径，白得入场淡入。
   两条硬性细节：
   1) 所有属性同一时长同一缓动、同一帧到终点——时长错开会出现"先隐身的行还在收高度、
      兄弟慢爬后急停"的收尾顿挫；
   2) 选择器叠成 .session-row.session-anim-* 压过行根上的 transition。 */
.session-row.session-anim-enter-active,
.session-row.session-anim-leave-active {
  transition:
    opacity 0.24s cubic-bezier(0.4, 0, 0.2, 1),
    transform 0.24s cubic-bezier(0.4, 0, 0.2, 1),
    max-height 0.24s cubic-bezier(0.4, 0, 0.2, 1),
    margin 0.24s cubic-bezier(0.4, 0, 0.2, 1),
    padding 0.24s cubic-bezier(0.4, 0, 0.2, 1);
  overflow: hidden;
}

.session-row.session-anim-enter-from {
  opacity: 0;
  transform: translateY(-6px);
}

.session-row.session-anim-leave-active {
  /* 收拢期间保持 in-flow（脱离文档流会让兄弟补位丢失布局依据）。
     起点高度由 @leave 钩子写入 --session-leave-h（真实行高）——max-height 必须
     有有限起点（none→0 不可过渡），但不能拍固定上界：上界高于真实行高时前段
     空跑、收拢被压进末段，收尾有顿挫感。 */
  position: relative;
  max-height: var(--session-leave-h, 100px);
}

.session-row.session-anim-leave-to {
  opacity: 0;
  transform: translateX(-12px);
  max-height: 0;
  margin-top: 0;
  margin-bottom: 0;
  padding-top: 0;
  padding-bottom: 0;
}

.session-anim-move {
  transition: transform 0.24s cubic-bezier(0.4, 0, 0.2, 1);
}

.session-row-r1 {
  display: flex;
  align-items: center;
  gap: 8px;
}

.session-name {
  font-size: 13px;
  font-weight: 400;
  color: var(--aide-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

/* 会话行右槽位元信息 = 时间（无底色 flat 形态；流内撑开槽位，hover 时让给 ⋯） */
/* 子会话行：缩进挂在父会话下，左侧一道虚线引导，比父行矮一档 */
.session-row--child {
  margin-left: 30px;
  padding-top: 5px;
  padding-bottom: 5px;
  font-size: 12px;
}
.session-row--child::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-left: 1px dashed var(--aide-border-strong);
}

/* 父会话行的子会话徽标「在跑/总数」：点击开合子会话 */
.session-kids {
  flex: none;
  margin-left: 6px;
  padding: 0 7px;
  border: 0;
  border-radius: 9px;
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-family: var(--aide-font-mono);
  font-size: 10.5px;
  line-height: 18px;
  cursor: pointer;
}
.session-kids:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}
.tone-attention .session-kids {
  background: color-mix(in srgb, var(--aide-warning) 16%, transparent);
  color: var(--aide-warning);
}

.session-time {
  padding: 2px;
  font-size: 10.5px;
  color: var(--aide-text-muted);
  white-space: nowrap;
  transition: opacity 0.12s;
}

.session-more.project-more {
  margin-left: 7px;
}

.session-more {
  margin: 2px 8px 0 16px;
  padding: 7px 12px 7px 20px;
  font-size: 11.5px;
  color: var(--aide-text-muted);
  cursor: pointer;
  border-radius: var(--aide-radius-sm);
  transition: all 0.12s;
}

.session-more:hover {
  color: var(--aide-accent);
  background: var(--aide-surface-default);
}

.session-empty.muted {
  color: var(--aide-text-muted);
  cursor: default;
  font-size: 12px;
  padding: 10px 12px 10px 20px;
  margin: 1px 8px 0 7px;
}
</style>

<style scoped>
.sidebar-left {
  position: relative; /* AToast 锚定 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
}

.session-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0 8px;
}

/* ── 导航区 ↔ 分区树 分界线（2026-09-13）──
   顶部导航组（功能入口：新增会话/插件/观测台/知识库）与分区树（会话/自动化）是
   两种东西，但两侧左内边距同为 22px、字号字重同为 13.5px/600，中间只有空档没有
   界线，整栏读起来像一条连续列表。1px 渐隐线：中段实、两端化开，不产生硬端点
   （与满栏的卡片/圆角语言一致）。
   颜色取 borderStrong 而非 border——border 是贴着面板背景的贴边档（深色主题
   白 10%），做分割线在 glass 下几乎不可见，等于没加。
   上下留白分居两侧容器：上 = 导航组 padding-bottom 8 + margin-top 10，
   下 = margin-bottom 8 + 会话区 padding-top 4 + 分区头 margin-top 6（各 18px）。 */
.nav-sep {
  flex-shrink: 0;
  height: 1px;
  margin: 10px 6px 8px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--aide-border-strong) 18%,
    var(--aide-border-strong) 82%,
    transparent
  );
}

/* 「日常」档的下边界（日常 ↔ 项目）：与 .nav-sep 同一语言——两端化开的 1px 渐隐线。
   上边距吃日常子树最后一行自带的 margin，这里只补一点；分区头自带 margin-top 6px。 */
.sec-sep {
  height: 1px;
  margin: 6px 6px 0;
  background: linear-gradient(
    90deg,
    transparent,
    var(--aide-border-strong) 18%,
    var(--aide-border-strong) 82%,
    transparent
  );
}

/* ── 品牌区（WorkBuddy 式，固定不滚动）── */
.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 16px 16px 12px;
  flex-shrink: 0;
}
.brand :deep(.app-logo) {
  border-radius: 10px;
}
.brand-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
.brand-name {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.2px;
  color: var(--aide-text-primary);
}
.brand-ver {
  font-size: 10.5px;
  color: var(--aide-text-muted);
  margin-top: 2px;
}


/* ── Workspace item ── */

.workspace-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  margin: 4px 8px 0 7px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--aide-text-secondary);
  background: transparent;
  border-radius: var(--aide-radius-md);
  transition: all 0.15s ease;
  letter-spacing: 0.2px;
}

.workspace-item:hover {
  color: var(--aide-text-secondary);
  background: var(--aide-surface-default);
}

.workspace-item.active {
  color: var(--aide-text-primary);
}

.workspace-item.expanded {
  color: var(--aide-text-primary);
  box-shadow: var(--aide-highlight-inset);
}

.ws-chevron {
  flex-shrink: 0;
  color: var(--aide-text-muted);
  transition: transform 0.2s ease, color 0.15s;
}

.ws-chevron.expanded {
  transform: rotate(90deg);
  color: var(--aide-accent);
}

.workspace-item:hover .ws-chevron {
  color: var(--aide-text-secondary);
}

.ws-icon {
  flex-shrink: 0;
  color: var(--aide-text-muted);
  transition: color 0.15s;
}

.workspace-item.active .ws-icon,
.workspace-item.expanded .ws-icon {
  color: var(--aide-accent);
}

/* 远程工作区的机器标签（WSL / SSH）：名字后的小胶囊，名字优先收缩 */
.ws-remote {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  margin-left: 4px;
  border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border);
  color: var(--aide-text-muted);
  white-space: nowrap;
}

.ws-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  /* flex 项下限兜底：缺了它名字长时不收缩，会把行尾 ⋯ 槽位顶出行外（.session-name 同款） */
  min-width: 0;
}

/* 已置顶项目标记：名字右侧的小图钉 */
.ws-pin {
  flex-shrink: 0;
  color: var(--aide-text-muted);
  opacity: 0.85;
}
.workspace-item.active .ws-pin,
.workspace-item.expanded .ws-pin {
  color: var(--aide-accent);
}

/* ── 行右槽位（工作区/会话行共用）：元信息 ⇄ ⋯，hover 整行互换。
   元信息流内撑开槽位（「17分钟前」这类长文本不溢出行边界）；
   ⋯ absolute 覆盖同一区域，hover 互换时槽位宽度不变、布局不抖。 ── */
.ws-slot {
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.ws-count {
  min-width: 26px;
  box-sizing: border-box;
  text-align: center;
  padding: 2px 7px;
  font-size: 10px;
  font-weight: 600;
  color: var(--aide-text-muted);
  background: var(--aide-surface-default);
  border-radius: 8px;
  transition: opacity 0.12s;
}

/* 无计数的工作区行（未展开/0 会话/失效）：槽位没有流内内容会塌成 0×0，
   absolute 的 ⋯ 只剩半颗悬在行外、hover 底色与 tooltip 锚点全无；
   给 26px 地板（= 计数徽标 min-width），⋯ 列跨行对齐、命中区域恒定。 */
.ws-slot {
  min-width: 26px;
}

.workspace-item:hover .ws-count {
  opacity: 0;
}
.workspace-item:hover .row-dots {
  opacity: 1;
}

.workspace-item.missing {
  cursor: not-allowed;
  opacity: 0.55;
}

.workspace-item.missing:hover {
  background: color-mix(in srgb, var(--aide-warning) 8%, transparent);
  color: var(--aide-warning);
}

.ws-warn-icon {
  flex-shrink: 0;
  color: var(--aide-warning);
}


/* ── 会话加载骨架（per-workspace）──
   加载态按工作区隔离后，「加载中」从全局文本变成本工作区展开区内的假会话条目：
   外壳跟随会话列表样式皮肤（卡片档透明底大圆角 / 行式档淡底中圆角），切换真条目时
   只有文字线消失、轮廓不动；线条脉冲语言与 MarketplaceTab 的 skel-line 一致
   （surface-hover 底 + 呼吸透明度）。 */
.session-skel-card {
  margin: 2px 8px 0 16px;
  padding: 7px 12px;
  border: 1px solid transparent;
}
.session-style-card .session-skel-card {
  background: transparent;
  border-color: transparent;
  border-radius: var(--aide-radius-md);
}
.session-style-row .session-skel-card {
  background: var(--aide-surface-default);
  border-radius: var(--aide-radius-md);
}

.session-skel-line {
  height: 12px;
  border-radius: 4px;
  background: var(--aide-surface-hover);
  animation: session-skel-pulse 1.5s ease-in-out infinite;
}

.session-skel-title {
  width: 55%;
}

@keyframes session-skel-pulse {
  0%, 100% { opacity: 0.4; }
  50% { opacity: 0.7; }
}

/* ── 更新入口（底栏左侧） ── */

.update-status {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  background: none;
  border: 1px solid transparent;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-muted);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.12s;
}

.update-status:hover:not(:disabled) {
  color: var(--aide-text-primary);
  background: var(--aide-surface-default);
}

.update-status:disabled {
  cursor: default;
  opacity: 0.7;
}

.update-status.available {
  color: var(--aide-accent);
  font-weight: 500;
  background: var(--aide-accent-subtle);
  border-color: color-mix(in srgb, var(--aide-accent) 30%, transparent);
}

.update-status.available:hover {
  color: var(--aide-accent);
  background: color-mix(in srgb, var(--aide-accent) 20%, transparent);
  border-color: color-mix(in srgb, var(--aide-accent) 50%, transparent);
}

.update-icon {
  flex-shrink: 0;
}

/* ── Status bar (actions) ── */

.status-bar {
  position: relative;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 6px;
  border-top: 1px solid var(--aide-border);
  background:
    linear-gradient(180deg, var(--aide-border-subtle) 0%, transparent 100%),
    var(--aide-bg-deep);
  flex-shrink: 0;
  gap: 2px;
}

.status-bar-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
  margin-left: auto; /* 供应商切换搬走后，设置齿轮保持右对齐 */
}

.status-bar-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  background: none;
  border: none;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-muted);
  cursor: pointer;
  transition: all 0.12s;
}

.status-bar-btn:hover {
  color: var(--aide-text-primary);
  background: var(--aide-surface-default);
}

/* 钉子按钮（现居品牌行右侧，复用 .status-bar-btn 的按钮皮肤）：未固定斜 45°（"没钉上"），
   固定竖直 + accent 高亮（QQ 侧栏语义，沿用旧 header 的视觉约定） */
.status-bar-btn.pin svg {
  width: 13px;
  height: 13px;
  transform: rotate(45deg);
  transition: transform var(--aide-ease-t);
}
.status-bar-btn.pin.pinned {
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
}
.status-bar-btn.pin.pinned svg {
  transform: none;
}

/* ── 工作区信任状态图标 ── */
/* 碎盾（不受信任）恒为警示色：与 .workspace-item.active/.expanded .ws-icon
   的 accent 规则同优先级（0,3,0），本条位置靠后胜出 */
.workspace-item .ws-icon.ws-shield-icon {
  color: var(--aide-warning);
}

/* ── 信任提示模态（Variant A 居中）── 经 Teleport 渲染到 body，scoped 仍生效。 */
.trust-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(12, 10, 16, 0.72);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  animation: trust-fade var(--aide-ease-t);
}
@keyframes trust-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.trust-modal {
  width: 440px;
  max-width: 100%;
  background:
    linear-gradient(180deg, rgba(255, 235, 210, 0.03), transparent 60px),
    var(--aide-bg-raised);
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  box-shadow: var(--aide-shadow-lg);
  padding: 22px 22px 18px;
  animation: trust-pop var(--aide-ease-t);
}
@keyframes trust-pop {
  from { opacity: 0; transform: translateY(6px) scale(0.98); }
  to { opacity: 1; transform: none; }
}
.trust-shield {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--aide-accent-subtle);
  border: 1px solid color-mix(in srgb, var(--aide-accent) 30%, transparent);
  display: grid;
  place-items: center;
  color: var(--aide-accent);
  margin-bottom: 14px;
}
.trust-title {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
}
.trust-path {
  font-size: 12px;
  color: var(--aide-text-muted);
  font-family: "Cascadia Code", "Consolas", monospace;
  margin: 0 0 12px;
  word-break: break-all;
}
.trust-desc {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--aide-text-secondary);
}
.trust-list {
  margin: 6px 0 12px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.trust-list li {
  font-size: 12.5px;
  color: var(--aide-text-secondary);
  display: flex;
  align-items: center;
  gap: 7px;
}
.trust-list li .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--aide-warning);
  flex: 0 0 auto;
}
.trust-list code {
  font-family: "Cascadia Code", "Consolas", monospace;
  font-size: 11.5px;
}
.trust-note {
  margin: 0;
  font-size: 12.5px;
  color: var(--aide-text-muted);
}
.trust-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}
.btn {
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  border-radius: var(--aide-radius-sm);
  cursor: pointer;
  border: 1px solid transparent;
  padding: 8px 16px;
  transition: all var(--aide-ease-t);
}
.btn.secondary {
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  border-color: var(--aide-border-strong);
}
.btn.secondary:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}
.btn.primary {
  background: var(--aide-accent-gradient);
  color: var(--aide-text-on-accent);
  box-shadow: var(--aide-shadow-sm);
  border-color: color-mix(in srgb, var(--aide-accent) 40%, transparent);
}
.btn.primary:hover {
  filter: brightness(1.06);
}
</style>
