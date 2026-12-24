import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@aide/sdk/types/apps";

const list = vi.fn<() => Promise<AppInfo[]>>();
const setPlacement = vi.fn<(id: string, placement: AppInfo["placement"]) => Promise<void>>();
vi.mock("@aide/sdk/api/apps", () => ({
  APPS_CHANGED_EVENT: "apps-changed",
  appsApi: { list: () => list(), setPlacement: (id: string, p: AppInfo["placement"]) => setPlacement(id, p) },
}));
vi.mock("@aide/sdk", () => ({ listen: vi.fn(async () => () => {}) }));

import { useApps } from "./useApps";

const app = (id: string, over: Partial<AppInfo> = {}): AppInfo => ({
  id,
  name: id,
  version: "0.1.0",
  icon: null,
  placement: "right",
  entry: "ui/index.html",
  permissions: [],
  hasServer: false,
  entries: [],
  source: "user",
  enabled: true,
  consented: true,
  grant: "permissions=;server=",
  revision: 1,
  readOnlyTools: [],
  installed: false,
  alwaysVisible: false,
  error: null,
  ...over,
});

describe("useApps", () => {
  beforeEach(() => {
    list.mockReset();
    setPlacement.mockReset();
  });

  it("按位置分到窄应用（原 right）与中应用（原 main）", async () => {
    list.mockResolvedValue([app("snake"), app("db", { placement: "main" })]);
    const apps = useApps();
    await apps.refresh();
    expect(apps.rightApps.value.map((a) => a.id)).toEqual(["snake"]);
    expect(apps.mainApps.value.map((a) => a.id)).toEqual(["db"]);
  });

  it("挪位置：调 Host 接口并刷新清单（打开动作由 openApp 负责）", async () => {
    list.mockResolvedValue([app("snake")]);
    const apps = useApps();
    await apps.refresh();

    setPlacement.mockImplementation(async (_id, placement) => {
      list.mockResolvedValue([app("snake", { placement })]);
    });
    await apps.moveTo("snake", "main");
    expect(setPlacement).toHaveBeenCalledWith("snake", "main");
    expect(apps.mainApps.value.map((a) => a.id)).toEqual(["snake"]);

    await apps.moveTo("snake", "right");
    expect(apps.rightApps.value.map((a) => a.id)).toEqual(["snake"]);
    expect(apps.mainApps.value).toEqual([]);
  });

  it("Host 没有这条命令（旧版）→ 静默，清单保持原样", async () => {
    list.mockResolvedValue([app("snake")]);
    const apps = useApps();
    await apps.refresh();
    list.mockRejectedValue("unknown command app_list");
    await expect(apps.refresh()).resolves.toBeUndefined();
    expect(apps.apps.value.map((a) => a.id)).toEqual(["snake"]);
  });
});
