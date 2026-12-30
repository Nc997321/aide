import type { PermissionMatcher, PermissionPolicySnapshot } from "./policy/types.js";
import type { BuiltinHookManifest } from "../extensions/builtinHooks/index.js";

/** 会话级权限规则草稿（前端推导、随 permission_response 透传）。与前端
 *  `PermissionRuleDraft` 同形：effect/tool/matcher，id/scope/order 由 sidecar
 *  入库时补全（scope 恒为 "session"）。 */
export interface PermissionRuleDraft {
  effect: "allow" | "deny" | "ask";
  tool: string;
  matcher: PermissionMatcher;
}

// 一轮对话的 token 用量 + 费用（跨该轮用到的所有模型汇总，如子代理另用了别的模型）
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  costUsd: number;
  // —— 以下均为可选的诊断归因字段，provider 给不出就不带（不污染核心必填协议）——
  /** 本轮是否派发了子代理（Agent/Task 类工具）。SDK 的 modelUsage 按模型聚合、不按
   *  代理拆分，拿不到"父 X / 子代理 Y"的精确 token；这里只标注"本轮含子代理活动"，
   *  让前端把累计用量拆成"含子代理的轮次" vs "纯主会话轮次"两栏——足以回答
   *  "25M 里有多少来自触发了子代理的轮次"，不声称知道子代理内部精确 token。 */
  subagentTurn?: boolean;
  /** 本轮派发的子代理调用数（subagentTurn 为 true 时才带）。 */
  subagentCount?: number;
  /** 按模型分桶的用量——mapper 原本把 modelUsage 各模型条目摊平成上面五个总数，
   *  现在同时保留分桶，让多模型会话（如子代理用了别的模型）能看到每个模型各烧多少。
   *  key 是 wire model id（provider 专属字符串，前端只展示不解释）。 */
  byModel?: Record<string, TurnUsage>;
  /** 本轮 API 调用数（= SDK result 的 num_turns，turn 级、不按模型拆）。前端用它把
   *  ↓ 的累计输入拆成「N 次 × 平均每次」，让 4.2m 这种数不再反直觉（4.2m ÷ 20 ≈ ctx，
   *  每次重发全量上下文）。旧 sidecar / error result 不带，前端按 >1 才展示分解。 */
  apiCallCount?: number;
  /** 本轮完成时刻（epoch ms，sidecar 收到 SDK result 时记下，各端显示同一时刻）。
   *  徽标末尾显示「几点几分完成」。旧 sidecar / error result 不带。 */
  finishedAt?: number;
}

// 可切换模型——纯展示用的字符串，具体是什么模型完全由 provider 决定，
// 核心协议不关心也不校验值本身（多 provider 抽象红线）。
export interface ModelOption {
  value: string;
  displayName: string;
}

// 权限模式——同 ModelOption：value 是 provider 自己认的模式标识（Claude 的
// "manual"/"plan"/"auto"），核心协议只当不透明字符串透传，不解释语义。
export interface PermissionModeOption {
  value: string;
  displayName: string;
}

/** 单个额度窗口——provider-agnostic：utilization 归一到 0-100（已用百分比），
 *  resets_at 是 unix 毫秒（拿不到为 null），label 由 sidecar 翻成人话。 */
export interface RateLimitWindow {
  key: string;
  label: string;
  utilization: number;
  resets_at: number | null;
}

/** 待办任务项——provider-agnostic，任何 agent 的"任务追踪"能力都映射成这个形状。 */
export interface TaskItem {
  id: string;
  subject: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
}

/** 用户气泡的渲染描述（发起方构造 → sidecar 原样回灌 → 各端渲染）。
 *
 *  为什么需要它：发给模型的 `prompt` 是 @引用展开后的完整文本（用户自己打的字和
 *  引用文件内容已经混成一个字符串），结构信息在前端就被编译掉了，sidecar 拿不到。
 *  没有这层描述，带引用的消息在接收端会退化成一坨分不清彼此的文本——而现在桌面端
 *  是刻意把它们拆成独立卡片显示的。
 *
 *  语言/端无关：这里只描述"有什么"，不描述"怎么画"。mention 渲染成 Read 工具卡片
 *  是桌面端的选择，鸿蒙端可以渲染成折叠块。新增形态时各端自行决定如何降级。
 *  缺失整个 display 字段时（鸿蒙 v1 只有纯文本），接收方渲染纯文本气泡。 */
