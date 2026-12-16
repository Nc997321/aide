<script setup lang="ts">
import SidebarLeft from "./components/SidebarLeft.vue";
import NarrowDock from "./components/narrow/NarrowDock.vue";
import FileResolveOverlay from "./components/FileResolveOverlay.vue";
import ContextMenu from "./components/ContextMenu.vue";
import ModalDialog from "./components/ModalDialog.vue";
import { defineAsyncComponent } from "vue";
const FileViewer = defineAsyncComponent(() => import("./components/FileViewer.vue"));
const SettingsPanel = defineAsyncComponent(() => import("./components/SettingsPanel.vue"));
const OnboardingWizard = defineAsyncComponent(() => import("./components/onboarding/OnboardingWizard.vue"));
const RunConfigsDialog = defineAsyncComponent(() => import("./components/RunConfigsDialog.vue"));
import PaneLayout from "./components/PaneLayout.vue";
import { OPEN_SETTINGS_KEY } from "./components/panelayout/keys";
import { chromeOverlayOpen } from "./directives/overlayLayer";
import { useAutomation } from "./composables/useAutomation";
import { useMarketplace } from "./composables/useMarketplace";
import { useApps } from "./composables/useApps";
import { useNarrowTabs } from "./composables/useNarrowTabs";
import { useTabOpeners } from "./composables/useTabOpeners";
import type { NarrowTabKind } from "./composables/paneLayout/catalog";
import { useAppProcesses } from "./composables/useAppProcesses";
import { useBrowserViews } from "./composables/browser/useBrowserViews";
import { useChatSession, setAuthRequiredHandler } from "./composables/useChatSession";
import { usePaneLayout } from "./composables/usePaneLayout";
import { usePaneLayoutPersistence } from "./composables/paneLayout/persistence";
import { useSessionNames } from "./composables/useSessionNames";
import { useCallHierarchy } from "./composables/useCallHierarchy";
import TitleBar from "./components/titlebar/TitleBar.vue";
import HostConnectionBanner from "./components/HostConnectionBanner.vue";
import HostLauncherDialog from "./components/HostLauncherDialog.vue";
import ACommandPalette from "./ui/ACommandPalette.vue";
import { useResizable, staticWidthSource } from "./composables/useResizable";
import { useConversationChanges } from "./composables/useConversationChanges";
import { TURN_CHANGES_KEY, type TurnChangesFeed } from "./components/ChatPanel/turnChanges";
import { useWorkbenchTerminal } from "./composables/useWorkbenchTerminal";
import { api } from "./api";
import { dailyWorkspaceBind, ensureDailyWorkspace, workspaceDisplayName } from "@aide/sdk/utils/dailyWorkspace";
import { HOST_OPEN_FOLDER_EVENT, hostApi } from "@aide/sdk";
import { marketplaceApi } from "./api/marketplace";
import { useNotifications } from "./composables/useNotifications";
import { ref, onMounted, onUnmounted, nextTick, watch, computed, provide } from "vue";
import { useSettings } from "./composables/useSettings";
import { useOnboarding } from "./composables/useOnboarding";
import { useWindowFocus } from "./composables/useWindowFocus";
import { useModal } from "./composables/useModal";
import { installCloseConfirm } from "./composables/useCloseConfirm";
import { useNotification } from "./composables/useNotification";
import { useGit } from "./composables/useGit";
import { useSearchProviders } from "./composables/useSearchProviders";
import { useProviders } from "./composables/useProviders";
import { useGitWatcher } from "./composables/useGitWatcher";
import { useRunProcess } from "./composables/useRunProcess";
import { useRunConfigs } from "./composables/useRunConfigs";
import { useWorkspaceJdk } from "./composables/useWorkspaceJdk";
import { matchShortcut } from "./utils/shortcut";
import { applyTheme, themes } from "./themes";
import { listen } from "./api";
import { useFileViewer } from "./composables/useFileViewer";
import { useRecent } from "./composables/useRecent";
import { useWorkspaces } from "./composables/useWorkspaces";
import { useSessionWorkspaces } from "./composables/useSessionWorkspaces";
import { timeAgo } from "./utils/time";
import type { PaletteResult } from "./ui/ACommandPalette.vue";
import OpenFolderDialog from "./components/OpenFolderDialog.vue";
import RemoveWorkspaceDialog from "./components/RemoveWorkspaceDialog.vue";
import type { WorkspaceInfo } from "./types";
import { useUsageTips } from "./composables/useUsageTips";
import { installMediaFeedbackBridge } from "./composables/useMediaPreview/feedback";
import { useBrowserHistory } from "./composables/browser/useBrowserHistory";

const leftCollapsed = ref(false);
// 浏览器视图 ↔ 页面中标签的常驻协调器（App 安装一次订阅；页面内容由各 BrowserPage 渲染）。
const browserViews = useBrowserViews();
const { currentBranch } = useGit();
const openers = useTabOpeners();
const narrow = useNarrowTabs();
const hasNarrowTabs = narrow.hasTabs;

// 调用层级（gutter ⇄ 触发点在编辑器深处）：根变化 → 打开/聚焦对应工作区的窄标签。
const callHierarchy = useCallHierarchy();
watch(
  () => callHierarchy.rootQuery.value,
  (q) => {
    if (q) openers.openCallHierarchyNarrow(q.workspaceRoot);
  },
);

const leftResize = useResizable({
  cssVar: "--aide-left-w",
  direction: "left",
  source: staticWidthSource({ initial: 280, min: 220, max: 450 }),
});

// 侧栏应用状态（左侧栏「应用」区 + 中标签/窄标签里的 AppPanel 共用）。
const sidebarApps = useApps();
sidebarApps.start();
// 应用起的进程：标题栏徽标与面板顶条共用。「去那个工作区」走侧栏的切换入口（唯一入口，不另开一条）。
const appProcesses = useAppProcesses();
appProcesses.start();
appProcesses.setWorkspaceSwitcher((path) => {
  const ws = useWorkspaces().workspaces.value.find((w) => w.name === path);
  if (ws) void sidebarRef.value?.switchToWorkspaceByKey(ws.key);
});

const gridTemplateColumns = computed(() => {
  const left = !leftPinned.value
    ? "0px"
    : leftCollapsed.value
      ? "10px"
      : "var(--aide-left-w, 280px)";
  const narrowCol = hasNarrowTabs.value ? "var(--aide-narrow-w, 268px)" : "0px";
  return `${left} 1px minmax(400px, 1fr) ${narrowCol}`;
});

