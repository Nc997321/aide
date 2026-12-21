import { describe, expect, it } from "vitest";
import type { ToolCallBlock } from "@/types/chat";
import {
  isMemoryWriteCardBlock,
  memoryCardModel,
  parseMemoryIndexEntry,
  parseMemoryPath,
} from "./memoryCard";

const MEM_DIR = "C:\\Users\\<user>\\.aide\\claude\\projects\\C--Users-heaven-IdeaProjects-aide\\memory";

const noteContent = [
  "---",
  "name: tauri-nested-struct-field-names",
  'description: "跨 Tauri IPC 的嵌套 struct 字段名不做大小写转换（只转命令参数名）"',
  "metadata:",
  "  node_type: memory",
  "  type: reference",
  "---",
  "",
  "2026-09-28 实证：**Tauri v2** 只把命令的参数名按 camelCase 转换。",
].join("\n");

function block(over: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    type: "tool_call",
    id: "mem-1",
    name: "Write",
    input: { file_path: `${MEM_DIR}\\tauri-nested-struct-field-names.md`, content: noteContent },
    result: `File created successfully at: ${MEM_DIR}\\tauri-nested-struct-field-names.md`,
    isPending: false,
    ...over,
  };
}

describe("parseMemoryPath — 认出记忆文件", () => {
  it("Windows / POSIX / 原生 .claude / 作用域化配置根都能认出", () => {
    expect(parseMemoryPath(`${MEM_DIR}\\note.md`)).toEqual({ fileName: "note.md", isIndex: false });
    expect(parseMemoryPath("C:/Users/x/.aide/claude/projects/key/memory/MEMORY.md")).toEqual({
      fileName: "MEMORY.md",
      isIndex: true,
    });
    expect(parseMemoryPath("/home/u/.claude/projects/foo/memory/a.md")).toEqual({
      fileName: "a.md",
      isIndex: false,
    });
    expect(
      parseMemoryPath("C:\\Users\\x\\.aide\\scopes\\automation\\aut_1\\claude\\projects\\k\\memory\\a.md"),
    ).toEqual({ fileName: "a.md", isIndex: false });
  });

  it("普通项目文件、记忆子目录、非 md 文件不算", () => {
    expect(parseMemoryPath("/repo/projects/foo/memory/a.md")).toBeNull();
    expect(parseMemoryPath("/repo/src/memory/note.md")).toBeNull();
    expect(parseMemoryPath("C:/Users/x/.aide/claude/projects/key/memory/sub/a.md")).toBeNull();
    expect(parseMemoryPath("C:/Users/x/.aide/claude/projects/key/memory/a.txt")).toBeNull();
    expect(parseMemoryPath("C:/Users/x/.aide/claude/projects/key/session.jsonl")).toBeNull();
  });
});

describe("memoryCardModel — 写入记忆", () => {
  it("Write 新记忆：剥 frontmatter，取描述与正文，标题词用「写入记忆」", () => {
    const card = memoryCardModel(block());
    expect(card).toMatchObject({
      op: "write",
      created: true,
      fileName: "tauri-nested-struct-field-names.md",
      isPending: false,
      description: "跨 Tauri IPC 的嵌套 struct 字段名不做大小写转换（只转命令参数名）",
      changes: [],
    });
    expect(card?.body).toBe("2026-09-28 实证：**Tauri v2** 只把命令的参数名按 camelCase 转换。");
  });

  it("Write 覆盖已有记忆：created=false（类型词变「更新记忆」）", () => {
    const card = memoryCardModel(
      block({ result: `The file ${MEM_DIR}\\x.md has been updated successfully.` }),
    );
    expect(card).toMatchObject({ op: "write", created: false });
  });

  it("没有 frontmatter 时不编描述，正文原样；块标量 description 也能读", () => {
    const plain = memoryCardModel(block({ input: { file_path: `${MEM_DIR}\\quick.md`, content: "用户说以后用中文回复。" } }));
    expect(plain?.description).toBeUndefined();
    expect(plain?.body).toBe("用户说以后用中文回复。");

    const folded = [
      "---",
      "name: x",
      "description: >",
      "  第一行",
      "  第二行",
      "---",
      "",
      "正文",
    ].join("\n");
    const card = memoryCardModel(block({ input: { file_path: `${MEM_DIR}\\x.md`, content: folded } }));
    expect(card?.description).toBe("第一行 第二行");
    expect(card?.body).toBe("正文");
  });

  it("还在写（pending）算新建并标记进行中", () => {
    const card = memoryCardModel(block({ result: undefined, isPending: true }));
    expect(card).toMatchObject({ op: "write", created: true, isPending: true });
  });

  it("整文件写 MEMORY.md：归到记忆索引", () => {
    const card = memoryCardModel(
      block({
        input: { file_path: `${MEM_DIR}\\MEMORY.md`, content: "# Memory Index\n\n- [甲](a.md) — 说明\n" },
      }),
    );
    expect(card).toMatchObject({ op: "index", fileName: "MEMORY.md", changes: [] });
    expect(card?.body).toContain("# Memory Index");
  });
});