export type UserMessageBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mediaType: string }
  // 媒体时间定位，只作提示，不授予读取权限；与 SDK `MediaRef` 字段同形。
  | {
      type: "mediaref";
      source: { path: string; title: string; revision: string };
      selection: { kind: "point"; atMs: number } | { kind: "range"; startMs: number; endMs: number };
      frameIndex?: number;
    }
  // 动作胶囊（/compact 等斜杠命令）：显示 label/icon，发给模型的仍是 prompt。
  | { type: "action"; actionId: string; label: string; icon?: string }
  // @引用：path 供展示标题，content 是展开内容（模型收到的那部分）。range 表示
  // 只引用了这一段（编辑器选区），缺省=整文件。isDir 表示引用的是目录（@目录 =
  // 授权 + 一级清单，见 2026-09-17 跨目录方案）。与 aide-sdk/src/types/chat.ts 同形
  // ——**两份必须同形，漂移会让 display 静默失效**（降级成纯文本，不报错）。
  | { type: "mention"; path: string; content: string; range?: { start: number; end: number }; isDir?: boolean; collaboration?: boolean }
  // 页面选区（浏览器里点选的元素 + 用户意见）：sidecar 不解释，原样随 user_message 回灌。
  // 与 aide-sdk/src/types/chat.ts 的 `pageref` 块 / `PageRef` **必须同形**——漂移会让
  // display 静默降级成纯文本，不报错。设计：docs/superpowers/specs/2026-10-02-browser-pick-to-agent-design.md
  | {
      type: "pageref";
      url: string;
      title?: string;
      selector: string;
      tag: string;
      text: string;
      html: string;
      comment: string;
      source?: string;
      rect?: { x: number; y: number; w: number; h: number };
      viewport?: { w: number; h: number };
      styles?: Record<string, string>;
    }
  // 知识库选区：用户圈定的一段文档源文 + 意见。**语义是授权**——sidecar 把它登记成本轮唯一
  // 允许 edit_selection 改动的范围（extensions/knowledge/scope.ts）。与 aide-sdk 的 `kbref` 块 /
  // `KbRef` **必须同形**。设计：docs/superpowers/specs/2026-10-02-kb-selection-edit-design.md
  | {
      type: "kbref";
      selectionId: string;
      documentId: string;
      title: string;
      baseVersion: number;
      start: number;
      end: number;
      text: string;
      comment: string;
      lineStart: number;
      lineEnd: number;
      precise: boolean;
      /** 这篇文档关联的工作区根目录（本 Host 上的路径）：本轮可经 read_memory 参考它们的记忆。
       *  只读，不授予那些工作区的任何文件访问。缺省 = 没有关联项目。 */
      linked?: string[];
    }
  // 子会话回报（Host 投给父会话，见 aide-core subsession.rs）：sidecar 不解释，原样随 user_message 回灌。
  // 与 aide-sdk/src/types/chat.ts 的 `SubsessionReport` **必须同形**。设计：
  // docs/superpowers/specs/2026-10-16-subsessions-design.md
  | {
      type: "subsession_report";
      childId: string;
      title: string;
      /** done / question（以提问收尾，在等回答）/ error / interrupted */
      status: string;
      text: string;
      /** 这一轮由谁触发：task（派发时的任务）/ parent（父会话追加指令）/ user（用户在子会话里插话） */
      origin: string;
      truncated?: boolean;
    }
  // 值守回报（sidecar 的值守投进本会话，见 extensions/watch/manager.ts）：渲染成系统卡片，不是用户气泡。
  // 与 aide-sdk/src/types/chat.ts 的 `WatchReport` **必须同形**。设计：docs/superpowers/specs/2026-10-20-watch-design.md
  | {
      type: "watch_report";
      watchId: string;
      title: string;
      /** 用户要盯什么 */
      focus: string;
      /** 来源的可读描述（窗口 / 命令） */
      source: string;
      /** 本地时间 HH:MM:SS */
      at: string;
      /** change = 有变化；ended = 值守结束 */
      kind: "change" | "ended";
      /** 新出现的内容（按行） */
      added: string[];
      /** 消失的行数 */
      removed: number;
      truncated?: boolean;
      /** 结束原因（kind=ended） */
      reason?: string;
    }
  // 父会话派给子会话的任务 / 追加指令（Host 投给子会话）。与 aide-sdk 的 `SubsessionInstruction` **必须同形**。
  | {
      type: "subsession_instruction";
      parentId: string;
      parentTitle: string;
      text: string;
      /** task（派发）/ followup（追加指令） */
      kind: string;
      /** 谁派的：agent（父会话 agent 的 session_spawn）/ user（用户手动派）；缺省按 agent */
      by?: string;
    };

/** 占用来源明细的元素形状（见 context_usage 事件的说明）。与
 *  packages/aide-sdk/src/types/chat.ts 必须同形。 */
export interface ContextUsageMcpTool {
  name: string;
  serverName: string;
  tokens: number;
}
/** 内置工具 / 延迟加载的内置工具 / 系统提示分区共用形状（来源名 + 占用）。 */
export interface ContextUsageNamedItem {
  name: string;
  tokens: number;
}
export interface ContextUsageMemoryFile {
  path: string;
  type: string;
  tokens: number;
}
export interface ContextUsageAgent {
  agentType: string;
  source: string;
  tokens: number;
}
/** 六组互相独立可选：provider 没给该组就不出现（空数组同理）——前端据此不渲染
 *  该 section，而不是渲染一个空壳。 */
export interface ContextUsageBreakdown {
  mcpTools?: ContextUsageMcpTool[];
  systemTools?: ContextUsageNamedItem[];
  deferredBuiltinTools?: ContextUsageNamedItem[];
  systemPromptSections?: ContextUsageNamedItem[];
  memoryFiles?: ContextUsageMemoryFile[];
  agents?: ContextUsageAgent[];
}

