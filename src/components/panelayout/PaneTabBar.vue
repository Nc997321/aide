<script setup lang="ts">
import { computed, ref } from "vue";
import { useSessionState } from "../../composables/useSessionState";
import { useSessionNames } from "../../composables/useSessionNames";
import { usePaneLayout, tabWorkspaceOf, groupWorkspaceOf } from "../../composables/usePaneLayout";
import { AStatusDot } from "../../ui";
import { isSessionTab, tabKind, type GroupNode, type TabItem } from "../../composables/paneLayout/tree";
import type { MediumTabKind } from "../../composables/paneLayout/catalog";
import { startTabDrag, endTabDrag } from "../../composables/paneDrag";

const props = defineProps<{
  group: GroupNode;
  /** 本组是否为聚焦组（决定激活 tab 的强调程度） */
  focused: boolean;
}>();

const emit = defineEmits<{
  select: [tabId: string];
  close: [tabId: string];
  /** 双击预览 tab 转正 */
  promote: [tabId: string];
  context: [tabId: string, x: number, y: number];
  "new-tab": [];
}>();

const pl = usePaneLayout();
const { state: sessionState, dotTone } = useSessionState();
const { displayName } = useSessionNames();

const multiWorkspace = computed(() => pl.distinctWorkspaces.value.length > 1);

const KIND_FALLBACK: Record<MediumTabKind, string> = {
  session: "新会话",
  terminal: "终端",
  page: "新页面",
  app: "应用",
  marketplace: "Aide 市场",
  observatory: "记忆观测台",
  kb: "资料库",
  automation: "自动化",
};

function baseLabel(tab: TabItem): string {
  if (isSessionTab(tab)) {
    if (tab.sessionId) return displayName(tab.sessionId);
    return tab.pendingName || "新会话";
  }
  return tab.title || KIND_FALLBACK[tabKind(tab)];
}

/** 同组同名中标签自动加 ` 2`、` 3` 序号（终端 / 页面 / 应用等非会话中标签）。 */
const labels = computed<Map<string, string>>(() => {
  const out = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const tab of props.group.tabs) {
    const base = baseLabel(tab);
    if (isSessionTab(tab)) {
      out.set(tab.id, base);
      continue;
    }
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    out.set(tab.id, n === 1 ? base : `${base} ${n}`);
  }
  return out;
});

function label(tab: TabItem): string {
  return labels.value.get(tab.id) ?? baseLabel(tab);
}

function wsSuffix(tab: TabItem): string {
  if (!multiWorkspace.value || !isSessionTab(tab)) return "";
  return tabWorkspaceOf(tab)?.label ?? "";
}

function wsFullPath(tab: TabItem): string {
  return tabWorkspaceOf(tab)?.wsPath ?? "";
}

function groupWs() {
  return groupWorkspaceOf(props.group);
}

function tabLive(tab: TabItem): boolean {
  return !!tab.sessionId && (sessionState[tab.sessionId] ?? "stopped") !== "stopped";
}

function onContextMenu(e: MouseEvent, tab: TabItem) {
  e.preventDefault();
  emit("context", tab.id, e.clientX, e.clientY);
}

function onAuxClick(e: MouseEvent, tab: TabItem) {
  if (e.button === 1) {
    e.preventDefault();
    emit("close", tab.id);
  }
}

function onDragStart(e: DragEvent, tab: TabItem) {
  startTabDrag(tab.id, props.group.id);
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", tab.id); } catch { /* 忽略 */ }
  }
}

function onDragEnd() {
  endTabDrag();
}

function iconFor(tab: TabItem): string {
  switch (tabKind(tab)) {
    case "terminal":
      return '<rect x="1.8" y="3" width="12.4" height="10" rx="1.8" stroke="currentColor" stroke-width="1.2"/><path d="m4.6 6.4 2 1.7-2 1.7M8.4 10h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>';
    case "page":
      return '<circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.4c1.7 1.5 2.6 3.4 2.6 5.6S9.7 12.1 8 13.6C6.3 12.1 5.4 10.2 5.4 8S6.3 3.9 8 2.4Z" stroke="currentColor" stroke-width="1.1"/>';
    case "app":
      return '<rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="2.2" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="2.2" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/>';
    case "marketplace":
    case "observatory":
    case "kb":
    case "automation":
      return '<rect x="2.4" y="2.6" width="11.2" height="10.8" rx="1.8" stroke="currentColor" stroke-width="1.2"/><path d="M5 6h6M5 8.5h6M5 11h3.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>';
    default:
      return '<path d="M3 4.2a1.6 1.6 0 0 1 1.6-1.6h6.8A1.6 1.6 0 0 1 13 4.2v5.1a1.6 1.6 0 0 1-1.6 1.6H7l-2.7 2.2v-2.2h-.1A1.6 1.6 0 0 1 3 9.3V4.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>';
  }
}

