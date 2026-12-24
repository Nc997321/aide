// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, enableAutoUnmount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderConfig } from "@/types";

// 关掉的窗口监听/定时器随卸载一起清（本组件当前没有 window 监听，防后续新增时残留）
enableAutoUnmount(afterEach);

// ── Tauri（useChatSession 模块级 import 需要）──
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

// ── api mock：@ 补全的两条数据源受控，其余方法返回安全默认 ──
// 必须走 vi.hoisted：vi.mock 工厂被提到文件顶部，工厂里直接引用顶层 const 会 TDZ。
const mocks = vi.hoisted(() => ({
  listDirectory: vi.fn<
    (path: string, showHidden?: boolean, includeIgnored?: boolean) => Promise<{ name: string; is_dir: boolean }[]>
  >(),
  findFilesByName: vi.fn<(query: string, cwd: string, limit?: number) => Promise<string[]>>(),
  pathTypes: vi.fn<(paths: string[]) => Promise<string[]>>(),
  readFileContent: vi.fn<(path: string) => Promise<string>>(),
  scanPluginSkills: vi.fn(async () => [] as unknown[]),
  clipboardReadFiles: vi.fn<() => Promise<{ paths: string[] }>>(),
  clipboardReadImage: vi.fn<() => Promise<string | null>>(),
  uploadLocalFiles: vi.fn<(paths: string[]) => Promise<string[]>>(),
}));
vi.mock("@aide/sdk/api", () => ({
  api: new Proxy(
    {
      listDirectory: mocks.listDirectory,
      findFilesByName: mocks.findFilesByName,
      pathTypes: mocks.pathTypes,
      readFileContent: mocks.readFileContent,
      scanPluginSkills: mocks.scanPluginSkills,
      clipboardReadFiles: mocks.clipboardReadFiles,
      clipboardReadImage: mocks.clipboardReadImage,
      uploadLocalFiles: mocks.uploadLocalFiles,
    },
    { get: (t, k) => (typeof k === "string" && k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => undefined)) },
  ),
}));
const { listDirectory: listDirectoryMock, findFilesByName: findFilesByNameMock, pathTypes: pathTypesMock } = mocks;
vi.mock("@/api/permissions", () => ({
  permissionsApi: {
    get: vi.fn(async () => ({ revision: 0, scopes: [], rules: [] })),
    createMany: vi.fn(async () => ({ revision: 1, scopes: [], rules: [] })),
  },
}));
vi.mock("../../composables/useBtwSession", () => ({
  useBtwSession: () => ({
    threadFor: () => ({ rounds: [], open: false, unread: false, focusRoundId: null, focusInputTick: 0 }),
    ask: vi.fn(), openPanel: vi.fn(), closePanel: vi.fn(), openRound: vi.fn(), hasRound: () => false,
    consumeFocusRound: vi.fn(), handleBtwAnswer: vi.fn(), rebindOwner: vi.fn(), setOnDone: vi.fn(),
    clearBtwHistory: vi.fn(),
  }),
}));
vi.mock("../../composables/useQuickActions", () => ({ useQuickActions: () => ({ actions: [] }) }));
vi.mock("../../composables/useModal", () => ({
  useModal: () => ({ confirm: vi.fn(async () => true), choice: vi.fn(async () => "cancel"), notice: vi.fn(async () => undefined) }),
}));
vi.mock("../../composables/useToast", () => ({
  useToast: () => ({ toastState: { visible: false, text: "", kind: "info" }, showToast: vi.fn() }),
}));
vi.mock("../../composables/useMentionInserter", () => ({
  useMentionInserter: () => ({ pending: { value: null }, insertMention: vi.fn(), consumeMention: vi.fn() }),
}));
vi.mock("../../composables/useFileClipboard", () => ({
  peekFileClipboard: () => null, clearFileClipboard: vi.fn(),
}));

import ChatInputBox from "./ChatInputBox.vue";
import { SCENES } from "./hero/scenes";
import { useWorkspaces } from "@/composables/useWorkspaces";
import { __resetUsageTipsForTest } from "@/composables/useUsageTips";
import { resetInputHistory } from "@/composables/useInputHistory";
import { __resetComposerDraftsForTest, blankDraftKey, useComposerDrafts } from "@aide/sdk/composables/useComposerDrafts";
// 输入框草稿是模块级、按会话 / 空白键自持：每条用例收尾清掉，免得上一条写的字留到下一条
afterEach(() => __resetComposerDraftsForTest());

