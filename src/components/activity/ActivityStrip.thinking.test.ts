// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";

import ActivityStrip from "./ActivityStrip.vue";

const base = { compaction: null, thinking: true, elapsedSeconds: 5, tip: null, chips: [] };
const bgChip = { tab: "bg", label: "后台", tone: "run", running: 1, open: false, title: "" };

function mountStrip(props: Record<string, unknown>) {
  return mount(ActivityStrip, { props: { ...base, ...props }, global: { directives: { tooltip: () => {} } } });
}

describe("ActivityStrip · 思考字样", () => {
  it("在想：状态词与计时在活动带里，中断也在", () => {
    const w = mountStrip({ label: "琢磨中" });
    expect(w.find(".astrip-thinking").exists()).toBe(true);
    expect(w.text()).toContain("琢磨中");
    expect(w.html()).toMatch(/interrupt|中断/i);
  });

  it("有后台 chip 时同一行：思考在左，chip 带分隔线", () => {
    const w = mountStrip({ chips: [bgChip] as never });
    expect(w.find(".astrip-thinking").exists()).toBe(true);
    expect(w.find(".astrip-chips").classes()).not.toContain("astrip-chips--alone");
  });

  it("没在想、只有 chip：chip 靠左、不带分隔线", () => {
    const w = mountStrip({ thinking: false, chips: [bgChip] as never });
    expect(w.find(".astrip-thinking").exists()).toBe(false);
    expect(w.find(".astrip-chips").classes()).toContain("astrip-chips--alone");
  });
});
