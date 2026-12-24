/** Read 卡片的行号区间文案（与 LSP 无关；原在 lspRelay.ts，接力判定移除后保留）。 */

/**
 * Read 的行号区间文案（offset 为 1-based 起点、limit 为行数 → 区间
 * [offset, offset+limit-1]）。无 offset/limit（@mention 合成卡、整文件读）返回
 * null——整文件读的文案由 miss 徽章承担，这里不重复。
 */
export function readRangeLabel(input: unknown): string | null {
  const record = input as Record<string, unknown> | null;
  const offset = record?.offset;
  const limit = record?.limit;
  const off = typeof offset === "number" && Number.isFinite(offset) ? offset : null;
  const lim = typeof limit === "number" && Number.isFinite(limit) ? limit : null;
  if (off === null && lim === null) return null;
  if (off !== null && lim !== null) return `${off}–${off + lim - 1} 行 · ${lim} 行`;
  if (off !== null) return `自 ${off} 行`;
  return `前 ${lim} 行`;
}
