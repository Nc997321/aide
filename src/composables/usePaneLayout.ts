import { computed, reactive, ref, watch } from "vue";
import {
  createEmptyRoot,
  createMediumTab,
  createTab,
  findGroup,
  findTabById,
  findTabBySession,
  isSessionTab,
  listGroups,
  moveTabToGroup,
  normalize,
  removeTab,
  restoreSnapshot,
  setSplitSizes,
  splitGroup,
  splitTabOut,
  tabKind,
  toSnapshot,
  type Direction,
  type GroupNode,
  type LayoutSnapshot,
  type PaneNode,
  type TabItem,
  viewSessionOf,
} from "./paneLayout/tree";
import {
  MEDIUM_KIND_SPECS,
  isMediumViewKind,
  type MediumTabKind,
  type MediumViewKind,
} from "./paneLayout/catalog";
import { useSessionProfiles } from "@aide/sdk/composables/useSessionProfiles";
import { isDailyKey, workspaceDisplayName } from "@aide/sdk/utils/dailyWorkspace";
import { useSubsessions } from "./useSubsessions";
import { useSessionState } from "./useSessionState";
import { useNarrowTabs } from "./useNarrowTabs";
// 模式表是全项目唯一一份定义（ChatPanel/modes.ts，零依赖的叶子模块）：这里只借它的
// 字面量联合与默认值，不反向耦合——布局层与 hero 组件都用同一份，别各写一个。
import { DEFAULT_CHAT_MODE, type ChatMode } from "@/components/ChatPanel/modes";
import { useSessionNames } from "./useSessionNames";
import { useSessionWorkspaces } from "./useSessionWorkspaces";
import { disposeSession, getLastDispatchedPrompt, stopSessionById } from "./useChatSession";

/**
 * 聊天区多 tab + 任意分屏的状态层（模块级 reactive 单例，同 useSessionState 风格）。
 *
 * 树操作本体在 paneLayout/tree.ts（纯函数）；这里管三件事：
 *   1. 把树包成 reactive、维护 focusedGroupId、导出 activeSessionId 给全体下游
 *      （右面板 / 权限弹窗 / 标题栏 / 侧栏高亮 —— 语义与旧的单一 activeSessionId 一致）
 *   2. 预览 tab 语义（见 openSession 注释，用户逐字确认过的行为）
 *   3. 快照进出口（serialize/restore），持久化落盘由 paneLayout/persistence.ts 负责
 *      —— 本文件不 import Tauri，保持可脱离宿主单测
 */

interface LayoutState {
  root: PaneNode;
  focusedGroupId: string;
  /**
   * 零 tab 欢迎态（hero）选定的「下一新会话归属」：hero 点归属选择器改的是它
   * 而不是活动工作区——选归属 ≠ 切工作区。首个空白 tab 创建时由调用方取用
   * （openBlankTab 的 pendingWs），取用后即清。不落盘（快照恢复与此无关）。
   */
  defaultWs?: TabItem["pendingWs"] | null;
  /**
   * 欢迎态的下一会话模式；空白 tab 保存 pendingProfile 和 pendingWs，
   * 已启动会话由 Host 档案中的能力配置和工作区归属共同识别。
   * 此意图不落盘，reset 时恢复默认。
   */
  chatMode: ChatMode;
}

/** 初始/兜底状态：空根组（零会话欢迎态——无 tab 栏，居中 hero 输入区）。 */
function emptyState(): LayoutState {
  const root = createEmptyRoot();
  // 新建对话页默认「日常」（spec 2026-09-20）。这是全新安装的第一屏。
  return { root, focusedGroupId: root.id, chatMode: DEFAULT_CHAT_MODE };
}

const layout = reactive<LayoutState>(emptyState());

/** 最近打开的工作区（最近激活或新开始的会话所属工作区；标签/终端/页面/应用/窄标签都不更新）。 */
export interface WorkspaceRef {
  wsKey: string;
  wsPath: string;
  label: string;
}
const recentWorkspace = ref<WorkspaceRef | null>(null);

function workspaceRefOf(wsKey: string, wsPath: string): WorkspaceRef {
  return { wsKey, wsPath, label: workspaceDisplayName(wsPath) };
}

function updateRecentWorkspaceFromSession(sessionId: string | null) {
  if (!sessionId) return;
  const ws = useSessionWorkspaces().workspaceOf(sessionId);
  if (ws?.wsPath) recentWorkspace.value = workspaceRefOf(ws.wsKey, ws.wsPath);
}

/** 任意中标签归属的工作区快照（会话读注册表/创建时绑定，其余标签读标签字段）。 */
export function tabWorkspaceOf(tab: TabItem | null | undefined): WorkspaceRef | null {
  if (!tab) return null;
  if (isSessionTab(tab)) {
    if (tab.sessionId) {
      const ws = useSessionWorkspaces().workspaceOf(tab.sessionId);
      if (ws?.wsPath) return workspaceRefOf(ws.wsKey, ws.wsPath);
    }
    if (tab.pendingWs?.wsPath) return workspaceRefOf(tab.pendingWs.wsKey, tab.pendingWs.wsPath);
    return null;
  }
  if (tab.wsPath) return workspaceRefOf(tab.wsKey ?? "", tab.wsPath);
  return null;
}

