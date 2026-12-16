<script setup lang="ts">
import { computed, inject, ref, watch, type Ref } from "vue";
import { api, type SessionHandoff } from "@aide/sdk/api";
import ChatPanel from "../ChatPanel/ChatPanel.vue";
import PaneTabBar from "./PaneTabBar.vue";
import BtwPanel from "../BtwPanel.vue";
import TerminalPane from "../term/TerminalPane.vue";
import BrowserPage from "../Browser/BrowserPage.vue";
import AppPanel from "../apps/AppPanel.vue";
import MarketplaceTab from "../marketplace/MarketplaceTab.vue";
import MemoryObservatory from "../MemoryObservatory/MemoryObservatory.vue";
import KnowledgeBase from "../KnowledgeBase/KnowledgeBase.vue";
import AutomationMain from "../automation/AutomationMain.vue";
import { chatModeOf, tabWorkspaceOf, usePaneLayout } from "../../composables/usePaneLayout";
import { useTabOpeners, type SessionOpenAction } from "../../composables/useTabOpeners";
import { useApps } from "../../composables/useApps";
import { useChatSession, type SendOptions } from "../../composables/useChatSession";
import type { PermissionRuleDraft } from "../../types/permissions";
import { useContextMenu } from "../../composables/useContextMenu";
import { useSessionWorkspaces } from "../../composables/useSessionWorkspaces";
import { useWorkspaces } from "../../composables/useWorkspaces";
import {
  dailyWorkspaceBind,
  ensureDailyWorkspace,
  isDailyKey,
} from "@aide/sdk/utils/dailyWorkspace";
import { useSessionProfiles } from "@aide/sdk/composables/useSessionProfiles";
import type { ChatMode } from "../ChatPanel/modes";
import { paneTabMenuItems } from "../../menus/contextMenus";
import { WORKSPACE_PATH_KEY, OPEN_SETTINGS_KEY } from "./keys";
import { pickProjectWorkspace } from "./projectWorkspace";
import {
  isSessionTab,
  listGroups,
  tabKind,
  viewSessionOf,
  type GroupNode,
  type TabItem,
} from "../../composables/paneLayout/tree";
import type { WorkspaceInfo } from "../../types";

/**
 * 一个分屏组：中标签栏 + 激活标签内容。
 * 会话标签复用同一个 ChatPanel（绑定激活会话标签的 session id）；终端/页面/应用/
 * 一级视图各自渲染并被 v-show 保活（切换标签不丢终端进程/页面状态）。
 */
const props = defineProps<{ group: GroupNode }>();

const pl = usePaneLayout();
const openers = useTabOpeners();
const sidebarApps = useApps();
const { show: showContextMenu } = useContextMenu();
const openSettings = inject(OPEN_SETTINGS_KEY, null);

const focused = computed(() => pl.layout.focusedGroupId === props.group.id);
const activeTab = computed(
  () => props.group.tabs.find((t) => t.id === props.group.activeTabId) ?? null,
);
const activeKind = computed(() => (activeTab.value ? tabKind(activeTab.value) : "session"));
const activeIsSession = computed(() => !activeTab.value || isSessionTab(activeTab.value));

/** 本组供 ChatPanel 使用的会话标签：激活的是会话标签就用它；切去终端/页面时保持上一次的会话标签
 *  （隐藏保活，不随焦点来回换绑 ChatPanel），没有则取组内第一张会话标签。 */
const lastSessionTabId = ref<string | null>(null);
watch(activeTab, (tab) => {
  if (tab && isSessionTab(tab)) lastSessionTabId.value = tab.id;
}, { immediate: true });
const sessionTab = computed<TabItem | null>(() => {
  const a = activeTab.value;
  if (a && isSessionTab(a)) return a;
  return props.group.tabs.find((t) => t.id === lastSessionTabId.value)
    ?? props.group.tabs.find((t) => isSessionTab(t))
    ?? null;
});
/** 本组正在显示的会话：钻进子会话时是子会话（tab 仍属于父会话，见 tree.ts drillChildId）。 */
const sessionIdRef = computed(() => viewSessionOf(sessionTab.value));
const showChat = computed(() => props.group.tabs.length === 0 || activeIsSession.value);
const nonSessionTabs = computed(() => props.group.tabs.filter((t) => !isSessionTab(t)));
const hasSessionPanel = computed(() => props.group.tabs.length === 0 || sessionTab.value !== null);

