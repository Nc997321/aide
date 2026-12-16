// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import PaneTabBar from "./PaneTabBar.vue";
import { __resetPaneLayoutForTest, usePaneLayout } from "../../composables/usePaneLayout";
import { useSessionWorkspaces } from "../../composables/useSessionWorkspaces";
import { useSessionNames } from "../../composables/useSessionNames";
import { listGroups } from "../../composables/paneLayout/tree";

function mountBar() {
  const group = listGroups(usePaneLayout().layout.root)[0];
  return mount(PaneTabBar, {
    props: { group, focused: true },
    global: { directives: { tooltip: () => {} }, stubs: { AStatusDot: true } },
  });
}

beforeEach(() => {
  __resetPaneLayoutForTest();
  useSessionWorkspaces().clearAll();
  for (const k of Object.keys(useSessionNames().names)) useSessionNames().removeName(k);
});

describe("PaneTabBar 标签标题与归属", () => {
  it("同名中标签（终端/页面/应用）多开自动加 2 序号", () => {
    const pl = usePaneLayout();
    pl.addMediumTab("terminal", { title: "终端" });
    pl.addMediumTab("terminal", { title: "终端" });
    pl.addMediumTab("app", { title: "发布看板", appId: "board" });
    pl.addMediumTab("app", { title: "发布看板", appId: "board" });
    const w = mountBar();
    const labels = w.findAll(".pane-tab__label").map((n) => n.text());
    expect(labels).toEqual(["终端", "终端 2", "发布看板", "发布看板 2"]);
  });

  it("单工作区不加工作区后缀；多工作区时会话标签稳定显示各自工作区名", () => {
    const pl = usePaneLayout();
    useSessionNames().setName("s-a", "修复登录超时");
    useSessionNames().setName("s-b", "资料库导入脚本");
    useSessionWorkspaces().setWorkspace("s-a", { wsKey: "k-a", wsPath: "C:/aide" });
    useSessionWorkspaces().setWorkspace("s-b", { wsKey: "k-b", wsPath: "C:/knowledge-server" });

    pl.openSessionInNewTab("s-a");
    const w1 = mountBar();
    expect(w1.findAll(".pane-tab__ws")).toHaveLength(0);
    expect(w1.find(".pane-ws-chip").text()).toContain("aide");
    w1.unmount();

    pl.openSessionInNewTab("s-b");
    const w2 = mountBar();
    expect(w2.findAll(".pane-tab__label").map((n) => n.text())).toEqual(["修复登录超时", "资料库导入脚本"]);
    expect(w2.findAll(".pane-tab__ws").map((n) => n.text())).toEqual(["· aide", "· knowledge-server"]);
    // 后缀不随焦点变：切去激活 s-a（非末尾标签）后缀仍各归各的
    pl.setActiveTab(listGroups(pl.layout.root)[0].id, listGroups(pl.layout.root)[0].tabs[0].id);
    expect(w2.findAll(".pane-tab__ws").map((n) => n.text())).toEqual(["· aide", "· knowledge-server"]);
    w2.unmount();
  });
});
