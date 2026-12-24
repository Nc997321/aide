<script setup lang="ts">
/** 侧栏顶部导航组（品牌区之下、分区树之上）：
 *  「新增会话」+ 一级视图中标签（Aide 市场 / 记忆观测台 / 资料库）+「应用」分组。
 *  一级视图与终端/页面/应用一样都是主区中标签，关闭由标签 × 完成（不再有主区覆盖层）。
 *  全部颜色走 var(--aide-*) 主题 token。 */
import { computed } from "vue";
import { useMarketplace } from "../composables/useMarketplace";
import { useApps } from "../composables/useApps";
import { usePaneLayout } from "../composables/usePaneLayout";
import { useTabOpeners } from "../composables/useTabOpeners";
import { useContextMenu } from "../composables/useContextMenu";
import { marketplaceSectionMenuItems } from "../menus/contextMenus";
import { mediumKindOf } from "../composables/paneLayout/catalog";
import { findGroup, listGroups } from "../composables/paneLayout/tree";

const emit = defineEmits<{
  "new-session": [];
}>();

const { installedPlugins, sources, refreshSource } = useMarketplace();
const { apps: allApps, badges, icons } = useApps();
/** dialog 形态的应用只从自己的入口打开（例如会话 ＋ 菜单），不占左侧栏位置。 */
const apps = computed(() => allApps.value.filter((a) => a.placement !== "dialog"));
const pl = usePaneLayout();
const openers = useTabOpeners();
const { show } = useContextMenu();

const installedCount = computed(() => installedPlugins.value.size || undefined);

function focusedActiveKind(): string | null {
  const g = findGroup(pl.layout.root, pl.layout.focusedGroupId) ?? listGroups(pl.layout.root)[0];
  const tab = g?.tabs.find((t) => t.id === g.activeTabId);
  return tab ? mediumKindOf(tab) : null;
}

function isOpen(kind: string): boolean {
  return focusedActiveKind() === kind;
}

function openMarket() {
  openers.openView("marketplace");
}

function onDockMenu(e: MouseEvent) {
  show(
    e.clientX,
    e.clientY,
    marketplaceSectionMenuItems(openMarket, () => {
      for (const s of sources.value.filter((x) => x.enabled)) void refreshSource(s.id);
    }),
  );
}

function appKindLabel(placement: "right" | "main" | "dialog"): string {
  return placement === "right" ? "窄" : placement === "main" ? "中" : "";
}
</script>

