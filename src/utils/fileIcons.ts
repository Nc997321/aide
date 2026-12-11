/**
 * 文件类型图标（SVG + 语义色），文件树、变更列表、输入框「文件引用芯片」与
 * 知识库目录树（KbNodeIcon）共用，改图标只需动这一处。颜色全部走 --aide-* token。
 *
 * 画法统一成一种：16 格画布上的**裸描边**，没有底板、没有实心剪影（2026-12-11）。
 * 一列文件更安静，也不会和文字抢注意力。
 * - 字母：不用字体排（各平台字体不一、细节糊），而是下面 LETTERS 里的描边字形；
 *   字母按 LETTER_SCALE 光学放大，否则 4×6 的字格在 16px 下偏小。
 * - 符号：只取「几何形状本来简单」的（{ }、尖括号、#、V、圆柱、盾牌…）；
 *   插画式 logo（Python 双蛇、Java 咖啡杯、Rust 齿轮）压到 16px 会糊成色团，一律退回字母。
 *
 * 语言色相按语言钉死（TS 宝蓝 / Go 青 / C++ 靛紫 / Python 天蓝），同色相跨主题只调明度；
 * Agent 相关文件（CLAUDE.md / AGENTS.md / SKILL.md / rules）用 agentAccent，一眼能和普通文档分开。
 */

export interface GlyphStroke {
  d: string;
  /** 在 16 格画布上的平移 */
  dx: number;
  dy: number;
}

export interface GlyphDef {
  strokes: GlyphStroke[];
  /** 笔宽（16 格单位） */
  width: number;
  /** 光学放大倍数，围绕画布中心缩放（含笔宽）；符号按最终尺寸画，不用再放。 */
  scale?: number;
  /** 实心符号（Vue 的 V）：填充 currentColor、不描边 */
  filled?: boolean;
}

export interface FileIconDef {
  color: string;
  /** 裸字形（16 格），渲染见 FileTypeIcon.vue。 */
  glyph: GlyphDef;
}

/** 描边字母，字格 4×6（x 0..4，y 0..6）。 */
const LETTERS: Record<string, string> = {
  A: "M0 6 2 0l2 6M.7 4h2.6",
  B: "M0 3h2.5a1.5 1.5 0 0 1 0 3H0V0h2.2a1.5 1.5 0 0 1 0 3",
  C: "M4 1.2A2 2 0 0 0 2.2 0h-.4A1.8 1.8 0 0 0 0 1.8v2.4A1.8 1.8 0 0 0 1.8 6h.4A2 2 0 0 0 4 4.8",
  D: "M0 0v6h1.8A2.2 2.2 0 0 0 4 3.8V2.2A2.2 2.2 0 0 0 1.8 0z",
  G: "M4 1.2A2 2 0 0 0 2.2 0h-.4A1.8 1.8 0 0 0 0 1.8v2.4A1.8 1.8 0 0 0 1.8 6h.4A1.8 1.8 0 0 0 4 4.2V3.2H2.4",
  H: "M0 0v6M4 0v6M0 3h4",
  J: "M1 0h3v4.2A1.8 1.8 0 0 1 2.2 6h-.4A1.8 1.8 0 0 1 0 4.2",
  K: "M0 0v6M4 0 0 4M1.4 2.6 4 6",
  L: "M0 0v6h4",
  M: "M0 6V0l2 3 2-3v6",
  O: "M1.8 0h.4A1.8 1.8 0 0 1 4 1.8v2.4A1.8 1.8 0 0 1 2.2 6h-.4A1.8 1.8 0 0 1 0 4.2V1.8A1.8 1.8 0 0 1 1.8 0z",
  P: "M0 6V0h2.4a1.6 1.6 0 0 1 0 3.2H0",
  Q: "M1.8 0h.4A1.8 1.8 0 0 1 4 1.8v2.4A1.8 1.8 0 0 1 2.2 6h-.4A1.8 1.8 0 0 1 0 4.2V1.8A1.8 1.8 0 0 1 1.8 0zM2.6 4.4 4 6",
  R: "M0 6V0h2.4a1.6 1.6 0 0 1 0 3.2H0M2.2 3.2 4 6",
  S: "M4 1A1.7 1.7 0 0 0 2.4 0h-.8A1.6 1.6 0 0 0 0 1.6C0 2.5.7 3 1.6 3h.8C3.3 3 4 3.5 4 4.4A1.6 1.6 0 0 1 2.4 6h-.8A1.7 1.7 0 0 1 0 5",
  T: "M0 0h4M2 0v6",
  U: "M0 0v4.2A1.8 1.8 0 0 0 1.8 6h.4A1.8 1.8 0 0 0 4 4.2V0",
  V: "M0 0l2 6 2-6",
  W: "M0 0l1 6 1-4 1 4 1-6",
  Y: "M0 0l2 3 2-3M2 3v3",
  "+": "M2 1.2v3.6M.2 3h3.6",
  "#": "M1.4.4 1 5.6M3 .4 2.6 5.6M0 2h4M0 4h4",
};
const LETTER_W = 4;
const LETTER_H = 6;
const LETTER_GAP = 1.6;

