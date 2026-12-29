<script setup lang="ts">
/**
 * 全局搜索浮层（Ctrl+P）：顶部标签栏分类——
 *   所有（文件·会话·操作·文本合并）/ 文件 / 会话 / 操作 / 文本（搜索替换整个工作区内容）
 * 编辑器与终端里的 Ctrl+F 不经过这里（各自的原位查找保持原样）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AInput from "@/ui/AInput.vue";
import type { AInputHandle } from "@/ui/input";
import AToast from "@/ui/AToast.vue";
import Icon from "../Icon.vue";
import { vOverlayLayer } from "../../directives/overlayLayer";
import { useToast } from "../../composables/useToast";
import { useFileViewer } from "../../composables/useFileViewer";
import { usePaneLayout } from "../../composables/usePaneLayout";
import { useWorkspaces } from "../../composables/useWorkspaces";
import { joinPath } from "@aide/sdk/utils/fileMentions";
import type { SearchMatch } from "@aide/sdk/types";
import SearchResults from "./SearchResults.vue";
import JumpResults from "./JumpResults.vue";
import ReplacePreview from "./ReplacePreview.vue";
import { useWorkspaceSearch } from "./useWorkspaceSearch";
import { useJumpSearch } from "./useJumpSearch";
import { flattenExpandedMatches } from "./searchModel";
import type { JumpCommand, JumpItem, JumpSection, SearchTab } from "./types";

const props = withDefaults(
  defineProps<{
    open: boolean;
    /** 当前工作区根；空（日常模式）时「文本」标签不可用 */
    workspacePath?: string;
    /** 快速打开的命令条目（App 组装） */
    commands?: JumpCommand[];
  }>(),
  { workspacePath: "", commands: () => [] },
);

const emit = defineEmits<{
  close: [];
  "open-recent-session": [payload: { wsKey: string; sessionId: string }];
  "open-workspace": [payload: { wsKey: string }];
}>();

const TABS: Array<{ value: SearchTab; label: string }> = [
  { value: "all", label: "所有" },
  { value: "sessions", label: "会话" },
  { value: "commands", label: "操作" },
  { value: "text", label: "文件" },
];
const PLACEHOLDER: Record<SearchTab, string> = {
  all: "搜索文件、会话、操作或文本内容…",
  sessions: "按名称搜索会话…",
  commands: "搜索操作…",
  text: "搜索文件名或文件内容…（支持正则、文件掩码）",
};
const KIND_TAB_LABEL: Record<"file" | "session" | "command", string> = {
  file: "文件",
  session: "会话",
  command: "操作",
};

const tab = ref<SearchTab>("all");
const query = ref("");
const mode = ref<"search" | "replace">("search");
const showMask = ref(false);
const replaceWith = ref("");
const selected = ref(0);
const openedHint = ref("");
const inputRef = ref<AInputHandle | null>(null);
const replaceInputRef = ref<AInputHandle | null>(null);
const bodyRef = ref<HTMLElement | null>(null);
const wsMenuOpen = ref(false);
const wsWrapRef = ref<HTMLElement | null>(null);
/** 文本搜索的目标工作区根；默认当前工作区，可在下拉里换成其他已登记工作区 */
const targetRoot = ref("");
const { workspaces, refresh: refreshWorkspaces } = useWorkspaces();
const { toastState, showToast } = useToast();
let hintTimer: ReturnType<typeof setTimeout> | null = null;

const isTextTab = computed(() => tab.value === "text");
const usesContent = computed(() => tab.value === "text" || tab.value === "all");
/** 文本标签用选中的目标工作区；「所有」按当前工作区搜文本 */
const activeRoot = computed(() => (isTextTab.value ? targetRoot.value : props.workspacePath));

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

function baseName(p: string): string {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}

const targetOptions = computed<Array<{ path: string; missing: boolean; active: boolean }>>(() => {
  const list = workspaces.value.map((w) => ({
    path: w.name,
    missing: w.missing,
    active: !!props.workspacePath && samePath(w.name, props.workspacePath),
  }));
  if (props.workspacePath && !list.some((o) => samePath(o.path, props.workspacePath))) {
    list.unshift({ path: props.workspacePath, missing: false, active: true });
  }
  return list;
});

