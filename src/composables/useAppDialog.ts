import { ref } from "vue";
import type { WorkspaceRef } from "./usePaneLayout";

/**
 * 应用弹窗的全局单例状态：会话输入框 ＋ 菜单里由应用声明的入口（`entries[].slot = "composer-plus"`）
 * 打开它。弹窗绑定打开时那个会话所属的工作区，不跟随窗口当下的活动工作区。
 */
export interface AppDialogState {
  appId: string;
  /** 入口的 label（弹窗标题）。 */
  label: string;
  /** 所属会话的工作区；没有工作区时为 null。 */
  ws: WorkspaceRef | null;
}

const dialog = ref<AppDialogState | null>(null);

export function useAppDialog() {
  return {
    dialog,
    open(appId: string, ws: WorkspaceRef | null, label?: string) {
      dialog.value = { appId, ws, label: label || appId };
    },
    /** 关掉弹窗；传 appId 时只关这个应用的（应用自己调 `ui.close` 用）。 */
    close(appId?: string) {
      if (appId && dialog.value?.appId !== appId) return;
      dialog.value = null;
    },
  };
}
