import type { MenuItem } from "../composables/useContextMenu";
import { useModal } from "../composables/useModal";
import { useFileViewer } from "../composables/useFileViewer";
import { useFileClipboard } from "../composables/useFileClipboard";
import { usePaneLayout } from "../composables/usePaneLayout";
import { useNarrowTabs } from "../composables/useNarrowTabs";
import { useAutomation } from "../composables/useAutomation";
import { useTabOpeners } from "../composables/useTabOpeners";
import type { AutomationTask } from "../api/automation";
import { useMentionInserter } from "../composables/useMentionInserter";
import { api } from "../api";
import { forgetSubsession, useSubsessions } from "../composables/useSubsessions";
import { requestCloseWindow, closeOtherWindows } from "../components/fileviewer/closeWindow";
import SessionHandoffDialog from "../components/SessionHandoffDialog.vue";
import { useSessionNames } from "../composables/useSessionNames";
import { ensureWorkspaceKnown, useSessionWorkspaces } from "../composables/useSessionWorkspaces";
import { useSessionState } from "../composables/useSessionState";
import { exportFileName, formatSessionMarkdown } from "../utils/sessionExport";
import type { SessionContinued } from "@aide/sdk/api";

function sep(): MenuItem {
  return { label: "", separator: true };
}

const modal = useModal();
const cb = useFileClipboard();
const mentionInserter = useMentionInserter();

// ── File context menu ──

export function fileMenuItems(
  path: string,
  projectRoot: string,
  onDeleted?: () => void,
): MenuItem[] {
  const fileName = path.split(/[/\\]/).pop() || path;
  const viewer = useFileViewer();
  return [
    { label: "查看/编辑", icon: "file", action: () => viewer.open(path) },
    { label: "其他方式打开", icon: "external", action: () => api.fileOpen(path) },
    { label: "在文件资源管理器中打开", icon: "folder-open", action: () => api.showInExplorer(path) },
    { label: "复制路径", icon: "copy", action: () => navigator.clipboard.writeText(path) },
    {
      label: "复制相对路径",
      icon: "copy",
      action: () => {
        const rel = path.startsWith(projectRoot)
          ? path.slice(projectRoot.length).replace(/^[/\\]/, "")
          : path;
        navigator.clipboard.writeText(rel);
      },
    },
    sep(),
    {
      label: "重命名",
      icon: "edit",
      action: async () => {
        const newName = await modal.prompt("重命名文件", `「${fileName}」的新名称`, "重命名");
        if (!newName || newName === fileName) return;
        const newPath = path.slice(0, path.length - fileName.length) + newName;
        await api.moveFile(path, newPath);
        onDeleted?.();
      },
    },
    { label: "添加到对话", icon: "quote", action: () => mentionInserter.insertMention(path, false) },
    // 文件语义复制/剪切（= Ctrl+C/X）：应用内 + 系统剪贴板双写
    { label: "复制", icon: "copy", action: () => cb.copyWithOs([path]) },
    { label: "剪切", icon: "cut", action: () => cb.cutWithOs([path]) },
    sep(),
    {
      label: "删除",
      icon: "trash",
      danger: true,
      action: async () => {
        const ok = await modal.confirm("删除文件", `确定要删除「${fileName}」吗？`, "删除", true);
        if (!ok) return;
        await api.deleteFile(path);
        onDeleted?.();
      },
    },
  ];
}

// ── Directory context menu ──

