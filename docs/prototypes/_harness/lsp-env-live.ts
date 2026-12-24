/**
 * 语言环境入口（文件头语言状态点 + 文件树「语言环境」面板）真实组件预览。
 * pnpm exec vite --port 5199
 * /docs/prototypes/_harness/lsp-env-live.html?open=file  或  ?open=env  （默认 file）
 * 演示数据：TS/Rust 均就绪；?state=missing 演示未安装；?off=1 演示未开启。
 */
import { createApp, h, nextTick } from "vue";
import "../../../src/styles/global.css";
import { applyTheme, themes } from "../../../src/themes";
import { vTooltip } from "../../../src/directives/tooltip";
import { setTransport } from "@aide/sdk";
import FileLanguageStatus from "../../../src/components/lsp/FileLanguageStatus.vue";
import WorkspaceLanguageEnv from "../../../src/components/lsp/WorkspaceLanguageEnv.vue";

const params = new URLSearchParams(location.search);
applyTheme(themes[params.get("theme") ?? "warm-dark"] ?? themes["warm-dark"]);
const WS = "C:/Users/<user>/IdeaProjects/aide";
const now = Date.now();
const state = params.get("state") ?? "ok";
const off = params.has("off");

const board = state === "missing"
  ? [{ workspaceRoot: WS, lang: "typescript", phase: "missing", nav: false, symbols: "unknown", since: now }]
  : [
      { workspaceRoot: WS, lang: "typescript", phase: "ready", nav: true, symbols: "ready", since: now, sleepAt: now + 29 * 60000, memory: 942 * 1048576 },
      { workspaceRoot: WS, lang: "rust", phase: "ready", nav: true, symbols: "ready", since: now, sleepAt: now + 29 * 60000, memory: 5.3 * 1073741824 },
    ];

setTransport({
  async invoke<T>(command: string, input?: Record<string, unknown>): Promise<T> {
    let result: unknown;
    if (command === "workspace_get_lsp_switch") result = { enabled: !off, decided: true };
    else if (command === "workspace_get_lsp_excludes") result = [];
    else if (command === "lsp_detect_languages") result = ["typescript", "rust"];
    else if (command === "lsp_ensure_server") result = state === "missing" ? { ok: false, ready: false, kind: "server_not_found" } : { ok: true, ready: true };
    else if (command === "lsp_status") result = board;
    else if (command === "get_settings") result = { lsp: { servers: {} } };
    else if (command === "lsp_packs") result = [
      { id: "typescript", name: "TypeScript", server: "typescript-language-server", summary: "TS/JS 语言服务器", langs: ["typescript", "javascript"], version: "5.3.0", method: "npm", installed: state === "missing" ? null : { version: "5.3.0", installedAt: "2026-12-01", source: "npm", updateAvailable: false }, installing: false },
    ];
    else if (command === "lspDetect") result = [];
    return result as T;
  },
  async listen() { return () => {}; },
});

const open = params.get("open") ?? "file";

const headerHost = document.createElement("span");
document.getElementById("fw-header")!.appendChild(headerHost);
createApp({
  render: () => h(FileLanguageStatus, {
    filePath: "C:/Users/<user>/IdeaProjects/aide/src/composables/usePaneLayout.ts",
    workspaceRoot: WS,
  }),
}).directive("tooltip", vTooltip).mount(headerHost);

const pathBar = document.getElementById("path-bar")!;
const envHost = document.createElement("span");
pathBar.insertBefore(envHost, pathBar.querySelector(".eye"));
createApp({
  render: () => h(WorkspaceLanguageEnv, { workspaceRoot: WS }),
}).directive("tooltip", vTooltip).mount(envHost);

setTimeout(() => {
  const sel = open === "env" ? ".lpe-trigger" : ".fls-chip";
  (document.querySelector(sel) as HTMLElement | null)?.click();
}, 400);
