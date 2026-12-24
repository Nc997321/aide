import { describe, expect, it } from "vitest";
import { pickAnswer } from "./answerSlot";

describe("pickAnswer — 作答槽一次一张卡", () => {
  it("什么都没有", () => {
    expect(pickAnswer({ permission: false, permissionCount: 0 })).toEqual({ kind: null, total: 0 });
  });

  it("权限与子会话等待同时在：只出权限卡，总数算上子会话", () => {
    expect(pickAnswer({ permission: true, permissionCount: 2, subsessionWaiting: 1 })).toEqual({ kind: "permission", total: 3 });
  });

  it("权限清空后子会话等待顶上来", () => {
    expect(pickAnswer({ permission: false, permissionCount: 0, subsessionWaiting: 1 })).toEqual({ kind: "subsession", total: 1 });
  });

  it("子会话等批准：排在本会话权限之后，每个算一条", () => {
    expect(pickAnswer({ permission: true, permissionCount: 1, subsessionWaiting: 2 })).toEqual({ kind: "permission", total: 3 });
    expect(pickAnswer({ permission: false, permissionCount: 0, subsessionWaiting: 2 })).toEqual({ kind: "subsession", total: 2 });
  });

  it("有显示中的权限但计数缺失时至少算 1", () => {
    expect(pickAnswer({ permission: true, permissionCount: 0 })).toEqual({ kind: "permission", total: 1 });
  });
});
