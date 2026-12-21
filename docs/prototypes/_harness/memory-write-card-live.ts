/**
 * 截图用活体夹具（一次性验证，不入产品路径）：把**真实的** MemoryWriteCard 挂进
 * 浏览器，用真实主题 token 渲染四种状态，核对组件自己的 scoped 样式。
 *
 *   npx vite --port 5199 → http://localhost:5199/docs/prototypes/_harness/memory-write-card-live.html
 */
import { createApp, h } from "vue";
import "../../../src/styles/global.css";
import { applyTheme } from "../../../src/themes/apply";
import { warmDark } from "../../../src/themes/warm-dark";
import MemoryWriteCard from "../../../src/components/MemoryWriteCard.vue";
import type { ToolCallBlock } from "../../../src/types/chat";

applyTheme(warmDark);

const MEM_DIR = "C:\\Users\\<user>\\.aide\\claude\\projects\\C--Users-heaven-IdeaProjects-aide\\memory";

const noteContent = [
  "---",
  "name: tauri-nested-struct-field-names",
  'description: "跨 Tauri IPC 的嵌套 struct 字段名不做大小写转换（只转命令参数名）——写歪即静默丢字段，实证 rewind_to↔rewindTo 双向失联"',
  "metadata:",
  "  node_type: memory",
  "  type: reference",
  "---",
  "",
  "2026-09-28 实证（做基线源时撞上、顺带定性）：**Tauri v2 只把命令的参数名按 camelCase ↔ snake_case 自动转换**，嵌套结构体字段名不动，所以 `ChangeRound.rewindTo` 与 Rust 的 `rewind_to` 双向失联（磁盘 7/7 轮 null、重载后历史轮「撤回到此处」不出现）。",
  "",
  "修法是显式 `rename_all=\"camelCase\"` + `alias` 读旧文件；同类点检=孤例。",
].join("\n");

const writeNew: ToolCallBlock = {
  type: "tool_call",
  id: "m1",
  name: "Write",
  input: { file_path: `${MEM_DIR}\\tauri-nested-struct-field-names.md`, content: noteContent },
  result: `File created successfully at: ${MEM_DIR}\\tauri-nested-struct-field-names.md`,
  isPending: false,
};

const indexEdit: ToolCallBlock = {
  type: "tool_call",
  id: "m2",
  name: "Edit",
  input: {
    file_path: `${MEM_DIR}\\MEMORY.md`,
    old_string: "- [跨 Tauri IPC 的嵌套字段名不做大小写转换](tauri-nested-struct-field-names.md) — 只转**命令参数名**；写歪即静默丢字段。实锤：双向失联（尚未修）",
    new_string: "- [跨 Tauri IPC 的嵌套字段名不做大小写转换](tauri-nested-struct-field-names.md) — 只转**命令参数名**；写歪即静默丢字段。实锤：双向失联 → **已修 `a79b3ada`**",
  },
  result: "updated",
  isPending: false,
};

const updateNote: ToolCallBlock = {
  type: "tool_call",
  id: "m3",
  name: "Edit",
  input: {
    file_path: `${MEM_DIR}\\aide-change-baseline-source.md`,
    old_string: "**未做/待办**：真机 30 秒确认（可选，非必须）；**既有 bug `rewind_to` 跨 IPC 静默失联未修**（见 [[tauri-nested-struct-field-names]]，修法是另一笔）。",
    new_string: "**未做/待办**：真机 30 秒确认（可选，非必须）。既有 bug `rewind_to` 跨 IPC 静默失联**已修**（`a79b3ada`，见 [[tauri-nested-struct-field-names]]），同类点检无第二处。",
  },
  result: "updated",
  isPending: false,
};

const pendingWrite: ToolCallBlock = {
  type: "tool_call",
  id: "m4",
  name: "Write",
  input: { file_path: `${MEM_DIR}\\quick-note.md`, content: "用户说以后回复尽量用中文，不要夹英文术语。" },
  isPending: true,
};

const rows: Array<[string, ToolCallBlock]> = [
  ["写入记忆（新记忆）", writeNew],
  ["更新记忆索引（MEMORY.md）", indexEdit],
  ["更新记忆（改前 / 改后）", updateNote],
  ["正在写入", pendingWrite],
];

const app = createApp({
  render: () =>
    h("div", { class: "wrap" }, [
      h("h1", "记忆卡 · 真实组件（MemoryWriteCard.vue）"),
      ...rows.map(([label, block]) =>
        h("section", [h("h2", label), h(MemoryWriteCard, { block })]),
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
