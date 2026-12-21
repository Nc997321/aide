// 会话里的记忆写入（Write/Edit 落在 memory/ 目录）→ 记忆卡视图模型。
//
// Claude Code 没有独立的记忆工具：模型就是用普通 Write/Edit 改
// `<config>/projects/<工作区 key>/memory/*.md`。这里按文件路径认出记忆文件，把 input
// 提炼成「写入/更新了哪条记忆、改了什么、索引动了哪行」，让界面渲染成记忆卡而不是
// 普通文件修改的 diff 卡。实时事件与历史回看拿到同一份 input/result，纯函数派生，
// 协议零新增。

import type { ContentBlock, ToolCallBlock } from "@/types/chat";
import { parseEditInput } from "./changeCard";
import { parseToolDenial } from "@aide/sdk/utils/toolDenial";

const WRITE_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit"]);

/** `<...>/.aide/claude/projects/<key>/memory/<file>.md`（或 `.claude` 原生目录、
 *  作用域化的 `.aide/scopes/<kind>/<id>/claude/projects/...`）。只认顶层裸 `.md`。 */
const MEMORY_PATH_RE =
  /(?:^|\/)\.(?:aide|claude)(?:\/[^/]+)*\/projects\/[^/]+\/memory\/([^/]+\.md)$/i;

export interface MemoryPathInfo {
  fileName: string;
  isIndex: boolean;
}

export interface MemoryIndexEntry {
  title: string;
  desc: string;
}

export interface MemoryCardChange {
  oldText: string;
  newText: string;
  /** MEMORY.md 里单行索引可解析成「标题 + 描述」时的结构化版本 */
  oldEntry?: MemoryIndexEntry;
  newEntry?: MemoryIndexEntry;
}

export interface MemoryCardModel {
  /** write = 写入/重写整条记忆（展示正文）；edit = 改写已有记忆；index = 维护 MEMORY.md */
  op: "write" | "edit" | "index";
  /** Write 是否新建（result 说 created，或还在写）→ 类型词「写入记忆」/「更新记忆」 */
  created: boolean;
  fileName: string;
  filePath: string;
  isPending: boolean;
  /** write：frontmatter 里的 description */
  description?: string;
  /** write：剥掉 frontmatter 的正文（markdown）；index 整文件写入时是索引原文 */
  body?: string;
  changes: MemoryCardChange[];
}

/** 文件路径 → 记忆文件身份；不是记忆文件返回 null。 */
export function parseMemoryPath(filePath: string): MemoryPathInfo | null {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+/g, "/");
  const match = MEMORY_PATH_RE.exec(normalized);
  const fileName = match?.[1];
  if (!fileName) return null;
  return { fileName, isIndex: fileName.toLowerCase() === "memory.md" };
}

function readFilePath(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const value = (input as Record<string, unknown>).file_path;
  return typeof value === "string" && value ? value : null;
}

function readWriteContent(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const value = (input as Record<string, unknown>).content;
  return typeof value === "string" ? value : null;
}

function readSingleEdit(input: unknown): Array<{ oldText: string; newText: string }> | null {
  const edit = parseEditInput(input);
  return edit ? [{ oldText: edit.old_string, newText: edit.new_string }] : null;
}

function readMultiEdits(input: unknown): Array<{ oldText: string; newText: string }> | null {
  if (!input || typeof input !== "object") return null;
  const edits = (input as Record<string, unknown>).edits;
  if (!Array.isArray(edits)) return null;
  const out: Array<{ oldText: string; newText: string }> = [];
  for (const item of edits) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    if (typeof record.old_string !== "string" || typeof record.new_string !== "string") return null;
    out.push({ oldText: record.old_string, newText: record.new_string });
  }
  return out;
}

function unquoteYamlValue(raw: string): string {
  const value = raw.trim();
  const quoted =
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
  if (!quoted) return value;
  const inner = value.slice(1, -1);
  return value.startsWith('"')
    ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
    : inner.replace(/''/g, "'");
}

