<script setup lang="ts">
import { provide, ref, toRef } from "vue";
import PaneSplit from "./panelayout/PaneSplit.vue";
import { WORKSPACE_PATH_KEY } from "./panelayout/keys";
import { usePaneLayout } from "../composables/usePaneLayout";
import { paneDrag, endTabDrag } from "../composables/paneDrag";
import { listGroups } from "../composables/paneLayout/tree";

/**
 * 中标签工作区的组织层：分屏树递归渲染 + 主区拖拽落点。
 * 标签拖到单组左/右边缘分屏，中间只激活；多组时拖到鼠标所在组移动/激活。
 */
const props = defineProps<{ workspacePath: string }>();

provide(WORKSPACE_PATH_KEY, toRef(props, "workspacePath"));

const { layout, moveTab } = usePaneLayout();
const rootEl = ref<HTMLElement | null>(null);
const zone = ref<"left" | "center" | "right" | null>(null);
const dropTargetGroup = ref<string | null>(null);

function groupElementAt(clientX: number, clientY: number): HTMLElement | null {
  const els = document.querySelectorAll<HTMLElement>(".pane-group[data-group-id]");
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return el;
  }
  return null;
}

function onDragOver(e: DragEvent) {
  if (!paneDrag.tabId) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  const groups = listGroups(layout.root);
  if (groups.length >= 2) {
    zone.value = null;
    dropTargetGroup.value = groupElementAt(e.clientX, e.clientY)?.dataset.groupId ?? null;
    return;
  }
  dropTargetGroup.value = null;
  const rect = rootEl.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0) return;
  const ratio = (e.clientX - rect.left) / rect.width;
  zone.value = ratio < 0.25 ? "left" : ratio > 0.75 ? "right" : "center";
}

function onDragLeave(e: DragEvent) {
  if (!rootEl.value) return;
  const rel = e.relatedTarget as Node | null;
  if (rel && rootEl.value.contains(rel)) return;
  zone.value = null;
  dropTargetGroup.value = null;
}

function onDrop(e: DragEvent) {
  if (!paneDrag.tabId) return;
  e.preventDefault();
  const tabId = paneDrag.tabId;
  const groups = listGroups(layout.root);
  if (groups.length >= 2) {
    const targetId = groupElementAt(e.clientX, e.clientY)?.dataset.groupId ?? dropTargetGroup.value;
    moveTab(tabId, { placement: "existing", targetGroupId: targetId });
  } else {
    moveTab(tabId, { placement: zone.value ?? "center" });
  }
  zone.value = null;
  dropTargetGroup.value = null;
  endTabDrag();
}
</script>

<template>
  <div
    ref="rootEl"
    class="pane-layout"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <PaneSplit :node="layout.root" />
    <div v-if="paneDrag.tabId" class="pane-drop-hint">
      <template v-if="listGroups(layout.root).length >= 2">
        <div class="pane-drop-hint__text">{{ dropTargetGroup ? "松开放到这个分屏组" : "拖到目标分屏组" }}</div>
      </template>
      <template v-else>
        <div class="pane-drop-zone pane-drop-zone--left" :class="{ on: zone === 'left' }">分屏到左侧</div>
        <div class="pane-drop-zone pane-drop-zone--center" :class="{ on: zone === 'center' }">合并到这里</div>
        <div class="pane-drop-zone pane-drop-zone--right" :class="{ on: zone === 'right' }">分屏到右侧</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pane-layout {
  position: relative;
  height: 100%;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.pane-drop-hint {
  position: absolute;
  inset: 0;
  z-index: 20;
  pointer-events: none;
  display: grid;
  place-items: center;
}
.pane-drop-hint__text {
  padding: 6px 12px;
  border-radius: var(--aide-radius-sm);
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
  font-size: 12px;
}
.pane-drop-zone {
  position: absolute;
  top: 0;
  bottom: 0;
  display: grid;
  place-items: center;
  font-size: 12px;
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
  border: 1px dashed var(--aide-accent);
  border-radius: 6px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.pane-drop-zone.on { opacity: 1; }
.pane-drop-zone--left { left: 6px; width: 30%; }
.pane-drop-zone--center { left: 33%; right: 33%; }
.pane-drop-zone--right { right: 6px; width: 30%; }

@media (prefers-reduced-motion: reduce) {
  .pane-drop-zone { transition: none; }
}
</style>
