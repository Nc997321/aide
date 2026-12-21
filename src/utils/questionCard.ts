// 会话里的提问记录（AskUserQuestion）→ 问答卡视图模型。
//
// 提问在工具流里是一个普通 tool_call 块：input.questions 是问题清单，回答不在
// input 里，而在 tool_result 正文（CLI 生成的 `"Q"="A"` 串）。实时事件与历史回看
// 拿到的是同一份 result 文本（论证同 packages/aide-sdk/src/utils/toolDenial.ts 顶部），
// 所以这里只做纯函数派生：协议零新增，也不在前端缓存答案——两条路径永远同一结果。

import type { ContentBlock, ToolCallBlock } from "@/types/chat";
import {
  parseQuestions,
  QUESTION_TOOL_NAME,
  type QuestionOption,
  type QuestionSpec,
} from "@aide/sdk/utils/permissionShape";
import { parseToolDenial } from "@aide/sdk/utils/toolDenial";

export type QuestionCardState = "pending" | "answered" | "skipped";

export interface QuestionPick {
  text: string;
  /** 不是提问里的预设选项（用户在「其他…」里写的回答）→ 界面标「自填」 */
  custom: boolean;
}

export interface QuestionCardItem {
  header: string;
  question: string;
  picks: QuestionPick[];
}

export interface QuestionCardModel {
  state: QuestionCardState;
  /** skipped 的来源：人点了跳过 / 被权限规则拦下（措辞不同，别把规则拦截说成你跳过的） */
  skipKind?: "user" | "policy";
  items: QuestionCardItem[];
}

// CLI 作答结果的固定外框（claude.exe 生成；新旧两种说法都见过，见 transcripts 实证）。
const ANSWER_PREFIXES = [
  "Your questions have been answered: ",
  "The user answered: ",
] as const;

const ANSWER_SUFFIXES = [
  ". You can now continue with these answers in mind.",
  ". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.",
] as const;

/** 去掉前缀与句尾客套，只留 `"Q1"="A1", "Q2"="A2"` 主体。认不出前缀返回 null。 */
function answerBody(result: string): string | null {
  const text = result.trim();
  const prefix = ANSWER_PREFIXES.find((candidate) => text.startsWith(candidate));
  if (!prefix) return null;
  const rest = text.slice(prefix.length);
  const suffix = ANSWER_SUFFIXES.find((candidate) => rest.endsWith(candidate));
  if (suffix) return rest.slice(0, -suffix.length);
  if (rest.endsWith('"')) return rest;
  // 未知的新客套：退到最后一次「引号 + 句号 + 空格」处收口
  const at = rest.lastIndexOf('". ');
  return at >= 0 ? rest.slice(0, at + 1) : null;
}

/** 首选：拿 input 里的问题原文当锚点切分。回答或问题里夹着未转义引号也不会切歪
 *  （CLI 的输出不转义内部引号，见 2026-12 语料里的 `"Unknown skill"` 样本）。 */
function parsePairsWithQuestions(
  body: string,
  questions: readonly QuestionSpec[],
): [string, string][] | null {
  const pairs: [string, string][] = [];
  let cursor = 0;
  for (let i = 0; i < questions.length; i++) {
    const current = questions[i];
    const next = questions[i + 1];
    if (!current) return null;
    const marker = `"${current.question}"=`;
    const at = body.indexOf(marker, cursor);
    if (at < 0) return null;
    const start = at + marker.length;
    if (body[start] !== '"') return null;
    let end: number;
    if (next) {
      const nextAt = body.indexOf(`"${next.question}"=`, start);
      if (nextAt < 0) return null;
      // `"A1", "Q2"=`：A1 的收尾引号在下一题锚点前 3 格（`, ` 占两格）
      end = nextAt - 3;
      if (end < start || body[end] !== '"' || body.slice(end + 1, nextAt) !== ", ") return null;
    } else {
      end = body.length - 1;
      if (end < start || body[end] !== '"') return null;
    }
    pairs.push([current.question, body.slice(start + 1, end)]);
    cursor = end;
  }
  return pairs;
}

/** 兜底：问题原文对不上（空白/标点被改过）时，按 `", "` 切段再拆 `"Q"="A"`。 */
function parsePairsGeneric(body: string): [string, string][] | null {
  if (!body.endsWith('"')) return null;
  const parts = body.split('", "');
  const pairs: [string, string][] = [];
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i] ?? "";
    const piece = i === 0 ? raw : `"${raw}`;
    if (!piece.startsWith('"')) return null;
    const eq = piece.indexOf('"=');
    if (eq < 0) return null;
    const rest = piece.slice(eq + 2);
    if (!rest.startsWith('"')) return null;
    let answer = rest.slice(1);
    if (i === parts.length - 1) {
      if (!answer.endsWith('"')) return null;
      answer = answer.slice(0, -1);
    }
    pairs.push([piece.slice(1, eq), answer]);
  }
  return pairs;
}

