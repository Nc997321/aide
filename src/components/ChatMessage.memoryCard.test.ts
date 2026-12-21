// @vitest-environment jsdom
/**
 * 消息流集成：memory/ 目录的 Write/Edit 渲染成记忆卡（不是改项目文件的 diff 卡），
 * 普通文件修改照旧；失败 / 被拒的记忆写入退回普通工具行。
 */
import { describe, expect, it, vi } from "vitest";

const media = vi.hoisted(() => ({ open: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@aide/sdk/api/media", () => ({ mediaApi: { open: media.open } }));

const t = vi.hoisted(() => {
  class Terminal {
    write = () => {};
    clear = () => {};
    open = () => {};
    loadAddon = () => {};
    dispose = () => {};
    options: Record<string, unknown> = {};
  }
  class FitAddon {
    fit = () => {};
  }
  return { Terminal, FitAddon };
});
vi.mock("xterm", () => ({ Terminal: t.Terminal }));
vi.mock("xterm-addon-fit", () => ({ FitAddon: t.FitAddon }));
vi.mock("../utils/xterm", () => ({ buildXtermTheme: () => ({}) }));
vi.mock("../utils/platform", () => ({ windowsPtyConfig: () => null }));
vi.mock("../composables/useSettings", () => ({
  useSettings: () => ({ settings: { terminalFontFamily: "", codeWrap: false, showThinking: true } }),
}));

import { mount } from "@vue/test-utils";
import ChatMessage from "./ChatMessage.vue";
import type { ChatMessage as ChatMessageType, ToolCallBlock } from "@/types/chat";

const MEM_DIR = "C:\\Users\\<user>\\.aide\\claude\\projects\\C--x\\memory";

const memoryWrite: ToolCallBlock = {
  type: "tool_call",
  id: "mem-1",
  name: "Write",
  input: {
    file_path: `${MEM_DIR}\\tauri-nested-field.md`,
    content: [
      "---",
      "name: tauri-nested-field",
      'description: "跨 Tauri IPC 的嵌套字段名不做大小写转换"',
      "---",
      "",
      "正文第一句。",
    ].join("\n"),
  },
  result: `File created successfully at: ${MEM_DIR}\\tauri-nested-field.md`,
  isPending: false,
};

const fileEdit: ToolCallBlock = {
  type: "tool_call",
  id: "edit-1",
  name: "Edit",
  input: { file_path: "C:\\repo\\src\\session.ts", old_string: "const a = 1;", new_string: "const a = 2;" },
  result: "updated",
  isPending: false,
};

const read = (id: string, file: string): ToolCallBlock => ({
  type: "tool_call",
  id,
  name: "Read",
  input: { file_path: file },
  result: "内容",
  isPending: false,
});

const message = (blocks: ChatMessageType["blocks"]): ChatMessageType => ({
  id: "m1",
  role: "assistant",
  blocks,
  timestamp: 1,
});

describe("ChatMessage — 记忆卡", () => {
  it("记忆写入渲染成记忆卡，普通文件修改仍是变更卡", () => {
    const w = mount(ChatMessage, {
      props: { message: message([read("r1", "a.ts"), memoryWrite, fileEdit]) },
    });
    const mem = w.find(".mem");
    expect(mem.exists()).toBe(true);
    expect(mem.get(".mem-kind").text()).toBe("写入记忆");
    expect(mem.get(".mem-desc").text()).toBe("跨 Tauri IPC 的嵌套字段名不做大小写转换");
    expect(mem.element.closest(".process-group")).toBeNull();
    expect(mem.find(".ti-change").exists()).toBe(false);

    // 普通文件修改没有被当成记忆：仍是带 diff 的变更卡
    const file = w.findAll(".tool-item").find((item) => item.find(".ti-change").exists());
    expect(file?.exists()).toBe(true);
    expect(w.findAll(".mem")).toHaveLength(1);
  });

  it("被拒 / 失败的记忆写入退回普通工具行，不伪装成写成功", () => {
    const denied: ToolCallBlock = {
      ...memoryWrite,
      id: "mem-denied",
      isError: true,
      result: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    };
    const w = mount(ChatMessage, { props: { message: message([denied]) } });
    expect(w.find(".mem").exists()).toBe(false);
    expect(w.find(".ti-deny-pill").exists()).toBe(true);
  });
});
