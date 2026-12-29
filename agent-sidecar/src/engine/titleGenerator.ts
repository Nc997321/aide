/**
 * 会话自动命名：从首条用户消息里提炼会话标题。
 *
 * 主路径（2026-12-29 起）：一次性 haiku 快速档 query——独立全新会话（一次性 string
 * prompt，不污染主对话）、不带任何工具（tools: []）、不落盘（persistSession: false）、
 * 不加载项目配置（settingSources: []）、关思考（thinking: disabled，避免第三方把
 * haiku 映射到推理模型时标题十几秒才到）。任何失败（抛错/空响应/超时）返回 null。
 *
 * 本地规则清洗（{@link titleFromContent}）现在作为失败兜底：模型没给出可用标题时仍能
 * 立刻有一个像样的名字，而不是保留默认名。
 *
 * 光「截前 30 字」的标题很差：开头常是客套话（"帮我…"）、@引用展开的整段文件、代码块、
 * 一大串路径或 URL，侧栏里一排会话都长得一个样。所以截取前先做规则清洗：
 *
 * 1. 取「用户亲手写的字」：有 display 就只拿 text 块（引用卡片/图片/页面选区都不是标题素材）；
 *    没有 display（手机 v1 等纯文本端）就剥掉 prompt 里 @引用展开的整段。
 * 2. 去掉围栏代码块；@path 与 URL 缩成文件名/域名（"看看 @src/App.vue 为什么崩" → "看看 App.vue 为什么崩"）。
 * 3. 去掉开头的客套/起手式（请 / 帮我 / 麻烦 / 你好 / please / can you…），剩下的是真正的诉求。
 * 4. 按句取：第一句；太短（< 8 字）就接上下一句，直到够用。
 * 5. 超长截断并加「…」，按 Unicode 码点计数，不切坏 emoji/汉字。
 *
 * 清洗后什么都不剩（整条都是代码/引用）时退回「第一行有字的原文」，仍为空才返回 null——
 * 调用方静默放弃，会话保留默认名。
 */
import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { UserMessageBlock } from "./types.js";

const TITLE_MAX_CHARS = 30;
const EXCERPT_MAX_CHARS = 500;
/** 标题模型：haiku 快速档（别名，经供应商的 ANTHROPIC_DEFAULT_HAIKU_MODEL 映射）。 */
const DEFAULT_TITLE_MODEL = "haiku";
/** 30s 兜底：关掉 thinking 后标题通常 ~1s 出，但若 provider 不认 thinking:disabled
 *  仍走推理（十几秒），留足余量宁可晚改名也别超时丢标题。 */
const DEFAULT_TIMEOUT_MS = 30_000;
/** 第一句短于这个字数就接着取下一句（"好的。" / "修一下。" 当不了标题）。 */
const MIN_SENTENCE_CHARS = 8;

/** 开头的客套 / 起手式。逐轮剥（可叠加："你好，请帮我…"），只在开头生效。 */
const LEADING_FILLER = new RegExp(
  "^(?:" +
    [
      "你好[呀啊吗]?",
      "您好",
      "嗨",
      "哈喽",
      "在吗",
      "请问",
      "请你?",
      "麻烦(?:你|您)?",
      "劳驾",
      "帮我",
      "帮忙",
      "给我",
      "替我",
      "能不能",
      "能否",
      "可以(?:帮我)?",
      "可不可以",
      "我(?:想要?|需要|要)",
      "想让你",
      "(?:hi|hello|hey)\\b",
      "(?:please|pls)\\b",
      "(?:can|could|would) you(?: please)?\\b",
      "i (?:want|need) you to\\b",
      "i(?:'d| would) like (?:you )?to\\b",
    ].join("|") +
    ")[\\s,，。.!！:：、~～]*",
  "i",
);

/** @引用展开段：`--- 引用文件：<path> ---` … `--- 文件结束：<path> ---`（格式产地：
 *  packages/aide-sdk/src/utils/fileMentions.ts 的 resolveFileMentions / splitMentionSections）。 */
const MENTION_SECTION =
  /\n*--- 引用(?:文件|目录)：(.+) ---\n[\s\S]*?\n--- (?:文件|目录)结束：\1 ---/g;

const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const URL_RE = /https?:\/\/([^\s/?#，。）)]+)[^\s，。）)]*/gi;
/** `@path` / `@path:12-48` 候选；是不是引用由 {@link looksLikePath} 判（含分隔符或扩展名才算，不吃 "@某人"）。 */
const AT_TOKEN = /@([^\s@，。,;；]+)/g;
const looksLikePath = (tok: string) => /[\\/]/.test(tok) || /\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+)?)?$/.test(tok);

function baseName(p: string): string {
  const noRange = p.replace(/:\d+(?:-\d+)?$/, "");
  const parts = noRange.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? noRange;
}