// ── 左侧栏 QQ 式自动隐藏（钉子未固定时）──
// 默认完全隐藏；贴左边缘 6px 热区滑出（overlay 覆盖内容，不推布局）；
// 移开延迟收回。钉子固定后回到常驻 dock（上方 grid 轨道恢复）。
const leftPinned = computed(() => settings.leftSidebarPinned ?? true);
const leftOverlayOpen = ref(false);
watch(leftOverlayOpen, (open) => { chromeOverlayOpen.value = open; });
let leftShowTimer: ReturnType<typeof setTimeout> | null = null;
let leftHideTimer: ReturnType<typeof setTimeout> | null = null;
const LEFT_SHOW_DELAY = 60;  // 贴边 intent 延迟，防路过误触
const LEFT_HIDE_DELAY = 250; // 移开延迟收回，防闪烁

function onLeftEdgeEnter() {
  if (leftHideTimer) { clearTimeout(leftHideTimer); leftHideTimer = null; }
  leftShowTimer = setTimeout(() => { leftOverlayOpen.value = true; }, LEFT_SHOW_DELAY);
}
function onLeftEdgeLeave() {
  if (leftShowTimer) { clearTimeout(leftShowTimer); leftShowTimer = null; }
}
function onLeftPanelEnter() {
  if (leftHideTimer) { clearTimeout(leftHideTimer); leftHideTimer = null; }
}
function onLeftPanelLeave() {
  if (leftPinned.value) return;
  leftHideTimer = setTimeout(() => { leftOverlayOpen.value = false; }, LEFT_HIDE_DELAY);
}
function toggleLeftPinned() {
  updateSettings({ leftSidebarPinned: !leftPinned.value });
  if (leftPinned.value) {
    // 切回 dock：清掉 overlay 态
    leftOverlayOpen.value = false;
    if (leftHideTimer) { clearTimeout(leftHideTimer); leftHideTimer = null; }
  }
}

/** TitleBar「展开/收起左侧栏」按钮：固定 dock 模式折叠轨道；未固定 overlay
 *  模式切换滑出/收回（等价于贴边热区的点击版）。 */
function onToggleLeft() {
  if (leftPinned.value) {
    leftCollapsed.value = !leftCollapsed.value;
  } else {
    if (leftShowTimer) { clearTimeout(leftShowTimer); leftShowTimer = null; }
    if (leftHideTimer) { clearTimeout(leftHideTimer); leftHideTimer = null; }
    leftOverlayOpen.value = !leftOverlayOpen.value;
  }
}

const sidebarRef = ref<InstanceType<typeof SidebarLeft> | null>(null);
const titleBarRef = ref<InstanceType<typeof TitleBar> | null>(null);
const paletteOpen = ref(false);
const paletteRef = ref<InstanceType<typeof ACommandPalette> | null>(null);
// 「当前会话」= 聚焦分屏组激活 tab 的会话——布局层的计算属性。
const paneLayout = usePaneLayout();
const automation = useAutomation();
const marketplace = useMarketplace();
const paneLayoutPersistence = usePaneLayoutPersistence();
const activeSessionId = paneLayout.activeSessionId;
const highlightedSessionId = paneLayout.highlightedSessionId;
const openWorkspaces = computed(() =>
  paneLayout.distinctWorkspaces.value.map((ws) => ({ label: ws.label, path: ws.wsPath })),
);
// App 级 useChatSession 只用来拿全局单例的 onSessionCreated 回调（module 级
// Set，跟传入的 session id 无关）——权限弹窗已经下沉进每个 PaneGroup 自己的
// ChatPanel（消息区和输入框之间，见 ChatPanel.vue/PermissionDialog.vue），
// 不再需要在这里为它单独绑定"聚焦会话"。
const { onSessionCreated } = useChatSession(computed(() => null));

// 会话首次创建：临时 key 拿到 SDK 确认的真实 id，这时才第一次落盘——
// 写元数据、加侧栏、记最近访问。之前什么都没写过，不存在"迁移"这一步。
// tab 绑定同步换成真实 id；空白面板预起的名字存放在 tab 上（takePendingName）。
onSessionCreated((tempId, realId) => {
  paneLayout.rebindSession(tempId, realId);
  // 无条件取走 tab 预起的名字（一次性，取空也不留垃圾在布局持久化里），
  // 它只是「还没有标题时」的占位。
  const pendingName = paneLayout.takePendingName(realId);
  // 名字优先级：sidecar 截取首条消息生成的标题 > 空白面板预起的名字 > id 前 8 位。
  // 标题在 session_init 之前就到了（session_title），暂存在临时 id 下，
  // finalizeSession 定名时已迁到 realId——这里直接取用，一次落盘即最终名
  // （此前是先用默认名落盘、再 auto_rename，标题必被覆盖成孤儿）。
  const name =
    useSessionNames().takePendingTitle(realId) || pendingName || realId.substring(0, 8);
  useSessionNames().setName(realId, name);
  useBrowserHistory().finalizeSession(realId);
  paneLayout.noteSessionStarted(realId);
  void api.createSession(realId, name).then((session) => {
    sidebarRef.value?.addSession({ id: session.id, name: session.name, timestamp: session.timestamp });
    // 归属读注册表（首发时 seed 的创建时绑定），不用「当前」工作区——
    // session_init 在途期间用户可能已切走
    const ws = useSessionWorkspaces().workspaceOf(realId);
    void useRecent().recordCurrentSession(
      session.id,
      session.name,
      ws ? { key: ws.wsKey, name: ws.wsPath } : undefined,
    );
  });
});
const settingsVisible = ref(false);
const settingsInitialTab = ref<string | undefined>(undefined);
const { push: pushNotification, registerActionHandler } = useNotifications();
const { activeKey: activeWorkspaceKey } = useWorkspaces();
const workspacePath = ref("");
const projectName = ref("");
const { settings, update: updateSettings, dismissJdkPrompt: persistJdkDismissal } = useSettings();
// 首次引导：onMounted 里 open()，未 onboarded 时弹全屏向导（OnboardingWizard 在 Task 3 挂载）
const onboarding = useOnboarding();

// 「打开方式」事件监听句柄，onUnmounted 时释放
let unlistenOpenFile: (() => void) | null = null;
let unlistenCloseRequested: (() => void) | null = null;
let unlistenOpenSessionFromNotification: (() => void) | null = null;
let unlistenHostOpenFolder: (() => void) | null = null;
const wb = useWorkbenchTerminal();
const wbHostEl = ref<HTMLDivElement | null>(null);
const { runStates, start: startRunProcess, stop: stopRunProcess, restart: restartRunProcess } = useRunProcess();
const { configs: runConfigs, activeConfig: activeRunConfig, load: loadRunConfigs, setActive: setActiveRunConfig } = useRunConfigs();
// 工作区级 JDK 单例：工作区切换时 loadFor 刷新（run 注入 / 提示判定 / 只读展示同源）
const { jdkHome: workspaceJdk, loadFor: loadWorkspaceJdk } = useWorkspaceJdk();
const runConfigsDialogVisible = ref(false);

