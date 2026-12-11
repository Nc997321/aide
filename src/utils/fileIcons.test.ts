import { describe, it, expect } from "vitest";
import { getFileIcon, DEFAULT_ICON, FILE_ICONS, MARKDOWN_ICON, HTML_ICON } from "./fileIcons";

const strokeCount = (name: string) => getFileIcon(name).glyph.strokes.length;

describe("getFileIcon", () => {
  it("语言文件是裸字形（无底板），字母统一放大 1.25", () => {
    expect(strokeCount("Main.java")).toBe(1);
    expect(strokeCount("lib.rs")).toBe(2);
    expect(getFileIcon("App.tsx")).toEqual(getFileIcon("a.ts"));
    expect(getFileIcon("a.ts").glyph.scale).toBe(1.25);
    expect(getFileIcon("a.ts").glyph.filled).toBeUndefined();
  });

  it("语言色相拆开：TS 宝蓝 / Go 青 / C++ 靛紫 / Python 天蓝", () => {
    expect(getFileIcon("a.ts").color).toBe("var(--aide-icon-blue)");
    expect(getFileIcon("a.go").color).toBe("var(--aide-icon-cyan)");
    expect(getFileIcon("a.cpp").color).toBe("var(--aide-icon-indigo)");
    expect(getFileIcon("a.py").color).toBe("var(--aide-info)");
  });

  it("几何符号：Vue / CSS / SQL 用符号，插画型语言退回字母", () => {
    expect(getFileIcon("App.vue").glyph.filled).toBe(true);
    expect(strokeCount("style.css")).toBe(1);
    expect(strokeCount("schema.sql")).toBe(3);
    expect(strokeCount("main.py")).toBe(2); // 双蛇画不了 → 字母 PY
  });

  it("配置 / 资源也是描边字形，不再有实心剪影", () => {
    expect(strokeCount("package.json")).toBe(2);
    expect(strokeCount("pnpm-lock.yaml")).toBe(1);
    expect(strokeCount("logo.png")).toBe(3);
    expect(strokeCount("run.sh")).toBe(1);
    for (const def of Object.values(FILE_ICONS)) {
      expect(def.glyph.strokes.length).toBeGreaterThan(0);
    }
  });

  it("Agent 文件有专属图标：指令 / 技能 / 规则，且不是普通 Markdown", () => {
    expect(getFileIcon("CLAUDE.md")).toBe(getFileIcon("AGENTS.md"));
    expect(getFileIcon("CLAUDE.md")).not.toBe(MARKDOWN_ICON);
    expect(getFileIcon("CLAUDE.md").color).toBe("var(--aide-agent-accent)");
    expect(getFileIcon("skills/foo/SKILL.md")).toBe(getFileIcon("SKILL.md"));
    expect(getFileIcon("SKILL.md").glyph.strokes.length).toBe(2);
    expect(getFileIcon(".cursorrules").glyph.strokes.length).toBe(2);
    expect(getFileIcon(".cursorrules")).not.toBe(DEFAULT_ICON);
  });

  it("Markdown / HTML 与知识库共用同一份定义", () => {
    expect(getFileIcon("README.MD")).toBe(MARKDOWN_ICON);
    expect(getFileIcon("index.html")).toBe(HTML_ICON);
  });

  it("放大后的字母（含笔宽）仍落在 16 格画布内", () => {
    for (const def of Object.values(FILE_ICONS)) {
      const g = def.glyph;
      if (g.filled || (g.scale ?? 1) === 1) continue; // 只看放大过的字母
      const scale = g.scale;
      const half = (g.width * scale) / 2;
      for (const s of g.strokes) {
        const left = 8 + (s.dx - 8) * scale - half;
        const right = 8 + (s.dx + 4 - 8) * scale + half;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(16);
      }
    }
  });

  it("接受完整路径（两种分隔符）", () => {
    expect(getFileIcon("src/main/Foo.java")).toBe(FILE_ICONS.java);
    expect(getFileIcon("C:\\proj\\src\\x.ts")).toBe(FILE_ICONS.ts);
  });

  it("按文件名识别优先于扩展名", () => {
    expect(getFileIcon("Dockerfile").glyph).toBeDefined();
    expect(getFileIcon("pom.xml")).not.toBe(FILE_ICONS.xml);
    expect(getFileIcon("Cargo.lock")).toBe(FILE_ICONS.lock);
  });

  it("无扩展名 / 未知扩展名回落默认图标", () => {
    expect(getFileIcon("LICENSE")).toBe(DEFAULT_ICON);
    expect(getFileIcon("a.unknownext")).toBe(DEFAULT_ICON);
  });
});