const textAvailable = computed(() => !!props.workspacePath || targetOptions.value.length > 0);

const {
  useRegex,
  caseSensitive,
  wholeWord,
  fileMask,
  searching,
  error,
  result,
  expanded,
  previewing,
  preview,
  previewError,
  applying,
  schedule: scheduleWsSearch,
  toggleGroup,
  runPreview,
  applyAll,
  clearPreview,
  reset: resetWsSearch,
} = useWorkspaceSearch(() => activeRoot.value);

const {
  sections: jumpSections,
  loading: jumpLoading,
  schedule: scheduleJump,
  reset: resetJump,
} = useJumpSearch({
  getWorkspacePath: () => activeRoot.value,
  getCommands: () => props.commands,
  openSession: (sessionId) => usePaneLayout().openSession(sessionId),
  openRecentSession: (wsKey, sessionId) => emit("open-recent-session", { wsKey, sessionId }),
  openFile: (path) => {
    void useFileViewer().open(path);
  },
  openWorkspace: (wsKey) => emit("open-workspace", { wsKey }),
});

const kindFilter = computed<"file" | "session" | "command" | null>(() => {
  if (tab.value === "text") return "file";
  if (tab.value === "sessions") return "session";
  if (tab.value === "commands") return "command";
  return null;
});

const visibleJumpSections = computed<JumpSection[]>(() => {
  const filter = kindFilter.value;
  if (!filter) return jumpSections.value;
  return jumpSections.value
    .map((section) => {
      const items = section.items.filter((item) => item.kind === filter);
      let title = section.title;
      if (filter === "file") title = "文件名";
      else if (title === "最近访问") title = KIND_TAB_LABEL[filter];
      return { title, items };
    })
    .filter((section) => section.items.length > 0);
});

const placeholder = computed(() => PLACEHOLDER[tab.value]);
const navJump = computed(() => visibleJumpSections.value.flatMap((s) => s.items));
const navMatches = computed(() =>
  usesContent.value ? flattenExpandedMatches(result.value, expanded.value) : [],
);
const hasJumpOrText = computed(
  () =>
    visibleJumpSections.value.length > 0 ||
    (tab.value === "all" && !!result.value && result.value.total > 0),
);
const showTextSection = computed(
  () => tab.value === "all" && !!result.value && result.value.total > 0,
);

const emptyJumpText = computed(() => {
  if (query.value.trim()) {
    if (tab.value === "sessions") return "没有匹配的会话 · 换个关键词试试";
    if (tab.value === "commands") return "没有匹配的操作 · 换个关键词试试";
    return "没有匹配的项目、文件、会话、操作或文本 · 换个关键词试试";
  }
  if (tab.value === "commands") return "暂无可用操作";
  return "暂无最近访问";
});

const footerText = computed(() => {
  if (openedHint.value) return openedHint.value;
  if (tab.value === "text") {
    if (preview.value) {
      if (preview.value.files.length === 0) return "没有可替换的命中";
      return `共 ${preview.value.files.length} 个文件将被修改，应用前请核对 diff`;
    }
    if (error.value) return "";
    if (!query.value.trim()) return "";
    if (searching.value || jumpLoading.value) return "搜索中…";
    const j = navJump.value.length;
    const t = result.value?.total ?? 0;
    if (!j && !t) return "没有匹配项";
    const parts: string[] = [];
    if (j) parts.push(`${j} 个文件名匹配`);
    if (t) parts.push(`${result.value!.files.length} 个文件 · ${t} 处匹配`);
    return parts.join(" · ") + (result.value?.truncated ? " · 结果已截断" : "");
  }
  if (tab.value === "all") {
    if (!query.value.trim()) return jumpSections.value.length ? "最近访问" : "";
    if (jumpLoading.value || searching.value) return "搜索中…";
    const j = navJump.value.length;
    const t = result.value?.total ?? 0;
    if (!j && !t) return "没有匹配项";
    const parts: string[] = [];
    if (j) parts.push(`${j} 条快速结果`);
    if (t) parts.push(`${t} 处文本匹配`);
    return parts.join(" · ") + (result.value?.truncated ? " · 结果已截断" : "");
  }
  if (jumpLoading.value) return "搜索中…";
  if (!query.value.trim()) return visibleJumpSections.value.length ? "最近访问" : "";
  return navJump.value.length ? `${navJump.value.length} 条结果` : "没有匹配项";
});