/** 某个分屏组的当前工作区：激活标签的归属优先，否则组内第一个有归属的标签。 */
export function groupWorkspaceOf(group: GroupNode | null | undefined): WorkspaceRef | null {
  if (!group) return null;
  const active = group.tabs.find((t) => t.id === group.activeTabId);
  const fromActive = tabWorkspaceOf(active);
  if (fromActive) return fromActive;
  for (const t of group.tabs) {
    const ws = tabWorkspaceOf(t);
    if (ws) return ws;
  }
  return null;
}

function recomputeRecentWorkspace() {
  const groups = listGroups(layout.root);
  const focused = groups.find((g) => g.id === layout.focusedGroupId);
  const active = focused?.tabs.find((t) => t.id === focused.activeTabId);
  const activeWs = active && isSessionTab(active) ? tabWorkspaceOf(active) : null;
  if (activeWs) {
    recentWorkspace.value = activeWs;
    return;
  }
  for (let gi = groups.length - 1; gi >= 0; gi -= 1) {
    for (let ti = groups[gi].tabs.length - 1; ti >= 0; ti -= 1) {
      const tab = groups[gi].tabs[ti];
      if (!isSessionTab(tab) || !tab.sessionId) continue;
      const ws = tabWorkspaceOf(tab);
      if (ws) {
        recentWorkspace.value = ws;
        return;
      }
    }
  }
}

const { state: sessionState } = useSessionState();

/**
 * 「已启动」判定：进程存活（状态非 stopped），或本次运行中派发过消息（进程后来
 * 死了也算启动过）。只看过历史不算——点开旧会话看记录仍是预览 tab，可被覆盖。
 */
function defaultIsStarted(sid: string): boolean {
  const st = sessionState[sid];
  return (st !== undefined && st !== "stopped") || !!getLastDispatchedPrompt(sid);
}
let isStarted = defaultIsStarted;

function focusedGroup(): GroupNode {
  const g = findGroup(layout.root, layout.focusedGroupId);
  if (g) return g;
  // 防御：聚焦引用失效（不应发生）→ 回落到视觉序第一个组
  const first = listGroups(layout.root)[0];
  layout.focusedGroupId = first.id;
  return first;
}

/** 聚焦组的激活 tab（无 tab 时 null）。 */
function focusedTab(): TabItem | null {
  const g = focusedGroup();
  return g.tabs.find((t) => t.id === g.activeTabId) ?? null;
}

/**
 * 任意 tab 的归属 key（"" = 无归属）。**唯一实现**：活着的会话问会话工作区注册表
 * （发送后 tab 的 pendingWs 会被 promote 路径删掉，只看它会把日常会话误判成工程），
 * 空白 tab 才看创建时绑的 pendingWs。PaneGroup 的 currentMode 也走这里，别各写一份。
 */
export function tabWsKeyOf(tab: TabItem | null): string {
  if (!tab) return "";
  if (!isSessionTab(tab)) return tab.wsKey ?? "";
  if (tab.sessionId) return useSessionWorkspaces().workspaceOf(tab.sessionId)?.wsKey ?? "";
  return tab.pendingWs?.wsKey ?? "";
}

/** 所有 UI 共用的模式判定：能力档案优先，旧会话仍按工作区派生。 */
export function chatModeOf(tab: TabItem | null, fallback: ChatMode): ChatMode {
  if (!tab) return fallback;
  const sid = viewSessionOf(tab);
  const profile = sid ? useSessionProfiles().profiles[sid] : tab.pendingProfile;
  if (profile === "chat") return "chat";
  return isDailyKey(tabWsKeyOf(tab)) ? "daily" : "project";
}
watch(() => viewSessionOf(focusedTab()), sid => {
  if (sid) void useSessionProfiles().ensure(sid).catch(e => console.warn("读取会话能力失败", e));
}, { immediate: true });

/** 树被换根/规范化后的统一收尾：空树兜底空根组（欢迎态）+ 修正聚焦引用。 */
function commitRoot(newRoot: PaneNode | null) {
  layout.root = newRoot ?? createEmptyRoot();
  if (!findGroup(layout.root, layout.focusedGroupId)) {
    layout.focusedGroupId = listGroups(layout.root)[0].id;
  }
}

function activateTab(group: GroupNode, tabId: string) {
  group.activeTabId = tabId;
  layout.focusedGroupId = group.id;
  if (!mruFrozen) touchMru(tabId);
  const tab = group.tabs.find((t) => t.id === tabId);
  if (tab && isSessionTab(tab) && tab.sessionId) updateRecentWorkspaceFromSession(tab.sessionId);
}

