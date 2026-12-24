// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { AppInfo } from "@aide/sdk/types/apps";
import ComposerPlusMenu from "./ComposerPlusMenu.vue";
import { useApps } from "../../composables/useApps";

const tasksApp: AppInfo = {
  id: "tasks", name: "项目任务", version: "1.0.0", icon: null, placement: "dialog",
  entry: "ui/index.html", permissions: ["tasks"], hasServer: false,
  entries: [{ slot: "composer-plus", label: "项目任务", icon: null }],
  source: "builtin", enabled: true, consented: true, grant: "", revision: 1,
  readOnlyTools: [], installed: false, alwaysVisible: true, error: null,
};

beforeEach(() => {
  useApps().apps.value = [];
});

function open(props: Record<string, unknown>) {
  const w = mount(ComposerPlusMenu, {
    props,
    attachTo: document.body,
    global: { directives: { tooltip: () => {} } },
  });
  return w;
}

describe("ComposerPlusMenu · 新建子会话", () => {
  it("不能派的会话里没有这一项", async () => {
    const w = open({ subsession: null });
    await w.find(".cplus").trigger("click");
    expect(document.body.textContent).not.toContain("新建子会话");
    w.unmount();
  });

  it("能派：显示在跑数，点了发 subsession", async () => {
    const w = open({ subsession: { running: 1, max: 4 } });
    await w.find(".cplus").trigger("click");
    const item = [...document.querySelectorAll<HTMLButtonElement>(".cplus-item")].find((b) =>
      b.textContent?.includes("新建子会话"),
    )!;
    expect(item.textContent).toContain("在跑 1/4");
    item.click();
    expect(w.emitted("pick")?.[0]).toEqual(["subsession"]);
    w.unmount();
  });

  it("满额：置灰，点了不发", async () => {
    const w = open({ subsession: { running: 4, max: 4 } });
    await w.find(".cplus").trigger("click");
    const item = [...document.querySelectorAll<HTMLButtonElement>(".cplus-item")].find((b) =>
      b.textContent?.includes("新建子会话"),
    )!;
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("4/4 已满");
    item.click();
    expect(w.emitted("pick")).toBeFalsy();
    w.unmount();
  });
});

describe("ComposerPlusMenu · 打开分组（标签与浏览器融合）", () => {
  function openMenuItems() {
    return [...document.querySelectorAll<HTMLButtonElement>(".cplus-item")];
  }

  it("新会话页（canOpen 缺省）：只有输入三项，没有「打开」分组", async () => {
    const w = open({});
    await w.find(".cplus").trigger("click");
    expect(document.querySelector(".cplus-section")).toBeNull();
    expect(openMenuItems().map((b) => b.textContent).join("")).not.toContain("终端");
    w.unmount();
  });

  it("已有会话：有「打开」分组静态五项，点击发出对应 open-* 动作", async () => {
    const w = open({ canOpen: true, workspaceAvailable: true });
    await w.find(".cplus").trigger("click");
    expect(document.querySelector(".cplus-section")?.textContent).toContain("打开");
    const kinds = [...document.querySelectorAll<HTMLButtonElement>("[data-open-kind]")].map((b) => b.dataset.openKind);
    expect(kinds).toEqual(["terminal", "page", "files", "changes", "git"]);

    document.querySelector<HTMLButtonElement>('[data-open-kind="terminal"]')!.click();
    expect(w.emitted("pick")?.[0]).toEqual(["open-terminal"]);
    await w.find(".cplus").trigger("click");
    document.querySelector<HTMLButtonElement>('[data-open-kind="changes"]')!.click();
    expect(w.emitted("pick")?.[1]).toEqual(["open-changes"]);
    w.unmount();
  });

  it("应用声明的入口列在「打开」分组末尾，点击发出 open-app:<id>", async () => {
    useApps().apps.value = [tasksApp];
    const w = open({ canOpen: true, workspaceAvailable: true });
    await w.find(".cplus").trigger("click");
    const appItem = document.querySelector<HTMLButtonElement>('[data-open-app="tasks"]');
    expect(appItem?.textContent).toContain("项目任务");
    appItem!.click();
    expect(w.emitted("pick")?.[0]).toEqual(["open-app:tasks"]);
    w.unmount();
  });

  it("禁用的应用不在 ＋ 菜单里出现", async () => {
    useApps().apps.value = [{ ...tasksApp, enabled: false }];
    const w = open({ canOpen: true, workspaceAvailable: true });
    await w.find(".cplus").trigger("click");
    expect(document.querySelector('[data-open-app="tasks"]')).toBeNull();
    w.unmount();
  });

  it("无工作区（纯聊天）时隐藏文件树、Git 与需要工作区的应用入口，终端/页面/变更仍在", async () => {
    useApps().apps.value = [tasksApp];
    const w = open({ canOpen: true, workspaceAvailable: false });
    await w.find(".cplus").trigger("click");
    const kinds = [...document.querySelectorAll<HTMLButtonElement>("[data-open-kind]")].map((b) => b.dataset.openKind);
    expect(kinds).toEqual(["terminal", "page", "changes"]);
    expect(document.querySelector('[data-open-app="tasks"]')).toBeNull();
    w.unmount();
  });
});
