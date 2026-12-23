/**
 * 搜索结果的纯文本辅助：行内命中高亮（byte 偏移 → UTF-16 索引）与路径拆分。
 * 不依赖 Vue，便于单测。
 */

/** Rust 侧返回的 matchStart / matchEnd 是 UTF-8 字节偏移，JS 字符串是 UTF-16。 */
export function byteToUtf16(s: string, byteOffset: number): number {
  const enc = new TextEncoder();
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    if (bytes >= byteOffset) return i;
    bytes += enc.encode(s[i]).length;
  }
  return s.length;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 把一行文本的 [matchStart, matchEnd) 字节区间包成 `<mark>`（其余转义）。 */
export function highlightMatchLine(
  lineText: string,
  matchStart: number,
  matchEnd: number,
): string {
  const start = byteToUtf16(lineText, matchStart);
  const end = byteToUtf16(lineText, matchEnd);
  return (
    escapeHtml(lineText.slice(0, start)) +
    "<mark>" +
    escapeHtml(lineText.slice(start, end)) +
    "</mark>" +
    escapeHtml(lineText.slice(end))
  );
}

/** 路径拆成「目录 / 文件名」两段，用于结果组头：目录弱化、文件名提亮。 */
export function splitPath(path: string): { dir: string; name: string } {
  const segs = path.replace(/\\/g, "/").split("/");
  const name = segs.pop() ?? path;
  const dir = segs.length ? segs.join("/") + "/" : "";
  return { dir, name };
}
