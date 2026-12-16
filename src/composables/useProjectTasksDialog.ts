import { ref } from "vue";
import type { WorkspaceRef } from "./usePaneLayout";

/**
 * 「项目任务」对话框的全局单例状态。
 * 入口在会话输入框的 ＋ 菜单「打开」分组：按该会话所属工作区打开，
 * 不再依赖旧的全局主工作区。
 */
const target = ref<WorkspaceRef | null>(null);

export function useProjectTasksDialog() {
  return {
    target,
    open(ws: WorkspaceRef) {
      target.value = ws;
    },
    close() {
      target.value = null;
    },
  };
}
