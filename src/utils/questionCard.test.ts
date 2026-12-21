import { describe, expect, it } from "vitest";
import type { ToolCallBlock } from "@/types/chat";
import { isQuestionCardBlock, questionCardModel } from "./questionCard";

const OLD_SUFFIX = ". You can now continue with these answers in mind.";
const NEW_SUFFIX =
  ". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.";

const question = (question: string, header: string, labels: string[], multiSelect = false) => ({
  question,
  header,
  options: labels.map((label) => ({ label, description: `${label} 的说明` })),
  multiSelect,
});

const threeQuestions = [
  question("「模式」存在哪一层？", "模式", ["会话级持久化（推荐）", "进程级"]),
  question("「本会话总是允许」按什么粒度放行？", "粒度", ["工具 + 参数签名（推荐）", "整条命令前缀"]),
  question("这轮实现交付到哪一层？", "交付", ["后端 + SDK + UI（推荐）", "只做后端"]),
];

function ask(over: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    type: "tool_call",
    id: "ask-1",
    name: "AskUserQuestion",
    input: { questions: threeQuestions },
    result:
      'Your questions have been answered: "「模式」存在哪一层？"="会话级持久化（推荐）", ' +
      '"「本会话总是允许」按什么粒度放行？"="工具 + 参数签名（推荐）", ' +
      '"这轮实现交付到哪一层？"="后端 + SDK + UI（推荐）"' +
      OLD_SUFFIX,
    isPending: false,
    ...over,
  };
}