// ── Workspace dialogs ──
const openFolderVisible = ref(false);
const openFolderError = ref("");
const hostLauncherVisible = ref(false);
const removeWsVisible = ref(false);
const removeWsTarget = ref<WorkspaceInfo | null>(null);

async function onOpenFolder() {
  openFolderError.value = "";
  openFolderVisible.value = true;
}

async function onOpenFolderConfirm(path: string) {
  try {
    await sidebarRef.value?.openWorkspaceFolder(path);
    openFolderVisible.value = false;
    openFolderError.value = "";
  } catch (e: any) {
    openFolderError.value = typeof e === "string" ? e : (e?.message ?? "打开目录失败");
    // 保持弹窗打开，错误条由 dialog 内 v-model:error 显示
  }
}

function onRemoveWorkspace(ws: WorkspaceInfo) {
  removeWsTarget.value = ws;
  removeWsVisible.value = true;
}

async function onRemoveWorkspaceConfirm(mode: "hide" | "delete") {
  const ws = removeWsTarget.value;
  if (!ws) return;
  try {
    const ok = await sidebarRef.value?.removeWorkspaceByKey(ws.key, mode);
    if (!ok && mode === "delete") {
      await notice("无法移除", "该工作区有正在运行的会话，请先停止再移除。", "知道了");
    } else if (mode === "delete") {
      wb.killWorkspaceTerminals(ws.key);
    }
  } catch (e: any) {
    const msg = typeof e === "string" ? e : (e?.message ?? "移除工作区失败");
    await notice("移除工作区失败", msg, "知道了");
  }
  removeWsVisible.value = false;
  removeWsTarget.value = null;
}


// ── 会话完成只走桌面通知（useNotification）；内部浮层已移除 ──
// 点击定位由 Windows toast 的进程内 Activated 回调驱动：notify_send 聚焦窗口
// 并 emit "open-session-from-notification"，监听器在 onMounted 注册。
const { notice, choice } = useModal();

// ── Conversation changes（P2-4 合一：唯一实例，badge + 变更面板共用，
//    ChangeLogPanel 不再自建 useConversationChanges，走 props 透传）──
const { rounds, revertRound, revertSingleFile, revertFileGlobally } = useConversationChanges(() => activeSessionId.value);

// 回合变更结算卡的数据源：与右栏变更面板**同一份 rounds**（唯一实例），只多带一个
// sid——卡片据此判断这份数据是不是自己那个会话的（分屏里另一组显示的是别的会话）。
// 走 provide 而不是逐层透传：PaneLayout → PaneSplit（递归）→ PaneGroup → ChatPanel
// 要为这一个叶子加四个文件的转发（先例见 panelayout/keys.ts 的 WORKSPACE_PATH_KEY）。
provide(TURN_CHANGES_KEY, computed<TurnChangesFeed>(() => ({
  sid: activeSessionId.value,
  rounds: rounds.value,
  revertSingleFile,
})));
provide(OPEN_SETTINGS_KEY, () => openSettings());

function onSessionChanged(id: string) {
  // 打开语义（预览覆盖/全局唯一聚焦）由布局层统一裁决
  paneLayout.openSession(id);
}

function onNewSession(name: string, ws?: { wsKey: string; wsPath: string }) {
  // 零会话欢迎态：欢迎页本身就是新建会话页，再开空白 tab 只是冗余。
  // 但侧栏显式指定了工作区时要把它种进欢迎页（工程模式 + defaultWs），否则点了没反应。
  if (!paneLayout.hasAnyTab.value) {
    if (ws) {
      paneLayout.setChatMode("project");
      paneLayout.setDefaultWs(ws);
    }
    return;
  }
  // 打开空白可输入面板（预览 tab）；不落盘、不进侧栏。真正创建推迟到
  // 用户发出第一条消息、SDK 用 session_init 确认真实 id 之后（onSessionCreated）。
  // 工作区归属在创建时绑定（布局全局一份，切工作区不动 tab，不快照就会落到
  // 发送时的「当前」工作区）。
  // 侧栏工作区 ⋯ 菜单显式指定了工作区就用它（不动活动工作区），否则取活动工作区。
  const wsKey = ws?.wsKey ?? activeWorkspaceKey.value;
  const wsPath = ws?.wsPath ?? workspacePath.value;
  paneLayout.openBlankTab(name, wsKey && wsPath ? { wsKey, wsPath } : undefined);
}

async function onSidebarWsChanged(path: string) {
  workspacePath.value = path;
  projectName.value = workspaceDisplayName(path);
  void useGit().loadAll();
  // Load run configurations for this workspace (auto-detects on first open).
  await loadRunConfigs(path);
  // 顺序敏感：list_run_configs 在 Rust 侧做存量 JAVA_HOME→工作区 JDK 迁移，
  // 迁移完成后 loadWorkspaceJdk 才能读到迁移值；提示判定在两者就绪后再跑。
  await loadWorkspaceJdk(path);
  // 加载完再判断是否需要预防式 JDK 提示（await 保证 runConfigs 已就绪）。
  void maybePromptJdk(path);
}

// Host 启动页的「最近项目」：本窗口的 Host 每打开一个项目就记一笔（桌面自己记、Host 由窗口定）。
// 日常工作区是每台 Host 自带的草稿目录而不是「项目」，不记。
const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "").replace(/\\/g, "/") === b.replace(/[\\/]+$/, "").replace(/\\/g, "/");
// 开发态应用住在活动工作区的 .aide/apps 里：工作区一换，应用清单跟着换。
watch(workspacePath, () => void sidebarApps.refresh());

watch(workspacePath, async (p) => {
  if (!p) return;
  try {
    await ensureDailyWorkspace();
    const daily = dailyWorkspaceBind()?.wsPath;
    if (daily && samePath(daily, p)) return;
    await hostApi.recordRecent(p);
  } catch {
    /* 只是个便利清单：记不上不打扰用户 */
  }
});

// ── 文件树定位：FileWindow 按钮 → 打开对应工作区的文件树窄标签 → 展开并高亮 ──
const { revealInTreePath } = useFileViewer();
watch(revealInTreePath, (path) => {
  if (!path) return;
  openers.revealInFileTree(path);
  revealInTreePath.value = null;
});

