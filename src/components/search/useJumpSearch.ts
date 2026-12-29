/**
 * 搜索浮层「跳转」档（原 Ctrl+P 命令面板的能力）：
 * 空查询 = 最近会话 / 最近文件 / 命令；输入后 = 会话 / 文件 / 命令三段过滤。
 */
import { ref } from "vue";
import { api } from "../../api";
import { useRecent } from "../../composables/useRecent";
import { useSessionNames } from "../../composables/useSessionNames";
import { useWorkspaces } from "../../composables/useWorkspaces";
import { useSettings } from "../../composables/useSettings";
import { orderWithPinned } from "../../utils/projectRecency";
import { timeAgo } from "../../utils/time";
import type { Session } from "@aide/sdk/types";
import type { JumpCommand, JumpItem, JumpSection } from "./types";

const DEBOUNCE_MS = 150;
const LIMIT = 8;
const FILE_FETCH_LIMIT = 50;

export interface JumpSearchDeps {
  getWorkspacePath: () => string;
  getCommands: () => JumpCommand[];
  openSession: (sessionId: string) => void;
  openRecentSession: (wsKey: string, sessionId: string) => void;
  openFile: (path: string) => void;
  /** 切到某个已登记工作区（复用侧栏切换入口） */
  openWorkspace: (wsKey: string) => void;
}

function relDisplay(root: string, absPath: string): string {
  const norm = absPath.replace(/\\/g, "/");
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (base && norm.toLowerCase().startsWith(base.toLowerCase())) {
    return norm.slice(base.length).replace(/^\/+/, "");
  }
  return norm;
}

function basename(p: string): string {
  return p.replace(/\\/g, "/").split("/").pop() || p;
}

export function useJumpSearch(deps: JumpSearchDeps) {
  const sections = ref<JumpSection[]>([]);
  const loading = ref(false);

  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function commandItems(): JumpItem[] {
    return deps.getCommands().map((c) => ({
      id: c.id,
      kind: "command",
      label: c.label,
      description: c.description,
      icon: c.icon,
      run: () => c.action(),
    }));
  }

  function recentItems(): JumpItem[] {
    const { sessions, files } = useRecent();
    const names = useSessionNames().names;
    const root = deps.getWorkspacePath();
    const out: JumpItem[] = [];
    for (const s of sessions.value) {
      out.push({
        id: `recent-session-${s.session_id}`,
        kind: "session",
        label: names[s.session_id] || s.name,
        description: `${s.ws_name} · ${timeAgo(s.ts)}`,
        run: () => deps.openRecentSession(s.ws_key, s.session_id),
      });
    }
    for (const f of files.value) {
      out.push({
        id: `recent-file-${f.path}`,
        kind: "file",
        label: f.name,
        description: `${relDisplay(root, f.path)} · ${timeAgo(f.ts)}`,
        path: f.path,
        run: () => deps.openFile(f.path),
      });
    }
    return out;
  }

  function buildRecentSections(): JumpSection[] {
    const items = [...recentItems(), ...commandItems()];
    return items.length ? [{ title: "最近访问", items }] : [];
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function schedule(query: string) {
    clearTimer();
    const trimmed = query.trim();
    if (!trimmed) {
      seq++;
      loading.value = false;
      sections.value = buildRecentSections();
      return;
    }
    seq++;
    loading.value = true;
    timer = setTimeout(() => void run(trimmed), DEBOUNCE_MS);
  }

  async function searchSessions(needle: string): Promise<JumpItem[]> {
    try {
      const list: Session[] = await api.listSessions();
      return list
        .filter((s) => s.name.toLowerCase().includes(needle))
        .slice(0, LIMIT)
        .map((s) => ({
          id: `session-${s.id}`,
          kind: "session",
          label: s.name,
          description: timeAgo(s.timestamp),
          run: () => deps.openSession(s.id),
        }));
    } catch {
      return [];
    }
  }

  async function searchFiles(query: string, needle: string): Promise<JumpItem[]> {
    const ws = deps.getWorkspacePath();
    if (!ws) return [];
    try {
      const paths = await api.findFilesByName(query, ws, FILE_FETCH_LIMIT);
      return paths.slice(0, LIMIT).map((p) => ({
        id: `file-${p}`,
        kind: "file",
        label: basename(p),
        description: relDisplay(ws, p),
        path: p,
        run: () => deps.openFile(p),
      }));
    } catch {
      return [];
    }
  }

  /** 按名字/路径匹配已登记工作区（目录不存在的跳过，切不过去；置顶项排前）。 */
  function searchWorkspaces(needle: string): JumpItem[] {
    const { workspaces, activeKey } = useWorkspaces();
    const pinned = new Set(useSettings().settings.pinnedProjects ?? []);
    const matched = workspaces.value
      .filter((w) => !w.missing)
      .filter((w) => `${basename(w.name)} ${w.name}`.toLowerCase().includes(needle));
    return orderWithPinned(matched, (w) => pinned.has(w.key))
      .slice(0, LIMIT)
      .map((w) => ({
        id: `workspace-${w.key}`,
        kind: "workspace" as const,
        label: basename(w.name),
        description: w.key === activeKey.value ? `${w.name} · 当前` : w.name,
        icon: "folder",
        run: () => deps.openWorkspace(w.key),
      }));
  }

  async function run(query: string) {
    const mySeq = ++seq;
    loading.value = true;
    const needle = query.toLowerCase();
    const commands = commandItems().filter((c) =>
      `${c.label} ${c.description ?? ""}`.toLowerCase().includes(needle),
    );
    const [sessions, files] = await Promise.all([
      searchSessions(needle),
      searchFiles(query, needle),
    ]);
    if (mySeq !== seq) return;
    loading.value = false;
    const next: JumpSection[] = [];
    const workspaces = searchWorkspaces(needle);
    if (workspaces.length) next.push({ title: "项目", items: workspaces });
    if (sessions.length) next.push({ title: "会话", items: sessions });
    if (files.length) next.push({ title: "文件", items: files });
    if (commands.length) next.push({ title: "操作", items: commands });
    sections.value = next;
  }

  function reset() {
    clearTimer();
    seq++;
    sections.value = [];
    loading.value = false;
  }

  return { sections, loading, schedule, reset };
}