const handoff = ref<SessionHandoff | null>(null);
watch(sessionIdRef, async (sid, _before, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  handoff.value = null;
  if (!sid) return;
  void useSessionProfiles().ensure(sid).catch(e => console.warn("读取会话能力失败", e));
  try {
    const value = await api.sessionHandoff(sid);
    if (!stale) handoff.value = value;
  } catch (e) { console.warn("读取会话交接来源失败", e); }
}, { immediate: true });

const {
  messages,
  isBusy,
  models,
  currentModel,
  modelSwitchResult,
  currentEffort,
  effortSwitchError,
  contextUsage,
  slashCommands,
  contextCompaction,
  rateLimit,
  providerRateLimits,
  tasks,
  permissionModes,
  currentPermissionMode,
  pendingJumps,
  pendingPermission,
  pendingPermissionCount,
  bgTasks,
  bgDockOpen,
  bgDockSelectedId,
  subagents,
  subagentDockOpen,
  subagentDockSelectedId,
  rollbackText,
  consumeRollbackText,
  sendMessage,
  sendBtw,
  interrupt,
  withdrawQueued,
  setModel,
  setEffort,
  setPermissionMode,
  respondPermission,
} = useChatSession(sessionIdRef);

const workspacePath = inject<Ref<string>>(WORKSPACE_PATH_KEY, ref(""));

const { workspaceOf } = useSessionWorkspaces();
const { activeKey: activeWsKey, workspaces } = useWorkspaces();

function wsSnapshot(): { wsKey: string; wsPath: string } | undefined {
  const wsPath = workspacePath.value;
  const wsKey = activeWsKey.value;
  return wsKey && wsPath ? { wsKey, wsPath } : undefined;
}

function projectWsSnapshot(): { wsKey: string; wsPath: string } | undefined {
  return pickProjectWorkspace(wsSnapshot(), workspaces.value, isDailyKey);
}

const effectiveWorkspacePath = computed(() => {
  const tab = sessionTab.value;
  const sid = viewSessionOf(tab);
  if (sid) return workspaceOf(sid)?.wsPath || workspacePath.value;
  return tab?.pendingWs?.wsPath || pl.layout.defaultWs?.wsPath || workspacePath.value;
});

async function onSend(prompt: string, opts: SendOptions) {
  if (!activeTab.value || !isSessionTab(activeTab.value)) {
    if (props.group.tabs.length === 0) await onNewTab();
  }
  const tab = activeTab.value && isSessionTab(activeTab.value) ? activeTab.value : sessionTab.value;
  if (!tab) return;
  const sid = await sendMessage(prompt, {
    ...opts,
    sessionProfile: currentMode.value === "chat" ? "chat" : "assistant",
    workspace: tab.sessionId ? undefined : (tab.pendingWs ?? wsSnapshot()),
  });
  if (!sid) return;
  if (tab.drillChildId) return;
  if (tab.sessionId !== sid) pl.bindSession(tab.id, sid);
  pl.promoteTab(sid);
}

function onRespondPermission(
  req: { id: string; approved: boolean; answers?: Record<string, string>; nextMode?: string; reason?: string; planExecution?: "subsession" },
  sessionRules?: PermissionRuleDraft[],
) {
  respondPermission(req.id, req.approved, {
    answers: req.answers,
    nextMode: req.nextMode,
    reason: req.reason,
    planExecution: req.planExecution,
    sessionRules,
  });
}

function onBackToParent(parentId: string) {
  const tab = sessionTab.value;
  if (tab?.drillChildId) pl.drillOut(tab.id);
  else pl.openSession(parentId);
}

function onSendBtw(prompt: string) {
  sendBtw(prompt);
}

function onTabContext(tabId: string, x: number, y: number) {
  pl.setActiveTab(props.group.id, tabId);
  showContextMenu(x, y, paneTabMenuItems(props.group.id, tabId));
}

async function onNewTab() {
  pl.focusGroup(props.group.id);
  if (pl.layout.chatMode !== "project") await ensureDailyWorkspace();
  const ws =
    pl.layout.chatMode !== "project"
      ? (dailyWorkspaceBind() ?? undefined)
      : (pl.layout.defaultWs ?? projectWsSnapshot());
  if (pl.layout.defaultWs) pl.setDefaultWs(null);
  pl.openBlankTab(`新会话 ${new Date().toLocaleTimeString()}`, ws);
}

