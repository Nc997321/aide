import { describe, it, expect, vi } from "vitest";
import { sessionSectionMenuItems, automationSectionMenuItems, workspaceMenuItems, kbCreateItems } from "./contextMenus";

/** 侧栏分区导航行 ⋯ 菜单：纯构造函数（零分支），验证项内容与 action 透传。 */
describe("sidebar section menus", () => {
  it("sessionSectionMenuItems：只有传了回调（日常分区）才多一项查看日常文件", () => {
    const onSwitch = vi.fn();
    const items = sessionSectionMenuItems(() => {}, onSwitch);
    expect(items.map((i) => i.label)).toEqual(["新建会话", "在文件树中查看日常文件"]);
    items[1].action?.();
    expect(onSwitch).toHaveBeenCalledOnce();
  });

  it("sessionSectionMenuItems：新建会话带 Ctrl+N 提示，action 透传回调", () => {
    const onNew = vi.fn();
    const [item] = sessionSectionMenuItems(onNew);
    expect(sessionSectionMenuItems(onNew)).toHaveLength(1);
    expect(item?.label).toBe("新建会话");
    expect(item?.kbd).toBe("Ctrl+N");
    expect(item?.danger).toBeFalsy();
    item?.action?.();
    expect(onNew).toHaveBeenCalledOnce();
  });

  it("sessionSectionMenuItems：项目分区传入新建项目回调时排在首位", () => {
    const onNew = vi.fn();
    const onNewProject = vi.fn();
    const items = sessionSectionMenuItems(onNew, undefined, onNewProject);
    expect(items.map((i) => i.label)).toEqual(["新建项目", "新建会话"]);
    items[0].action?.();
    expect(onNewProject).toHaveBeenCalledOnce();
    expect(onNew).not.toHaveBeenCalled();
  });

  it("automationSectionMenuItems：新建任务项，action 透传回调", () => {
    const onNew = vi.fn();
    const [item] = automationSectionMenuItems(onNew);
    expect(automationSectionMenuItems(onNew)).toHaveLength(1);
    expect(item?.label).toBe("新建自动化任务");
    item?.action?.();
    expect(onNew).toHaveBeenCalledOnce();
  });
});

describe("workspaceMenuItems", () => {
  const ws = { key: "k", name: "/p/aide", missing: false };

  it("「新增会话」排第一，action 透传回调；菜单里不再有「切换到此工作区」", () => {
    const onNew = vi.fn();
    const items = workspaceMenuItems(ws, { onNewSession: onNew });
    expect(items[0]?.label).toBe("新增会话");
    items[0]?.action?.();
    expect(onNew).toHaveBeenCalledOnce();
    expect(items.some((i) => i.label === "切换到此工作区")).toBe(false);
  });

  it("不传回调（远程登记）或目录丢失：没有「新增会话」", () => {
    expect(workspaceMenuItems(ws).some((i) => i.label === "新增会话")).toBe(false);
    expect(
      workspaceMenuItems({ ...ws, missing: true }, { onNewSession: vi.fn() })
        .some((i) => i.label === "新增会话"),
    ).toBe(false);
  });

  it("传 onOpenNarrow：直接给「打开文件树」「打开 Git」，action 带 kind 透传；目录丢失时不出现", () => {
    const onOpen = vi.fn();
    const items = workspaceMenuItems(ws, { onOpenNarrow: onOpen });
    const files = items.find((i) => i.label === "打开文件树");
    const git = items.find((i) => i.label === "打开 Git");
    expect(files).toBeTruthy();
    expect(git).toBeTruthy();
    files?.action?.();
    git?.action?.();
    expect(onOpen).toHaveBeenNthCalledWith(1, "files");
    expect(onOpen).toHaveBeenNthCalledWith(2, "git");
    const missingItems = workspaceMenuItems({ ...ws, missing: true }, { onOpenNarrow: onOpen });
    expect(missingItems.some((i) => i.label === "打开 Git")).toBe(false);
  });

  it("传 onOpenTerminal / onOpenProjectTasks：给「打开终端」「项目任务」，action 透传；目录丢失时不出现", () => {
    const onTerminal = vi.fn();
    const onTasks = vi.fn();
    const items = workspaceMenuItems(ws, { onOpenTerminal: onTerminal, onOpenProjectTasks: onTasks });
    const terminal = items.find((i) => i.label === "打开终端");
    const tasks = items.find((i) => i.label === "项目任务");
    expect(terminal).toBeTruthy();
    expect(tasks).toBeTruthy();
    terminal?.action?.();
    tasks?.action?.();
    expect(onTerminal).toHaveBeenCalledOnce();
    expect(onTasks).toHaveBeenCalledOnce();

    const missingItems = workspaceMenuItems(
      { ...ws, missing: true },
      { onOpenTerminal: onTerminal, onOpenProjectTasks: onTasks },
    );
    expect(missingItems.some((i) => i.label === "打开终端" || i.label === "项目任务")).toBe(false);
    // 不传回调：不出现
    expect(workspaceMenuItems(ws).some((i) => i.label === "打开终端" || i.label === "项目任务")).toBe(false);
  });

  it("传 onTogglePin：在「新增会话」之后给置顶项，文案随 pinned 切换，action 透传", () => {
    const onPin = vi.fn();
    const items = workspaceMenuItems(ws, { onNewSession: vi.fn(), onTogglePin: onPin, pinned: false });
    expect(items.slice(0, 2).map((i) => i.label)).toEqual(["新增会话", "置顶项目"]);
    items[1]?.action?.();
    expect(onPin).toHaveBeenCalledOnce();

    const pinnedItems = workspaceMenuItems(ws, { onTogglePin: onPin, pinned: true });
    expect(pinnedItems.some((i) => i.label === "取消置顶")).toBe(true);
    expect(pinnedItems.some((i) => i.label === "置顶项目")).toBe(false);
    // 不传回调：不出现置顶项
    expect(workspaceMenuItems(ws).some((i) => i.label.includes("置顶"))).toBe(false);
  });
});

describe("kbCreateItems", () => {
  const base = { onNewFolder: vi.fn(), onNewDoc: vi.fn(), onUpload: vi.fn() };

  it("文件夹里的 +：只有往这个位置放东西的三项，没有新建空间", () => {
    const labels = kbCreateItems(base).map((i) => i.label);
    expect(labels).toEqual(["新建文件夹", "新建文档", "上传文件…"]);
  });

  it("根位置给 onNewSpace：末尾分隔线后多一项「新建空间…」，点它触发回调", () => {
    const onNewSpace = vi.fn();
    const items = kbCreateItems({ ...base, onNewSpace });
    expect(items.at(-2)?.separator).toBe(true);
    expect(items.at(-1)?.label).toBe("新建空间…");
    items.at(-1)?.action?.();
    expect(onNewSpace).toHaveBeenCalledTimes(1);
  });
});