export function directoryMenuItems(
  path: string,
  projectRoot: string,
  callbacks: {
    onToggle?: () => void;
    onRefresh?: () => void;
    onDeleted?: () => void;
    /** 粘贴时刷新「剪切源」所在目录（不同于本目录的 onRefresh） */
    refreshDir?: (dirPath: string) => void;
  },
): MenuItem[] {
  const { onToggle, onRefresh, onDeleted, refreshDir } = callbacks;
  const dirName = path.split(/[/\\]/).pop() || path;
  return [
    { label: "展开/折叠", icon: "caret", action: onToggle },
    { label: "在文件资源管理器中打开", icon: "folder-open", action: () => api.showInExplorer(path) },
    { label: "复制路径", icon: "copy", action: () => navigator.clipboard.writeText(path) },
    {
      label: "重命名",
      icon: "edit",
      action: async () => {
        const newName = await modal.prompt("重命名文件夹", `「${dirName}」的新名称`, "重命名");
        if (!newName || newName === dirName) return;
        const newPath = path.slice(0, path.length - dirName.length) + newName;
        await api.moveFile(path, newPath);
        onDeleted?.();
      },
    },
    sep(),
    {
      label: "新建文件",
      icon: "file-plus",
      action: async () => {
        const name = await modal.prompt("新建文件", "输入文件名...", "创建");
        if (!name) return;
        await api.createFile(path, name);
        onRefresh?.();
      },
    },
    {
      label: "新建文件夹",
      icon: "folder-plus",
      action: async () => {
        const name = await modal.prompt("新建文件夹", "输入文件夹名...", "创建");
        if (!name) return;
        await api.createDir(path, name);
        onRefresh?.();
      },
    },
    sep(),
    { label: "添加到对话", icon: "quote", action: () => mentionInserter.insertMention(path, true) },
    // 根目录不可复制/剪切（同键盘路径的 root 拦截）
    ...(path !== projectRoot ? [
      { label: "复制", icon: "copy", action: () => cb.copyWithOs([path]) },
      { label: "剪切", icon: "cut", action: () => cb.cutWithOs([path]) },
    ] : []),
    {
      // 粘贴常驻：应用内剪贴板无条目时兜底读系统剪贴板（与 Ctrl+V 同源）
      label: "粘贴",
      icon: "paste",
      action: async () => {
        const entry = await cb.resolvePasteEntry();
        if (!entry) {
          await modal.notice("剪贴板为空", "应用内和系统剪贴板都没有可粘贴的文件");
          return;
        }
        await cb.executePaste(path, {
          onSrcRefresh: (dirs) => {
            if (refreshDir) {
              dirs.forEach(refreshDir);
              return;
            }
            onRefresh?.();
          },
          onDestRefresh: () => onRefresh?.(),
        });
      },
    },
    sep(),
    {
      label: "删除",
      icon: "trash",
      danger: true,
      action: async () => {
        const ok = await modal.confirm("删除文件夹", `确定要删除「${dirName}」及其所有内容吗？`, "删除", true);
        if (!ok) return;
        await api.deleteFile(path);
        onDeleted?.();
      },
    },
  ];
}

// ── File tree blank area ──

export function fileTreeAreaMenuItems(rootPath: string, onRefresh: () => void): MenuItem[] {
  const items: MenuItem[] = [
    { label: "刷新", icon: "refresh", action: onRefresh },
    sep(),
    {
      label: "新建文件",
      icon: "file-plus",
      action: async () => {
        const name = await modal.prompt("新建文件", "输入文件名...", "创建");
        if (!name) return;
        await api.createFile(rootPath, name);
        onRefresh();
      },
    },
    {
      label: "新建文件夹",
      icon: "folder-plus",
      action: async () => {
        const name = await modal.prompt("新建文件夹", "输入文件夹名...", "创建");
        if (!name) return;
        await api.createDir(rootPath, name);
        onRefresh();
      },
    },
    // 粘贴进工作区根（应用内为空时兜底读系统剪贴板，与 Ctrl+V 同源）。
    // 区域菜单只有整树刷新可用，粘贴后的源/目标目录刷新统一走 onRefresh。
    {
      label: "粘贴",
      icon: "paste",
      action: async () => {
        const entry = await cb.resolvePasteEntry();
        if (!entry) {
          await modal.notice("剪贴板为空", "应用内和系统剪贴板都没有可粘贴的文件");
          return;
        }
        await cb.executePaste(rootPath, { onSrcRefresh: () => onRefresh(), onDestRefresh: () => onRefresh() });
      },
    },
  ];
  // 索引维护（更新/全量重建）已迁右侧栏「代码索引」tab——菜单不再收口开关类操作。
  return items;
}

// ── Session context menu ──