function parseAnswerPairs(
  result: string,
  questions: readonly QuestionSpec[],
): [string, string][] | null {
  const body = answerBody(result);
  if (!body) return null;
  const pairs = parsePairsWithQuestions(body, questions) ?? parsePairsGeneric(body);
  return pairs && pairs.length > 0 ? pairs : null;
}

function answerForQuestion(
  pairs: readonly [string, string][],
  questions: readonly QuestionSpec[],
  index: number,
): string | undefined {
  const question = questions[index];
  if (!question) return undefined;
  const positional = pairs[index];
  if (positional && positional[0] === question.question) return positional[1];
  const named = pairs.find(([text]) => text === question.question);
  if (named) return named[1];
  // 题面对不上但数量一致（空白差异等）：按顺序兜底
  return pairs.length === questions.length ? positional?.[1] : undefined;
}

/** 多选题的答案串 = 选中项用 `", "` 拼起来（packQuestionAnswers 的契约）。
 *  只有整串都能拆成已知选项标签才拆；拆不出来说明是用户自填的原文，原样成一个签。 */
function matchOptionSequence(answer: string, options: readonly QuestionOption[]): string[] | null {
  const longestFirst = options
    .map((option) => option.label)
    .filter((label) => label.length > 0)
    .sort((a, b) => b.length - a.length);
  const matched: string[] = [];
  let rest = answer;
  while (rest.length > 0) {
    const hit = longestFirst.find((label) => rest === label || rest.startsWith(`${label}, `));
    if (!hit) return null;
    matched.push(hit);
    rest = rest.slice(hit.length);
    if (rest.startsWith(", ")) rest = rest.slice(2);
  }
  return matched.length > 0 ? matched : null;
}

function picksFor(question: QuestionSpec, answer: string | undefined): QuestionPick[] {
  if (answer === undefined || !answer.trim()) return [];
  if (question.multiSelect) {
    const matched = matchOptionSequence(answer, question.options);
    if (matched) return matched.map((text) => ({ text, custom: false }));
    return [{ text: answer, custom: true }];
  }
  const isOption = question.options.some((option) => option.label === answer);
  return [{ text: answer, custom: !isOption }];
}

function normalizeQuestion(item: unknown): QuestionSpec | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  if (typeof record.question !== "string" || !record.question.trim()) return null;
  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const options: QuestionOption[] = [];
  for (const option of rawOptions) {
    if (!option || typeof option !== "object") continue;
    const label = (option as Record<string, unknown>).label;
    if (typeof label === "string" && label.length > 0) options.push({ label });
  }
  return {
    question: record.question,
    header: typeof record.header === "string" ? record.header : "",
    options,
    multiSelect: record.multiSelect === true,
  };
}

/** 校验问题清单（形状不对 → []，整块退回普通工具行，不半截渲染）。 */
function normalizeQuestions(input: unknown): QuestionSpec[] {
  const raw: unknown = parseQuestions(input);
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: QuestionSpec[] = [];
  for (const item of raw) {
    const question = normalizeQuestion(item);
    if (!question) return [];
    out.push(question);
  }
  return out;
}

/** tool_call 块 → 问答卡模型；认不出（非提问 / 形状不对 / 解析不了的结果）返回 null。 */
export function questionCardModel(block: ToolCallBlock): QuestionCardModel | null {
  if (block.name !== QUESTION_TOOL_NAME) return null;
  const questions = normalizeQuestions(block.input);
  if (questions.length === 0) return null;
  const bareItems = questions.map((q) => ({ header: q.header, question: q.question, picks: [] }));
  if (block.isPending) return { state: "pending", items: bareItems };
  if (block.truncated) return null;
  const denial = parseToolDenial(block.result);
  if (denial && denial.kind !== "plan_delegation") {
    return {
      state: "skipped",
      skipKind: denial.kind === "policy" ? "policy" : "user",
      items: bareItems,
    };
  }
  if (block.isError || !block.result) return null;
  const pairs = parseAnswerPairs(block.result, questions);
  if (!pairs) return null;
  return {
    state: "answered",
    items: questions.map((q, index) => ({
      header: q.header,
      question: q.question,
      picks: picksFor(q, answerForQuestion(pairs, questions, index)),
    })),
  };
}

/** 是否该原地渲染成问答卡（segmentBlocks 拆组与 ChatMessage 选组件共用这一判据）。 */
export function isQuestionCardBlock(block: ContentBlock): boolean {
  return block.type === "tool_call" && questionCardModel(block) !== null;
}