/** 把绝对路径转成相对当前工作区的展示路径；不在工作区内则原样返回。 */
function relPath(p: string): string {
  const root = workspacePath.value;
  if (root && p.toLowerCase().startsWith(root.toLowerCase())) {
    return p.slice(root.length).replace(/^[\\/]+/, "");
  }
  return p;
}

const { load: loadProviders, refreshSystemDefaultModels } = useProviders();

function openSettingsProviders() {
  settingsInitialTab.value = "providers";
  settingsVisible.value = true;
}

function openSettings() {
  settingsInitialTab.value = undefined;
  settingsVisible.value = true;
}

// 插件市场是主区中标签：通知「查看」动作 → 打开/聚焦市场标签（插件分类）
function openMarketplacePanel() {
  marketplace.requestedCategory.value = "plugins";
  openers.openView("marketplace");
}

async function onRunProject(id?: string) {
  // 从下拉行 ▶（带 id）直接跑该配置；主按钮 ▶（无 id）跑当前选中的。多模块可
  // 并行——启动一个不会停掉另一个。**没有任何配置时主按钮打开「项目任务」**：
  // 以前回退到旧 workbench send，但无 active 配置时它直接返回——按钮成了死路，
  // 而「项目任务…」入口又只在"已有配置"的下拉里，用户再也进不去识别界面。
  const cfg = id ? runConfigs.value.find(c => c.id === id) : activeRunConfig.value;
  if (cfg) {
    await startRunProcess(cfg).catch(reportProjectTaskError);
  } else if (!id) {
    runConfigsDialogVisible.value = true;
  }
}

async function onStopProject(id?: string) {
  // 停止指定配置（下拉行的 ⏹ 带 id）；主按钮的 ⏹ 不带 id → 停当前选中的。
  // 只停这一个，不影响其他并行模块。
  const targetId = id ?? activeRunConfig.value?.id;
  if (targetId) await stopRunProcess(targetId).catch(reportProjectTaskError);
}

async function onRestartProject() {
  const cfg = activeRunConfig.value;
  if (!cfg) return;
  await restartRunProcess(cfg).catch(reportProjectTaskError);
}

function reportProjectTaskError(error: unknown) {
  pushNotification({
    severity: "warning",
    source: "project-tasks",
    title: "项目任务执行失败",
    body: String(error),
    timestamp: Date.now(),
  });
}

function onSelectRunConfig(id: string) {
  setActiveRunConfig(id);
}

// ── 预防式 JDK 提示（缺 JDK 才弹）──
// 工作区加载后，若存在 Java 命令的运行配置且本工作区尚未选 JDK（且未 dismiss 过），
// 弹一次 choice 引导用户去配置。JDK 是工作区级——一个工作区一个 JDK，所有模块
// 共享（Maven/Gradle 反应堆只有一个启动 JDK，per-module 是错误粒度，2026-08-08
// 拍板）；confirm 程序化展开标题栏 LSP 面板（工作区选择器 + 注册表扫描都在那里；
// 运行配置对话框已改只读展示，不再承载配置动作）。「稍后」落盘 dismiss 到
// settings.json（AppSettings.jdkPromptDismissed，按 wsKey 键控）——重启 / 清
// WebView2 缓存都不丢。判定「Java 命令」看命令字含 mvn/gradle/gradlew/java，
// 零 IO、足够准（javascript/javadoc 等 \b 边界不命中）。

function isJavaCommand(cmd: string): boolean {
  return /\b(mvn|gradlew?|java)\b/i.test(cmd);
}

/** 工作区加载后调用：满足条件则弹一次「去配置 JDK」。 */
async function maybePromptJdk(wsKey: string): Promise<void> {
  if (!wsKey) return;
  // 切换工作区竞态：加载期间用户又切走 → 不弹（避免给错工作区弹窗）
  if (workspacePath.value !== wsKey) return;
  // 引导式语义：仅当该工作区「有 Java 配置且尚未选工作区 JDK」时才提示——
  // 一次性引导（让用户知道有按工作区选 JDK 这回事），而非逐模块盯梢；
  // 选过一次所有模块共享，真版本不符时会有明确 Java 报错，无需反复弹窗。
  const javaConfigs = runConfigs.value.filter((c) => isJavaCommand(c.command));
  if (javaConfigs.length === 0 || workspaceJdk.value) return;
  if ((settings.jdkPromptDismissed ?? []).includes(wsKey)) return;

  const registryEmpty = (settings.jdkRegistry ?? []).length === 0;
  const message = registryEmpty
    ? "检测到 Java 项目，尚未选择工作区 JDK，启动时可能因版本不匹配报错。需先扫描本机 JDK。"
    : "检测到 Java 项目，尚未选择工作区 JDK，启动时可能因版本不匹配报错。";
  const result = await choice("检测到 Java 项目", message, {
    confirmLabel: "去配置 JDK",
    altLabel: "稍后",
  });
  // choice 返回 "confirm" | "alt" | "cancel"。confirm → 展开标题栏 LSP 面板
  // （JDK 区块）；其余 → 落盘 dismiss。弹窗期间用户可能又切走工作区，
  // 展开前再校验一次当前工作区一致。
  if (result === "confirm" && workspacePath.value === wsKey) {
    titleBarRef.value?.openLspPanel();
  } else {
    void persistJdkDismissal(wsKey);
  }
}

/** 启动时检测：用户系统有 ~/.claude/ 且尚未迁移 → 弹一次性迁移引导。
 *  让 Aide 不再依赖系统 Claude CLI，同时把现有配置/历史会话拷到自管理目录。
 *  参照 maybePromptJdk 的「检测条件 → choice 三选」模式。 */
async function maybePromptMigration(): Promise<void> {
  let status;
  try {
    status = await api.checkClaudeMigration();
  } catch {
    return;
  }
  if (!status.legacyExists || status.done || status.dismissed || !status.hasMigratable) return;
  const result = await choice(
    "检测到现有 Claude 配置",
    "发现你已有 ~/.claude/ 配置（MCP 服务器、skills、agents、会话记录等）。"
      + "是否迁移到 Aide 自管理目录，让 Aide 不再依赖系统 Claude CLI？"
      + "原 ~/.claude/ 保留不动，可继续与 CLI 并用。",
    { confirmLabel: "迁移", altLabel: "不再提示" },
  );
  if (result === "cancel") return;            // 关闭 = 以后再问（下次启动再弹）
  if (result === "alt") {
    await api.dismissClaudeMigration();
    return;
  }
  // confirm → 执行迁移（重 IO，Rust 侧 spawn_blocking）
  try {
    const s = await api.migrateClaudeData();
    await notice(
      "迁移完成",
      `已从 ~/.claude/ 迁移到 Aide 自管理目录：拷贝 ${s.copiedCount} 项，跳过 ${s.skippedCount} 项（已存在的保留不动）。原 ~/.claude/ 未改动。`,
      "知道了",
    );
  } catch (e) {
    await notice("迁移失败", `迁移过程中出错：${e}`, "知道了");
  }
}

