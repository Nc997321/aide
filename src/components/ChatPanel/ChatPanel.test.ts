// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { notePlanDelegation, __resetSubsessionsForTest, useSubsessions } from "@aide/sdk/composables/useSubsessions";
import { handleChatEvent } from "@aide/sdk/composables/useChatSession/events";
import { sessionPagination } from "@aide/sdk/composables/useChatSession/state";
import type { ProviderConfig, ProviderModelMappings } from "@/types";

// ── Tauri（useChatSession 模块级 import 需要）──
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

// ── api mock：sessionModel/sessionProvider 受控；其余方法返回安全默认 ──
const sessionModelMock = vi.fn<(id: string) => Promise<string | null>>();
const sessionProviderMock = vi.fn<(id: string) => Promise<string | null>>();
// 权限快照/批量写入桩（usePermissionRememberContext 消费；「允许并记住」用例 override 返回值）
const permGetMock = vi.fn(async () => ({ revision: 0, scopes: [], rules: [] }));
const permCreateManyMock = vi.fn(async () => ({ revision: 1, scopes: [], rules: [] }));
// toast 桩共享引用（「允许并记住」落盘回执文案断言用）
const showToastMock = vi.fn();
vi.mock("@aide/sdk/api", () => ({
  api: new Proxy(
    {
      sessionModel: (id: string) => sessionModelMock(id),
      sessionProvider: (id: string) => sessionProviderMock(id),
      setSessionModel: vi.fn(async () => undefined),
      setSessionProvider: vi.fn(async () => undefined),
      sessionEffort: vi.fn(async () => null),
      setSessionEffort: vi.fn(async () => undefined),
      getDefaultModels: vi.fn(async () => []),
      getDefaultPermissionModes: vi.fn(async () => [{ value: "auto", displayName: "自动模式" }]),
      scanPluginSkills: vi.fn(async () => []),
      readFileContent: vi.fn(async () => ""),
    },
    { get: (t, k) => (typeof k === "string" && k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => undefined)) },
  ),
}));
vi.mock("@/api/permissions", () => ({
  permissionsApi: {
    get: (project?: string) => permGetMock(project),
    createMany: (scope: string, rules: unknown[], project?: string) =>
      permCreateManyMock(scope, rules, project),
  },
}));

