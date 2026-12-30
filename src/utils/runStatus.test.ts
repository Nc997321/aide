import { describe, expect, it } from "vitest";
import { runStatusOnExit } from "./runStatus";

describe("runStatusOnExit", () => {
  it("正常退出或被停止都是 stopped，只有非零退出才是 crashed", () => {
    expect(runStatusOnExit(true, false)).toBe("stopped");
    expect(runStatusOnExit(false, true)).toBe("stopped");
    expect(runStatusOnExit(false, false)).toBe("crashed");
  });
});
