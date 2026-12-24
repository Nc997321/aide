import { describe, it, expect, beforeEach } from "vitest";
import {
  isDailyKey,
  dailyWorkspaceBind,
  visibleWorkspaces,
  setDailyWorkspace,
  workspaceDisplayName,
  __resetDailyWorkspaceForTest,
} from "./dailyWorkspace";
import type { WorkspaceInfo } from "../types";

const ws = (key: string, name: string): WorkspaceInfo => ({ key, name, missing: false });

describe("dailyWorkspace", () => {
  beforeEach(() => __resetDailyWorkspaceForTest());

  it("日常归属未装载前，任何 key 都不是日常", () => {
    expect(isDailyKey("C--Users-heaven-.aide-workspace")).toBe(false);
    expect(isDailyKey(null)).toBe(false);
    expect(isDailyKey("")).toBe(false);
    expect(isDailyKey(undefined)).toBe(false);
  });

  it("只有日常那一个 key 判定为真", () => {
    setDailyWorkspace("C--cfg-workspace", "C:/cfg/workspace");
    expect(isDailyKey("C--cfg-workspace")).toBe(true);
    expect(isDailyKey("C--cfg-other")).toBe(false);
    expect(isDailyKey("")).toBe(false);
  });

  it("workspaceDisplayName：日常目录叫「日常」，其余取末段；未装载时也取末段", () => {
    expect(workspaceDisplayName("C:/cfg/workspace")).toBe("workspace");
    setDailyWorkspace("C--cfg-workspace", "C:/cfg/workspace");
    expect(workspaceDisplayName("C:/cfg/workspace")).toBe("日常");
    expect(workspaceDisplayName("C:\\code\\aide")).toBe("aide");
    expect(workspaceDisplayName("")).toBe("");
  });

  it("workspaceDisplayName：自动化任务目录叫「自动化」，不露 aut_xxx", () => {
    expect(workspaceDisplayName("C:\\Users\\<user>\\.aide\\automations\\aut_mxmr2abc")).toBe("自动化");
    expect(workspaceDisplayName("/home/u/.aide/automations/aut_mxmr2abc/")).toBe("自动化");
    // 只有任务目录这一个形态命中；普通项目路径不受影响
    expect(workspaceDisplayName("C:/code/aut_thing")).toBe("aut_thing");
    expect(workspaceDisplayName("C:/code/.aide/automations/notes")).toBe("notes");
  });

  it("dailyWorkspaceBind 给出会话归属绑定（空白 tab / hero 落点用）", () => {
    expect(dailyWorkspaceBind()).toBeNull();
    setDailyWorkspace("C--cfg-workspace", "C:/cfg/workspace");
    expect(dailyWorkspaceBind()).toEqual({
      wsKey: "C--cfg-workspace",
      wsPath: "C:/cfg/workspace",
    });
  });

  it("visibleWorkspaces 只剔除日常，其余顺序不动", () => {
    setDailyWorkspace("daily", "C:/cfg/workspace");
    const list = [ws("a", "A"), ws("daily", "D"), ws("b", "B")];
    expect(visibleWorkspaces(list).map((w) => w.key)).toEqual(["a", "b"]);
  });

  it("visibleWorkspaces 不原地改入参（调用方可能还在用原列表）", () => {
    setDailyWorkspace("daily", "C:/cfg/workspace");
    const list = [ws("a", "A"), ws("daily", "D")];
    visibleWorkspaces(list);
    expect(list.map((w) => w.key)).toEqual(["a", "daily"]);
  });
});