// ── 其余 composable stub（ChatPanel onMounted/watch 依赖）──
// 形状必须与 useChatScroll 的返回值一致（行模型：rows/landing——ramp 时代是
// visibleRows/ramping，已拆；stub 落后会让「组件拿到的字段名写错」这类回归静默通过）
vi.mock("../../composables/useChatScroll", () => ({
  useChatScroll: () => ({
    scrollEl: null, contentEl: null, rows: [], landing: false, restoring: false,
    onScroll: vi.fn(), jumpToBottom: vi.fn(), farFromBottom: false,
    newWhileAway: false, expandOlderAnchored: vi.fn(), restoreAnchored: vi.fn(),
    expandLiveAnchored: vi.fn(),
  }),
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
vi.mock("../../composables/useModal", () => ({ useModal: () => ({ confirm: vi.fn(async () => true), choice: vi.fn(async () => "cancel"), notice: vi.fn(async () => undefined) }) }));
vi.mock("../../composables/useToast", () => ({ useToast: () => ({ toastState: { visible: false, text: "", kind: "info" }, showToast: showToastMock }) }));
vi.mock("../../composables/useMentionInserter", () => ({ useMentionInserter: () => ({ pending: { value: null }, insertMention: vi.fn(), consumeMention: vi.fn() }) }));
vi.mock("../../composables/useInlineMention", () => ({ useInlineMention: () => ({ onInput: vi.fn(), scan: vi.fn() }) }));
vi.mock("../../composables/useChatPaneWidth", () => ({ setChatPaneRect: vi.fn() }));
vi.mock("../../composables/useFileClipboard", () => ({ peekFileClipboard: () => null, clearFileClipboard: vi.fn() }));
// AppLogo 导入 /icon.png（vite 公共资源）在 jsdom 下会崩，stub 掉。
vi.mock("../AppLogo.vue", () => ({ default: { name: "AppLogo", template: "<div class='app-logo-stub' />" } }));
// 同样隔离思考标记的公共 PNG 资源，面板测试不验证图像绘制。
vi.mock("../activity/ThinkingMark.vue", () => ({ default: { template: "<span />" } }));

// 结算卡在本文件里换成薄壳：接线要验的是"注入了 feed 才渲染、且喂进去的是这份 feed"，
// 卡片内部的形态归 TurnChangeCard.test.ts。壳也顺带挡住卡片那串 composable 依赖。
vi.mock("./TurnChangeCard.vue", () => ({
  default: {
    name: "TurnChangeCard",
    props: { feed: { type: Object, required: true }, sessionId: { type: String, required: false, default: null } },
    template: "<div class='tf-stub' :data-sid='sessionId' />",
  },
}));

import ChatPanel from "./ChatPanel.vue";
import { TURN_CHANGES_KEY } from "./turnChanges";
import { useSessionProviders } from "../../composables/useSessionProviders";
import { useProviders } from "../../composables/useProviders";
import { __resetUsageTipsForTest } from "../../composables/useUsageTips";
import { __resetComposerDraftsForTest } from "@aide/sdk/composables/useComposerDrafts";
// 输入框草稿是模块级、按会话 / 空白键自持：每条用例收尾清掉，免得上一条写的字留到下一条
afterEach(() => __resetComposerDraftsForTest());

const emptyMappings = (): ProviderModelMappings => ({
  anthropicModel: "", defaultOpusModel: "", defaultSonnetModel: "", defaultHaikuModel: "", subagent: "",
});
function makeProvider(id: string, model: string, knownModels: string[]): ProviderConfig {
  return {
    id, kind: "custom", name: id, icon: "provider", baseUrl: "",
    apiKeyConfigured: false, authTokenConfigured: false, model, modelMappings: emptyMappings(),
    effortLevel: "", autoCompactWindow: "", autocompactPctOverride: "", maxContextTokens: "", knownModels,
  };
}
const PROVIDER_P = makeProvider("p_test", "kimi", ["kimi", "deepseek"]);

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: null,
    messages: [],
    isBusy: false,
    models: [],
    currentModel: "",
    currentEffort: "",
    permissionModes: [{ value: "auto", displayName: "自动模式" }],
    currentPermissionMode: "auto",
    focused: true,
    // 子代理 dock 的数据源（PaneGroup 恒传）——不传会触发「缺少必需 prop」告警
    subagents: [],
    subagentDockOpen: false,
    ...overrides,
  };
}

/** 让 watcher 的 async restore（refreshLastUsed/restoreBinding await api）跑完。 */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

/** 模型 · 档位合一选择器（单行输入框，2026-10-16）。 */
function pickerOf(wrapper: VueWrapper) {
  return wrapper.findComponent({ name: "ModelEffortPicker" });
}
/** 取当前显示的模型。 */
function modelValueOf(wrapper: VueWrapper): string {
  const p = pickerOf(wrapper);
  return p.exists() ? ((p.props("model") as string) ?? "") : "";
}
function permValueOf(wrapper: VueWrapper): string {
  const stubs = wrapper.findAllComponents({ name: "ThemedSelect" });
  const perm = stubs.find((s) => s.props("title") === "权限模式");
  return (perm?.props("modelValue") as string) ?? "";
}
function effortValueOf(wrapper: VueWrapper): string {
  const p = pickerOf(wrapper);
  return p.exists() ? ((p.props("effort") as string) ?? "") : "";
}

describe("ChatPanel 跨会话串修复", () => {
  beforeEach(() => {
    __resetSubsessionsForTest();
    sessionModelMock.mockReset();
    sessionProviderMock.mockReset();
    // 默认返回 null（无持久化），用例可 override；避免 api.sessionProvider() 返回 undefined 炸 .catch
    sessionModelMock.mockResolvedValue(null);
    sessionProviderMock.mockResolvedValue(null);
    // 清 useSessionProviders / useProviders 模块级单例
    const { providers, setProvider } = useSessionProviders();
    for (const k of Object.keys(providers)) delete providers[k];
    setProvider("A", "p_test");
    setProvider("B", "p_test");
    const prov = useProviders();
    prov.__resetForTest();
    prov.allProviders.value = [PROVIDER_P];
    prov.activeProviderId.value = "p_test";
  });

  it("计划交接显示子会话实际任务，按钮打开现有子会话面板", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", tasks: [{ id: "old", subject: "旧计划", status: "completed" }] }) });
    notePlanDelegation("A", "preparing");
    await flush();
    expect(wrapper.text()).toContain("正在整理交接");
    expect(wrapper.findComponent({ name: "TaskListPanel" }).exists()).toBe(false);
    handleChatEvent({ type: "tasks_update", session_id: "child-plan", tasks: [{ id: "new", subject: "执行修改", status: "in_progress" }] });
    notePlanDelegation("A", "spawned", "child-plan");
    await flush();
    expect(wrapper.findComponent({ name: "TaskListPanel" }).props("tasks")).toEqual([{ id: "new", subject: "执行修改", status: "in_progress" }]);
    await wrapper.get(".plan-delegation-link").trigger("click");
    expect(useSubsessions().drawerOpen.A).toBe(true);
    wrapper.unmount();
  });

  it("模型：同供应商两个存活会话（currentModel 都是 Claude 别名，不在真实列表），切 A→B 显示 B 的 remembered，不串 A", async () => {
    sessionProviderMock.mockImplementation(async () => "p_test");
    sessionModelMock.mockImplementation(async (id) => (id === "A" ? "kimi" : id === "B" ? "deepseek" : null));

    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentModel: "haiku" }) });
    await flush()
    expect(modelValueOf(wrapper)).toBe("kimi"); // A 的 remembered

    await wrapper.setProps({ sessionId: "B", currentModel: "haiku" });
    await flush()
    // 关键：旧实现把 A 的 "kimi" 当 existing 留下（跨会话串）；修复后恢复 B 的 "deepseek"
    expect(modelValueOf(wrapper)).toBe("deepseek");

    wrapper.unmount();
  });

  it("权限模式：两会话 currentPermissionMode 同值（都 auto），A 用户改下拉到 manual 后切 B，B 显示 auto 不串", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentPermissionMode: "auto" }) });
    await flush()
    // 模拟用户在 A 把下拉改成 manual（selectedPermissionMode 本地值）
    const permStub = wrapper.findAllComponents({ name: "ThemedSelect" }).find((s) => s.props("title") === "权限模式");
    permStub?.vm.$emit("update:modelValue", "manual");
    await nextTick();
    expect(permValueOf(wrapper)).toBe("manual");

    // 切到 B：B 的 currentPermissionMode 也是 auto（同值，currentPermissionMode watcher 不触发）
    await wrapper.setProps({ sessionId: "B", currentPermissionMode: "auto" });
    await flush()
    // 修复后 sessionId watcher 每次切换都重置 → 从 B 的 currentPermissionMode 落 auto
    expect(permValueOf(wrapper)).toBe("auto");

    wrapper.unmount();
  });

  it("effort：A 存活 currentEffort=max，B 存活 currentEffort=low（未持久化），切 B 显示 low，不串 A 的 max 也不退 providerDefault", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentEffort: "max" }) });
    await flush()
    expect(effortValueOf(wrapper)).toBe("max");

    await wrapper.setProps({ sessionId: "B", currentEffort: "low" });
    await flush()
    expect(effortValueOf(wrapper)).toBe("low");

    wrapper.unmount();
  });

  it("effort：均衡档可选，切换与 sidecar 回显都保留 medium", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentEffort: "high" }) });
    await flush();
    const picker = pickerOf(wrapper);
    expect(picker.props("efforts")).toContainEqual({ value: "medium", label: "均衡" });

    picker.vm.$emit("update:effort", "medium");
    await nextTick();
    expect(wrapper.emitted("set-effort")?.at(-1)).toEqual(["medium"]);
    expect(effortValueOf(wrapper)).toBe("medium");

    await wrapper.setProps({ currentEffort: "medium" });
    await flush();
    expect(effortValueOf(wrapper)).toBe("medium");
    wrapper.unmount();
  });

  it("发送门控改为供应商+模型两维：同会话切换模型后发送会弹确认（2026-09-08 修订；模型维度的「上次发送基线对比」现仅用于发送门控）", async () => {
    // drift mock 反映「基线 kimi，用户切换 deepseek」：供应商维度无漂移（都 p_test），
    // 模型维度漂移。基线侧 last=null/lastModel="kimi"——盘上只记了模型没记供应商的
    // 老数据场景，验证 dialog 文案不再出现「未记录」。
    const driftMock = vi.fn(async () => ({
      providerDrift: false,
      modelDrift: true,
      lastProvider: null,
      lastModel: "kimi",
    }));
    const api = (await import("@aide/sdk/api")).api as unknown as {
      sessionIdentityDrift: typeof driftMock;
    };
    api.sessionIdentityDrift = driftMock;

    sessionProviderMock.mockImplementation(async () => "p_test");
    sessionModelMock.mockImplementation(async () => "kimi");
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentModel: "haiku", isBusy: false }) });
    await flush();
    expect(modelValueOf(wrapper)).toBe("kimi"); // 恢复身份

    // 用户切换模型到 deepseek：仅模型漂移，弹「模型变更」确认形态
    pickerOf(wrapper).vm.$emit("update:model", "deepseek");
    await nextTick();
    expect(modelValueOf(wrapper)).toBe("deepseek");

    await wrapper.find("textarea").setValue("hello");
    await wrapper.find("textarea").trigger("keydown", { key: "Enter" });
    await flush();
    expect(wrapper.emitted("send")).toBeFalsy(); // 门控拦截，尚未真发
    const pd = wrapper.findComponent({ name: "PermissionDialog" });
    const input = (pd?.props("permission") as { input: { title: string; chip: string; question: string; info: string } } | null)?.input;
    expect(input?.name === undefined || true).toBe(true); // 形状断言在下
    expect(pd?.props("permission") as { name: string } | null).toMatchObject({ name: "__sendConfirm__" });
    expect(input).toMatchObject({
      chip: "模型变更",
      // 旧实现会渲染 "原 未记录/kimi"——自相矛盾。新规则 providerDrift=false ⟹ 旧供应商取当前
      question: "将以 p_test/deepseek 发送（原 p_test/kimi）",
      info: "供应商仍是 p_test，仅模型由 kimi 改为 deepseek。确认后模型选择会写入会话记录。",
    });

    wrapper.unmount();
  });
});