export function sessionMenuItems(
  id: string,
  callbacks: {
    onRenamed: (name: string) => void;
    onOptimisticRemove: () => void;
    onDeleteFailed: () => void;
    /** 导出成功后的提示（侧栏 toast）；缺省静默 */
    onExported?: (path: string) => void;
  },
): MenuItem[] {
  const { onRenamed, onOptimisticRemove, onDeleteFailed } = callbacks;
  const pane = usePaneLayout();
  return [
    // 混合 tab 布局：任意工作区的会话都可直接开 tab/分屏，cwd 跟会话归属走
    { label: "在新标签页打开", icon: "tab-new", action: () => pane.openSessionInNewTab(id) },
    { label: "在右侧分屏打开", icon: "split-right", action: () => pane.openSessionInSplit(id, "horizontal") },
    { label: "在下方分屏打开", icon: "split-down", action: () => pane.openSessionInSplit(id, "vertical") },
    {
      label: "接续到新会话…",
      icon: "handoff",
      action: async () => {
        const status = useSessionState().state[id];
        if (status === "running" || status === "attention") {
          await modal.notice("请等当前回合结束", "会话正在运行或等待审批，结束后再生成交接摘要。");
          return;
        }
        const result = await modal.custom<SessionContinued>({
          title: "接续到新会话", component: SessionHandoffDialog, width: "lg",
          props: { sourceId: id, sourceTitle: useSessionNames().displayName(id) },
        });
        if (result) pane.openSessionInNewTab(result.childId);
      },
    },
    sep(),
    {
      label: "重命名",
      icon: "edit",
      action: async () => {
        const name = await modal.prompt("重命名会话", "输入新名称...", "保存");
        if (name) onRenamed(name);
      },
    },
    {
      // 用户可读级别：只导出用户/助手正文（格式与取舍见 utils/sessionExport.ts）
      label: "导出会话…",
      icon: "save",
      action: async () => {
        try {
          await ensureWorkspaceKnown(id);
          const wsPath = useSessionWorkspaces().workspaceOf(id)?.wsPath;
          const name = useSessionNames().displayName(id);
          const { messages } = await api.loadMessages(id);
          if (!messages.length) {
            await modal.notice("没有可导出的内容", "这个会话还没有已保存的对话记录。");
            return;
          }
          const markdown = formatSessionMarkdown(messages, { name, workspacePath: wsPath });
          const saved = await api.saveTextFile(exportFileName(name), markdown);
          if (saved) callbacks.onExported?.(saved);
        } catch (e) {
          await modal.notice("导出会话失败", String(e));
        }
      },
    },
    sep(),
    {
      label: "删除",
      icon: "trash",
      danger: true,
      action: async () => {
        // 有子会话：问连同子会话一起删，还是保留（保留 = 子会话升为顶层，档案里的 parentId 清掉，
        // 不留悬空的父子关系——子会话设计 §8.5-7）
        const children = [...useSubsessions().childrenOfSession(id)];
        let withChildren = false;
        if (children.length) {
          const pick = await modal.choice(
            "删除会话",
            `这个会话派出过 ${children.length} 个子会话。「只删这个」会把子会话留下，变成普通会话。对话记录（.jsonl）删除后无法通过 --resume 恢复。`,
            { confirmLabel: "连同子会话删除", altLabel: "只删这个", danger: true },
          );
          if (pick === "cancel") return;
          withChildren = pick === "confirm";
        } else {
          const ok = await modal.confirm(
            "删除会话",
            "此操作将同时删除 Claude 原生的对话记录（.jsonl），无法通过 --resume 恢复。确定删除？",
            "删除",
            true,
          );
          if (!ok) return;
        }
        // 乐观移除：确认后先把卡片从列表里拿掉（离场动画即刻开始），
        // 后台再真正删除；失败由 onDeleteFailed 回滚列表 + 报错。
        onOptimisticRemove();
        try {
          // 运行中的 sidecar 先杀掉，避免进程泄漏 & 删除后 jsonl 被重新写回
          await api.stopChatSession(id).catch(() => {});
          await api.deleteSession(id);
        } catch {
          onDeleteFailed();
          return;
        }
        void pane.closeSessionTab(id); // 分屏里开着的 tab 一并关掉（fire-and-forget）
        for (const c of children) {
          forgetSubsession(c.id);
          if (withChildren) {
            await api.stopChatSession(c.id).catch(() => {});
            await api.deleteSession(c.id).catch((e: unknown) => console.warn("[删除子会话] 失败:", c.id, e));
            void pane.closeSessionTab(c.id);
          } else {
            await api
              .setSessionMeta(c.id, { parentId: { op: "clear" } })
              .catch((e: unknown) => console.warn("[子会话升为顶层] 失败:", c.id, e));
          }
        }
      },
    },
  ];
}