// Sidecar → Rust（每行一个 JSON，写入 stdout）
/** Main-thread block identity and UTF-16 offset shared with transcript snapshots. */
export type ChatEvent = ChatEventBody & { sourceId?: string; sourceOffset?: number };
type ChatEventBody =
  | { type: "block_snapshot"; kind: "text" | "thinking"; text: string }
  | { type: "handoff_summary"; request_id: string; summary?: string; error?: string }
  | { type: "terminal_command_suggestion"; command?: string; error?: string }
  | { type: "session_init"; session_id: string; session_profile?: "assistant" | "chat" }
  // model/modelLabel：本条 assistant 消息的真实 wire model（API 实际调用标识）——
  // 只盖在每条消息的首个块事件上（后续块事件不带）。modelLabel 是 sidecar 按
  // 别名表给出的展示建议（系统默认下是 "sonnet" 这类；第三方常解析出 Claude
  // 别名，前端按「在可选项列表里」校验，不在列回退 model 原文）。
  | { type: "text_delta"; delta: string; model?: string; modelLabel?: string }
  // 主线程 thinking block 整块（partial-off 下 assistant 消息 content 里一次性到达，
  // 非逐字增量）。不盖 model/modelLabel——模型徽标由同消息首个 text/tool_use 块盖，
  // 思考块不抢。text 空时（provider 用 display=omitted）sidecar 直接不发。
  | { type: "thinking"; text: string }
  // 主线程 thinking 逐字增量（partial-on 下 stream_event 的 thinking_delta 转发）。
  // 与 thinking 整块互补：partial=on 走这条（流式），partial=off / 历史回放走 thinking
  // 整块。与 subagent_thinking_delta 对称（用 delta 字段、不带 id），可走 deltaCoalescer 合并。
  // text 空时（display=omitted）stream_event 不发本类型，故此处 delta 必非空。
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_use_start"; id: string; name: string; input: unknown; model?: string; modelLabel?: string }
  | { type: "tool_result"; id: string; content: string; is_error: boolean }
  // grep 顺带作答附了什么（lspGlance hook）：对话里该 Grep / Bash 行下方出「LSP 补充」标记。
  // 与 hook 给模型的 additionalContext 同源；广播给所有客户端（多端一致性）。
  | { type: "lsp_glance"; tool_use_id: string; items: LspGlanceItem[] }
  | { type: "subagent_start"; id: string; agentName: string; description: string; prompt?: string; model?: string; modelLabel?: string }
  // 子代理内部逐字流式增量——语义对齐主线程的 text_delta（stream_event 的 text_delta）。
  // thinking 主线程目前不转发，但这条子代理专属通道独立开放，不受此限制（v2）。
  | { type: "subagent_text_delta"; id: string; delta: string }
  | { type: "subagent_thinking_delta"; id: string; delta: string }
  // 子代理内部的"工具调用摘要"：报它调用了哪个工具+入参。toolUseId 是该工具调用在子代理
  // 内部的 id（不是 parent id），用于把后续 subagent_tool_result 的产出回填到对应步骤。
  // model 只在第一次能坐实时带一次，之后同一个 id 不再重复。prompt 只在非空时带（主代理
  // 派发时塞进 Agent 工具 input 的完整任务描述，如 superpowers 的 implementer 契约）。
  | { type: "subagent_progress"; id: string; toolUseId: string; toolName: string; input: unknown; model?: string }
  // 子代理内部某次工具调用的产出（子代理 user 消息里的 tool_result，带 parent_tool_use_id）。
  // 按 toolUseId 回填到对应步骤，让前端能看到子代理每步工具的输出，而不只是工具名+入参摘要。
  | { type: "subagent_tool_result"; id: string; toolUseId: string; content: string; is_error: boolean }
  // async（后台）子代理的 launch-ack：Agent 工具 tool_result 立即返回「Async agent
  // launched … agentId: … output_file: …」。此时子代理才刚起步，不能当结束——发这个
  // 事件告诉前端「在后台跑」，并带上 .output 路径，sidecar 的 tail 据此回放内部活动。
  | { type: "subagent_async_launched"; id: string; agentId: string; outputFile: string }
  | { type: "subagent_end"; id: string; result: string; is_error: boolean }
  // 子代理嵌套深度软警告（warn-only，不阻止调用）——子代理派子代理时深度超阈值，
  // 提示成本会指数膨胀。provider-agnostic：不带 Claude 专属字段，任何 provider 的
  // "子代理套子代理"都能映射成这个形状。depth 是当前嵌套深度，threshold 是告警阈值。
  | { type: "subagent_nesting_warning"; depth: number; threshold: number }
  // —— 后台 shell 任务（provider-agnostic：任何 provider 的"后台运行命令"都能映射成这三个事件）——
  // started：任务进入后台。id 是任务 id；toolUseId 关联消息流里发起它的工具卡片；
  // command/description 供列表展示；outputFile 只在确认输出落盘后带（同一 id 可能
  // 先收到不带 outputFile 的 started、后收到带 outputFile 的 upsert，前端按 id 合并）。
  | { type: "bg_task_started"; id: string; toolUseId?: string; command?: string; description?: string; outputFile?: string }
  // 输出增量——纯文本（ANSI 原样透传），过 deltaCoalescer 按 id 合并。
  | { type: "bg_task_output"; id: string; delta: string }
  // ended：任务到达终态。summary 是 provider 给的一句话结果摘要；durationMs 取 provider 统计。
  | { type: "bg_task_ended"; id: string; status: "completed" | "failed" | "stopped"; summary?: string; durationMs?: number }
  // fromSubagent：这次请求是不是子代理内部发起的（而不是主线程）——没有它，用户会
  // 在毫无上下文的情况下突然看到一个权限框弹出来，不知道是谁在问。缺省表示来自主线程。
  // Aide 权限策略只暴露 allow/deny/ask；"总是允许"的持久化由设置面板的权限规则管理，
  // 不再在确认弹窗里携带 SDK 专属的 PermissionUpdate / alwaysAllowLabel。
  | {
      type: "permission_request";
      id: string;
      name: string;
      input: unknown;
      fromSubagent?: { id: string; agentName: string };
      canDelegatePlan?: boolean;
    }
  | { type: "plan_delegation"; status: "preparing" | "spawned" | "failed" | "cleared"; childId?: string }
  // 撤下一条挂起的权限请求。语义是「这条请求已终结，从队列移除」而**不是**
  // 「被取消」——批准、拒绝、abort、interrupt、模式切换连带放行都会发它
  // （正常决策也发：远程客户端做的决策只走命令通道，不广播这条事件，桌面端的
  // 弹窗就撤不下来）。前端按 id 从 pendingPermissions 里过滤，重复到达是 no-op。
  | { type: "permission_cancelled"; id: string }
  // effort：本轮实际生效的思考深度（sidecar 从回合结束信号里读到的权威值，
  // 可能含 provider 侧的静默降级）。可选字段——provider 没有 effort 概念就不带。
  // result：仅子会话（send.subsession_parent）成功收轮时带——本轮最终回复全文，Host 组回报用。
  | { type: "message_stop"; stop_reason: string; total_cost_usd: number | null; usage: TurnUsage | null; effort?: string; result?: string }
  // effort 切换的回执/同步广播——用户显式 set_effort 后由 sidecar 发出。成功带新值；
  // 失败（provider 驳回）带回滚后的旧值 + error。query 未起时本地落账也发（无 error）。
  | { type: "effort_changed"; effort: string; error?: string }
  // 附加目录账本（@目录 授权）：**全量**账本、幂等，各端整份覆盖。dirs = 当前生效的
  // 全部附加目录；rejected = 本次被 Rust 判掉（未注册/非法）的条目；error = 活体扩根
  // （applyFlagSettings）失败的原文。后两者是"别静默"的回声，不参与授权。
  | { type: "workspace_attached"; dirs: string[]; collaborationDirs?: string[]; rejected?: string[]; error?: string }
  // 忙时发的消息已交给 CLI 排队（不打断当前回合）——各端据此显示「排队」提示条。
  // id = 发起方生成的排队 id（同时是 SDK 消息 uuid），撤回 / 接入按它对账；prompt 供提示条展示原文。
  | { type: "jump_queued"; id: string; prompt: string }
  // 这条排队消息已被模型接入（CLI 回显的那一刻；紧跟在它的 user_message 之后）——撤掉提示条。
  // id 缺省（旧版）= 全部撤掉。
  | { type: "jump_promoted"; id?: string }
  // 排队消息被撤回，没进对话。reason：user = 有人点了 ×；interrupted = 打断时连带撤回
  // （对齐 CLI 的 Esc：排队的退回输入框）；turn_failed = 回合出错、CLI 退出，消息没机会执行。
  // text 是原始输入，发起撤回 / 发出这条消息的那一端据此回填输入框。
  | { type: "jump_withdrawn"; id: string; text: string; reason: "user" | "interrupted" | "turn_failed" }
  // 撤不回：CLI 已经把它接入了（气泡随后由 user_message 出现）。
  | { type: "jump_withdraw_failed"; id: string }
  // 本回合开头那条消息被整条撤回（用户打断时模型还没任何输出）：对话里像没发过，
  // 各端按 id 删掉气泡；发起打断的那一端把 text 退回输入框。
  | { type: "user_message_withdrawn"; id: string; text: string }
  // 用户消息已入队的权威广播——**三端（桌面/鸿蒙/PWA）只认这条事件渲染用户气泡**，
  // 不再本地乐观渲染。这是「命令 → 事件」回灌闭环缺失的那一环：send 走命令通道，
  // agent 回复走事件通道，于是两端都能看见回复、只有发起方能看见自己提的问题。
  // 远程客户端发的消息要靠它才出现在桌面端，桌面端发的也靠它出现在手机上。
  // 幂等性由「单一渲染来源」保证：发起方不再本地画气泡，收到事件才画，因此不存在
  // 重复渲染，也不需要 message_id 去重。
  // 时序：插队消息在真正接入（promoteJumpQueue）时才发，不是登记（jump_queued）时发
  // ——接收端看到气泡的时机与模型真正收到这条消息的时机一致。
  // id：这条消息的 SDK uuid（撤回按它删气泡）；旧版缺省。
  | { type: "user_message"; id?: string; text: string; display?: UserMessageBlock[] }
  // sdk_roster：SDK 原始清单（SDK 自己的 value + 带版本的显示名，未去重），只在 spawn
  // 坐实那一发带。宿主用它给「未起会话时的静态别名清单」贴版本标签；UI 不读。
  | { type: "models_available"; models: ModelOption[]; current: string; sdk_roster?: ModelOption[] }
  // 模型切换的坐实回执——只在用户显式 set_model 后由 sidecar 运行时路径发出
  // （init/assistant 坐实、query 未起的本地落账都不发），让前端能给出
  // 「成功/失败」瞬时提示。ok:false 时 error 带 CLI 驳回原因，下拉已被回滚
  // 广播拉回旧值。display 是喂给提示文案的人类可读名（displayName，兜底 value）。
  | { type: "model_switch_result"; ok: boolean; model: string; display: string; error?: string }
  // 模型切换的成本确认请求（SDK PreModelSwitch hook 触发，仅在「缓存热 + 上下文
  // 有体量」时发出）：sidecar 挂起等前端决定，超时 10s 按 deny 收尾（挂起不悬死）。
  // estimated_cache_write_usd 是 SDK 报告的切过去重铺缓存预估美元成本。
  | {
      type: "model_switch_confirm";
      confirm_id: string;
      from_model: string;
      to_model: string;
      // SDK 预声明的切换来源枚举（PreModelSwitchHookInput.source）
      source: "command" | "picker" | "sdk";
      context_tokens: number;
      prompt_cache_warm: boolean;
      estimated_cache_write_usd: number;
      cache_ttl: "5m" | "1h";
    }
  // 模型切换的进程坐实（SDK PostModelSwitch）：切换真实完成后到达（source 同 SDK 枚举；
  // 前端 own 的 models_available spawn 对账不经事件通道）。前端据此**只终结挂起的
  // 成本确认弹窗**——落盘与坐实已换轴到 model_switch_result(ok)（sidecar 归一真名值）。
  // requested_model 是 CLI 别名命名空间回显，纯信息字段，不进账面/不落盘
  // （2026-09-11 sonnet 事故）。
  | {
      type: "model_committed";
      from_model: string;
      to_model: string;
      requested_model: string | null;
      source: "command" | "picker" | "sdk" | "auto" | "resume";
    }
  | { type: "permission_modes_available"; modes: PermissionModeOption[]; current: string; error?: string }
  // 会话建立时 SDK 回传的权威 slash commands 清单（内置命令 + skills + 自定义命令），
  // 仅当 SDK 提供该字段时才发（见 mapper.ts 的 Array.isArray 判断）。
  | { type: "slash_commands_available"; commands: string[] }
  // 内建 hook 清单：query 启动后 emit 一次（扩展管理设置页的 hook 列表用，
  // Task 3 只发、前端消费在 Task 10）。provider-agnostic 不透明数组。
  | { type: "builtin_hooks_manifest"; manifest: BuiltinHookManifest[] }
  // 上下文窗口用量。categories 是 provider 自报的占用分类拆解（如系统提示/工具/
  // 消息/MCP/技能），name 为不透明标签——前端按名映射色板，未知名落兜底色，
  // 核心协议不识别具体分类语义；缺省时前端退化为只显示总量。raw_max_tokens 为
  // 完整上下文窗（含保留给响应的区间），配合 max_tokens 表达"保留区"；缺省不画。
  //
  // breakdown 是同一份用量的**第二个切面**：categories 说「窗口怎么分块的」，
  // breakdown 说「这些 token 是谁的」（哪个 MCP server 的哪条工具、哪份记忆文件…）。
  // 两者粒度不同（类 vs 实例），**不保证合计相等**（例如延迟加载的工具是否计入
  // mcpTools 未验证）——所以前端分两处展示，不做"分类行下钻"的挂靠。
  // 元素命名与 categories 一致用 camel（嵌套元素随 SDK 源字段，见 isDeferred），
  // 顶层仍是 snake；这样边界守卫的输出形状即 wire 形状，前端零改名。
  // 刻意不带（只列名；逐条理由与裁剪决策在 queryTelemetry.ts 的 toBreakdown，那里是
  // 唯一所在）：color / gridRows / model / slashCommands / skills / messageBreakdown /
  // apiUsage / autoCompact* / 各元素的 isLoaded。
  | {
      type: "context_usage";
      total_tokens: number;
      max_tokens: number;
      percentage: number;
      raw_max_tokens?: number;
      categories?: { name: string; tokens: number; isDeferred?: boolean }[];
      breakdown?: ContextUsageBreakdown;
    }
  // 上下文压缩生命周期——provider-agnostic：只表达任何 agent 都可能提供的阶段，
  // 不把 Claude 的 system/status / compact_result 细节泄露到核心协议。没有真实可测
  // 百分比时绝不带进度数值；detail/error 仅在 provider 能给出人类可读信息时提供。
  | {
      type: "context_compaction";
      stage: "compacting" | "completed" | "failed";
      detail?: string;
      error?: string;
    }
  // 订阅额度/速率可见化——provider-agnostic：一次带回全部并行窗口（5 小时 / 7 天 /
  // 各模型周窗等）。utilization 统一 0-100，label 由各 sidecar 翻成人话，核心协议
  // 不认识具体配额类型。subscription 为订阅档位（pro/max…），API Key/三方为 null。
  | { type: "rate_limit"; subscription: string | null; windows: RateLimitWindow[] }
  | { type: "tasks_update"; tasks: TaskItem[] }
  // 会话自动命名：首轮对话结束后 sidecar 用小模型生成的会话标题——
  // provider-agnostic（任何 provider 都能生成标题）。前端仅在用户未手动
  // 命名过时采纳（auto_rename_session 原子判断），否则忽略。
  | { type: "session_title"; title: string }
  // btw 侧问（官方 side_question 控制通道）的一次问答结果。sessionId 是 worker
  // 自己的 routingKey——stdout 帧的 session_id 由 SessionManager 注入；前端据此把
  // 事件路由回**主会话**（btw 不再有独立 session id）。question 用于同一会话多条
  // btw 之间消歧。response 与 error 互斥；synthetic=true = 官方兜底答复（渲染但
  // 不入跨问历史）。背压期间**不可丢弃**（丢一条就少一个答案）。
  | {
      type: "btw_answer";
      sessionId: string;
      question: string;
      response?: string;
      error?: string;
      synthetic?: boolean;
    }
  // Rust reader 拦截的子会话请求（派发 / 追加指令 / 列子会话；不转发 Vue；响应走
  // subsession_result 命令）。session_id 由 SessionManager 注入 = 父会话。
  // 权威定义在 extensions/subsessions.ts（engine 不 import extensions，此处重复是分层方向）。
  | {
      type: "subsession_query";
      request_id: string;
      op: "spawn" | "message" | "children";
      args: Record<string, unknown>;
      permission_mode: string;
      model: string;
      effort: string;
    }
  // 项目任务（aide-tasks）工具查询：list / update 由 Host 直接答，run / stop / status 由桌面窗口答；
  // 响应都走 `tasks_result` 命令。权威定义在 extensions/tasksMcp.ts（engine 不 import extensions）。
  | {
      type: "tasks_query";
      request_id: string;
      op: "list" | "update" | "run" | "stop" | "status";
      /** 会话工作区根（Host 路径，随查询发给执行方）。 */
      workspace: string;
      args: Record<string, unknown>;
    }
  // Rust reader 拦截的 agent LSP 查询（不转发 Vue；响应走 lsp_result 命令）。
  // 查询本体在主进程就地执行（LspManager 就在那里）
  // （见 src-tauri/src/runtime/lsp_agent.rs）。
  | {
      type: "lsp_query";
      request_id: string;
      tool: string;
      args: Record<string, unknown>;
      workspace_root: string;
    }
  // 电脑操作查询（桌面进程拦截交给 aide-computer，不转发 Vue；响应走 computer_result 命令）。
  // 载荷各 op 不同，权威定义在 `extensions/computer/client.ts` 的 `ComputerCall`
  // （engine 不 import extensions，这里只声明到「带 op 的开放载荷」）。
  | {
      type: "computer_query";
      request_id: string;
      op: "windows" | "window" | "read" | "act" | "wait";
      [key: string]: unknown;
    }
  // Rust reader 拦截的内嵌浏览器查询（不转发 Vue；响应走 browser_result 命令）。
  // op 面**刻意收窄**：页面语义（正文/表格/表单）全在 sidecar 的投影脚本里，不进协议
  // （见 src-tauri/src/browser/agent_bridge.rs 头注释：换站点时 Rust 一行不动）；
  // tab 级的六个 op 是**标签页**动作，与页面语义无关，故也在协议里。
  // 权威定义在 `extensions/browserClient.ts` 的 `BrowserCall`（此处重复是分层方向：
  // engine 不 import extensions）。
  | {
      type: "browser_query";
      request_id: string;
      op:
        | "list_views"
        | "eval"
        | "call_cdp"
        | "init_script"
        | "open"
        | "close"
        | "navigate"
        | "back"
        | "forward"
        | "focus";
      /** 缺省 = 由 Rust 执行体按「全库恰好一个视图」解析；多视图时回错误并附清单。 */
      view_id?: string;
      /** op=eval / op=init_script（后者=给**后续所有文档**注入的启动脚本） */
      script?: string;
      /** op=call_cdp */
      method?: string;
      params?: unknown;
      /** op=open / op=navigate */
      url?: string;
      /** op=open：标签页上的短名（页面标题出来之前用它） */
      label?: string;
    }
  // 用户消息二次防线：provider-agnostic，不携带厂商专属字段；message 是可直接展示的人类说明。
  | { type: "image_input_rejected"; message: string }
  // 图片 400 回滚：模型不支持图片时，sidecar 已从会话历史移除带图消息（会话不报废）。
  // text 是被移除消息的文本——前端放回输入框，用户手动重发。
  | { type: "image_input_rollback"; text: string }
  // fatal:false = 可恢复错误（进程仍存活、继续等下一条消息）；缺省/true = 致命。
  // 前端据此决定落 waiting+warning（红点）还是 stopped（灰点）。
  | { type: "error"; message: string; fatal?: boolean }
  // 非致命通知：提示性消息（如供应商切换后会话迁移），前端展示为 info 样式。
  | { type: "notification"; message: string; notification_type: string }
  // 存活心跳：sidecar 每 5s 发一次，由 Rust 消费并重置看门狗，不转发到前端。
  | { type: "heartbeat" }
  // 进程死亡：由 Rust（非 sidecar）合成——reader EOF 或看门狗超时。session_id 由
  // Rust 注入；detail 携带 stderr 尾部用于诊断。列在此处以统一 chat-event 协议真相源。
  | { type: "session_dead"; reason: "exit" | "heartbeat_timeout"; detail?: string }
  // 子会话空闲休眠：进程已安静关掉（不是出事），下一条消息带 resume id 原地续上。
  // 正常回收，不渲染退出错误；Host 摘掉存活表，UI 熄灭存活状态灯。见 session-worker/idleSleep.ts。
  | { type: "session_slept" }
  // Runtime 健康快照：由 SessionManager 每 30s emit 一次，供前端诊断仪表盘消费。
  | {
      type: "health";
      sessions: { active: number; idle: number; stalled: number; total: number };
      processes: { claudeExeCount: number };
      timestamp: number;
    };