/** frontmatter 里的 description（普通单行值或 `|` / `>` 块标量）；没有返回 undefined。 */
function readFrontmatterDescription(front: string): string | undefined {
  const lines = front.split(/\r?\n/);
  const index = lines.findIndex((line) => /^description\s*:/.test(line));
  if (index < 0) return undefined;
  const first = lines[index] ?? "";
  const raw = first.replace(/^description\s*:\s*/, "");
  if (/^[|>][-+]?\s*$/.test(raw)) {
    const parts: string[] = [];
    for (let i = index + 1; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (line.trim() && !/^\s/.test(line)) break;
      if (line.trim()) parts.push(line.trim());
    }
    const joined = parts.join(" ");
    return joined || undefined;
  }
  const value = unquoteYamlValue(raw);
  return value || undefined;
}

function parseNoteContent(content: string): { description?: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!match) return { body: content.trim() };
  const front = match[1] ?? "";
  return {
    description: readFrontmatterDescription(front),
    body: content.slice(match[0].length).trim(),
  };
}

/** MEMORY.md 里一行索引：`- [标题](file.md) — 描述` → 结构化条目；认不出返回 null。 */
export function parseMemoryIndexEntry(text: string): MemoryIndexEntry | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 1) return null;
  const match = /^[-*]\s*\[([^\]]+)\]\([^)]+\)\s*(?:[—–-]\s*(.*))?$/.exec(lines[0] ?? "");
  if (!match) return null;
  return { title: (match[1] ?? "").trim(), desc: (match[2] ?? "").trim() };
}

function makeChange(oldText: string, newText: string, isIndex: boolean): MemoryCardChange {
  if (!isIndex) return { oldText, newText };
  const oldEntry = parseMemoryIndexEntry(oldText) ?? undefined;
  const newEntry = parseMemoryIndexEntry(newText) ?? undefined;
  return { oldText, newText, ...(oldEntry ? { oldEntry } : {}), ...(newEntry ? { newEntry } : {}) };
}

function writeModel(block: ToolCallBlock, filePath: string, info: MemoryPathInfo): MemoryCardModel | null {
  const content = readWriteContent(block.input);
  if (content === null) return null;
  const created = block.isPending || block.result === undefined || /created/i.test(block.result);
  if (info.isIndex) {
    return {
      op: "index",
      created: false,
      fileName: info.fileName,
      filePath,
      isPending: block.isPending,
      body: content,
      changes: [],
    };
  }
  const note = parseNoteContent(content);
  return {
    op: "write",
    created,
    fileName: info.fileName,
    filePath,
    isPending: block.isPending,
    ...(note.description ? { description: note.description } : {}),
    body: note.body,
    changes: [],
  };
}

function editModel(block: ToolCallBlock, filePath: string, info: MemoryPathInfo): MemoryCardModel | null {
  const pairs = block.name === "Edit" ? readSingleEdit(block.input) : readMultiEdits(block.input);
  if (!pairs || pairs.length === 0) return null;
  return {
    op: info.isIndex ? "index" : "edit",
    created: false,
    fileName: info.fileName,
    filePath,
    isPending: block.isPending,
    changes: pairs.map(({ oldText, newText }) => makeChange(oldText, newText, info.isIndex)),
  };
}

/** tool_call 块 → 记忆卡模型；不是成功/进行中的记忆写入返回 null（退回普通工具行）。 */
export function memoryCardModel(block: ToolCallBlock): MemoryCardModel | null {
  if (!WRITE_TOOLS.has(block.name)) return null;
  const filePath = readFilePath(block.input);
  if (!filePath) return null;
  const info = parseMemoryPath(filePath);
  if (!info) return null;
  if (!block.isPending) {
    if (block.isError || block.truncated) return null;
    if (parseToolDenial(block.result)) return null;
  }
  return block.name === "Write" ? writeModel(block, filePath, info) : editModel(block, filePath, info);
}

/** 是否该原地渲染成记忆卡（ChatMessage 选组件用）。 */
export function isMemoryWriteCardBlock(block: ContentBlock): boolean {
  return block.type === "tool_call" && memoryCardModel(block) !== null;
}
