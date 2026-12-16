import { computed, reactive, ref } from "vue";
import { listen } from "@aide/sdk";
import { APPS_CHANGED_EVENT, appsApi } from "@aide/sdk/api/apps";
import type { AppInfo } from "@aide/sdk/types/apps";

/**
 * 侧栏应用的状态（左侧栏「应用」区、中标签 / 窄标签里的 AppPanel 共用一份）。
 *
 * 模块级单例：一个窗口 = 一个 Host。**只认 Host 的回答**：同意、启停之后不本地改状态，
 * 等 `apps-changed` 再 `refresh()`。
 *
 * 打开语义由 `useTabOpeners().openApp()` 按 placement 决定（right → 窄标签，main → 中标签，
 * 中标签可多开）；本模块不再持有「一次只开一个」的单例状态。
 */
const apps = ref<AppInfo[]>([]);
/** 应用经桥设的角标（`aide.ui.setBadge`）。 */
const badges = reactive<Record<string, number>>({});
let inflight: Promise<void> | null = null;
let stale = false;
let started = false;

export interface AppIcon {
  url: string;
  kind: "mask" | "image";
}
const icons = reactive<Record<string, AppIcon>>({});
const iconStamps = new Map<string, string>();
const ICON_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
const MAX_ICON_BYTES = 256 * 1024;

function dropIcon(id: string): void {
  const old = icons[id];
  if (old) URL.revokeObjectURL(old.url);
  delete icons[id];
  iconStamps.delete(id);
}

/** 图标只当图片用（blob 地址进 <img> / CSS mask），内容不进 HTML。 */
async function loadIcons(list: AppInfo[]): Promise<void> {
  for (const id of Object.keys(icons)) {
    if (!list.some((a) => a.id === id && a.icon)) dropIcon(id);
  }
  for (const app of list) {
    const type = app.icon ? ICON_TYPES[app.icon.split(".").pop()?.toLowerCase() ?? ""] : undefined;
    if (!app.icon || app.error || !type) continue;
    const stamp = `${app.icon}@${app.revision}`;
    if (iconStamps.get(app.id) === stamp) continue;
    iconStamps.set(app.id, stamp);
    try {
      const bytes = await appsApi.asset(app.id, app.icon);
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) throw new Error("图标为空或太大");
      const old = icons[app.id];
      icons[app.id] = {
        url: URL.createObjectURL(new Blob([bytes], { type })),
        kind: type === "image/svg+xml" ? "mask" : "image",
      };
      if (old) URL.revokeObjectURL(old.url);
    } catch {
      const old = icons[app.id];
      if (old) URL.revokeObjectURL(old.url);
      delete icons[app.id];
    }
  }
}

function refresh(): Promise<void> {
  if (inflight) stale = true;
  inflight ??= Promise.resolve()
    .then(() => appsApi.list())
    .then((list) => {
      apps.value = list;
      void loadIcons(list);
    })
    .catch(() => { /* 旧 Host 没有这条命令：静默 */ })
    .finally(() => {
      inflight = null;
      if (stale) {
        stale = false;
        void refresh();
      }
    });
  return inflight;
}

function start(): void {
  if (started) return;
  started = true;
  void refresh();
  void listen(APPS_CHANGED_EVENT, () => void refresh());
  window.addEventListener("focus", () => void refresh());
}

/** 把应用挪到另一个位置（Host 落盘）；打开由调用方用新 placement 重新走 openApp。 */
async function moveTo(id: string, placement: AppInfo["placement"]): Promise<void> {
  await appsApi.setPlacement(id, placement);
  await refresh();
}

const rightApps = computed(() => apps.value.filter((a) => a.placement === "right"));
const mainApps = computed(() => apps.value.filter((a) => a.placement === "main"));

export function useApps() {
  return {
    apps,
    badges,
    icons,
    /** 原 placement: right → 窄应用 */
    rightApps,
    /** 原 placement: main → 中应用 */
    mainApps,
    start,
    refresh,
    moveTo,
  };
}
