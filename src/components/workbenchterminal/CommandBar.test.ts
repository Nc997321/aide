// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import CommandBar from "./CommandBar.vue";
import type { TerminalTask } from "../../composables/useWorkbenchTerminal";

const { approveTask, rejectTask, dismissTask, stopTask } = vi.hoisted(() => ({
  approveTask: vi.fn(),
  rejectTask: vi.fn(),
  dismissTask: vi.fn(),
  stopTask: vi.fn(),
}));

vi.mock("../../composables/useWorkbenchTerminal", () => ({
  useWorkbenchTerminal: () => ({ approveTask, rejectTask, dismissTask, stopTask }),
}));

function makeTask(overrides: Partial<TerminalTask> = {}): TerminalTask {
  return {
    id: 1,
    sessionId: "terminal-one",
    request: "退回到上一级",
    phase: "review",
    generatingNext: false,
    command: "Set-Location ..",
    history: new Map(),
    seq: 1,
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

it("shows the suggested command at the prompt and approves it", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask() } });
  expect(wrapper.get(".terminal-task-label").text()).toBe("AI 建议");
  expect(wrapper.get(".terminal-task-command").text()).toBe("Set-Location ..");
  expect(approveTask).not.toHaveBeenCalled();

  await wrapper.get(".terminal-task-btn.is-primary").trigger("click");
  expect(approveTask).toHaveBeenCalledExactlyOnceWith("Set-Location ..", "terminal-one");
  wrapper.unmount();
});

it("approves the edited command and can cancel editing", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask() } });
  await wrapper.findAll("button").find(button => button.text() === "修改")!.trigger("click");
  const input = wrapper.get("input");
  await input.setValue("ls -l");
  await wrapper.get(".terminal-task-btn.is-primary").trigger("click");
  expect(approveTask).toHaveBeenCalledExactlyOnceWith("ls -l", "terminal-one");

  await wrapper.findAll("button").find(button => button.text() === "修改")!.trigger("click");
  await wrapper.findAll("button").find(button => button.text() === "取消")!.trigger("click");
  expect(wrapper.find("input").exists()).toBe(false);
  expect(approveTask).toHaveBeenCalledTimes(1);
  wrapper.unmount();
});

it("approves the edited command with Enter and cancels with Escape", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask() } });
  await wrapper.findAll("button").find(button => button.text() === "修改")!.trigger("click");
  const input = wrapper.get("input");
  await input.setValue("ls -l");
  await input.trigger("keydown", { key: "Enter" });
  expect(approveTask).toHaveBeenCalledExactlyOnceWith("ls -l", "terminal-one");

  vi.clearAllMocks();
  await wrapper.findAll("button").find(button => button.text() === "修改")!.trigger("click");
  await wrapper.get("input").trigger("keydown", { key: "Escape" });
  expect(wrapper.find("input").exists()).toBe(false);
  expect(approveTask).not.toHaveBeenCalled();
  wrapper.unmount();
});

it("shows why the previous command failed above the next suggestion", () => {
  const wrapper = mount(CommandBar, {
    props: {
      task: makeTask({
        lastResult: { exitCode: 100, outputTail: "E: Unable to locate package nacos" },
      }),
    },
  });
  const context = wrapper.get(".terminal-task-context").text();
  expect(context).toContain("上一条失败 · 退出码 100");
  expect(context).toContain("E: Unable to locate package nacos");
  wrapper.unmount();
});

it("rejects the pending command", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask() } });
  await wrapper.findAll("button").find(button => button.text() === "拒绝")!.trigger("click");
  expect(rejectTask).toHaveBeenCalledOnce();
  expect(approveTask).not.toHaveBeenCalled();
  wrapper.unmount();
});

it("distinguishes the first generation from a retry generation", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask({ phase: "generating" }) } });
  expect(wrapper.get('[role="status"]').text()).toContain("正在生成命令");
  await wrapper.setProps({ task: makeTask({ phase: "generating", generatingNext: true }) });
  expect(wrapper.get('[role="status"]').text()).toContain("正在根据输出生成下一条命令");
  wrapper.unmount();
});

it("hands control back while the command waits for input", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask({ phase: "waiting" }) } });
  expect(wrapper.get('[role="status"]').text()).toContain("等待你的输入");
  await wrapper.findAll("button").find(button => button.text() === "停止")!.trigger("click");
  expect(stopTask).toHaveBeenCalledOnce();
  wrapper.unmount();
});

it("shows the completion summary and lets the user dismiss it", async () => {
  const wrapper = mount(CommandBar, { props: { task: makeTask({ phase: "done", message: "容器已启动" }) } });
  expect(wrapper.get('[role="status"]').text()).toContain("容器已启动");
  await wrapper.get(".terminal-task-close").trigger("click");
  expect(dismissTask).toHaveBeenCalledOnce();
  wrapper.unmount();
});

it("shows a model message that has no command to approve", async () => {
  const wrapper = mount(CommandBar, {
    props: { task: makeTask({ phase: "needs_details", message: "需要你告诉我用 apt 还是 docker" }) },
  });
  expect(wrapper.get('[role="alert"]').text()).toContain("需要你告诉我用 apt 还是 docker");
  expect(wrapper.findAll(".terminal-task-btn")).toHaveLength(0);
  await flushPromises();
  await wrapper.get(".terminal-task-close").trigger("click");
  expect(dismissTask).toHaveBeenCalledOnce();
  wrapper.unmount();
});
