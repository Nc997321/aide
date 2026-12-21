// @vitest-environment jsdom
/**
 * 消息流集成：AskUserQuestion 块渲染成问答卡并留在原位——即使后面还有工具步骤，
 * 也不会被收进过程组或历史列表。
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

const ask: ToolCallBlock = {
  type: "tool_call",
  id: "ask-1",
  name: "AskUserQuestion",
  input: {
    questions: [
      {
        question: "「模式」存在哪一层？",
        header: "模式",
        options: [{ label: "会话级持久化（推荐）" }, { label: "进程级" }],
      },
    ],
  },
  result:
    'Your questions have been answered: "「模式」存在哪一层？"="会话级持久化（推荐）"' +
    ". You can now continue with these answers in mind.",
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

describe("ChatMessage — 问答卡", () => {
  it("提问在前后工具之间原样展开，不被收进过程组", () => {
    const w = mount(ChatMessage, {
      props: { message: message([read("r1", "a.ts"), ask, read("r2", "b.ts")]) },
    });
    const card = w.find(".qa");
    expect(card.exists()).toBe(true);
    expect(card.find(".qa-qtext").text()).toBe("「模式」存在哪一层？");
    expect(card.find(".qa-pick").text()).toBe("会话级持久化（推荐）");
    // 前后各成一个过程组；问答卡不属于任何过程组
    expect(w.findAll(".process-group")).toHaveLength(2);
    expect(card.element.closest(".process-group")).toBeNull();
    expect(w.find(".process-count").exists()).toBe(false);
  });

  it("还在等你回答时也显示为问答卡（等待态）", () => {
    const pending: ToolCallBlock = { ...ask, result: undefined, isPending: true };
    const w = mount(ChatMessage, { props: { message: message([pending]) } });
    expect(w.get(".qa").classes()).toContain("qa--pending");
    expect(w.get(".qa-wait").text()).toBe("在等你回答");
  });
});