// Provider-agnostic image attachment — same shape used by all future AI providers
export interface ImageAttachment {
  data: string;       // base64-encoded bytes, no data: prefix
  mediaType: string;  // "image/png" | "image/jpeg" | "image/gif" | "image/webp"
}

// ---- btw 侧问的线上契约（命令与事件共用） ----

/** btw 跨问历史的一条问答。形状与官方 side_question 的 history 元素逐字段对齐
 *  （`{question, response}`，见 claude.exe 的 `history:x.map(pe=>({question,response}))`）
 *  ——改这个形状等于改线上契约，前端 `api.btwAsk` 要同步改。 */
export type BtwHistoryRound = { question: string; response: string };

/** btw_ask 命令的效果：只表成败。正文一律走 btw_answer 事件
 *  （UI 状态只认事件通道），不随命令响应回来。 */
export type AskSideQuestionResult = { ok: true } | { ok: false; reason: string };

// ---- permission_response 的标签联合线形状（官方推荐形态） ----
//
// 与扁平字段袋（approved / answers / nextMode / message / sessionRules）**互斥**：
// 一条命令里二者只能在场一个（桌面 Rust、
// 远程、ohos 恒发扁平形态，永不发本形状）。归一读法见 engine/permissionResponse.ts。
//
// 变体按「引擎能力」一一对应，不多不少——判据：两条变体若落到同一段引擎代码即为
// 过覆盖（装饰），引擎有能力而这里表达不出即为欠覆盖。故**不设** `skip`（与 `deny`
// 同一路径，零能力差异；它是调用方 UI 的按钮文案，不进协议）。
//
// 变体名一律取仓库既有词汇（无新概念）：`deny` 用既有 approved 对偶，`answer` 用
// AskUserQuestion「作答」，`unanswered` 用「无人应答」（permissions.ts 既有措辞）。
export type PermissionResponseWire =
  // 放行（可带模式迁移与会话级规则——两者都只在放行路径生效）
  | { kind: "approve"; nextMode?: string; sessionRules?: PermissionRuleDraft[] }
  // 放行问答：作答重塑进 updatedInput（SDK 契约，仅 AskUserQuestion；answers 必填）
  | { kind: "answer"; answers: Record<string, string> }
  // 人拒绝：message = 人的原话或转述 → 官方 YFe（有附言）/ nhe（无附言）外框
  | { kind: "deny"; message?: string }
  // 无人应答：reason = 调用方自己的说法（引擎不发明）→ 官方「无人工审批可用」外框。
  // 语义边界：引擎**没有定时器**，"超时"是调用方自己的机制——故本变体命名的是
  // 引擎可见的不变量（没人应答），不是调用方的计时器。
  | { kind: "unanswered"; reason?: string };