function onPickWorkspace(ws: WorkspaceInfo) {
  if (ws.missing) return;
  const bind = { wsKey: ws.key, wsPath: ws.name };
  const tab = activeTab.value;
  if (tab && isSessionTab(tab) && !tab.sessionId) {
    pl.setTabPendingWs(tab.id, bind);
  } else {
    pl.setDefaultWs(bind);
  }
}

const currentMode = computed<ChatMode>(() =>
  chatModeOf(sessionTab.value, pl.layout.chatMode),
);

async function onPickMode(mode: ChatMode) {
  pl.setChatMode(mode);
  if (mode !== "project") await ensureDailyWorkspace();
  const bind = mode !== "project" ? dailyWorkspaceBind() : projectWsSnapshot();
  const tab = activeTab.value;
  if (tab && isSessionTab(tab) && !tab.sessionId) {
    pl.setTabPendingWs(tab.id, bind ?? undefined);
  } else {
    pl.setDefaultWs(bind ?? null);
  }
}

function onOpenTool(kind: SessionOpenAction) {
  const tab = sessionTab.value;
  if (!tab?.sessionId) return;
  openers.openFromSession(tab.id, kind);
}

function onOpenCard(kind: "terminal" | "page" | "files") {
  const tab = activeTab.value;
  const ownerId = tab && isSessionTab(tab) && !tab.sessionId ? tab.id : null;
  openers.openFromNewSession(ownerId, kind);
}

function appOf(tab: TabItem) {
  return sidebarApps.apps.value.find((a) => a.id === tab.appId) ?? null;
}

function tabWs(tab: TabItem) {
  return tabWorkspaceOf(tab);
}

function closeTab(tabId: string) {
  void pl.closeTab(props.group.id, tabId);
}
</script>

