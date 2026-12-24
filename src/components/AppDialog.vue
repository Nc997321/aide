<script setup lang="ts">
/** 应用弹窗：会话输入框 ＋ 菜单里应用声明的入口（`composer-plus` 槽位）打开的对话框。
 *  外壳只画遮罩、标题栏与关闭；内容就是 `AppPanel`（同一个沙箱 iframe 与桥），
 *  工作区固定为打开时那个会话所属的工作区。 */
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { vOverlayLayer } from "../directives/overlayLayer";
import { useAppDialog } from "../composables/useAppDialog";
import { useApps } from "../composables/useApps";
import AppPanel from "./apps/AppPanel.vue";

const { dialog, close } = useAppDialog();
const { apps, icons } = useApps();

const current = computed(() => {
  const state = dialog.value;
  if (!state) return null;
  return { state, app: apps.value.find((a) => a.id === state.appId) ?? null };
});

/** 应用被禁用 / 卸载后弹窗自己关掉（启停状态只认 Host 的 apps-changed 刷新）。 */
watch(
  [dialog, apps],
  () => {
    const state = dialog.value;
    if (!state) return;
    const app = apps.value.find((a) => a.id === state.appId);
    if (app ? !app.enabled : apps.value.length > 0) close(state.appId);
  },
);

function onKeyDown(e: KeyboardEvent) {
  if (dialog.value && e.key === "Escape") {
    e.preventDefault();
    close();
  }
}
onMounted(() => document.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => document.removeEventListener("keydown", onKeyDown));
</script>

<template>
  <div v-if="current" class="app-dialog-backdrop" v-overlay-layer @click.self="close()">
    <div class="app-dialog" role="dialog" :aria-label="current.state.label">
      <div class="app-dialog-head">
        <span v-if="icons[current.state.appId]?.kind === 'mask'" class="app-dialog-ico app-dialog-ico--mask"
          :style="{ '--app-icon': `url(${icons[current.state.appId].url})` }" />
        <img v-else-if="icons[current.state.appId]" class="app-dialog-ico" :src="icons[current.state.appId].url" alt="" />
        <span class="app-dialog-title">{{ current.state.label }}</span>
        <button class="app-dialog-close" type="button" aria-label="关闭" @click="close()">✕</button>
      </div>
      <div class="app-dialog-body">
        <AppPanel
          v-if="current.app"
          :app="current.app"
          :workspace-root="current.state.ws?.wsPath ?? ''"
          :workspace-key="current.state.ws?.wsKey"
          bare
          class="app-dialog-fill"
        />
        <div v-else class="app-dialog-missing">应用已卸载或当前不可用。</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-dialog-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--aide-bg-overlay);
  z-index: 1000;
}
.app-dialog {
  position: relative;
  width: 660px;
  max-width: calc(100vw - 32px);
  height: min(560px, 80vh);
  display: flex;
  flex-direction: column;
  background: var(--aide-bg-raised);
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  overflow: hidden;
}
.app-dialog-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aide-border);
  flex-shrink: 0;
}
.app-dialog-ico {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  object-fit: contain;
  color: var(--aide-success);
}
.app-dialog-ico--mask {
  background: currentColor;
  -webkit-mask: var(--app-icon) center / contain no-repeat;
  mask: var(--app-icon) center / contain no-repeat;
}
.app-dialog-title {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: var(--aide-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app-dialog-close {
  background: none;
  border: none;
  color: var(--aide-text-muted);
  cursor: pointer;
  font-size: 14px;
  padding: 2px 5px;
  border-radius: 3px;
  line-height: 1;
  transition: background 0.1s, color 0.1s;
}
.app-dialog-close:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}
.app-dialog-body {
  flex: 1;
  min-height: 0;
  display: flex;
}
.app-dialog-fill {
  flex: 1;
  min-width: 0;
}
.app-dialog-missing {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--aide-text-muted);
  font-size: 13px;
}
</style>
