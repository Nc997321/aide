// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { ToolCallBlock } from "@/types/chat";
import QuestionAnswerCard from "./QuestionAnswerCard.vue";

const questions = [
  {
    question: "「模式」存在哪一层？",
    header: "模式",
    options: [{ label: "会话级持久化（推荐）" }, { label: "进程级" }],
  },
  {
    question: "第一版（MVP）必须包含哪些系统？（多选）",
    header: "范围",
    multiSelect: true,
    options: [{ label: "主线推图关卡" }, { label: "收集（图鉴 + 获取）" }],
  },
  {
    question: "美术风格以哪个为准？",
    header: "风格",
    options: [{ label: "国潮厚涂" }, { label: "西幻" }],
  },
];

function block(over: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    type: "tool_call",
    id: "ask-1",
    name: "AskUserQuestion",
    input: { questions },
    result:
      'Your questions have been answered: "「模式」存在哪一层？"="会话级持久化（推荐）", ' +
      '"第一版（MVP）必须包含哪些系统？（多选）"="主线推图关卡, 收集（图鉴 + 获取）", ' +
      '"美术风格以哪个为准？"="名字中国风，画面走西幻"' +
      ". You can now continue with these answers in mind.",
    isPending: false,
    ...over,
  };
}

const mountCard = (over: Partial<ToolCallBlock> = {}) =>
  mount(QuestionAnswerCard, { props: { block: block(over) } });

describe("QuestionAnswerCard — 问答卡", () => {
  it("已回答：每个问题加粗展示、答案成签，永不折叠", () => {
    const w = mountCard();
    expect(w.get(".qa-head").text()).toContain("你的回答");
    expect(w.get(".qa-count").text()).toBe("3 个问题");
    const items = w.findAll(".qa-item");
    expect(items).toHaveLength(3);
    expect(items[0]?.get(".qa-chip").text()).toBe("模式");
    expect(items[0]?.get(".qa-qtext").text()).toBe("「模式」存在哪一层？");
    expect(items[0]?.get(".qa-pick").text()).toBe("会话级持久化（推荐）");
    // 永不折叠：卡片里没有任何折叠控件或原样英文返回
    expect(w.find("button").exists()).toBe(false);
    expect(w.find("details").exists()).toBe(false);
    expect(w.text()).not.toContain("Your questions have been answered");
  });

  it("多选并排多个答案签；自填回答带「自填」标记", () => {
    const w = mountCard();
    const items = w.findAll(".qa-item");
    const multiPicks = items[1]!.findAll(".qa-pick");
    expect(multiPicks.map((p) => p.text())).toEqual(["主线推图关卡", "收集（图鉴 + 获取）"]);
    expect(items[1]!.find(".written").exists()).toBe(false);

    const customPick = items[2]!.find(".qa-pick");
    expect(customPick.text()).toContain("名字中国风，画面走西幻");
    expect(customPick.get(".written").text()).toBe("自填");
  });

  it("跳过：安静成态，每题一枚虚线签，不摆成报错", () => {
    const w = mountCard({
      isError: true,
      result: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    });
    expect(w.get(".qa").classes()).toContain("qa--skipped");
    expect(w.findAll(".qa-item")).toHaveLength(3);
    expect(w.findAll(".qa-pick--muted")).toHaveLength(3);
    expect(w.findAll(".qa-pick--muted")[0]?.text()).toBe("未回答（跳过了）");
    expect(w.find(".qa-check").exists()).toBe(false);
  });

  it("规则拦截与跳过措辞不同", () => {
    const w = mountCard({ isError: true, result: "Permission for this tool use was denied." });
    expect(w.get(".qa-pick--muted").text()).toBe("未回答（被规则拦截）");
  });

  it("等待回答：只显示问题和等待状态", () => {
    const w = mountCard({ result: undefined, isPending: true });
    expect(w.get(".qa-head").text()).toContain("Aide 问了你");
    expect(w.get(".qa-wait").text()).toBe("在等你回答");
    expect(w.findAll(".qa-qtext")).toHaveLength(3);
    expect(w.find(".qa-pick").exists()).toBe(false);
  });

  it("记录里缺某题答案时如实标未回答，不编造", () => {
    const w = mountCard({
      input: { questions: questions.slice(0, 2) },
      result:
        'Your questions have been answered: "「模式」存在哪一层？"="会话级持久化（推荐）"' +
        ". You can now continue with these answers in mind.",
    });
    const items = w.findAll(".qa-item");
    expect(items[0]?.find(".qa-check").exists()).toBe(true);
    expect(items[1]?.get(".qa-pick--muted").text()).toBe("未回答");
  });
});