/** 命令面板可打开的工具与应用（中标签 / 窄标签；含已安装的 Aide 应用）。 */
function paletteCommandItems(): PaletteResult[] {
  const items: PaletteResult[] = [
    { id: "cmd-terminal", label: "打开终端", description: "在当前组新开一张终端中标签", group: "命令", icon: "command", action: () => { openers.openTerminalForFocused(); } },
    { id: "cmd-page", label: "打开页面", description: "新开一张页面中标签（内嵌浏览器）", group: "命令", icon: "command", action: () => { openers.openPageFocused(); } },
    { id: "cmd-files", label: "打开文件树", description: "右侧窄标签 · 当前工作区", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("files") },
    { id: "cmd-changes", label: "打开变更", description: "右侧窄标签 · 当前会话", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("changes") },
    { id: "cmd-git", label: "打开 Git", description: "右侧窄标签 · 当前工作区", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("git") },
    { id: "cmd-search", label: "打开搜索", description: "右侧窄标签 · 当前工作区", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("search") },
    { id: "cmd-permissions", label: "打开权限", description: "右侧窄标签 · 当前工作区", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("permissions") },
    { id: "cmd-callhierarchy", label: "打开调用层级", description: "右侧窄标签", group: "命令", icon: "command", action: () => openers.openNarrowShortcut("callhierarchy") },
    { id: "cmd-market", label: "打开 Aide 市场", description: "中标签 · 插件 / 语言服务器 / 应用", group: "视图", icon: "command", action: () => openers.openView("marketplace") },
    { id: "cmd-observatory", label: "打开记忆观测台", description: "中标签", group: "视图", icon: "command", action: () => openers.openView("observatory") },
    { id: "cmd-kb", label: "打开资料库", description: "中标签", group: "视图", icon: "command", action: () => openers.openView("kb") },
    { id: "cmd-automation", label: "打开自动化", description: "中标签", group: "视图", icon: "command", action: () => openers.openView("automation") },
  ];
  for (const app of sidebarApps.apps.value) {
    items.push({
      id: `cmd-app-${app.id}`,
      label: `打开应用：${app.name}`,
      description: app.placement === "right" ? "Aide 应用 · 窄标签" : "Aide 应用 · 中标签",
      group: "应用",
      icon: "command",
      action: () => openers.openApp(app.id, { fromSidebar: true }),
    });
  }
  return items;
}

/** Ctrl+1/2/3/4/5/7 → 打开/聚焦对应窄标签（文件树/变更/Git/搜索/权限/调用层级）。 */
const NARROW_DIGIT_TABS: Record<string, NarrowTabKind> = {
  Digit1: "files",
  Digit2: "changes",
  Digit3: "git",
  Digit4: "search",
  Digit5: "permissions",
  Digit7: "callhierarchy",
};

function handleKeydown(e: KeyboardEvent) {
  // ── App-level shortcuts (fire regardless of focus, including inside xterm.js) ──

  // Ctrl+`: 在当前组新开一张终端中标签（每次新开，同名加序号）
  if (e.ctrlKey && (e.code === "Backquote" || e.key === "`")) {
    e.preventDefault();
    e.stopPropagation();
    openers.openTerminalForFocused();
    return;
  }

  const searchShortcut = settings.keybindings?.searchOpen || "Ctrl+P";

  // Search open (configurable, default Ctrl+P) — highest priority
  if (matchShortcut(e, searchShortcut)) {
    e.preventDefault();
    e.stopPropagation();
    paletteOpen.value = true;
    return;
  }

  // ── 聊天区分屏/tab 快捷键（可在设置里改键） ──
  const kb = settings.keybindings;
  if (matchShortcut(e, kb?.paneSplitRight || "Ctrl+\\")) {
    e.preventDefault();
    e.stopPropagation();
    paneLayout.splitFocusedGroup("horizontal");
    return;
  }
  if (matchShortcut(e, kb?.paneSplitDown || "Ctrl+Shift+\\")) {
    e.preventDefault();
    e.stopPropagation();
    paneLayout.splitFocusedGroup("vertical");
    return;
  }
  if (matchShortcut(e, kb?.paneCloseTab || "Ctrl+W")) {
    e.preventDefault();
    e.stopPropagation();
    paneLayout.closeActiveTab();
    return;
  }
  // Ctrl+1/2/3/4/5/7：打开/聚焦对应窄标签（文件树/变更/Git/搜索/权限/调用层级）
  if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
    const narrowKind = NARROW_DIGIT_TABS[e.code];
    if (narrowKind) {
      e.preventDefault();
      e.stopPropagation();
      openers.openNarrowShortcut(narrowKind);
      return;
    }
  }
  // Ctrl+Tab / Ctrl+Shift+Tab：OS Alt+Tab 语义的 MRU 会话切换（跨分屏组全局）。
  // 按住 Ctrl 连按 Tab 沿最近使用列表回溯，松开 Ctrl 提交（见 handleKeyup）。
  if (e.ctrlKey && !e.altKey && !e.metaKey && e.key === "Tab") {
    e.preventDefault();
    e.stopPropagation();
    paneLayout.mruSwitch(e.shiftKey ? -1 : 1);
    return;
  }

  // Ctrl+N: new session
  if (e.ctrlKey && (e.code === "KeyN" || e.key === "n")) {
    e.preventDefault();
    e.stopPropagation();
    sidebarRef.value?.newSession();
    useUsageTips().markUsed("new-session");
  }

  // Ctrl+Alt+Shift+I：侧栏应用的隔离实验（仅桌面以 AIDE_APP_PROBE=1 启动时有反应，见 dev/appIsolationProbe）
  if (e.ctrlKey && e.altKey && e.shiftKey && e.code === "KeyI") {
    e.preventDefault();
    e.stopPropagation();
    void import("./dev/appIsolationProbe").then((m) => m.runAppIsolationProbe());
    return;
  }

  // Ctrl+Shift+B：新开一张页面中标签
  if (e.ctrlKey && e.shiftKey && (e.code === "KeyB" || e.key === "B")) {
    e.preventDefault();
    e.stopPropagation();
    openers.openPageFocused();
    useUsageTips().markUsed("browser");
    return;
  }

  // Ctrl+Shift+F：全局搜索（打开/聚焦搜索窄标签）
  if (e.ctrlKey && e.shiftKey && (e.code === "KeyF" || e.key === "F")) {
    e.preventDefault();
    e.stopPropagation();
    openers.openSearchNarrow();
    return;
  }
  if (e.ctrlKey && e.shiftKey && (e.code === "KeyR" || e.key === "R")) {
    e.preventDefault();
    e.stopPropagation();
    openers.openSearchNarrow();
    return;
  }

  // Ctrl+Alt+I：打开 WebView2 devtools。仅 dev build / 诊断包（--features devtools）可用；
  // 正常 release 的 open_devtools command 不注册，调用静默 reject。避开 F12/Ctrl+Shift+I
  // 这类可能被浏览器加速器键拦截的组合
  if (e.ctrlKey && e.altKey && (e.code === "KeyI" || e.key === "I")) {
    e.preventDefault();
    e.stopPropagation();
    void api.openDevtools().catch(() => {});
  }
}

