import { describe, it, expect } from "vitest";
import {
  MONO_FONT_STACK,
  UI_FONT_STACK,
  resolveFontFamily,
  resolveScopedFontFamily,
} from "./fonts";

describe("resolveFontFamily", () => {
  it("未设置 → 系统 UI 默认栈", () => {
    expect(resolveFontFamily(undefined)).toBe(UI_FONT_STACK);
    expect(resolveFontFamily(null)).toBe(UI_FONT_STACK);
  });
  it("存量旧默认字面量（等宽）→ 迁移到系统 UI 栈", () => {
    expect(resolveFontFamily("'Cascadia Code', 'Fira Code', 'Consolas', monospace")).toBe(UI_FONT_STACK);
  });
  it("上一代默认字面量（JetBrains+CJK，Persist-the-upgrade 已落盘）→ 迁移到系统 UI 栈", () => {
    expect(
      resolveFontFamily(
        "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Consolas', 'PingFang SC', 'Microsoft YaHei', monospace",
      ),
    ).toBe(UI_FONT_STACK);
  });
  it("上一代界面默认（随包等宽栈，已落盘）→ 迁移到系统 UI 栈", () => {
    expect(resolveFontFamily(MONO_FONT_STACK)).toBe(UI_FONT_STACK);
  });
  it("旧的「系统默认」选项 system-ui → 迁移到系统 UI 栈", () => {
    expect(resolveFontFamily("system-ui")).toBe(UI_FONT_STACK);
  });
  it("用户自定义 → 保留", () => {
    expect(resolveFontFamily("'Fira Code', monospace")).toBe("'Fira Code', monospace");
  });
  it("用户显式单选 JetBrains Mono（FontSelect 定形）→ 保留不迁移", () => {
    expect(
      resolveFontFamily("'JetBrains Mono', 'PingFang SC', 'Microsoft YaHei', monospace"),
    ).toBe("'JetBrains Mono', 'PingFang SC', 'Microsoft YaHei', monospace");
  });
});

describe("默认栈形状", () => {
  it("等宽栈首位是随包的 Maple Mono NF CN（代码/路径用等宽）", () => {
    expect(MONO_FONT_STACK.startsWith("'Maple Mono NF CN', ")).toBe(true);
  });
  it("界面栈跟随系统 UI 字体（Win11 Segoe UI Variable + 微软雅黑 UI）", () => {
    expect(UI_FONT_STACK.startsWith("-apple-system, BlinkMacSystemFont, ")).toBe(true);
    expect(UI_FONT_STACK).toContain("'Segoe UI Variable Text'");
    expect(UI_FONT_STACK).toContain("'Microsoft YaHei UI'");
    expect(UI_FONT_STACK.endsWith("sans-serif")).toBe(true);
  });
  it("等宽栈保留 CJK 回退尾（Windows 中文不落宋体）", () => {
    expect(MONO_FONT_STACK.endsWith("'PingFang SC', 'Microsoft YaHei', monospace")).toBe(true);
  });
});

describe("resolveScopedFontFamily（编辑器/终端字体）", () => {
  const uiFont = "'Sarasa Mono SC', 'PingFang SC', 'Microsoft YaHei', monospace";
  it("新字段未设置（空）→ 回退界面字体", () => {
    expect(resolveScopedFontFamily(undefined, uiFont)).toBe(uiFont);
    expect(resolveScopedFontFamily(null, uiFont)).toBe(uiFont);
    expect(resolveScopedFontFamily("", uiFont)).toBe(uiFont);
  });
  it("界面字体也空 → 默认栈兜底", () => {
    expect(resolveScopedFontFamily(undefined, "")).toBe(MONO_FONT_STACK);
  });
  it("界面使用系统字体时，未配置的编辑器和终端保留等宽默认栈", () => {
    expect(resolveScopedFontFamily(undefined, "system-ui")).toBe(MONO_FONT_STACK);
    expect(resolveScopedFontFamily(undefined, UI_FONT_STACK)).toBe(MONO_FONT_STACK);
  });
  it("新字段已设置 → 用新字段", () => {
    const v = "'Consolas', 'PingFang SC', 'Microsoft YaHei', monospace";
    expect(resolveScopedFontFamily(v, uiFont)).toBe(v);
  });
  it("新字段是旧默认字面量 → 迁移到新默认", () => {
    expect(resolveScopedFontFamily("'Cascadia Code', 'Fira Code', 'Consolas', monospace", uiFont)).toBe(MONO_FONT_STACK);
  });
});
