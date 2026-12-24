// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import type { AppInfo } from "@aide/sdk/types/apps";

const api = vi.hoisted(() => ({
  listMarketplaceSources: vi.fn(),
  fetchMarketplace: vi.fn(),
  listInstalledPlugins: vi.fn(),
  setMarketplaceEnabled: vi.fn(),
  refreshMarketplace: vi.fn(),
  installPlugin: vi.fn(),
  uninstallPlugin: vi.fn(),
  updatePlugin: vi.fn(),
  setPluginEnabled: vi.fn(),
}));
vi.mock("../api/marketplace", () => ({ marketplaceApi: api }));

const openers = vi.hoisted(() => ({
  openView: vi.fn(),
  openApp: vi.fn(),
}));
vi.mock("../composables/useTabOpeners", () => ({
  useTabOpeners: () => ({ openView: openers.openView, openApp: openers.openApp }),
}));

import SidebarNavGroup from "./SidebarNavGroup.vue";
import { useMarketplace } from "../composables/useMarketplace";
import { useApps } from "../composables/useApps";
import { useContextMenu } from "../composables/useContextMenu";
import { usePaneLayout, __resetPaneLayoutForTest } from "../composables/usePaneLayout";

const app = (id: string, name: string, placement: AppInfo["placement"]): AppInfo => ({
  id, name, version: "1", icon: null, placement, entry: "index.html", permissions: [],
  hasServer: false, entries: [], source: "user", enabled: true, consented: true, grant: "", revision: 1,
  readOnlyTools: [], installed: false, alwaysVisible: false, error: null,
});

function mountNavGroup() {
  return mount(SidebarNavGroup, { global: { directives: { tooltip: {} } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetPaneLayoutForTest();
  useApps().apps.value = [];
  for (const k of Object.keys(useApps().badges)) delete useApps().badges[k];
});

describe("SidebarNavGroup 侧栏顶部导航组", () => {
  it("渲染导航入口；点 Aide 市场 / 记忆观测台 / 资料库走中标签打开", async () => {
    const w = mountNavGroup();
    const rows = w.findAll(".nav-row");
    expect(rows.length).toBe(4);
    expect(w.text()).toContain("新增会话");
    expect(w.text()).toContain("Aide 市场");
    expect(w.text()).toContain("记忆观测台");
    expect(w.text()).toContain("资料库");

    await rows[1].trigger("click");
    expect(openers.openView).toHaveBeenLastCalledWith("marketplace");
    await rows[2].trigger("click");
    expect(openers.openView).toHaveBeenLastCalledWith("observatory");
    await rows[3].trigger("click");
    expect(openers.openView).toHaveBeenLastCalledWith("kb");
  });

  it("当前激活标签是该一级视图时对应行高亮", async () => {
    const { openViewTab } = usePaneLayout();
    openViewTab("marketplace");
    const w = mountNavGroup();
    const rows = w.findAll(".nav-row");
    expect(rows[1].classes()).toContain("on");
  });

  it("「新增会话」行 emit new-session", async () => {
    const w = mountNavGroup();
    await w.findAll(".nav-row")[0].trigger("click");
    expect(w.emitted("new-session")).toHaveLength(1);
  });

  it("「应用」分组列出已安装应用：窄/中标记 + 角标，点击交给 openApp（左侧栏上下文）", async () => {
    useApps().apps.value = [app("inspect", "资料库巡检", "right"), app("board", "发布看板", "main")];
    useApps().badges["inspect"] = 3;
    const w = mountNavGroup();
    expect(w.text()).toContain("应用");
    const rows = w.findAll(".nav-row--app");
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("资料库巡检");
    expect(rows[0].text()).toContain("窄");
    expect(rows[0].find(".nav-count").text()).toBe("3");
    expect(rows[1].text()).toContain("发布看板");
    expect(rows[1].text()).toContain("中");

    await rows[0].trigger("click");
    expect(openers.openApp).toHaveBeenCalledWith("inspect", { fromSidebar: true });
    await rows[1].trigger("click");
    expect(openers.openApp).toHaveBeenCalledWith("board", { fromSidebar: true });
  });

  it("插件行右键出市场菜单；「刷新全部市场源」只刷 enabled 的源", async () => {
    api.listMarketplaceSources.mockResolvedValue([
      { id: "s1", name: "源一", enabled: true, order: 0, url: "https://example.com/a.json", lastFetchedAt: null, pluginCount: 0 },
      { id: "s2", name: "源二", enabled: false, order: 1, url: "https://example.com/b.json", lastFetchedAt: null, pluginCount: 0 },
    ]);
    const m = useMarketplace();
    await m.fetchSources();

    const menu = useContextMenu();
    const w = mountNavGroup();
    await w.findAll(".nav-row")[1].trigger("contextmenu");
    expect(menu.visible.value).toBe(true);
    expect(menu.items.value.map((i) => i.label)).toEqual(["打开 Aide 市场", "刷新全部市场源"]);

    menu.items.value[1]?.action?.();
    expect(api.refreshMarketplace).toHaveBeenCalledWith("s1");
    expect(api.refreshMarketplace).not.toHaveBeenCalledWith("s2");
  });

  it("插件行计数 = 已安装插件数（0 时不占位）", async () => {
    api.listInstalledPlugins.mockResolvedValue([
      { name: "a", market: "m", version: "1", versionId: "1", displayName: "A", description: "", author: "", path: "/x", installedAt: 1, enabled: true },
    ]);
    const m = useMarketplace();
    await m.refreshInstalled();
    const w = mountNavGroup();
    expect(w.find(".nav-count").text()).toBe("1");

    api.listInstalledPlugins.mockResolvedValue([]);
    await m.refreshInstalled();
    expect(w.find(".nav-count").exists()).toBe(false);
  });
});