watch([result, jumpSections], () => {
  selected.value = 0;
});

watch(query, () => {
  selected.value = 0;
  openedHint.value = "";
  runActive();
});

function runActive() {
  if (tab.value === "text") {
    clearPreview();
    if (!query.value.trim()) {
      resetJump();
      scheduleWsSearch(query.value);
      return;
    }
    scheduleJump(query.value);
    scheduleWsSearch(query.value);
    return;
  }
  scheduleJump(query.value);
  if (tab.value === "all") scheduleWsSearch(query.value);
}

function setOpenedHint(text: string) {
  openedHint.value = text;
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    openedHint.value = "";
  }, 1600);
}

function openMatch(m: SearchMatch) {
  const viewer = useFileViewer();
  void viewer.openAndScrollTo(joinPath(activeRoot.value, m.file), m.line);
  setOpenedHint(`已打开 ${m.file} : ${m.line}`);
  inputRef.value?.focus();
}

function onToggleGroup(file: string) {
  toggleGroup(file);
  inputRef.value?.focus();
}

function onTextSelect(index: number) {
  selected.value = navJump.value.length + index;
}

function runJumpItem(item: JumpItem) {
  item.run();
  emit("close");
}

function scrollSelectedIntoView() {
  const el = bodyRef.value?.querySelector<HTMLElement>(".sr-match-row.selected, .jr-row.selected");
  el?.scrollIntoView?.({ block: "nearest" });
}

function moveSelection(delta: number) {
  const n = navJump.value.length + navMatches.value.length;
  if (!n) return;
  selected.value = (selected.value + delta + n) % n;
  void nextTick(scrollSelectedIntoView);
}

function activateSelected() {
  const jumpCount = navJump.value.length;
  if (selected.value >= jumpCount) {
    const match = navMatches.value[selected.value - jumpCount];
    if (match) openMatch(match);
    return;
  }
  const item = navJump.value[selected.value];
  if (item) runJumpItem(item);
}

function onQueryKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (wsMenuOpen.value) {
      wsMenuOpen.value = false;
      return;
    }
    emit("close");
    return;
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveSelection(1);
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    moveSelection(-1);
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    activateSelected();
  }
}

function pickTab(next: SearchTab) {
  if (next === "text" && !textAvailable.value) return;
  if (next === tab.value) return;
  tab.value = next;
  wsMenuOpen.value = false;
  if (next === "text" && !targetRoot.value) {
    targetRoot.value = targetOptions.value.find((o) => !o.missing)?.path ?? "";
  }
  selected.value = 0;
  openedHint.value = "";
  clearPreview();
  runActive();
  void nextTick(() => inputRef.value?.focus());
}

function toggleWsMenu() {
  wsMenuOpen.value = !wsMenuOpen.value;
}

function pickTarget(path: string) {
  wsMenuOpen.value = false;
  if (samePath(path, targetRoot.value)) {
    inputRef.value?.focus();
    return;
  }
  targetRoot.value = path;
  selected.value = 0;
  openedHint.value = "";
  clearPreview();
  runActive();
  void nextTick(() => inputRef.value?.focus());
}

function clearQuery() {
  query.value = "";
  inputRef.value?.focus();
}

function toggleOpt(name: "useRegex" | "caseSensitive" | "wholeWord") {
  clearPreview();
  if (name === "useRegex") useRegex.value = !useRegex.value;
  else if (name === "caseSensitive") caseSensitive.value = !caseSensitive.value;
  else wholeWord.value = !wholeWord.value;
  inputRef.value?.focus();
}

function toggleMask() {
  showMask.value = !showMask.value;
  if (!showMask.value) fileMask.value = "";
  inputRef.value?.focus();
}

function toggleReplace() {
  mode.value = mode.value === "replace" ? "search" : "replace";
  clearPreview();
  if (mode.value === "replace") void nextTick(() => replaceInputRef.value?.focus());
  else inputRef.value?.focus();
}

async function startPreview() {
  if (!query.value.trim() || previewing.value) return;
  await runPreview(replaceWith.value);
}

function onReplaceKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Enter") {
    e.preventDefault();
    void startPreview();
  } else if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  }
}

async function onApplyAll() {
  const res = await applyAll();
  if (!res) return;
  const ok = res.succeeded.length;
  const fail = res.failed.length;
  if (fail === 0) showToast(`已替换 ${ok} 个文件`, "success");
  else showToast(`替换完成：${ok} 成功，${fail} 失败`, "danger");
  clearPreview();
  scheduleWsSearch(query.value);
}

function onDocMouseDown(e: MouseEvent) {
  if (!wsMenuOpen.value) return;
  const wrap = wsWrapRef.value;
  if (wrap && !wrap.contains(e.target as Node)) wsMenuOpen.value = false;
}

function onDocKeydown(e: KeyboardEvent) {
  if (!props.open || e.defaultPrevented || e.key !== "Escape") return;
  e.preventDefault();
  if (wsMenuOpen.value) {
    wsMenuOpen.value = false;
    return;
  }
  emit("close");
}

watch(
  () => props.workspacePath,
  (p) => {
    targetRoot.value = p;
  },
);

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      wsMenuOpen.value = false;
      inputRef.value?.blur();
      return;
    }
    tab.value = "all";
    mode.value = "search";
    showMask.value = false;
    replaceWith.value = "";
    selected.value = 0;
    openedHint.value = "";
    wsMenuOpen.value = false;
    targetRoot.value = props.workspacePath;
    void refreshWorkspaces();
    resetWsSearch();
    resetJump();
    query.value = "";
    await nextTick();
    runActive();
    await nextTick();
    if (props.open) inputRef.value?.focus();
  },
  { immediate: true },
);

