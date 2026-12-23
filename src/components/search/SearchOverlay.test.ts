// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";

const { searchInFiles, replaceInFilesPreview, applyReplacements, listSessions, findFilesByName } =
  vi.hoisted(() => ({
    searchInFiles: vi.fn(),
    replaceInFilesPreview: vi.fn(),
    applyReplacements: vi.fn(),
    listSessions: vi.fn(),
    findFilesByName: vi.fn(),
  }));

vi.mock("../../api", () => ({
  api: { searchInFiles, replaceInFilesPreview, applyReplacements, listSessions, findFilesByName },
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
import type { JumpCommand } from "./types";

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

async function pickScope(w: VueWrapper, scope: "workspace" | "jump") {
  await w.find(".so-scope-chip").trigger("click");
  await w.find(`.so-scope-opt[data-scope="${scope}"]`).trigger("click");
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  searchInFiles.mockResolvedValue(EMPTY);
  listSessions.mockResolvedValue([]);
  findFilesByName.mockResolvedValue([]);
  replaceInFilesPreview.mockResolvedValue({ files: [], totalMatches: 0, truncated: false });
  applyReplacements.mockResolvedValue({ succeeded: [], failed: [] });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  document.body.innerHTML = "";
});

describe("SearchOverlay · 文件树档", () => {
  it("打开时输入框聚焦；输入防抖 300ms 后搜文件树，结果组头沿用 FileTypeIcon", async () => {
    vi.useFakeTimers();
    searchInFiles.mockResolvedValue({ files: [group("src/a.ts"), group("src/b.vue", 3, "foo bar")], total: 2, truncated: false });
    const w = await mountOverlay();
    expect(document.activeElement).toBe(w.find("input.so-input").element);
    await pickScope(w, "workspace");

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
    await pickScope(w, "workspace");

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
    await pickScope(w, "workspace");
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
    await pickScope(w, "workspace");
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
    await pickScope(w, "workspace");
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

  it("默认第一档是「快速打开」；无工作区时「文件树」选项禁用", async () => {
    const w = await mountOverlay({ workspacePath: "" });
    expect(w.find(".so-scope-chip").text()).toContain("快速打开");
    await w.find(".so-scope-chip").trigger("click");
    const wsOpt = w.find('.so-scope-opt[data-scope="workspace"]');
    expect(wsOpt.attributes("disabled")).toBeDefined();
  });
});

describe("SearchOverlay · 快速打开档", () => {
  const command = (action: () => void): JumpCommand => ({
    id: "cmd-terminal",
    label: "打开终端",
    description: "在当前组新开一张终端中标签",
    icon: "terminal",
    action,
  });

  it("默认打开即快速打开档：菜单顺序快速打开在前，空查询展示最近访问（含命令）；Esc 先关菜单再关浮层", async () => {
    const w = await mountOverlay({ commands: [command(vi.fn())] });
    expect(w.find(".so-scope-chip").text()).toContain("快速打开");
    expect(w.find(".jr-label").text()).toBe("打开终端");

    await w.find(".so-scope-chip").trigger("click");
    expect(w.find(".so-scope-menu").exists()).toBe(true);
    const opts = w.findAll(".so-scope-opt");
    expect(opts[0].text()).toContain("快速打开");
    expect(opts[1].text()).toContain("文件树");

    await w.find("input.so-input").trigger("keydown", { key: "Escape" });
    expect(w.find(".so-scope-menu").exists()).toBe(false);
    expect(w.emitted("close")).toBeUndefined();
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
});