const dragTabId = ref<string | null>(null);
function onDragStartLocal(e: DragEvent, tab: TabItem) {
  dragTabId.value = tab.id;
  onDragStart(e, tab);
}
function onDragEndLocal() {
  dragTabId.value = null;
  onDragEnd();
}
</script>

<template>
  <div class="pane-tab-bar" :class="{ 'pane-tab-bar--focused': focused }">
    <div class="pane-tabs">
      <div
        v-for="tab in props.group.tabs"
        :key="tab.id"
        class="pane-tab"
        :class="{
          'pane-tab--active': tab.id === props.group.activeTabId,
          'pane-tab--preview': tab.id === props.group.previewTabId,
          'pane-tab--dragging': dragTabId === tab.id,
        }"
        draggable="true"
        @click="emit('select', tab.id)"
        @dblclick="emit('promote', tab.id)"
        @auxclick="onAuxClick($event, tab)"
        @contextmenu="onContextMenu($event, tab)"
        @dragstart="onDragStartLocal($event, tab)"
        @dragend="onDragEndLocal"
      >
        <AStatusDot v-if="tab.sessionId" :tone="dotTone(tab.sessionId)" />
        <span v-else class="pane-tab__ico" aria-hidden="true" v-html="iconFor(tab)" />
        <span class="pane-tab__label" v-tooltip="label(tab)">{{ label(tab) }}</span>
        <span
          v-if="wsSuffix(tab)"
          class="pane-tab__ws"
          v-tooltip="wsFullPath(tab)"
        >· {{ wsSuffix(tab) }}</span>
        <button
          class="pane-tab__close"
          :class="{ 'pane-tab__close--live': tabLive(tab) }"
          v-tooltip="tabLive(tab) ? '停止会话并关闭' : '关闭'"
          @click.stop="emit('close', tab.id)"
        >
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none"><path d="M1 1L7 7M7 1L1 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>
    </div>
    <button class="pane-tab-new" v-tooltip="'新建会话 tab'" @click="emit('new-tab')">
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M5 1V9M1 5H9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
    </button>
    <span v-if="groupWs()" class="pane-ws-chip" :title="groupWs()!.wsPath">
      <span class="pane-ws-chip__dot" />
      {{ groupWs()!.label }}
    </span>
  </div>
</template>

<style scoped>
.pane-tab-bar {
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
  height: 32px;
  background: var(--aide-bg-deep);
  border-bottom: 1px solid var(--aide-border);
  user-select: none;
  min-width: 0;
}

.pane-tabs {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  gap: 2px;
  padding: 0 4px;
}

.pane-tabs::-webkit-scrollbar { display: none; }

.pane-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 10px;
  max-width: 190px;
  min-width: 0;
  flex: none;
  cursor: pointer;
  color: var(--aide-text-muted);
  font-size: 12px;
  border-radius: var(--aide-radius-sm);
  border: 1px solid transparent;
  margin: 3px 0;
  background: transparent;
  transition: background 0.12s ease, color 0.12s ease;
}

.pane-tab:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-secondary);
}

.pane-tab--active {
  background: var(--aide-control-selected-bg);
  border-color: var(--aide-control-selected-border);
  color: var(--aide-control-selected-text);
}

.pane-tab--dragging { opacity: 0.45; }

.pane-tab--preview .pane-tab__label { font-style: italic; }

.pane-tab__ico {
  display: inline-flex;
  align-items: center;
  color: var(--aide-text-muted);
  flex: none;
}
.pane-tab__ico :deep(svg) { width: 13px; height: 13px; }
.pane-tab--active .pane-tab__ico { color: var(--aide-accent); }

.pane-tab__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.pane-tab__ws {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--aide-text-muted);
  opacity: 0.75;
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-tab__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border: none;
  border-radius: var(--aide-radius-sm, 3px);
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease;
}

.pane-tab:hover .pane-tab__close,
.pane-tab--active .pane-tab__close { opacity: 1; }

.pane-tab__close:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.pane-tab__close--live:hover { color: var(--aide-danger); }

.pane-tab-new {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  transition: color 0.12s ease, background 0.12s ease;
}

.pane-tab-new:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.pane-ws-chip {
  margin-left: auto;
  margin-right: 8px;
  align-self: center;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--aide-border-subtle);
  font-size: 11px;
  color: var(--aide-text-muted);
  white-space: nowrap;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pane-ws-chip__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--aide-accent);
  flex: none;
}
</style>