function handleKeyup(e: KeyboardEvent) {
  // Ctrl 松开 = MRU 回溯提交（无回溯在途时是 no-op）
  if (e.key === "Control") paneLayout.endMruSwitch();
}

onMounted(async () => {
  if (wbHostEl.value) wb.init(wbHostEl.value);
  // 首屏主题：优先 localStorage 缓存的主题 id（上次切换时 SettingsPanel 写入），
  // 避免浅色主题用户每次启动先闪一帧暗色兜底；无缓存才用默认主题 glass。
  let cachedTheme = "glass";
  try {
    const c = localStorage.getItem("aide.theme");
    if (c && themes[c]) cachedTheme = c;
  } catch { /* localStorage 不可用时保持兜底 */ }
  applyTheme(themes[cachedTheme]);

  window.addEventListener("keydown", handleKeydown, { capture: true });
  window.addEventListener("keyup", handleKeyup, { capture: true });

  // Load persisted settings
  const { load: loadSettings } = useSettings();
  await loadSettings();

  // Apply persisted theme (以磁盘设置为准，校正 localStorage 缓存可能过期的情况)
  const themeId = settings.theme || "glass";
  const themeTokens = themes[themeId] || themes["warm-dark"];
  applyTheme(themeTokens);
  try { localStorage.setItem("aide.theme", themes[themeId] ? themeId : "warm-dark"); } catch { /* ignore */ }

  // Load provider configuration
  await loadProviders();
  // 首次引导门控：loadProviders 之后（登录步的 apiKeyConfigured 已就绪）、refresh 之前。
  // 全新用户 !onboarded → 弹向导；老用户 open() 内部守卫直接 return。
  onboarding.open();
  // 上下文兜底：无凭证发消息时，sendMessage 拦截 + 调本 handler → 打开 onboarding 登录步。
  setAuthRequiredHandler(() => onboarding.openAt("login"));

  // 自动化：拉任务表 + 注册运行终态监听（不阻塞首屏）
  void automation.init();
  // 启动时拉最新模型覆盖"系统默认"5 字段——fire-and-forget 不 await，UI 先渲染，
  // 拉完响应式刷新 systemDefaultMappings（ProviderSettings 系统默认下 5 字段只读）。
  // 无认证/网络失败时 Rust 侧保留旧值，前端不阻塞。
  void refreshSystemDefaultModels();
  // Start tracking window focus for notifications
  const { init: initWindowFocus } = useWindowFocus();
  initWindowFocus();

  // Initialize notification watcher
  useNotification();
  void installMediaFeedbackBridge((message) => pushNotification({
    severity: "warning",
    source: "media",
    title: "媒体结果未确认",
    body: message,
    timestamp: Date.now(),
    dedupKey: "media:feedback-error",
  })).catch((error: unknown) => pushNotification({
    severity: "warning",
    source: "media",
    title: "媒体结果监听失败",
    body: String(error),
    timestamp: Date.now(),
    dedupKey: "media:feedback-listener-error",
  }));

  // Start git fingerprint watcher (auto-refresh on external changes)
  useGitWatcher();

  // 布局持久化：先装 watch（debounce 落盘），工作区确定后恢复全局快照
  paneLayoutPersistence.install();

  // Seed workbench cwd from the current project root.
  let restorePromise: Promise<void> = Promise.resolve();
  try {
    const info = await api.getProjectInfo();
    if (info?.root) {
      workspacePath.value = info.root;
      // 活动工作区可能就是日常目录（上次切过去的）：名字要叫「日常」而不是文件夹名
      await ensureDailyWorkspace();
      projectName.value = workspaceDisplayName(info.root);
      await loadRunConfigs(info.root);
      // 同 onSidebarWsChanged：迁移（list_run_configs 内）→ 读工作区 JDK → 提示
      await loadWorkspaceJdk(info.root);
      void maybePromptJdk(info.root);
      void maybePromptMigration();
      restorePromise = paneLayoutPersistence.restoreAtStartup();
    }
  } catch (_) { /* best effort */ }
  // 标题栏分支/状态与默认工作区的 git 实例；布局恢复后再对账浏览器视图
  void useGit().loadAll();
  void restorePromise.then(() => browserViews.reconcile());

  // Initialize search providers for the title bar search box
  const { initProviders: initSearchProviders, search: searchProviders } = useSearchProviders();
  initSearchProviders(
    async () => {
      try { return await api.listSessions(); } catch { return []; }
    },
    (sessionId) => { paneLayout.openSession(sessionId); },
    () => workspacePath.value,
  );

  // Wire the search function into the palette
  nextTick(() => {
    paletteRef.value?.setSearchFn(async (q: string, limit: number) => {
      const rawResults = await searchProviders(q, limit);
      const needle = q.toLowerCase();
      const commands = paletteCommandItems().filter((c) =>
        `${c.label} ${c.description ?? ""}`.toLowerCase().includes(needle),
      );
      return [
        ...commands,
        ...rawResults.map((r) => ({
          ...r,
          group: r.icon === "session" ? "会话" : r.icon === "file" ? "文件" : (r.icon === "link" || r.icon === "search") ? "代码定义" : "其他",
        })),
      ];
    });
  });

  // 空查询时也把可开的工具与应用列出来（命令面板 = 全部入口）
  nextTick(() => {
    paletteRef.value?.setRecentFn(async (): Promise<PaletteResult[]> => {
      const { sessions, files } = useRecent();
      const { names } = useSessionNames();
      const out: PaletteResult[] = [...paletteCommandItems()];
      for (const s of sessions.value) {
        out.push({
          id: "rs-" + s.session_id,
          label: names[s.session_id] || s.name,
          description: `${s.ws_name} · ${timeAgo(s.ts)}`,
          icon: "session",
          group: "最近会话",
          action: () => {
            sidebarRef.value?.selectSessionFromWorkspace(s.ws_key, s.session_id);
          },
        });
      }
      for (const f of files.value) {
        out.push({
          id: "rf-" + f.path,
          label: f.name,
          description: `${relPath(f.path)} · ${timeAgo(f.ts)}`,
          icon: "file",
          group: "最近文件",
          action: () => {
            useFileViewer().open(f.path);
          },
        });
      }
      return out;
    });
  });

  // ── 「打开方式」预览接线 ──
  // 热启动：single-instance 回调 emit "open-file-preview"
  // 冷启动：consume_pending_open_file 取回 setup 暂存的待预览路径兜底
  const { open: openFileViewer } = useFileViewer();
  try {
    const pending = await api.consumePendingOpenFile();
    if (pending) openFileViewer(pending);
  } catch (_) { /* best effort */ }
  // 关最后一扇窗口：Rust 判定要问时发 close-requested，这里弹「关闭 Aide 窗口？」卡片
  try {
    unlistenCloseRequested = await installCloseConfirm();
  } catch (_) { /* best effort：没装上时点 X 没反应，托盘「退出 Aide」仍可用 */ }
  try {
    unlistenOpenFile = await listen<string>("open-file-preview", (e) => {
      if (e.payload) openFileViewer(e.payload);
    });
  } catch (_) { /* best effort */ }

  // ── 桌面通知点击定位（release 干净路径）──
  // Windows 点击 toast 按 AUMID 无参拉起二次实例 → 单实例回调取走暂存的
  // 会话 id 并 emit 此事件。只打开会话、不切换活动工作区（QQ/微信式）。
  try {
    unlistenOpenSessionFromNotification = await listen<string>(
      "open-session-from-notification",
      (e) => {
        if (e.payload) sidebarRef.value?.selectSessionFromWorkspace("", e.payload);
      },
    );
  } catch (_) { /* best effort */ }

  // Host 窗口（一个窗口 = 一个 Host）带着要打开的目录启动：`?openFolder=<Host 原生路径>`；
  // 窗口已开着时同一请求经 host-open-folder 事件送达。与「打开目录」对话框确认同一条路。
  try {
    unlistenHostOpenFolder = await listen<string>(HOST_OPEN_FOLDER_EVENT, (e) => {
      if (e.payload) void onOpenFolderConfirm(e.payload);
    });
  } catch (_) { /* best effort */ }
  {
    const folder = new URLSearchParams(window.location.search).get("openFolder");
    if (folder) void onOpenFolderConfirm(folder);
  }

  // 注册「查看」动作：市场更新通知点击 → 打开主区插件市场面板
  registerActionHandler("marketplace", () => openMarketplacePanel());

  // 侧栏「插件」入口的已安装计数（best effort，不阻塞首屏）
  void marketplace.refreshInstalled();

  // 启动后台静默检查插件市场更新（方案 B：只通知，不自动应用）
  // 通知走应用内通知中心（右上角铃铛），不走系统通知。
  void (async () => {
    try {
      const sources = await marketplaceApi.listMarketplaceSources();
      const enabled = sources.filter((x) => x.enabled);
      if (enabled.length === 0) return;
      let failed = 0;
      for (const s of enabled) {
        try { await marketplaceApi.refreshMarketplace(s.id); }
        catch { failed++; }
      }
      // 全部启用源都失败 → 通知拉取失败（warning 落盘，重启仍可见）
      if (failed === enabled.length) {
        pushNotification({
          severity: "warning",
          source: "marketplace",
          title: "市场更新拉取失败",
          body: "无法连接市场源，请检查网络或代理。",
          timestamp: Date.now(),
          dedupKey: "marketplace:fetch-failed",
        });
        return;
      }
      // 比对已装插件版本，统计有更新的数量
      const installed = await marketplaceApi.listInstalledPlugins();
      let updates = 0;
      for (const s of enabled) {
        try {
          const list = await marketplaceApi.fetchMarketplace(s.id);
          for (const p of list) {
            if (p.versionId && installed.some((i) => i.market === p.marketName && i.name === p.name && i.versionId !== p.versionId)) {
              updates++;
            }
          }
        } catch {
          // 与上方 refresh 循环同构：单源失败同样计入 failed（供「全部源失败」判定）
          failed++;
        }
      }
      // 有更新 → 通知（info 仅内存；「查看」动作经 registerActionHandler 打开市场标签页）
      if (updates > 0) {
        pushNotification({
          severity: "info",
          source: "marketplace",
          title: `${updates} 个插件有更新`,
          body: "点击「查看」打开市场更新。",
          timestamp: Date.now(),
          dedupKey: "marketplace:updates",
          action: { label: "查看" },
        });
      }
    } catch { /* 静默：启动检查不应影响主流程 */ }
  })();
});

