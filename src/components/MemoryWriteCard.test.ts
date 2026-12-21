// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import type { ToolCallBlock } from "@/types/chat";

const openResolved = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../composables/useFileResolver", () => ({
  useFileResolver: () => ({ openResolved }),
}));

import MemoryWriteCard from "./MemoryWriteCard.vue";

const MEM_DIR = "C:\\Users\\<user>\\.aide\\claude\\projects\\C--Users-heaven-aide\\memory";
const NOTE_PATH = `${MEM_DIR}\\tauri-nested-field.md`;

const noteContent = [
  "---",
  "name: tauri-nested-field",
  'description: "跨 Tauri IPC 的嵌套字段名不做大小写转换"',
  "metadata:",
  "  type: reference",
  "---",
  "",
  "2026-09-28 实证：**Tauri v2** 只转命令参数名。",
].join("\n");

function block(over: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    type: "tool_call",
    id: "mem-1",
    name: "Write",
    input: { file_path: NOTE_PATH, content: noteContent },
    result: `File created successfully at: ${NOTE_PATH}`,
    isPending: false,
    ...over,
  };
}

const mountCard = (over: Partial<ToolCallBlock> = {}, workspacePath?: string) =>
  mount(MemoryWriteCard, { props: { block: block(over), workspacePath } });

describe("MemoryWriteCard — 记忆卡", () => {
  it("写入记忆：类型词 + 文件名 + 描述 + 渲染后的正文，不是一个文件 diff", () => {
    const w = mountCard();
    expect(w.get(".mem-kind").text()).toBe("写入记忆");
    expect(w.get(".mem-file").text()).toBe("tauri-nested-field.md");
    expect(w.get(".mem-seal svg").exists()).toBe(true);
    expect(w.get(".mem-desc").text()).toBe("跨 Tauri IPC 的嵌套字段名不做大小写转换");
    // 正文走 markdown 渲染，frontmatter 不外露；没有代码 diff / 工具行
    expect(w.get(".mem-md").html()).toContain("<strong>Tauri v2</strong>");
    expect(w.text()).not.toContain("name: tauri-nested-field");
    expect(w.find(".tool-item").exists()).toBe(false);
    expect(w.find(".ti-change").exists()).toBe(false);
  });

  it("长正文默认只截预览，点「展开全文」展开 / 收起", async () => {
    const longBody = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 段内容`).join("\n\n");
    const w = mountCard({ input: { file_path: NOTE_PATH, content: `---\nname: x\n---\n\n${longBody}` } });
    expect(w.get(".mem-md").classes()).toContain("mem-md-clamp");
    const more = w.get(".mem-more");
    expect(more.text()).toBe("展开全文");
    await more.trigger("click");
    expect(w.get(".mem-md").classes()).not.toContain("mem-md-clamp");
    expect(w.get(".mem-more").text()).toBe("收起");
    await w.get(".mem-more").trigger("click");
    expect(w.get(".mem-md").classes()).toContain("mem-md-clamp");
  });

  it("Write 覆盖已有记忆：类型词变「更新记忆」", () => {
    const w = mountCard({ result: `The file ${NOTE_PATH} has been updated successfully.` });
    expect(w.get(".mem-kind").text()).toBe("更新记忆");
  });

  it("更新记忆：改前 / 改后两段正文都按 markdown 渲染", () => {
    const w = mountCard({
      name: "Edit",
      input: {
        file_path: NOTE_PATH,
        old_string: "**未修**：跨 IPC 失联。",
        new_string: "**已修**（a79b3ada）：跨 IPC 失联。",
      },
      result: "updated",
    });
    expect(w.get(".mem-kind").text()).toBe("更新记忆");
    const rows = w.findAll(".mem-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.get(".mem-tag").text()).toBe("改前");
    expect(rows[0]?.get(".mem-md").html()).toContain("<strong>未修</strong>");
    expect(rows[1]?.get(".mem-tag").text()).toBe("改后");
    expect(rows[1]?.get(".mem-md").html()).toContain("<strong>已修</strong>");
  });

  it("更新记忆索引：索引行解析成标题 + 描述（不露原始链接语法）", () => {
    const w = mountCard({
      name: "Edit",
      input: {
        file_path: `${MEM_DIR}\\MEMORY.md`,
        old_string: "- [跨 Tauri IPC 的嵌套字段名](a.md) — 只转命令参数名（尚未修）",
        new_string: "- [跨 Tauri IPC 的嵌套字段名](a.md) — 只转**命令参数名** → 已修 `a79b3ada`",
      },
      result: "updated",
    });
    expect(w.get(".mem-kind").text()).toBe("更新记忆索引");
    expect(w.get(".mem-file").text()).toBe("MEMORY.md");
    const rows = w.findAll(".mem-row");
    expect(rows[0]?.get(".mem-line-title").text()).toBe("跨 Tauri IPC 的嵌套字段名");
    expect(rows[0]?.get(".mem-line-desc").text()).toBe("只转命令参数名（尚未修）");
    expect(rows[1]?.get(".mem-line-desc").html()).toContain("<strong>命令参数名</strong>");
    expect(w.text()).not.toContain("](a.md)");
  });

  it("还在写：显示「写入中」，不出现打开按钮", () => {
    const w = mountCard({ result: undefined, isPending: true });
    expect(w.get(".mem-wait").text()).toBe("写入中");
    expect(w.find(".mem-open").exists()).toBe(false);
  });

  it("点「打开 ↗」在文件查看器里打开记忆文件", async () => {
    const w = mountCard({}, "C:\\repo");
    await w.get(".mem-open").trigger("click");
    expect(openResolved).toHaveBeenCalledWith(NOTE_PATH, "C:\\repo");
  });

  it("不是记忆路径的 Write 不渲染任何东西", () => {
    const w = mountCard({ input: { file_path: "C:\\repo\\src\\a.ts", content: "x" } });
    expect(w.find(".mem").exists()).toBe(false);
  });
});
