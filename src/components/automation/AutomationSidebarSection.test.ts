// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";

const auto = vi.hoisted(() => ({
  state: {
    tasks: [] as Array<Record<string, unknown>>,
    runningIds: new Set<string>(),
    selectedTaskId: null as string | null,
  },
  selectTask: vi.fn(),
  openEditor: vi.fn(),
  runNow: vi.fn().mockResolvedValue(null),
  toggleEnabled: vi.fn().mockResolvedValue(undefined),
  deleteTask: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../composables/useAutomation", () => ({
  useAutomation: () => auto,
  scheduleText: () => "每天 18:30",
  shortTime: () => "12-29 15:15",
}));

const openView = vi.fn();
vi.mock("../../composables/useTabOpeners", () => ({
  useTabOpeners: () => ({ openView }),
}));

vi.mock("../../composables/usePaneLayout", () => ({
  usePaneLayout: () => ({ activeViewKind: { value: "automation" } }),
}));

import AutomationSidebarSection from "./AutomationSidebarSection.vue";
import { useContextMenu } from "../../composables/useContextMenu";

function task(over: Record<string, unknown> = {}) {
  return {
    id: "aut_1",
    name: "每日英语训练",
    enabled: true,
    lastRunStatus: "succeeded",
    schedule: { kind: "daily", time: "18:30" },
    ...over,
  };
}

function mountSection() {
  return mount(AutomationSidebarSection, { global: { directives: { tooltip: {} } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  useContextMenu().hide();
  auto.state.tasks = [];
  auto.state.runningIds = new Set();
});

describe("AutomationSidebarSection 任务右键菜单", () => {
  it("右键任务节点阻止浏览器菜单并弹出 Aide 任务菜单；动作透传", async () => {
    auto.state.tasks = [task()];
    const w = mountSection();
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 });
    w.find(".task-node").element.dispatchEvent(ev);
    await w.vm.$nextTick();
    expect(ev.defaultPrevented).toBe(true);

    const menu = useContextMenu();
    expect(menu.visible.value).toBe(true);
    expect(menu.items.value.map((i) => i.label)).toEqual(["立即运行", "停用", "编辑", "", "删除"]);
    expect(menu.items.value[4].danger).toBe(true);

    await menu.items.value[0].action?.();
    expect(auto.runNow).toHaveBeenCalledWith("aut_1");
    await menu.items.value[1].action?.();
    expect(auto.toggleEnabled).toHaveBeenCalledWith(auto.state.tasks[0]);
    menu.items.value[2].action?.();
    expect(openView).toHaveBeenCalledWith("automation");
    expect(auto.openEditor).toHaveBeenCalledWith("aut_1");
  });

  it("运行中的任务「立即运行」置灰；已停用的任务菜单显示「启用」", async () => {
    auto.state.tasks = [task({ lastRunStatus: "running", enabled: false })];
    const w = mountSection();
    await w.find(".task-node").trigger("contextmenu");
    const items = useContextMenu().items.value;
    expect(items[0].disabled).toBe(true);
    expect(items[1].label).toBe("启用");
  });
});
