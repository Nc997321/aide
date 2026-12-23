<script setup lang="ts">
/**
 * 全局搜索浮层（Ctrl+P）：一个浮层、两档范围——
 *   · 快速打开（默认第一档）：文件 / 会话 / 命令 / 最近访问（承接原命令面板）
 *   · 文件树：搜索/替换整个工作区的代码内容（替换走 diff 预览 → 全部应用）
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
import { joinPath } from "@aide/sdk/utils/fileMentions";
import type { SearchMatch } from "@aide/sdk/types";
import SearchResults from "./SearchResults.vue";
import JumpResults from "./JumpResults.vue";
import ReplacePreview from "./ReplacePreview.vue";
import { useWorkspaceSearch } from "./useWorkspaceSearch";
import { useJumpSearch } from "./useJumpSearch";
import { flattenExpandedMatches } from "./searchModel";
import type { JumpCommand, JumpItem, SearchScope } from "./types";

const props = withDefaults(
  defineProps<{
    open: boolean;
    /** 当前工作区根；空（日常模式）时「文件树」档不可用 */
    workspacePath?: string;
    /** 快速打开档的命令条目（App 组装） */
    commands?: JumpCommand[];
  }>(),
  { workspacePath: "", commands: () => [] },
);

const emit = defineEmits<{
  close: [];
  "open-recent-session": [payload: { wsKey: string; sessionId: string }];
}>();

const SCOPE_LABEL: Record<SearchScope, string> = { workspace: "文件树", jump: "快速打开" };
const SCOPE_OPTIONS: Array<{ value: SearchScope; label: string; hint: string }> = [
  { value: "jump", label: "快速打开", hint: "文件、会话、命令与最近访问" },
  { value: "workspace", label: "文件树", hint: "搜索整个工作区的代码内容（查找与替换）" },
];
const PLACEHOLDER: Record<SearchScope, string> = {
  workspace: "搜索文件树内容…（支持正则、文件掩码）",
  jump: "快速打开文件、会话或命令…",
};

const scope = ref<SearchScope>("jump");
const scopeMenuOpen = ref(false);
const scopeWrapRef = ref<HTMLElement | null>(null);
const query = ref("");
const mode = ref<"search" | "replace">("search");
const showMask = ref(false);
const replaceWith = ref("");
const selected = ref(0);
const openedHint = ref("");
const inputRef = ref<AInputHandle | null>(null);
const replaceInputRef = ref<AInputHandle | null>(null);
const bodyRef = ref<HTMLElement | null>(null);
const { toastState, showToast } = useToast();
let hintTimer: ReturnType<typeof setTimeout> | null = null;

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
} = useWorkspaceSearch(() => props.workspacePath);

const {
  sections: jumpSections,
  loading: jumpLoading,
  schedule: scheduleJump,
  reset: resetJump,
} = useJumpSearch({
  getWorkspacePath: () => props.workspacePath,
  getCommands: () => props.commands,
  openSession: (sessionId) => usePaneLayout().openSession(sessionId),
  openRecentSession: (wsKey, sessionId) => emit("open-recent-session", { wsKey, sessionId }),
  openFile: (path) => {
    void useFileViewer().open(path);
  },
});

const placeholder = computed(() => PLACEHOLDER[scope.value]);
const navMatches = computed(() =>
  scope.value === "workspace" ? flattenExpandedMatches(result.value, expanded.value) : [],
);
const navJump = computed(() =>
  scope.value === "jump" ? jumpSections.value.flatMap((s) => s.items) : [],
);
const jumpCount = computed(() => jumpSections.value.reduce((n, s) => n + s.items.length, 0));