onUnmounted(() => {
  window.removeEventListener("keydown", handleKeydown, { capture: true });
  window.removeEventListener("keyup", handleKeyup, { capture: true });
  wb.dispose();
  unlistenOpenFile?.();
  unlistenCloseRequested?.();
  unlistenOpenSessionFromNotification?.();
  unlistenHostOpenFolder?.();
});
</script>

<template>
  <div class="app-shell">
    <TitleBar
      ref="titleBarRef"
      :project-name="projectName"
      :git-branch="currentBranch"
      :run-configs="runConfigs"
      :active-run-config="activeRunConfig"
      :run-states="runStates"
      :left-collapsed="leftCollapsed"
      :workspace-root="workspacePath"
      :open-workspaces="openWorkspaces"
      @open-palette="paletteOpen = true"
      @run-project="onRunProject"
      @stop-project="onStopProject"
      @restart-project="onRestartProject"
      @select-run-config="onSelectRunConfig"
      @edit-run-configs="runConfigsDialogVisible = true"
      @toggle-left="onToggleLeft"
      @open-folder="onOpenFolder"
      @open-hosts="hostLauncherVisible = true"
      @open-workbench="openers.openTerminalForFocused()"
      @open-settings-providers="openSettingsProviders"
    >
      <template #search>
        <ACommandPalette
          ref="paletteRef"
          :open="paletteOpen"
          @open="paletteOpen = true"
          @close="paletteOpen = false"
        />
      </template>
    </TitleBar>

    <!-- Host 窗口：连接意外断开时如实说明并给「重新连接」；本机窗口不渲染 -->
    <HostConnectionBanner />
    <HostLauncherDialog v-model:visible="hostLauncherVisible" />

    <div
      class="app-layout"
      :class="{ 'is-dragging': leftResize.isDragging.value }"
      :style="{ gridTemplateColumns }"
    >
      <!-- 贴边热区：未固定时鼠标贴左边缘滑出侧栏（QQ 式自动隐藏）。
           侧栏已展开时停用——热区 z 高于侧栏，否则向左划出侧栏会先撞上
           热区重新触发展开，永远收不回去。 -->
      <div
        v-if="!leftPinned"
        class="left-edge-hotzone"
        :class="{ inactive: leftOverlayOpen }"
        @mouseenter="onLeftEdgeEnter"
        @mouseleave="onLeftEdgeLeave"
      />
      <div v-if="!leftPinned && !leftOverlayOpen" class="left-edge-hint" />

      <!-- Left panel -->
      <div
        class="panel-left"
        :class="{
          collapsed: leftPinned && leftCollapsed,
          overlay: !leftPinned,
          'overlay-open': !leftPinned && leftOverlayOpen,
        }"
        @mouseenter="onLeftPanelEnter"
        @mouseleave="onLeftPanelLeave"
      >
        <SidebarLeft
          v-show="!leftPinned || !leftCollapsed"
          ref="sidebarRef"
          :active-session-id="highlightedSessionId"
          :pinned="leftPinned"
          @session-changed="onSessionChanged"
          @new-session="onNewSession"
          @workspace-changed="onSidebarWsChanged"
          @open-settings="openSettings"
          @remove-workspace="onRemoveWorkspace"
          @toggle-pin="toggleLeftPinned"
        />
      </div>

      <!-- Left resize handle（仅固定 dock 模式可拖） -->
      <div
        v-show="leftPinned && !leftCollapsed"
        class="resize-handle resize-handle-left"
        :class="{ active: leftResize.isDragging.value }"
        @mousedown="leftResize.onMousedown"
      />

      <!-- Center panel: 会话/终端/页面/应用/一级视图统一为主区中标签 + 任意分屏 -->
      <div class="panel-center">
        <PaneLayout :workspace-path="workspacePath" class="h-full" />
      </div>

      <!-- 右侧窄标签列（文件树/变更/Git/搜索/权限/调用层级/窄应用）：有标签才出现，全部手动关闭后收起 -->
      <div v-if="hasNarrowTabs" class="panel-narrow">
        <NarrowDock />
      </div>

      <!-- 文件窗口层：左缘起、止于文件树侧栏（可盖会话侧栏），边界随侧栏拖动实测 -->
      <FileViewer />

      <!-- 文件解析浮层：useFileResolver 的搜索 loading / 多命中选择（模块级单例状态，
           聊天文件链接与会话变更面板共用，必须全局挂载一份才可见） -->
      <FileResolveOverlay :workspace-path="workspacePath" />

      <ContextMenu />
      <ModalDialog />
      <OpenFolderDialog v-model:visible="openFolderVisible" v-model:error="openFolderError" @confirm="onOpenFolderConfirm" />
      <RemoveWorkspaceDialog
        v-model:visible="removeWsVisible"
        :workspace="removeWsTarget"
        @confirm="onRemoveWorkspaceConfirm"
      />
      <SettingsPanel v-if="settingsVisible" :initial-tab="settingsInitialTab" @close="settingsVisible = false" />
      <OnboardingWizard v-if="onboarding.visible.value" @workspace-selected="onSidebarWsChanged" />
      <RunConfigsDialog
        v-if="runConfigsDialogVisible"
        @close="runConfigsDialogVisible = false"
      />
      <!-- 终端 xterm 的离屏宿主容器：新会话先落在这里，标签挂载后搬进标签容器 -->
      <div ref="wbHostEl" class="wb-host" aria-hidden="true" />
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
}