describe("memoryCardModel — 更新记忆与索引", () => {
  it("Edit 记忆：给出改前 / 改后两段文本", () => {
    const card = memoryCardModel(
      block({
        name: "Edit",
        input: {
          file_path: `${MEM_DIR}\\aide-btw-pitfalls.md`,
          old_string: "**未修**：跨 IPC 失联。",
          new_string: "**已修**（a79b3ada）：跨 IPC 失联。",
        },
        result: `The file ${MEM_DIR}\\aide-btw-pitfalls.md has been updated successfully.`,
      }),
    );
    expect(card).toMatchObject({ op: "edit", fileName: "aide-btw-pitfalls.md" });
    expect(card?.changes).toEqual([
      {
        oldText: "**未修**：跨 IPC 失联。",
        newText: "**已修**（a79b3ada）：跨 IPC 失联。",
      },
    ]);
  });

  it("Edit MEMORY.md：索引行解析成标题 + 描述", () => {
    const card = memoryCardModel(
      block({
        name: "Edit",
        input: {
          file_path: `${MEM_DIR}\\MEMORY.md`,
          old_string: "- [跨 Tauri IPC 的嵌套字段名](a.md) — 只转命令参数名（尚未修）",
          new_string: "- [跨 Tauri IPC 的嵌套字段名](a.md) — 只转命令参数名 → 已修 `a79b3ada`",
        },
        result: "updated",
      }),
    );
    expect(card?.op).toBe("index");
    expect(card?.changes[0]).toMatchObject({
      oldEntry: { title: "跨 Tauri IPC 的嵌套字段名", desc: "只转命令参数名（尚未修）" },
      newEntry: { title: "跨 Tauri IPC 的嵌套字段名", desc: "只转命令参数名 → 已修 `a79b3ada`" },
    });
  });

  it("索引行认不出时保留原文（不丢内容）", () => {
    const card = memoryCardModel(
      block({
        name: "Edit",
        input: { file_path: `${MEM_DIR}\\MEMORY.md`, old_string: "旧的一行", new_string: "新的一行" },
        result: "updated",
      }),
    );
    expect(card?.changes[0]?.oldEntry).toBeUndefined();
    expect(card?.changes[0]?.newEntry).toBeUndefined();
    expect(card?.changes[0]?.newText).toBe("新的一行");
  });

  it("MultiEdit 拆成多条改动", () => {
    const card = memoryCardModel(
      block({
        name: "MultiEdit",
        input: {
          file_path: `${MEM_DIR}\\x.md`,
          edits: [
            { old_string: "甲", new_string: "乙" },
            { old_string: "丙", new_string: "丁" },
          ],
        },
        result: "updated",
      }),
    );
    expect(card?.changes.map((change) => [change.oldText, change.newText])).toEqual([
      ["甲", "乙"],
      ["丙", "丁"],
    ]);
  });

  it("parseMemoryIndexEntry：认列表行里的链接与描述", () => {
    expect(parseMemoryIndexEntry("- [标题](a.md) — 描述")).toEqual({ title: "标题", desc: "描述" });
    expect(parseMemoryIndexEntry("- [只有标题](a.md)")).toEqual({ title: "只有标题", desc: "" });
    expect(parseMemoryIndexEntry("不是索引行")).toBeNull();
    expect(parseMemoryIndexEntry("- [甲](a.md)\n- [乙](b.md)")).toBeNull();
  });
});

describe("memoryCardModel — 不认识的退回普通工具行", () => {
  it("普通项目文件、别的工具、失败/被拒/截断都返回 null", () => {
    expect(memoryCardModel(block({ input: { file_path: "C:\\repo\\src\\a.ts", content: "x" } }))).toBeNull();
    expect(memoryCardModel(block({ name: "Read", input: { file_path: `${MEM_DIR}\\a.md` } }))).toBeNull();
    expect(memoryCardModel(block({ isError: true, result: "Permission denied" }))).toBeNull();
    expect(
      memoryCardModel(
        block({
          isError: true,
          result: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
        }),
      ),
    ).toBeNull();
    expect(memoryCardModel(block({ truncated: { kind: "tool_result", originalBytes: 9999 } }))).toBeNull();
    expect(memoryCardModel(block({ name: "Edit", input: { file_path: `${MEM_DIR}\\a.md` } }))).toBeNull();
  });

  it("isMemoryWriteCardBlock 只对可渲染成卡的记忆写入成立", () => {
    expect(isMemoryWriteCardBlock(block())).toBe(true);
    expect(isMemoryWriteCardBlock(block({ result: undefined, isPending: true }))).toBe(true);
    expect(isMemoryWriteCardBlock(block({ isError: true, result: "denied" }))).toBe(false);
    expect(isMemoryWriteCardBlock({ type: "text", text: "hi" })).toBe(false);
  });
});
