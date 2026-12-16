import { describe, it, expect } from "vitest";
import {
  createGroup,
  createTab,
  createMediumTab,
  listGroups,
  moveTabToGroup,
  splitTabOut,
  splitGroup,
} from "./tree";

function grouped() {
  const a = createTab("a");
  const b = createTab("b");
  const term = createMediumTab("terminal", { title: "终端" });
  const g1 = createGroup([a, b, term]);
  return { a, b, term, root: g1 as any };
}

describe("中标签跨组移动（moveTabToGroup）", () => {
  it("落自己的组只激活、不移动", () => {
    const { root, a, term } = grouped();
    const res = moveTabToGroup(root, term.id, root.id)!;
    expect(res.focusGroupId).toBe(root.id);
    expect(res.root).toBe(root);
    expect(root.tabs.map((t: any) => t.id)).toEqual([a.id, root.tabs[1].id, term.id]);
    expect(root.activeTabId).toBe(term.id);
  });

  it("移到另一组：源组清空后整组消失并合并，目标组激活被移标签", () => {
    const term = createMediumTab("terminal", { title: "终端" });
    const a = createTab("a");
    const source = createGroup([term]);
    const res0 = splitGroup(source, source.id, "horizontal", false)!;
    res0.newGroup.tabs.push(a);
    res0.newGroup.activeTabId = a.id;
    const res = moveTabToGroup(res0.root, term.id, res0.newGroup.id)!;
    const groups = listGroups(res.root);
    expect(groups).toHaveLength(1);
    expect(res.focusGroupId).toBe(res0.newGroup.id);
    expect(groups[0].tabs.some((t) => t.id === term.id)).toBe(true);
    expect(groups[0].activeTabId).toBe(term.id);
    expect(groups[0].tabs.some((t) => t.sessionId === "a")).toBe(true);
  });
});

describe("拖到边缘拆出新组（splitTabOut）", () => {
  it("单组多标签：拆出第二组并聚焦新组", () => {
    const { root, term } = grouped();
    const res = splitTabOut(root, term.id, "right")!;
    const groups = listGroups(res.root);
    expect(groups).toHaveLength(2);
    expect(groups[1].tabs.map((t) => t.id)).toEqual([term.id]);
    expect(res.focusGroupId).toBe(groups[1].id);
  });

  it("拖到左侧：新组在视觉顺序第一个", () => {
    const { root, term } = grouped();
    const res = splitTabOut(root, term.id, "left")!;
    const groups = listGroups(res.root);
    expect(groups[0].tabs.map((t) => t.id)).toEqual([term.id]);
  });

  it("组里只剩这一张标签：不拆（分屏没有意义），只激活", () => {
    const only = createMediumTab("page", { title: "新页面" });
    const root = createGroup([only]);
    const res = splitTabOut(root, only.id, "right")!;
    expect(listGroups(res.root)).toHaveLength(1);
    expect(res.focusGroupId).toBe(root.id);
  });
});
