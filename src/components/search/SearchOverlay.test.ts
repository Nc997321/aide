// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";

const {
  searchInFiles,
  replaceInFilesPreview,
  applyReplacements,
  listSessions,
  findFilesByName,
  listWorkspaces,
} = vi.hoisted(() => ({
  searchInFiles: vi.fn(),
  replaceInFilesPreview: vi.fn(),
  applyReplacements: vi.fn(),
  listSessions: vi.fn(),
  findFilesByName: vi.fn(),
  listWorkspaces: vi.fn(),
}));

vi.mock("../../api", () => ({
  api: {
    searchInFiles,
    replaceInFilesPreview,
    applyReplacements,
    listSessions,
    findFilesByName,
    listWorkspaces,
  },
}));

const { openFile, openAndScrollTo, openSession } = vi.hoisted(() => ({
  openFile: vi.fn(),
  openAndScrollTo: vi.fn(),
  openSession: vi.fn(),
}));

vi.mock("../../composables/useFileViewer", () => ({
  useFileViewer: () => ({ open: openFile, openAndScrollTo }),
}));

vi.mock("../../composables/usePaneLayout", () => ({
  usePaneLayout: () => ({ openSession }),
}));

vi.mock("../fileviewer/DiffViewer.vue", () => ({
  default: { template: "<div class='diff-stub' />" },
}));

import SearchOverlay from "./SearchOverlay.vue";
import type { JumpCommand, SearchTab } from "./types";

const EMPTY = { files: [], total: 0, truncated: false };

function group(file: string, line = 1, lineText = "const foo = 1;") {
  return {
    file,
    matches: [{ file, line, column: 7, lineText, matchStart: 6, matchEnd: 9 }],
  };
}

let wrapper: VueWrapper | undefined;