describe("ChatPanel — 允许并记住上下文（usePermissionRememberContext 接线）", () => {
  const localScope = { scope: "local", editable: true, reason: "", storagePath: null, description: "" };
  const viewWith = (rules: unknown[]) => ({ revision: 1, scopes: [localScope], rules });
  const allowRuleBash = (value: string) => ({
    id: `r-${value}`,
    scope: "local",
    order: 0,
    effect: "allow",
    tool: "Bash",
    matcher: { kind: "bash", mode: "prefix", value },
    source: { label: "test", readOnly: false },
  });
  const chainPermission = () => ({
    id: "p1",
    name: "Bash",
    input: { command: 'cd "C:/x" && cargo check 2>&1 | tail -30' },
  });

  /** mount + flush 到快照就绪。 */
  async function mountWithPermission() {
    const wrapper = mount(ChatPanel, {
      props: baseProps({ permission: chainPermission(), workspacePath: "C:/ws" }),
    });
    await flush();
    return wrapper;
  }

  beforeEach(() => {
    permGetMock.mockReset().mockImplementation(async () => viewWith([allowRuleBash("cd"), allowRuleBash("tail")]));
    permCreateManyMock.mockReset().mockImplementation(async () => viewWith([]));
    showToastMock.mockClear();
  });

  it("权限请求挂起 → 快照就绪，弹窗收到 ready 上下文（rules 透传、scope=local）", async () => {
    const wrapper = await mountWithPermission();
    const ctx = wrapper.findComponent({ name: "PermissionDialog" }).props("rememberContext");
    expect(ctx).toEqual({
      status: "ready",
      rules: [allowRuleBash("cd"), allowRuleBash("tail")],
      scope: "local",
    });
    wrapper.unmount();
  });

  it("点「允许并记住」：预览只列未覆盖段（cargo check），createMany 收到该段 + 成功 toast", async () => {
    const wrapper = await mountWithPermission();
    // 预览行：cd/tail 已被宽规则覆盖 → 只剩 cargo check 一行
    const inputs = wrapper.findAll(".perm-remember-value");
    expect(inputs).toHaveLength(1);
    expect((inputs[0].element as HTMLInputElement).value).toBe("cargo check");

    await wrapper.get('[data-action="remember"]').trigger("click");
    await flush();

    // 落盘前现拉（get 共两次：快照 1 + persist 1），写入钉在弹窗会话工作区
    expect(permGetMock).toHaveBeenCalledTimes(2);
    expect(permCreateManyMock).toHaveBeenCalledWith(
      "local",
      [
        {
          effect: "allow",
          tool: "Bash",
          matcher: { kind: "bash", mode: "prefix", value: "cargo check" },
        },
      ],
      "C:/ws",
    );
    expect(showToastMock).toHaveBeenCalledWith(
      expect.stringContaining("已记住到本项目本地"),
      "success",
    );
    wrapper.unmount();
  });

  it("挂起期间规则库新增等价规则 → 落盘时现拉发现已覆盖：不写入 + 无需重复记住 toast", async () => {
    // get#1（弹窗快照）：库里有 cd/tail 宽规则 → 预览只剩 cargo check；
    // get#2（persist 现拉）：挂起期间别处已写入 cargo check 等价规则 → all-covered
    let call = 0;
    permGetMock.mockImplementation(async () => {
      call++;
      const base = [allowRuleBash("cd"), allowRuleBash("tail")];
      return viewWith(call === 1 ? base : [...base, allowRuleBash("cargo check")]);
    });
    const wrapper = await mountWithPermission();
    expect(wrapper.findAll(".perm-remember-value")).toHaveLength(1);

    await wrapper.get('[data-action="remember"]').trigger("click");
    await flush();

    expect(permGetMock).toHaveBeenCalledTimes(2);
    expect(permCreateManyMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith("现有规则已放行同类调用，无需重复记住", "success");
    wrapper.unmount();
  });
});

describe("ChatPanel — 档位跟随模式（日常 / 工程）", () => {
  beforeEach(() => {
    sessionModelMock.mockReset();
    sessionProviderMock.mockReset();
    sessionModelMock.mockResolvedValue(null);
    sessionProviderMock.mockResolvedValue(null);
    const { providers, setProvider } = useSessionProviders();
    for (const k of Object.keys(providers)) delete providers[k];
    setProvider("A", "p_test");
    setProvider("B", "p_test");
    const prov = useProviders();
    prov.__resetForTest();
    // 实机配置同款：活动供应商 effortLevel=MAX → provider 默认档位是「极致」
    prov.allProviders.value = [{ ...PROVIDER_P, effortLevel: "MAX" }];
    prov.activeProviderId.value = "p_test";
  });

  it("零 tab 欢迎态：日常默认「快速」，切到工程落回 provider 默认「极致」（此前停在快速），来回切对称", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "daily" }) });
    await flush();
    expect(effortValueOf(wrapper)).toBe("low");

    await wrapper.setProps({ mode: "project" });
    await flush();
    expect(effortValueOf(wrapper)).toBe("max");

    await wrapper.setProps({ mode: "daily" });
    await flush();
    expect(effortValueOf(wrapper)).toBe("low");

    wrapper.unmount();
  });

  it("hero 上手选过档位，切模式仍按模式重算（pre-send 语境，模式赢）", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "daily" }) });
    await flush();
    pickerOf(wrapper).vm.$emit("update:effort", "max");
    await nextTick();
    expect(effortValueOf(wrapper)).toBe("max");

    await wrapper.setProps({ mode: "project" });
    await flush();
    // 工程默认也是 max（provider 配置），换一条反向路径验：日常把它按回 low
    await wrapper.setProps({ mode: "daily" });
    await flush();
    expect(effortValueOf(wrapper)).toBe("low");

    wrapper.unmount();
  });

  it("存活会话不归模式管：mode 变化不覆盖会话坐实的 currentEffort", async () => {
    sessionProviderMock.mockImplementation(async () => "p_test");
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", currentEffort: "max" }) });
    await flush();
    expect(effortValueOf(wrapper)).toBe("max");

    await wrapper.setProps({ mode: "daily" });
    await flush();
    expect(effortValueOf(wrapper)).toBe("max");

    wrapper.unmount();
  });
});

