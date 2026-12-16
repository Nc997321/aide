/** 中标签拖拽的当前拖动源（模块级瞬态，不进持久化）。 */
import { reactive } from "vue";

export const paneDrag = reactive<{
  tabId: string | null;
  sourceGroupId: string | null;
}>({ tabId: null, sourceGroupId: null });

export function startTabDrag(tabId: string, sourceGroupId: string) {
  paneDrag.tabId = tabId;
  paneDrag.sourceGroupId = sourceGroupId;
}

export function endTabDrag() {
  paneDrag.tabId = null;
  paneDrag.sourceGroupId = null;
}
