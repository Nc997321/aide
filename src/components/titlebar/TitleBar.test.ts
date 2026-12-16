// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { shallowMount } from "@vue/test-utils";

// AppLogo 顶层 `import iconUrl from "/icon.png"`（public 资源）在 vitest 下解析成
// file:///icon.png 触发 fs 报错——mock 掉整个模块，跳过其副作用加载。
vi.mock("../AppLogo.vue", () => ({
  default: { name: "AppLogo", template: '<div class="app-logo-stub"/>' },
}));

import TitleBar from "./TitleBar.vue";

// v-tooltip 在 main.ts 全局注册；单测里给空 stub 指令避免「Failed to resolve」。
const tooltipStub = { mounted() {}, updated() {} };

describe("TitleBar", () => {
  it("项目任务入口已移到输入框 ＋ 菜单：标题栏不再有运行配置/运行按钮", () => {
    const w = shallowMount(TitleBar, {
      global: { directives: { tooltip: tooltipStub } },
    });
    expect(w.find(".titlebar-open-folder-btn").exists()).toBe(false);
    expect(w.find(".run-group").exists()).toBe(false);
    expect(w.find(".titlebar-run-btn").exists()).toBe(false);
    w.unmount();
  });
});
