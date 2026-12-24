// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { computed, ref } from "vue";
import { mount } from "@vue/test-utils";

const recent = vi.hoisted(() => ({ value: null as { wsKey: string; wsPath: string; label: string } | null }));
vi.mock("../../../composables/usePaneLayout", () => ({
  usePaneLayout: () => ({ recentWorkspace: computed(() => recent.value) }),
}));

import OpenCards from "./OpenCards.vue";

beforeEach(() => {
  recent.value = null;
});

describe("OpenCards 新会话页三张卡片", () => {
  it("有最近工作区：终端 / 页面 / 文件树三张，文件树写明最近工作区目标；没有变更卡片", () => {
    recent.value = { wsKey: "k", wsPath: "C:/aide", label: "aide" };
    const w = mount(OpenCards, { props: { mode: "project" } });
    const cards = w.findAll(".open-card");
    expect(cards.map((c) => c.attributes("data-kind"))).toEqual(["terminal", "page", "files"]);
    expect(cards[0].text()).toContain("用户目录");
    expect(cards[1].text()).toContain("当前标签组");
    expect(cards[2].text()).toContain("最近工作区 · aide");
    expect(cards.some((c) => c.text().includes("变更"))).toBe(false);
  });

  it("没有最近会话：不显示文件树卡片（只有终端 / 页面）", () => {
    const w = mount(OpenCards, { props: { mode: "project" } });
    expect(w.findAll(".open-card").map((c) => c.attributes("data-kind"))).toEqual(["terminal", "page"]);
  });

  it("纯聊天模式：即使有最近工作区也不显示文件树卡片", () => {
    recent.value = { wsKey: "k", wsPath: "C:/aide", label: "aide" };
    const w = mount(OpenCards, { props: { mode: "chat" } });
    expect(w.findAll(".open-card").map((c) => c.attributes("data-kind"))).toEqual(["terminal", "page"]);
  });

  it("日常模式：有最近工作区时显示文件树卡片（日常目录也是工作区）", () => {
    recent.value = { wsKey: "k", wsPath: "C:/aide", label: "aide" };
    const w = mount(OpenCards, { props: { mode: "daily" } });
    expect(w.findAll(".open-card").map((c) => c.attributes("data-kind"))).toEqual(["terminal", "page", "files"]);
  });

  it("点卡片 emit open", async () => {
    const w = mount(OpenCards, { props: { mode: "project" } });
    await w.find('[data-kind="terminal"]').trigger("click");
    expect(w.emitted("open")?.[0]).toEqual(["terminal"]);
    await w.find('[data-kind="page"]').trigger("click");
    expect(w.emitted("open")?.[1]).toEqual(["page"]);
  });
});