/** 用户亲手写的字：有 display 取 text 块，否则剥掉 prompt 里的引用展开段。 */
function authoredText(userText: string, display?: UserMessageBlock[]): string {
  if (display?.length) {
    const texts = display.flatMap((b) => (b.type === "text" ? [b.text] : []));
    if (texts.length) return texts.join("\n");
  }
  return userText.replace(MENTION_SECTION, "");
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

function truncate(s: string): string {
  const chars = [...s];
  return chars.length > TITLE_MAX_CHARS ? `${chars.slice(0, TITLE_MAX_CHARS - 1).join("")}…` : s;
}

/** 剥开头客套；剥完为空则保留原样（"请" 单字消息不能变成空标题）。 */
function stripFiller(s: string): string {
  let cur = s;
  for (let i = 0; i < 4; i++) {
    const next = cur.replace(LEADING_FILLER, "");
    if (next === cur) break;
    cur = next;
  }
  return cur.trim() ? cur : s;
}

/** 按句取：第一句；不够 MIN_SENTENCE_CHARS 就接下一句，直到够或到上限。 */
function pickSentences(s: string): string {
  const parts = s.split(/(?<=[。！？!?；;\n])|(?<=[.])\s+/).map((p) => p.trim()).filter(Boolean);
  let out = "";
  for (const p of parts) {
    out = out ? `${out} ${p}` : p;
    if ([...out.replace(/[。！？!?；;.\s]+$/, "")].length >= MIN_SENTENCE_CHARS) break;
    if ([...out].length >= TITLE_MAX_CHARS) break;
  }
  return out.replace(/[。！？!?；;,，、.\s]+$/, "");
}

/** 标题素材：用户亲手写的字（有 display 取 text 块，否则剥掉 prompt 里的引用展开段）。 */
export function titleSourceText(userText: string, display?: UserMessageBlock[]): string {
  return authoredText(userText, display);
}

/** 清洗模型输出：取第一行、去引号/首尾标点、去「标题：」前缀、截 30 字。空则 null。 */
export function sanitizeTitle(raw: string): string | null {
  let t = (raw.split("\n")[0] ?? "").trim();
  t = t.replace(/^(标题|title)\s*[:：]\s*/i, "");
  t = t.replace(/^[「『"'"'*#_\s]+/, "").replace(/[」』"'"'*。.\s]+$/, "");
  t = t.trim();
  if (!t) return null;
  return [...t].slice(0, TITLE_MAX_CHARS).join("");
}

function clip(s: string, max: number): string {
  return [...s].slice(0, max).join("");
}

export interface TitleGenOptions {
  userText: string;
  /** 标题模型，默认 haiku 快速档。 */
  model?: string;
  /** CLI 子进程环境（provider 连接参数，经 buildCliEnv 组装）。 */
  env: Record<string, string | undefined>;
  cwd?: string;
  executablePath?: string;
  /** 超时毫秒，默认 30000。测试用小值。 */
  timeoutMs?: number;
}

/** 一次性 haiku 无工具 query 生成标题；任何失败（抛错/空响应/超时）返回 null。 */
export async function generateSessionTitle(
  queryFn: typeof query,
  opts: TitleGenOptions,
): Promise<string | null> {
  const prompt =
    "请为以下用户提问起一个简短的会话标题（15 字以内，用户用什么语言就用什么语言）。" +
    "只输出标题本身：不要引号、不要解释、不要结尾标点。\n\n" +
    `用户：${clip(opts.userText, EXCERPT_MAX_CHARS)}`;

  let q: ReturnType<typeof query>;
  try {
    q = queryFn({
      prompt,
      options: {
        model: opts.model ?? DEFAULT_TITLE_MODEL,
        maxTurns: 1,
        tools: [],
        mcpServers: {},
        plugins: [],
        settingSources: [],
        includePartialMessages: false,
        // 阅后即弃：不落盘转录，否则 list_sessions 会扫到这个内部 query 的 .jsonl，
        // 在会话列表里冒出「重命名 prompt」幽灵会话。
        persistSession: false,
        // 标题是琐碎生成，不需要推理：关掉 thinking 避免第三方 provider 把 haiku
        // 映射到推理模型 + 继承 effortLevel=MAX 时先 thinking 十几秒才出标题。
        thinking: { type: "disabled" },
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.executablePath
          ? { pathToClaudeCodeExecutable: opts.executablePath }
          : {}),
        env: opts.env,
      },
    } as Parameters<typeof query>[0]);
  } catch {
    return null;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      try { q.close(); } catch { /* 忽略 */ }
      resolve(null);
    }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    timer.unref();
  });

  // catch 放这里而不是外层 try：超时赢了 race 后迭代仍可能 reject，
  // 没有它会是 unhandled rejection。
  const collect = (async (): Promise<string | null> => {
    let text = "";
    for await (const msg of q) {
      if (msg.type === "assistant") {
        const blocks = msg.message?.content;
        if (Array.isArray(blocks)) {
          for (const b of blocks) {
            if (b?.type === "text" && typeof b.text === "string") text += b.text;
          }
        }
      } else if (msg.type === "result") {
        break;
      }
    }
    return sanitizeTitle(text);
  })().catch(() => null);

  const result = await Promise.race([collect, timeout]);
  if (timer) clearTimeout(timer);
  try { q.close(); } catch { /* 忽略 */ }
  return result;
}

/** 从用户消息提炼会话标题（本地规则兜底）。空白输入 / 无可用文字返回 null。 */
export function titleFromContent(userText: string, display?: UserMessageBlock[]): string | null {
  const authored = authoredText(userText, display);

  const cleaned = collapse(
    authored
      .replace(FENCED_CODE, " ")
      .replace(URL_RE, (_m, host: string) => host)
      .replace(AT_TOKEN, (m, p: string) => (looksLikePath(p) ? baseName(p) : m))
      .replace(/`/g, ""),
  );
  const picked = pickSentences(stripFiller(cleaned));
  if (picked) return truncate(picked);

  // 整条都是代码 / 引用：退回第一行有字的原文（去掉围栏标记），好过没有标题
  const firstLine = authored
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*```\w*\s*/, "").trim())
    .find(Boolean);
  return firstLine ? truncate(collapse(firstLine)) : null;
}
