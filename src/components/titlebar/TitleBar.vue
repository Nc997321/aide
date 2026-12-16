<script setup lang="ts">
import AInput from "@/ui/AInput.vue";
import type { AInputHandle } from "@/ui/input";
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import WindowControls from "./WindowControls.vue";
import SidebarToggle from "./SidebarToggle.vue";
import NotificationBell from "./NotificationBell.vue";
import LspIndicator from "./LspIndicator.vue";
import AppProcessIndicator from "./AppProcessIndicator.vue";
import ProviderSwitcher from "./ProviderSwitcher.vue";
import Icon from "../Icon.vue";
import { isWindows } from "../../utils/platform";
import { hostApi } from "@aide/sdk";
import type { RunStatus } from "../../composables/useRunProcess";
import type { RunConfig } from "../../types";

const props = defineProps<{
  projectName?: string;
  gitBranch?: string;
  runConfigs?: RunConfig[];
  activeRunConfig?: RunConfig | null;
  // 每配置独立运行状态（键 = RunConfig.id）——支持多模块并行。主按钮显示
  // 「选中配置」的状态，下拉每行显示「该行配置」的状态，互不干扰。
  runStates?: Record<string, RunStatus>;
  leftCollapsed?: boolean;
  // 当前工作区根路径（LSP 徽章/面板用）
  workspaceRoot?: string;
  /** 当前打开的工作区列表（中标签涉及的不同工作区；标题栏不再显示单一当前工作区路径） */
  openWorkspaces?: { label: string; path?: string }[];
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

const emit = defineEmits<{
  "open-palette": [];
  "run-project": [id?: string];
  "select-run-config": [id: string];
  "edit-run-configs": [];
  "stop-project": [id?: string];
  "restart-project": [];
  "toggle-left": [];
  "open-workbench": [];
  "open-folder": [];
  "open-hosts": [];
  "open-settings-providers": [];
}>();

// LspIndicator 程序化展开：App.vue 预防式 JDK 提示「去配置 JDK」→ 领到这里。
const lspIndicatorRef = ref<InstanceType<typeof LspIndicator> | null>(null);
function openLspPanel() {
  lspIndicatorRef.value?.openPanel();
}
defineExpose({ openLspPanel });

// Run config dropdown — click-to-open, searchable, keyboard-navigable.
// 运行状态按配置独立跟踪（runStates: configId -> RunStatus），支持多模块并行：
// 主按钮反映「选中配置」的状态，下拉每行反映「该行配置」的状态，互不干扰。
const configDropOpen = ref(false);
const runQuery = ref("");
const highlightIndex = ref(0);
const searchInput = ref<AInputHandle | null>(null);
const listRef = ref<HTMLElement | null>(null);

const showSearch = computed(() => (props.runConfigs?.length ?? 0) > 6);
const filteredConfigs = computed(() => {
  const q = runQuery.value.trim().toLowerCase();
  const all = props.runConfigs ?? [];
  return q ? all.filter(c => c.name.toLowerCase().includes(q)) : all;
});

function openConfigDrop() {
  configDropOpen.value = true;
  runQuery.value = "";
  highlightIndex.value = 0;
  nextTick(() => searchInput.value?.focus());
}
function closeConfigDrop() {
  configDropOpen.value = false;
}
function toggleConfigDrop() {
  if (configDropOpen.value) closeConfigDrop(); else openConfigDrop();
}
function selectConfig(id: string) {
  emit("select-run-config", id);
  closeConfigDrop();
}
// Run a specific config directly from its row's ▶ button, without changing
// the active/default config the main play button targets.
function runDirect(id: string) {
  emit("run-project", id);
  closeConfigDrop();
}
function openEditor() {
  closeConfigDrop();
  emit("edit-run-configs");
}
function onQueryInput() {
  highlightIndex.value = 0;
}
function onDropKeydown(e: KeyboardEvent) {
  const items = filteredConfigs.value;
  if (e.key === "Escape") { e.preventDefault(); closeConfigDrop(); return; }
  if (e.key === "ArrowDown") { e.preventDefault(); highlightIndex.value = Math.min(highlightIndex.value + 1, items.length - 1); return; }
  if (e.key === "ArrowUp")   { e.preventDefault(); highlightIndex.value = Math.max(highlightIndex.value - 1, 0); return; }
  if (e.key === "Enter")     { e.preventDefault(); const c = items[highlightIndex.value]; if (c) runDirect(c.id); return; }
}

// Keep the highlighted row scrolled into view while navigating by keyboard.
watch([highlightIndex, filteredConfigs], () => {
  if (!configDropOpen.value) return;
  nextTick(() => {
    const el = listRef.value?.querySelector<HTMLElement>(".cdrop-item.kbd-hl");
    el?.scrollIntoView({ block: "nearest" });
  });
});

// Click outside the run-group closes the dropdown.
function onDocClick(e: MouseEvent) {
  if (!configDropOpen.value) return;
  const t = e.target as HTMLElement | null;
  if (t && !t.closest(".run-group")) closeConfigDrop();
}
onMounted(() => document.addEventListener("click", onDocClick));
onUnmounted(() => document.removeEventListener("click", onDocClick));

// 取某配置的运行状态（缺省 idle——从未启动过）。
function statusOf(cfgId: string | undefined): RunStatus {
  if (!cfgId) return "idle";
  return props.runStates?.[cfgId] ?? "idle";
}
// 主按钮绑定「选中配置」的状态：running 显 ⏹（停它），否则显 ▶（跑它，不影响
// 其他并行模块）。切到没启动的配置 → ▶，正是预期。
const selectedStatus = computed<RunStatus>(() =>
  props.activeRunConfig ? statusOf(props.activeRunConfig.id) : "idle"
);
const isRunning = computed(() => selectedStatus.value === "running");
// 重启 = 停止当前并立即重新启动，仅对「正在运行」的配置有意义——与 ⏹ 停止按钮
// 并列。停止/崩溃/未启动后重启按钮必须消失，只留 ▶ 运行按钮（要再跑点 ▶ 即可），
// 不再常驻——否则停止后重启按钮残留（2026-08-12 修复）。
const showRestartBtn = computed(() => selectedStatus.value === "running");
// 某行是否正在跑（供下拉每行常驻显示停止态）。
function isRowRunning(cfg: RunConfig): boolean {
  return statusOf(cfg.id) === "running";
}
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
          :class="{ remote: isHostWindow }"
          v-tooltip="isHostWindow ? `此窗口连着 ${hostLabel}：会话、文件、终端都在那台机器上。点击切换 / 连接其它 Host` : '此窗口连着本机。点击连接其它 Host（WSL / SSH）'"
          @click.stop="$emit('open-hosts')"
        >{{ hostLabel }}</button>
      </div>

      <SidebarToggle
        side="left"
        :collapsed="!!leftCollapsed"
        @toggle="$emit('toggle-left')"
      />

      <!-- 打开目录 / 新建工作空间 -->
      <button
        class="titlebar-open-folder-btn"
        v-tooltip="'打开目录 / 新建工作空间'"
        @click.stop="$emit('open-folder')"
      >
        <span class="titlebar-open-folder-text">打开目录</span>
      </button>

      <!-- 当前打开的工作区列表（多工作区并排时一眼看清） -->
      <div
        v-if="openWorkspaces && openWorkspaces.length"
        class="titlebar-workspaces"
        :title="openWorkspaces.map((w) => w.path || w.label).join(' · ')"
      >
        <span v-for="w in openWorkspaces" :key="(w.path || w.label)" class="titlebar-ws">{{ w.label }}</span>
      </div>

      <!-- 供应商切换（自包含，仅「管理供应商…」向上转发开设置面板） -->
      <ProviderSwitcher @open-settings-providers="$emit('open-settings-providers')" />

      <!-- Run config selector: shown when configs exist for this workspace -->
      <template v-if="projectName && runConfigs && runConfigs.length > 0">
        <div class="run-group" @click.stop>
          <!-- Config name selector (running state is shown by the play/stop button) -->
          <button
            class="run-config-sel"
            :class="{ open: configDropOpen }"
            v-tooltip="'切换运行配置'"
            @click.stop="toggleConfigDrop"
          >
            <span class="run-config-name">{{ activeRunConfig?.name ?? '─' }}</span>
            <svg class="run-config-chevron" :class="{ open: configDropOpen }" width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M0.5 0.5L4 4L7.5 0.5"/>
            </svg>
          </button>

          <!-- Stop button (only when running) -->
          <button
            v-if="isRunning"
            class="run-stop-btn"
            v-tooltip="'停止'"
            @click.stop="$emit('stop-project')"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor">
              <rect x="1" y="1" width="6" height="6" rx="0.5"/>
            </svg>
          </button>

          <!-- Play button (when idle / stopped / crashed) -->
          <button
            v-else
            class="run-play-btn"
            v-tooltip="'运行'"
            @click.stop="$emit('run-project')"
          >
            <svg width="8" height="8" viewBox="0 0 10 10" fill="currentColor">
              <polygon points="2,1 9,5 2,9"/>
            </svg>
          </button>

          <!-- Restart button (only when running — 停止/崩溃后消失，避免残留) -->
          <button
            v-if="showRestartBtn"
            class="run-restart-btn"
            v-tooltip="'重启'"
            @click.stop="$emit('restart-project')"
          >
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="1 4 1 10 7 10"/>
              <path d="M3.51 15a9 9 0 1 0 .49-3.13"/>
            </svg>
          </button>

          <!-- Config dropdown panel: search + scrollable list + footer -->
          <Transition name="config-drop">
            <div v-if="configDropOpen" class="config-drop-panel" @click.stop>
              <div v-if="showSearch" class="cdrop-search">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>
                </svg>
                <AInput unstyled
                  ref="searchInput"
                  v-model="runQuery"
                  type="text"
                  placeholder="筛选运行配置…"
                  spellcheck="false"
                  @input="onQueryInput"
                  @keydown="onDropKeydown"
                />
                <span class="cdrop-count">{{ filteredConfigs.length }}/{{ runConfigs!.length }}</span>
              </div>

              <div ref="listRef" class="cdrop-list">
                <div
                  v-for="(cfg, i) in filteredConfigs"
                  :key="cfg.id"
                  class="cdrop-item"
                  :class="{ active: cfg.id === activeRunConfig?.id, 'kbd-hl': i === highlightIndex, running: isRowRunning(cfg) }"
                  v-tooltip="cfg.command"
                  @click="selectConfig(cfg.id)"
                  @mouseenter="highlightIndex = i"
                >
                  <span class="cdrop-check">{{ cfg.id === activeRunConfig?.id ? '✓' : '' }}</span>
                  <span class="cdrop-name">{{ cfg.name }}</span>
                  <!-- 该行正在跑：常驻停止按钮（不靠 hover 显隐），点了停掉它；
                       否则照旧 hover/键盘高亮才显的 ▶ 运行按钮。 -->
                  <button v-if="isRowRunning(cfg)" class="cdrop-stop" @click.stop="$emit('stop-project', cfg.id)">
                    <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor"><rect x="1" y="1" width="6" height="6" rx="0.5"/></svg>
                  </button>
                  <button v-else class="cdrop-run" @click.stop="runDirect(cfg.id)">
                    <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor"><polygon points="2,1 9,5 2,9"/></svg>
                  </button>
                </div>
                <div v-if="filteredConfigs.length === 0" class="cdrop-empty">没有匹配的运行配置</div>
              </div>

              <div class="cdrop-sep" />
              <div class="cdrop-action" @click="openEditor">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
                项目任务…
              </div>
              <div v-if="showSearch" class="cdrop-foot">
                <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
                <span><kbd>Enter</kbd> 运行</span>
                <span><kbd>Esc</kbd> 关闭</span>
              </div>
            </div>
          </Transition>
        </div>
      </template>

      <!-- Fallback run button when no configs detected yet：无任务可跑时点它打开
           「项目任务」（识别 / 新建），不是死路 -->
      <button
        v-else-if="projectName"
        class="titlebar-run-btn"
        v-tooltip="'项目任务'"
        @click.stop="$emit('run-project')"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
          <polygon points="2,1 9,5 2,9"/>
        </svg>
      </button>

      <!-- 工作台终端 (Ctrl+`)：运行按钮右边，独立元素始终可见
           （不进 run-group 的 v-if/v-else-if，否则无项目时按钮消失） -->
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

    </div>

    <!-- Center: 搜索框。App 经 #search 插槽放入 ACommandPalette（输入框 + 下拉面板，VS Code 式）；
         没有插槽内容时退回点击即触发 open-palette 的占位按钮 -->
    <slot name="search">
      <button class="titlebar-search-trigger" @click="$emit('open-palette')">
        <Icon class="titlebar-search-icon" name="search" :size="13" />
        <span class="titlebar-search-text">搜索...</span>
        <kbd class="titlebar-search-kbd">Ctrl+P</kbd>
      </button>
    </slot>

    <!-- Right: window controls -->
    <div class="titlebar-right">
      <NotificationBell />
      <AppProcessIndicator :workspace-root="workspaceRoot" />
      <LspIndicator ref="lspIndicatorRef" :workspace-root="workspaceRoot" />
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
/* 远程 Host 窗口：用强调色标出「你不在本机」 */
.titlebar-host.remote {
  color: var(--aide-accent);
  border-color: var(--aide-accent);
}

.titlebar-sep {
  color: var(--aide-text-muted);
  font-size: 12px;
  opacity: 0.4;
}

.titlebar-project {
  font-size: 12px;
  font-weight: 500;
  color: var(--aide-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 160px;
}

.titlebar-branch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--aide-text-muted);
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  padding: 2px 8px 2px 5px;
  border-radius: 99px;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-shadow: var(--aide-highlight-inset);
}

.titlebar-branch-icon {
  flex-shrink: 0;
  opacity: 0.7;
}

.titlebar-run-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  background: none;
  border: 1px solid transparent;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-success);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.titlebar-run-btn:hover {
  background: color-mix(in srgb, var(--aide-success) 12%, transparent);
  border-color: color-mix(in srgb, var(--aide-success) 30%, transparent);
}

/* ── Center: search ── */

.titlebar-search-trigger {
  flex: 1;
  max-width: 360px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-md);
  padding: 5px 12px;
  color: var(--aide-text-muted);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  box-shadow: var(--aide-highlight-inset);
  transition: all var(--aide-ease-t);
}

.titlebar-search-trigger:hover {
  background: var(--aide-surface-hover);
  border-color: var(--aide-surface-hover);
}

.titlebar-search-icon {
  flex-shrink: 0;
  opacity: 0.6;
}

.titlebar-search-text {
  flex: 1;
  text-align: left;
}

.titlebar-search-kbd {
  margin-left: auto;
  background: var(--aide-bg-deep);
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  color: var(--aide-text-muted);
  border: 1px solid var(--aide-border);
  font-family: inherit;
}

/* ── Right section ── */

.titlebar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: 100%;
}

/* ── Run config group ── */

.run-group {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1px;
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  overflow: visible;
  box-shadow: var(--aide-highlight-inset);
}

.run-config-sel {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px 3px 8px;
  background: none;
  border: none;
  border-right: 1px solid var(--aide-border);
  border-radius: 0;
  color: var(--aide-text-primary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s;
  max-width: 130px;
}
.run-config-sel:hover {
  background: var(--aide-surface-hover);
}
.run-config-sel.open {
  background: var(--aide-surface-hover);
}

.run-config-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100px;
}

.run-config-chevron {
  flex-shrink: 0;
  opacity: 0.5;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.5;
  transition: transform 0.14s ease;
}
.run-config-chevron.open {
  transform: rotate(180deg);
}

.run-play-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  background: none;
  border: none;
  color: var(--aide-success);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s, color 0.12s;
}
.run-play-btn:hover {
  background: color-mix(in srgb, var(--aide-success) 12%, transparent);
  color: var(--aide-success);
}

/* ── Config dropdown panel ── */
/* Click-to-open, searchable, keyboard-navigable. Running state is shown only
   by the main play/stop button — no per-row or selector status dots here. */

.config-drop-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: 300px;
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-md);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  z-index: 950;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  backdrop-filter: var(--aide-surface-blur);
}

.cdrop-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border-bottom: 1px solid var(--aide-border);
}
.cdrop-search svg {
  color: var(--aide-text-muted);
  flex-shrink: 0;
}
.cdrop-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--aide-text-primary);
  font-size: 12.5px;
  font-family: inherit;
}
.cdrop-search input::placeholder {
  color: var(--aide-text-muted);
}
.cdrop-count {
  font-size: 10.5px;
  color: var(--aide-text-muted);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.cdrop-list {
  max-height: 320px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0;
  scrollbar-width: thin;
  scrollbar-color: var(--aide-surface-active) transparent;
}
.cdrop-list::-webkit-scrollbar {
  width: 8px;
}
.cdrop-list::-webkit-scrollbar-thumb {
  background: var(--aide-surface-active);
  border-radius: 4px;
  border: 2px solid var(--aide-bg-raised);
}
.cdrop-list::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--aide-surface-active) 60%, var(--aide-text-muted));
}

.cdrop-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 11px;
  cursor: pointer;
  transition: background 0.1s;
}
.cdrop-item:hover,
.cdrop-item.kbd-hl {
  background: var(--aide-surface-default);
}
.cdrop-item.active .cdrop-name {
  color: var(--aide-accent, var(--aide-info));
}

.cdrop-check {
  width: 12px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--aide-accent, var(--aide-info));
  text-align: center;
}

.cdrop-name {
  flex: 1;
  font-size: 12.5px;
  color: var(--aide-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cdrop-run {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: none;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--aide-success);
  border-radius: 4px;
}
.cdrop-item:hover .cdrop-run,
.cdrop-item.kbd-hl .cdrop-run {
  display: flex;
}
.cdrop-run:hover {
  background: color-mix(in srgb, var(--aide-success) 14%, transparent);
}

/* 正在跑的配置行：停止按钮常驻可见（不靠 hover 显隐），danger 色；行名加粗，
   让用户一眼看出这行在跑（而非卡在 hover 才显的 ▶ 运行按钮）。 */
.cdrop-stop {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--aide-danger);
  border-radius: 4px;
}
.cdrop-stop:hover {
  background: color-mix(in srgb, var(--aide-danger) 14%, transparent);
}
.cdrop-item.running .cdrop-name {
  color: var(--aide-text-primary);
  font-weight: 600;
}

.cdrop-empty {
  padding: 22px 12px;
  text-align: center;
  color: var(--aide-text-muted);
  font-size: 12px;
}

.cdrop-sep {
  height: 1px;
  background: var(--aide-border);
  margin: 3px 0;
}

.cdrop-action {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 11px;
  cursor: pointer;
  color: var(--aide-text-muted);
  font-size: 12px;
  transition: background 0.1s, color 0.1s;
}
.cdrop-action:hover {
  background: var(--aide-surface-default);
  color: var(--aide-text-primary);
}

.cdrop-foot {
  padding: 6px 11px;
  border-top: 1px solid var(--aide-border);
  font-size: 10.5px;
  color: var(--aide-text-muted);
  display: flex;
  gap: 12px;
  align-items: center;
}
.cdrop-foot kbd {
  font-family: inherit;
  font-size: 10px;
  background: var(--aide-bg-deep);
  border: 1px solid var(--aide-border);
  border-radius: 3px;
  padding: 0 4px;
  color: var(--aide-text-secondary);
}

/* ── Dropdown transition ── */

.config-drop-enter-active,
.config-drop-leave-active {
  transition: opacity var(--aide-ease-t), transform var(--aide-ease-t);
}
.config-drop-enter-from,
.config-drop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

/* ── Stop button ── */

.run-stop-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  background: none;
  border: none;
  color: var(--aide-danger);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s, color 0.12s;
}
.run-stop-btn:hover {
  background: color-mix(in srgb, var(--aide-danger) 12%, transparent);
}

/* ── Restart button ── */

.run-restart-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  background: none;
  border: none;
  border-left: 1px solid var(--aide-border);
  color: var(--aide-text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s, color 0.12s;
}
.run-restart-btn:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

/* ── Workbench terminal button ── */
/* 标题栏左部的 icon-only 边框按钮，与「打开目录」同语言（边框 + radius-sm），
   供工作台终端、未来其它 icon 入口复用。 */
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

/* ── Open folder button ── */

.titlebar-open-folder-btn {
  display: flex; align-items: center; justify-content: center;
  height: 26px; padding: 0 10px; background: none; border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm); color: var(--aide-text-secondary);
  cursor: pointer; flex-shrink: 0; transition: background 0.12s, border-color 0.12s, color 0.12s;
  font-family: inherit;
}
.titlebar-open-folder-btn:hover {
  background: var(--aide-surface-hover);
  border-color: color-mix(in srgb, var(--aide-text-secondary) 30%, transparent);
  color: var(--aide-text-primary);
}
.titlebar-open-folder-text {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.titlebar-workspaces {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 420px;
  overflow: hidden;
}
.titlebar-ws {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 160px;
}
</style>