const WORKSPACE = "C:/repo";

function makeProvider(): ProviderConfig {
  return {
    id: "p_test", kind: "custom", name: "p_test", icon: "provider", baseUrl: "",
    apiKeyConfigured: false, authTokenConfigured: false, model: "kimi",
    modelMappings: {
      anthropicModel: "", defaultOpusModel: "", defaultSonnetModel: "", defaultHaikuModel: "", subagent: "",
    },
    effortLevel: "", autoCompactWindow: "", autocompactPctOverride: "", maxContextTokens: "", knownModels: [],
  };
}

function mountBox(over: Record<string, unknown> = {}): VueWrapper {
  return mount(ChatInputBox, {
    props: {
      sessionId: null,
      workspacePath: WORKSPACE,
      isBusy: false,
      isHero: false,
      models: [],
      permissionModes: [],
      sessionProvider: makeProvider(),
      sendConfirmedNonce: 0,
      focused: true,
      ...over,
    },
    global: { directives: { tooltip: () => {} } },
  });
}

const textarea = (w: VueWrapper) => w.find("textarea.chat-input");
const items = (w: VueWrapper) => w.findAll(".mention-item");
const namesOf = (w: VueWrapper) => items(w).map((el) => el.find(".mention-item-name").text());
const activeIndex = (w: VueWrapper) =>
  w.findAll(".mention-item").findIndex((el) => el.classes().includes("skill-item--active"));

/** 落字：写 value + 摆光标 + 触发 input（v-model 与 @ 补全都靠这一个事件醒） */
async function typeAt(w: VueWrapper, text: string, caret = text.length) {
  const el = textarea(w).element as HTMLTextAreaElement;
  el.value = text;
  el.setSelectionRange(caret, caret);
  await textarea(w).trigger("input");
  await flushPromises();
  await nextTick();
}