const footerText = computed(() => {
  if (openedHint.value) return openedHint.value;
  if (scope.value === "workspace") {
    if (preview.value) {
      if (preview.value.files.length === 0) return "没有可替换的命中";
      return `共 ${preview.value.files.length} 个文件将被修改，应用前请核对 diff`;
    }
    if (error.value) return "";
    if (searching.value) return "搜索中…";
    if (!query.value.trim()) return "";
    if (!result.value || result.value.total === 0) return "没有匹配项";
    return (
      `${result.value.files.length} 个文件 · ${result.value.total} 处匹配` +
      (result.value.truncated ? " · 结果已截断" : "")
    );
  }
  if (jumpLoading.value) return "搜索中…";
  if (!query.value.trim()) return jumpSections.value.length ? "最近访问" : "";
  return jumpSections.value.length ? `${jumpCount.value} 条结果` : "没有匹配项";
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
  if (scope.value === "workspace") {
    clearPreview();
    scheduleWsSearch(query.value);
  } else {
    scheduleJump(query.value);
  }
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
  void viewer.openAndScrollTo(joinPath(props.workspacePath, m.file), m.line);
  setOpenedHint(`已打开 ${m.file} : ${m.line}`);
  inputRef.value?.focus();
}

function onToggleGroup(file: string) {
  toggleGroup(file);
  inputRef.value?.focus();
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
  const n = scope.value === "workspace" ? navMatches.value.length : navJump.value.length;
  if (!n) return;
  selected.value = (selected.value + delta + n) % n;
  void nextTick(scrollSelectedIntoView);
}

function activateSelected() {
  if (scope.value === "jump") {
    const item = navJump.value[selected.value];
    if (item) runJumpItem(item);
    return;
  }
  const match = navMatches.value[selected.value];
  if (match) openMatch(match);
}

function onQueryKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (scopeMenuOpen.value) {
      scopeMenuOpen.value = false;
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

function toggleScopeMenu() {
  scopeMenuOpen.value = !scopeMenuOpen.value;
}

function pickScope(next: SearchScope) {
  if (next === "workspace" && !props.workspacePath) return;
  scope.value = next;
  scopeMenuOpen.value = false;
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
  if (!scopeMenuOpen.value) return;
  const wrap = scopeWrapRef.value;
  if (wrap && !wrap.contains(e.target as Node)) scopeMenuOpen.value = false;
}

function onDocKeydown(e: KeyboardEvent) {
  if (!props.open || e.defaultPrevented || e.key !== "Escape") return;
  e.preventDefault();
  if (scopeMenuOpen.value) {
    scopeMenuOpen.value = false;
    return;
  }
  emit("close");
}

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      scopeMenuOpen.value = false;
      inputRef.value?.blur();
      return;
    }
    scope.value = "jump";
    mode.value = "search";
    showMask.value = false;
    replaceWith.value = "";
    selected.value = 0;
    openedHint.value = "";
    scopeMenuOpen.value = false;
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
        <div class="so-head">
          <div ref="scopeWrapRef" class="so-scope-wrap">
            <button
              type="button"
              class="so-scope-chip"
              :class="{ open: scopeMenuOpen }"
              title="切换搜索范围"
              @click="toggleScopeMenu"
            >
              <span>{{ SCOPE_LABEL[scope] }}</span>
              <svg class="so-chev" width="10" height="10" viewBox="0 0 16 16" fill="none">
                <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <div v-if="scopeMenuOpen" class="so-scope-menu" role="menu">
              <button
                v-for="opt in SCOPE_OPTIONS"
                :key="opt.value"
                type="button"
                class="so-scope-opt"
                :data-scope="opt.value"
                :class="{ active: scope === opt.value }"
                :disabled="opt.value === 'workspace' && !workspacePath"
                role="menuitemradio"
                :aria-checked="scope === opt.value"
                @click="pickScope(opt.value)"
              >
                <b>{{ opt.label }}<span class="so-check">✓</span></b>
                <span>{{ opt.hint }}</span>
              </button>
            </div>
          </div>
          <span class="so-search-ico"><Icon name="search" :size="15" /></span>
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
          <div v-if="scope === 'workspace'" class="so-toggles">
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

        <div v-if="scope === 'workspace' && showMask" class="so-row">
          <span class="so-row-label">掩码</span>
          <AInput unstyled v-model="fileMask" class="so-row-input" placeholder="如 *.ts,*.vue" spellcheck="false" />
        </div>
        <div v-if="scope === 'workspace' && mode === 'replace'" class="so-row">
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
          <template v-if="scope === 'workspace'">
            <div v-if="previewError" class="so-status error">{{ previewError }}</div>
            <ReplacePreview v-if="preview" :preview="preview" />
            <div v-else-if="error" class="so-status error">{{ error }}</div>
            <div v-else-if="!query.trim()" class="so-empty">
              <div class="so-empty-orb"><Icon name="search" :size="20" /></div>
              <div class="so-empty-title">输入关键词，搜索文件树里的代码内容</div>
              <div class="so-empty-hint">
                支持 Aa 区分大小写 · ab 全词 · .* 正则 · ≋ 文件掩码<br>
                左上角可切换范围：快速打开（文件·会话·命令）/ 文件树；文件内查找请直接在编辑器里按 Ctrl+F
              </div>
            </div>
            <div v-else-if="searching" class="so-status"><span class="so-spinner" />搜索中…</div>
            <div v-else-if="result && result.total === 0" class="so-status">
              没有找到匹配项 · 试试调整关键词或关闭选项
            </div>
            <SearchResults
              v-else-if="result"
              :result="result"
              :expanded="expanded"
              :selected="selected"
              @toggle="onToggleGroup"
              @select="selected = $event"
              @open="openMatch"
            />
          </template>
          <template v-else>
            <JumpResults
              v-if="jumpSections.length"
              :sections="jumpSections"
              :selected="selected"
              @select="selected = $event"
              @run="runJumpItem"
            />
            <div v-else-if="jumpLoading" class="so-status"><span class="so-spinner" />搜索中…</div>
            <div v-else class="so-status">
              {{ query.trim() ? "没有匹配的文件、会话或命令 · 换个关键词试试" : "暂无最近访问" }}
            </div>
          </template>
        </div>

        <div class="so-foot">
          <span class="so-foot-count">{{ footerText }}</span>
          <button
            v-if="scope === 'workspace' && preview"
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

.so-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
}

.so-scope-wrap {
  position: relative;
  flex: none;
}

.so-scope-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}

.so-scope-chip:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.so-chev {
  color: var(--aide-text-muted);
  transition: transform var(--aide-ease-t);
}

.so-scope-chip.open .so-chev {
  transform: rotate(180deg);
}

.so-scope-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 30;
  width: 246px;
  padding: 4px;
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-md);
  background: var(--aide-bg-raised);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  backdrop-filter: var(--aide-surface-blur);
}

.so-scope-opt {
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

.so-scope-opt:hover:not(:disabled) {
  background: var(--aide-surface-hover);
}

.so-scope-opt.active {
  background: var(--aide-accent-subtle);
}

.so-scope-opt:disabled {
  opacity: 0.45;
  cursor: default;
}

.so-scope-opt b {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--aide-text-primary);
  font-size: 12px;
  font-weight: 600;
}

.so-check {
  margin-left: auto;
  color: var(--aide-accent);
  font-size: 11px;
  visibility: hidden;
}

.so-scope-opt.active .so-check {
  visibility: visible;
}

.so-scope-opt > span {
  font-size: 10.5px;
}

.so-search-ico {
  flex: none;
  display: inline-flex;
  color: var(--aide-text-muted);
}

.so-input {
  flex: 1;
  min-width: 0;
  padding: 4px 0;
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
  padding: 0 12px 9px 46px;
}

.so-row-label {
  flex: none;
  width: 46px;
  margin-left: -40px;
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
