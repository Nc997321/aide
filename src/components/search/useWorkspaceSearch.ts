/**
 * 搜索浮层「工作区」档的状态：内容搜索（防抖 + 竞态保护）、选项开关、替换预览与应用。
 * 浮层只消费返回的 ref 与函数，不直接碰 api。
 */
import { computed, ref, watch } from "vue";
import { api } from "../../api";
import { joinPath } from "@aide/sdk/utils/fileMentions";
import type {
  ApplyResult,
  ReplacePreviewResponse,
  SearchOptions,
  SearchResponse,
} from "@aide/sdk/types";

const DEBOUNCE_MS = 300;
const RESULT_LIMIT = 500;

export function useWorkspaceSearch(getWorkspacePath: () => string) {
  const useRegex = ref(false);
  const caseSensitive = ref(false);
  const wholeWord = ref(false);
  const fileMask = ref("");
  const searching = ref(false);
  const error = ref("");
  const result = ref<SearchResponse | null>(null);
  const expanded = ref<Set<string>>(new Set());
  const lastQuery = ref("");

  const previewing = ref(false);
  const preview = ref<ReplacePreviewResponse | null>(null);
  const previewError = ref("");
  const applying = ref(false);

  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const options = computed<SearchOptions>(() => ({
    useRegex: useRegex.value,
    caseSensitive: caseSensitive.value,
    wholeWord: wholeWord.value,
    fileMask: fileMask.value.trim() || null,
    limit: RESULT_LIMIT,
  }));

  function clearResults() {
    result.value = null;
    error.value = "";
    searching.value = false;
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  /** 输入变化调用：非空 300ms 后发请求；清空立即复位（并作废在途请求）。 */
  function schedule(query: string) {
    clearTimer();
    lastQuery.value = query;
    const trimmed = query.trim();
    if (!trimmed) {
      seq++;
      clearResults();
      return;
    }
    seq++;
    timer = setTimeout(() => void run(trimmed), DEBOUNCE_MS);
  }

  async function run(query: string) {
    const ws = getWorkspacePath();
    if (!ws) {
      clearResults();
      return;
    }
    const mySeq = ++seq;
    searching.value = true;
    error.value = "";
    try {
      const res = await api.searchInFiles(query, ws, options.value);
      if (mySeq !== seq) return;
      result.value = res;
      expanded.value = new Set(res.files.map((g) => g.file));
    } catch (e) {
      if (mySeq !== seq) return;
      error.value = String(e);
      result.value = null;
    } finally {
      if (mySeq === seq) searching.value = false;
    }
  }

  function toggleGroup(file: string) {
    const next = new Set(expanded.value);
    if (next.has(file)) next.delete(file);
    else next.add(file);
    expanded.value = next;
  }

  function clearPreview() {
    preview.value = null;
    previewError.value = "";
  }

  async function runPreview(replaceWith: string) {
    const ws = getWorkspacePath();
    const query = lastQuery.value.trim();
    if (!ws || !query) return;
    previewing.value = true;
    previewError.value = "";
    preview.value = null;
    try {
      preview.value = await api.replaceInFilesPreview(query, replaceWith, ws, options.value);
    } catch (e) {
      previewError.value = String(e);
    } finally {
      previewing.value = false;
    }
  }

  /** 写盘替换：内容用预览返回的 replaced（服务端权威计算）。失败返回 null 并给出错误。 */
  async function applyAll(): Promise<ApplyResult | null> {
    const ws = getWorkspacePath();
    const pv = preview.value;
    if (!ws || !pv) return null;
    applying.value = true;
    try {
      const files = pv.files.map((f) => ({
        path: joinPath(ws, f.file),
        content: f.replaced,
      }));
      return await api.applyReplacements(files);
    } catch (e) {
      previewError.value = String(e);
      return null;
    } finally {
      applying.value = false;
    }
  }

  function reset() {
    clearTimer();
    seq++;
    useRegex.value = false;
    caseSensitive.value = false;
    wholeWord.value = false;
    fileMask.value = "";
    lastQuery.value = "";
    clearResults();
    clearPreview();
    previewing.value = false;
    applying.value = false;
  }

  // 选项变化时，如果已有查询就重搜（清空预览避免 diff 与当前选项不一致）
  watch([useRegex, caseSensitive, wholeWord, fileMask], () => {
    clearPreview();
    if (lastQuery.value.trim()) schedule(lastQuery.value);
  });

  return {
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
    schedule,
    toggleGroup,
    runPreview,
    applyAll,
    clearPreview,
    reset,
  };
}