async function mountOverlay(props: Record<string, unknown> = {}) {
  wrapper = mount(SearchOverlay, {
    props: { open: true, workspacePath: "/ws", commands: [], ...props },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

async function typeQuery(w: VueWrapper, value: string) {
  await w.find("input.so-input").setValue(value);
}

async function pickTab(w: VueWrapper, tab: SearchTab) {
  await w.find(`.so-tab[data-tab="${tab}"]`).trigger("click");
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  searchInFiles.mockResolvedValue(EMPTY);
  listSessions.mockResolvedValue([]);
  findFilesByName.mockResolvedValue([]);
  listWorkspaces.mockResolvedValue([]);
  replaceInFilesPreview.mockResolvedValue({ files: [], totalMatches: 0, truncated: false });
  applyReplacements.mockResolvedValue({ succeeded: [], failed: [] });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  document.body.innerHTML = "";
});

describe("SearchOverlay · 文本标签", () => {
  it("打开时输入框聚焦；输入防抖 300ms 后搜文件树，结果组头沿用 FileTypeIcon", async () => {
    vi.useFakeTimers();
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts"), group("src/b.vue", 3, "foo bar")], total: 2, truncated: false });
    const w = await mountOverlay();
    expect(document.activeElement).toBe(w.find("input.so-input").element);
    await pickTab(w, "text");

    await typeQuery(w, "foo");
    expect(searchInFiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    await flushPromises();

    expect(searchInFiles).toHaveBeenCalledWith(
      "foo",
      "/ws",
      expect.objectContaining({ useRegex: false, caseSensitive: false, wholeWord: false, fileMask: null, limit: 500 }),
    );
    expect(w.text()).toContain("src/a.ts");
    expect(w.text()).toContain("foo bar");
    // 文件图标沿用项目 FileTypeIcon（而不是浮层自绘 svg）
    expect(w.find(".sr-file-head .file-type-icon").exists()).toBe(true);
  });

  it("竞态：旧请求返回时被丢弃，只显示新结果", async () => {
    vi.useFakeTimers();
    let resolveFirst: (v: unknown) => void = () => {};
    const first = new Promise((r) => { resolveFirst = r; });
    searchInFiles
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce({ files: [group("new.ts")], total: 1, truncated: false });
    const w = await mountOverlay();
    await pickTab(w, "text");

    await typeQuery(w, "foo");
    vi.advanceTimersByTime(300);
    await flushPromises();
    await typeQuery(w, "foobar");
    vi.advanceTimersByTime(300);
    await flushPromises();
    resolveFirst({ files: [group("old.ts")], total: 1, truncated: false });
    await flushPromises();

    expect(w.text()).toContain("new.ts");
    expect(w.text()).not.toContain("old.ts");
  });

  it("点匹配行 / Enter 打开并定位到该行，浮层保持打开；Esc 关闭", async () => {
    vi.useFakeTimers();
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts")], total: 1, truncated: false });
    const w = await mountOverlay();
    await pickTab(w, "text");
    await typeQuery(w, "foo");
    vi.advanceTimersByTime(300);
    await flushPromises();

    await w.find(".sr-match-row").trigger("click");
    expect(openAndScrollTo).toHaveBeenCalledWith("/ws/src/a.ts", 1);
    expect(w.emitted("close")).toBeUndefined();

    await w.find("input.so-input").trigger("keydown", { key: "Enter" });
    expect(openAndScrollTo).toHaveBeenCalledTimes(2);
    expect(w.emitted("close")).toBeUndefined();

    await w.find("input.so-input").trigger("keydown", { key: "Escape" });
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("非法正则报错显示在结果区", async () => {
    vi.useFakeTimers();
    searchInFiles.mockRejectedValue("正则无效: ...");
    const w = await mountOverlay();
    await pickTab(w, "text");
    await typeQuery(w, "(");
    vi.advanceTimersByTime(300);
    await flushPromises();
    expect(w.find(".so-status.error").text()).toContain("正则无效");
  });

  it("替换：预览 diff → 全部应用写盘并按成功/失败汇总 toast", async () => {
    vi.useFakeTimers();
    replaceInFilesPreview.mockResolvedValue({
      files: [{ file: "src/a.ts", original: "const foo = 1;", replaced: "const bar = 1;", matchCount: 1 }],
      totalMatches: 1,
      truncated: false,
    });
    applyReplacements.mockResolvedValue({ succeeded: ["/ws/src/a.ts"], failed: [] });
    const w = await mountOverlay();
    await pickTab(w, "text");
    await typeQuery(w, "foo");
    vi.advanceTimersByTime(300);
    await flushPromises();

    await w.find(".so-mode-btn").trigger("click");
    await w.find('input[placeholder*="替换内容"]').setValue("bar");
    await w.find(".so-preview-btn").trigger("click");
    await flushPromises();

    expect(replaceInFilesPreview).toHaveBeenCalledWith("foo", "bar", "/ws", expect.objectContaining({ limit: 500 }));
    expect(w.find(".rp-file").text()).toContain("a.ts");
    expect(w.find(".rp-file .file-type-icon").exists()).toBe(true);
    expect(w.find(".diff-stub").exists()).toBe(true);

    await w.find(".so-apply-btn").trigger("click");
    await flushPromises();
    expect(applyReplacements).toHaveBeenCalledWith([{ path: "/ws/src/a.ts", content: "const bar = 1;" }]);
    expect(w.text()).toContain("已替换 1 个文件");
  });

  it("顶部标签顺序为 所有/会话/操作/文件；默认选中「所有」；无工作区时「文件」禁用", async () => {
    const w = await mountOverlay({ workspacePath: "" });
    const tabs = w.findAll(".so-tab");
    expect(tabs.map((t) => t.text())).toEqual(["所有", "会话", "操作", "文件"]);
    expect(tabs[0].classes()).toContain("active");
    expect(w.find('.so-tab[data-tab="text"]').attributes("disabled")).toBeDefined();
  });
});

describe("SearchOverlay · 分类标签与快速结果", () => {
  const command = (action: () => void): JumpCommand => ({
    id: "cmd-terminal",
    label: "打开终端",
    description: "在当前组新开一张终端中标签",
    icon: "terminal",
    action,
  });

  it("默认打开即「所有」标签：空查询展示最近访问（含操作）；Esc 直接关闭浮层", async () => {
    const w = await mountOverlay({ commands: [command(vi.fn())] });
    expect(w.find(".so-tab.active").text()).toBe("所有");
    expect(w.find(".jr-label").text()).toBe("打开终端");
    // 「所有」标签下不显示文本搜索选项，切到「文本」才出现
    expect(w.find(".so-toggles").exists()).toBe(false);

    await w.find("input.so-input").trigger("keydown", { key: "Escape" });
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("「所有」合并快速结果与文本匹配；「文本」同时搜文件名与内容，且只保留文件项", async () => {
    vi.useFakeTimers();
    findFilesByName.mockResolvedValue(["/ws/src/Foo.ts"]);
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts")], total: 1, truncated: false });
    listSessions.mockResolvedValue([{ id: "s-1", name: "Foo 会话", timestamp: Date.now() }]);
    const w = await mountOverlay({ commands: [command(vi.fn())] });

    await typeQuery(w, "Foo");
    vi.advanceTimersByTime(300);
    await flushPromises();
    expect(w.find(".jr-row .file-type-icon").exists()).toBe(true);
    expect(w.find(".sr-match-row").exists()).toBe(true);
    expect(w.find(".so-subhead").text()).toBe("文本匹配");
    expect(w.find(".so-foot-count").text()).toContain("文本匹配");

    await pickTab(w, "text");
    vi.advanceTimersByTime(300);
    await flushPromises();
    // 文件名段在前、文本匹配段在后；会话不进「文本」标签
    expect(w.find(".jr-section").text()).toBe("文件名");
    expect(w.find(".jr-row").exists()).toBe(true);
    expect(w.find(".sr-match-row").exists()).toBe(true);
    expect(w.text()).not.toContain("Foo 会话");
    expect(w.find(".so-foot-count").text()).toContain("文件名匹配");
    expect(w.find(".so-foot-count").text()).toContain("处匹配");
  });

  it("「会话」标签只保留会话项", async () => {
    vi.useFakeTimers();
    findFilesByName.mockResolvedValue(["/ws/src/Foo.ts"]);
    listSessions.mockResolvedValue([{ id: "s-1", name: "Foo 会话", timestamp: Date.now() }]);
    const w = await mountOverlay({ commands: [command(vi.fn())] });

    await pickTab(w, "sessions");
    await typeQuery(w, "Foo");
    vi.advanceTimersByTime(150);
    await flushPromises();
    expect(w.find(".jr-row").exists()).toBe(true);
    expect(w.text()).toContain("Foo 会话");
    expect(w.find(".jr-row .file-type-icon").exists()).toBe(false);
  });

  it("「文本」标签才显示 Aa/ab/.*/掩码/替换选项，且切换后沿用当前查询", async () => {
    vi.useFakeTimers();
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts")], total: 1, truncated: false });
    const w = await mountOverlay();
    await pickTab(w, "text");
    expect(w.find(".so-toggles").exists()).toBe(true);
    await typeQuery(w, "foo");
    vi.advanceTimersByTime(300);
    await flushPromises();
    expect(searchInFiles).toHaveBeenCalled();
  });

  it("「文本」标签可切换搜索的工作区：默认当前工作区，下拉列已登记工作区，切换后按目标根目录搜索并打开文件", async () => {
    vi.useFakeTimers();
    listWorkspaces.mockResolvedValue([
      { key: "k1", name: "/ws", missing: false },
      { key: "k2", name: "/other", missing: false },
    ]);
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts")], total: 1, truncated: false });
    const w = await mountOverlay();
    await pickTab(w, "text");
    await flushPromises();
    expect(w.find(".so-ws-chip").text()).toContain("ws");

    await w.find(".so-ws-chip").trigger("click");
    const opts = w.findAll(".so-ws-opt");
    expect(opts.map((o) => o.text())).toEqual([expect.stringContaining("/ws"), expect.stringContaining("/other")]);
    expect(opts[0].text()).toContain("当前");
    await opts[1].trigger("click");

    expect(w.find(".so-ws-menu").exists()).toBe(false);
    expect(w.find(".so-ws-chip").text()).toContain("other");

    await typeQuery(w, "foo");
    vi.advanceTimersByTime(300);
    await flushPromises();
    expect(searchInFiles).toHaveBeenCalledWith("foo", "/other", expect.objectContaining({ limit: 500 }));
    expect(findFilesByName).toHaveBeenCalledWith("foo", "/other", 50);

    await w.find(".sr-match-row").trigger("click");
    expect(openAndScrollTo).toHaveBeenCalledWith("/other/src/a.ts", 1);
  });

  it("工作区下拉在 Esc 时先收起菜单，再按 Esc 才关浮层", async () => {
    const w = await mountOverlay();
    await pickTab(w, "text");
    await w.find(".so-ws-chip").trigger("click");
    expect(w.find(".so-ws-menu").exists()).toBe(true);
    await w.find("input.so-input").trigger("keydown", { key: "Escape" });
    expect(w.find(".so-ws-menu").exists()).toBe(false);
    expect(w.emitted("close")).toBeUndefined();
    await w.find("input.so-input").trigger("keydown", { key: "Escape" });
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("输入过滤命令，Enter 执行并关闭浮层", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const w = await mountOverlay({ commands: [command(run)] });

    await typeQuery(w, "终端");
    vi.advanceTimersByTime(150);
    await flushPromises();
    expect(w.find(".jr-label").text()).toBe("打开终端");

    await w.find("input.so-input").trigger("keydown", { key: "Enter" });
    expect(run).toHaveBeenCalledOnce();
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("文件结果沿用 FileTypeIcon，Enter 打开文件并关闭", async () => {
    vi.useFakeTimers();
    findFilesByName.mockResolvedValue(["/ws/src/Foo.vue"]);
    const w = await mountOverlay();

    await typeQuery(w, "Foo");
    vi.advanceTimersByTime(150);
    await flushPromises();

    expect(findFilesByName).toHaveBeenCalledWith("Foo", "/ws", 50);
    expect(w.find(".jr-row .file-type-icon").exists()).toBe(true);
    await w.find("input.so-input").trigger("keydown", { key: "Enter" });
    expect(openFile).toHaveBeenCalledWith("/ws/src/Foo.vue");
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("会话结果打开会话", async () => {
    vi.useFakeTimers();
    listSessions.mockResolvedValue([{ id: "s-1", name: "修复终端标题", timestamp: Date.now() }]);
    const w = await mountOverlay();

    await typeQuery(w, "终端");
    vi.advanceTimersByTime(150);
    await flushPromises();
    await w.find(".jr-row").trigger("click");
    expect(openSession).toHaveBeenCalledWith("s-1");
  });

  it("「所有」按名字/路径搜已登记工作区并置顶，Enter 请求切换并关闭浮层", async () => {
    vi.useFakeTimers();
    listWorkspaces.mockResolvedValue([
      { key: "k1", name: "/ws/aide", missing: false },
      { key: "k2", name: "/other/backend", missing: false },
      { key: "k3", name: "/ws/aide-gone", missing: true },
    ]);
    const w = await mountOverlay();

    await typeQuery(w, "aide");
    vi.advanceTimersByTime(150);
    await flushPromises();

    expect(w.findAll(".jr-section")[0].text()).toBe("项目");
    const rows = w.findAll(".jr-row");
    // 命中名字的已登记工作区；目录不存在的跳过
    expect(rows.map((r) => r.find(".jr-label").text())).toEqual(["aide"]);
    expect(rows[0].text()).toContain("/ws/aide");
    expect(rows[0].find(".jr-kind").text()).toBe("项目");

    await w.find("input.so-input").trigger("keydown", { key: "Enter" });
    expect(w.emitted("open-workspace")).toEqual([[{ wsKey: "k1" }]]);
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("工作区结果只在「所有」出现，切到「会话」标签不混入", async () => {
    vi.useFakeTimers();
    listWorkspaces.mockResolvedValue([{ key: "k1", name: "/ws/aide", missing: false }]);
    const w = await mountOverlay();

    await typeQuery(w, "aide");
    vi.advanceTimersByTime(150);
    await flushPromises();
    expect(w.find(".jr-row").exists()).toBe(true);

    await pickTab(w, "sessions");
    vi.advanceTimersByTime(150);
    await flushPromises();
    expect(w.find(".jr-row").exists()).toBe(false);
  });
});