// ── MRU 切换（OS Alt+Tab 语义）────────────────────────────────────────────────
// 全局按「最近使用」排序的 tab 栈：按住 Ctrl 连按 Tab 沿栈回溯（回溯期间冻结
// 栈序），松开 Ctrl 提交——快速按一次即在最近两个会话间往返。栈里只存 tab id，
// 已关闭的 tab 在取用时惰性过滤，不做同步清理。

const MRU_CAP = 64;
const mru: string[] = [];
let mruFrozen = false;
let mruWalk: { list: string[]; pointer: number } | null = null;

function touchMru(tabId: string) {
  const i = mru.indexOf(tabId);
  if (i !== -1) mru.splice(i, 1);
  mru.unshift(tabId);
  if (mru.length > MRU_CAP) mru.length = MRU_CAP;
}

export function usePaneLayout() {
  /**
   * 打开会话（侧栏单击 / 标题栏 / 通知横幅 / 搜索面板统一入口）。
   *
   * 语义（用户确认）：
   * - 全局唯一：已在任何组打开 → 聚焦过去，不新开不覆盖
   * - 目标未启动且聚焦组有预览 tab → 覆盖预览 tab 的内容
   * - 否则新增 tab；目标未启动 → 该 tab 成为本组预览 tab，已启动 → 固定 tab
   */
  function openSession(sessionId: string) {
    const existing = findTabBySession(layout.root, sessionId);
    if (existing) {
      // 点的是这个 tab 自己的会话：钻在子会话里的话退回来
      delete existing.tab.drillChildId;
      activateTab(existing.group, existing.tab.id);
      return;
    }
    // 子会话不单独占 tab：打开父会话的 tab 并钻进去（spec §13）
    const parent = useSubsessions().parentIdOf(sessionId);
    if (parent) {
      openSubsession(sessionId);
      return;
    }
    const group = focusedGroup();
    if (!isStarted(sessionId) && group.previewTabId) {
      const preview = group.tabs.find((t) => t.id === group.previewTabId);
      if (preview) {
        const oldSid = preview.sessionId; // 改绑前取：旧会话 tab 无声落下，需收口
        preview.sessionId = sessionId;
        delete preview.drillChildId;
        delete preview.pendingName;
        delete preview.pendingWs; // 改绑已存在会话：归属走注册表，空白快照作废
        activateTab(group, preview.id);
        updateRecentWorkspaceFromSession(sessionId);
        retireSilentSession(oldSid);
        return;
      }
    }
    const tab = createTab(sessionId);
    group.tabs.push(tab);
    if (!isStarted(sessionId)) group.previewTabId = tab.id;
    activateTab(group, tab.id);
  }

  /** 新建会话（Ctrl+N / 侧栏按钮）：空白面板天然未启动，走预览语义。
   *  pendingWs = 创建时的工作区归属快照（创建时绑定），首发时种进注册表。 */
  function openBlankTab(pendingName: string, pendingWs?: TabItem["pendingWs"]) {
    const group = focusedGroup();
    const preview = group.previewTabId
      ? group.tabs.find((t) => t.id === group.previewTabId)
      : undefined;
    if (preview) {
      const oldSid = preview.sessionId; // 改绑前取：旧会话 tab 无声落下，需收口
      preview.sessionId = null;
      delete preview.drillChildId;
      preview.pendingName = pendingName;
      preview.pendingProfile = layout.chatMode === "chat" ? "chat" : "assistant";
      // 复用预览 tab = 换一个空白面板：归属快照跟着换绑（无新快照则清除旧绑定）
      if (pendingWs) preview.pendingWs = pendingWs;
      else delete preview.pendingWs;
      activateTab(group, preview.id);
      retireSilentSession(oldSid);
      return;
    }
    const tab = createTab(null, pendingName, pendingWs);
    tab.pendingProfile = layout.chatMode === "chat" ? "chat" : "assistant";
    group.tabs.push(tab);
    group.previewTabId = tab.id;
    activateTab(group, tab.id);
  }

  /** hero 归属选择改写空白 tab 的归属快照。已启动（sessionId 非空）禁止——归属
   *  已种进注册表，改 pendingWs 是无效动作。选归属不切工作区。 */
  function setTabPendingWs(tabId: string, ws: TabItem["pendingWs"]) {
    const hit = findTabById(layout.root, tabId);
    if (!hit || hit.tab.sessionId) return;
    hit.tab.pendingWs = ws;
  }

  /** hero（零 tab）归属：作用于紧随其后的第一个新会话；openBlankTab 消费后由
   *  调用方 setDefaultWs(null) 清除。 */
  function setDefaultWs(ws: TabItem["pendingWs"] | null) {
    layout.defaultWs = ws ?? null;
  }

  /** 更新新会话模式意图，并同步当前空白 tab 的能力配置。 */
  function setChatMode(mode: ChatMode) {
    layout.chatMode = mode;
    const tab = focusedTab();
    if (tab && !tab.sessionId) tab.pendingProfile = mode === "chat" ? "chat" : "assistant";
  }

  /** 侧栏右键「在新标签页打开」：显式动作，无论启动与否都开固定 tab。 */
  function openSessionInNewTab(sessionId: string) {
    const existing = findTabBySession(layout.root, sessionId);
    if (existing) {
      activateTab(existing.group, existing.tab.id);
      return;
    }
    const group = focusedGroup();
    const tab = createTab(sessionId);
    group.tabs.push(tab);
    activateTab(group, tab.id);
  }

  /** 侧栏右键「在右侧/下方分屏打开」。已打开 → 全局唯一优先，只聚焦不拆分。 */
  function openSessionInSplit(sessionId: string, direction: Direction) {
    const existing = findTabBySession(layout.root, sessionId);
    if (existing) {
      activateTab(existing.group, existing.tab.id);
      return;
    }
    // 空根组（欢迎态）上没有可分的内容：退化为直接开进空组
    if (focusedGroup().tabs.length === 0) {
      openSession(sessionId);
      return;
    }
    const res = splitGroup(layout.root, layout.focusedGroupId, direction, false);
    if (!res) return;
    // 空组约定：splitGroup(moveActiveTab=false) 返回的新组必须立刻塞 tab
    const tab = createTab(sessionId);
    res.newGroup.tabs.push(tab);
    res.newGroup.activeTabId = tab.id;
    if (!isStarted(sessionId)) res.newGroup.previewTabId = tab.id;
    commitRoot(res.root);
    layout.focusedGroupId = res.newGroup.id;
    updateRecentWorkspaceFromSession(sessionId);
  }

  /**
   * 打开子会话 = 在父会话的 tab 里钻进去（子会话设计 spec §13）。子会话不单独占 tab：
   * tab 的 × 一直表示「关掉这个会话」，「看一眼子会话」不该只剩这一个出口。
   * - 子会话自己已经占着一个 tab（旧布局恢复出来的）→ 聚焦过去；
   * - 父会话已有 tab → 激活它并钻进去；没有 → 先照常打开父会话再钻；
   * - 不知道父会话（还没回种）→ 退化成普通打开。
   */
  function openSubsession(childId: string) {
    const own = findTabBySession(layout.root, childId);
    if (own) {
      activateTab(own.group, own.tab.id);
      return;
    }
    const parent = useSubsessions().parentIdOf(childId);
    if (!parent) {
      openSessionInNewTab(childId);
      return;
    }
    let hit = findTabBySession(layout.root, parent);
    if (!hit) {
      openSession(parent);
      hit = findTabBySession(layout.root, parent);
      if (!hit) return;
    }
    hit.tab.drillChildId = childId;
    activateTab(hit.group, hit.tab.id);
  }

  /** ← 返回：从子会话回到这个 tab 自己的会话。 */
  function drillOut(tabId: string) {
    const hit = findTabById(layout.root, tabId);
    if (!hit) return;
    delete hit.tab.drillChildId;
    activateTab(hit.group, hit.tab.id);
  }

  /** tab 右键/快捷键「拆分」：激活 tab 移入新组（组内只剩 1 个 tab 时新组给空白面板）。 */
  function splitFocusedGroup(direction: Direction, groupId?: string) {
    // 空根组（欢迎态）上没有可拆的内容
    const target = findGroup(layout.root, groupId ?? layout.focusedGroupId);
    if (!target || target.tabs.length === 0) return;
    const res = splitGroup(layout.root, target.id, direction, true);
    if (!res) return;
    commitRoot(res.root);
    layout.focusedGroupId = res.newGroup.id;
  }

  /** 预览改绑无声落下的旧会话收口：与 closeTab 同语义——已启动先 stop（防孤儿
   *  sidecar 不可见不可达），再 disposeSession 释放前端内存。fire-and-forget
   *  （openSession 是同步函数，stop 异步等命令送达即可）。oldSid 为空（空白预览）no-op。
   *  送达失败只留痕：预览 tab 已被新会话顶替，没有"保留原 tab"这个选项。 */
  function retireSilentSession(oldSid: string | null): void {
    if (!oldSid) return;
    if (isStarted(oldSid)) {
      void stopSessionById(oldSid).then((delivered) => {
        if (!delivered) console.warn(`[paneLayout] 隐式收口 ${oldSid}：停止命令未送达`);
      });
    }
    disposeSession(oldSid);
  }

  /** 关闭 tab：先停止会话进程再移除布局（"关闭即停止"合并语义），移除后
   *  disposeSession 彻底收口前端状态（删 store + per-sid 字典 + 标记拦截延迟事件）。
   *  async 以 await stopSessionById——stop_chat_session 只是往 sidecar stdin 写一行
   *  命令即返回（毫秒级，不等 worker 退出），所以 await 几乎无成本，且能确认命令送达
   *  才移除 tab。stop 失败 = tab 仍在 = 不 dispose，保持一致性（用户可再点一次关闭）。
   *
   *  **不按 sessionState 跳过停止**：前端状态只是镜像——重载后恢复的标签根本没有状态、
   *  被标成 stopped 的会话进程也可能还活着，跳过就等于把 claude.exe 留成孤儿
   *  （2026-09-17 实锤）。stop_chat_session 幂等（sidecar 找不到 worker 就 no-op），
   *  多送一次的代价只是一行 stdin。空白 tab（无 sid）不送。
   *  所有关闭入口（X / 中键 / 右键"关闭" / Ctrl+W / "关闭其他"）都走这里，单点一致。 */
  async function closeTab(groupId: string, tabId: string) {
    const group = findGroup(layout.root, groupId);
    const tab = group?.tabs.find((t) => t.id === tabId);
    const sid = tab && isSessionTab(tab) ? tab.sessionId : null;
    if (sid && !(await stopSessionById(sid))) {
      console.warn(`[paneLayout] ${sid} 的停止命令未送达，保留标签页（进程可能还活着）`);
      return;
    }
    commitRoot(removeTab(layout.root, groupId, tabId));
    if (sid) disposeSession(sid);
  }

  /** 关闭聚焦组的激活 tab（Ctrl+W）。fire-and-forget：closeTab 内部仍完整执行
   *  await stop → remove，键盘快捷键语义与点 X 一致。 */
  function closeActiveTab() {
    const group = focusedGroup();
    if (group.activeTabId) void closeTab(group.id, group.activeTabId);
  }

  /** 关闭其他 tab：对每个非激活 tab 串行 closeTab（各自"存活则先停"），再固定激活 tab。
   *  串行而非并行：3-5 个 tab 各一次 stdin 写入（十几毫秒），顺序确定、可控。 */
  async function closeOtherTabs(groupId: string, tabId: string) {
    const group = findGroup(layout.root, groupId);
    if (!group || !group.tabs.some((t) => t.id === tabId)) return;
    const toClose = group.tabs.filter((t) => t.id !== tabId);
    for (const t of toClose) {
      await closeTab(group.id, t.id);
    }
    group.activeTabId = tabId;
    if (group.previewTabId !== tabId) group.previewTabId = null;
  }

  /** 会话被删除（侧栏删除动作）：关掉对应 tab。删除流程已先 stopChatSession，
   *  closeTab 会再送一次（幂等——sidecar 找不到 worker 就 no-op，见其注释：
   *  前端状态不作判据）。async 以把"停止命令没送达 → tab 保留"的结果交给调用方，
   *  调用点用 `void` 表达"不等"语义。 */
  async function closeSessionTab(sessionId: string): Promise<void> {
    // 被删的是正被钻着看的子会话：退回父会话（tab 属于父会话，不关）
    for (const g of listGroups(layout.root)) {
      for (const t of g.tabs) if (t.drillChildId === sessionId) delete t.drillChildId;
    }
    const hit = findTabBySession(layout.root, sessionId);
    if (hit) await closeTab(hit.group.id, hit.tab.id);
  }

  /** 预览转正：会话启动（首次派发消息）或双击 tab 时调用。 */
  function promoteTab(sessionId: string) {
    const hit = findTabBySession(layout.root, sessionId);
    if (hit && hit.group.previewTabId === hit.tab.id) hit.group.previewTabId = null;
  }

  function promoteTabById(groupId: string, tabId: string) {
    const group = findGroup(layout.root, groupId);
    if (group && group.previewTabId === tabId) group.previewTabId = null;
  }

  /** 空白 tab 首次发消息：绑定现场生成的临时 session id。 */
  function bindSession(tabId: string, sessionId: string) {
    const hit = findTabById(layout.root, tabId);
    if (!hit) return;
    const pendingWs = hit.tab.pendingWs;
    hit.tab.sessionId = sessionId;
    delete hit.tab.pendingProfile;
    delete hit.tab.pendingWs; // 归属已种进注册表（sendMessage seed），tab 不留冗余
    useNarrowTabs().bindPendingSession(tabId, sessionId);
    if (pendingWs?.wsPath && !useSessionWorkspaces().workspaceOf(sessionId)) {
      useSessionWorkspaces().setWorkspace(sessionId, { wsKey: pendingWs.wsKey, wsPath: pendingWs.wsPath });
    }
    updateRecentWorkspaceFromSession(sessionId);
  }

  /** SDK session_init 确认真实 id：临时 id → 真实 id（App.vue 的 onSessionCreated 里调）。 */
  function rebindSession(oldSessionId: string, newSessionId: string) {
    const hit = findTabBySession(layout.root, oldSessionId);
    if (hit) hit.tab.sessionId = newSessionId;
    useNarrowTabs().rebindSession(oldSessionId, newSessionId);
    updateRecentWorkspaceFromSession(newSessionId);
  }

  /** 会话开始（session_init/定名后）：刷新「最近打开的工作区」。 */
  function noteSessionStarted(sessionId: string) {
    updateRecentWorkspaceFromSession(sessionId);
  }

  // ── 通用中标签操作（终端 / 页面 / 应用 / 一级视图）─────────────────────────

  function resolveTargetGroup(opts: { ownerTabId?: string | null; groupId?: string | null } = {}): GroupNode {
    if (opts.groupId) {
      const g = findGroup(layout.root, opts.groupId);
      if (g) return g;
    }
    if (opts.ownerTabId) {
      const hit = findTabById(layout.root, opts.ownerTabId);
      if (hit) return hit.group;
    }
    return focusedGroup();
  }

  /** 往某组追加一张非会话中标签并激活（不负责去重/单实例策略，由调用方按目录表裁决）。 */
  function addMediumTab(
    kind: Exclude<MediumTabKind, "session">,
    fields: Partial<TabItem> = {},
    opts: { ownerTabId?: string | null; groupId?: string | null; activate?: boolean } = {},
  ): { tab: TabItem; group: GroupNode } {
    const group = resolveTargetGroup(opts);
    const hadActive = !!group.activeTabId && group.tabs.some((t) => t.id === group.activeTabId);
    const tab = createMediumTab(kind, fields);
    group.tabs.push(tab);
    if (opts.activate !== false || !hadActive) {
      group.activeTabId = tab.id;
      layout.focusedGroupId = group.id;
      touchMru(tab.id);
    }
    return { tab, group };
  }

  /** 打开一级视图（市场 / 观测台 / 资料库 / 自动化）：策略来自目录表（当前为单实例）。 */
  function openViewTab(
    kind: MediumViewKind,
    opts: { ownerTabId?: string | null; groupId?: string | null; fields?: Partial<TabItem> } = {},
  ): string {
    const spec = MEDIUM_KIND_SPECS[kind];
    if (spec.openMode === "single") {
      for (const g of listGroups(layout.root)) {
        const existing = g.tabs.find((t) => tabKind(t) === kind);
        if (existing) {
          activateTab(g, existing.id);
          return existing.id;
        }
      }
    }
    const { tab } = addMediumTab(kind, { title: spec.label, ...opts.fields }, opts);
    return tab.id;
  }

  function findMediumTab(kind: MediumTabKind): { group: GroupNode; tab: TabItem } | null {
    for (const g of listGroups(layout.root)) {
      const tab = g.tabs.find((t) => tabKind(t) === kind);
      if (tab) return { group: g, tab };
    }
    return null;
  }

  function findTab(tabId: string) {
    return findTabById(layout.root, tabId);
  }

  function hasTab(tabId: string): boolean {
    return !!findTabById(layout.root, tabId);
  }

  function hasSessionTab(sessionId: string): boolean {
    return !!findTabBySession(layout.root, sessionId);
  }

  /** 更新非会话中标签的展示基名（终端 shell 名 / 页面标题等）。 */
  function setMediumTabTitle(tabId: string, title: string) {
    const hit = findTabById(layout.root, tabId);
    if (hit && !isSessionTab(hit.tab)) hit.tab.title = title;
  }

  /** 更新非会话中标签的程序实时标题（终端 OSC 0/2）；空串清除、回退 title。 */
  function setMediumTabLiveTitle(tabId: string, title: string) {
    const hit = findTabById(layout.root, tabId);
    if (!hit || isSessionTab(hit.tab)) return;
    if (title) hit.tab.liveTitle = title;
    else delete hit.tab.liveTitle;
  }

  function updateMediumTab(tabId: string, patch: Partial<TabItem>) {
    const hit = findTabById(layout.root, tabId);
    if (hit) Object.assign(hit.tab, patch);
  }

  /** 拖拽落点：左/右边缘分屏（单组）或并入相邻组（多组）；中间/已有组 = 移动或只激活。 */
  function moveTab(
    tabId: string,
    opts: { placement: "left" | "center" | "right" | "existing"; targetGroupId?: string | null },
  ) {
    const hit = findTabById(layout.root, tabId);
    if (!hit) return;
    const sourceGroupId = hit.group.id;
    const placement = opts.placement;
    const groups = listGroups(layout.root);
    let result: { root: PaneNode; focusGroupId: string } | null = null;

    if (placement === "left" || placement === "right") {
      if (groups.length >= 2) {
        const targetId = opts.targetGroupId ?? (placement === "left" ? groups[0].id : groups[groups.length - 1].id);
        result = targetId === sourceGroupId
          ? { root: layout.root, focusGroupId: sourceGroupId }
          : moveTabToGroup(layout.root, tabId, targetId);
      } else {
        result = splitTabOut(layout.root, tabId, placement);
      }
      if (result && result.root === layout.root && result.focusGroupId === sourceGroupId) {
        hit.group.activeTabId = tabId;
        layout.focusedGroupId = sourceGroupId;
        return;
      }
    } else if (placement === "existing" || (placement === "center" && opts.targetGroupId)) {
      const targetId = opts.targetGroupId ?? sourceGroupId;
      result = moveTabToGroup(layout.root, tabId, targetId);
    } else {
      // 单组内落在中心 = 只激活
      hit.group.activeTabId = tabId;
      layout.focusedGroupId = sourceGroupId;
      if (!mruFrozen) touchMru(tabId);
      return;
    }

    if (!result) return;
    commitRoot(result.root);
    layout.focusedGroupId = result.focusGroupId;
    const target = findGroup(layout.root, result.focusGroupId);
    if (target) {
      const moved = target.tabs.find((t) => t.id === tabId);
      if (moved) target.activeTabId = tabId;
    }
    if (!mruFrozen) touchMru(tabId);
  }

  /** 取走空白面板预起的名字（一次性），App.vue 落盘会话元数据时用。 */
  function takePendingName(sessionId: string): string {
    const hit = findTabBySession(layout.root, sessionId);
    if (!hit || hit.tab.pendingName === undefined) return "";
    const name = hit.tab.pendingName;
    delete hit.tab.pendingName;
    return name;
  }

  function focusGroup(groupId: string) {
    if (findGroup(layout.root, groupId)) layout.focusedGroupId = groupId;
  }

  function setActiveTab(groupId: string, tabId: string) {
    const group = findGroup(layout.root, groupId);
    if (group && group.tabs.some((t) => t.id === tabId)) activateTab(group, tabId);
  }

  /**
   * MRU 切换步进（Ctrl+Tab / Ctrl+Shift+Tab，OS Alt+Tab 语义，跨组全局）。
   * 首次按下开始回溯（冻结 MRU 栈序），后续按键沿列表走；松开 Ctrl 时
   * 调 endMruSwitch 提交。已关闭 tab 惰性过滤。
   */
  function mruSwitch(delta: 1 | -1) {
    if (!mruWalk) {
      const currentId = focusedGroup().activeTabId;
      const valid = (id: string) => !!findTabById(layout.root, id);
      const seen = new Set<string>(currentId ? [currentId] : []);
      const list: string[] = currentId ? [currentId] : [];
      for (const id of mru) {
        if (!seen.has(id) && valid(id)) {
          seen.add(id);
          list.push(id);
        }
      }
      // MRU 栈没盖到的 tab（如恢复布局后从未点过的）按视觉序垫底，保证全部可达
      for (const g of listGroups(layout.root)) {
        for (const t of g.tabs) {
          if (!seen.has(t.id)) {
            seen.add(t.id);
            list.push(t.id);
          }
        }
      }
      if (list.length < 2) return;
      mruWalk = { list, pointer: 0 };
      mruFrozen = true;
    }
    const { list } = mruWalk;
    mruWalk.pointer = (mruWalk.pointer + delta + list.length) % list.length;
    const hit = findTabById(layout.root, list[mruWalk.pointer]);
    if (hit) activateTab(hit.group, hit.tab.id);
  }

  /** 结束 MRU 回溯（Ctrl 松开）：解冻栈序并把落点提到栈顶。 */
  function endMruSwitch() {
    if (!mruWalk) return;
    mruWalk = null;
    mruFrozen = false;
    const currentId = focusedGroup().activeTabId;
    if (currentId) touchMru(currentId);
  }

  function setSizes(splitId: string, sizes: number[]) {
    setSplitSizes(layout.root, splitId, sizes);
  }

  /** 整体重置为空根组（工作区无快照可恢复时 → 零会话欢迎态）。 */
  function reset() {
    const s = emptyState();
    layout.root = s.root;
    layout.focusedGroupId = s.focusedGroupId;
    recentWorkspace.value = null;
  }

  function serialize(): LayoutSnapshot | null {
    const { names } = useSessionNames();
    const { workspaceOf } = useSessionWorkspaces();
    return toSnapshot(layout.root, layout.focusedGroupId, (sid) => {
      const ws = workspaceOf(sid);
      return {
        ...(names[sid] ? { name: names[sid] } : {}),
        ...(ws ? { wsKey: ws.wsKey, wsPath: ws.wsPath } : {}),
      };
    });
  }

  /** 快照恢复；结构非法/剔除后为空 → 回退空白布局。返回是否成功恢复。 */
  function restore(snapshot: LayoutSnapshot, validSessionIds?: ReadonlySet<string>): boolean {
    const restored = restoreSnapshot(snapshot, validSessionIds);
    if (!restored) {
      reset();
      return false;
    }
    layout.root = restored.root;
    layout.focusedGroupId = restored.focusedGroupId;
    // 恢复的 tab 一律非预览（tree 层设计），但若聚焦组激活 tab
    // 的会话未启动，把它标回预览 tab——否则 openSession 预览覆盖
    // 逻辑对未启动会话不生效，每次点击侧栏都会新建 tab。
    const fg = findGroup(layout.root, layout.focusedGroupId);
    if (fg && fg.activeTabId) {
      const activeTab = fg.tabs.find(t => t.id === fg.activeTabId);
      if (activeTab?.sessionId && !isStarted(activeTab.sessionId)) {
        fg.previewTabId = fg.activeTabId;
      }
    }
    recomputeRecentWorkspace();
    return true;
  }

  return {
    /** 只读浏览布局树用（渲染层）；变更一律走下面的操作函数 */
    layout,
    /** 聚焦组激活 tab 的 session id（"" = 空白面板 / 当前不是会话标签）——全体下游的「当前会话」 */
    activeSessionId: computed(() => {
      const g = findGroup(layout.root, layout.focusedGroupId) ?? listGroups(layout.root)[0];
      const tab = g.tabs.find((t) => t.id === g.activeTabId);
      return viewSessionOf(tab) ?? "";
    }),
    /** 侧栏会话高亮：只看当前激活标签是不是会话标签（激活终端/页面/应用/一级视图时不亮）。 */
    highlightedSessionId: computed(() => {
      const g = findGroup(layout.root, layout.focusedGroupId) ?? listGroups(layout.root)[0];
      const tab = g.tabs.find((t) => t.id === g.activeTabId);
      return tab && isSessionTab(tab) ? (viewSessionOf(tab) ?? "") : "";
    }),
    /** 聚焦组激活 tab 若是某类一级视图则返回其 kind，否则 null（侧栏视图节点高亮用）。 */
    activeViewKind: computed<MediumViewKind | null>(() => {
      const g = findGroup(layout.root, layout.focusedGroupId) ?? listGroups(layout.root)[0];
      const tab = g.tabs.find((t) => t.id === g.activeTabId);
      if (!tab || isSessionTab(tab)) return null;
      const kind = tabKind(tab);
      return isMediumViewKind(kind) ? kind : null;
    }),
    /** 聚焦组激活 tab 的工作区归属 key（"" = 无归属 / 欢迎态）。 */
    activeTabWsKey: computed(() => tabWsKeyOf(focusedTab())),
    activeChatMode: computed(() => chatModeOf(focusedTab(), layout.chatMode)),
    /** 是否一个 tab 都没有（零会话欢迎态）——此时欢迎页本身就是新建会话页，
     *  「新建会话」动作（Ctrl+N / 侧栏 +）应 no-op，不再开冗余空白 tab */
    hasAnyTab: computed(() => listGroups(layout.root).some((g) => g.tabs.length > 0)),
    /** 当前打开的中标签涉及的不同工作区（用于多工作区时的标签后缀与标题栏）。 */
    distinctWorkspaces: computed<WorkspaceRef[]>(() => {
      const seen = new Map<string, WorkspaceRef>();
      for (const g of listGroups(layout.root)) {
        for (const t of g.tabs) {
          const ws = tabWorkspaceOf(t);
          if (!ws) continue;
          const key = ws.wsKey || ws.wsPath;
          if (!seen.has(key)) seen.set(key, ws);
        }
      }
      return [...seen.values()];
    }),
    recentWorkspace: computed(() => recentWorkspace.value),
    openSession,
    openBlankTab,
    setTabPendingWs,
    setDefaultWs,
    setChatMode,
    openSessionInNewTab,
    openSessionInSplit,
    openSubsession,
    drillOut,
    splitFocusedGroup,
    closeTab,
    closeActiveTab,
    closeOtherTabs,
    closeSessionTab,
    promoteTab,
    promoteTabById,
    bindSession,
    rebindSession,
    noteSessionStarted,
    takePendingName,
    focusGroup,
    setActiveTab,
    addMediumTab,
    openViewTab,
    findMediumTab,
    findTab,
    hasTab,
    hasSessionTab,
    setMediumTabTitle,
    setMediumTabLiveTitle,
    updateMediumTab,
    moveTab,
    mruSwitch,
    endMruSwitch,
    setSizes,
    reset,
    serialize,
    restore,
  };
}

/** 仅测试用：重置单例状态；可注入「已启动」判定（缺省恢复真实实现）。 */
export function __resetPaneLayoutForTest(startedProbe?: (sid: string) => boolean) {
  const s = emptyState();
  layout.root = s.root;
  layout.focusedGroupId = s.focusedGroupId;
  layout.defaultWs = null;
  layout.chatMode = DEFAULT_CHAT_MODE;
  recentWorkspace.value = null;
  isStarted = startedProbe ?? defaultIsStarted;
  mru.length = 0;
  mruFrozen = false;
  mruWalk = null;
}