onMounted(() => {
  document.addEventListener("mousedown", onDocMouseDown);
  document.addEventListener("keydown", onDocKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onDocMouseDown);
  document.removeEventListener("keydown", onDocKeydown);
  if (hintTimer) clearTimeout(hintTimer);
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="so-scrim" v-overlay-layer @mousedown.self="emit('close')">
      <div class="so-panel" role="dialog" aria-label="搜索">
        <div class="so-tabs" role="tablist" aria-label="搜索分类">
          <button
            v-for="t in TABS"
            :key="t.value"
            type="button"
            class="so-tab"
            :class="{ active: tab === t.value }"
            :data-tab="t.value"
            :disabled="t.value === 'text' && !textAvailable"
            role="tab"
            :aria-selected="tab === t.value"
            @click="pickTab(t.value)"
          >{{ t.label }}</button>
        </div>

        <div class="so-search-row">
          <div class="so-searchbox">
            <span class="so-search-ico"><Icon name="search" :size="15" /></span>
            <div v-if="isTextTab" ref="wsWrapRef" class="so-ws-wrap">
              <button
                type="button"
                class="so-ws-chip"
                :class="{ open: wsMenuOpen }"
                :title="`搜索的项目：${targetRoot || '未选择'}`"
                @click="toggleWsMenu"
              >
                <span class="so-ws-name">{{ targetRoot ? baseName(targetRoot) : "选择项目" }}</span>
                <svg class="so-chev" width="10" height="10" viewBox="0 0 16 16" fill="none">
                  <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <div v-if="wsMenuOpen" class="so-ws-menu" role="menu">
                <button
                  v-for="opt in targetOptions"
                  :key="opt.path"
                  type="button"
                  class="so-ws-opt"
                  :class="{ active: targetRoot && samePath(opt.path, targetRoot) }"
                  :disabled="opt.missing"
                  role="menuitemradio"
                  :aria-checked="!!targetRoot && samePath(opt.path, targetRoot)"
                  @click="pickTarget(opt.path)"
                >
                  <b>
                    {{ baseName(opt.path) }}
                    <span v-if="opt.active" class="so-ws-badge">当前</span>
                    <span class="so-check">✓</span>
                  </b>
                  <span>{{ opt.path }}{{ opt.missing ? "（目录不存在）" : "" }}</span>
                </button>
                <div v-if="targetOptions.length === 0" class="so-ws-empty">暂无已登记的项目</div>
              </div>
            </div>
            <AInput
              unstyled
              ref="inputRef"
              v-model="query"
              class="so-input"
              :placeholder="placeholder"
              spellcheck="false"
              @keydown="onQueryKeydown"
            />
            <button v-if="query" type="button" class="so-clear" title="清空" @click="clearQuery">×</button>
            <div v-if="isTextTab" class="so-toggles">
              <button
                type="button"
                class="so-tog"
                :class="{ on: caseSensitive }"
                title="区分大小写 (Aa)"
                :aria-pressed="caseSensitive"
                @click="toggleOpt('caseSensitive')"
              >Aa</button>
              <button
                type="button"
                class="so-tog"
                :class="{ on: wholeWord }"
                title="全词匹配 (ab)"
                :aria-pressed="wholeWord"
                @click="toggleOpt('wholeWord')"
              >ab</button>
              <button
                type="button"
                class="so-tog"
                :class="{ on: useRegex }"
                title="正则表达式 (.*)"
                :aria-pressed="useRegex"
                @click="toggleOpt('useRegex')"
              >.*</button>
              <button
                type="button"
                class="so-tog"
                :class="{ on: showMask }"
                title="文件掩码"
                :aria-pressed="showMask"
                @click="toggleMask"
              >≋</button>
              <button
                type="button"
                class="so-mode-btn"
                :class="{ on: mode === 'replace' }"
                title="替换模式"
                @click="toggleReplace"
              >替换</button>
            </div>
          </div>
        </div>

        <div v-if="isTextTab && showMask" class="so-row">
          <span class="so-row-label">掩码</span>
          <AInput unstyled v-model="fileMask" class="so-row-input" placeholder="如 *.ts,*.vue" spellcheck="false" />
        </div>
        <div v-if="isTextTab && mode === 'replace'" class="so-row">
          <span class="so-row-label">替换为</span>
          <AInput
            unstyled
            ref="replaceInputRef"
            v-model="replaceWith"
            class="so-row-input"
            placeholder="输入替换内容…（支持 $1 捕获组）"
            spellcheck="false"
            @keydown="onReplaceKeydown"
          />
          <button
            type="button"
            class="so-preview-btn"
            :disabled="!query.trim() || previewing"
            @click="startPreview"
          >{{ previewing ? "预览中…" : "预览替换" }}</button>
        </div>

        <div class="so-sep" />

        <div ref="bodyRef" class="so-body">
          <template v-if="isTextTab">
            <div v-if="previewError" class="so-status error">{{ previewError }}</div>
            <ReplacePreview v-if="preview" :preview="preview" />
            <div v-else-if="!query.trim()" class="so-empty">
              <div class="so-empty-orb"><Icon name="search" :size="20" /></div>
              <div class="so-empty-title">搜索文件名或文件内容</div>
              <div class="so-empty-hint">
                支持 Aa 区分大小写 · ab 全词 · .* 正则 · ≋ 文件掩码（作用于内容搜索）<br>
                左侧可切换要搜索的项目；文件内查找请直接在编辑器里按 Ctrl+F
              </div>
            </div>
            <template v-else>
              <div v-if="error" class="so-status error">{{ error }}</div>
              <JumpResults
                v-if="visibleJumpSections.length"
                :sections="visibleJumpSections"
                :selected="selected < navJump.length ? selected : -1"
                @select="selected = $event"
                @run="runJumpItem"
              />
              <template v-if="result && result.total > 0">
                <div class="so-subhead">文本匹配</div>
                <SearchResults
                  :result="result"
                  :expanded="expanded"
                  :selected="selected >= navJump.length ? selected - navJump.length : -1"
                  @toggle="onToggleGroup"
                  @select="onTextSelect"
                  @open="openMatch"
                />
              </template>
              <div v-if="jumpLoading || searching" class="so-status"><span class="so-spinner" />搜索中…</div>
              <div
                v-else-if="!error && !visibleJumpSections.length && (!result || result.total === 0)"
                class="so-status"
              >没有匹配项 · 试试调整关键词或关闭选项</div>
            </template>
          </template>
          <template v-else>
            <div v-if="tab === 'all' && error" class="so-status error">{{ error }}</div>
            <JumpResults
              v-if="visibleJumpSections.length"
              :sections="visibleJumpSections"
              :selected="selected < navJump.length ? selected : -1"
              @select="selected = $event"
              @run="runJumpItem"
            />
            <template v-if="showTextSection && result">
              <div class="so-subhead">文本匹配</div>
              <SearchResults
                :result="result"
                :expanded="expanded"
                :selected="selected >= navJump.length ? selected - navJump.length : -1"
                @toggle="onToggleGroup"
                @select="onTextSelect"
                @open="openMatch"
              />
            </template>
            <div v-if="jumpLoading || (tab === 'all' && searching)" class="so-status">
              <span class="so-spinner" />搜索中…
            </div>
            <div v-else-if="!hasJumpOrText" class="so-status">{{ emptyJumpText }}</div>
          </template>
        </div>

        <div class="so-foot">
          <span class="so-foot-count">{{ footerText }}</span>
          <button
            v-if="isTextTab && preview"
            type="button"
            class="so-apply-btn"
            :disabled="applying || preview.files.length === 0"
            @click="onApplyAll"
          >{{ applying ? "应用中…" : `全部应用（${preview.files.length} 个文件）` }}</button>
          <span v-else class="so-foot-hints">
            <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
            <span><kbd>Enter</kbd> 打开</span>
            <span><kbd>Esc</kbd> 关闭</span>
          </span>
        </div>

        <AToast :state="toastState" placement="inside-bottom" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.so-scrim {
  position: fixed;
  inset: 0;
  z-index: 9400;
  background: var(--aide-bg-overlay);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
}

.so-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(760px, calc(100vw - 40px));
  /* 结果多时把可用高度吃满（只受视口限制）；结果少时 height:auto 自然缩到内容高度 */
  max-height: calc(100vh - 100px);
  margin: 50px auto 0;
  overflow: hidden;
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  background: var(--aide-bg-raised);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
  color: var(--aide-text-primary);
  font-family: var(--aide-font-ui);
}

.so-tabs {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--aide-border-subtle);
}