<template>
  <div class="pane-group" :data-group-id="props.group.id" @mousedown.capture="pl.focusGroup(props.group.id)">
    <Transition name="tabbar">
      <PaneTabBar
        v-if="props.group.tabs.length"
        :group="props.group"
        :focused="focused"
        @select="(id: string) => pl.setActiveTab(props.group.id, id)"
        @close="(id: string) => closeTab(id)"
        @promote="(id: string) => pl.promoteTabById(props.group.id, id)"
        @context="onTabContext"
        @new-tab="onNewTab"
      />
    </Transition>
    <div v-if="handoff && activeIsSession" class="pane-group__handoff">
      接续自：<button type="button" @click="pl.openSessionInNewTab(handoff.sourceId)">{{ handoff.sourceTitle }}</button>
      <span>携带交接摘要 · 历史可按需查阅</span>
    </div>

    <div class="pane-group__body">
      <!-- 会话面板（含零标签欢迎态）：v-show 保活，切去终端/页面时不丢流式状态 -->
      <div v-if="hasSessionPanel" v-show="showChat" class="pane-group__session">
        <ChatPanel
          :focused="focused"
          :session-id="sessionIdRef"
          :draft-blank-key="sessionTab?.id ?? `group:${props.group.id}`"
          :workspace-path="effectiveWorkspacePath"
          :messages="messages"
          :is-busy="isBusy"
          :models="models"
          :current-model="currentModel"
          :model-switch-result="modelSwitchResult"
          :current-effort="currentEffort"
          :effort-switch-error="effortSwitchError"
          :context-usage="contextUsage"
          :slash-commands="slashCommands"
          :context-compaction="contextCompaction"
          :rate-limit="rateLimit"
          :provider-rate-limits="providerRateLimits"
          :tasks="tasks"
          :permission-modes="permissionModes"
          :current-permission-mode="currentPermissionMode"
          :pending-jumps="pendingJumps"
          :bg-tasks="bgTasks"
          :bg-dock-open="bgDockOpen"
          v-model:bg-dock-selected-id="bgDockSelectedId"
          :subagents="subagents"
          :subagent-dock-open="subagentDockOpen"
          v-model:subagent-dock-selected-id="subagentDockSelectedId"
          :permission="pendingPermission"
          :permission-queue-count="pendingPermissionCount"
          :rollback-text="rollbackText"
          class="pane-group__chat"
          :mode="currentMode"
          @send="onSend"
          @send-btw="onSendBtw"
          @select-workspace="onPickWorkspace"
          @select-mode="onPickMode"
          @open-session="(sid: string) => pl.openSession(sid)"
          @back-to-parent="onBackToParent"
          @interrupt="interrupt"
          @set-model="setModel"
          @set-effort="setEffort"
          @set-permission-mode="setPermissionMode"
          @respond-permission="onRespondPermission"
          @rollback-text-consumed="consumeRollbackText"
          @withdraw-queued="withdrawQueued"
          @open-tool="onOpenTool"
          @open-card="onOpenCard"
        />
        <BtwPanel :owner-sid="sessionIdRef" @ask="onSendBtw" />
      </div>

      <!-- 非会话中标签：每张各自挂载、v-show 保活（终端 xterm / 页面原生视图 / 应用 iframe） -->
      <template v-for="t in nonSessionTabs" :key="t.id">
        <TerminalPane
          v-if="tabKind(t) === 'terminal'"
          v-show="t.id === props.group.activeTabId"
          class="pane-group__content"
          :tab="t"
          :active="t.id === props.group.activeTabId"
        />
        <BrowserPage
          v-else-if="tabKind(t) === 'page'"
          v-show="t.id === props.group.activeTabId"
          class="pane-group__content"
          :tab="t"
          :active="t.id === props.group.activeTabId"
        />
        <div v-else-if="tabKind(t) === 'app'" v-show="t.id === props.group.activeTabId" class="pane-group__content pane-group__scroll">
          <AppPanel v-if="appOf(t)" :app="appOf(t)!" :workspace-root="tabWs(t)?.wsPath ?? ''" class="pane-group__fill" />
          <div v-else class="pane-group__empty">应用已卸载或当前不可用，仍可由你手动关闭。</div>
        </div>
        <div v-else-if="tabKind(t) === 'marketplace'" v-show="t.id === props.group.activeTabId" class="pane-group__content pane-group__scroll">
          <MarketplaceTab class="pane-group__fill" :workspace-root="tabWs(t)?.wsPath" @close="closeTab(t.id)" @go-settings="openSettings?.()" />
        </div>
        <div v-else-if="tabKind(t) === 'observatory'" v-show="t.id === props.group.activeTabId" class="pane-group__content pane-group__scroll">
          <MemoryObservatory
            class="pane-group__fill"
            :workspace-key="tabWs(t)?.wsKey ?? ''"
            :workspace-name="tabWs(t)?.label"
            :current-session-id="pl.activeSessionId.value"
            @close="closeTab(t.id)"
          />
        </div>
        <div v-else-if="tabKind(t) === 'kb'" v-show="t.id === props.group.activeTabId" class="pane-group__content pane-group__scroll">
          <KnowledgeBase class="pane-group__fill" @close="closeTab(t.id)" />
        </div>
        <div v-else-if="tabKind(t) === 'automation'" v-show="t.id === props.group.activeTabId" class="pane-group__content pane-group__scroll">
          <AutomationMain class="pane-group__fill" />
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pane-group {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--aide-bg-base);
}

.pane-group__body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
}
.pane-group__session {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
}
.pane-group__content {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.pane-group__scroll {
  overflow: hidden;
}
.pane-group__fill {
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.pane-group__empty {
  padding: 24px;
  font-size: 12px;
  color: var(--aide-text-muted);
}
.pane-group__handoff { display: flex; align-items: center; gap: calc(var(--aide-space-unit) * 2); padding: calc(var(--aide-space-unit) * 2) calc(var(--aide-space-unit) * 3); color: var(--aide-text-muted); font-size: 12px; border-bottom: 1px solid var(--aide-border); }
.pane-group__handoff button { background: none; border: none; color: var(--aide-accent); cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.pane-group__chat {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.tabbar-enter-active {
  transition: transform .2s var(--aide-ease), opacity .2s var(--aide-ease);
}
.tabbar-leave-active {
  transition: transform .18s ease, opacity .18s ease;
}
.tabbar-enter-from,
.tabbar-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .tabbar-enter-active,
  .tabbar-leave-active { transition: none; }
}
</style>
