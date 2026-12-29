import { describe, it, expect } from "vitest";
import type { ChatMessageItem } from "@aide/sdk/types";
import { exportFileName, formatSessionMarkdown } from "./sessionExport";

const at = new Date(2026, 11, 29, 17, 5, 0); // 本地时间 2026-12-29 17:05

function msg(role: string, blocks: ChatMessageItem["blocks"], timestamp = 0): ChatMessageItem {
  return { role, blocks, timestamp };
}

describe("会话导出 Markdown（用户可读级别）", () => {
  it("只导出用户/助手正文：思考与工具调用不带，纯工具回合不留空标题", () => {
    const md = formatSessionMarkdown(
      [
        msg("user", [{ type: "text", text: "帮我看看这个项目" }]),
        msg("claude", [
          { type: "thinking", text: "先读一下目录" },
          { type: "tool_call", id: "t1", name: "Bash", input: { command: "ls" }, result: "a\nb", isError: false },
        ]),
        msg("claude", [
          { type: "text", text: "项目结构如下：\n\n```\nsrc/\n```" },
        ]),
        msg("user", [{ type: "image", data: "AAAA", mediaType: "image/png" }]),
      ],
      { name: "排查构建失败", workspacePath: "C:\\proj\\aide", exportedAt: at },
    );

    expect(md).toBe(
      [
        "# 排查构建失败",
        "",
        "> 导出时间：2026-12-29 17:05",
        "> 工作区：C:\\proj\\aide",
        "",
        "## 用户",
        "",
        "帮我看看这个项目",
        "",
        "## 助手",
        "",
        "项目结构如下：",
        "",
        "```",
        "src/",
        "```",
        "",
        "## 用户",
        "",
        "[图片]",
        "",
      ].join("\n"),
    );
    expect(md).not.toContain("Bash");
    expect(md).not.toContain("先读一下目录");
    expect(md).not.toContain("base64");
  });

  it("正文里的多重空行原样保留（不压缩正文）", () => {
    const md = formatSessionMarkdown(
      [msg("claude", [{ type: "text", text: "第一段\n\n\n\n第二段" }])],
      { name: "s", exportedAt: at },
    );
    expect(md).toContain("第一段\n\n\n\n第二段");
  });

  it("没有工作区时文件头不写工作区行", () => {
    const md = formatSessionMarkdown([], { name: "空会话", exportedAt: at });
    expect(md).toBe("# 空会话\n\n> 导出时间：2026-12-29 17:05\n");
  });

  it("建议文件名清理非法字符，空名回落「会话.md」", () => {
    expect(exportFileName("修复/a:b?")).toBe("修复_a_b_.md");
    expect(exportFileName("   ")).toBe("会话.md");
    expect(exportFileName("...")).toBe("会话.md");
  });
});