.so-tab {
  position: relative;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--aide-text-muted);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  user-select: none;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}

.so-tab:hover:not(:disabled) {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.so-tab.active {
  color: var(--aide-text-primary);
  font-weight: 600;
}

.so-tab.active::after {
  content: "";
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--aide-accent);
}

.so-tab:disabled {
  opacity: 0.4;
  cursor: default;
}

.so-search-row {
  flex: none;
  padding: 10px 12px;
}

.so-searchbox {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 0 10px;
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  background: var(--aide-bg-deep);
  transition: border-color var(--aide-ease-t), box-shadow var(--aide-ease-t);
}

.so-searchbox:focus-within {
  border-color: var(--aide-focus-border);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--aide-accent) 16%, transparent);
}

.so-ws-wrap {
  position: relative;
  flex: none;
}

.so-ws-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  max-width: 180px;
  padding: 0 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}

.so-ws-chip:hover,
.so-ws-chip.open {
  background: transparent;
  color: var(--aide-text-primary);
}

.so-ws-chip:hover .so-chev,
.so-ws-chip.open .so-chev {
  color: var(--aide-text-secondary);
}

.so-ws-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.so-chev {
  flex: none;
  color: var(--aide-text-muted);
  transition: transform var(--aide-ease-t);
}

.so-ws-chip.open .so-chev {
  transform: rotate(180deg);
}

.so-ws-menu {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 30;
  width: 290px;
  max-height: 300px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-md);
  background: var(--aide-bg-raised);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  backdrop-filter: var(--aide-surface-blur);
}

.so-ws-opt {
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--aide-text-muted);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.so-ws-opt:hover:not(:disabled) {
  background: var(--aide-surface-hover);
}

.so-ws-opt.active {
  background: var(--aide-accent-subtle);
}

.so-ws-opt:disabled {
  opacity: 0.45;
  cursor: default;
}

.so-ws-opt b {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--aide-text-primary);
  font-size: 12px;
  font-weight: 600;
}

.so-ws-opt > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
}

.so-ws-badge {
  padding: 0 5px;
  border: 1px solid var(--aide-border-subtle);
  border-radius: 999px;
  background: var(--aide-surface-default);
  color: var(--aide-text-muted);
  font-size: 9.5px;
  font-weight: 400;
}

