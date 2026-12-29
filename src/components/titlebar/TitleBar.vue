<script setup lang="ts">
import { ref, onMounted } from "vue";
import WindowControls from "./WindowControls.vue";
import SidebarToggle from "./SidebarToggle.vue";
import NotificationBell from "./NotificationBell.vue";
import AppProcessIndicator from "./AppProcessIndicator.vue";
import ProviderSwitcher from "./ProviderSwitcher.vue";
import { isWindows } from "../../utils/platform";
import { hostApi } from "@aide/sdk";

defineProps<{
  leftCollapsed?: boolean;
  // 当前工作区根路径（LSP 徽章/面板用）
  workspaceRoot?: string;
}>();

// 一个窗口 = 一个 Host：品牌旁标出本窗口连着哪台 Host（本机也标，点它打开 Host 启动页）。
const hostLabel = ref("");
const isHostWindow = ref(false);
onMounted(async () => {
  try {
    // 身份不等连接：还没连上 / 连不上时也要标出这扇窗口是谁的
    const h = await hostApi.identity();
    hostLabel.value = h.label;
    isHostWindow.value = h.key !== "local";
  } catch {
    /* 非桌面环境：不标 */
  }
});

defineEmits<{
  "toggle-left": [];
  "open-workbench": [];
  "open-hosts": [];
  "open-settings-providers": [];
}>();

</script>

<template>
  <div class="titlebar" data-tauri-drag-region>
    <!-- Left: brand + project context -->
    <div class="titlebar-left" data-tauri-drag-region>
      <!-- 品牌（logo + 名称 + 版本）已在侧栏品牌区，标题栏不再重复；这里只留 Host 身份徽标 -->
      <div class="titlebar-logo" data-tauri-drag-region>
        <button
          v-if="hostLabel"
          class="titlebar-host"
          v-tooltip="isHostWindow ? `此窗口连着 ${hostLabel}：会话、文件、终端都在那台机器上。点击切换 / 连接其它 Host` : '此窗口连着本机。点击连接其它 Host（WSL / SSH）'"
          @click.stop="$emit('open-hosts')"
        >{{ hostLabel }}</button>
      </div>

      <SidebarToggle
        side="left"
        :collapsed="!!leftCollapsed"
        @toggle="$emit('toggle-left')"
      />

      <!-- 供应商切换（自包含，仅「管理供应商…」向上转发开设置面板） -->
      <ProviderSwitcher @open-settings-providers="$emit('open-settings-providers')" />

      <!-- 工作台终端 (Ctrl+`)：暂时下线（入口仍在输入框 ＋ 菜单 / Ctrl+` 快捷键）
      <button
        class="titlebar-icon-btn"
        v-tooltip="'工作台终端 (Ctrl+`)'"
        @click.stop="$emit('open-workbench')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="4 17 10 11 4 5"/>
          <line x1="12" y1="19" x2="20" y2="19"/>
        </svg>
      </button>
      -->

    </div>

    <!-- 右侧自动占满剩余空间（全局搜索入口已挪到侧栏品牌行，浮层本体由 App 挂载） -->
    <div class="titlebar-spacer" data-tauri-drag-region />

    <!-- Right: window controls -->
    <div class="titlebar-right">
      <NotificationBell />
      <AppProcessIndicator :workspace-root="workspaceRoot" />
      <WindowControls v-if="isWindows()" />
    </div>
  </div>
</template>

<style scoped>
.titlebar {
  display: flex;
  align-items: center;
  height: 42px;
  flex-shrink: 0;
  /* 框架层（2026-10-17）：标题栏与侧栏、标签栏、右侧栏同为纯 bg-deep，连成一个「框」，
     不叠渐变、不画底边线——框架内部不分隔，分隔只在框架与内容区（bg-base）之间。 */
  background: var(--aide-bg-deep);
  padding: 0 0 0 14px;
  user-select: none;
}

/* ── Left section ── */

.titlebar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  min-width: 0;
}

.titlebar-logo {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}

.titlebar-host {
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border);
  color: var(--aide-text-secondary);
  white-space: nowrap;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}
.titlebar-host:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

/* ── Spacer ── */

.titlebar-spacer {
  flex: 1;
  align-self: stretch;
}

/* ── Right section ── */

.titlebar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: 100%;
}

/* ── Workbench terminal button ── */
/* 标题栏左部的 icon-only 边框按钮（边框 + radius-sm），供工作台终端等 icon 入口复用。 */
.titlebar-icon-btn {
  display: flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; background: none; border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm); color: var(--aide-text-secondary);
  cursor: pointer; flex-shrink: 0; transition: background 0.12s, border-color 0.12s, color 0.12s;
  font-family: inherit;
}
.titlebar-icon-btn:hover {
  background: var(--aide-surface-hover);
  border-color: color-mix(in srgb, var(--aide-text-secondary) 30%, transparent);
  color: var(--aide-text-primary);
}
</style>