// ── Sidebar section menu（侧栏分区导航行 ⋯ 菜单）──

/** 「会话」导航行 ⋯：新建入口从分区头 ＋ 按钮收进此处（右槽位 计数⇄⋯ 交互）。 */
export function sessionSectionMenuItems(
  onNewSession: () => void,
  onSwitchToDaily?: () => void,
  onNewProject?: () => void,
): MenuItem[] {
  return [
    // 只有「项目」分区传：把目录登记为工作区（原标题栏「打开目录」）
    ...(onNewProject ? [{ label: "新建项目", icon: "folder-plus", action: onNewProject }] : []),
    { label: "新建会话", icon: "plus", kbd: "Ctrl+N", action: onNewSession },
    // 只有「日常」分区传：把文件树等面板切到日常目录
    ...(onSwitchToDaily ? [{ label: "在文件树中查看日常文件", icon: "folder", action: onSwitchToDaily }] : []),
  ];
}

/** 「自动化」导航行 ⋯：同上，新建任务入口。 */
export function automationSectionMenuItems(onNewTask: () => void): MenuItem[] {
  return [{ label: "新建自动化任务", icon: "automation", action: onNewTask }];
}

/** 自动化任务节点右键：与详情页头部操作对齐（立即运行 / 启停 / 编辑 / 删除）。
 *  详情页的「查看手册 / 重新提炼」依赖 playbook 状态、低频，留在详情里不进菜单。 */
export function automationTaskMenuItems(task: AutomationTask): MenuItem[] {
  const auto = useAutomation();
  const openers = useTabOpeners();
  return [
    {
      label: "立即运行",
      icon: "play",
      disabled: task.lastRunStatus === "running",
      action: async () => {
        const err = await auto.runNow(task.id);
        if (err) await modal.notice("立即运行失败", err);
      },
    },
    {
      label: task.enabled ? "停用" : "启用",
      icon: "reset",
      action: async () => {
        try {
          await auto.toggleEnabled(task);
        } catch (e) {
          await modal.notice(task.enabled ? "停用失败" : "启用失败", String(e));
        }
      },
    },
    {
      label: "编辑",
      icon: "edit",
      action: () => {
        openers.openView("automation");
        auto.openEditor(task.id);
      },
    },
    sep(),
    {
      label: "删除",
      icon: "trash",
      danger: true,
      action: async () => {
        const ok = await modal.confirm(
          "删除自动化任务",
          `确定删除「${task.name}」？任务的运行历史与手册将一并删除。`,
          "删除",
          true,
        );
        if (!ok) return;
        await auto.deleteTask(task.id);
      },
    },
  ];
}

/** 「插件」导航行 ⋯：打开市场面板 + 刷新全部市场源。 */
export function marketplaceSectionMenuItems(
  onOpen: () => void,
  onRefreshAll: () => void,
): MenuItem[] {
  return [
    { label: "打开 Aide 市场", icon: "market", action: onOpen },
    { label: "刷新全部市场源", icon: "refresh", action: onRefreshAll },
  ];
}

// ── Workspace context menu（侧栏工作区行右键/⋯ 共用） ──

export interface WorkspaceMenuActions {
  onRemove?: () => void;
  /** 仅不受信任工作区传入：菜单提供信任入口（行内已不放「不受信任」文字徽标） */
  onTrust?: () => void;
  /** 在该工作区新建会话（不改活动工作区）；缺省 = 不提供（目录丢失 / 远程登记的工作区） */
  onNewSession?: () => void;
  /** 直接打开该工作区的工作区级窄标签（文件树 / Git，无需先开会话）；缺省 = 不提供 */
  onOpenNarrow?: (kind: "files" | "git") => void;
  /** 在该工作区打开终端中标签；缺省 = 不提供（目录丢失 / 远程登记的工作区） */
  onOpenTerminal?: () => void;
  /** 在该工作区打开项目任务应用弹窗；缺省 = 不提供（目录丢失 / 远程 / 应用不可用） */
  onOpenProjectTasks?: () => void;
  /** 置顶/取消置顶该工作区（侧栏「项目」排序）；缺省 = 不提供 */
  onTogglePin?: () => void;
  /** 当前是否已置顶（只影响菜单文案） */
  pinned?: boolean;
}