.so-check {
  margin-left: auto;
  color: var(--aide-accent);
  font-size: 11px;
  visibility: hidden;
}

.so-ws-opt.active .so-check {
  visibility: visible;
}

.so-ws-empty {
  padding: 10px;
  color: var(--aide-text-muted);
  font-size: 11px;
  text-align: center;
}

.so-search-ico {
  flex: none;
  display: inline-flex;
  color: var(--aide-text-muted);
}

.so-input {
  flex: 1;
  min-width: 0;
  padding: 6px 0;
  background: none;
  border: none;
  outline: none;
  color: var(--aide-text-primary);
  font-family: inherit;
  font-size: 14px;
}

.so-input::placeholder {
  color: var(--aide-text-muted);
}

.so-clear {
  flex: none;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--aide-text-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.so-clear:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.so-toggles {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding-left: 6px;
  border-left: 1px solid var(--aide-border-subtle);
}

.so-tog,
.so-mode-btn {
  height: 24px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--aide-text-muted);
  font-family: var(--aide-font-mono);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}

.so-tog {
  min-width: 26px;
  padding: 0 6px;
}

.so-tog:hover,
.so-mode-btn:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.so-tog.on {
  border-color: color-mix(in srgb, var(--aide-accent) 35%, transparent);
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
}

.so-mode-btn {
  margin-left: 4px;
  padding: 0 10px;
  border-color: var(--aide-border);
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-family: var(--aide-font-ui);
  font-size: 11.5px;
}

.so-mode-btn.on {
  border-color: color-mix(in srgb, var(--aide-accent) 38%, transparent);
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
}

.so-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 10px;
}

.so-row-label {
  flex: none;
  width: 46px;
  color: var(--aide-text-muted);
  font-size: 11px;
  text-align: right;
}

.so-row-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  background: var(--aide-bg-deep);
  outline: none;
  color: var(--aide-text-primary);
  font-family: var(--aide-font-mono);
  font-size: 12.5px;
}

.so-row-input:focus {
  border-color: var(--aide-focus-border);
}

.so-row-input::placeholder {
  color: var(--aide-text-muted);
  font-family: var(--aide-font-ui);
}

.so-preview-btn,
.so-apply-btn {
  flex: none;
  height: 30px;
  padding: 0 12px;
  border: 1px solid color-mix(in srgb, var(--aide-accent) 34%, transparent);
  border-radius: var(--aide-radius-sm);
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.so-preview-btn:hover:not(:disabled),
.so-apply-btn:hover:not(:disabled) {
  border-color: var(--aide-accent);
}

.so-preview-btn:disabled,
.so-apply-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.so-sep {
  flex: none;
  height: 1px;
  background: var(--aide-border-subtle);
}

.so-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 6px 8px;
}

.so-subhead {
  padding: 9px 10px 4px;
  color: var(--aide-text-muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.so-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px 4px;
  color: var(--aide-text-muted);
  font-size: 11px;
}

.so-status.error {
  color: var(--aide-danger);
  word-break: break-all;
}

.so-spinner {
  flex: none;
  width: 11px;
  height: 11px;
  border: 1.5px solid var(--aide-border-strong);
  border-top-color: var(--aide-accent);
  border-radius: 50%;
  animation: so-spin 0.7s linear infinite;
}

@keyframes so-spin {
  to {
    transform: rotate(360deg);
  }
}

.so-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 46px 20px 50px;
  color: var(--aide-text-muted);
  text-align: center;
}

.so-empty-orb {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 1px solid color-mix(in srgb, var(--aide-accent) 22%, transparent);
  border-radius: 13px;
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
}

.so-empty-title {
  color: var(--aide-text-secondary);
  font-size: 13px;
}

.so-empty-hint {
  font-size: 11.5px;
  line-height: 1.8;
}

.so-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 12px;
  border-top: 1px solid var(--aide-border-subtle);
  background: var(--aide-bg-deep);
  color: var(--aide-text-muted);
  font-size: 11px;
}

.so-foot-count {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.so-foot-hints {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.so-foot-hints span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.so-foot-hints kbd {
  padding: 1px 5px;
  border: 1px solid var(--aide-border);
  border-radius: 4px;
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-family: var(--aide-font-mono);
  font-size: 10px;
}
</style>
