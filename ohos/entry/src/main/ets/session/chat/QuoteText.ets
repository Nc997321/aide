/**
 * 会话内容引用（对齐桌面端 quoteMarkdown / insertQuote）。
 *
 * 形态是**纯文本**：引用行直接以 markdown `> ` 写进输入框，随正文一起发送；
 * 发送后的用户气泡再把 `> ` 行渲染成引用样式。不做独立引用对象/卡片。
 */
import { ChatMessage, ContentBlock, TextBlock } from './ChatBlocks';
import { MdBlock, MdBlockKind } from './Markdown';

/** 文本 → markdown 引用块：每行加 `> `，空行保留成 `>`（同桌面 quoteMarkdown）。 */
export function quoteMarkdown(text: string): string {
  const lines: string[] = text.trim().split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i].trim() !== '' ? `> ${lines[i]}` : '>');
  }
  return out.join('\n');
}

/** 引用接在已有草稿后面（空一行）；空草稿时引用在前、留一行给用户接着写。 */
export function insertQuote(draft: string, quote: string): string {
  const head: string = draft.replace(/\s+$/, '');
  return head !== '' ? `${head}\n\n${quote}\n\n` : `${quote}\n\n`;
}

/** 选区/整条消息进引用前先去掉旧的 `> ` 前缀，避免嵌套引用。 */
export function normalizeQuote(text: string): string {
  const lines: string[] = text.trim().split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i].replace(/^\s*>\s?/, ''));
  }
  return out.join('\n').trim();
}

/** 一条消息里可引用的正文（只取 TextBlock；思考/工具/子代理不算）。 */
export function plainTextOfMessage(m: ChatMessage): string {
  const parts: string[] = [];
  for (let i = 0; i < m.blocks.length; i++) {
    const b: ContentBlock = m.blocks[i];
    if (b instanceof TextBlock && b.text.trim() !== '') {
      parts.push(b.text.trim());
    }
  }
  return parts.join('\n\n');
}

/** 单个 Markdown 块渲染出来的纯文本（用于按选区偏移切片）。 */
export function plainTextOfBlock(b: MdBlock): string {
  if (b.kind === MdBlockKind.Code) {
    return b.text;
  }
  let out: string = '';
  for (let i = 0; i < b.spans.length; i++) {
    out += b.spans[i].text;
  }
  return out;
}

/** 用户气泡的分段：连续 `> ` 行合成一段引用，其余为正文。 */
export class QuoteSegment {
  isQuote: boolean = false;
  text: string = '';

  constructor(isQuote: boolean, text: string) {
    this.isQuote = isQuote;
    this.text = text;
  }
}

export function splitQuoteSegments(text: string): QuoteSegment[] {
  const lines: string[] = text.split('\n');
  const out: QuoteSegment[] = [];
  let buf: string[] = [];
  let isQuote: boolean = false;
  const flush = (): void => {
    const joined: string = buf.join('\n').trim();
    if (joined !== '') {
      out.push(new QuoteSegment(isQuote, joined));
    }
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line: string = lines[i];
    const m: RegExpMatchArray | null = line.match(/^\s*>\s?(.*)$/);
    const q: boolean = m !== null;
    if (buf.length > 0 && q !== isQuote) {
      flush();
    }
    isQuote = q;
    buf.push(q && m !== null ? m[1] : line);
  }
  flush();
  return out;
}
