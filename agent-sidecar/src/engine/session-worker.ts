import type {
  AskSideQuestionResult,
  BtwHistoryRound,
  ChatEvent,
  ImageAttachment,
  SidecarCommand,
  UserMessageBlock,
} from "./types.js";
import { StreamSources } from "./streamSources.js";
import { MessageQueue } from "./generator.js";
import { PermissionManager, makeGuardedCanUseTool } from "./permissions.js";
import { approvedExtras, classifyPermissionResponse } from "./permissionResponse.js";
import { normalizeInlineImages } from "./imageAttachments.js";
import { TaskTracker } from "./tasks.js";
import { SubagentTracker } from "./subagents.js";
import { ToolLifecycleTracker } from "./toolLifecycle.js";
import { BgTaskTracker } from "../desktop/bgTasks.js";
import { BgTaskTail } from "../desktop/bgTaskOutputTail.js";
import { QueuedSendLedger, type QueuedSend } from "../desktop/jumpQueue.js";
import { truncateTranscriptAt } from "../desktop/withdrawTurn.js";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { UsageLog } from "./usageLog.js";
import { PlanDelegation } from "../extensions/planDelegation.js";
import { subsessionToolsMounted } from "../extensions/subsessions.js";
import { DeltaCoalescer } from "./deltaCoalescer.js";
import { removeSessionRegistryEntryFromEnv } from "./claudeRegistry.js";
import { reapSessionSubprocess } from "./subprocessReaper.js";
import {
  automationHookVerdict,
  buildAutomationConfig,
  type AutomationConfig,
} from "../desktop/automation.js";
import { generateSessionTitle, titleFromContent, titleSourceText } from "./titleGenerator.js";
import { resolveClaudeExe } from "./claudeExe.js";
import { applyModelSwitch } from "./modelSwitch.js";
import {
  createUserSwitchIntentTracker,
  makeModelSwitchGuard,
  makeRosterCommitHandler,
  type ModelSwitchGuard,
} from "./modelSwitchGuard.js";
import { applyEffortSwitch, normalizeEffort } from "./effortSwitch.js";
import type { EffortSettable } from "./effortSwitch.js";
import { applyAttachExtension, decideAttach, dirKey } from "./attachDirs.js";
import type { FlagSettingsQuery } from "./attachDirs.js";
import { applyOutputStyle, normalizeOutputStyle, type OutputStyle } from "./session-worker/outputStyle.js";
import { buildCliEnv, sessionEnvOf } from "./cliEnv.js";
import { KbScopeStore } from "../extensions/knowledge/scope.js";
import { prepareQueryContext } from "./session-worker/queryContext.js";
import { ExecutionPolicy } from "../extensions/executionPolicy.js";
import { buildSpawnQueryOptions } from "./session-worker/queryOptions.js";
import { cancelAllLspQueries, syncLspWarmth } from "../extensions/lspClient.js";
import { cancelAllBrowserQueries } from "../extensions/browserClient.js";
import { cancelAllComputerQueries } from "../extensions/computer/client.js";
import { WatchManager, watchReportPrompt, type WatchReport } from "../extensions/watch/manager.js";
import { makeReader } from "../extensions/watch/sources.js";
import { rollbackImageHistory } from "./imageRollback.js";
import {
  buildUserMessage,
  isAdoptableAssistantModel,
  type MapperDeps,
} from "./mapper.js";
import { handleQueryMessage, type TurnContext } from "./session-worker/turnMessages.js";
import { BtwTurnLedger } from "./session-worker/btwTurnLedger.js";
import { IdleSleep } from "./session-worker/idleSleep.js";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { SDKAssistantMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CanUseTool, HookCallback, HookInput, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { OutputTail } from "./subagentOutputTail.js";
import { TailPool } from "./tailPool.js";
import type { PermissionPolicySnapshot } from "./policy/types.js";
import { SessionPolicy } from "./policy/sessionHook.js";
import {
  EDIT_TOOL_NAMES,
  EDIT_AUTO_MODE_NAMES,
  PermissionModeController,
  resolveApprovedTransition,
} from "./permissionModes.js";
import { ModelRoster } from "./modelRoster.js";
import { emitContextUsage, RateLimitReporter } from "./queryTelemetry.js";
import type { PermissionRuleDraft } from "./types.js";

/** 气泡 / 提示条显示的文本：优先 display 里的原始输入，而非 @引用展开后的 prompt——
 *  只渲染 text 的接收端（鸿蒙 v1）不该看到那一坨。 */
function userTextOf(prompt: string, display: UserMessageBlock[] | undefined): string {
  return (
    display?.find((b): b is Extract<UserMessageBlock, { type: "text" }> => b.type === "text")?.text ?? prompt
  );
}

// ---- 进程级常量已归位各自域模块（拆分迁出） ----
// buildPluginsOption → extensions/dispatchPlugins.ts（插件域，批 1）
// PERMISSION_MODES / EXTRA_MODE_LABELS / EDIT_* → engine/permissionModes.ts（批 2）
// FILE_FAMILY_TOOLS → engine/policy/sessionHook.ts（批 2）

// OutputTail（子代理 .output 回放）复用 engine/subagentOutputTail.ts 导出类
//（历史这里是逐字节重复的第二份副本，批 1 去重；池化见 engine/tailPool.ts）

// ---- SessionWorker ----

/** interrupt 兜底终态的宽限期（ms）：打断先照常交给 SDK，宽限期内没等到本轮终态才认它
 *  收不了尾（`currentQuery` 为空，或 CLI 卡在端点上不兑现）——见 handleCommand 的
 *  interrupt 分支与 settleInterruptedTurn。 */
export const INTERRUPT_SETTLE_GRACE_MS = 10_000;
/** 撤回后等 CLI 给出结论（命令生命周期 cancelled / started）的上限。 */
const CANCEL_SETTLE_MS = 5_000;
/** 撤回请求可能先于消息到达 CLI：开新回合的消息 CLI 会记下待撤，并进回合的排队消息不会
 *  （请求直接作废）——没拿到结论就隔一会儿重发，次数有限。 */
const CANCEL_RESEND_MS = 150;
const CANCEL_RESENDS = 5;
/** 打断没兑现时补打：间隔与次数（之后仍由 INTERRUPT_SETTLE_GRACE_MS 兜底）。 */
const REINTERRUPT_AFTER_MS = 1_000;
const REINTERRUPT_ATTEMPTS = 3;

export interface SessionWorkerOptions {
  prepareInput?: (cmd: Extract<SidecarCommand, { cmd: "send" }>) => Promise<Extract<SidecarCommand, { cmd: "send" }>>;
  cwd?: string;
  initialModel?: string;
  envOverrides?: Record<string, string>;
  /** 测试缝：覆盖 SDK query 实现。生产省略用真 query。 */
  queryFn?: typeof query;
  /** btw 支线回合结束自毁回调：worker 自停后由 SessionManager 把自己摘出注册表。 */
  onSelfStop?: (worker: SessionWorker) => void;
}

export class SessionWorker {
  /** 用户在知识库文档里圈选的范围（edit_selection 的授权来源）。引擎不解释它，只在用户消息到达时
   *  更新、在装配 MCP 时递给知识库扩展。 */
  private readonly kbScopes = new KbScopeStore();
  /** btw 侧问的「快照之后」补遗：官方通道的上下文停在上一回合收尾，本轮进展靠它补
   *  （见 session-worker/btwTurnLedger.ts）。 */
  private readonly btwLedger = new BtwTurnLedger();
  /** fork/resume 源：SDK 会话 ID。空串=全新会话不 resume。
   *  仅 btw / 自动化蒸馏轮 / 重开会话时设置（在 handleCommand 或 session_init 里）。
   *  注意：这不是路由键——路由键是 routingKey，由 SessionManager 管理。 */
  resumeSource = "";
  /** 当前在 SessionManager.workers Map 里的 key。构造时=tempId，
   *  session_init 到达后由 SessionManager re-key 成 SDK 真实会话 ID。
   *  emit 闭包读这个字段注入 session_id，所以 re-key 后事件自动带新 key。 */
  routingKey: string;
  readonly queue = new MessageQueue();
  readonly permMgr = new PermissionManager();
  private readonly executionPolicy = new ExecutionPolicy();
  private readonly planDelegation = new PlanDelegation(e => this.emit(e));
  private planDelegationAvailable = false;
  /** 会话策略状态（快照 + 会话级规则 + 权威 PreToolUse hook，见 policy/sessionHook.ts）。
   *  自动化状态不归它所有——注入活值 getter，hook 每次调用时读。 */
  private readonly policy = new SessionPolicy({
    toolGuard: (tool, input, agentId) => this.executionPolicy.denyReason(tool, !!this.subsessionParent, input, !!agentId),
    branchState: () => ({
      automationConfig: this.automationConfig,
      cwd: this.cwd,
    }),
    automationVerdict: automationHookVerdict,
  });
  /** 值守（extensions/watch）：定时看窗口 / 命令输出，有变化时把增量作为一条消息投进本会话。
   *  定时器随 worker 存活（跨回合），会话停止时全部结束。 */
  readonly watches = new WatchManager({
    read: makeReader((e) => this.emit(e), () => this.cwd, () => this.executionPolicy.computerDenial()),
    deliver: (r) => this.deliverWatchReport(r),
    notify: (message) => this.emit({ type: "notification", message, notification_type: "watch" }),
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  readonly taskTracker = new TaskTracker();
  readonly subagentTracker = new SubagentTracker();
  readonly toolLifecycle = new ToolLifecycleTracker();
  /** 忙时排队、已交给 CLI 但还没被模型接入的消息（见 desktop/jumpQueue.ts）。 */
  readonly queuedSends = new QueuedSendLedger();
  readonly coalescer: DeltaCoalescer;
  private readonly streamSources = new StreamSources();
  /** 图片 400 回滚：检测到 synthetic 400 后置位，abort 当前 query，catch 里执行回滚。 */
  private rollbackPending = false;
  /** 当前 query 的 abort 信号（每次 while 迭代新建；回滚时 abort 杀 CLI 停写入）。 */
  private abortController: AbortController | null = null;
  /** 「下一轮 query 才该收到」的用户消息预置槽。**必须**用它，不能 queue.push：
   *  MessageQueue 的 resolveNext 是单槽，abort 后旧迭代器还挂在 await 上，push 会被
   *  它 shift 走并卡死在 yield 挂起点（SDK 已 abort 不再 next()），下一轮新迭代器就
   *  永远拿不到（2026-08-21 实锤：注入未达 CLI → resume 0 事件退出，会话无后续）。
   *  两个生产者：图片回滚（场景 B，模型得接着读文本）、供应商漂移的原地重启
   *  （本条用户消息归重建后的 query）。 */
  private nextQueryInjections: SDKUserMessage[] = [];

  // ---- SDK 查询状态 ----
  private currentQuery: Awaited<ReturnType<typeof query>> | null = null;
  /** interrupt 兜底终态计时器（见 armInterruptFallback）。非空 = 已交付打断、在等它兑现。 */
  private interruptFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private currentModel = process.env.ANTHROPIC_MODEL ?? "";
  /** 会话级 effort（low/medium/high/xhigh/max，小写）。绝不以 env 形式传给 CLI
   * （CLAUDE_CODE_EFFORT_LEVEL 会压过 applyFlagSettings、与 options.effort 就高合并，
   * 2026-08-01 smoke 实锤）——只走 options.effort + applyFlagSettings 两条官方通道。 */
  private currentEffort = "";
  /** Stop hook 读到的本轮实际 effort（含静默降级）；message_stop 盖戳后清零。 */
  private lastStopEffort = "";
  /** 本会话已授权的附加目录（@目录）。**粘性账本，唯一主人是 worker 实例**——worker
   *  销毁即清（会话内粘性）。spawn 时进 options.additionalDirectories；会话中走
   *  applyFlagSettings 实时扩根（见 attachDirs.ts；实测有效见方案「spike 实测」S1）。 */
  private additionalDirs: string[] = [];
  /** additionalDirs 的子集：只有工程协作自动加载规则与记忆。 */
  private collaborationDirs: string[] = [];
  /** 可选模型名册（列表 + 真名/别名互译，见 modelRoster.ts）；currentModel 账面留 worker。 */
  private readonly modelRoster = new ModelRoster();
  private modelAllowlist: string[] | undefined;
  /** 权限模式账本（清单常量与切换语义见 permissionModes.ts）。 */
  private readonly permModes = new PermissionModeController((e) => this.emit(e));
  /** 订阅额度/速率上报（15s 节流，见 queryTelemetry.ts）。 */
  private readonly rateLimitReporter = new RateLimitReporter();
  private shouldForkNextConnect = false;
  /** 供应商连接身份漂移（send.provider_switched）待兑现：env 只在建 query 时落地，
   *  所以要**原地 resume 重建** query。回合进行中不拆，
   *  留在账上等下一个空闲 send；建 query 时清账。 */
  private providerDriftPending = false;
  private turnActive = false;
  private stopped = false;

  // ---- 会话自动命名（规则清洗首条用户消息作标题，见 titleGenerator.ts） ----
  /** 缺省开启，普通会话无开关、恒命名。auto_title:false 是内部 opt-out——
   *  自动化运行（scheduler、smoke）不给会话起标题。 */
  private autoTitle = true;
  /** 主动拆 query 的归因标志（与 rollbackPending 同款）：catch 里据此把 abort 认成
   *  「供应商漂移重启」而不是会话级故障——否则会 emit error 帧并 break 掉循环。 */
  private restartPending = false;
  /** 本回合开头那条用户消息。模型还没任何输出时，用户亲手打断（Esc / 停止）可以把它整条
   *  撤回，对话里像没发过（对齐 Claude Code CLI）。hadHistory = 它之前已有对话——撤回要截
   *  transcript 再原地 resume，会话的第一条消息之前没有可回到的历史。 */
  private turnHead: {
    id: string;
    text: string;
    outputSeen: boolean;
    hadHistory: boolean;
    /** CLI 已开始执行它（command_lifecycle started / 回显）。之前它还在 CLI 的命令队列里
     *  （CLI 上一轮收尾、发问前准备都要时间，实测可达 2 秒多），这时打断拦不住它（interrupt
     *  回 still_queued，消息照跑）——得用 cancelAsyncMessage 撤。 */
    started: boolean;
  } | null = null;
  /** 本 worker 已收尾的回合数（含被打断的）；配合 resumedFromHistory 判 hadHistory。 */
  private settledTurns = 0;
  /** 首条 send 带了 resume_session_id（重开的老会话）：磁盘上已有历史。 */
  private resumedFromHistory = false;
  /** 撤回执行中消息的待办（与 restartPending 同款归因）：本回合 result 到达后拆 query，
   *  catch 里截 transcript、广播撤回，再原地 resume。 */
  private withdrawPending: { id: string; text: string } | null = null;
  /** 等某条消息命令生命周期结论的回调（撤回用，见 cancelInCli）。 */
  private readonly lifecycleWaiters = new Map<string, (outcome: "cancelled" | "started") => void>();
  /** 输出样式（send.output_style 下发，handleSend 归一后存这里）。null = 默认/未知，
   *  建 query 后不下发。值每条 send 都刷新，但只在**新建
   *  会话**（建 query）时落地——改动不影响已在跑的会话（见 session-worker/outputStyle.ts）。 */
  private outputStyle: OutputStyle | null = null;
  /** 每个 worker 只命名一次（防止 resume/多轮重复生成）。 */
  private titleAttempted = false;

  // ---- 自动化运行（无人值守，调度器发起） ----
  // 非空时：policy hook 白名单裁决 + skills/plugins 关 + partial 关
  // + 终态自毁。
  private automationConfig?: AutomationConfig;
  private sessionProfile: "assistant" | "chat" = "assistant";
  private conversationMode: "chat" | "daily" | "project" = "project";
  private profileInitialized = false;
  /** 本会话是子会话时的父会话 id（Host 派发子会话的 send 带 subsession_parent）。 */
  private subsessionParent?: string;
  /** 子会话空闲休眠（见 session-worker/idleSleep.ts）：只对子会话计时。 */
  private readonly idleSleep = new IdleSleep({
    busyReason: () => this.idleBusyReason(),
    sleep: () => {
      this.emit({ type: "session_slept" });
      this.selfTeardown();
    },
  });
  /** send.config_dir：本会话转录所在的作用域配置根（见 subprocessConfigDir）。 */
  private sessionConfigDir?: string;

  // ---- 工作目录 ----
  private cwd?: string;

  // ---- Provider env 覆盖（per-session） ----
  private envOverrides: Record<string, string>;

  // ---- 输出尾部轮询（per-session，替代模块级全局；池实现见 engine/tailPool.ts） ----
  private readonly outputTails = new TailPool<OutputTail>(
    (id, outputFile, emit) => new OutputTail(id, outputFile, emit),
  );
  /** 模型切换守卫（PreModelSwitch/PostModelSwitch 一对）：懒建单例，见 makeModelSwitchGuard。 */
  private modelSwitchGuard: ModelSwitchGuard | null = null;
  /** 用户切换意图（因果门）：set_model 下发前记、PreModelSwitch 到达时单次消费——
   *  区分「用户点了下拉」与进程内部对账切换（见 createUserSwitchIntentTracker）。 */
  private readonly userSwitchIntent = createUserSwitchIntentTracker();

  // ---- 后台 shell 任务：tracker + 输出 tail（per-session） ----
  readonly bgTaskTracker = new BgTaskTracker();
  // 摘除收尾差异点：bgTask 先 finalFlush 冲掉文件尾巴再摘（不立即 stop——
  // finalFlush 内部完成后自置 stopped），OutputTail 池缺省直接 stop。
  private readonly bgTaskTails = new TailPool<BgTaskTail>(
    (id, outputFile, emit) => new BgTaskTail(id, outputFile, emit),
    (t) => {
      // fire-and-forget：异步 finalFlush 不阻塞命令处理；内部吞错，末尾置 stopped。
      // 删除发生在 flush 完成前——tail 对象仍被该 promise 持有，emit 照常生效。
      void t.finalFlush().catch(() => { /* flush 失败（文件已删等）：尾部内容放弃 */ });
    },
  );

  // ---- 注入的 stdout 输出回调 ----
  private readonly emitToStdout: (event: ChatEvent) => void;

  // ---- 测试缝：可替换的 SDK query 实现 ----
  private queryFn: typeof query;
  private readonly prepareInput?: SessionWorkerOptions["prepareInput"];
  /** btw 自毁回调（SessionManager 注入，见 SessionWorkerOptions.onSelfStop）。 */
  private readonly onSelfStop?: (worker: SessionWorker) => void;
  /** send 命令串行化：只在存在未完成的异步 send（例如图片 probe）时启用。 */
  private sendQueue: Promise<void> | null = null;

  constructor(
    routingId: string,
    emitToStdout: (event: ChatEvent) => void,
    opts: SessionWorkerOptions,
  ) {
    this.emitToStdout = emitToStdout;
    this.routingKey = routingId;
    this.queryFn = opts.queryFn ?? query;
    this.prepareInput = opts.prepareInput;
    this.onSelfStop = opts.onSelfStop;
    this.cwd = opts.cwd;
    this.envOverrides = opts.envOverrides ?? {};
    this.currentModel = opts.initialModel ?? this.envOverrides.ANTHROPIC_MODEL ?? this.currentModel;
    // provider env 通道携带的 effort 初始值（Rust 把 provider effort_level / 前端选择器
    // 值都注入 CLAUDE_CODE_EFFORT_LEVEL，与 ANTHROPIC_MODEL 同形）——只作初始值读出来，
    // 绝不会以 env 形式透传给 CLI（见 currentEffort 字段注释）。
    this.currentEffort = normalizeEffort(this.envOverrides.CLAUDE_CODE_EFFORT_LEVEL);

    // DeltaCoalescer 的输出经注入回调写 stdout（带上 session_id）
    this.coalescer = new DeltaCoalescer((event) => {
      this.emitToStdout(event);
    });

    if (opts.initialModel) {
      this.currentModel = opts.initialModel;
    }
  }

  // ---- emit 快捷方法 ----

  private emit(event: ChatEvent): void {
    if (event.type === "session_init") event.session_profile = this.sessionProfile;
    // message_stop 盖本轮 effort 戳：Stop hook 已把 API 侧坐实的档位（含静默降级）
    // 存进 lastStopEffort（时序：Stop hook → result → message_stop）。读取即清零——
    // 中断/出错轮次 Stop 不触发时，不会把上一轮的档位泄漏到这一轮。
    if (event.type === "message_stop") {
      // 本轮已有终态：打断兜底不必再补（打断被 SDK 兑现是常态，宽限期专门留给慢兑现）。
      this.clearInterruptFallback();
      if (this.lastStopEffort) event.effort = this.lastStopEffort;
      this.lastStopEffort = "";
    }
    this.coalescer.push(event);
  }

  /** Stop hook：回合结束时读 API 侧坐实的本轮 effort（SDK hook input 的 effort.level），
   *  由 emit 盖到紧随其后的 message_stop 上。模型不支持 effort 时字段缺席 → 不盖戳。 */
  private makeStopEffortHook(): HookCallback {
    return async (input) => {
      const effort = (input as { effort?: { level?: string } }).effort;
      this.lastStopEffort = effort?.level ?? "";
      return {};
    };
  }

  /** 模型切换守卫（SDK PreModelSwitch/PostModelSwitch 一对）：懒建单例。
   *  btw/automation 一次性支线返回 null（无切换语义，hook 不注册）。 */
  private makeModelSwitchGuard(): ModelSwitchGuard | null {
    if (this.automationConfig) return null;
    if (!this.modelSwitchGuard) {
      this.modelSwitchGuard = makeModelSwitchGuard({
        emit: (e) => this.emit(e),
        // 坐实回执编排归位 modelSwitchGuard.ts 的 makeRosterCommitHandler
        //（拆分批 3）；名册查询与账面写入的所有权留 worker，闭包注入。
        consumeUserSwitchIntent: (resolvedTo) =>
          this.userSwitchIntent.take(this.modelRoster.resolveDropdownValue(resolvedTo)),
        onCommitted: makeRosterCommitHandler({
          emit: (e) => this.emit(e),
          resolveDropdown: (w) => this.modelRoster.resolveDropdownValue(w),
          models: () => this.modelRoster.models,
          setModel: (v) => { this.currentModel = v; },
        }),
      });
    }
    return this.modelSwitchGuard;
  }

  /** 每条 send 都携带宿主当前计算出的运行时配置（Rust provider 环境）；在命令真正
   * 执行时更新，防止等待前一条图片 probe 时提前覆盖其连接身份。 */
  private applySendRuntimeConfig(cmd: Extract<SidecarCommand, { cmd: "send" }>): void {
    this.envOverrides = cmd.env ?? {};
    this.modelAllowlist = cmd.model_allowlist;
    const selectedModel = this.envOverrides.ANTHROPIC_MODEL;
    if (selectedModel) this.currentModel = selectedModel;
    // 前端选择器每条消息都带当前 effort（同 initialModel 语义，同值幂等无回执）；
    // 没带的调用方回落 provider env 默认。
    this.applyEffort(this.envOverrides.CLAUDE_CODE_EFFORT_LEVEL);
    this.applyAttachedDirs(cmd.additional_dirs, cmd.attach_rejected, cmd.collaboration_dirs);
  }

  /** @目录 授权（方案 C 段）：账本合并 + 落地，与 applyEffort 同款分工——query 未起
   *  只落账（startLoop 建 query 时经 options.additionalDirectories 带上），在跑走
   *  applyFlagSettings 实时扩根。无变化且无回声时整条 no-op（不广播）。
   *  接线点在 handleSend 入口，早于 !currentQuery 分支与 startLoop —— 首条消息带的
   *  目录因此能在 spawn 时就落地。 */
  private applyAttachedDirs(incoming?: string[], rejected?: string[], collaboration?: string[]): void {
    // 旧端的已知全量回报不能把先前明确的普通目录升级为工程。
    const legacyNewRoots = (incoming ?? []).filter((root) => !this.additionalDirs.some((d) => dirKey(d) === dirKey(root)));
    const scopes = decideAttach(this.collaborationDirs, collaboration ?? legacyNewRoots);
    this.collaborationDirs = scopes.dirs;
    if (!incoming?.length && !rejected?.length) return;
    const decision = decideAttach(this.additionalDirs, incoming ?? [], rejected ?? []);
    decision.active ||= scopes.active;
    applyAttachExtension(
      this.currentQuery as FlagSettingsQuery | null,
      decision,
      {
        emit: (e) => this.emit(e.type === "workspace_attached" ? { ...e, collaborationDirs: this.collaborationDirs } : e),
        commit: (dirs) => {
          this.additionalDirs = dirs;
        },
      },
    );
  }

  /** set_effort 命令 / send env 通道共用的入口：query 未起存本地（startLoop
   *  建 query 时经 options.effort 带上），在跑走 applyFlagSettings。成败都有回声。
   *  思考开关与 effort 解耦：这里只改 effort（见 effortSwitch.ts 注释）。 */
  private applyEffort(raw: string | undefined): void {
    applyEffortSwitch({
      effort: raw ?? "",
      // SDK Query 的 applyFlagSettings 类型把 effortLevel 限在 xhigh 以内；
      // max 是类型外但运行时可用的值（smoke-effort.ts 验证），这里结构化收窄。
      query: this.currentQuery as EffortSettable | null,
      currentEffort: this.currentEffort,
      emit: (e) => this.emit(e),
      commit: (v) => { this.currentEffort = v; },
    });
  }

  /**
   * 用户消息入队（喂给模型）+ 权威广播（喂给所有客户端 UI）。三处入队点——首条、
   * 续发、插队 promote——**必须**都走这里：「模型收到」与「各端看见」是同一个
   * 动作的两个面，漏掉广播就是「只有发起方能看见自己提的问题」（远程客户端发
   * 的消息在桌面端消失，反之亦然）。方案 C 的核心：三端都不再本地乐观渲染，
   * 只认这条事件，因此不存在重复渲染、也不需要 message_id 去重。
   *
   * 为什么是入队时广播、而不是 send 命令到达时：插队消息登记（jump_queued）后
   * 要等安全边界才真正接入，提前广播会让气泡插在上一个回合的回复中间。
   *
   * text 优先取 display 里的原始输入而非展开后的 prompt——@引用内容已混进
   * prompt，只渲染 text 的接收端（鸿蒙 v1）不该看到那一坨。
   */
  private pushUserMessage(
    prompt: string,
    images: ImageAttachment[] | undefined,
    display: UserMessageBlock[] | undefined,
    /** liveQuery（默认）= 喂给当前活着的 query；nextQuery = 当前 query 正要被拆掉
     *  （供应商漂移重启），预置给重建后的那一轮——走共享队列会被孤儿迭代器吞。 */
    target: "liveQuery" | "nextQuery" = "liveQuery",
    /** 指定消息 id（发起方以为要排队、实际直发时沿用它的排队 id，见 directSend）。 */
    id: string = randomUUID(),
  ): string {
    const text = userTextOf(prompt, display);
    const msg: SDKUserMessage = {
      type: "user",
      // uuid 让 CLI 回显 / transcript 行 / 撤回都能按它认出这条消息
      uuid: id as SDKUserMessage["uuid"],
      message: buildUserMessage(prompt, images ?? []),
      parent_tool_use_id: null,
    };
    // 圈选登记（知识库扩展语义，worker 只是转手）：每条用户消息整表替换，见 knowledge/scope.ts。
    this.kbScopes.replaceFromDisplay(display);
    if (this.automationConfig) {
      this.executionPolicy.clear();
      // 任务创建时勾了 aide-computer 连接器 = 用户预授权该任务操作电脑（无人值守也有效）
      if (!this.automationConfig.fork && this.automationConfig.mcpAllowlist.includes("aide-computer")) this.executionPolicy.grantForAutomation();
    }
    const capabilityNotice = this.automationConfig ? undefined : this.executionPolicy.receive(prompt, display);
    if (capabilityNotice) this.emit({ type: "notification", message: capabilityNotice, notification_type: "info" });
    this.btwLedger.recordUser(text);
    if (target === "nextQuery") this.nextQueryInjections.push(msg);
    else this.queue.push(msg);
    this.emit({ type: "user_message", id, text, ...(display?.length ? { display } : {}) });
    return id;
  }

  /** 不排队、直接喂给模型的一条 send。发起方可能以为会话还忙、已经亮了排队提示条
   *  （带 queue_id）——它看到的回合状态比 sidecar 晚一拍（上一回合的 result 已到、
   *  message_stop 还在路上）。这时沿用它的排队 id 并发 jump_promoted，各端按 id
   *  撤掉提示条；否则提示条永远挂在输入框上方。 */
  private directSend(
    cmd: { prompt: string; display?: UserMessageBlock[]; queue_id?: string },
    images: ImageAttachment[] | undefined,
    target: "liveQuery" | "nextQuery" = "liveQuery",
  ): string {
    const queueId = cmd.queue_id && !this.queuedSends.has(cmd.queue_id) ? cmd.queue_id : undefined;
    const id = this.pushUserMessage(cmd.prompt, images, cmd.display, target, queueId);
    if (queueId) this.emit({ type: "jump_promoted", id });
    return id;
  }

  /** 回合空闲时用户发的消息开启新回合：记为回合开头（Esc 撤回的对象）。 */
  private markTurnHead(id: string, prompt: string, display: UserMessageBlock[] | undefined): void {
    this.turnHead = {
      id,
      text: userTextOf(prompt, display),
      outputSeen: false,
      hadHistory: this.settledTurns > 0 || this.resumedFromHistory,
      started: false,
    };
  }

  // ---- 排队消息（忙时发送；与 Claude Code CLI 同一种排队，见 desktop/jumpQueue.ts） ----

  /** 交给 CLI 排队：priority "next" = 在两轮工具调用之间并进当前回合，回合已在收尾就作为
   *  下一轮；斜杠命令用 "later"（/compact 这类必须作为独立回合执行）。气泡不在这里广播——
   *  等 CLI 接入时回显（onUserReplay），各端看到气泡的时机 = 模型收到它的时机。 */
  private enqueueQueuedSend(
    queueId: string | undefined,
    prompt: string,
    images: ImageAttachment[] | undefined,
    display: UserMessageBlock[] | undefined,
  ): void {
    const id = queueId && !this.queuedSends.has(queueId) ? queueId : randomUUID();
    const text = userTextOf(prompt, display);
    const message: SDKUserMessage = {
      type: "user",
      uuid: id as SDKUserMessage["uuid"],
      message: buildUserMessage(prompt, images ?? []),
      parent_tool_use_id: null,
      priority: prompt.trimStart().startsWith("/") ? "later" : "next",
    };
    this.queuedSends.add({ id, text, display, message });
    this.queue.push(message);
    this.emit({ type: "jump_queued", id, prompt: text });
  }

  /** CLI 回显了一条用户消息（`--replay-user-messages`），即它被模型接入的那一刻。只认排队
   *  账本里的——首条 / 续发在入队时已经广播过。 */
  /** CLI 的命令生命周期帧（msg_lifecycle_v1）。撤回的权威结论在这里：cancelAsyncMessage 的
   *  返回值不可信——撤回请求先于消息到达时 CLI 记下待撤、消息一入队就撤掉并发 cancelled，
   *  回给请求的却是 false（2026-10-20 冒烟实锤）。 */
  private onCommandLifecycle(id: string, state: string): void {
    if (state === "started") {
      if (this.turnHead?.id === id) this.turnHead.started = true;
      this.resolveLifecycle(id, "started");
    } else if (state === "cancelled") {
      if (this.lifecycleWaiters.has(id)) {
        this.resolveLifecycle(id, "cancelled");
        return;
      }
      // 没人在等（结论来得比等待上限还晚）：照样兑现，消息不能就此悬在半空
      const item = this.queuedSends.take(id);
      if (item) this.emit({ type: "jump_withdrawn", id, text: item.text, reason: "interrupted" });
      if (this.turnHead?.id === id && !this.turnHead.started) this.settleCancelledHead(this.turnHead);
    }
  }

  private resolveLifecycle(id: string, outcome: "cancelled" | "started"): void {
    const resolve = this.lifecycleWaiters.get(id);
    this.lifecycleWaiters.delete(id);
    resolve?.(outcome);
  }

  private onUserReplay(id: string): void {
    if (this.turnHead?.id === id) this.turnHead.started = true;
    this.resolveLifecycle(id, "started");
    const item = this.queuedSends.take(id);
    if (!item || this.stopped) return;
    this.kbScopes.replaceFromDisplay(item.display);
    if (this.automationConfig) {
      this.executionPolicy.clear();
      if (!this.automationConfig.fork && this.automationConfig.mcpAllowlist.includes("aide-computer")) this.executionPolicy.grantForAutomation();
    }
    const capabilityNotice = this.automationConfig ? undefined : this.executionPolicy.receive(item.text, item.display);
    if (capabilityNotice) this.emit({ type: "notification", message: capabilityNotice, notification_type: "info" });
    this.btwLedger.recordUser(item.text);
    if (this.turnActive) {
      // 并进了正在跑的回合：这一轮不再只是开头那条消息，不能整条撤回
      if (this.turnHead) this.turnHead.outputSeen = true;
    } else {
      // 上一回合已收尾，CLI 拿它开了新回合
      this.turnActive = true;
      this.taskTracker.markResetOnNextCreate();
      this.markTurnHead(id, item.text, item.display);
      if (this.turnHead) this.turnHead.started = true; // 回显即开跑
    }
    this.emit({ type: "user_message", id, text: item.text, ...(item.display?.length ? { display: item.display } : {}) });
    this.emit({ type: "jump_promoted", id });
  }

  /** 撤回一条排队消息。撤成 → jump_withdrawn；CLI 已接入 → jump_withdraw_failed（只回给
   *  有人点了 × 的情况，打断连带撤回失败时回显照常到达，不必再提示）。 */
  private async withdrawQueued(id: string, reason: "user" | "interrupted"): Promise<void> {
    if (!this.queuedSends.has(id)) {
      if (reason === "user") this.emit({ type: "jump_withdraw_failed", id });
      return;
    }
    const cancelled = (await this.cancelInCli(id)) === "cancelled";
    const item = cancelled ? this.queuedSends.take(id) : undefined;
    if (item) this.emit({ type: "jump_withdrawn", id, text: item.text, reason });
    else if (reason === "user") this.emit({ type: "jump_withdraw_failed", id });
  }

  /** 从 CLI 的命令队列里撤掉一条消息，结论以命令生命周期为准（见 onCommandLifecycle）：
   *  cancelled = 撤掉了；started = CLI 已取走它（撤不回）；timeout = 等不到结论（按撤不回算）。 */
  private async cancelInCli(id: string): Promise<"cancelled" | "started" | "timeout"> {
    // cancelAsyncMessage 是 SDK Query 的运行时方法（0.3.296 的 .d.ts 没列出），缺席即当撤不回
    const q = this.currentQuery as unknown as { cancelAsyncMessage?: (uuid: string) => Promise<boolean> } | null;
    if (!q?.cancelAsyncMessage) return "timeout";
    // 先挂上等待再发请求：结论帧可能和回执一起到
    const outcome = new Promise<"cancelled" | "started" | "timeout">((resolve) => {
      const timer = setTimeout(() => {
        this.lifecycleWaiters.delete(id);
        resolve("timeout");
      }, CANCEL_SETTLE_MS);
      this.lifecycleWaiters.set(id, (o) => {
        clearTimeout(timer);
        resolve(o);
      });
    });
    let settled = false;
    void outcome.then(() => { settled = true; });
    for (let attempt = 0; attempt < CANCEL_RESENDS && !settled; attempt++) {
      let acked = false;
      try {
        acked = (await q.cancelAsyncMessage(id)) === true;
      } catch {
        break;
      }
      if (acked) {
        this.resolveLifecycle(id, "cancelled");
        break;
      }
      await Promise.race([outcome, new Promise((r) => setTimeout(r, CANCEL_RESEND_MS))]);
    }
    return outcome;
  }

  /** 本回合的消息还没开跑就被撤掉了：当场收尾（CLI 不用重启，模型根本没收到它）。 */
  private settleCancelledHead(head: NonNullable<SessionWorker["turnHead"]>): void {
    if (this.turnHead !== head) return;
    this.withdrawPending = null;
    this.clearInterruptFallback();
    this.turnHead = null;
    this.turnActive = false;
    this.emit({ type: "message_stop", stop_reason: "interrupted", total_cost_usd: null, usage: null });
    // 气泡必须撤掉（否则对话里有一条模型不知道的消息）
    this.emit({ type: "user_message_withdrawn", id: head.id, text: head.text });
  }

  /** 打断：先撤回全部排队消息（对齐 CLI 的 Esc：排队的退回输入框，不在打断后接着跑），
   *  再打断当前回合。顺序要紧——排队消息在 CLI 里，先打断的话它们会立刻开下一轮。
   *  本回合的消息若还没开始执行（CLI 没回显），直接从队列撤掉它、当场收尾：打断拦不住
   *  还在排队的消息，CLI 也不用重启。 */
  private async interruptAndWithdrawQueue(): Promise<void> {
    await Promise.all(this.queuedSends.ids().map((id) => this.withdrawQueued(id, "interrupted")));
    const head = this.turnHead;
    if (head && !head.started && this.turnActive) {
      if ((await this.cancelInCli(head.id)) === "cancelled") {
        this.settleCancelledHead(head);
        return;
      }
      if (this.turnHead !== head || !this.turnActive) return; // 等结论期间本轮已收尾
    }
    // interrupt 的拒绝是预期结果（用户已点中断，SDK 侧无事可打断）——契约性吞掉。
    await this.currentQuery?.interrupt().catch(() => {});
    // 打断恰好落在「消息刚开跑、本轮的 abort 还没就位」的空档会被吞掉（2026-10-20 冒烟实锤：
    // interrupt 回执正常，模型照写，只能等 10 秒兜底杀进程）。本轮 1 秒内没收尾就再打一次。
    const turnNo = this.settledTurns;
    for (let i = 0; i < REINTERRUPT_ATTEMPTS; i++) {
      await new Promise((r) => setTimeout(r, REINTERRUPT_AFTER_MS));
      if (this.stopped || !this.turnActive || this.settledTurns !== turnNo || !this.currentQuery) return;
      await this.currentQuery.interrupt().catch(() => {});
    }
  }

  /** 本回合开头那条消息能不能整条撤回：模型还没任何输出、之前有可回到的历史、能定位 transcript。 */
  private withdrawableTurnHead(): { id: string; text: string } | null {
    const head = this.turnHead;
    if (!this.turnActive || !head || head.outputSeen || !head.hadHistory) return null;
    if (this.automationConfig || !this.resumeSource || !this.subprocessConfigDir()) return null;
    return { id: head.id, text: head.text };
  }

  /** 主线程 assistant 消息：出现正文或工具调用 = 本回合已有输出，开头那条不再可撤回
   *  （只有思考不算——思考丢了不可惜，CLI 也照撤）。 */
  private noteAssistantOutput(msg: SDKAssistantMessage): void {
    if (!this.turnHead || this.turnHead.outputSeen) return;
    const blocks = msg.message?.content;
    if (Array.isArray(blocks) && blocks.some((b) => b.type === "text" || b.type === "tool_use")) {
      this.turnHead.outputSeen = true;
    }
  }

  /** 撤回的收尾（query 已拆、CLI 已退出，文件不再被写）：把 transcript 从这条消息起截掉，
   *  广播撤回。截断失败 = 只算普通打断（消息留在对话里），不报错打扰。 */
  private completeWithdraw(w: { id: string; text: string }): void {
    const configDir = this.subprocessConfigDir();
    if (!configDir || !this.resumeSource) return;
    try {
      truncateTranscriptAt(configDir, this.resumeSource, w.id);
    } catch (e) {
      console.error("[withdraw] truncate transcript failed, message kept:", e);
      return;
    }
    this.emit({ type: "user_message_withdrawn", id: w.id, text: w.text });
  }

  /** query 被拆掉（abort）而 while 要重建：CLI 里排着的消息跟着进程没了，按原样预置给
   *  重建后的 query（去掉 priority——新 CLI 空闲，直接当新回合）。仍留在账本里，回显时照常广播。 */
  private requeueQueuedSends(): void {
    if (this.stopped) return;
    for (const id of this.queuedSends.ids()) {
      const item = this.queuedSends.take(id) as QueuedSend;
      const { priority: _p, ...message } = item.message;
      this.queuedSends.add({ ...item, message });
      this.nextQueryInjections.push(message);
    }
  }

  /** 回合出错、循环退出（不会重建）：排队消息没机会执行了，退回给发出它的那一端。 */
  private dropQueuedSends(): void {
    for (const item of this.queuedSends.takeAll()) {
      this.emit({ type: "jump_withdrawn", id: item.id, text: item.text, reason: "turn_failed" });
    }
  }

  /** 值守回报投进本会话：只在空闲（query 活着、没有在飞的回合）时投，忙就交回 false 让值守稍后重试。
   *  走与用户消息同一条路（pushUserMessage → 广播 user_message），所有客户端都看得见；
   *  display 带 watch_report 块，桌面渲染成系统卡片。 */
  private deliverWatchReport(r: WatchReport): boolean {
    if (this.stopped) return true; // 会话没了，丢弃
    if (!this.currentQuery || this.turnActive) return false;
    this.taskTracker.markResetOnNextCreate();
    this.pushUserMessage(watchReportPrompt(r), undefined, [{ type: "watch_report", ...r }]);
    this.turnActive = true;
    return true;
  }

  /** spawn 期参数在会话中变了（换供应商）：拆掉当前 query，让本条
   *  消息由**重建后的** query 承接。
   *
   *  链路：abort → for await 抛 AbortError → catch 的 AbortError 分支（retireIterators
   *  作废旧迭代器 → while 再迭代一轮）→ 用新 env 重建。重建是**原地 resume**：
   *  resumeSource 已由 session_init 过户成真实会话 id，且不设 shouldForkNextConnect，
   *  故 forkSession 不生效、会话 id 不变（三端不 re-key）。
   *
   *  **不发任何回合终态事件**：query 是被我们主动拆的，不是回合结束。谎报
   *  message_stop/interrupted 会翻 isBusy，还会给上一条消息盖一个假档位徽章。 */
  private restartQueryInPlace(): void {
    this.restartPending = true;
    this.abortController?.abort();
  }

  // ---- interrupt 兜底终态 ----
  // 契约面：对接文档规程 7 说「超时后用 interrupt 驱动终态」，但打断只是转发给 SDK，
  // 兑现与否取决于 CLI——引擎不做兜底时，收不了尾的那一轮会永远挂着
  // （2026-09-23 对接方现场：轮次超时 → interrupt → 「未收尾」→ 下一轮只能重建会话）。

  /** 撤掉兜底计时器（本轮已有终态、或会话要停了，都不该再补）。 */
  private clearInterruptFallback(): void {
    if (this.interruptFallbackTimer === null) return;
    clearTimeout(this.interruptFallbackTimer);
    this.interruptFallbackTimer = null;
  }

  /** 交付打断之后挂一条兜底：没有 query 可打断时没有宽限可言，直接收尾；
   *  有 query 时先让它兑现，宽限期内没等到本轮终态才收尾。 */
  private armInterruptFallback(): void {
    if (!this.turnActive) return; // 没有在飞的轮次，没有可收的尾
    this.clearInterruptFallback();
    if (!this.currentQuery) {
      this.settleInterruptedTurn();
      return;
    }
    this.interruptFallbackTimer = setTimeout(() => {
      this.interruptFallbackTimer = null;
      if (!this.stopped) this.settleInterruptedTurn();
    }, INTERRUPT_SETTLE_GRACE_MS);
  }

  /** 收不了尾的那一轮的兜底收尾：补一条 interrupted 终态（形状与 stop() 的自动化兜底
   *  同款），并把不再响应打断的 query 真拆掉——留着一个永不回包的 query，下一轮 send
   *  会被它吞掉（轮次永远起不来），worker 就此楔死。abort 走既有链路：catch 里作废迭代器
   *  → while 再迭代一轮，下一条 send 原地 resume 重建。 */
  private settleInterruptedTurn(): void {
    if (!this.turnActive) return;
    this.turnActive = false;
    this.emit({ type: "message_stop", stop_reason: "interrupted", total_cost_usd: null, usage: null });
    // 主动拆：catch 必须认出这次 abort（真 SDK 抛的不是 AbortError），否则会报一条错并
    // break 掉循环——下一条消息就没人接了（2026-10-20 冒烟实锤）。
    if (this.currentQuery) this.restartPending = true;
    this.abortController?.abort();
  }

  /** SDK canUseTool 回调：无人应答支线守卫逻辑归位 permissions.ts 的
   *  makeGuardedCanUseTool（域归位，拆分批 3）——这里只组装：permMgr 人工确认
   *  回调 + 支线活值 getter（btw/automation 会在 handleSend 里动态翻转）。 */
  private makeCanUseToolCallback(): CanUseTool {
    return makeGuardedCanUseTool({
      permissionCallback: this.permMgr.makeCallback(
        (e) => this.emit(e),
        this.subagentTracker,
        () => this.planDelegationAvailable && !this.planDelegation.active,
      ),
      isAutomation: () => !!this.automationConfig,
      toolGuard: (tool, input, agentId) => this.executionPolicy.denyReason(tool, !!this.subsessionParent, input, !!agentId),
    });
  }

  // ---- Aide 权限策略 ----

  /** 策略快照入口（send 首带 / update_permission_policy 推送）：委托 SessionPolicy
   *  （revision 单调不回退、会话级规则去重入库、权威 hook 生成，见 policy/sessionHook.ts）。 */
  applyPermissionPolicy(snapshot: PermissionPolicySnapshot): void {
    this.policy.applySnapshot(snapshot);
  }

  addSessionRules(drafts: PermissionRuleDraft[]): void {
    this.policy.addSessionRules(drafts);
  }

  // ---- 权限模式 ----

  /** 薄委托：绑定当前 query 交给 PermissionModeController（账本与切换语义见 permissionModes.ts）。 */
  private applyPermissionMode(mode: string): void {
    this.permModes.apply(mode, this.currentQuery);
  }

  // ---- 模型相关 ----

  private async emitModelsAvailable(q: Awaited<ReturnType<typeof query>>): Promise<void> {
    const models = await this.modelRoster.adoptFromInit(q, this.currentModel, this.modelAllowlist);
    // adoptFromInit 失败（SDK 版本不支持）返回 null——静默跳过（原语义）
    if (models) {
      this.emit({
        type: "models_available", models, current: this.currentModel,
        sdk_roster: this.modelRoster.sdkRoster,
      });
    }
  }

  // ---- OutputTail（per-SessionWorker，替代模块级全局；池逻辑见 engine/tailPool.ts） ----

  startOutputTail(id: string, outputFile: string): void {
    this.outputTails.start(id, outputFile, (e) => this.emit(e));
  }

  stopOutputTail(id: string): void {
    this.outputTails.stop(id);
  }

  stopAllOutputTails(): void {
    this.outputTails.stopAll();
  }

  // ---- BgTaskTail（后台 shell 任务输出，per-SessionWorker；finalFlush 差异 注入在 bgTaskTails 池的构造处，见字段声明） ----

  startBgTaskTail(id: string, outputFile: string): void {
    this.bgTaskTails.start(id, outputFile, (e) => this.emit(e));
  }

  stopBgTaskTail(id: string): void {
    this.bgTaskTails.stop(id);
  }

  stopAllBgTaskTails(): void {
    this.bgTaskTails.stopAll();
  }

  // ---- 命令处理（替代原先 index.ts 的 rl.on("line",...)） ----

  private enqueueSend(cmd: Extract<SidecarCommand, { cmd: "send" }>): void {
    // send 处理链抛错（handleSend 同步段异常，如 buildUserMessage）不能静默吞：
    // 报 error 帧（对齐 startLoop:1254 的错误上报）；catch 后 promise 恢复
    // resolved，队列照常推进（吞拒绝是队列语义需要，不是吞错误）。
    const reportSendError = (e: unknown) => {
      this.emit({ type: "error", message: String((e as Error)?.message ?? e), fatal: false });
    };
    if (this.sendQueue) {
      const next = this.sendQueue.then(() => this.handleSend(cmd));
      const tracked = next.catch(reportSendError);
      this.sendQueue = tracked;
      void tracked.finally(() => {
        if (this.sendQueue === tracked) this.sendQueue = null;
      });
      return;
    }

    const pending = this.handleSend(cmd);
    if (!cmd.images?.length && !cmd.input_documents?.length) {
      // 不进串行队列（无图片 probe，不需要排队），但拒绝照样要上报：此前这里是
      // `void pending`，handleSend 同步段一抛就成了无人接的 rejection——没有
      // user_message、没有 error 帧，前端永远停在「正在思考」。
      void pending.catch(reportSendError);
      return;
    }

    const tracked = pending.catch(reportSendError);
    this.sendQueue = tracked;
    void tracked.finally(() => {
      if (this.sendQueue === tracked) this.sendQueue = null;
    });
  }

  handleCommand(cmd: SidecarCommand): void {
    if (cmd.cmd === "send") {
      if (this.executionPolicy.revoke(cmd.prompt, cmd.display)) {
        this.emit({ type: "notification", message: "电脑操作授权已撤销。", notification_type: "info" });
      }
      this.enqueueSend(cmd);

    } else if (cmd.cmd === "permission_response") {
      if (cmd.planExecution !== undefined) {
        const plan = this.permMgr.planForDelegation(cmd.id);
        // 迟到/重复应答不再派第二次；不合法组合也不能被当成普通批准放行。
        if (!plan) return; // 重复/迟到应答幂等，不再派第二次。
        if (!this.planDelegationAvailable || this.planDelegation.active || cmd.approved !== true || cmd.response || cmd.planExecution !== "subsession") {
          this.emit({ type: "error", message: "这条计划当前不能派给子会话；未批准主会话执行。", fatal: false });
          return;
        }
        this.applyPermissionMode("plan");
        const message = this.planDelegation.begin(plan);
        // 不放行 ExitPlanMode：让主会话只整理已有上下文并调用原有 session_spawn。
        this.permMgr.resolve(cmd.id, { kind: "deny", message });
        return;
      }
      // 形状归一（标签形态 / 兼容扁平形态 → 规范决策）是本分支**唯一**的读法：
      // 下面只碰 decision，不再各自解释字段组合（词汇与规则见 engine/permissionResponse.ts）。
      const verdict = classifyPermissionResponse(cmd);
      if (!verdict.ok) {
        // 不可判的形状（stdin 协议面，类型不等于可信）。
        // 不静默吞（N1），并按拒绝 fail-closed 收尾：绝不把挂起请求悬死。
        this.emit({ type: "error", message: `permission_response ${verdict.reason}`, fatal: false });
        this.permMgr.resolve(cmd.id, { kind: "unanswered", reason: verdict.reason });
        return;
      }
      const outcome = this.permMgr.resolve(cmd.id, verdict.decision);
      if (outcome?.mismatch) {
        // 类别不匹配（如给 Bash 发 answer）：resolve 内已按拒绝 fail-closed 结算，
        // 这里只负责让对端看见（N1）并早退——**不放行附随**，避免出现"模式切了但
        // 工具被拒"的不一致。
        this.emit({ type: "error", message: `permission_response ${outcome.mismatch}`, fatal: false });
        return;
      }
      // 放行附随（会话级规则 + 模式迁移）：读法收拢在 approvedExtras——非放行臂返回
      // null，天然守住「拒绝/取消不带 sessionRules，只走允许路径」。
      const extras = approvedExtras(verdict.decision);
      if (extras?.sessionRules?.length) {
        // 规则入库**不依赖 resolve 是否命中挂起项**——历史行为如此（"文件族展开去重"
        // 的既有用例就用未知 id 驱动），入库与会话状态无关；命中与否只影响下面的
        // 模式迁移（它需要 outcome.toolName 才能判 ExitPlanMode/EnterPlanMode）。
        this.addSessionRules(extras.sessionRules);
      }
      // 未知/迟到 id：静默——幂等重复应答是正常时序，不是错误（既有语义）。
      if (!outcome) return;
      // 放行后的模式迁移决议（ExitPlanMode / EnterPlanMode / nextMode 三分支，
      // 原注释随迁）收拢在 permissionModes.ts 的 resolveApprovedTransition（拆分批 3）。
      const transition = resolveApprovedTransition(outcome.toolName, extras?.nextMode);
      if (transition) {
        this.applyPermissionMode(transition.mode);
        if (transition.approveEdits) this.permMgr.approveMatching(EDIT_TOOL_NAMES);
      }

    } else if (cmd.cmd === "update_permission_policy") {
      this.applyPermissionPolicy(cmd.policy);

    } else if (cmd.cmd === "interrupt") {
      this.planDelegation.clear();
      this.executionPolicy.endTurn();
      // 打断：排队消息撤回（退回输入框，见 interruptAndWithdrawQueue）；挂起的权限确认
      // 也一并撤销（policy hook 的 ask 路径没有 SDK signal，靠 cancelAll 兜底）。
      this.permMgr.cancelAll();
      cancelAllLspQueries("interrupted");
      // 内嵌浏览器挂起查询同理：用户已打断，继续等 Rust 回包没有意义（回包来了也会被静默丢弃）。
      cancelAllBrowserQueries("interrupted");
      cancelAllComputerQueries("interrupted");
      // 用户亲手打断、模型还没任何输出：开头那条消息整条撤回（本回合 result 到达后兑现，见 finishTurn）
      if (cmd.withdraw) this.withdrawPending = this.withdrawableTurnHead();
      void this.interruptAndWithdrawQueue();
      // 兜底：打断不保证兑现——没有 query 可打断时整句是空操作，CLI 卡在端点上时投出去
      // 也没人应答。两种情况这一轮都永远收不了尾，网关的会话状态机就回不到干净态。
      this.armInterruptFallback();

    } else if (cmd.cmd === "withdraw_queued") {
      void this.withdrawQueued(cmd.queue_id, "user");

    } else if (cmd.cmd === "stop_bg_task") {
      // 终止后台任务：SDK stopTask 后 CLI 会发 task_notification(status:"stopped")，
      // 终态走 mapper 既有通道（停 tail + bg_task_ended），这里不合成任何事件。
      // query 未起（会话还没发过消息）或任务不存在时安静吞掉——stopTask 拒绝
      // （任务已终态等）同样是预期结果，契约性吞掉。
      this.currentQuery?.stopTask(cmd.task_id).catch(() => {});

    } else if (cmd.cmd === "set_permission_mode") {
      this.applyPermissionMode(cmd.mode);
      // 与「进入自动模式」按钮同语义：切到 auto/bypass 时把切换之前已挂起的
      // 编辑请求连带放行——否则旧弹窗留在屏幕上，而前端 currentMode 已是新模式，
      // 「进入自动模式」按钮又被藏起来，用户只能逐条点掉。
      if (EDIT_AUTO_MODE_NAMES.has(cmd.mode)) this.permMgr.approveMatching(EDIT_TOOL_NAMES);

    } else if (cmd.cmd === "set_model") {
      const q = this.currentQuery;
      // 因果门意图记笔：仅 query 在跑时记（deferred 分支不触 hook，记了会残留误认）。
      if (q) this.userSwitchIntent.note(cmd.model);
      applyModelSwitch({
        // cmd.model 是下拉 value = 真名。SDK 的 setModel 认的是它自己那份别名，
        // 这里包一层翻译——modelSwitch 内部只跟真名打交道，不需要知道别名存在。
        model: cmd.model,
        query: q ? { setModel: (m) => q.setModel(this.modelRoster.toSdkModel(m)) } : null,
        models: this.modelRoster.models,
        currentModel: this.currentModel,
        emit: (e) => this.emit(e),
        commit: (m) => { this.currentModel = m; },
      });
    } else if (cmd.cmd === "model_switch_confirm_decision") {
      // 模型切换成本确认的用户决定 → 挂起的 PreModelSwitch hook 裁决。
      // ID 对不上（过期弹窗晚到）是正常时序：guard 内部静默忽略。
      this.modelSwitchGuard?.resolveConfirm(cmd.confirm_id, cmd.approve);

    } else if (cmd.cmd === "set_effort") {
      this.applyEffort(cmd.effort);
    }
  }

  private async handleSend(cmd: Extract<SidecarCommand, { cmd: "send" }>): Promise<void> {
    if (this.stopped) return;
    // 有新消息进来：不睡了（下一次收轮重新计时）
    this.idleSleep.cancel();
    // 有新消息进来：值守的回报有人看，清零「连续无人回应」计数
    if (!this.profileInitialized) {
      this.sessionProfile = cmd.session_profile ?? "assistant";
      this.profileInitialized = true;
    }
    if (cmd.conversation_mode) this.conversationMode = cmd.conversation_mode;
    if (cmd.input_documents?.length) {
      if (!this.prepareInput) throw new Error("当前宿主不支持文档附件解析");
      cmd = await this.prepareInput(cmd);
      if (this.stopped) return;
    }
    this.watches.userActivity();
    this.applySendRuntimeConfig(cmd);
    // 自动回报不改变委派；交接期间用户的新消息是补充指令，不能丢掉已批准的计划。
    if (!cmd.display?.some(b => b.type === "subsession_report") && !cmd.automation) this.planDelegation.noteUserMessage();
    if (cmd.auto_title !== undefined) this.autoTitle = cmd.auto_title;
    // 归一在入口完成（守门）：非法/未知值绝不进 worker 状态，applyOutputStyle 只
    // 面对值域内的值或 null。
    if (cmd.output_style !== undefined) this.outputStyle = normalizeOutputStyle(cmd.output_style);
    // 首条 send 携带的策略快照在 query 起来前落地——PreToolUse hook 首次评估就能用。
    if (cmd.permission_policy) this.applyPermissionPolicy(cmd.permission_policy);
    // 语言服务器预热：**每条 send** 按本工作区开关同步。开关默认关（由用户主动开启），
    // 开着才预热——grep 顺带作答只在这之后（isLspWarm）才生效。fire-and-forget。
    syncLspWarmth(
      cmd.cwd ?? this.cwd ?? "",
      this.sessionProfile !== "chat" && cmd.lsp_enabled === true,
      (cmd.lsp_languages ?? []).length > 0,
      (e) => this.emit(e),
    );
    if (this.stopped) return;

    // 图片附件入口校验（同步——下面的同步前缀里发生着会话标题、权限模式等副作用）。
    // 抛错由 enqueueSend 报成非致命 error 帧：该条 send 整体拒发，不静默丢消息。
    const images = normalizeInlineImages(cmd.images);

    // 供应商切换 = 原地换连接，**不 fork**：会话 id 不变，三端不 re-key。
    // 旧做法 forkSession 会让 SDK 发一个新 id 的 session_init——已定名的交互会话
    // 换 id 前端没有对应路径（被当成自动化会话摘走 store/状态），表现为「发了消息
    // 看不到、tab 状态变关闭但还在思考」（2026-10-09 实锤）；且确认框承诺的是
    // 「这条会话改用新供应商」，供应商身份落盘在原 id 上，fork 自相矛盾。
    // query 未起（进程已退）→ 下面 !currentQuery 分支按 resume_session_id 原地 resume，
    // 新 env 随 spawn 落地；query 活着 → 记账，空闲时原地重建（见下方漂移分支）。
    if (cmd.provider_switched) this.providerDriftPending = true;

    // 自动化运行（调度器发起的无人值守会话）：存配置，白名单裁决在
    // makePolicyHook / makeCanUseToolCallback 里读它。转录落盘（不动
    // persistSession）；resume_session_id（蒸馏轮）走下方既有通道。
    // 会话转录在作用域隔离根（如在自动化运行的会话里回复）：之后每次建 query 都
    // 指向它——resume 才找得到转录，后续轮次也续写在同一份转录里。
    if (cmd.config_dir) this.sessionConfigDir = cmd.config_dir;
    // 子会话：父会话 id（深度 1 闸门 + message_stop 带 result 给 Host 组回报）
    if (cmd.subsession_parent) this.subsessionParent = cmd.subsession_parent;

    if (cmd.automation) {
      this.automationConfig = buildAutomationConfig(cmd.automation);
      // 蒸馏轮 fork：resume 运行会话的上下文但写成新 SDK 会话——worker re-key
      // 到运行会话 id 会让「关运行 tab → session_stop」之类的命令误杀蒸馏轮
      if (cmd.automation.fork) this.shouldForkNextConnect = true;
    }

    // 新一轮用户消息：不立即清 TODO——让旧轮在过渡期仍可见，等本轮首个新
    // TaskCreate 落地时再覆盖式清空（用户要的「有新 todo 才覆盖」）。无新
    // TaskCreate 则旧 task 保留；新轮 Claude 用 TaskUpdate 推进旧 task 时旧
    // taskId 仍在表里能命中（原 reset() 会清掉导致推进被吞——mark 保留 tasks 修这个）。
    this.taskTracker.markResetOnNextCreate();

    // 首条消息：启动 query 循环
    if (!this.currentQuery) {
      if (cmd.permission_mode) this.applyPermissionMode(cmd.permission_mode);
      // 重开已有会话：resume_session_id → resumeSource，startLoop 据此 resume。
      // 普通新会话不带这字段，resumeSource 保持空 → 全新会话。
      if (cmd.resume_session_id) {
        this.resumeSource = cmd.resume_session_id;
        this.resumedFromHistory = true;
      }
      // 自动命名：只有「全新会话」（非 resume / 非 btw / 非供应商切换 fork）
      // 才生成标题——老会话已有名字，fork 会话语义上属于源会话。标题由一次性
      // haiku 快速档 query（无工具）根据首条用户消息生成，失败退回本地规则清洗。
      if (
        this.autoTitle &&
        !this.titleAttempted &&
        !cmd.resume_session_id &&
        !cmd.provider_switched
      ) {
        void this.emitSessionTitle(cmd.prompt, cmd.display);
      }
      this.startLoop(
        cmd.cwd ?? this.cwd,
        cmd.trusted !== false,
      );
      this.markTurnHead(this.directSend(cmd, images), cmd.prompt, cmd.display);
      this.turnActive = true;
      return;
    }

    // 忙时发送：交给 CLI 排队，不打断当前回合。前面还有排队消息时（回合刚收尾、CLI 正要
    // 拿它开下一轮），后来的这条也得排在它后面、等回显再广播——否则气泡顺序和模型收到的
    // 顺序对不上。
    if (this.currentQuery && ((cmd.jump_queue && this.turnActive) || this.queuedSends.size > 0)) {
      this.enqueueQueuedSend(cmd.queue_id, cmd.prompt, images, cmd.display);
      return;
    }

    // spawn 期参数漂移（供应商连接身份）：本条消息归重建后的 query。只在回合空闲时
    // 拆——在飞的回合不为此牺牲（拆了就是丢输出），漂移留在账上，下一个空闲的 send
    // 再兑现。档位（含快速）是热切的（applyFlagSettings），不重启、也不关思考。
    if (this.currentQuery && !this.turnActive && this.providerDriftPending) {
      this.markTurnHead(this.directSend(cmd, images, "nextQuery"), cmd.prompt, cmd.display);
      this.restartQueryInPlace();
      return;
    }

    // 普通续发。注意不回放 cmd.permission_mode：query 存活期间权限模式由
    // set_permission_mode 实时通道独占（前端下拉切换必发），消息里带的只是
    // 发送时刻的快照——handleSend 可能被图片 probe 推迟（enqueueSend 串行化），
    // 等待期间用户切的新模式会被这里的旧值回退。模式随消息携带只保留给
    // 上面「首条消息」分支（进程未起时 set_permission_mode 静默失败的兜底）。
    const id = this.directSend(cmd, images);
    if (!this.turnActive) this.markTurnHead(id, cmd.prompt, cmd.display);
    this.turnActive = true;
  }

  // ---- 主循环 ----

  async startLoop(
    cwd?: string,
    trusted = true,
  ): Promise<void> {
    // 本循环最后 spawn 的 query（代际守卫用，见 finally）。
    let loopQuery: Awaited<ReturnType<typeof query>> | null = null;
    try {
      while (!this.stopped) {
        try {
          // 换轮第一件事，且必须在下面任何 await 之前：handleSend 是「先调
          // startLoop、再 pushUserMessage」，本函数一旦 await 装配，用户消息就
          // 已经落进共享队列了——上一轮若异常终止，它的孤儿迭代器此刻还挂在
          // resolveNext 上，会把那条消息 shift 走（详见 retireIterators 注释）。
          this.queue.retireIterators();
          // 构造显式 env 传给 CLI subprocess（组装规矩见 engine/cliEnv.ts：进程 env 为底
          // → per-session 覆盖 → automation 会话目录 → effort / EXTRA_BODY 显式删除 → 固定注入）
          const cliEnv = buildCliEnv({
            processEnv: process.env,
            envOverrides: this.envOverrides,
            configDirOverride: this.automationConfig?.sessionDir || this.sessionConfigDir,
          });

          // query 前置准备：内建 MCP 注册 / Aide 指令 / hooks 与 mcpServers 终装
          //（装配细节与历史注释随迁 session-worker/queryContext.ts）。session 适配器
          // 闭包桥接 private 成员（直接传 this 会被名义类型规则挡掉）。
          const effectiveCwd = cwd ?? this.cwd ?? "";
          this.planDelegationAvailable = this.sessionProfile !== "chat" && subsessionToolsMounted({
            isChild: !!this.subsessionParent, automation: !!this.automationConfig, trusted, env: process.env,
          });
          const queryCtx = await prepareQueryContext({
            sessionProfile: this.sessionProfile,
            cwd: effectiveCwd,
            trusted,
            // 附加根的记忆注入只在 spawn 期进 system prompt（F6：中途 @ 的走消息级
            // 目录段当轮送达）
            attachedDirs: this.collaborationDirs,
            // read_memory 的工程根，现取：协作范围（普通目录不自动纳入记忆上下文）
            // + 本轮用户消息里圈选的文档所关联的工作区（随最新一条消息整表替换，见 KbScopeStore）。
            memoryRoots: () => [...new Set([...this.collaborationDirs, ...this.kbScopes.linkedRoots()])],
            processEnv: process.env,
            sessionEnv: sessionEnvOf(process.env, this.envOverrides),
            emit: (e) => this.emit(e),
            kbScopes: this.kbScopes,
            watches: this.watches,
            automationConfig: this.automationConfig,
            isSubsession: !!this.subsessionParent,
            subsessionSpawn: (args, run) => this.planDelegation.spawn(args, run),
            computerDenial: () => this.executionPolicy.computerDenial(),
            computerGrant: (quote, scope) =>
              this.automationConfig
                ? !this.automationConfig.fork && this.automationConfig.mcpAllowlist.includes("aide-computer")
                  ? { ok: true, message: "本自动化任务创建时已授权操作电脑，无需再确认。" }
                  : { ok: false, message: "Automation runs cannot authorize computer use." }
                : this.executionPolicy.authorize(quote, scope),
            subsessionContext: () => ({
              permissionMode: this.permModes.current,
              model: this.currentModel,
              effort: this.currentEffort,
            }),
            session: {
              makePolicyHook: (hookCwd) => this.policy.makeHook(hookCwd),
              makeStopEffortHook: () => this.makeStopEffortHook(),
              makeModelSwitchGuard: () => this.makeModelSwitchGuard(),
            },
          });

          // 每次迭代新建 abort 信号：abort 过的 controller 不能复用（回滚后
          // 下一轮 query 需要全新的）。回滚时 abort 杀 CLI 进程、停一切写入。
          this.abortController = new AbortController();
          // 预置注入（图片回滚 / 供应商漂移重启）先 yield——私有迭代器，无共享
          // queue 竞态；再 yield* 共享 queue（后续用户消息走 MessageQueue 正常通道）。
          const injections = this.nextQueryInjections;
          this.nextQueryInjections = [];
          const queueIter = this.queue[Symbol.asyncIterator]();
          const promptIter = (async function* () {
            yield* injections;
            yield* queueIter;
          })();
          const q = this.queryFn({
            prompt: promptIter,
            // spawn options 装配迁 session-worker/queryOptions.ts（字段与展开链
            // 顺序是承重语义，注释随迁）——这里只组装 parts。
            options: buildSpawnQueryOptions({
              runtime: {
                abortController: this.abortController,
                // permModes.current 在 PermissionModeController.apply 里按白名单校验后才写，
                // 断言为 SDK 字面量联合（含 auto/dontAsk）只表达"必然是合法值"。
                permissionMode: this.permModes.current as PermissionMode,
                canUseTool: this.makeCanUseToolCallback(),
                ctx: queryCtx,
                cliEnv,
              },
              workspace: {
                trusted,
                cwd: effectiveCwd,
                cwdParam: cwd,
                cwdWorker: this.cwd,
                // 账本在 spawn 时落地（中途 @ 的走 applyFlagSettings，见 applyAttachedDirs）
                additionalDirs: this.additionalDirs,
              },
              branch: {
                sessionProfile: this.sessionProfile,
                conversationMode: this.conversationMode,
                automationConfig: this.automationConfig,
              },
              model: {
                sdkModel: this.currentModel ? this.modelRoster.toSdkModel(this.currentModel) : "",
                effort: this.currentEffort,
              },
              fork: { resumeSource: this.resumeSource ?? "", shouldFork: this.shouldForkNextConnect },
            }),
          });
          this.currentQuery = q;
          loopQuery = q;
          this.providerDriftPending = false; // 新 env 已随本次 spawn 落地
          this.shouldForkNextConnect = false;
          const usageLog = new UsageLog({
            configDir: this.subprocessConfigDir() || join(homedir(), ".aide", "claude"),
            routingId: this.routingKey,
            parentSessionId: this.subsessionParent,
          });
          // 输出样式：必须在首轮 prompt 被 CLI 取走之前落地（晚一步 = 第一条消息
          // 不变样，故不能挪到 session_init 之后）。只在建 query 时应用这一次——
          // 值虽每条 send 都刷新，但刻意不做会话中热切（见 outputStyle.ts 头注）。
          await applyOutputStyle(this.outputStyle, q);
          // 内建 hook 清单回传前端（扩展设置页 hook 列表用；Task 10 消费，重复 emit 幂等）。
          this.emit({ type: "builtin_hooks_manifest", manifest: queryCtx.hookManifest });

          // 回合消息分派（顺序语义与历史注释见 session-worker/turnMessages.ts；
          // 状态经 TurnContext 闭包注入，模块本身无状态）。
          const turn: TurnContext = {
            markImageRollback: () => { this.rollbackPending = true; this.abortController?.abort(); },
            isAutomation: () => !!this.automationConfig,
            setTurnActive: (v) => { this.turnActive = v; },
            applyPlanMode: () => this.applyPermissionMode("plan"),
            emit: (e) => this.emit(e),
            mapperDeps: this.buildMapperDeps(),
            onUserReplay: (id) => this.onUserReplay(id),
            onCommandLifecycle: (id, state) => this.onCommandLifecycle(id, state),
            onSessionInit: (newSid, qq) => this.handleSessionInit(newSid, qq),
            onMainThreadAssistant: (m) => {
              this.noteAssistantOutput(m);
              this.adoptAssistantModel(m);
            },
            onResult: (qq) => { this.planDelegation.turnEnded(); this.finishTurn(qq); },
          };
          let errorTerminated = false;
          for await (const msg of q) {
            usageLog.observe(msg);
            // 先于分派记账：result 在这里清账，之后 handleQueryMessage 里接入的插队消息
            // 才落进新一轮的账。
            this.btwLedger.recordSdkMessage(msg);
            const verdict = handleQueryMessage(msg, q, turn);
            if (verdict === "continue") continue;
            if (verdict === "terminate") {
              errorTerminated = true;
              // 同步置空 currentQuery：错误帧在 mapSdkMessage 时已发往宿主，续发
              // 可能抢在 break 隐含的 await gen.return()（异步清理，可达数十 ms）
              // 完成之前到达——那一刻必须看到「query 已终」走 !currentQuery 重启
              // 分支，而不是把消息喂进僵尸 query（F3 竞态窗口封闭）。
              this.currentQuery = null;
              break;
            }
          }
          if (errorTerminated) {
            this.dropQueuedSends();
            // 错误终态（F3）：主动回收 CLI 子进程（N4 孤儿红线）。close 放在迭代
            // 结束之后——迭代中 close 自己是已知陷阱（见 finishTurn 的 setImmediate
            // 先例）。worker 不 stopped：下一条 send 走 handleSend 的 !currentQuery
            // 分支以 resume 重启，env 随新 spawn 重新定装。
            q.close();
          }
          // for await 结束（queue closed 或错误终态）→ 退出 while
          break;
        } catch (e: unknown) {
          this.currentQuery = null;
          this.turnActive = false;
          this.toolLifecycle.reset();
          if (this.rollbackPending) {
            // 图片 400：abort 已杀 CLI，回滚历史后下一轮重放干净历史。
            // 回滚本身失败时静默（会话保持现状），不把 AbortError 当错误上报。
            this.rollbackPending = false;
            this.performImageRollback();
          } else if (this.withdrawPending) {
            // 用户撤回执行中的消息（finishTurn 拆的 query）：截 transcript、广播撤回，
            // 然后同 restartPending 一样继续 while、原地 resume 重建（CLI 内存里的旧历史随进程丢掉）。
            this.completeWithdraw(this.withdrawPending);
            this.withdrawPending = null;
            this.restartPending = false;
          } else if (this.restartPending) {
            // spawn 期参数漂移的主动拆：不是错误、更不是回合结束——清账后继续 while，
            // 下一轮用新供应商 env 重建（原地 resume）。
            //
            // 判据必须是**标志位**，不能靠 e.name === "AbortError"：实测真 SDK 的
            // abort 抛出来的 message 是 "Operation aborted"，名字不是 AbortError
            // （2026-09-19 smoke 实锤）——按名字判会掉进下面的错误分支，emit 一条
            // error 帧并 break 掉整个循环，重启就变成「会话死了」。
            this.restartPending = false;
          } else if ((e as Error)?.name !== "AbortError") {
            this.emit({ type: "error", message: String((e as Error)?.message ?? e), fatal: false });
            // 自动化一次性会话：query 循环抛错（SDK 初始化失败等）即终态，
            // 没有「用户下一条消息重试」的后续——自毁防幽灵 worker。
            if (this.automationConfig) setImmediate(() => this.selfTeardown());
            // 非 AbortError = 会话级故障（SDK 初始化失败等）：break 退出循环，
            // 等用户下一条消息重新 startLoop。继续循环会无限快速重试——
            // 2026-08-21 实锤 "Native CLI binary not found" 每秒几十次风暴。
            // fatal:false 语义不变：进程仍存活、等下一条。
            break;
          }
          // 本轮迭代器随这条 query 一起死了（上面两条路径都会回到 while 重开一轮）：
          // 先作废它，否则下面 promote 的插队消息会被它 shift 走，下一轮 query
          // 收不到——与 2026-08-21「abort 后注入丢失」同一机制，见 retireIterators。
          this.queue.retireIterators();
          this.requeueQueuedSends();
        }
      }
    } finally {
      // 代际守卫：只回收仍属于本循环的句柄。terminate 路径已在循环体内同步置空，
      // 窗口期续发可能已抢先 startLoop 换上下一代 query——无守卫会把新句柄误清
      // （isActive/interrupt/stop 全部失联，而新循环还活着）。stop() 先置空的
      // 常规路径在守卫下语义不变。
      if (this.currentQuery === loopQuery) this.currentQuery = null;
    }
  }

  /** mapper 依赖包（每轮迭代重建——partialMode 捕获当轮支线状态）。 */
  private buildMapperDeps(): MapperDeps {
    return {
      sources: this.streamSources,
      tasks: this.taskTracker,
      subagents: this.subagentTracker,
      tools: this.toolLifecycle,
      resolveModelLabel: (m) => this.modelRoster.resolveDropdownValue(m),
      outputTailHooks: {
        start: (id, outputFile, _emit) => {
          // SessionWorker 的 emit 已绑定到实例，忽略传入的 emit
          this.startOutputTail(id, outputFile);
        },
        stop: (id) => this.stopOutputTail(id),
      },
      bgTaskHooks: {
        tracker: this.bgTaskTracker,
        startTail: (id, outputFile) => this.startBgTaskTail(id, outputFile),
        stopTail: (id) => this.stopBgTaskTail(id),
      },
      partialMode: true,
      includeResult: !!this.subsessionParent,
    };
  }

  /** system/init：resumeSource 过户 + 模型名册采纳（原循环 system/init 分支，批 3 纯移动）。 */
  private handleSessionInit(newSid: string | undefined, q: Awaited<ReturnType<typeof query>>): void {
    this.resumeSource = newSid ?? this.resumeSource;
    void this.emitModelsAvailable(q);
  }

  /** 主线程 assistant 消息的模型坐实采纳（原循环 else-if 分支，批 3 纯移动；
   *  分派条件 assistant && !parent_tool_use_id 在 turnMessages，adoptable/去重判定在此）。 */
  private adoptAssistantModel(msg: SDKAssistantMessage): void {
    if (!isAdoptableAssistantModel(msg)) return;
    if (msg.message.model === this.modelRoster.lastConcreteModel) return;
    this.modelRoster.lastConcreteModel = msg.message.model;
    this.currentModel = this.modelRoster.adoptConcreteModel(this.modelRoster.lastConcreteModel);
    if (this.modelRoster.models.length > 0) {
      this.emit({ type: "models_available", models: this.modelRoster.models, current: this.currentModel });
    }
  }

  /** result 终态：工具生命周期复位 + 遥测 + 一次性支线自毁调度（原循环 result
   *  分支，批 3 纯移动）。 */
  private finishTurn(q: Awaited<ReturnType<typeof query>>): void {
    this.toolLifecycle.reset();
    this.settledTurns += 1;
    const head = this.turnHead;
    this.turnHead = null;
    // 撤回待办：本回合确实还没输出（打断和自然收尾可能赛跑）才兑现——拆掉 query，
    // catch 里截 transcript。abort 在迭代体里调用与图片回滚同款（下一次 next 抛出）。
    if (this.withdrawPending) {
      if (head && head.id === this.withdrawPending.id && !head.outputSeen) this.abortController?.abort();
      else this.withdrawPending = null;
    }
    void emitContextUsage(q, (e) => this.emit(e));
    void this.rateLimitReporter.report(q, (e) => this.emit(e));
    // btw/自动化都是一次性会话：回合结束即自毁释放 claude.exe。streaming-input
    // 的 query 不主动关会连进程一起永远挂着——CLI 的 pid 元数据留在
    // ~/.aide/claude/sessions/ 被 list_sessions 扫成侧栏幽灵空会话，
    // 且每条 btw 白占几百 MB（2026-08-02 实锤 pid 9464 挂 12min+）。
    // message_stop 已在本轮迭代经 mapSdkMessage 发出；setImmediate
    // 推迟到迭代体外，避免在 for-await 迭代中 close 自己。
    // （result 成功与错误子类型都走到这里，两条路都自毁。）
    if (this.automationConfig) setImmediate(() => this.selfTeardown());
    // 子会话：开始空闲计时，到点没人理就休眠（进程关掉、下一条消息原地续上）
    else if (this.subsessionParent) this.idleSleep.arm();
  }

  /** 还有关进程会断掉的活：返回原因；没有返回 null。 */
  private idleBusyReason(): string | null {
    if (this.stopped) return "stopped";
    if (this.turnActive) return "turn";
    if (this.queuedSends.size > 0) return "queued";
    if (this.permMgr.pendingCount > 0) return "permission";
    if (this.bgTaskTracker.runningCount > 0) return "bg_task";
    if (this.subagentTracker.activeCount > 0) return "subagent";
    if (this.watches.activeCount > 0) return "watch";
    return null;
  }

  /** Host 叫它现在就睡（父会话被关掉时，名下空闲的子会话一并休眠）。只认子会话；还有活就不睡。 */
  sleepIfIdle(): boolean {
    if (!this.subsessionParent) return false;
    return this.idleSleep.tryNow();
  }

  // ---- 图片 400 回滚 ----

  /** 子进程实际生效的配置根（CLAUDE_CONFIG_DIR）：automation 下发了 session_dir、
   *  或 send 带了 config_dir（回复作用域隔离的会话，如自动化运行）就用它——注册条目（sessions/<pid>.json）与转录 jsonl 都写在它下面，
   *  收尾清理/路径解析必须与启动时一致；否则跟随 sidecar 全局。 */
  private subprocessConfigDir(): string | undefined {
    return this.automationConfig?.sessionDir || this.sessionConfigDir || process.env.CLAUDE_CONFIG_DIR;
  }

  /** 强杀兜底的定位信息：会话 id（= 注册条目里的 sessionId）+ 子进程配置根。
   *  供 SessionManager 登记进 subprocessReaper——SDK 不暴露 claude.exe 的 pid，
   *  只能靠这两个字段反查。 */
  subprocessTarget(): { sessionId: string; configDir: string | undefined } {
    return { sessionId: this.routingKey, configDir: this.subprocessConfigDir() };
  }

  /** 薄接线：回滚执行体已迁 imageRollback.ts 的 rollbackImageHistory（纯移动，
   *  失败静默语义在内）。返回的场景 B 注入消息预置到下一轮私有迭代器——不能
   *  queue.push（旧迭代器挂起的 resolveNext 会吞消息，见 nextQueryInjections 注释）。 */
  private performImageRollback(): void {
    const injection = rollbackImageHistory({
      configDir: this.subprocessConfigDir(),
      sessionId: this.resumeSource,
      emit: (e) => this.emit(e),
    });
    if (injection) this.nextQueryInjections.push(injection);
  }

  // ---- 会话自动命名 ----

  /** 从首条用户消息提炼会话标题：一次性 haiku 快速档 query（无工具、不落盘、不加载
   *  项目配置），只喂用户亲手写的字；任何失败退回本地规则清洗，仍为空则不发事件
   *  （会话保留默认名）。 */
  private async emitSessionTitle(userText: string, display?: UserMessageBlock[]): Promise<void> {
    if (this.titleAttempted) return;
    this.titleAttempted = true;
    const source = titleSourceText(userText, display);
    if (!source.trim()) return;
    const generated = await generateSessionTitle(this.queryFn, {
      userText: source,
      model: process.env.AIDE_TITLE_MODEL || "haiku",
      env: buildCliEnv({ processEnv: process.env, envOverrides: this.envOverrides }),
      cwd: tmpdir(),
      executablePath: resolveClaudeExe(),
    });
    const title = generated ?? titleFromContent(userText, display);
    if (title && !this.stopped) this.emit({ type: "session_title", title });
  }

  // ---- 生命周期 ----

  /** 活跃状态：有 query 在跑 */
  isActive(): boolean {
    return this.currentQuery !== null && this.turnActive;
  }

  /** 测试用：暴露 fork 源（SDK resume 的会话 ID）和 fork 标记。 */
  _testForkState(): { forkSource: string; shouldFork: boolean } {
    return { forkSource: this.resumeSource, shouldFork: this.shouldForkNextConnect };
  }

  /** 测试用：暴露 stopped 标志（验证 stop() 设了标志，startLoop 会退出）。 */
  _testIsStopped(): boolean {
    return this.stopped;
  }

  /** 测试专用：同步触发 emit 链路（→ coalescer → emit 闭包）。
   *  session_init 是非增量事件，deltaCoalescer.push 同步 flush+透传，
   *  所以调用后 SessionManager 的 re-key 立即生效。 */
  _emitForTest(event: ChatEvent): void {
    this.emit(event);
  }

  /** 测试用：暴露 SDK canUseTool callback，验证权限管理器委托。 */
  _testCanUseTool() {
    return this.makeCanUseToolCallback();
  }

  /** 测试用：暴露 Aide 权限策略 PreToolUse hook，验证 allow/deny/ask/无匹配({})。
   *  包装成单参签名：HookCallback 类型上 toolUseID/options 是必填，但策略 hook
   *  只读 input——与其让十来个测试调用点各补两个占位实参，在这里一次适配。 */
  _testPolicyHook(cwd?: string): (input: HookInput) => ReturnType<HookCallback> {
    const hook = this.policy.makeHook(cwd);
    return (input) => hook(input, undefined, { signal: new AbortController().signal });
  }

  /** 测试用：直接注入策略快照（不经过 send/update_permission_policy 命令路径）。 */
  _testApplyPermissionPolicy(snapshot: PermissionPolicySnapshot): void {
    this.applyPermissionPolicy(snapshot);
  }

  /** 测试用：暴露待发送用户消息数，验证拒绝图片时不会入队。 */
  _testQueueLength(): number {
    return this.queue.size;
  }

  /** 测试用：会话级规则条数（验证去重不堆积）。 */
  _testSessionRuleCount(): number {
    return this.policy.ruleCount;
  }

  /** btw 支线回合结束自毁：关 query/queue 释放 claude.exe，并通知 manager 把自己
   *  摘出注册表。静默路径——stop() 本身不发 session_dead，前端 done 态不被打扰。
   *  收尾再清掉本会话的 claude.exe pid 注册条目：条目是 claude.exe 启动时写的，
   *  强杀不清理，残留会被 list_sessions 第二遍扫描成侧栏幽灵会话
   *  （2026-09-02 实锤：git-commit 支线的 cypress-agent-c6）。 */
  private selfTeardown(): void {
    if (this.stopped) return;
    this.stop();
    this.onSelfStop?.(this);
    // 注册条目跟随子进程实际生效的配置根（automation 隔离后条目写在
    // <sessionDir>/sessions/ 下，清全局就漏了——幽灵会话回归）
    removeSessionRegistryEntryFromEnv(
      { CLAUDE_CONFIG_DIR: this.subprocessConfigDir() },
      this.routingKey,
    );
  }

  /** 停止会话：关闭 query，释放 claude.exe，清理资源 */
  /** btw 侧问：走存活主 query 的官方 side_question 控制通道——进程内完成，不起新
   *  进程（老路每次提问 spawn 一个 claude.exe，实测 7.7~8s vs 本路 1.1~1.6s）。
   *
   *  正文不进返回值：统一经 btw_answer 广播，三端渲染同一条事件（多端一致性红线）。
   *  守卫是运行时必需——askSideQuestion 在 sdk.d.ts 里**零类型**（只在 sdk.mjs
   *  运行时存在，0.3.252 实测），SDK 升级改名/移除时这里报错而不是崩。 */
  async askSideQuestion(
    question: string,
    history: BtwHistoryRound[],
  ): Promise<AskSideQuestionResult> {
    const emitAnswer = (payload: { response?: string; error?: string; synthetic?: boolean }) =>
      this.emit({
        type: "btw_answer",
        sessionId: this.routingKey,
        question,
        ...payload,
      });

    // 无存活 query 是**路由层**的事实（会话从未运行/已停/已崩）：由 SessionManager
    // 回答，本层只拒绝、不发事件——没有会话就没有听众，广播是噪音。
    if (!this.currentQuery) {
      return { ok: false, reason: "会话未运行" };
    }

    const q = this.currentQuery as NonNullable<typeof this.currentQuery> & {
      askSideQuestion?: (
        question: string,
        opts?: { history?: BtwHistoryRound[] },
      ) => Promise<{ response: string; synthetic?: boolean } | null>;
    };

    // SDK 版本漂移：会话活着但不认这个通道——抽屉需要看到解释，所以广播 error。
    if (typeof q.askSideQuestion !== "function") {
      const reason = "当前引擎不支持侧问（SDK 版本漂移）";
      emitAnswer({ error: reason });
      return { ok: false, reason };
    }

    try {
      // 空历史不传 opts——对齐官方：调用方不传就没有跨问连续性。
      // 补遗拼进发给模型的问题；广播回去的 question 仍是原文（三端按它认领答复）。
      const r = await q.askSideQuestion(
        this.btwLedger.augment(question),
        history.length ? { history } : undefined,
      );
      if (!r?.response) {
        const reason = "模型没有给出答复";
        emitAnswer({ error: reason });
        return { ok: false, reason };
      }
      emitAnswer({ response: r.response, synthetic: r.synthetic ?? false });
      return { ok: true };
    } catch (e) {
      // 会话正在关闭时 CLI 会回 "Session is shutting down"——如实上报给抽屉。
      const reason = e instanceof Error ? e.message : String(e);
      emitAnswer({ error: reason });
      return { ok: false, reason };
    }
  }

  stop(): void {
    this.idleSleep.cancel();
    // 自动化一次性会话在回合中途被硬停（session_stop 等）：补一条终态事件，
    // 否则调度器永远等不到 message_stop，运行卡「运行中」直到重启自愈。
    // 自然终态（result→message_stop 已发）时 turnActive=false，不会补这条；
    // 极小窗口的重复也会被执行侧幂等忽略（路由摘除后事件无处路由）。
    const emitSyntheticTerminal = !!this.automationConfig && this.turnActive;
    this.stopped = true;
    this.clearInterruptFallback();
    if (emitSyntheticTerminal) {
      this.emit({ type: "message_stop", stop_reason: "interrupted", total_cost_usd: null, usage: null });
    }
    // 进程没了，running 的后台任务永远等不到结束信号——统一收尾 stopped，
    // 先停 tail（finalFlush 冲掉尾巴）再发终态，UI 不会留「永远运行中」的僵尸任务。
    for (const ev of this.bgTaskTracker.stopAllRunning()) {
      if (ev.type === "bg_task_ended") this.stopBgTaskTail(ev.id);
      this.emit(ev);
    }
    // 子代理同理：进程没了，它们的终态通知再也来不了（异步子代理靠 structured
    // task_notification 收尾）——补发「未产出」终态，dock 不留僵尸「N 个运行中」。
    for (const id of this.subagentTracker.drainActive()) {
      this.stopOutputTail(id);
      this.emit({ type: "subagent_end", id, result: "（会话已停止，子代理未产出）", is_error: true });
    }
    this.currentQuery?.close?.();
    this.currentQuery = null;
    // 兜底强杀（N4）：close() 是**优雅**关闭——query 为空 / CLI 卡在等权限或长工具
    // 调用里时它不会让进程退，于是 claude.exe 与名下的 rust-analyzer /
    // typescript-language-server 一直挂着（2026-09-17 实锤）。给优雅退出留一个宽限
    // 窗口，到点还活着就按 sessionId 反查 pid 连树杀，见 subprocessReaper.ts 头注。
    reapSessionSubprocess(this.routingKey);
    this.queue.close();
    cancelAllLspQueries("session stopped");
    cancelAllBrowserQueries("session stopped");
    cancelAllComputerQueries("session stopped");
    // 值守的定时器随会话结束（不再读、不再投递）
    this.watches.dispose();
    this.stopAllOutputTails();
    this.stopAllBgTaskTails();
    // 挂起中的切换确认按 deny 收尾（进程都没了，确认没有继续等的意义）
    this.modelSwitchGuard?.dispose();
  }
}
