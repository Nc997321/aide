<script setup lang="ts">
/**
 * 终端中标签内容：一张中标签 = 一个 PTY 会话。
 * 多开由 paneLayout 建标签时分配 terminalId；本组件挂载时把对应 xterm 容器搬进来
 * （标签跨分屏组移动时同一会话复用原 xterm），卸载时仅当标签已从布局移除才杀进程。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { hostApi } from "@aide/sdk";
import { useWorkbenchTerminal } from "../../composables/useWorkbenchTerminal";
import { useSettings } from "../../composables/useSettings";
import { matchShortcut } from "../../utils/shortcut";
import { useTerminalSearch } from "../../composables/useTerminalSearch";
import { usePaneLayout } from "../../composables/usePaneLayout";
import TerminalSearchBar from "../workbenchterminal/SearchBar.vue";
import TerminalCommandBar from "../workbenchterminal/CommandBar.vue";
import type { TabItem } from "../../composables/paneLayout/tree";
import "xterm/css/xterm.css";

const props = defineProps<{ tab: TabItem; active: boolean }>();
const wb = useWorkbenchTerminal();
const pl = usePaneLayout();
const search = useTerminalSearch();
const searchBarRef = ref<InstanceType<typeof TerminalSearchBar>>();
const containerRef = ref<HTMLDivElement | null>(null);
const cwd = ref("");
let attached = false;
let runPoll: ReturnType<typeof setInterval> | null = null;
let unmounted = false;

const terminalId = computed(() => props.tab.terminalId ?? "");
const activeTask = computed(() => (terminalId.value ? wb.taskOf(terminalId.value) : undefined));
const shellName = computed(() => (terminalId.value ? wb.shellNameOf(terminalId.value) : ""));
const oscTitle = computed(() => (terminalId.value ? wb.oscTitleOf(terminalId.value) : ""));
const exited = computed(() => (terminalId.value ? wb.isExited(terminalId.value) : false));
const isShell = computed(() => (props.tab.terminalKind ?? "shell") === "shell");

function resolveCwd(): Promise<string> {
  if (props.tab.terminalHome) {
    return hostApi.current().then((h) => h.home).catch(() => "");
  }
  return Promise.resolve(props.tab.wsPath ?? "");
}

function attachNow() {
  if (unmounted) return;
  const el = containerRef.value;
  const id = terminalId.value;
  if (!el || !id) return;
  if (wb.hasSession(id)) {
    if (runPoll) { clearInterval(runPoll); runPoll = null; }
    wb.attachContainer(id, el);
    attached = true;
  }
}

async function ensure() {
  const id = terminalId.value;
  if (!id) return;
  cwd.value = await resolveCwd();
  if (!wb.hasSession(id)) {
    if (isShell.value) {
      wb.ensureShellSession(id, {
        workspaceKey: props.tab.wsKey ?? props.tab.wsPath ?? "terminal",
        cwd: cwd.value,
      });
    }
  }
  await nextTick();
  if (unmounted) return;
  attachNow();
  // shell 进程等 xterm 挂进真实容器、按真实尺寸适配之后再起（PTY 行列数从第一帧就对）
  if (isShell.value) wb.startShellSession(id, cwd.value);
  if (!attached && !isShell.value) {
    // run 会话由项目任务流程随后 attachSession 创建：轮询等它出现（最多 ~3s）
    let tries = 0;
    runPoll = setInterval(() => {
      tries += 1;
      attachNow();
      if (attached || tries > 100) {
        if (runPoll) { clearInterval(runPoll); runPoll = null; }
      }
    }, 30);
  }
}

watch(() => props.active, async (on) => {
  if (!on) return;
  await nextTick();
  const id = terminalId.value;
  const el = containerRef.value;
  if (id && el && wb.hasSession(id)) {
    wb.attachContainer(id, el);
    attached = true;
  }
});

// shell 启动后标题更新为实际 shell 名（用户目录终端保留固定基名）
watch(shellName, (name) => {
  if (!name || props.tab.terminalHome) return;
  pl.setMediumTabTitle(props.tab.id, name);
});
// 程序经 OSC 0/2 设的标题（含旋转符动画）覆盖基名；清空即回退基名（含用户目录终端的固定标题）
watch(oscTitle, (title) => pl.setMediumTabLiveTitle(props.tab.id, title), { immediate: true });

const settings = useSettings().settings;

function onKeydown(e: KeyboardEvent) {
  if (matchShortcut(e, settings.keybindings?.terminalSearch || "Ctrl+F")) {
    e.preventDefault();
    e.stopPropagation();
    search.open();
    void nextTick(() => searchBarRef.value?.focusInput());
    return;
  }
  if (e.key === "Escape" && search.visible.value) {
    e.preventDefault();
    e.stopPropagation();
    search.close();
  }
}

function onRestart() {
  if (terminalId.value) void wb.restart(terminalId.value, cwd.value);
}

onMounted(() => {
  void ensure();
});

onBeforeUnmount(() => {
  unmounted = true;
  if (runPoll) { clearInterval(runPoll); runPoll = null; }
  const id = terminalId.value;
  if (!id) return;
  if (!pl.hasTab(props.tab.id)) {
    wb.closeSession(id);
  }
  // 标签只是跨分屏组移动：会话与 xterm div 原样保留，新组挂载后重新 attachContainer 搬过去
});
</script>

<template>
  <div ref="containerRef" class="term-pane" :class="{ 'term-pane--hidden': !active }" @keydown.capture="onKeydown">
    <TerminalSearchBar v-if="search.visible.value" ref="searchBarRef" />
    <div
      v-if="exited && isShell"
      class="term-exited"
      tabindex="0"
      @keydown.enter.prevent="onRestart"
      @click="onRestart"
    >
      <div class="term-exited__title">Shell 已退出</div>
      <div class="term-exited__hint">按 Enter 或点击重启</div>
    </div>
    <div v-if="activeTask" class="term-task-layer">
      <TerminalCommandBar :task="activeTask" />
    </div>
  </div>
</template>

<style scoped>
.term-pane {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--aide-bg-base);
}

.term-pane :deep(.wb-term-pane) {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.term-pane :deep(.wb-term-pane .xterm) {
  padding: 8px 10px;
  height: 100%;
}
.term-pane :deep(.wb-term-pane .xterm-viewport) {
  scrollbar-width: thin;
  scrollbar-color: var(--aide-surface-default) transparent;
}
.term-pane :deep(.wb-term-pane .xterm-viewport::-webkit-scrollbar) { width: 6px; }
.term-pane :deep(.wb-term-pane .xterm-viewport::-webkit-scrollbar-thumb) {
  background: var(--aide-surface-default);
  border-radius: 3px;
}

.term-task-layer {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 8px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  pointer-events: none;
}
.term-task-layer > * { pointer-events: auto; }

.term-exited {
  position: absolute;
  inset: 0;
  z-index: 5;
  background: var(--aide-bg-overlay);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  outline: none;
}
.term-exited__title { font-size: 14px; color: var(--aide-text-secondary); }
.term-exited__hint { font-size: 12px; color: var(--aide-text-muted); }
</style>