/** 字母在 4×6 字格里偏小：放 1.25，裸字形才和符号、文字大小对齐。 */
const LETTER_SCALE = 1.25;

/** 字母字形：≤2 个字母，水平居中排进 16 格。单字母 1.7 笔宽，双字母收细。 */
function letters(label: string, color: string): FileIconDef {
  const chars = [...label];
  const total = chars.length * LETTER_W + (chars.length - 1) * LETTER_GAP;
  const x0 = 8 - total / 2;
  const dy = 8 - LETTER_H / 2;
  const strokes = chars.map((ch, i) => {
    const d = LETTERS[ch];
    if (!d) throw new Error(`fileIcons: 字形缺字母 ${ch}`);
    return { d, dx: x0 + i * (LETTER_W + LETTER_GAP), dy };
  });
  return {
    color,
    glyph: { strokes, width: chars.length > 1 ? 1.4 : 1.7, scale: LETTER_SCALE },
  };
}

interface GlyphOpts {
  width?: number;
  filled?: boolean;
}

/** 整幅符号（坐标已按 16 格画好，不再放大）。 */
function glyph(d: string, color: string, opts: GlyphOpts = {}): FileIconDef {
  return glyphStrokes([d], color, opts);
}

/** 多笔符号（如 SQL 圆柱：顶椭圆 + 柱身 + 腰线）。 */
function glyphStrokes(ds: string[], color: string, opts: GlyphOpts = {}): FileIconDef {
  return {
    color,
    glyph: {
      strokes: ds.map((d) => ({ d, dx: 0, dy: 0 })),
      width: opts.width ?? 1.7,
      filled: opts.filled,
    },
  };
}

// ── 文档 ──

/** Markdown「M」（知识库共用）。 */
export const MARKDOWN_ICON = glyph("M4.2 11.6V4.4l3.8 4.5 3.8-4.5v7.2", "var(--aide-success)", {
  width: 1.8,
});
/** 网页「< >」。 */
export const HTML_ICON = glyph(
  "M6.2 4.6 3.4 8l2.8 3.4M9.8 4.6 12.6 8l-2.8 3.4",
  "var(--aide-syntax-keyword, var(--aide-accent))",
  { width: 1.8 },
);
const XML_ICON = { ...HTML_ICON, color: "var(--aide-warning)" };

// ── Agent 专属（文件名识别）──

/** Agent 指令：四角星，agentAccent。 */
const AGENT_ICON = glyph(
  "M8 2.6c.4 3 1.9 4.5 4.9 4.9-3 .4-4.5 1.9-4.9 4.9-.4-3-1.9-4.5-4.9-4.9 3-.4 4.5-1.9 4.9-4.9z",
  "var(--aide-agent-accent)",
  { width: 1.6 },
);
/** Agent 技能：六边形 + 星芒。 */
const SKILL_ICON = glyphStrokes(
  [
    "M8 2.4 12.6 5v6L8 13.6 3.4 11V5z",
    "M8 5.6v4.8M5.9 6.8l4.2 2.4M10.1 6.8 5.9 9.2",
  ],
  "var(--aide-agent-accent)",
  { width: 1.3 },
);
/** Agent 规则：盾牌 + 对勾。 */
const RULES_ICON = glyphStrokes(
  [
    "M8 2.4 12.4 4v4.2c0 2.9-1.8 4.9-4.4 5.8-2.6-.9-4.4-2.9-4.4-5.8V4z",
    "M5.8 8.2l1.5 1.5 2.9-3",
  ],
  "var(--aide-agent-accent)",
  { width: 1.4 },
);