describe("ChatInputBox · @ 补全接线", () => {
  const { workspaces } = useWorkspaces();

  beforeEach(() => {
    vi.clearAllMocks();
    workspaces.value = []; // 工作区列表是模块级单例：每条用例自己摆

    listDirectoryMock.mockResolvedValue([
      { name: "src", is_dir: true },
      { name: "docs", is_dir: true },
    ]);
    findFilesByNameMock.mockResolvedValue([]);
    pathTypesMock.mockImplementation(async (paths) => paths.map(() => "file"));
    mocks.readFileContent.mockResolvedValue("");
  });

  it("打 @ 弹候选（数据源＝list_directory），目录在前", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();

    expect(listDirectoryMock).toHaveBeenCalledWith(WORKSPACE, false, false);
    expect(w.find(".mention-dropdown").exists()).toBe(true);
    expect(items(w).map((el) => el.find(".mention-item-name").text())).toEqual(["docs", "src"]);
  });

  it("回车在菜单开着时只选中、**不发消息**（并转成引用芯片）", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    expect(w.emitted("send-request")).toBeUndefined();
    expect(w.find(".mention-chip-name").text()).toBe("目录 · docs"); // 高亮在首行（目录在前、按名升序）
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("");
  });

  it("Tab 与回车同义：引用当前高亮项", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
    await textarea(w).trigger("keydown", { key: "Tab" });
    await flushPromises();
    await nextTick();

    expect(w.emitted("send-request")).toBeUndefined();
    expect(w.find(".mention-chip").exists()).toBe(true);
  });

  it("→ 进入目录：文本续成 @<该目录>/ 并列出该层子项（不发消息）", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
    await textarea(w).trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    await nextTick();

    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("@docs/");
    expect(listDirectoryMock).toHaveBeenLastCalledWith(`${WORKSPACE}/docs`, false, false);
    expect(w.emitted("send-request")).toBeUndefined();
  });

  it("↑↓ 移动高亮；随后的 keyup 不会把高亮打回首行", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
    await textarea(w).trigger("keydown", { key: "ArrowDown" });
    await textarea(w).trigger("keyup", { key: "ArrowDown" });
    await flushPromises();

    expect(activeIndex(w)).toBe(1);
  });

  it("有分隔符时不再跑全仓模糊兜底", async () => {
    const w = mountBox();
    await typeAt(w, "@src/");

    expect(findFilesByNameMock).not.toHaveBeenCalled();
  });

  it("无分隔符时补全仓兜底，兜底行挂「全仓」标签（走生产防抖）", async () => {
    vi.useFakeTimers();
    try {
      const w = mountBox();
      findFilesByNameMock.mockResolvedValue([`${WORKSPACE}/src/a/chat.rs`]);
      await typeAt(w, "@cha");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
      expect(findFilesByNameMock).not.toHaveBeenCalled(); // 防抖窗口内还没发

      await vi.advanceTimersByTimeAsync(200); // 越过 180ms 防抖
      await flushPromises();

      const last = items(w)[items(w).length - 1];
      expect(last.find(".mention-item-name").text()).toBe("chat.rs");
      expect(last.find(".mention-item-tag").text()).toBe("全仓");
      expect(last.find(".mention-item-rel").text()).toBe("src/a"); // 不带尾斜杠（RTL 会把斜杠翻到左边）
    } finally {
      vi.useRealTimers();
    }
  });

  it("@ 时其它已注册工作区排在前面（标「项目」），回车得到绝对路径芯片", async () => {
    workspaces.value = [
      { key: "k1", name: "C:/other/backend-api", missing: false },
      { key: "k2", name: WORKSPACE, missing: false }, // 会话自己：不列
      { key: "k3", name: "D:/repo/gone", missing: true }, // 登记的路径不在了：不列
    ];
    const w = mountBox();
    await typeAt(w, "@");

    expect(namesOf(w)[0]).toBe("backend-api");
    expect(items(w)[0].find(".mention-item-tag").text()).toBe("项目");
    expect(items(w)[0].find(".mention-item-rel").text()).toBe("C:/other"); // 行尾父目录
    expect(namesOf(w)).not.toContain("gone");

    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    expect(w.emitted("send-request")).toBeUndefined();
    expect(w.find(".mention-chip-name").text()).toBe("协作工程 · backend-api");
  });

  it("项目名按包含匹配（@back → backend-api）", async () => {
    workspaces.value = [{ key: "k1", name: "C:/other/backend-api", missing: false }];
    const w = mountBox();
    await typeAt(w, "@back");

    expect(namesOf(w)).toEqual(["backend-api"]);
  });

  it("进项目：→ 续成绝对路径 + 斜杠，并列出该项目的子项", async () => {
    workspaces.value = [{ key: "k1", name: "C:/other/backend-api", missing: false }];
    listDirectoryMock.mockImplementation(async (path: string) =>
      path === "C:/other/backend-api"
        ? [{ name: "prisma", is_dir: true }, { name: "package.json", is_dir: false }]
        : []);
    const w = mountBox();
    await typeAt(w, "@back");

    await textarea(w).trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    await nextTick();

    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("@C:/other/backend-api/");
    expect(namesOf(w)).toEqual(["prisma", "package.json"]);
    expect(w.emitted("send-request")).toBeUndefined();
  });

  it("光标离开 token → 菜单关（@ 是光标锚定的，文本保留）", async () => {
    const w = mountBox();
    await typeAt(w, "看下 @");
    expect(w.find(".mention-dropdown").exists()).toBe(true);

    const el = textarea(w).element as HTMLTextAreaElement;
    el.setSelectionRange(0, 0);
    await textarea(w).trigger("keyup", { key: "Home" });
    await flushPromises();

    expect(w.find(".mention-dropdown").exists()).toBe(false);
    expect(el.value).toBe("看下 @");
  });

  it("Esc 关菜单但保留文本", async () => {
    const w = mountBox();
    await typeAt(w, "@");
    await textarea(w).trigger("keydown", { key: "Escape" });
    await nextTick();

    expect(w.find(".mention-dropdown").exists()).toBe(false);
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("@");
  });

  it("无命中保留模式入口；回车回到正常发送", async () => {
    const w = mountBox();
    listDirectoryMock.mockResolvedValue([]);
    await typeAt(w, "@zzz");
    expect(w.find(".mention-empty").exists()).toBe(true);
    expect(w.findAll('[role="tab"]')).toHaveLength(2);

    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(w.emitted("send-request")).toHaveLength(1);
  });
});