// Rust → Sidecar（每行一个 JSON，从 stdin 读取）。
// 所有命令都带 session_id：SessionManager 按它路由到对应 SessionWorker。
export type SidecarCommand =
  | import("../desktop/handoff.js").HandoffCommand
  | import("../desktop/terminalSuggestion.js").TerminalSuggestionCommand
  | import("../desktop/projectTasks.js").ProjectTaskCommand
  | { cmd: "close_terminal_suggestions"; conversation: string }
  | {
      cmd: "send";
      session_profile?: "assistant" | "chat";
      /** Host 根据会话能力与归属判定的角色；不作为另一份持久状态。 */
      conversation_mode?: "chat" | "daily" | "project";
      input_documents?: string[];
      session_id: string;
      prompt: string;
      /** 图片附件（内嵌 base64），入口校验见 engine/imageAttachments.ts */
      images?: ImageAttachment[];
      // 发起方附带的渲染描述：sidecar 不解释内容，只原样随 user_message 事件回灌。
      // 桌面端用它把 @引用/动作胶囊渲染成独立卡片；鸿蒙/PWA 不发此字段，接收端
      // 降级为纯文本气泡。
      display?: UserMessageBlock[];
      cwd?: string;
      permission_mode?: string;
      // 附加目录：**客户端已知全量**（不是"本条新增"），Rust 已校验过路径（绝对、存在且为目录）。并集合并进 worker 账本 → spawn 落 options.additionalDirectories、
      // 会话中落 applyFlagSettings。缺席（旧端/鸿蒙）与空数组等价：不动账本。
      additional_dirs?: string[];
      /** 工程上下文根；缺席兼容旧端，空数组为普通目录访问。 */
      collaboration_dirs?: string[];
      // 本次被 Rust 判掉、没进 additional_dirs 的条目——纯回声（前端显示无效目录）。
      attach_rejected?: string[];
      // 供应商连接身份真的漂移了才带 true——worker 原地 resume 重建 query（不 fork，会话 id 不变）。
      provider_switched?: boolean;
      // 忙碌时发的标记：交给 CLI 排队（priority:"next"，在两轮工具调用之间并进当前回合），
      // 不打断。queue_id = 发起方生成的排队 id（SDK 消息 uuid），撤回 / 接入按它对账。
      jump_queue?: boolean;
      queue_id?: string;
      // btw 支线对话:命中 → 下一次建 query() 时 resume fork_from + forkSession:true。
      // fork_from 是 fork 源会话 ID（BTW 自己的 session_id 仅用于路由，不传给 SDK）。
      // fork_from 省略/空 = 不 fork,全新会话——btw 任务支线(git-commit)走这条路:
      // 不背主会话历史,token 最省。
      // 自动化运行（无人值守会话，调度器发起）：与 btw 的区别是
      // 转录落盘（persistSession 不动）。preset 是权限预设（auto=CLI 自动裁决/
      // full=全放行）；tools 恒为 ["*"]（可见性不收口，行为层收口）；
      // mcp_allowlist 是预授权连接器 server key（policy hook 按它裁决 MCP 工具）；
      // 终态（message_stop/error）后 worker 自毁。
      automation?: {
        task_id: string;
        run_id: string;
        preset?: string;
        tools: string[];
        mcp_allowlist: string[];
        // 任务目录绝对路径：写工具落进此目录即放行（蒸馏/自愈合写回在 cwd 之外）
        task_dir?: string;
        // 会话目录绝对路径（协议一等字段，非 env 影子参数）：子进程
        // CLAUDE_CONFIG_DIR 指到这里，转录落 <session_dir>/projects/<cwd 编码>/。
        // Rust 侧恒发（scoped_claude_home 作用域隔离目录或任务显式指定）；
        // 省略/空 = 旧版主进程未下发，跟随 sidecar 全局配置根。
        session_dir?: string;
        max_turns?: number;
        max_budget_usd?: number;
        // 蒸馏轮置 true：resume 运行会话但 fork 成新 SDK 会话 id——否则 worker
        // re-key 后与运行会话同 id，任何发往运行会话的命令（关 tab 的
        // session_stop / ESC interrupt）都会误杀蒸馏（2026-08-23 实锤）
        fork?: boolean;
      };
      // 重开已有会话时带：SDK 据此 resume 已有会话上下文。与 session_id（路由键）
      // 解耦——session_id 用于 SessionManager 路由，resume_session_id 用于 SDK resume。
      // 省略=全新会话不 resume。btw 用 fork_from + forkSession，不带这个。
      resume_session_id?: string;
      // 会话转录所在的配置根（子进程 CLAUDE_CONFIG_DIR）：Rust 发现该会话的转录在
      // 作用域隔离根（scopes/<kind>/<id>/claude，如自动化运行）时下发——resume 必须在
      // 同一个根里找转录，否则 CLI 报「No conversation found」。省略 = 全局根。
      // 与 automation.session_dir 的区别：这里只决定写盘位置，不带无人值守的权限语义。
      config_dir?: string;
      // per-session provider 连接参数覆盖（ANTHROPIC_BASE_URL / API_KEY 等）。
      // Runtime 启动后进程 env 不变，不同会话用不同 provider 靠此字段传递。
      env?: Record<string, string>;
      /** 宿主允许展示的模型 id/别名；缺省不限，空数组仅保留当前实际型号。 */
      model_allowlist?: string[];
      // 会话自动命名开关（来自设置面板）：false 时首轮后不生成会话标题。
      // 省略 = 开启。provider-agnostic：标题生成是通用能力。
      auto_title?: boolean;
      // 输出样式（内置四款；值域见 session-worker/outputStyle.ts 的 OUTPUT_STYLES，
      // 那里不含 "default"）。Rust 从设置读出后随每条 send 下发**非默认值**，但只在
      // **新建会话**（建 query）时落地——改动不影响已在跑的会话。
      // 省略 = 按默认处理；"default" / 空串 / 未知值同样归一为默认。
      // btw 支线与 automation 运行不下发本字段（见 outputStyle.ts 头注）。
      output_style?: string;
      // 工作区信任标志：Rust 在 send_message / start_btw_session 里按 cwd 查
      // trustedWorkspaces 白名单后注入。true（或省略，向后兼容/测试）= 信任，
      // 加载项目 CLAUDE.md / .aide/claude/ / .mcp.json；false = 受限模式，
      // startLoop 据此跳过项目级自动配置。省略时 sidecar 按信任处理。
      trusted?: boolean;
      /** 该工作区配得上 LSP 的语言（主进程 lsp_languages_for_path 算好下发；开关关着时为 []）。
       *  空数组 = 没得预热（grep 顺带作答也不会有答案）。 */
      lsp_languages?: string[];
      /** 本工作区的 LSP 开关（Host `lsp_switch_on`，默认关）。只有 true（用户主动开启）才预热；
       *  false / 省略 = 不预热、就绪作废，grep 顺带作答不生效。 */
      lsp_enabled?: boolean;
      // 本会话是子会话：父会话 id（Host 派发时带）。据此不挂子会话工具（深度 1），
      // message_stop 带 result 供 Host 组回报。
      subsession_parent?: string;
      // 权限策略快照：Rust 在每次设置变更后推送，sidecar 在 PreToolUse 时
      // 用它做本地策略评估。省略 = 沿用上次快照或空策略（无匹配 → hook 不表态）。
      permission_policy?: PermissionPolicySnapshot;
    }
  | { cmd: "update_permission_policy"; session_id: string; policy: PermissionPolicySnapshot }
  | {
      cmd: "permission_response";
      session_id: string;
      id: string;
      // 标签形态（官方推荐，见 PermissionResponseWire）与扁平形态**二选一**：
      // response 在场即标签形态，否则按扁平形态读。类型上两个字段都可选，
      // 形态判定见 engine/permissionResponse.ts 的归一。
      response?: PermissionResponseWire;
      /** 宿主选择批准后在新子会话执行；只对可委派的 ExitPlanMode 有效。 */
      planExecution?: "subsession";
      approved?: boolean;
      answers?: Record<string, string>;
      nextMode?: string;
      message?: string;
      // 会话级规则草稿（前端推导，如「允许后本会话内同文件编辑不再询问」）：
      // 随放行原子入库，worker 销毁即消失。纯内存态，不持久化、不进策略快照。
      sessionRules?: PermissionRuleDraft[];
    }
  // withdraw：用户亲手打断（Esc / 停止按钮）——本回合还没任何输出时连同开头那条消息整条撤回。
  // 缺省 = 只打断（自动化超时等程序化打断不许改写历史）。排队消息两种都会撤回。
  | { cmd: "interrupt"; session_id: string; withdraw?: boolean }
  // 撤回一条还在排队的消息（排队条上的 ×）。结果只走事件：jump_withdrawn / jump_withdraw_failed。
  | { cmd: "withdraw_queued"; session_id: string; queue_id: string }
  // 终止一个后台任务（provider-agnostic：任何 provider 的"停掉后台命令"都映射成它）。
  // 成功后任务会走正常终态通道（bg_task_ended, status:"stopped"），不需要额外回执事件。
  | { cmd: "stop_bg_task"; session_id: string; task_id: string }
  | { cmd: "set_model"; session_id: string; model: string }
  // 模型切换成本确认的用户决定（前端确认对话框 → sidecar），对 model_switch_confirm
  // 挂起的 hook resolve。超时/会话停止时 sidecar 自行按 deny 收尾。
  | { cmd: "model_switch_confirm_decision"; session_id: string; confirm_id: string; approve: boolean }
  // 会话级思考深度切换（provider-agnostic 不透明字符串；Claude sidecar 解释为
  // low/medium/high/xhigh/max）。首条消息前的初始值走 send 的 env 通道
  // （CLAUDE_CODE_EFFORT_LEVEL，与 ANTHROPIC_MODEL 同形），这里只管存活会话的切换。
  | { cmd: "set_effort"; session_id: string; effort: string }
  | { cmd: "set_permission_mode"; session_id: string; mode: string }
  // 停止一个会话：Runtime 内部调 worker.stop()（q.close() + 清理），不再由 Rust kill 进程。
  | { cmd: "session_stop"; session_id: string }
  // 子会话：没活就现在休眠（父会话被关掉时 Host 对它名下的子会话发）。还有活 / 不是子会话 → 不动。
  | { cmd: "session_sleep"; session_id: string }
  // btw 侧问（官方 side_question 控制通道）。与 send 的关键区别：**不走
  // getOrCreate**——主 worker 不存在即拒，不起新进程（设计决策 D2）。
  // 结果一律经 btw_answer 事件回来，本命令无返回值（fire-and-forget，与 send 同形）。
  | {
      cmd: "btw_ask";
      session_id: string;
      question: string;
      history?: BtwHistoryRound[];
    }
  // 子会话请求的应答（Rust → sidecar，按 request_id 配对，无 session 路由）。
  | {
      cmd: "subsession_result";
      request_id: string;
      ok: boolean;
      data?: Record<string, unknown>;
      error?: string;
    }
  // 项目任务工具查询的应答（Host / 桌面窗口 → sidecar，按 request_id 配对，无 session 路由）。
  | {
      cmd: "tasks_result";
      request_id: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  // LSP 查询的应答（Rust → sidecar，按 request_id 配对，无 session 路由）。
  // `status` 是八态状态词（见 lspFormat 的 LSP_STATUS_WORDS，与 Rust 侧
  // agent_status.rs 的 as_str() 逐字一致）——**模型据此判断空结果可不可信**。
  | {
      cmd: "lsp_result";
      request_id: string;
      ok: boolean;
      status?: string;
      results?: unknown[];
      count?: number;
      /** 同名多义：不替模型选，把候选交出去让它读代码定（见 agent_query.rs）。 */
      ambiguous?: boolean;
      candidates?: unknown[];
      error?: string;
      /** 各工具的其余载荷键（symbols / matches / languages / truncated），lspClient 整包透传。 */
      [key: string]: unknown;
    }
  // 电脑操作查询的应答（Rust → sidecar，按 request_id 配对，无 session 路由）。
  | {
      cmd: "computer_result";
      request_id: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  // 内嵌浏览器查询的应答（Rust → sidecar，按 request_id 配对，无 session 路由）。
  // data 刻意用 unknown 而非扁平字段：载荷随 op 而变（视图列表 / 脚本返回值 / CDP 返回值），

  | {
      cmd: "browser_result";
      request_id: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    };

/** grep 顺带作答的一项（给界面看的结构；路径已相对化）。
 *  ⚠️ 与 packages/aide-sdk/src/types/chat.ts 的同名类型**必须同形**（lspGlanceParity.test.ts 对账）。 */
export type LspGlanceItem =
  | {
      kind: "summary";
      name: string;
      /** 定义处（同名多义时是候选；候选太多时为空、只有 ambiguous 个数）。kind 为空串 = 没取到种类。 */
      defs: Array<{ file: string; line: number; kind: string; endLine?: number }>;
      refCount?: number;
      refFiles?: number;
      /** 同名多义的个数。 */
      ambiguous?: number;
    }
  | { kind: "definition"; name: string; file: string; line: number; symbolKind: string; endLine?: number }
  | {
      kind: "references";
      name: string;
      total: number;
      shown: Array<{ file: string; line: number; enclosing: string | null }>;
    };
