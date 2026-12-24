/**
 * 「打开工作区语言环境面板」的跨组件路由：文件头的语言状态浮层里点「工作区语言环境 →」时，
 * 先确保该工作区的文件树窄标签在前台，再让文件树里的入口面板自动展开。
 * 形制同 useFileTreeReveal（一次请求、匹配工作区的消费方取走即清空）。
 */
import { ref } from "vue";

const pending = ref<{ wsPath: string } | null>(null);

function requestOpen(wsPath: string) {
  if (wsPath) pending.value = { wsPath };
}

/** 匹配该工作区的文件树取走请求（取走即清空）。路径比较在 Windows 下大小写不敏感。 */
function takeOpen(wsPath: string): boolean {
  const cur = pending.value;
  if (!cur) return false;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (norm(cur.wsPath) !== norm(wsPath)) return false;
  pending.value = null;
  return true;
}

export function useLanguageEnvReveal() {
  return { pending, requestOpen, takeOpen };
}