describe("ChatInputBox · 使用小提示（时机提示）", () => {
  const { workspaces } = useWorkspaces();
  const tipRow = (w: VueWrapper) => w.find(".input-tip-row");

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    __resetUsageTipsForTest();
    workspaces.value = [];
    listDirectoryMock.mockResolvedValue([]);
    findFilesByNameMock.mockResolvedValue([]);
    pathTypesMock.mockImplementation(async (paths) => paths.map(() => "file"));
  });

  it("生成中开始打字 → 提示排队与 /btw；这一轮结束即收起", async () => {
    const w = mountBox({ sessionId: "s1", isBusy: true });
    expect(tipRow(w).exists()).toBe(false); // 没打字不出
    await typeAt(w, "再改一下");
    expect(tipRow(w).text()).toContain("/btw");
    await w.setProps({ isBusy: false });
    expect(tipRow(w).exists()).toBe(false);
  });

  it("空闲时打字不出；未聚焦的输入框不出", async () => {
    const idle = mountBox({ sessionId: "s1" });
    await typeAt(idle, "hi");
    expect(tipRow(idle).exists()).toBe(false);
    const unfocused = mountBox({ sessionId: "s1", isBusy: true, focused: false });
    await typeAt(unfocused, "hi");
    expect(tipRow(unfocused).exists()).toBe(false);
  });

  it("点 × = 这条退役，下一轮生成中打字不再出", async () => {
    const w = mountBox({ sessionId: "s1", isBusy: true });
    await typeAt(w, "a");
    await w.find(".input-tip-x").trigger("click");
    expect(tipRow(w).exists()).toBe(false);
    await w.setProps({ isBusy: false });
    await w.setProps({ isBusy: true });
    await typeAt(w, "b");
    expect(tipRow(w).exists()).toBe(false);
  });

  it("每个忙碌期计一次出场，看满 3 次退役（第 3 次照常显示，不会一出来就消失）", async () => {
    const w = mountBox({ sessionId: "s1" });
    for (let i = 0; i < 3; i++) {
      await w.setProps({ isBusy: true });
      await typeAt(w, `x${i}`);
      expect(tipRow(w).exists()).toBe(true);
      await typeAt(w, `x${i}y`); // 同一轮继续打字不重复计数
      await w.setProps({ isBusy: false });
    }
    await w.setProps({ isBusy: true });
    await typeAt(w, "z");
    expect(tipRow(w).exists()).toBe(false);
  });

  it("@ 菜单里出现别的项目 → 菜单底部提示跨项目授权", async () => {
    workspaces.value = [{ key: "k1", name: "C:/other/backend-api", missing: false }];
    const w = mountBox();
    await typeAt(w, "@");
    expect(w.find(".mention-tip").text()).toContain("工程协作");
  });

  it("@ 菜单里没有别的项目 → 不提示", async () => {
    listDirectoryMock.mockResolvedValue([{ name: "src", is_dir: true }]);
    const w = mountBox();
    await typeAt(w, "@");
    expect(w.find(".mention-dropdown").exists()).toBe(true);
    expect(w.find(".mention-tip").exists()).toBe(false);
  });
});

describe("ChatInputBox · 侧栏应用往输入框填字（aide.composer.fill）", () => {
  it("选中会话的输入框认领：接在已有内容后面另起一行，不覆盖、不发送", async () => {
    const { useComposerInserter } = await import("@/composables/useComposerInserter");
    const wrapper = mountBox();
    const textarea = wrapper.find("textarea");
    await textarea.setValue("我正在写的话  ");

    useComposerInserter().insertText("帮我分析这个响应");
    await nextTick();

    expect((textarea.element as HTMLTextAreaElement).value).toBe("我正在写的话\n帮我分析这个响应");
    expect(wrapper.emitted("send")).toBeUndefined();
    // 待办被取走：不会被下一个输入框再认领一次
    expect(useComposerInserter().pending.value).toBeNull();
  });

  it("没选中的输入框不认领", async () => {
    const { useComposerInserter } = await import("@/composables/useComposerInserter");
    const wrapper = mountBox({ focused: false });

    useComposerInserter().insertText("不该进来");
    await nextTick();

    expect((wrapper.find("textarea").element as HTMLTextAreaElement).value).toBe("");
    expect(useComposerInserter().pending.value?.text).toBe("不该进来");
    useComposerInserter().consumeText();
  });
});

