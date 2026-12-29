<script setup lang="ts">
/**
 * 右侧窄标签列（spec 2026-12-16）：文件树/变更/Git/权限/调用层级/窄应用。
 * 只有存在窄标签时才渲染；宽度由 App 的网格轨道给（`--aide-narrow-w`，可拖左缘把手，
 * 默认宽屏 340px / 窄屏 210px）。没有竖向图标 rail、没有折叠开关——全部手动关闭后整列收起。
 */
import { nextTick, ref, watch } from "vue";
import { useNarrowTabs, narrowTabTitle } from "../../composables/useNarrowTabs";
import type { NarrowTabItem } from "../../composables/paneLayout/narrow";
import type { NarrowTabKind as Kind } from "../../composables/paneLayout/catalog";
import { useContextMenu } from "../../composables/useContextMenu";
import { narrowTabMenuItems } from "../../menus/contextMenus";
import NarrowTabContent from "./NarrowTabContent.vue";

const narrow = useNarrowTabs();
const { show: showContextMenu } = useContextMenu();
const stripEl = ref<HTMLElement | null>(null);

function onContextMenu(e: MouseEvent, tab: NarrowTabItem) {
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, narrowTabMenuItems(tab.id));
}

function titleOf(tab: NarrowTabItem): string {
  return narrowTabTitle(tab);
}

function onAuxClick(e: MouseEvent, tab: NarrowTabItem) {
  if (e.button === 1) {
    e.preventDefault();
    narrow.closeNarrow(tab.id);
  }
}

/** 激活项滚入窄标签条可视区。 */
watch(
  () => [narrow.activeId.value, narrow.tabs.value.length],
  async () => {
    await nextTick();
    const el = stripEl.value?.querySelector<HTMLElement>(".narrow-tab--active");
    if (!el || !stripEl.value) return;
    stripEl.value.scrollLeft = Math.max(0, el.offsetLeft - stripEl.value.offsetLeft - 8);
  },
  { immediate: true },
);

/** 窄标签图标（沿用原型字形，颜色走主题 currentColor）。 */
const ICONS: Record<Kind, string> = {
  files: '<path d="M2.4 4.4A1.4 1.4 0 0 1 3.8 3h2.5l1.3 1.5h4.6a1.4 1.4 0 0 1 1.4 1.4v5.7a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4V4.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
  changes: '<rect x="3" y="2.2" width="10" height="11.6" rx="1.6" stroke="currentColor" stroke-width="1.2"/><path d="M5.5 5.6h5M5.5 8h5M5.5 10.4h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  git: '<circle cx="5" cy="3.6" r="1.6" stroke="currentColor" stroke-width="1.2"/><circle cx="5" cy="12.4" r="1.6" stroke="currentColor" stroke-width="1.2"/><circle cx="11" cy="6.4" r="1.6" stroke="currentColor" stroke-width="1.2"/><path d="M5 5.2v5.6M11 8v.6c0 1.6-2 1.8-3.4 2.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  permissions: '<path d="M8 2.2 12.6 4v3.8c0 2.8-1.9 4.8-4.6 5.9-2.7-1.1-4.6-3.1-4.6-5.9V4L8 2.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
  callhierarchy: '<path d="M11.3 2.5v4h-4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.7 13.5v-4h4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M11.3 6.5c0 3.2-2 5-6.6 5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>',
  app: '<rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="2.2" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="2.2" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/><rect x="9" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" stroke-width="1.2"/>',
};

function iconFor(kind: Kind): string {
  return ICONS[kind];
}
</script>

<template>
  <section v-if="narrow.tabs.value.length" class="narrow-dock" aria-label="窄标签列">
    <div ref="stripEl" class="narrow-tabs" role="tablist">
      <div
        v-for="tab in narrow.tabs.value"
        :key="tab.id"
        class="narrow-tab"
        :class="{ 'narrow-tab--active': tab.id === narrow.activeId.value }"
        role="tab"
        :title="titleOf(tab)"
        :aria-selected="tab.id === narrow.activeId.value"
        @click="narrow.activateNarrow(tab.id)"
        @auxclick="onAuxClick($event, tab)"
        @contextmenu="onContextMenu($event, tab)"
      >
        <span class="narrow-tab__ico" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" v-html="iconFor(tab.kind)" />
        </span>
        <span class="narrow-tab__label">{{ titleOf(tab) }}</span>
        <button
          class="narrow-tab__close"
          type="button"
          :title="`关闭 ${titleOf(tab)}`"
          :aria-label="`关闭 ${titleOf(tab)}`"
          @click.stop="narrow.closeNarrow(tab.id)"
        >
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" /></svg>
        </button>
      </div>
    </div>
    <div class="narrow-body">
      <NarrowTabContent v-if="narrow.activeTab.value" :key="narrow.activeTab.value.id" :tab="narrow.activeTab.value" />
    </div>
  </section>
</template>

<style scoped>
.narrow-dock {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  width: 100%;
  border-left: 1px solid var(--aide-border);
  background: var(--aide-bg-base);
}

.narrow-tabs {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 6px;
  overflow-x: auto;
  scrollbar-width: none;
  border-bottom: 1px solid var(--aide-border-subtle);
  background: var(--aide-bg-deep);
}
.narrow-tabs::-webkit-scrollbar { display: none; }

.narrow-tab {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  max-width: 168px;
  padding: 0 5px 0 8px;
  border: 1px solid transparent;
  border-radius: var(--aide-radius-sm);
  background: transparent;
  color: var(--aide-text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}
.narrow-tab:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.narrow-tab--active {
  background: var(--aide-control-selected-bg);
  border-color: var(--aide-border);
  color: var(--aide-control-selected-text);
}
.narrow-tab__ico { display: inline-flex; align-items: center; color: var(--aide-text-muted); flex: none; }
.narrow-tab--active .narrow-tab__ico { color: var(--aide-accent); }
.narrow-tab__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.narrow-tab__close {
  width: 16px;
  height: 16px;
  flex: none;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  padding: 0;
  opacity: 0;
}
.narrow-tab:hover .narrow-tab__close,
.narrow-tab--active .narrow-tab__close { opacity: 1; }
.narrow-tab__close:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }

.narrow-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