export function workspaceMenuItems(
  ws: { key: string; name: string; missing: boolean },
  actions: WorkspaceMenuActions = {},
): MenuItem[] {
  const {
    onRemove,
    onTrust,
    onNewSession,
    onOpenNarrow,
    onOpenTerminal,
    onOpenProjectTasks,
    onTogglePin,
    pinned,
  } = actions;
  return [
    ...(onNewSession && !ws.missing ? [{ label: "新增会话", icon: "plus", action: onNewSession }] : []),
    ...(onTogglePin ? [{ label: pinned ? "取消置顶" : "置顶项目", icon: "pin", action: onTogglePin }] : []),
    ...(onOpenTerminal && !ws.missing ? [{ label: "打开终端", icon: "terminal", action: onOpenTerminal }] : []),
    ...(onOpenProjectTasks && !ws.missing ? [{ label: "项目任务", icon: "play", action: onOpenProjectTasks }] : []),
    ...(onOpenNarrow && !ws.missing ? [
      { label: "打开文件树", icon: "folder", action: () => onOpenNarrow("files") },
      { label: "打开 Git", icon: "git", action: () => onOpenNarrow("git") },
    ] : []),
    ...(onTrust ? [{ label: "信任此工作区", icon: "permissions", warning: true, action: onTrust }] : []),
    { label: "在文件资源管理器中打开", icon: "folder-open", action: () => api.showInExplorer(ws.name) },
    { label: "复制路径", icon: "copy", action: () => navigator.clipboard.writeText(ws.name) },
    sep(),
    {
      label: "从列表移除…",
      icon: "trash",
      danger: true,
      action: () => onRemove?.(),
    },
  ];
}

// ── 知识库：目录树与空间 ──
//
// 这两组菜单用 `ContextMenu.vue`（Teleport 到 body + fixed + 视口边缘翻转），
// 不是行内绝对定位的浮层——侧栏的段落是 `overflow: auto` 的，行内浮层会被**裁掉**。

/**
 * 知识库节点的 ⋯ 菜单：都是**对这个节点本身**的操作。
 *
 * 「新建」不在这里——它有自己的入口（分组标题旁与文件夹行上的 `+`），两边各开一个
 * 二选一菜单（见 `kbCreateItems`）。同一个动作留两个入口只会让人猜哪个才是对的。
 */
export function kbNodeMenuItems(
  node: { id: string; title: string },
  h: {
    onRename: (id: string, title: string) => void;
    onMove: (id: string) => void;
    onLink: (id: string) => void;
    onDelete: (id: string) => void;
  },
): MenuItem[] {
  return [
    { label: "重命名", icon: "edit", action: () => h.onRename(node.id, node.title) },
    { label: "移动到…", icon: "move", action: () => h.onMove(node.id) },
    { label: "关联项目…", icon: "link", action: () => h.onLink(node.id) },
    sep(),
    { label: "删除", icon: "trash", danger: true, action: () => h.onDelete(node.id) },
  ];
}

/**
 * 「新建」的二选一。挂两处：分组标题旁的 `+`（建在根），以及文件夹行上的 `+`
 * （建在该文件夹里）。
 *
 * ⚠️ 之前把「新建文件夹」锁在 ⋯ 菜单里、两个 `+` 写死新建文档，结果是**根目录
 * 根本建不出文件夹**——而这正是知识库这次要提供的能力。
 */
export function kbCreateItems(h: {
  onNewFolder: () => void;
  onNewDoc: () => void;
  onUpload: () => void;
  /** 只有根位置（面板顶部的「新建」）才给：空间是最外层，文件夹里建不出空间。 */
  onNewSpace?: () => void;
}): MenuItem[] {
  return [
    { label: "新建文件夹", icon: "folder-plus", action: h.onNewFolder },
    { label: "新建文档", icon: "file-plus", action: h.onNewDoc },
    // 上传和「新建」是同一类动作（都是往这个位置放东西），所以同一个入口。
    // 认哪些格式由服务端定（见 useKnowledgeBase.uploadFile），这里不做判断。
    { label: "上传文件…", icon: "upload", action: h.onUpload },
    // 空间不是「这个位置」里的东西，用分隔线和上面三项隔开
    ...(h.onNewSpace ? [sep(), { label: "新建空间…", icon: "kb", action: h.onNewSpace }] : []),
  ];
}

