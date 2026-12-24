import { describe, expect, it } from "vitest";
import { automationRunLabel, shortTime } from "./useAutomation";

describe("automationRunLabel", () => {
  it("与 Rust 档案 name 同口径：任务名 · MM-DD HH:MM", () => {
    expect(automationRunLabel("每日英语训练", "2026-12-24T10:30:00")).toBe(
      "每日英语训练 · 12-24 10:30",
    );
    expect(shortTime("2026-12-24T10:30:00")).toBe("12-24 10:30");
  });
});
