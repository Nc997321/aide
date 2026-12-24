import { describe, it, expect } from "vitest";
import { readRangeLabel } from "./readRange";

describe("readRangeLabel", () => {
  it("offset+limit ⇒ 闭区间文案", () => {
    expect(readRangeLabel({ file_path: "a.rs", offset: 140, limit: 7 })).toBe("140–146 行 · 7 行");
  });

  it("仅 offset ⇒ 起点文案", () => {
    expect(readRangeLabel({ offset: 140 })).toBe("自 140 行");
  });

  it("仅 limit ⇒ 前缀行数文案", () => {
    expect(readRangeLabel({ limit: 40 })).toBe("前 40 行");
  });

  it("无 offset/limit ⇒ null", () => {
    expect(readRangeLabel({ file_path: "a.rs" })).toBeNull();
  });

  it("非数字 offset/limit ⇒ null", () => {
    expect(readRangeLabel({ offset: "1", limit: null })).toBeNull();
  });
});