/**
 * 「移动到…」的目标选择。
 *
 * `blocked` 里的项**置灰而不是隐藏**——隐藏会让人以为列表坏了，置灰能让他明白
 * 「这个不能选」（移进自己的子树会被服务端拒）。
 */
export function kbMoveMenuItems(
  folders: { id: string; label: string }[],
  blocked: ReadonlySet<string>,
  onPick: (parentId: string | null) => void,
): MenuItem[] {
  return [
    { label: "根目录", icon: "kb", action: () => onPick(null) },
    ...folders.map((f) => ({
      label: f.label,
      icon: "folder",
      disabled: blocked.has(f.id),
      action: () => onPick(f.id),
    })),
  ];
}

/**
 * 「关联项目…」的选择：列出本 Host 上的工作区，已关联的打勾，点一下切换。
 * 关联项目让 AI 改这篇文档（或这个文件夹下的文档）时能只读地参考那个项目的记忆。
 * `inherited` 是从祖先文件夹继承来的——显示但不可在这里取消（要取消得去那个文件夹上改），
 * 置灰并注明来源，别让人以为点了没反应是坏了。
 */
export function kbLinkMenuItems(
  projects: { key: string; label: string; linked: boolean; inheritedFrom?: string }[],
  onToggle: (key: string) => void,
): MenuItem[] {
  if (projects.length === 0) return [{ label: "还没有打开过的工作区", disabled: true }];
  return projects.map((p) => ({
    label: p.inheritedFrom ? `${p.label}（继承自「${p.inheritedFrom}」）` : p.label,
    icon: p.linked || p.inheritedFrom ? "✓" : "○",
    disabled: !!p.inheritedFrom && !p.linked,
    action: () => onToggle(p.key),
  }));
}

/** 知识库空间的 ⋯ 菜单。目前只有重命名——删除空间与改可见性改动面太大，没做。 */
export function kbSpaceMenuItems(onRename: () => void): MenuItem[] {
  return [{ label: "重命名", icon: "edit", action: onRename }];
}

// ── Pane tab context menu（聊天区分屏组的 tab 右键） ──

export function paneTabMenuItems(groupId: string, tabId: string): MenuItem[] {
  const pane = usePaneLayout();
  return [
    { label: "向右拆分", icon: "split-right", action: () => pane.splitFocusedGroup("horizontal", groupId) },
    { label: "向下拆分", icon: "split-down", action: () => pane.splitFocusedGroup("vertical", groupId) },
    sep(),
    { label: "关闭", icon: "close", action: () => { void pane.closeTab(groupId, tabId); } },
    { label: "关闭其他", icon: "close-others", action: () => { void pane.closeOtherTabs(groupId, tabId); } },
  ];
}

// ── 窄标签右键（右侧窄标签列，平铺无分屏）：关闭 / 关闭其他 / 关闭全部 ──

export function narrowTabMenuItems(tabId: string): MenuItem[] {
  const narrow = useNarrowTabs();
  const hasOthers = narrow.tabs.value.some((t) => t.id !== tabId);
  return [
    { label: "关闭", icon: "close", action: () => narrow.closeNarrow(tabId) },
    { label: "关闭其他", icon: "close-others", disabled: !hasOthers, action: () => narrow.closeOtherNarrow(tabId) },
    sep(),
    { label: "关闭全部", icon: "close", action: () => narrow.closeAllNarrow() },
  ];
}

// ── 文件窗口标题栏右键（与 pane tab 同款：关闭 / 关闭其他） ──

export function fileWindowMenuItems(winId: string): MenuItem[] {
  const viewer = useFileViewer();
  const hasOthers = viewer.windows.value.some((w) => w.id !== winId);
  return [
    {
      label: "关闭",
      icon: "close",
      action: () => {
        const win = viewer.windows.value.find((w) => w.id === winId);
        if (win) void requestCloseWindow(win);
      },
    },
    { label: "关闭其他", icon: "close-others", disabled: !hasOthers, action: () => { void closeOtherWindows(winId); } },
  ];
}