<template>
  <div class="nav-group">
    <div
      class="nav-row"
      v-tooltip="'新开一个空白会话（Ctrl+N）'"
      @click="emit('new-session')"
    >
      <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 8v8"/>
        <path d="M8 12h8"/>
        <path d="M21 15C21 15.53 20.79 16.04 20.41 16.41C20.04 16.79 19.53 17 19 17H7L3 21V5C3 4.47 3.21 3.96 3.59 3.59C3.96 3.21 4.47 3 5 3H19C19.53 3 20.04 3.21 20.41 3.59C20.79 3.96 21 4.47 21 5V15Z"/>
      </svg>
      <span class="nav-label">新增会话</span>
    </div>

    <div
      class="nav-row"
      :class="{ on: isOpen('marketplace') }"
      v-tooltip="'Aide 市场'"
      @click="openMarket"
      @contextmenu.prevent="onDockMenu"
    >
      <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4.5 9.5 5.6 4.5h12.8l1.1 5" />
        <path d="M3.5 9.5a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0" />
        <path d="M6 12v8h12v-8" />
        <path d="M9.5 20v-4a2.5 2.5 0 0 1 5 0v4" />
      </svg>
      <span class="nav-label">Aide 市场</span>
      <span v-if="installedCount" class="nav-count">{{ installedCount }}</span>
    </div>

    <div
      class="nav-row"
      :class="{ on: isOpen('observatory') }"
      v-tooltip="'记忆观测台'"
      @click="openers.openView('observatory')"
    >
      <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/>
        <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/>
        <path d="M15 13a4.5 4.5 0 0 0-1.41 2.775"/>
        <path d="M9 13a4.5 4.5 0 0 1-1.41 2.775"/>
        <path d="M17.99 9.125a4.5 4.5 0 0 1 .001 5.75"/>
        <path d="M6.01 9.125a4.5 4.5 0 0 0-.001 5.75"/>
      </svg>
      <span class="nav-label">记忆观测台</span>
    </div>

    <div class="nav-row" :class="{ on: isOpen('kb') }" v-tooltip="'团队资料库'" @click="openers.openView('kb')">
      <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4.5 3.5h15v17h-15z" />
        <path d="M6.8 8h3v12.5h-3z" />
        <path d="M11.2 10.2h3v10.3h-3z" />
        <path d="M15.6 7h2.8v13.5h-2.8z" />
      </svg>
      <span class="nav-label">资料库</span>
    </div>

    <!-- 左侧栏「应用」区：已安装的 Aide 应用（窄应用进窄标签列，中应用进主区中标签） -->
    <template v-if="apps.length">
      <div class="nav-section">应用</div>
      <div
        v-for="app in apps"
        :key="app.id"
        class="nav-row nav-row--app"
        v-tooltip="app.placement === 'right' ? 'Aide 应用 · 打开为窄标签（右侧窄列）' : 'Aide 应用 · 打开为中标签（主区标签栏）'"
        @click="openers.openApp(app.id, { fromSidebar: true })"
      >
        <span
          v-if="icons[app.id]?.kind === 'mask'"
          class="nav-icon nav-icon--mask"
          :style="{ '--app-icon': `url(${icons[app.id].url})` }"
        />
        <img v-else-if="icons[app.id]" class="nav-icon nav-icon--image" :src="icons[app.id].url" alt="" />
        <svg v-else class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 4a2 2 0 1 1 4 0v2h4a1 1 0 0 1 1 1v4h-2a2 2 0 1 0 0 4h2v4a1 1 0 0 1-1 1h-4v-2a2 2 0 1 0-4 0v2H6a1 1 0 0 1-1-1v-4H3a2 2 0 1 1 0-4h2V7a1 1 0 0 1 1-1h4z" />
        </svg>
        <span class="nav-label">{{ app.name }}</span>
        <span v-if="badges[app.id]" class="nav-count">{{ badges[app.id] }}</span>
        <span class="nav-app-kind">{{ appKindLabel(app.placement) }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.nav-group {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 10px 8px;
}

.nav-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--aide-radius-md);
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--aide-text-secondary);
  transition: all var(--aide-ease-t);
  user-select: none;
}

.nav-row:hover {
  color: var(--aide-text-primary);
  background: var(--aide-surface-default);
}

.nav-row.on {
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
}

.nav-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--aide-text-muted);
  transition: color var(--aide-ease-t);
}

.nav-icon--mask {
  background: currentColor;
  mask: var(--app-icon) center / contain no-repeat;
  -webkit-mask: var(--app-icon) center / contain no-repeat;
}

.nav-icon--image {
  object-fit: contain;
}

.nav-row:hover .nav-icon,
.nav-row.on .nav-icon {
  color: inherit;
}

.nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-count {
  flex-shrink: 0;
  min-width: 18px;
  box-sizing: border-box;
  text-align: center;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 600;
  color: var(--aide-text-muted);
  background: var(--aide-surface-default);
  border-radius: 8px;
}

.nav-row.on .nav-count {
  color: var(--aide-accent);
  background: color-mix(in srgb, var(--aide-accent) 14%, transparent);
}

.nav-section {
  margin: 8px 12px 2px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--aide-text-muted);
  letter-spacing: 0.04em;
}

.nav-app-kind {
  flex-shrink: 0;
  font-size: 9.5px;
  font-weight: 500;
  color: var(--aide-text-muted);
  border: 1px solid var(--aide-border-subtle);
  border-radius: 999px;
  padding: 0 5px;
  line-height: 15px;
}
</style>
