// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import ThinkingMark from "./ThinkingMark.vue";

describe("ThinkingMark", () => {
  it("流光段的 pathLength 必须原样落在 DOM 上（大写 L）", () => {
    // CSS 里 dasharray 18 82 是按归一化的 100 算的；属性名被改小写 → 归一化失效 → 光段长度全乱
    const w = mount(ThinkingMark);
    const flow = w.find("path.tm-flow");
    expect(flow.attributes("pathLength")).toBe("100");
  });

  it("尺寸跟 props.size 走；纯装饰，对读屏隐藏", () => {
    const w = mount(ThinkingMark, { props: { size: 14 } });
    expect(w.attributes("style")).toContain("width: 14px");
    expect(w.attributes("style")).toContain("height: 14px");
    expect(w.attributes("aria-hidden")).toBe("true");
  });
});