describe("ChatInputBox · 欢迎页场景", () => {
  const chips = (w: VueWrapper) => w.findAll(".scene-bar .scene-chip");

  it("非欢迎态不显示场景条", () => {
    expect(mountBox({ isHero: false }).find(".scene-bar").exists()).toBe(false);
  });

  it("选场景 → 场景条换成示例、输入盒里出现胶囊；点示例只填输入框不发送", async () => {
    const w = mountBox({ isHero: true });
    expect(chips(w).map((c) => c.text())).toEqual(SCENES.map((s) => `${s.icon}${s.label}`));

    await chips(w)[0].trigger("click");
    expect(w.find(".scene-capsule").text()).toContain(SCENES[0].label);
    expect(chips(w)).toHaveLength(SCENES[0].examples.length);

    await chips(w)[0].trigger("click");
    await nextTick();
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe(SCENES[0].examples[0].prompt);
    expect(w.emitted("send-request")).toBeUndefined();
  });

  it("发送：场景指引只进发给模型的文本，用户正文不变，另带场景标签", async () => {
    const w = mountBox({ isHero: true });
    await chips(w)[0].trigger("click");
    await typeAt(w, "把周报整理成 Word");
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();

    const [prompt, opts] = w.emitted("send-request")![0] as [string, Record<string, any>];
    expect(prompt).toBe("把周报整理成 Word");
    expect(opts.scene).toEqual({ id: SCENES[0].id, label: SCENES[0].label, icon: SCENES[0].icon });
    expect(opts.mentions.sendText).toBe(`${SCENES[0].brief}\n\n---\n\n把周报整理成 Word`);
  });

  it("点胶囊上的 × 取消场景：回到场景条，发送不再带指引", async () => {
    const w = mountBox({ isHero: true });
    await chips(w)[0].trigger("click");
    await w.find(".scene-capsule .mention-chip-remove").trigger("click");
    expect(w.find(".scene-capsule").exists()).toBe(false);
    expect(chips(w)).toHaveLength(SCENES.length);

    await typeAt(w, "你好");
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    const [, opts] = w.emitted("send-request")![0] as [string, Record<string, any>];
    expect(opts.scene).toBeUndefined();
    expect(opts.mentions.sendText).toBe("你好");
  });
});

describe("ChatInputBox · media refs", () => {
  it("refs-only 可发送，截图序号绑定最终 images，并且确认前/期间不丢草稿新内容", async () => {
    const draft = useComposerDrafts().draftOf(blankDraftKey("default"));
    const sent = { ref: { source: { path: "clip.mp4", title: "clip", revision: "r1" }, selection: { kind: "point" as const, atMs: 120 } }, frame: { data: "frame-data", mediaType: "image/png", previewUrl: "data:image/png;base64,frame-data" } };
    const newer = { ref: { source: { path: "next.mp4", title: "next", revision: "r2" }, selection: { kind: "range" as const, startMs: 10, endMs: 20 } } };
    draft.mediaRefs.push(sent);
    const w = mountBox();
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();

    const [, opts] = w.emitted("send-request")![0] as [string, Record<string, any>];
    expect(opts.images).toEqual([{ data: "frame-data", mediaType: "image/png" }]);
    expect(opts.mediarefs[0].frameIndex).toBe(0);
    expect(draft.mediaRefs).toHaveLength(1); // 取消确认：nonce 尚未递增，不清理

    draft.mediaRefs.push(newer);
    await textarea(w).setValue("新写的内容");
    await w.setProps({ sendConfirmedNonce: 1 });
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("新写的内容");
    expect(draft.mediaRefs).toEqual([newer]);
    expect(w.findAll(".media-ref-chip")).toHaveLength(1);
  });
});

describe("ChatInputBox — 发送历史（↑/↓）", () => {
  beforeEach(() => resetInputHistory());

  const valueOf = (w: VueWrapper) => (textarea(w).element as HTMLTextAreaElement).value;
  async function key(w: VueWrapper, k: "ArrowUp" | "ArrowDown") {
    await textarea(w).trigger("keydown", { key: k });
    await nextTick();
  }
  /** 发送坐实由父层递增 nonce 驱动——这里直接模拟。 */
  async function sendConfirmed(w: VueWrapper, text: string, nonce: number) {
    await textarea(w).setValue(text);
    await w.setProps({ sendConfirmedNonce: nonce });
    await nextTick();
  }

  it("空输入框 ↑ 取回上一次发送，↓ 翻回空；有草稿时方向键不接管", async () => {
    const w = mountBox();
    await sendConfirmed(w, "first", 1);
    await sendConfirmed(w, "second", 2);
    expect(valueOf(w)).toBe("");

    await key(w, "ArrowUp");
    expect(valueOf(w)).toBe("second");
    await key(w, "ArrowUp");
    expect(valueOf(w)).toBe("first");
    await key(w, "ArrowDown");
    expect(valueOf(w)).toBe("second");
    await key(w, "ArrowDown");
    expect(valueOf(w)).toBe("");

    await textarea(w).setValue("draft");
    await key(w, "ArrowUp");
    expect(valueOf(w)).toBe("draft");
  });
});