.app-layout {
  position: relative; /* 文件窗口层（FileViewer）的定位锚点 */
  display: grid;
  /* 轨道宽度（含折叠态）由 gridTemplateColumns 计算属性通过 :style 绑定，
     单一数据源见 <script> 里的注释——这里不再写死，避免两处 grid 定义打架。 */
  grid-template-rows: 1fr;
  flex: 1;
  min-height: 0;
  width: 100%;
  background-color: var(--aide-bg-base);
  user-select: none;
}

.app-layout.is-dragging {
  user-select: none;
  cursor: col-resize;
}

/* 窄标签列固定宽度（窄屏响应 210px）；有窄标签才占轨道（见 gridTemplateColumns）。 */
.app-layout {
  --aide-narrow-w: 268px;
}
@media (max-width: 820px) {
  .app-layout {
    --aide-narrow-w: 210px;
  }
}

/* 四个轨道靠 grid-column 显式钉住（左侧栏 / 分隔线 / 主区 / 窄标签列）。 */
.panel-left {
  grid-column: 1;
  height: 100%;
  background-color: var(--aide-bg-deep);
  border-right: 1px solid var(--aide-border);
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
  min-width: 0;
}

.panel-left.overlay {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: var(--aide-left-w, 280px);
  transform: translateX(-100%);
  transition: transform 0.22s var(--aide-ease), box-shadow 0.22s var(--aide-ease);
  z-index: 90;
}

.panel-left.overlay.overlay-open {
  transform: translateX(0);
  box-shadow: var(--aide-shadow-lg);
}

.left-edge-hotzone {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 24px;
  z-index: 95;
}

.left-edge-hotzone.inactive {
  pointer-events: none;
}

.left-edge-hint {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 64px;
  border-radius: 0 3px 3px 0;
  background: var(--aide-text-muted);
  opacity: 0.25;
  z-index: 89;
  pointer-events: none;
}

.panel-center {
  grid-column: 3;
  height: 100%;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background-color: var(--aide-bg-base);
}

.panel-narrow {
  grid-column: 4;
  height: 100%;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.resize-handle {
  width: 1px;
  background: var(--aide-border);
  cursor: col-resize;
  position: relative;
  transition: background 0.15s ease;
}

.resize-handle-left {
  grid-column: 2;
}

.resize-handle::after {
  content: '';
  position: absolute;
  left: -3px;
  right: -3px;
  top: 0;
  bottom: 0;
}

.resize-handle:hover,
.resize-handle.active {
  background: var(--aide-accent);
  box-shadow: none;
}

/* 终端 xterm 的离屏宿主：保持布局尺寸供初始 fit，但不可见、不接收输入 */
.wb-host {
  position: fixed;
  left: -10000px;
  top: 0;
  width: 800px;
  height: 480px;
  visibility: hidden;
  pointer-events: none;
  overflow: hidden;
}
</style>
