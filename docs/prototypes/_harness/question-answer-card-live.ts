/**
 * 截图用活体夹具（一次性验证，不入产品路径）：把**真实的** QuestionAnswerCard 挂进
 * 浏览器，用真实主题 token 渲染四种状态，核对组件自己的 scoped 样式与原型一致。
 *
 *   npx vite --port 5199 → http://localhost:5199/docs/prototypes/_harness/question-answer-card-live.html
 */
import { createApp, h } from "vue";
import "../../../src/styles/global.css";
import { applyTheme } from "../../../src/themes/apply";
import { warmDark } from "../../../src/themes/warm-dark";
import QuestionAnswerCard from "../../../src/components/QuestionAnswerCard.vue";
import type { ToolCallBlock } from "../../../src/types/chat";

applyTheme(warmDark);

const suffix = ". You can now continue with these answers in mind.";

const answered: ToolCallBlock = {
  type: "tool_call",
  id: "a1",
  name: "AskUserQuestion",
  input: {
    questions: [
      { question: "「模式」存在哪一层？", header: "模式", options: [{ label: "会话级持久化（推荐）" }, { label: "进程级" }] },
      { question: "「本会话总是允许」按什么粒度放行？", header: "粒度", options: [{ label: "工具 + 参数签名（推荐）" }] },
      { question: "这轮实现交付到哪一层？", header: "交付", options: [{ label: "后端 + SDK + UI（推荐）" }] },
    ],
  },
  result:
    'Your questions have been answered: "「模式」存在哪一层？"="会话级持久化（推荐）", ' +
    '"「本会话总是允许」按什么粒度放行？"="工具 + 参数签名（推荐）", ' +
    '"这轮实现交付到哪一层？"="后端 + SDK + UI（推荐）"' +
    suffix,
  isPending: false,
};

const multiAndCustom: ToolCallBlock = {
  type: "tool_call",
  id: "a2",
  name: "AskUserQuestion",
  input: {
    questions: [
      {
        question: "第一版（MVP）必须包含哪些系统？（多选）",
        header: "范围",
        multiSelect: true,
        options: [{ label: "主线推图关卡" }, { label: "收集（图鉴 + 获取）" }, { label: "养成（升级 / 进化）" }],
      },
      { question: "美术风格以哪个为准？", header: "风格", options: [{ label: "国潮厚涂" }, { label: "西幻" }] },
    ],
  },
  result:
    'Your questions have been answered: "第一版（MVP）必须包含哪些系统？（多选）"="主线推图关卡, 收集（图鉴 + 获取）, 养成（升级 / 进化）", ' +
    '"美术风格以哪个为准？"="名字中国风，画面走西幻，先这么定"' +
    suffix,
  isPending: false,
};

const skipped: ToolCallBlock = {
  type: "tool_call",
  id: "a3",
  name: "AskUserQuestion",
  input: {
    questions: [
      { question: "上线前要不要先接预发布环境？", header: "部署", options: [{ label: "要" }, { label: "不要" }] },
    ],
  },
  result: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
  isError: true,
  isPending: false,
};

const pending: ToolCallBlock = {
  type: "tool_call",
  id: "a4",
  name: "AskUserQuestion",
  input: {
    questions: [
      { question: "要不要把旧的缓存路径一并删掉？", header: "方案", options: [{ label: "删" }] },
      { question: "先出原型还是直接改正式代码？", header: "节奏", options: [{ label: "先出原型" }] },
    ],
  },
  isPending: true,
};

const rows: Array<[string, ToolCallBlock]> = [
  ["已回答（3 题，与原型同款）", answered],
  ["多选 + 自填", multiAndCustom],
  ["跳过", skipped],
  ["正在等你回答", pending],
];

const app = createApp({
  render: () =>
    h("div", { class: "wrap" }, [
      h("h1", "问答卡 · 真实组件（QuestionAnswerCard.vue）"),
      ...rows.map(([label, block]) =>
        h("section", [h("h2", label), h(QuestionAnswerCard, { block })]),
      ),
    ]),
});

const style = document.createElement("style");
style.textContent = `
  html, body { height: auto; overflow: auto; }
  body { background: var(--aide-bg-deep); padding: 24px 28px 64px; }
  .wrap { max-width: 720px; }
  h1 { font-size: 16px; font-weight: 600; }
  section { margin-top: 22px; }
  section h2 { font-size: 12px; font-weight: 600; color: var(--aide-text-secondary); margin-bottom: 9px; }
`;
document.head.appendChild(style);

app.mount("#app");
