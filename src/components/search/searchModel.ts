import type { SearchMatch, SearchResponse } from "@aide/sdk/types";

/** 当前展开文件组里的全部命中（键盘 ↑↓ 的选择序列，与渲染顺序一致）。 */
export function flattenExpandedMatches(
  result: SearchResponse | null,
  expanded: Set<string>,
): SearchMatch[] {
  if (!result) return [];
  const out: SearchMatch[] = [];
  for (const group of result.files) {
    if (!expanded.has(group.file)) continue;
    out.push(...group.matches);
  }
  return out;
}

/** 命中的稳定标识（同一行可有多个命中，用列/偏移区分）。 */
export function matchKey(m: SearchMatch): string {
  return `${m.file}|${m.line}|${m.column}|${m.matchStart}`;
}