// ── 语言符号 ──

/** CSS 的 #（形状本身就是几根线，16px 下比「CS」字母更好认）。 */
const CSS_ICON = glyph("M6.4 4.2 5.6 11.8M9.6 4.2 8.8 11.8M4 6.6h8M4 9.4h8", "var(--aide-info)", {
  width: 1.8,
});

/** Vue 的 V（实心折角；字母 V 和 TS/JS 的字容易混）。 */
const VUE_ICON = glyph("M3.2 4.2h2.6L8 8.6l2.2-4.4h2.6L8 12.4z", "var(--aide-success)", {
  filled: true,
});

/** SQL 圆柱（顶椭圆 + 柱身 + 腰线）。 */
const SQL_ICON = glyphStrokes(
  [
    "M3.6 4.6a4.4 1.9 0 1 0 8.8 0a4.4 1.9 0 1 0-8.8 0",
    "M3.6 4.6v6.4c0 1 2 1.8 4.4 1.8s4.4-.8 4.4-1.8V4.6",
    "M3.6 8c0 1 2 1.8 4.4 1.8s4.4-.8 4.4-1.8",
  ],
  "var(--aide-warning)",
);

// ── 配置 / 资源符号（与语言图标同一套描边）──

/** JSON 花括号。 */
const JSON_ICON = glyphStrokes(
  [
    "M6.3 3.6c-.9 0-1.3.5-1.3 1.4v1.6c0 .8-.5 1.2-1.2 1.2.7 0 1.2.4 1.2 1.2v1.6c0 .9.4 1.4 1.3 1.4",
    "M9.7 3.6c.9 0 1.3.5 1.3 1.4v1.6c0 .8.5 1.2 1.2 1.2-.7 0-1.2.4-1.2 1.2v1.6c0 .9-.4 1.4-1.3 1.4",
  ],
  "var(--aide-text-muted)",
  { width: 1.6 },
);
/** YAML / TOML：滑杆（配置）。 */
const CONFIG_ICON = glyph("M3 5.2h10M3 10.8h10M6.2 3.4v3.6M9.8 9v3.6", "var(--aide-text-muted)", {
  width: 1.6,
});
/** 图片：画框 + 山 + 太阳。 */
const IMAGE_ICON = glyphStrokes(
  ["M4.1 4.1h7.8v7.8H4.1z", "M4.6 10.6l2.3-2.5 1.7 1.8 1.3-1.3 2.4 2.4", "M6 6.2h.01"],
  "var(--aide-accent)",
  { width: 1.4 },
);
/** 脚本：终端提示符（>_）。 */
const SHELL_ICON = (color: string) =>
  glyph("M4.4 4.8 6.9 8l-2.5 3.2M8.5 11.2h3.2", color, { width: 1.7 });
/** 锁文件。 */
const LOCK_ICON = glyphStrokes(
  ["M4.5 7.2h7v5.2h-7z", "M6.1 7.2V5.7a1.9 1.9 0 0 1 3.8 0v1.5"],
  "var(--aide-text-muted)",
  { width: 1.5 },
);
/** .gitignore：圆圈加斜杠。 */
const IGNORE_ICON = glyphStrokes(
  ["M8 2.7a5.3 5.3 0 1 0 0 10.6a5.3 5.3 0 1 0 0-10.6", "M4.6 4.6l6.8 6.8"],
  "var(--aide-text-muted)",
  { width: 1.5 },
);
/** 默认文件：折角文档。 */
const DOC_ICON = glyphStrokes(
  ["M4.6 2.8h4.2L12 6v7.2H4.6z", "M8.8 2.8V6H12", "M6.6 9.2h3.2M6.6 11.2h3.2"],
  "var(--aide-text-muted)",
  { width: 1.4 },
);