describe("ChatInputBox · 单行输入框（2026-10-16）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listDirectoryMock.mockResolvedValue([]);
    findFilesByNameMock.mockResolvedValue([]);
  });

  it("默认一行：框内只有 ＋ / 文本 / 发送，模型与权限在框下方的状态行", () => {
    const w = mountBox();
    expect(textarea(w).attributes("rows")).toBe("1");
    expect(w.find(".chat-toolbar").exists()).toBe(false);
    const row = w.find(".composer-row");
    expect(row.find("textarea.chat-input").exists()).toBe(true);
    expect(row.findComponent({ name: "ChatSendButton" }).exists()).toBe(true);
    expect(row.findComponent({ name: "ModelEffortPicker" }).exists()).toBe(false);
    const foot = w.find(".composer-foot");
    expect(w.find(".chat-input-box .composer-foot").exists()).toBe(false);
    expect(foot.findComponent({ name: "ModelEffortPicker" }).exists()).toBe(true);
  });

  it("＋ 菜单：命令与技能在空输入里填出 /（斜杠菜单接手）", async () => {
    mocks.scanPluginSkills.mockResolvedValue([]);
    const w = mountBox({ slashCommands: [] });
    await flushPromises();
    w.findComponent({ name: "ComposerPlusMenu" }).vm.$emit("pick", "slash");
    await nextTick();
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("/");
  });

  it("＋ 菜单：引用文件在已有文字后补一个空格再插 @", async () => {
    const w = mountBox();
    await typeAt(w, "看看");
    w.findComponent({ name: "ComposerPlusMenu" }).vm.$emit("pick", "mention");
    await flushPromises();
    await nextTick();
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("看看 @");
  });

  it("跳过确认模式：权限 chip 恒为红色警示", async () => {
    const w = mountBox({
      permissionModes: [
        { value: "default", displayName: "手动" },
        { value: "bypassPermissions", displayName: "跳过确认" },
      ],
    });
    await w.setProps({ currentPermissionMode: "bypassPermissions" });
    await nextTick();
    expect(w.find(".perm-mode-wrap").classes()).toContain("perm-mode-wrap--bypass");
  });
});

