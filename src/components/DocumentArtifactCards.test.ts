// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { open, openHtml } = vi.hoisted(() => ({ open: vi.fn(async () => {}), openHtml: vi.fn(async () => {}) }));
vi.mock("@/composables/useFileViewer", () => ({ useFileViewer: () => ({ open }) }));
vi.mock("@/composables/useOpenHtml", () => ({ openHtmlInBuiltinBrowser: openHtml }));
import DocumentArtifactCards from "./DocumentArtifactCards.vue";

describe("文档成果卡片", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    open.mockResolvedValue(undefined);
    openHtml.mockResolvedValue(undefined);
  });
  it("标题摘要按纯文本展示，点击复用准确路径的文件弹窗", async () => {
    const w = mount(DocumentArtifactCards, { props: {
      workspacePath: "/project",
      documents: [{ version: 1, path: "docs/设计 方案.md", title: "<b>方案</b>", summary: "<script>bad()</script>" }],
    } });
    expect(w.text()).toContain("<b>方案</b>");
    expect(w.find("script").exists()).toBe(false);
    expect(w.text()).not.toContain("已写入");
    await w.get("button").trigger("click");
    expect(open).toHaveBeenCalledWith("/project/docs/设计 方案.md", { refreshIfClean: true });
    w.unmount();
  });

  it("缺少会话工作区时不把相对路径交给活动工作区", async () => {
    const w = mount(DocumentArtifactCards, { props: { documents: [{ version: 1, path: "docs/a.md", title: "方案" }] } });
    await w.get("button").trigger("click");
    expect(open).not.toHaveBeenCalled();
    expect(w.get('[role="alert"]').text()).toContain("工作区");
    w.unmount();
  });

  it("绝对路径无需工作区，异常明确显示", async () => {
    open.mockRejectedValueOnce(new Error("read failed"));
    const w = mount(DocumentArtifactCards, { props: { documents: [{ version: 1, path: "/project/a.md", title: "方案" }] } });
    await w.get("button").trigger("click");
    expect(open).toHaveBeenCalledWith("/project/a.md", { refreshIfClean: true });
    expect(w.get('[role="alert"]').text()).toContain("read failed");
    w.unmount();
  });

  it("HTML 卡片走内置浏览器打开，不弹文件弹窗", async () => {
    const w = mount(DocumentArtifactCards, { props: {
      workspacePath: "/project",
      documents: [{ version: 1, path: "docs/prototypes/a.html", title: "原型" }],
    } });
    expect(w.text()).toContain("HTML · 在浏览器中打开");
    await w.get("button").trigger("click");
    expect(openHtml).toHaveBeenCalledWith("/project/docs/prototypes/a.html");
    expect(open).not.toHaveBeenCalled();
    w.unmount();
  });

  it("Markdown、纯文本与 HTML 的图标和类型标签各不相同", () => {
    const paths = ["docs/a.md", "notes.txt", "docs/a.html"];
    const w = mount(DocumentArtifactCards, { props: {
      documents: paths.map((path, i) => ({ version: 1, path, title: `文档${i}` })),
    } });
    const labels = w.findAll(".document-artifact-kind").map((el) => el.text());
    expect(labels).toEqual(["Markdown · 打开文档", "纯文本 · 打开文档", "HTML · 在浏览器中打开"]);
    const icons = w.findAll(".document-artifact-icon svg").map((svg) => svg.findAll("path").map((p) => p.attributes("d")).join("|"));
    expect(new Set(icons).size).toBe(3);
    w.unmount();
  });
});
