/**
 * 会话导出（用户可读级别）：把历史消息转成一份干净的 Markdown 文档。
 *
 * 取舍（用户 2026-12-29 定）：
 * - 只带用户 / 助手的正文，代码围栏原样保留；思考、工具调用与结果不带（噪音）。
 * - 图片不内嵌 base64：Aide 的 Markdown 渲染白名单不放行 `data:`（会被降级成
 *   alt 文本），GitHub / VS Code 预览同样普遍不放，所以统一用 `[图片]` 占位。
 * - 过滤后没有文字/图片的消息（如纯工具调用的助手回合）整条跳过，不留空标题。
 */
import type { ChatMessageItem } from "@aide/sdk/types";

export interface SessionExportMeta {
  name: string;
  /** 会话所属工作区路径（已知时附在文件头） */
  workspacePath?: string;
  /** 缺省 = 现在（测试可注入固定时间） */
  exportedAt?: Date;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLocalTime(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 建议文件名：会话名清掉各平台文件名非法字符 + `.md`；名字全被清空时回落「会话.md」。 */
export function exportFileName(name: string): string {
  const safe = name
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "");
  return `${safe || "会话"}.md`;
}

/** 一条消息的正文：只取 text 与 image（占位），其余块（thinking / tool_call）忽略。 */
function messageBody(message: ChatMessageItem): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === "text") {
      const text = block.text.trim();
      if (text) parts.push(text);
    } else if (block.type === "image") {
      parts.push("[图片]");
    }
  }
  return parts.join("\n\n");
}

export function formatSessionMarkdown(
  messages: readonly ChatMessageItem[],
  meta: SessionExportMeta,
): string {
  const out: string[] = [`# ${meta.name.trim() || "会话"}`, ""];
  const info = [`导出时间：${formatLocalTime(meta.exportedAt ?? new Date())}`];
  if (meta.workspacePath?.trim()) info.push(`工作区：${meta.workspacePath.trim()}`);
  out.push(...info.map((line) => `> ${line}`), "");

  for (const message of messages) {
    const body = messageBody(message);
    if (!body) continue;
    out.push(message.role === "user" ? "## 用户" : "## 助手", "", body, "");
  }
  return out.join("\n").trimEnd() + "\n";
}
