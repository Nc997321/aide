// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import NarrowDock from "./NarrowDock.vue";
import { __resetNarrowTabsForTest, useNarrowTabs } from "../../composables/useNarrowTabs";
import { useContextMenu } from "../../composables/useContextMenu";

function mountDock() {
  return mount(NarrowDock, { global: { stubs: { NarrowTabContent: true } } });
}

beforeEach(() => {
  __resetNarrowTabsForTest();
  useContextMenu().hide();
});

describe("NarrowDock 窄标签右键菜单", () => {
  it("右键窄标签阻止浏览器默认菜单并弹出 Aide 菜单（关闭 / 关闭其他 / 关闭全部）", async () => {
    const n = useNarrowTabs();
    n.openNarrow("files", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    n.openNarrow("git", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    const w = mountDock();
    const tabs = w.findAll(".narrow-tab");
    expect(tabs).toHaveLength(2);

    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 });
    tabs[1].element.dispatchEvent(ev);
    await w.vm.$nextTick();
    expect(ev.defaultPrevented).toBe(true);

    const menu = useContextMenu();
    expect(menu.visible.value).toBe(true);
    expect(menu.items.value.map((i) => i.label)).toEqual(["关闭", "关闭其他", "", "关闭全部"]);
    expect(menu.items.value.find((i) => i.label === "关闭其他")?.disabled).toBe(false);

    menu.items.value[0].action?.();
    expect(n.tabs.value.map((t) => t.kind)).toEqual(["files"]);
  });

  it("只有一张窄标签时「关闭其他」置灰；「关闭全部」清空并收起整列", async () => {
    const n = useNarrowTabs();
    n.openNarrow("git", { type: "workspace", wsKey: "k-a", wsPath: "C:/aide", wsLabel: "aide" });
    const w = mountDock();
    await w.find(".narrow-tab").trigger("contextmenu");
    const items = useContextMenu().items.value;
    expect(items.find((i) => i.label === "关闭其他")?.disabled).toBe(true);
    items.find((i) => i.label === "关闭全部")?.action?.();
    expect(n.hasTabs.value).toBe(false);
    await w.vm.$nextTick();
    expect(w.find(".narrow-dock").exists()).toBe(false);
  });
});