describe("ChatPanel — 回合结算卡的接线", () => {
  const feed = { sid: "s1", rounds: [], revertSingleFile: async () => {} };

  it("没有 feed（非桌面宿主 / 测试）→ 整块不渲染", () => {
    const w = mount(ChatPanel, { props: baseProps({ sessionId: "s1" }) });
    expect(w.find(".tf-stub").exists()).toBe(false);
  });

  it("注入了 feed → 渲染在消息流行末，并把 feed 与本面板会话一起交给卡片", () => {
    const w = mount(ChatPanel, {
      props: baseProps({ sessionId: "s1" }),
      global: { provide: { [TURN_CHANGES_KEY]: ref(feed) } },
    });
    const stub = w.get(".tf-stub");
    expect(stub.attributes("data-sid")).toBe("s1");
    expect(w.findComponent({ name: "TurnChangeCard" }).props("feed")).toEqual(feed);
    // 位置：消息流行末（v-for 之后、内容盒之内）
    expect(w.get(".chat-messages-body").element.lastElementChild?.classList.contains("tf-stub")).toBe(true);
  });
});
describe("ChatPanel — 「正在思考」旁的小提示轮播", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    __resetUsageTipsForTest();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // 提示宿主有两处：消息流末尾的 ThinkingLine（有活动 chip 时）与底部 ActivityStrip（无 chip 时）。
  // 出场/轮换逻辑在 ChatPanel 里与宿主无关，测试只关心「这条提示在不在」。
  const TIP_SEL = ".tline .usage-tip-body, .astrip .usage-tip-body";
  const tipText = (w: VueWrapper) => {
    const el = w.find(TIP_SEL);
    return el.exists() ? el.text() : null;
  };

  it("思考满 3 秒才出（短回复不闪），之后每 9 秒换一条", async () => {
    const w = mount(ChatPanel, { props: baseProps({ sessionId: "A", isBusy: true, messages: [{ id: "m1", role: "user", blocks: [{ type: "text", text: "hi" }], timestamp: 0 }] }), global: { directives: { tooltip: () => {} } } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(tipText(w)).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    const first = tipText(w);
    expect(first).toContain("/btw"); // 新用户第一条
    await vi.advanceTimersByTimeAsync(9000);
    const second = tipText(w);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it("回复结束即收起", async () => {
    const w = mount(ChatPanel, { props: baseProps({ sessionId: "A", isBusy: true, messages: [{ id: "m1", role: "user", blocks: [{ type: "text", text: "hi" }], timestamp: 0 }] }), global: { directives: { tooltip: () => {} } } });
    await vi.advanceTimersByTimeAsync(4000);
    expect(tipText(w)).not.toBeNull();
    await w.setProps({ isBusy: false });
    expect(w.find(".astrip-thinking").exists()).toBe(false);
  });

  it("未聚焦的面板不轮（多分屏同时在跑不重复计出场）", async () => {
    const w = mount(ChatPanel, { props: baseProps({ sessionId: "A", isBusy: true, focused: false }), global: { directives: { tooltip: () => {} } } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(tipText(w)).toBeNull();
  });

  it("有活动 chip 时提示宿主挪到消息流末尾的 ThinkingLine（ActivityStrip 不再重复出）", async () => {
    const bg = { id: "t1", command: "pnpm build", status: "running", output: "", startedAt: 0 };
    const w = mount(ChatPanel, { props: baseProps({ sessionId: "A", isBusy: true, bgTasks: [bg], messages: [{ id: "m1", role: "user", blocks: [{ type: "text", text: "hi" }], timestamp: 0 }] }), global: { directives: { tooltip: () => {} } } });
    await vi.advanceTimersByTimeAsync(4000);
    expect(w.find(".tline .usage-tip-body").exists()).toBe(true);
    expect(w.find(".astrip .usage-tip-body").exists()).toBe(false);
  });
});

describe("ChatPanel — 待确认时收起输入框", () => {
  const PERM = { id: "p1", name: "Bash", input: { command: "ls" } };
  function mountAttached() {
    return mount(ChatPanel, {
      props: baseProps({ sessionId: "A", workspacePath: "C:/ws" }),
      attachTo: document.body,
      global: { directives: { tooltip: () => {} } },
    });
  }

  it("输入框空着：弹窗在时收起，弹窗走后回来并把焦点还给它", async () => {
    const wrapper = mountAttached();
    await flush();
    const area = wrapper.get(".chat-input-area");
    const ta = wrapper.get("textarea").element as HTMLTextAreaElement;
    ta.focus();

    await wrapper.setProps({ permission: PERM });
    await flush();
    expect(area.isVisible()).toBe(false);
    ta.blur(); // jsdom 不会因 display:none 自动丢焦点

    await wrapper.setProps({ permission: null });
    await flush();
    expect(area.isVisible()).toBe(true);
    expect(document.activeElement).toBe(ta);
    wrapper.unmount();
  });

  it("有草稿：弹窗在时不收起，删空也不半路消失", async () => {
    const wrapper = mountAttached();
    await flush();
    const area = wrapper.get(".chat-input-area");
    await wrapper.get("textarea").setValue("草稿");

    await wrapper.setProps({ permission: PERM });
    await flush();
    expect(area.isVisible()).toBe(true);

    await wrapper.get("textarea").setValue("");
    await flush();
    expect(area.isVisible()).toBe(true);
    wrapper.unmount();
  });
});

describe("ChatPanel — 新会话发送前问语言服务器", () => {
  type Api = Record<string, ReturnType<typeof vi.fn>>;
  async function setup(preflight: unknown) {
    // useLsp 是模块级单例：上个用例「不开启」记下的已决定工作区会让提示按设计不显示
    (await import("@/composables/useLsp")).useLsp().__resetForTest();
    (await import("./lspSendGate")).pendingLspAsk.value = null;
    const api = (await import("@aide/sdk/api")).api as unknown as Api;
    api.lspSessionPreflight = vi.fn(async () => preflight);
    api.workspaceSetLspEnabled = vi.fn(async () => undefined);
    api.lspShutdownWorkspace = vi.fn(async () => undefined);
    // 前面用例改过共享桩（模型漂移）：复位成「无漂移」，免得已有会话发送时先弹模型变更确认
    api.sessionIdentityDrift = vi.fn(async () => ({ providerDrift: false, modelDrift: false, lastProvider: null, lastModel: null }));
    // 包一层再返回：api 是 Proxy，任何键（含 then）都给函数，直接 return 会被当成 thenable 挂死
    return { api };
  }
  const ASK = { kind: "ask", langs: [{ lang: "java", installed: true }] };
  async function typeAndSend(wrapper: VueWrapper) {
    await wrapper.find("textarea").setValue("hello");
    await wrapper.find("textarea").trigger("keydown", { key: "Enter" });
    await flush();
    await flush();
  }
  const prompt = (wrapper: VueWrapper) => wrapper.findComponent({ name: "LspSendPrompt" });

  it("工程模式新会话：消息照发（不阻塞），输入框上方出提示；「开启」= 写开关(true)，不再重复发送", async () => {
    const { api } = await setup(ASK);
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "C:/w/po-api" }) });
    await flush();
    await typeAndSend(wrapper);
    expect(api.lspSessionPreflight).toHaveBeenCalledWith("C:/w/po-api");
    expect(wrapper.emitted("send")?.[0]?.[0]).toBe("hello");
    expect(prompt(wrapper).exists()).toBe(true);
    expect(prompt(wrapper).text()).toContain("检测到 Java 项目");
    expect(prompt(wrapper).text()).not.toContain("GB");
    expect(wrapper.findComponent({ name: "PermissionDialog" }).props("permission")).toBeNull();
    prompt(wrapper).vm.$emit("enable");
    await flush();
    await flush();
    expect(api.workspaceSetLspEnabled).toHaveBeenCalledWith("C:/w/po-api", true);
    expect(wrapper.emitted("send")).toHaveLength(1);
    expect(prompt(wrapper).exists()).toBe(false);
    wrapper.unmount();
  });

  it("Host 探测很慢：消息立刻发出、输入框立刻清空，不等回执；回执到了再挂提示（2026-10-19 发成两条）", async () => {
    const { api } = await setup(ASK);
    let answer!: (v: unknown) => void;
    api.lspSessionPreflight = vi.fn(() => new Promise((r) => { answer = r; }));
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "/big" }) });
    await flush();
    await typeAndSend(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    expect((wrapper.find("textarea").element as HTMLTextAreaElement).value).toBe("");
    // 输入框已空：再按回车不会把同一条再发一遍
    await wrapper.find("textarea").trigger("keydown", { key: "Enter" });
    await flush();
    expect(wrapper.emitted("send")).toHaveLength(1);
    expect(prompt(wrapper).exists()).toBe(false);
    answer(ASK);
    await flush();
    await flush();
    expect(prompt(wrapper).exists()).toBe(true);
    wrapper.unmount();
  });

  it("「不开启」= 写开关(false)；「×」= 不记录、提示消失", async () => {
    const { api } = await setup(ASK);
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "/w" }) });
    await flush();
    await typeAndSend(wrapper);
    prompt(wrapper).vm.$emit("skip");
    await flush();
    await flush();
    expect(api.workspaceSetLspEnabled).toHaveBeenCalledWith("/w", false);
    expect(prompt(wrapper).exists()).toBe(false);
    wrapper.unmount();

    const again = await setup(ASK);
    const w2 = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "/w2" }) });
    await flush();
    await typeAndSend(w2);
    prompt(w2).vm.$emit("dismiss");
    await flush();
    expect(again.api.workspaceSetLspEnabled).not.toHaveBeenCalled();
    expect(prompt(w2).exists()).toBe(false);
    w2.unmount();
  });

  it("询问记在工作区上：会话号变了（拿到正式 id / 面板重建）还在；换到别的工作区不显示、换回来还在", async () => {
    await setup(ASK);
    const wrapper = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "C:\\w\\po-api" }) });
    await flush();
    await typeAndSend(wrapper);
    await wrapper.setProps({ sessionId: "real-1" });
    await flush();
    expect(prompt(wrapper).exists()).toBe(true);
    // 路径写法不同（分隔符 / 盘符大小写）仍是同一个工作区
    await wrapper.setProps({ workspacePath: "c:/w/po-api" });
    await flush();
    expect(prompt(wrapper).exists()).toBe(true);
    await wrapper.setProps({ workspacePath: "/other" });
    await flush();
    expect(prompt(wrapper).exists()).toBe(false);
    await wrapper.setProps({ workspacePath: "c:/w/po-api" });
    await flush();
    expect(prompt(wrapper).exists()).toBe(true);
    wrapper.unmount();
    // 面板重建（新挂载）也还在
    const again = mount(ChatPanel, { props: baseProps({ sessionId: "real-1", mode: "project", workspacePath: "C:/w/po-api" }) });
    await flush();
    expect(prompt(again).exists()).toBe(true);
    again.unmount();
  });

  it("日常模式、已有会话、Host 说不用问：都不弹，直接发", async () => {
    let { api } = await setup(ASK);
    let wrapper = mount(ChatPanel, { props: baseProps({ mode: "daily", workspacePath: "/daily" }) });
    await flush();
    await typeAndSend(wrapper);
    expect(api.lspSessionPreflight).not.toHaveBeenCalled();
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();

    ({ api } = await setup(ASK));
    wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "A", mode: "project", workspacePath: "/w" }) });
    await flush();
    await typeAndSend(wrapper);
    expect(api.lspSessionPreflight).not.toHaveBeenCalled();
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();

    ({ api } = await setup({ kind: "decided", enabled: false }));
    wrapper = mount(ChatPanel, { props: baseProps({ mode: "project", workspacePath: "/w" }) });
    await flush();
    await typeAndSend(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("ChatPanel — 输入框草稿按会话自持", () => {
  const ta = (w: VueWrapper) => w.find("textarea").element as HTMLTextAreaElement;

  it("切会话：文字不串到别的会话，切回来还在", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "draft-A" }) });
    await flush();
    await wrapper.find("textarea").setValue("写给 A 的一半");
    await wrapper.setProps({ sessionId: "draft-B" });
    await flush();
    expect(ta(wrapper).value).toBe("");
    await wrapper.find("textarea").setValue("B 的");
    await wrapper.setProps({ sessionId: "draft-A" });
    await flush();
    expect(ta(wrapper).value).toBe("写给 A 的一半");
    await wrapper.setProps({ sessionId: "draft-B" });
    await flush();
    expect(ta(wrapper).value).toBe("B 的");
    wrapper.unmount();
  });

  it("两个空白标签也各归各的", async () => {
    const wrapper = mount(ChatPanel, { props: baseProps({ draftBlankKey: "tab-1" }) });
    await flush();
    await wrapper.find("textarea").setValue("标签一");
    await wrapper.setProps({ draftBlankKey: "tab-2" });
    await flush();
    expect(ta(wrapper).value).toBe("");
    await wrapper.setProps({ draftBlankKey: "tab-1" });
    await flush();
    expect(ta(wrapper).value).toBe("标签一");
    wrapper.unmount();
  });
});