describe("questionCardModel — 回答解析", () => {
  it("旧版外框：逐题取问题标签、题面与选中答案", () => {
    const card = questionCardModel(ask());
    expect(card?.state).toBe("answered");
    expect(card?.items).toEqual([
      {
        header: "模式",
        question: "「模式」存在哪一层？",
        picks: [{ text: "会话级持久化（推荐）", custom: false }],
      },
      {
        header: "粒度",
        question: "「本会话总是允许」按什么粒度放行？",
        picks: [{ text: "工具 + 参数签名（推荐）", custom: false }],
      },
      {
        header: "交付",
        question: "这轮实现交付到哪一层？",
        picks: [{ text: "后端 + SDK + UI（推荐）", custom: false }],
      },
    ]);
  });

  it("新版外框（The user answered）同样可读", () => {
    const card = questionCardModel(
      ask({
        result:
          'The user answered: "「模式」存在哪一层？"="进程级", ' +
          '"「本会话总是允许」按什么粒度放行？"="整条命令前缀", ' +
          '"这轮实现交付到哪一层？"="只做后端"' +
          NEW_SUFFIX,
      }),
    );
    expect(card?.state).toBe("answered");
    expect(card?.items.map((item) => item.picks[0]?.text)).toEqual([
      "进程级",
      "整条命令前缀",
      "只做后端",
    ]);
  });

  it("问题或回答里夹着未转义的引号也能解析（真实语料两种）", () => {
    const quotedQuestion = question("这个方向你想怎么走？（我还没验证\"几秒\"里离屏成本占多少）", "", [
      "先做验证",
      "直接上",
    ]);
    const qCard = questionCardModel(
      ask({
        input: { questions: [quotedQuestion] },
        result:
          'The user answered: "这个方向你想怎么走？（我还没验证"几秒"里离屏成本占多少）"="先做验证"' +
          NEW_SUFFIX,
      }),
    );
    expect(qCard?.items[0]?.picks).toEqual([{ text: "先做验证", custom: false }]);

    const quotedAnswer = '调用skill报错：试了 5 个变体，全部返回 "Unknown skill"';
    const aCard = questionCardModel(
      ask({
        input: { questions: [threeQuestions[0]] },
        result: `Your questions have been answered: "「模式」存在哪一层？"="${quotedAnswer}"${OLD_SUFFIX}`,
      }),
    );
    expect(aCard?.items[0]?.picks).toEqual([{ text: quotedAnswer, custom: true }]);
  });

  it("多选题拆成多个答案签；整串对不上选项时视为自填（保留原文，不按逗号硬拆）", () => {
    const multi = ask({
      input: {
        questions: [
          question("MVP 包含哪些系统？（多选）", "范围", [
            "主线推图关卡",
            "收集（图鉴 + 获取）",
            "养成（升级 / 进化）",
          ], true),
          question("方案哪里不合意？（多选）", "意见", ["功能范围不对", "跳过原型"], true),
        ],
      },
      result:
        'Your questions have been answered: "MVP 包含哪些系统？（多选）"="主线推图关卡, 收集（图鉴 + 获取）, 养成（升级 / 进化）", ' +
        '"方案哪里不合意？（多选）"="名字中国风，画面走西幻，先这么定"' +
        OLD_SUFFIX,
    });
    const card = questionCardModel(multi);
    expect(card?.items[0]?.picks).toEqual([
      { text: "主线推图关卡", custom: false },
      { text: "收集（图鉴 + 获取）", custom: false },
      { text: "养成（升级 / 进化）", custom: false },
    ]);
    expect(card?.items[1]?.picks).toEqual([
      { text: "名字中国风，画面走西幻，先这么定", custom: true },
    ]);
  });

  it("选项标签自身的空白差异不影响匹配（转录里带 \\r 的语料）", () => {
    const label = "收集\r\r（图鉴\r\r+获取\r\r）";
    const card = questionCardModel(
      ask({
        input: {
          questions: [question("第一版必须包含哪些？", "范围", [label, "主线推图关卡"], true)],
        },
        result: `Your questions have been answered: "第一版必须包含哪些？"="主线推图关卡, ${label}"${OLD_SUFFIX}`,
      }),
    );
    expect(card?.items[0]?.picks).toEqual([
      { text: "主线推图关卡", custom: false },
      { text: label, custom: false },
    ]);
  });

  it("单选自填标 custom；跳过与规则拦截各自成态", () => {
    const custom = questionCardModel(
      ask({
        input: { questions: [threeQuestions[0]] },
        result: 'Your questions have been answered: "「模式」存在哪一层？"="我还没想好"' + OLD_SUFFIX,
      }),
    );
    expect(custom?.items[0]?.picks).toEqual([{ text: "我还没想好", custom: true }]);

    const skipped = questionCardModel(
      ask({
        result:
          "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
        isError: true,
      }),
    );
    expect(skipped).toMatchObject({ state: "skipped", skipKind: "user" });
    expect(skipped?.items).toHaveLength(3);
    expect(skipped?.items.every((item) => item.picks.length === 0)).toBe(true);

    const blocked = questionCardModel(
      ask({ result: "Permission for this tool use was denied.\n\n命中用户规则", isError: true }),
    );
    expect(blocked).toMatchObject({ state: "skipped", skipKind: "policy" });
  });

  it("等待回答：只出问题，不出答案", () => {
    const card = questionCardModel(ask({ result: undefined, isPending: true }));
    expect(card?.state).toBe("pending");
    expect(card?.items.map((item) => item.question)).toEqual(threeQuestions.map((q) => q.question));
    expect(card?.items.every((item) => item.picks.length === 0)).toBe(true);
  });

  it("认不出就退回普通工具行：报错、截断、形状不对、别的工具", () => {
    expect(
      questionCardModel(
        ask({ isError: true, result: "<tool_use_error>InputValidationError: too_big</tool_use_error>" }),
      ),
    ).toBeNull();
    expect(questionCardModel(ask({ truncated: { kind: "tool_result", originalBytes: 999 } }))).toBeNull();
    expect(questionCardModel(ask({ input: {} }))).toBeNull();
    expect(questionCardModel(ask({ input: { questions: [{ header: "缺题面" }] } }))).toBeNull();
    expect(questionCardModel(ask({ result: "some unrelated output" }))).toBeNull();
    expect(questionCardModel(ask({ name: "Read", input: { file_path: "a.ts" } }))).toBeNull();
  });

  it("isQuestionCardBlock 只对可渲染成卡的提问块成立", () => {
    expect(isQuestionCardBlock(ask())).toBe(true);
    expect(isQuestionCardBlock(ask({ result: undefined, isPending: true }))).toBe(true);
    expect(isQuestionCardBlock(ask({ isError: true, result: "InputValidationError" }))).toBe(false);
    expect(isQuestionCardBlock({ type: "text", text: "hi" })).toBe(false);
  });
});