describe("纯聊天输入", () => {
  it("文档交给宿主预解析，保留附件内容入口并隐藏场景和权限", async () => {
    const w = mountBox({ isHero: true, mode: "chat" });
    expect(w.find(".scene-bar").exists()).toBe(false);
    expect(w.find(".perm-mode-wrap").exists()).toBe(false);
    const path = join(tmpdir(), "report.pdf");
    await w.find("textarea").setValue(`总结 @${path}`);
    await w.find("textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    const [, opts] = w.emitted("send-request")![0] as [string, Record<string, any>];
    expect(opts.inputDocuments).toEqual([path]);
    expect(mocks.readFileContent).not.toHaveBeenCalledWith(path);
    expect(opts.mentions.resolved[0].path).toBe(path);
  });

  it("＋ 菜单的工作区能力：纯聊天隐藏文件树/Git，日常保留", () => {
    const chat = mountBox({ mode: "chat" });
    expect(chat.findComponent({ name: "ComposerPlusMenu" }).props("workspaceAvailable")).toBe(false);
    const daily = mountBox({ mode: "daily" });
    expect(daily.findComponent({ name: "ComposerPlusMenu" }).props("workspaceAvailable")).toBe(true);
  });
});

describe("粘贴/拖入的结构化芯片通道", () => {
  it("含空格的文件名直建芯片：输入框不留 @文本，发送走结构化通道（2026-11-23 事故回归）", async () => {
    const spacePath = join(tmpdir(), "土壤温度水分变送器 485型使用说明书.pdf");
    mocks.clipboardReadFiles.mockResolvedValue({ paths: [spacePath] });
    mocks.clipboardReadImage.mockResolvedValue(null);
    mocks.uploadLocalFiles.mockImplementation(async (paths: string[]) => paths);
    mocks.pathTypes.mockResolvedValue(["file"]);
    mocks.readFileContent.mockResolvedValue("PDF 正文");
    const w = mountBox({ mode: "chat" });

    await textarea(w).trigger("paste", { clipboardData: { getData: () => "" } });
    await flushPromises();

    // 直建芯片：输入框没有 @路径 文本残留（旧行为会插 "@...变送器" 截断文本）
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("");
    expect(w.get(".mention-chip-name").text()).toContain("485型使用说明书.pdf");

    await typeAt(w, "看看这个型号是哪个刻度");
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();

    const [prompt, opts] = w.emitted("send-request")![0] as [string, Record<string, any>];
    // 气泡/模型原文都不含 @路径 前缀；纯聊天里 PDF 走宿主预解析（input_documents），
    // 芯片持有的是完整路径——旧行为下无芯片，这条消息会带着截断的 @文本裸发给模型
    expect(prompt).toBe("看看这个型号是哪个刻度");
    expect(opts.inputDocuments).toEqual([spacePath]);
    expect(opts.mentions.resolved).toEqual([{ path: spacePath, content: "（文档将在发送时解析）" }]);
    expect(mocks.readFileContent).not.toHaveBeenCalledWith(spacePath);
  });

  it("校验不存在的粘贴路径回退成 @文本，交给扫描器/发送时解析", async () => {
    mocks.clipboardReadFiles.mockResolvedValue({ paths: ["C:/repo/missing.ts"] });
    mocks.clipboardReadImage.mockResolvedValue(null);
    mocks.uploadLocalFiles.mockImplementation(async (paths: string[]) => paths);
    mocks.pathTypes.mockResolvedValue(["none"]);
    const w = mountBox();

    await textarea(w).trigger("paste", { clipboardData: { getData: () => "" } });
    await flushPromises();

    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("@C:/repo/missing.ts ");
    expect(w.find(".mention-chip").exists()).toBe(false);
  });
});


describe("工程协作与目录访问的交互", () => {
  it("默认工程模式与普通目录选择传递不同用途，保留正文和含空格路径", async () => {
    const w = mountBox();
    await typeAt(w, "请检查 @");
    expect(w.get('[role="tab"]').attributes("aria-selected")).toBe("true");
    await w.get('[role="tab"]:nth-child(2)').trigger("click");
    await flushPromises();
    await w.get(".mention-browse").trigger("click");
    const picker = w.findComponent({ name: "ReferencePickerDialog" });
    picker.vm.$emit("confirm", "/work/shared assets", true);
    picker.vm.$emit("update:visible", false);
    await flushPromises();
    expect((textarea(w).element as HTMLTextAreaElement).value).toBe("请检查 ");
    expect(w.get(".mention-chip-name").text()).toBe("目录 · shared assets");
    mocks.readFileContent.mockRejectedValue(new Error("directory"));
    listDirectoryMock.mockResolvedValue([]);
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    const [, opts] = w.emitted("send-request")![0] as [string, any];
    expect(opts.additionalDirs).toEqual(["/work/shared assets"]);
    expect(opts.collaborationDirs).toEqual([]);
    expect(opts.mentions.resolved[0].path).toBe("/work/shared assets");
    expect(mocks.readFileContent.mock.calls.some(([p]) => p.endsWith("/CLAUDE.md"))).toBe(false);
  });
  it("工程候选添加协作卡片并发送工程上下文范围", async () => {
    useWorkspaces().workspaces.value = [{ key: "other", name: "/work/engine", missing: false }];
    const w = mountBox();
    await typeAt(w, "@");
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(w.get(".mention-chip-name").text()).toBe("协作工程 · engine");
    mocks.readFileContent.mockImplementation(async (p) => {
      if (p.endsWith("CLAUDE.md")) return "engine rules";
      throw new Error("directory");
    });
    listDirectoryMock.mockResolvedValue([]);
    await textarea(w).trigger("keydown", { key: "Enter" });
    await flushPromises();
    const [, opts] = w.emitted("send-request")![0] as [string, any];
    expect(opts.collaborationDirs).toEqual(["/work/engine"]);
    expect(opts.mentions.sendText).toContain("engine rules");
  });
});