describe("ChatPanel — 更早历史入口（上方还有更早消息）", () => {
  afterEach(() => sessionPagination.delete("gate-sid"));

  it("hydrate 后 hasMoreOlder 变 true：按钮随消息变化出现（曾因非响应式 Map 永不出现）", async () => {
    // 打开瞬间：分页游标还没建（hydrate 在途）——按钮先不显示
    const wrapper = mount(ChatPanel, { props: baseProps({ sessionId: "gate-sid", messages: [] }) });
    await flush();
    expect(wrapper.find(".chat-history-gate").exists()).toBe(false);
    // hydrate 完成：游标写入普通 Map（非响应式）+ 尾部页消息到齐
    sessionPagination.set("gate-sid", { tailOffset: 1024 });
    await wrapper.setProps({
      messages: [{ id: "m1", role: "assistant", blocks: [{ type: "text", text: "已提交" }], timestamp: 0 }],
    });
    await flush();
    // 桌面端曾漏了「借 messages 变化重估」这一步 → 长会话尾部页不满一屏时既无滚动条
    // 也无此入口，历史彻底翻不上去（2026-12-11 用户实锤；手机端 ChatView 早有同款修复）
    expect(wrapper.find(".chat-history-gate").exists()).toBe(true);
    wrapper.unmount();
  });
});