export const FILE_ICONS: Record<string, FileIconDef> = {
  // ── 文档 ──
  md:    MARKDOWN_ICON,
  mdx:   MARKDOWN_ICON,
  html:  HTML_ICON,
  htm:   HTML_ICON,
  xml:   XML_ICON,
  // ── 语言 ──
  java:  letters("J",  "var(--aide-danger)"),
  kt:    letters("K",  "var(--aide-accent)"),
  kts:   letters("K",  "var(--aide-accent)"),
  scala: letters("SC", "var(--aide-danger)"),
  groovy: letters("G", "var(--aide-info)"),
  gradle: letters("G", "var(--aide-success)"),
  rs:    letters("RS", "var(--aide-warning)"),
  ts:    letters("TS", "var(--aide-icon-blue)"),
  tsx:   letters("TS", "var(--aide-icon-blue)"),
  mts:   letters("TS", "var(--aide-icon-blue)"),
  cts:   letters("TS", "var(--aide-icon-blue)"),
  js:    letters("JS", "var(--aide-warning)"),
  jsx:   letters("JS", "var(--aide-warning)"),
  mjs:   letters("JS", "var(--aide-warning)"),
  cjs:   letters("JS", "var(--aide-warning)"),
  vue:   VUE_ICON,
  css:   CSS_ICON,
  scss:  letters("S",  "var(--aide-danger)"),
  less:  letters("L",  "var(--aide-info)"),
  py:    letters("PY", "var(--aide-info)"),
  go:    letters("GO", "var(--aide-icon-cyan)"),
  c:     letters("C",  "var(--aide-info)"),
  h:     letters("H",  "var(--aide-text-secondary)"),
  cpp:   letters("C+", "var(--aide-icon-indigo)"),
  cc:    letters("C+", "var(--aide-icon-indigo)"),
  cxx:   letters("C+", "var(--aide-icon-indigo)"),
  hpp:   letters("H+", "var(--aide-text-secondary)"),
  cs:    letters("C#", "var(--aide-success)"),
  swift: letters("SW", "var(--aide-danger)"),
  rb:    letters("RB", "var(--aide-danger)"),
  php:   letters("P",  "var(--aide-accent)"),
  lua:   letters("LU", "var(--aide-info)"),
  dart:  letters("DA", "var(--aide-info)"),
  sql:   SQL_ICON,
  // ── 配置 / 资源 ──
  json:  JSON_ICON,
  toml:  CONFIG_ICON,
  yaml:  CONFIG_ICON,
  yml:   CONFIG_ICON,
  sh:    SHELL_ICON("var(--aide-success)"),
  ps1:   SHELL_ICON("var(--aide-info)"),
  png:   IMAGE_ICON,
  jpg:   IMAGE_ICON,
  svg:   IMAGE_ICON,
  ico:   IMAGE_ICON,
  lock:  LOCK_ICON,
  gitignore: IGNORE_ICON,
};

export const DEFAULT_ICON: FileIconDef = DOC_ICON;

/** 文件夹图标（TreeNodeItem 未展开态），芯片/列表复用同一个 path。 */
export const FOLDER_ICON_PATH =
  "M3 7c0-1.1.9-2 2-2h4.6L12 7h7c1.1 0 2 .9 2 2v8c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2V7z";

/** 按完整文件名识别（优先于扩展名）。Agent 相关文件在这里拿到专属图标。 */
const NAME_ICONS: Record<string, FileIconDef> = {
  // Agent 指令文件
  "claude.md":        AGENT_ICON,
  "claude.local.md":  AGENT_ICON,
  "agents.md":        AGENT_ICON,
  "agent.md":         AGENT_ICON,
  // Agent 技能
  "skill.md":         SKILL_ICON,
  // Agent 规则（各家 agent 的规则文件）
  ".cursorrules":       RULES_ICON,
  ".windsurfrules":     RULES_ICON,
  ".clinerules":        RULES_ICON,
  "copilot-instructions.md": RULES_ICON,
  // 构建
  dockerfile:         letters("D",  "var(--aide-info)"),
  makefile:           letters("MK", "var(--aide-text-secondary)"),
  "pom.xml":          letters("MV", "var(--aide-danger)"),
};

export function getFileIcon(name: string): FileIconDef {
  const base = pathBasename(name);
  const ext = base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
  const byName = NAME_ICONS[base.toLowerCase()];
  if (byName) return byName;
  if (base === ".gitignore") return FILE_ICONS.gitignore;
  if (base.endsWith(".lock")) return FILE_ICONS.lock;
  return FILE_ICONS[ext] || DEFAULT_ICON;
}

/** 从完整路径取文件名（跨平台分隔符）。 */
export function pathBasename(p: string): string {
  return p.split(/[/\\]/).pop() || p;
}
