/**
 * 「在文件树中定位」的窄标签路由：App 收到 revealInTreePath 后记下待办，
 * 对应工作区的文件树窄标签（NarrowTabContent 里挂的那棵）消费并 revealFile。
 * 这样多棵文件树（多工作区窄标签）各看各的归属，不会定位到别的树里。
 */
import { ref } from "vue";

export interface FileTreeRevealRequest {
  wsPath: string;
  filePath: string;
}

const pending = ref<FileTreeRevealRequest | null>(null);

function requestFileTreeReveal(wsPath: string, filePath: string) {
  pending.value = { wsPath, filePath };
}

/** 匹配该工作区的文件树取走请求（取走即清空）。路径比较在 Windows 下大小写不敏感。 */
function takeFileTreeReveal(wsPath: string): string | null {
  const cur = pending.value;
  if (!cur) return null;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (norm(cur.wsPath) !== norm(wsPath)) return null;
  pending.value = null;
  return cur.filePath;
}

export function useFileTreeReveal() {
  return {
    pending,
    requestFileTreeReveal,
    takeFileTreeReveal,
  };
}
