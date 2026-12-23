/**
 * 聊天主屏（v3：常驻组件，Index authed 后直接渲染；不再 @Entry / 路由参数）。
 *
 * 结构（对照 design/remote/app.html 屏 2 .ch-*）：
 *  - 顶栏：☰ 开抽屉 + 标题/副标题（工作区色点 + 名称，纯展示）
 *  - 停止回复 chip：停靠区/输入栏上方右侧悬空（StopChip，仅回复中渲染——红色均衡器
 *    跳动条浮在页底背景上，点击 interrupt——残段冻结后落「已停止会话」系统
 *    分隔线，见 ChatModel.interrupt；闲态不占位；后台任务停靠区在它之下）
 *  - 后台任务停靠区（BgTaskDock）：停止 chip 之下、输入栏之上（bgTasks 非空
 *    才渲染；弹窗期间输入框让位但停靠区照常——后台任务跨权限应答存活）
 *  - 结束会话进程：顶栏右端 ⏻（仅运行中显示——startedIds 闸门，open/refresh
 *    经 session_alive 对账，事件流维持）——确认后 stop_chat_session 杀桌面
 *    worker，徽标本机即清（用户主动杀抑制 session_dead 事件）
 *  - 新会话空态（store.sid 为空）：logo + 「新会话」+「发消息即创建 · 发往
 *    工作区 X」——首条消息即 spawn（ChatModel.send 空态分支）；日常默认
 *    范围变体「发消息即创建 · 日常对话」（暖橙，design/daily/app.html）
 *  - toast 宿主：toastModel 全局单例（抽屉切换供应商/工作区/会话等轻提示）
 *  - 输入区工具行（原型 .ch-bar）：模型/思考程度两 chip，弹层为自绘小面板
 *    （.md-pop/.ef-pop：全屏遮罩 + 锚输入栏上方，返回键经 store.handlePopups 收）
 *  - 附件域（原型 .plus-pop/.at-strip/.lightbox）：＋ 菜单选入（拍照/图片/
 *    视频/文件）→ 输入行上方附件条（编码/错误遮罩、点格移除）→ 气泡媒体
 *    栅格（1 Contain 大图 / 2 双列 / 3+ 三列）+ 全屏灯箱；选入与编码在
 *    ChatAttachments（单例），忙碌排队照发（载荷随消息透传 sidecar）
 *  - 抽屉：ChatDrawer（自遮罩 + 左滑面板 + 供应商/工作区半模态）
 *  - 连接状态反应：needsPairing / idle 不再 router.back——Index 观察 conn
 *    状态自动落回连接页
 *
 * 保留不动（V1 语义）：消息时间线（思考卡 + 瞬态工具行 + LazyForEach 虚拟
 * 加载）、权限弹层、后台任务停靠区、发送/排队输入区。
 *
 * V1 排版语义（对照 design/chat-layout-mock.html）：
 *  - 永久驻留：用户气泡 / assistant 正文 / 可折叠思考卡 / @引用文件小卡片
 *  - 主线程工具调用（bash/read/grep/glob…）只走 store.liveActivities 瞬态行：
 *    运行期出现在时间线末尾，tool_result / 轮次收尾即整行消失，不进 blocks；
 *    Edit/Write 例外：落 blocks 常驻折叠行（spinner → 铅笔定稿，不可展开，
 *    历史重载同形，见 editRowView）
 *  - 子代理块保留（默认收起，过程可点开）；思考卡一律默认收起（流式/历史），点击展开
 * 视觉基线：白卡 card_bg + 1px line 描边、间距统一 8 的倍数、图标统一 sys.symbol。
 * 信息架构对照 remote-pwa 的 ChatView/MessageList/PermissionSheet 三件套
 * （状态与编排全在 ChatModel/ChatStore，页面零业务逻辑）。
 * 滚动策略：List 以 initialIndex 底部起建——hydrate/重载完成后按当前消息数
 * 重建列表（if 分支切换），首帧即锚在最后一条，避免 LazyForEach 远跳估算
 * （scrollEdge 只能到「已构建内容」的底部，从顶部远跳等于没滚）；流式内容
 * 增长经 bumpTailThrottled 节流跟尾（120ms 一拍），仅在跟尾位有效时跟随
 * （onScrollStop 后以 isAtEnd 像素级复估：上翻离底即停跟、回底复跟——按
 * 项数判近底在长消息内上翻时恒真，会把读历史的人拽回底部；跟随时尾部恒
 * 已构建，scrollEdge 精确贴底）。
 * 虚拟加载：消息时间线走 LazyForEach（ChatMessagesSource 对账 store 的
 * 结构原语；只建可见项 + cachedCount 预建，长会话内存/首帧与历史长度解耦）。
 * 思考卡：ThinkingCard 独立组件（一屏限高内滚 + active 段贴内底 +
 * 段收尾自动收起），状态机在 ChatStore，页面只传视口限高。
 */
import { common } from '@kit.AbilityKit';
import { curves } from '@kit.ArkUI';
import { ConnModel, connModel } from '../conn/ConnModel';
import { ChatModel, chatModel, EFFORT_TIERS, effortLabel, modelDisplayName } from '../session/ChatModel';
import { EffortTier } from '../session/ChatModel';
import { ModelOption, ContextUsage } from '../sdk/types';
import { ProviderMark } from '../session/ProviderLogos';
import { CHAT_MODES, chatModeLabel, chatModeHeadline, chatModeDescription, chatModeSuggestions } from '../session/ChatMode';
import { ProviderModel, providerModel } from '../session/ProviderModel';
import { ChatStore } from '../session/chat/ChatStore';
import {
  ContentBlock, TextBlock, ThinkingBlock, ToolCallBlock, SubagentEntry,
  SubagentBlock, ChatMessage, PendingJump, LiveActivity, ImageBlock, VideoBlock,
  SubsessionReportBlock, SubsessionInstructionBlock
} from '../session/chat/ChatBlocks';
import { Attachment, ChatAttachments, attachmentsModel, durationLabel } from '../session/chat/ChatAttachments';
import { toolSummary, extBadgeColor } from '../session/chat/ChatWire';
import { NarrSeg, Narration, narrateCall } from '../session/chat/Narration';
import { PermissionSheet } from '../session/chat/PermissionSheet';
import { MarkdownText } from '../session/chat/MarkdownText';
import { DocumentMessageContent } from '../session/chat/DocumentMessageContent';
import { FileViewer } from '../session/chat/FileViewer';
import { BgTaskDock } from '../session/chat/BgTaskDock';
import { ThinkingCard } from '../session/chat/ThinkingCard';
import { ChatMessagesSource } from '../session/chat/ChatMessagesSource';
import {
  QuoteSegment, insertQuote, normalizeQuote, quoteMarkdown, splitQuoteSegments
} from '../session/chat/QuoteText';
import { VoiceChip } from '../session/chat/VoiceChip';
import { StopChip } from '../session/chat/StopChip';
import { readerModel } from '../session/chat/ReaderModel';
import { ttsModel } from '../session/chat/TtsModel';
import { ChatDrawer, drawerState, toastModel, ToastModel } from '../session/ChatDrawer';
import { SessionsModel, sessionsModel } from '../session/SessionsModel';
import { WorkspaceModel, workspaceModel } from '../session/WorkspaceModel';
import { automationModel } from '../session/AutomationModel';
import { AutomationDetail } from '../session/AutomationDetail';
import { AutomationEditor } from '../session/AutomationEditor';
import { AutomationRun } from '../session/AutomationRun';
import { AutomationPlaybook } from '../session/AutomationPlaybook';

/** 相邻消息间隔超过 10 分钟插时间分隔线（对照 MessageList GAP_MS）。 */
const TIME_GAP_MS: number = 10 * 60 * 1000;

/** 思考卡内容一屏限高的预留：卡片头行 + 分隔线 + 卡内外边距与上下文余量。 */
const THINK_CAP_RESERVE: number = 120;

/** 思考卡内容区保底高度（视口未量得/极小时的兜底，保证仍可滚）。 */
const THINK_CAP_MIN: number = 160;

/** toast 深底（原型 rgba(29,33,41,.9)）。 */
const TOAST_BG: ResourceColor = '#E61D2129';

/** 模型浮层卡宽自适应上下限：上限 = 原型 .md-pop 定宽 236（长选项截断的
 *  上界），下限盖住空态文案「正在获取模型列表…」。 */
const MODEL_POP_MIN_W: number = 150;
const MODEL_POP_MAX_W: number = 236;
/** 选项行内名称 / mono id 的宽度上限（量测与渲染共用，两边上限必须一致：
 *  量得窄而渲染得宽 = 名字截断后行尾留一大片空白）。 */
const MODEL_ROW_NAME_MAX_W: number = 176;
const MODEL_ROW_ID_MAX_W: number = 128;

/** 思考程度浮层卡宽（原型 .ef-pop 定宽 218；三档行结构固定，无需自适应）。 */
const EFFORT_POP_W: number = 218;

/** 附件选入菜单卡宽（原型 .plus-pop 定宽 224：四行图标 + 名称 + 描述）。 */
const PLUS_POP_W: number = 224;

/** 上下文用量环的 Progress Ring 样式（桌面原型 stroke 3/36 视图坐标 @20px ≈ 1.7，
 *  手机屏稍加粗到 2.5 保清晰；字面量需显式类型上下文，挂文件级常量）。 */
const CTX_RING_STYLE: RingStyleOptions = { strokeWidth: 2.5 };

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** 回报收起态的行数 / 字数阈值（同桌面 SubsessionReportCard：超出才显示「展开全文」）。 */
const REPORT_PREVIEW_LINES: number = 4;
const REPORT_PREVIEW_CHARS: number = 360;

function reportHasMore(b: SubsessionReportBlock): boolean {
  return b.text.split('\n').length > REPORT_PREVIEW_LINES || b.text.length > REPORT_PREVIEW_CHARS;
}

function reportStatusLabel(status: string): string {
  if (status === 'error') {
    return '出错';
  }
  if (status === 'interrupted') {
    return '被打断';
  }
  return '已完成';
}

/** 时间分隔线文案：今天/昨天/N月N日 + HH:mm。 */
function timeLabel(ms: number): string {
  if (ms <= 0) {
    return '';
  }
  const d: Date = new Date(ms);
  const now: Date = new Date();
  const hhmm: string = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return `今天 ${hhmm}`;
  }
  const yesterday: Date = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) {
    return `昨天 ${hhmm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
}

/** 工具入参单行摘要与 JSON 兜底统一走 ChatWire（toolSummary/inputJson）。 */

@ComponentV2
export struct ChatPage {
  @Local conn: ConnModel = connModel;
  @Local store: ChatStore = chatModel.store;
  @Local ws: WorkspaceModel = workspaceModel;
  @Local toast: ToastModel = toastModel;
  @Local pv: ProviderModel = providerModel;
  /** 会话列表三态徽标（顶栏 ⏻ 结束进程入口的存活闸门）。 */
  @Local sm: SessionsModel = sessionsModel;
  @Local draft: string = '';
  /** 用户气泡选区的纯文本（编辑菜单「引用」按 TextRange 切片）。 */
  private userSelPlain: string = '';
  private handleUserCreateMenu = (menuItems: Array<TextMenuItem>): Array<TextMenuItem> => {
    const item: TextMenuItem = { content: '引用', id: TextMenuItemId.of('aide.quote') };
    menuItems.unshift(item);
    return menuItems;
  };
  private handleUserMenuClick = (menuItem: TextMenuItem, range: TextRange): boolean => {
    if (!menuItem.id.equals(TextMenuItemId.of('aide.quote'))) {
      return false;
    }
    const start: number = Math.max(0, range.start !== undefined ? range.start : 0);
    const end: number = Math.min(this.userSelPlain.length, range.end !== undefined ? range.end : this.userSelPlain.length);
    if (end > start) {
      const picked: string = this.userSelPlain.substring(start, end).trim();
      if (picked !== '') {
        this.applyQuote(picked);
      }
    }
    return true;
  };
  /** 用户气泡文本选择菜单：保留系统项，追加「引用」。 */
  private quoteMenu: EditMenuOptions = {
    onCreateMenu: this.handleUserCreateMenu,
    onMenuItemClick: this.handleUserMenuClick
  };
  /** 附件域（单例：选入/编码/移除全在 ChatAttachments；发送后与切会话整体复位）。 */
  @Local att: ChatAttachments = attachmentsModel;
  /** 图片灯箱态（lbUri 空串 = 关闭；count/idx 仅计数文案——单图无滑动切换）。 */
  @Local lbUri: string = '';
  @Local lbCount: number = 0;
  @Local lbIdx: number = 0;
  /** 列表重建纪元（if 分支开关）：翻转即销毁重建 List——initialIndex 仅创建
   * 时生效、动态改值不重锚，重建是 LazyForEach「顶部远跳底部」的唯一通道。 */
  @Local listEpoch: number = 0;
  private model: ChatModel = chatModel;
  private scroller: Scroller = new Scroller();
  /** 视口末位列表下标（onScrollIndex 回写；仅重建贴底落位判断用，不驱动渲染）。 */
  private lastIdx: number = -1;
  /** 跟尾位：最近一次滚动停止时是否在列表底部（isAtEnd 像素级复估，单一回调
   *  天然覆盖拖拽/惯性/程序滚动全部来源）。流式跟尾仅在跟尾位有效时生效——
   *  上翻离底即停跟、回底复跟，读历史不被拽走；切会话/重载重建时重新武装。 */
  private follow: boolean = true;
  /** 底部起建待消费标记：列表从空到非空的首次填充到达时重建列表锚最后一条
   *（open 默认贴底；复位/重载清空后重新武装）。 */
  private pendingAnchor: boolean = true;
  /** 重建后的贴底落位标记：新列表首帧布局（onScrollIndex）时 scrollEdge
   * 精确贴底一次（initialIndex 锚的是「末条起于视口顶」，贴底把内容底缘
   * 对齐视口底缘——尾部已构建，无估算）。 */
  private pendingSettle: boolean = false;
  /** LazyForEach 数据源：store.messages 只读投影（结构变更时对账，见类头）。 */
  private source: ChatMessagesSource = new ChatMessagesSource();
  /** 列表视口高（onAreaChange 回写；思考卡一屏限高的换算基准）。 */
  @Local listHeight: number = 0;
  /** 页面根高度（onAreaChange 回写；计划卡正文限高的换算基准。不用 List 视口
   *  高折算：权限卡出现会压缩 List，用它做限高会形成布局反馈环）。 */
  @Local rootHeight: number = 0;
  /** 页面根宽度（onAreaChange 回写；思考程度浮层右缘收边的换算基准）。 */
  @Local rootWidth: number = 0;
  /** 输入区整块高度（onAreaChange 回写；＋ 菜单浮层底缘 = 它 + 10）。 */
  @Local composerHeight: number = 0;
  /** 输入区激活态（聚焦 / 有草稿 / 有附件）：驱动「两件套 ↔ 一整卡」的形变与模型行显隐。 */
  @Local inputActive: boolean = false;
  /** 根节点在窗口里的 top（浮层锚点换算用：页面会被键盘顶起，绝对高度不可靠）。 */
  @Local rootTopGlobal: number = 0;
  /** 模型 · 档位行的窗口 top（实测；浮层底缘 = 它 - 8）。 */
  @Local chipTopGlobal: number = 0;
  /** 模型 chip 实测宽（onAreaChange 回写；思考程度浮层的左缘锚定基准）。 */
  @Local modelChipWidth: number = 0;
  /** 消息结构变更同步回调（aboutToAppear 注册 / aboutToDisappear 反注册）。 */
  private syncSource: () => void = () => {
    const before: number = this.source.totalCount();
    this.source.syncWith(this.store.messages);
    const after: number = this.store.messages.length;
    if (before > 0 && after === 0) {
      // 复位/重载清空：重新武装——下次填充（重连 hydrate）再次底部起建
      this.pendingAnchor = true;
    } else if (this.pendingAnchor && after > 0) {
      // hydrate/重载/首条消息的首次填充：按当前消息数重建列表（见 rebuildAtTail）
      this.pendingAnchor = false;
      this.rebuildAtTail();
    }
  };

  aboutToAppear(): void {
    // 先挂数据源同步再进屏：open/复位的结构通知一条不漏（会话由抽屉打开）
    this.store.onMessagesStructureChanged(this.syncSource);
    this.syncSource();
    this.model.ensureListener();
    // 附件选入失败轻提示注入（ChatAttachments 不 import toastModel 防循环依赖：
    // ChatDrawer → ChatModel → ChatAttachments 已成链，再回指即环）
    attachmentsModel.pickToast = (msg: string): void => {
      toastModel.show(msg, 'warn');
    };
    // 语音播报：持久化开关落读 + toast 通道注入（TtsModel 同样不 import
    // ChatDrawer 防环，见 TtsModel 文件头）
    ttsModel.hydrate();
    ttsModel.pickToast = (msg: string, kind: string): void => {
      toastModel.show(msg, kind);
    };
    // 听书模式：toast 通道注入（ReaderModel 同样不 import 页面防环）
    readerModel.pickToast = (msg: string, kind: string): void => {
      toastModel.show(msg, kind);
    };
    // 自动化域：live 事件挂载（run_ 会话别名 + 终态对账）+ toast 通道注入
    // （AutomationModel 不 import ChatDrawer 防环：ChatDrawer → AutomationModel 已成链）
    automationModel.ensureListener();
    automationModel.pickToast = (msg: string, kind: string): void => {
      toastModel.show(msg, kind);
    };
    // 模型/effort 域首同步（供应商未加载时 syncModelEffort 自行补拉）
    void this.model.syncModelEffort();
  }

  aboutToDisappear(): void {
    this.store.offMessagesStructureChanged(this.syncSource);
    drawerState.close(); // 浮层随卸载复位：单例不随组件销毁，防落回连接页后残置
    automationModel.resetViews(); // 自动化四浮层同款约定：转录/手册/表单/详情全收
    ttsModel.stop(); // 离屏即停：落回连接页不念了（对照原型离开聊天屏）
    readerModel.stop(); // 听书同理：离屏收面板，落回连接页不再朗读
  }

  // ── 滚动反应 ──

  /** 撤回的文字退回输入框（排队条 × / 停止时的撤回）：放在已有草稿前面——它本来就排在
   *  草稿之前发出，不覆盖正在打的字。消费后清空，同值再来也能再触发。 */
  @Monitor('store.restoreText')
  onRestoreText(monitor: IMonitor): void {
    const text: string = this.store.restoreText;
    if (text === '') {
      return;
    }
    this.draft = this.draft.trim() !== '' ? `${text}\n\n${this.draft}` : text;
    this.store.restoreText = '';
  }

  @Monitor('store.tailAt')
  onTail(monitor: IMonitor): void {
    // 跟尾只在跟尾位有效时生效（读历史不被拽走）；底部起建保证跟随时尾部恒已
    // 构建，scrollEdge 精确贴底——无 LazyForEach 远跳估算
    if (this.follow) {
      this.scroller.scrollEdge(Edge.Bottom);
    }
  }

  // ── 滚动原语（底部起建 / 贴底落位）──

  /** 底部起建锚点：最后一条消息的列表项下标（含「加载更早」/失败卡头部偏移）。 */
  private tailAnchorIndex(): number {
    let head: number = 0;
    if (this.store.tailOffset > 0) {
      head += 1;
    }
    if (this.store.hydrateFailed) {
      head += 1;
    }
    const n: number = this.store.messages.length;
    return n > 0 ? head + n - 1 : 0;
  }

  /** 销毁重建列表（listEpoch 翻转切换 if 分支）：首帧按 initialIndex 锚在
   * 最后一条；置 pendingSettle 由新列表首帧布局精确贴底。 */
  private rebuildAtTail(): void {
    this.lastIdx = -1;
    // 重建即贴底起建：跟尾位重新武装（切会话/重载后流式跟尾不受旧状态污染）
    this.follow = true;
    this.pendingSettle = true;
    this.listEpoch++;
  }

  // ── 交互 ──

  /** 可发：已连接 + 附件无编码中/错误项 +（有草稿或有附件）；附件-only 合法。 */
  canSend(): boolean {
    return this.conn.state === 'authed'
      && this.store.profileReady
      && !this.store.modeSelecting
      && !this.att.anyEncoding()
      && !this.att.anyError()
      && (this.draft.trim() !== '' || this.att.items.length > 0);
  }

  onSend(): void {
    if (!this.canSend()) {
      return;
    }
    const text: string = this.draft;
    this.draft = '';
    // 附件随发送即时清条（model 内同步快照载荷后 reset）；气泡由 user_message
    // display 回灌渲染，不依赖输入区状态
    this.model.send(text, this.att);
    // 发送后收起键盘：清除 TextArea 焦点（发送按钮本身不可聚焦，不清则输入法常驻）
    this.getUIContext().getFocusController().clearFocus();
  }

  /** 会话内容引用：`> ` 引用行直接写进草稿（桌面 insertQuote 同款，纯文本）。 */
  applyQuote(raw: string): void {
    const text: string = normalizeQuote(raw);
    if (text === '') {
      return;
    }
    this.draft = insertQuote(this.draft, quoteMarkdown(text));
    this.setInputActive(true);
    toastModel.show('已引用到输入框', 'ok');
  }

  /** 输入框占位：有附件提示可只发附件 / 忙碌排队 / 日常空会话轻引导 / 常规。 */
  private inputPlaceholder(): string {
    if (this.store.chatMode === 'chat' && !this.store.isBusy && this.att.items.length === 0) return '聊点什么…';
    if (this.att.items.length > 0) {
      return '问问这些内容…（可只发附件）';
    }
    if (this.store.isBusy) {
      return '回复中，发送将排队等候';
    }
    // 日常默认范围的新会话：轻量引导语（原型 updateInputState 同款）
    if (this.store.sid === '' && this.ws.isDaily(this.ws.selectedKey)) {
      return '今天帮你做些什么？';
    }
    return '发送消息';
  }

  // ── 图片灯箱（单图直显，无滑动切换）──

  private openLightbox(uri: string, count: number, idx: number): void {
    if (uri === '') {
      return;
    }
    this.lbUri = uri;
    this.lbCount = count;
    this.lbIdx = idx;
  }

  private closeLightbox(): void {
    this.lbUri = '';
  }

  /** 回复进行中（interrupt_session 语义；输入框上方停止 chip 的显隐闸门）。 */
  canStop(): boolean {
    return this.store.isBusy && this.conn.state === 'authed';
  }

  onStopTap(): void {
    if (this.conn.state !== 'authed') {
      toastModel.show('设备离线', 'warn');
      return;
    }
    if (!this.store.isBusy) {
      toastModel.show('当前没有进行中的回复', 'info');
      return;
    }
    void this.model.interrupt();
    toastModel.show('已停止会话', 'warn');
  }

  /** 结束会话进程确认（stop_chat_session）：进行中的回复/权限/后台任务一并
   *  终止，记录保留可重开续聊；进程级操作先确认再执行。 */
  private confirmStopSession(): void {
    this.getUIContext().showAlertDialog({
      title: '结束会话进程',
      message: '桌面侧进程将退出，进行中的回复与后台任务会被终止。会话记录保留，可重新打开继续。',
      primaryButton: {
        value: '取消',
        action: () => {
        }
      },
      secondaryButton: {
        value: '结束',
        fontColor: $r('app.color.status_danger'),
        action: () => {
          void this.onStopSession();
        }
      }
    });
  }

  private async onStopSession(): Promise<void> {
    const sid: string = this.store.sid;
    const ok: boolean = await this.model.stopSession(sid);
    if (ok) {
      toastModel.show('已结束会话进程', 'warn');
    } else {
      toastModel.show('结束会话失败，请重试', 'warn');
    }
  }

  showTimeGap(idx: number, ts: number): boolean {
    if (ts <= 0) {
      return false;
    }
    if (idx === 0) {
      return true;
    }
    const prev: ChatMessage | undefined = this.store.messages[idx - 1];
    return prev !== undefined && ts - prev.timestamp > TIME_GAP_MS;
  }

  // ── 顶栏 / 横幅 ──

  @Builder
  topBar() {
    Row({ space: 4 }) {
      // ☰ 开抽屉
      Row() {
        SymbolGlyph($r('sys.symbol.list_bullet'))
          .fontSize(20)
          .fontColor([$r('app.color.text_secondary')])
      }
      .width(34)
      .height(34)
      .borderRadius(10)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .onClick(() => {
        drawerState.openDrawer();
      })

      // 标题 + 副标题（工作区色点 + 名称，纯展示——切换都收在抽屉里）
      Column({ space: 3 }) {
        Text(this.store.sid === '' ? '新建对话' : this.store.sessionName)
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '82%' })
        Row({ space: 5 }) {
          Text(this.store.profileReady ? chatModeLabel(this.store.chatMode) : '正在读取会话…')
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(VerticalAlign.Center)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Center)

      // ⏻ 结束会话进程（stop_chat_session）：仅运行中显示（startedIds 闸门，
      // 事件流维持 + open/refresh 经 session_alive 对账）；点 = 确认后杀
      // 桌面 worker。未启动的历史会话不显示——没有进程可结束
      // 两侧固定等宽占位，标题始终相对应用中心，不随按钮显隐偏移。
      Row() {
        if (this.sm.startedIds.indexOf(this.store.sid) >= 0) {
          Row() {
            SymbolGlyph($r('sys.symbol.power'))
              .fontSize(17)
              .fontColor([$r('app.color.status_danger')])
          }
          .width(34)
          .height(34)
          .borderRadius(10)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .onClick(() => {
            this.confirmStopSession();
          })
        }
      }
      .width(34)
      .height(34)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    // background() 而非 backgroundColor()：顶栏贴安全区顶缘，白卡背景延伸进
    // 状态栏避让区（组件级沉浸）——状态栏与顶栏连成一体，不再灰白割裂
    .background($r('app.color.page_bg'))
  }

  @Builder
  offlineBanner() {
    Row({ space: 8 }) {
      LoadingProgress().width(11).height(11).color($r('app.color.status_warn'))
      Text(this.conn.state === 'offline' ? '设备离线，自动重连中…' : '正在连接…')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.status_warn'))
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: 7, bottom: 7 })
    .backgroundColor($r('app.color.status_warn_weak'))
  }

  /** 切换主机横幅（accent 底 + 目标主机点名；优先于离线横幅——Index 在
   *  switching 期间保持本页挂载，时间线压暗让位）。 */
  @Builder
  switchingBanner() {
    Row({ space: 8 }) {
      LoadingProgress().width(11).height(11).color($r('app.color.accent'))
      Text(`正在连接 ${this.conn.switchingTo}…`)
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.accent'))
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: 7, bottom: 7 })
    .backgroundColor($r('app.color.accent_weak'))
  }

  /** toast 宿主（原型 ch-toast：顶栏下方居中，2 秒自动隐藏）。 */
  @Builder
  toastView() {
    Row({ space: 7 }) {
      // 容器圆替代 Circle().fill()（drawing 组件 fill 本 SDK 报 API 26 兼容告警）
      Column()
        .width(6)
        .height(6)
        .borderRadius(3)
        .backgroundColor(this.toastKindColor())
      Text(this.toast.message)
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(Color.White)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 300 })
    }
    .padding({ left: 15, right: 15, top: 8, bottom: 8 })
    .borderRadius(99)
    .backgroundColor(TOAST_BG)
    .alignItems(VerticalAlign.Center)
    .margin({ top: 96 })
    .transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: -8 }))
      .animation({ duration: 300, curve: Curve.EaseOut }))
  }

  private toastKindColor(): ResourceColor {
    if (this.toast.kind === 'ok') {
      return $r('app.color.status_ok');
    }
    if (this.toast.kind === 'warn') {
      return $r('app.color.status_warn');
    }
    return $r('app.color.accent');
  }

  // ── 新会话空态 ──

  @Builder
  modeTabs() {
    Row({ space: 3 }) {
      ForEach(CHAT_MODES, (mode: string) => {
        Button(chatModeLabel(mode), { type: ButtonType.Normal })
          .layoutWeight(1).height(42).fontSize(14)
          .enabled(!this.store.modeSelecting && this.ws.loaded && this.conn.state === 'authed')
          .fontWeight(this.store.chatMode === mode ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.store.chatMode === mode ? $r('app.color.accent') : $r('app.color.text_secondary'))
          .backgroundColor(this.store.chatMode === mode ? $r('app.color.card_bg') : Color.Transparent)
          .borderRadius(11)
          .accessibilityText(`${chatModeLabel(mode)}${this.store.chatMode === mode ? '，已选择' : ''}`)
          .onClick(() => { void this.model.pickChatMode(mode); })
      }, (mode: string) => mode)
    }
    .width('100%').padding(4).borderRadius(15).backgroundColor($r('app.color.input_bg'))
  }

  @Builder
  emptyState() {
    Scroll() {
      Column() {
        this.modeTabs()
        Column({ space: 12 }) {
          Text(chatModeLabel(this.store.chatMode)).fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.accent')).letterSpacing(2).width('100%')
          Text(chatModeHeadline(this.store.chatMode)).fontSize(30).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).lineHeight(43).width('100%')
          Text(chatModeDescription(this.store.chatMode)).fontSize(13).lineHeight(24)
            .fontColor($r('app.color.text_secondary')).width('100%')
          if (this.store.chatMode === 'project') {
            Row({ space: 9 }) {
              Text('项目').fontSize(12).fontColor($r('app.color.text_secondary'))
              Text(this.ws.selectedDisplayName()).fontSize(14).fontColor($r('app.color.text_primary'))
                .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(14).fontColor([$r('app.color.text_secondary')])
            }
            .width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 })
            .borderRadius(12).border({ width: 1, color: $r('app.color.line') }).margin({ top: 6 })
            .onClick(() => drawerState.openWorkspacePicker())
          }
        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 40, bottom: 26 })
        ForEach(chatModeSuggestions(this.store.chatMode), (suggestion: string) => {
          Row() {
            Text(suggestion).fontSize(13).fontColor($r('app.color.text_primary')).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.arrow_up_right')).fontSize(14).fontColor([$r('app.color.text_secondary')])
          }
          .width('100%').constraintSize({ minHeight: 48 })
          .border({ width: { bottom: 1 }, color: $r('app.color.line') })
          .onClick(() => {
            this.draft = suggestion;
            this.setInputActive(true);
          })
        }, (suggestion: string) => suggestion)
      }
      .width('100%').padding({ left: 24, right: 24, top: 14, bottom: 22 })
    }
    .width('100%').layoutWeight(1).scrollBar(BarState.Off)
  }

  // ── 列表头部态 ──

  @Builder
  loadOlderRow() {
    Row({ space: 6 }) {
      if (this.store.loadingOlder) {
        LoadingProgress().width(14).height(14).color($r('app.color.accent'))
        Text('加载中…').fontSize(13).fontColor($r('app.color.text_secondary'))
      } else {
        Text('加载更早的消息').fontSize(13).fontColor($r('app.color.accent'))
      }
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: 8, bottom: 8 })
    .onClick(() => {
      if (!this.store.loadingOlder) {
        this.model.loadOlder();
      }
    })
  }

  @Builder
  loadingCard() {
    Column({ space: 10 }) {
      LoadingProgress().width(28).height(28).color($r('app.color.accent'))
      Text('正在加载历史消息…').fontSize(13).fontColor($r('app.color.text_secondary'))
    }
    .width('100%')
    .padding({ top: 96, bottom: 32 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  failedCard() {
    Column({ space: 12 }) {
      Text('历史消息加载失败').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      Text('可能是连接中断或桌面忙，点击重试').fontSize(12).fontColor($r('app.color.text_secondary'))
      Button('重试')
        .fontSize(14)
        .fontColor(Color.White)
        .backgroundColor($r('app.color.accent'))
        .borderRadius(16)
        .height(32)
        .padding({ left: 20, right: 20 })
        .onClick(() => {
          this.model.retryHydrate();
        })
    }
    .width('100%')
    .padding({ top: 72, bottom: 32 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  emptyCard() {
    Column() {
      Text('发送第一条消息继续对话').fontSize(13).fontColor($r('app.color.text_secondary'))
    }
    .width('100%')
    .padding({ top: 96, bottom: 32 })
    .alignItems(HorizontalAlign.Center)
  }

  // ── 消息行 ──

  @Builder
  messageRow(m: ChatMessage, idx: number) {
    if (m.isSubsessionCard()) {
      this.subsessionCards(m)
    } else if (m.role === 'system') {
      this.systemDivider(m)
    } else {
      Column({ space: 8 }) {
        if (this.showTimeGap(idx, m.timestamp)) {
          Text(timeLabel(m.timestamp))
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
            .alignSelf(ItemAlign.Center)
        }
        if (m.role === 'user') {
          this.userMessage(m)
        } else {
          this.assistantMessage(m)
        }
      }
      .width('100%')
    }
  }

  /** 系统分隔线（原型 m-sys：两侧细线 + accent 文案；中断标记等 UI 痕迹）。 */
  @Builder
  systemDivider(m: ChatMessage) {
    Row({ space: 10 }) {
      Column()
        .height(1)
        .layoutWeight(1)
        .backgroundColor($r('app.color.line'))
      Text(this.systemTextOf(m))
        .fontSize(11)
        .fontColor($r('app.color.accent'))
      Column()
        .height(1)
        .layoutWeight(1)
        .backgroundColor($r('app.color.line'))
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ top: 2, bottom: 2 })
  }

  /** 子会话卡片消息：系统卡片，左对齐（不是用户气泡——Host 代子会话投递的）。 */
  @Builder
  subsessionCards(m: ChatMessage) {
    Column({ space: 8 }) {
      ForEach(m.blocks, (b: ContentBlock) => {
        if (b instanceof SubsessionReportBlock) {
          this.subsessionReportCard(b)
        } else if (b instanceof SubsessionInstructionBlock) {
          this.subsessionInstructionCard(b)
        }
      }, (b: ContentBlock) => b.id)
    }
    .width('100%')
  }

  /** 回报卡片：状态点 + 标题 + 状态；收起只露前几行，可展开；「打开子会话」切过去。 */
  @Builder
  subsessionReportCard(b: SubsessionReportBlock) {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Column()
          .width(7)
          .height(7)
          .borderRadius(4)
          .backgroundColor(this.reportTone(b.status))
        Text('子会话回报')
          .fontSize(12)
          .fontColor(this.reportTone(b.status))
        Text(b.title)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text(reportStatusLabel(b.status))
          .fontSize(11)
          .fontColor($r('app.color.text_secondary'))
      }
      .width('100%')

      // 9999 = 展开即不限行（maxLines 不接受 undefined）
      Text(b.text !== '' ? b.text : '（这一轮没有文字回复）')
        .fontSize(13)
        .lineHeight(19)
        .fontColor($r('app.color.text_primary'))
        .maxLines(b.expanded ? 9999 : REPORT_PREVIEW_LINES)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')

      Row({ space: 14 }) {
        if (reportHasMore(b)) {
          Text(b.expanded ? '收起' : '展开全文')
            .fontSize(12)
            .fontColor($r('app.color.accent'))
            .onClick(() => {
              b.expanded = !b.expanded;
            })
        }
        Text('打开子会话')
          .fontSize(12)
          .fontColor($r('app.color.accent'))
          .onClick(() => {
            chatModel.open(b.childId, b.title);
          })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor($r('app.color.card_bg'))
    .border({ width: 1, color: $r('app.color.line') })
  }

  /** 派发指令卡片（出现在子会话里）：来源父会话 + 任务/追加指令正文。 */
  @Builder
  subsessionInstructionCard(b: SubsessionInstructionBlock) {
    Column({ space: 6 }) {
      Text(this.instructionHead(b))
        .fontSize(12)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      Text(b.text)
        .fontSize(13)
        .lineHeight(19)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor($r('app.color.accent_weak'))
  }

  private instructionHead(b: SubsessionInstructionBlock): string {
    if (b.kind === 'followup') {
      return `来自父会话「${b.parentTitle}」的追加指令`;
    }
    return b.by === 'user'
      ? `你从父会话「${b.parentTitle}」派发的任务`
      : `来自父会话「${b.parentTitle}」派发的任务`;
  }

  /** 回报状态点颜色（done = ok / error = danger / interrupted = warn）。 */
  private reportTone(status: string): ResourceColor {
    if (status === 'error') {
      return $r('app.color.status_danger');
    }
    if (status === 'interrupted') {
      return $r('app.color.status_warn');
    }
    return $r('app.color.status_ok');
  }

  private systemTextOf(m: ChatMessage): string {
    const b: ContentBlock | undefined = m.blocks[0];
    return b instanceof TextBlock ? b.text : '';
  }

  @Builder
  userMessage(m: ChatMessage) {
    Column({ space: 8 }) {
      // 媒体栅格先行（display 块序：媒体 → 文本 → 引用）；文本/引用照旧走块循环
      if (this.userMediaBlocks(m).length > 0) {
        this.userMediaGrid(this.userMediaBlocks(m))
      }
      ForEach(m.blocks, (b: ContentBlock) => {
        if (b instanceof TextBlock) {
          this.userTextBubble(b)
        } else if (b instanceof ToolCallBlock) {
          this.readChip(b)
        }
      }, (b: ContentBlock) => b.id)
    }
    .width('100%')
    .alignItems(HorizontalAlign.End)
  }

  /**
   * 用户文本气泡：把 `> ` 引用行与正文分段渲染（引用块半透明白底 + 左条）。
   * 纯文本消息仍是一颗普通气泡，外观与原先的单 Text 一致。
   */
  @Builder
  userTextBubble(b: TextBlock) {
    Column({ space: 8 }) {
      ForEach(splitQuoteSegments(b.text), (seg: QuoteSegment, i: number) => {
        if (seg.isQuote) {
          this.userQuoteSeg(seg.text)
        } else {
          Text(seg.text)
            .fontSize(15)
            .lineHeight(22)
            .fontColor($r('app.color.accent_foreground'))
            .copyOption(CopyOptions.LocalDevice)
            .editMenuOptions(this.quoteMenu)
            .onTextSelectionChange((_selectionStart: number, _selectionEnd: number) => {
              this.userSelPlain = seg.text;
            })
        }
      }, (seg: QuoteSegment, i: number) => `${i}-${seg.isQuote}-${seg.text.length}`)
    }
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .backgroundColor($r('app.color.accent'))
    .borderRadius({ topLeft: 16, topRight: 16, bottomLeft: 16, bottomRight: 4 })
    .constraintSize({ maxWidth: '82%' })
  }

  /** 用户气泡里的引用段（accent 底上的半透明白卡，与原型一致）。 */
  @Builder
  userQuoteSeg(text: string) {
    Row({ space: 8 }) {
      Column()
        .width(3)
        .alignSelf(ItemAlign.Stretch)
        .backgroundColor('#80FFFFFF')
        .borderRadius(1.5)
      Text(text)
        .fontSize(13)
        .lineHeight(20)
        .fontColor($r('app.color.accent_foreground'))
        .opacity(0.92)
        .copyOption(CopyOptions.LocalDevice)
        .editMenuOptions(this.quoteMenu)
        .onTextSelectionChange((_selectionStart: number, _selectionEnd: number) => {
          this.userSelPlain = text;
        })
    }
    .padding({ left: 8, right: 8, top: 6, bottom: 6 })
    .backgroundColor('#26FFFFFF')
    .borderRadius(7)
    .alignItems(VerticalAlign.Top)
  }

  private userMediaBlocks(m: ChatMessage): ContentBlock[] {
    const out: ContentBlock[] = [];
    for (let i = 0; i < m.blocks.length; i++) {
      const b: ContentBlock = m.blocks[i];
      if (b instanceof ImageBlock || b instanceof VideoBlock) {
        out.push(b);
      }
    }
    return out;
  }

  /** 媒体分行（3+ 格三列手动分行，替代 Flex wrap 的行距缺失；右端对齐）。 */
  private mediaRows(blocks: ContentBlock[]): ContentBlock[][] {
    const rows: ContentBlock[][] = [];
    let cur: ContentBlock[] = [];
    for (let i = 0; i < blocks.length; i++) {
      cur.push(blocks[i]);
      if (cur.length === 3) {
        rows.push(cur);
        cur = [];
      }
    }
    if (cur.length > 0) {
      rows.push(cur);
    }
    return rows;
  }

  /** 用户媒体栅格：1 = Contain 大图/视频卡；2 = 双格 132；3+ = 三列小格 92。 */
  @Builder
  userMediaGrid(blocks: ContentBlock[]) {
    if (blocks.length === 1) {
      this.userMediaSingle(blocks[0])
    } else if (blocks.length === 2) {
      Row({ space: 5 }) {
        ForEach(blocks, (b: ContentBlock, i: number) => {
          this.userMediaTile(b, i, 2, 132)
        }, (b: ContentBlock) => b.id)
      }
      .alignItems(VerticalAlign.Center)
    } else {
      Column({ space: 5 }) {
        ForEach(this.mediaRows(blocks), (row: ContentBlock[], ri: number) => {
          Row({ space: 5 }) {
            ForEach(row, (b: ContentBlock, ci: number) => {
              this.userMediaTile(b, ri * 3 + ci, blocks.length, 92)
            }, (b: ContentBlock) => b.id)
          }
        }, (_row: ContentBlock[], ri: number) => `media-row-${ri}`)
      }
      .alignItems(HorizontalAlign.End)
    }
  }

  /** 单媒体：图 = Contain ≤200×220（点击进灯箱）；视频 = 200×92 海报卡。 */
  @Builder
  userMediaSingle(b: ContentBlock) {
    if (b instanceof ImageBlock) {
      Image(b.dataUri)
        .objectFit(ImageFit.Contain)
        .borderRadius(10)
        .constraintSize({ maxWidth: 200, maxHeight: 220 })
        .onClick(() => {
          this.openLightbox(b.dataUri, 1, 0);
        })
    } else if (b instanceof VideoBlock) {
      this.vCard(b, 0, 1)
    }
  }

  /** 视频卡（首帧海报 + 播放钮 + 时长徽标；点击进灯箱看海报大图——协议无视频流）。 */
  @Builder
  vCard(b: VideoBlock, idx: number, count: number) {
    Stack({ alignContent: Alignment.Center }) {
      Image(b.posterUri)
        .width('100%')
        .height('100%')
        .objectFit(ImageFit.Cover)
        .borderRadius(10)
      Column() {
        Text('▶')
          .fontSize(13)
          .fontColor(Color.White)
      }
      .width(30)
      .height(30)
      .borderRadius(15)
      .backgroundColor('#800F1014')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      Text(durationLabel(b.durationMs))
        .fontSize(9.5)
        .fontColor(Color.White)
        .fontFamily('monospace')
        .padding({ left: 5, right: 5, top: 2, bottom: 2 })
        .borderRadius(7)
        .backgroundColor('#9E000000')
        .position({ x: '100%', y: '100%' })
        .markAnchor({ x: '100%', y: '100%' })
        .offset({ x: -5, y: -5 })
    }
    .width(200)
    .height(92)
    .borderRadius(10)
    .onClick(() => {
      this.openLightbox(b.posterUri, count, idx);
    })
  }

  /** 栅格小格（2 列 132 / 3+ 列 92；视频格内嵌小播放钮 + 时长徽标；点格进灯箱）。 */
  @Builder
  userMediaTile(b: ContentBlock, idx: number, count: number, size: number) {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Image(b instanceof ImageBlock ? b.dataUri : (b instanceof VideoBlock ? b.posterUri : ''))
        .width('100%')
        .height('100%')
        .objectFit(ImageFit.Cover)
        .borderRadius(10)
      if (b instanceof VideoBlock) {
        Column() {
          Text('▶')
            .fontSize(11)
            .fontColor(Color.White)
        }
        .width(26)
        .height(26)
        .borderRadius(13)
        .backgroundColor('#800F1014')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .position({ x: '50%', y: '50%' })
        .markAnchor({ x: '50%', y: '50%' })
        Text(durationLabel(b.durationMs))
          .fontSize(9)
          .fontColor(Color.White)
          .fontFamily('monospace')
          .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
          .borderRadius(7)
          .backgroundColor('#9E000000')
          .margin(5)
      }
    }
    .width(size)
    .height(size)
    .borderRadius(10)
    .onClick(() => {
      this.openLightbox(b instanceof ImageBlock ? b.dataUri : (b instanceof VideoBlock ? b.posterUri : ''), count, idx);
    })
  }

  /** 用户消息里的 @mention 引用文件卡片（transcript 拆出的 Read 附件；
   *  点击打开全屏文件预览层——md 走 MarkdownText 渲染、其余 monospace 原文）。 */
  @Builder
  readChip(b: ToolCallBlock) {
    Row({ space: 6 }) {
      SymbolGlyph($r('sys.symbol.doc'))
        .fontSize(14)
        .fontColor([$r('app.color.text_secondary')])
      Text(toolSummary(b.input) !== '' ? toolSummary(b.input) : b.name)
        .fontSize(12)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 240 })
    }
    .padding({ left: 10, right: 10, top: 7, bottom: 7 })
    .borderRadius(10)
    .backgroundColor($r('app.color.card_bg'))
    .border({ width: 1, color: $r('app.color.line') })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      const path: string = toolSummary(b.input);
      this.store.openFilePreview(path !== '' ? path : b.name, b.result);
    })
  }

  @Builder
  assistantMessage(m: ChatMessage) {
    Column({ space: 8 }) {
      if (m.modelLabel !== '') {
        Text(m.modelLabel).fontSize(11).fontColor($r('app.color.text_secondary'))
      }
      DocumentMessageContent({
        message: m,
        workspaceRoot: workspaceModel.rootOfKey(this.store.spawnWsKey),
        onQuote: (text: string) => { this.applyQuote(text); },
        renderBlock: (b: ContentBlock, live: boolean) => { this.blockView(b, live) },
        renderThinkingRun: (blocks: ThinkingBlock[], live: boolean) => { this.thinkingRunView(blocks) }
      })
      // 语音 chip：正文消息尾部（对照原型 .sp-chip 挂 assistant 消息末尾）——
      // 点 = 听书（小艺朗读面板），长按 = 自动播报开关；三态见 VoiceChip
      if (this.hasSpeechText(m)) {
        VoiceChip({ msg: m, store: this.store })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /** 有可播报正文？（TextBlock 非空即挂 chip；思考/工具/子代理块不算） */
  private hasSpeechText(m: ChatMessage): boolean {
    for (let i = 0; i < m.blocks.length; i++) {
      const b: ContentBlock = m.blocks[i];
      if (b instanceof TextBlock && b.text.trim() !== '') {
        return true;
      }
    }
    return false;
  }

  /** 一张思考卡 = 一组连续思考段（页面只提供视口限高，状态在 store/块上）。 */
  @Builder
  thinkingRunView(blocks: ThinkingBlock[]) {
    ThinkingCard({ blocks: blocks, maxHeight: this.thinkingMaxH() })
  }

  @Builder
  blockView(b: ContentBlock, live: boolean) {
    if (b instanceof TextBlock) {
      MarkdownText({
        raw: b.text,
        live: live,
        quotable: true,
        onQuote: (text: string) => { this.applyQuote(text); }
      })
    } else if (b instanceof ThinkingBlock) {
      this.thinkingRunView([b])
    } else if (b instanceof SubagentBlock) {
      this.subagentView(b)
    } else if (b instanceof ToolCallBlock) {
      this.editRowView(b)
    }
  }

  /**
   * Edit/Write 常驻折叠行（对照原型 .edit-row）：spinner → 铅笔图标 + 旁白
   * （「修改了 a.ts」，不露工具名），单行始终显示、不可展开（写盘留痕）。pending 态由 tool_result
   * 回填 / finishStreaming 兜底收束（ChatStore.backfillToolResult）。
   */
  @Builder
  editRowView(b: ToolCallBlock) {
    Row({ space: 8 }) {
      if (b.isPending) {
        LoadingProgress().width(13).height(13).color($r('app.color.accent'))
      } else {
        SymbolGlyph($r('sys.symbol.pencil_line'))
          .fontSize(13)
          .fontColor([b.isError ? $r('app.color.status_danger') : $r('app.color.accent')])
      }
      this.narrLine(narrateCall(b.name, b.input, b.result, b.isError, b.isPending), 13)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    // 点击 = 只读预览 Host 上这个文件（图片 / 文档 / 文本）；无路径的不响应
    .onClick(() => {
      const path: string = toolSummary(b.input);
      if (path !== '' && !b.isPending) {
        this.model.openWorkspaceFile(path);
      }
    })
  }

  /** 思考卡内容一屏限高：列表视口 − 头行/边距预留，保底最小可滚高度。 */
  private thinkingMaxH(): number {
    return Math.max(this.listHeight - THINK_CAP_RESERVE, THINK_CAP_MIN);
  }

  /** 权限卡内滚动区（计划正文 / 提问题目列表）一屏限高：根高度折半（保底 200，
   *  短内容不撑空、长内容内滚而提交/批准按钮恒在卡尾）。 */
  private sheetBodyMax(): number {
    return Math.max(this.rootHeight * 0.5, 200);
  }

  @Builder
  subagentView(b: SubagentBlock) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        if (b.isPending) {
          LoadingProgress().width(12).height(12).color($r('app.color.accent'))
        } else {
          Text(b.isError ? '✗' : '✓')
            .fontSize(12)
            .fontColor(b.isError ? $r('app.color.status_danger') : $r('app.color.status_ok'))
        }
        Column({ space: 2 }) {
          Text(`子代理 · ${b.agentName}`)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          if (b.description !== '') {
            Text(b.description)
              .fontSize(11)
              .fontColor($r('app.color.text_secondary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(14)
          .fontColor([$r('app.color.text_secondary')])
          .rotate({ angle: b.collapsed ? 0 : 180 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .onClick(() => {
        b.collapsed = !b.collapsed;
      })

      if (!b.collapsed) {
        if (b.model !== '') {
          Text(`模型 ${b.model}`).fontSize(11).fontColor($r('app.color.text_secondary')).width('100%')
        }
        if (b.prompt !== '') {
          Text(b.prompt)
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(4)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        ForEach(b.entries, (en: SubagentEntry) => {
          this.subagentEntryView(en)
        }, (en: SubagentEntry) => en.id)
        if (!b.isPending) {
          if (b.resultTruncatedBytes > 0) {
            Text(`产出已截断 ${b.resultTruncatedBytes} 字节`)
              .fontSize(10)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
          }
          Text(b.result !== '' ? b.result : '（无产出）')
            .fontSize(12)
            .fontColor(b.isError ? $r('app.color.status_danger') : $r('app.color.text_primary'))
            .maxLines(40)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(12)
    .backgroundColor($r('app.color.card_bg'))
    .border({ width: 1, color: $r('app.color.line') })
  }

  @Builder
  subagentEntryView(en: SubagentEntry) {
    if (en.type === 'tool') {
      Row({ space: 6 }) {
        if (en.result === '' && !en.isError) {
          LoadingProgress().width(10).height(10).color($r('app.color.accent'))
        } else {
          Text(en.isError ? '✗' : '✓')
            .fontSize(10)
            .fontColor(en.isError ? $r('app.color.status_danger') : $r('app.color.status_ok'))
        }
        this.narrLine(narrateCall(en.toolName, en.input, en.result, en.isError,
          en.result === '' && !en.isError), 11)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    } else if (en.text !== '') {
      Text(en.text)
        .fontSize(12)
        .fontColor(en.type === 'thinking' ? $r('app.color.text_secondary') : $r('app.color.text_primary'))
        .fontStyle(en.type === 'thinking' ? FontStyle.Italic : FontStyle.Normal)
        .maxLines(8)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
    }
  }

  /**
   * 旁白一句话（Narration.ets）：对象（文件名 / 搜索词）比动词亮、等宽对象走 monospace、
   * 失败标红；被拒在句尾挂「已拒绝 / 规则拒绝」。单行截断，占满剩余宽度。
   */
  @Builder
  narrLine(n: Narration, size: number) {
    Row({ space: 6 }) {
      Text() {
        ForEach(n.segs, (sg: NarrSeg) => {
          Span(sg.text)
            .fontSize(sg.tone === 'mono' || sg.tone === 'meta' ? size - 1 : size)
            .fontFamily(sg.tone === 'mono' ? 'monospace' : 'HarmonyOS Sans')
            .fontColor(this.narrColor(sg.tone))
        }, (sg: NarrSeg, i: number) => `${i}-${sg.text}`)
      }
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .flexShrink(1)
      if (n.denied !== '') {
        Text(n.denied === 'policy' ? '规则拒绝' : '已拒绝')
          .fontSize(10.5)
          .fontColor($r('app.color.status_warn'))
          .padding({ left: 6, right: 6, top: 1, bottom: 1 })
          .borderRadius(8)
          .border({ width: 1, color: $r('app.color.status_warn') })
          .flexShrink(0)
      }
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center)
  }

  private narrColor(tone: string): ResourceColor {
    if (tone === 'err') {
      return $r('app.color.status_danger');
    }
    if (tone === 'obj' || tone === 'mono') {
      return $r('app.color.text_primary');
    }
    return $r('app.color.text_secondary');
  }

  // ── 瞬态工具行（运行期可见，结束即焚；Edit/Write 常驻折叠行见 editRowView）──

  @Builder
  liveRow(a: LiveActivity) {
    Row({ space: 8 }) {
      LoadingProgress().width(13).height(13).color($r('app.color.accent'))
      this.narrLine(narrateCall(a.name, a.input, '', false, true), 13)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ top: 2, bottom: 2 })
  }

  // ── 底部停靠区 ──

  @Builder
  sysNoteView() {
    Text(this.store.sysNote)
      .fontSize(12)
      .fontColor($r('app.color.status_warn'))
      .width('100%')
      .maxLines(2)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .padding({ left: 16, right: 16, top: 6, bottom: 2 })
  }

  @Builder
  pendingJumpsView() {
    Column({ space: 4 }) {
      ForEach(this.store.pendingJumps, (pj: PendingJump) => {
        Row({ space: 6 }) {
          Text('排队').fontSize(11).fontColor($r('app.color.status_warn'))
          Text(pj.text)
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (pj.withdrawFailed) {
            Text('已送达').fontSize(11).fontColor($r('app.color.text_secondary'))
          } else {
            // 撤回：文字放回输入框（桌面已接入则改显示「已送达」）
            Text('×')
              .fontSize(16)
              .fontColor($r('app.color.text_secondary'))
              .padding({ left: 8, right: 4 })
              .onClick(() => {
                void this.model.withdrawQueued(pj.id);
              })
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }, (pj: PendingJump) => `jump-${pj.id}-${pj.withdrawFailed ? 1 : 0}`)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 2, bottom: 2 })
  }

  // ── 附件条 + 选入菜单（原型 .at-strip / .plus-pop；状态在 ChatAttachments）──

  /** 附件条：输入行上方横向滚动（媒体格 64 / 文件卡 152 / ＋ 追加格；点格即移除）。 */
  @Builder
  atStripView() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.att.items, (it: Attachment, i: number) => {
          if (it.type === 'file') {
            this.atFileCard(it, i)
          } else {
            this.atMediaTile(it, i)
          }
        }, (it: Attachment, i: number) => `${it.id}-${i}`)
        if (this.att.room() > 0) {
          this.atAddTile()
        }
      }
      .alignItems(VerticalAlign.Center)
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%')
  }

  /** 附件条媒体格（64×64：图 = 本图缩略 / 视频 = 首帧 + 时长徽标；遮罩示编码/错误）。 */
  @Builder
  atMediaTile(it: Attachment, i: number) {
    Stack({ alignContent: Alignment.TopEnd }) {
      if (it.thumb !== null) {
        Image(it.thumb)
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover)
          .borderRadius(12)
      } else {
        Column()
          .width('100%')
          .height('100%')
          .borderRadius(12)
          .backgroundColor($r('app.color.input_bg'))
      }
      if (it.state === 'encoding') {
        Column() {
          LoadingProgress().width(16).height(16).color($r('app.color.accent'))
        }
        .width('100%')
        .height('100%')
        .borderRadius(12)
        .backgroundColor('#A6FFFFFF')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else if (it.state === 'error') {
        Column() {
          Text('!')
            .fontSize(16)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.status_warn'))
        }
        .width('100%')
        .height('100%')
        .borderRadius(12)
        .backgroundColor('#A6FFFFFF')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      }
      if (it.type === 'video' && it.state === 'ready') {
        Text(durationLabel(it.durationMs))
          .fontSize(9.5)
          .fontColor(Color.White)
          .fontFamily('monospace')
          .padding({ left: 5, right: 5, top: 2, bottom: 2 })
          .borderRadius(7)
          .backgroundColor('#9E000000')
          .position({ x: '100%', y: '100%' })
          .markAnchor({ x: '100%', y: '100%' })
          .offset({ x: -5, y: -5 })
      }
      // 移除角标（无独立点击：整格点击即移除，✕ 区落进同一手势）
      Row() {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(9)
          .fontColor([Color.White])
      }
      .width(18)
      .height(18)
      .borderRadius(9)
      .backgroundColor('#B81D2129')
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .margin(4)
    }
    .width(64)
    .height(64)
    .onClick(() => {
      this.att.remove(i);
    })
  }

  /** 附件条文件卡（152×64：扩展名徽标 + 名称 + 大小/错误行；点卡即移除）。 */
  @Builder
  atFileCard(it: Attachment, i: number) {
    Row({ space: 8 }) {
      Row() {
        Text(it.ext !== '' ? it.ext : '?')
          .fontSize(9.5)
          .fontWeight(FontWeight.Bold)
          .fontColor(Color.White)
      }
      .width(32)
      .height(32)
      .borderRadius(9)
      .backgroundColor(extBadgeColor(it.ext))
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)

      Column({ space: 2 }) {
        Text(it.name)
          .fontSize(11)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (it.state === 'error') {
          Text(it.errorText !== '' ? it.errorText : '无法读取')
            .fontSize(9.5)
            .fontColor($r('app.color.status_warn'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        } else {
          Text(`${it.sizeLabel} · 文件`)
            .fontSize(9.5)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
    }
    .width(152)
    .height(64)
    .padding({ left: 10, right: 10 })
    .borderRadius(12)
    .backgroundColor($r('app.color.card_bg'))
    .border({ width: 1, color: $r('app.color.line') })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.att.remove(i);
    })
  }

  /** ＋ 追加格（余量 > 0 时末位虚线格；点击重开选入菜单）。 */
  @Builder
  atAddTile() {
    Column({ space: 4 }) {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(16)
        .fontColor([$r('app.color.text_secondary')])
      Text(`${this.att.items.length}/5`)
        .fontSize(9)
        .fontColor($r('app.color.text_secondary'))
        .fontFamily('monospace')
    }
    .width(64)
    .height(64)
    .borderRadius(12)
    .border({ width: 1.2, color: $r('app.color.line'), style: BorderStyle.Dashed })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .onClick(() => {
      this.store.plusPop = true;
      this.store.modelPop = false;
      this.store.effortPop = false;
    })
  }

  /** ＋ 按钮（操作栏左端；忙碌不置灰——排队照发，附件随消息透传 sidecar）。 */
  @Builder
  plusBtn() {
    Row() {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(22)
        .fontColor([$r('app.color.text_primary')])
    }
    .width(38)
    .height(38)
    .borderRadius(19)
    .backgroundColor(this.inputActive ? Color.Transparent : $r('app.color.input_bg'))
    .margin({ bottom: this.inputActive ? 2 : 3 })
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .accessibilityText('添加附件')
    .onClick(() => {
      this.store.plusPop = !this.store.plusPop;
      this.store.modelPop = false;
      this.store.effortPop = false;
    })
  }

  /**
   * 上下文用量环（桌面 ContextUsageRing 的手机侧镜像）：与 ＋ 同款 32 圆角
   * 砖 chrome 内嵌 20 进度环，单色弧只表达「用了几成」（明细收进点按轻提示，
   * 桌面为弹层）。轨道灰 + 弧色随水位：accent → ≥80% warn → ≥100% danger
   * （桌面同阈值，设计稿 §3.1）。无数据不渲染由调用方 if 守卫。
   */
  @Builder
  contextRing() {
    Row() {
      Progress({ value: this.ctxPct(), total: 100, type: ProgressType.Ring })
        .style(CTX_RING_STYLE)
        .width(20)
        .height(20)
        .color(this.ctxRingColor())
        .backgroundColor($r('app.color.btn_disabled_bg'))
    }
    .width(32)
    .height(32)
    .borderRadius(10)
    .backgroundColor($r('app.color.input_bg'))
    .border({ width: 1, color: $r('app.color.line') })
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.onContextRingTap();
    })
  }

  /** 环形弧长百分比（钳 0..100——越界值是渲染问题不是数据问题；桌面 clampPct 同式）。 */
  private ctxPct(): number {
    const u: ContextUsage | null = this.store.contextUsage;
    return u === null ? 0 : Math.min(100, Math.max(0, u.percentage));
  }

  /** 环形弧色阈值（桌面同款）：≥100% danger / ≥80% warn / 其余 accent。 */
  private ctxRingColor(): ResourceColor {
    const pct: number = this.ctxPct();
    if (pct >= 100) {
      return $r('app.color.status_danger');
    }
    if (pct >= 80) {
      return $r('app.color.status_warn');
    }
    return $r('app.color.accent');
  }

  /** 点按展开用量数字（桌面 tooltip 的移动端等价物；数字千分位对齐可读性）。 */
  private onContextRingTap(): void {
    const u: ContextUsage | null = this.store.contextUsage;
    if (u === null) {
      return;
    }
    toastModel.show(`上下文 ${Math.round(u.percentage)}% · ${this.fmtTokens(u.totalTokens)} / ${this.fmtTokens(u.maxTokens)} tokens`, 'info');
  }

  /** token 数千分位（桌面 tooltip 的 toLocaleString 同款可读性）。 */
  private fmtTokens(n: number): string {
    const s: string = String(Math.round(n));
    let out: string = '';
    for (let i = s.length - 1, c = 0; i >= 0; i--, c++) {
      out = s.charAt(i) + out;
      if (c % 3 === 2 && i > 0) {
        out = `,${out}`;
      }
    }
    return out;
  }

  /** 附件选入菜单（原型 .plus-pop：遮罩 + 工具行上方右侧面板，四入口；结构同 md-pop）。 */
  @Builder
  plusPopView() {
    Column() {
      Column({ space: 4 }) {
        this.plusRow('photo', '拍照', '系统相机直拍直回', $r('sys.symbol.camera'))
        this.plusRow('image', '图片', '相册图片，自动压缩', $r('sys.symbol.picture'))
        this.plusRow('video', '视频', '取首帧画面与时长', $r('sys.symbol.video'))
        this.plusRow('file', '文件', '文本类文件内联发送', $r('sys.symbol.doc'))
      }
      .width(PLUS_POP_W)
      .padding(6)
      .borderRadius(14)
      .backgroundColor($r('app.color.card_bg'))
      .border({ width: 1, color: $r('app.color.line') })
      .shadow({ radius: 36, color: '#241D2129', offsetX: 0, offsetY: 12 })
      .margin({ left: 12, bottom: this.composerHeight + 10 })
      .onClick(() => {
        // 空点击拦截落穿
      })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      // 遮罩即容器：空白处点击收起
      this.store.handlePopups();
    })
    .transition(TransitionEffect.OPACITY.animation({ duration: 220 }))
  }

  /** 选入入口行（图标圆 + 名称 + 描述）。 */
  @Builder
  plusRow(kind: string, name: string, desc: string, icon: Resource) {
    Row({ space: 10 }) {
      Row() {
        SymbolGlyph(icon)
          .fontSize(14)
          .fontColor([$r('app.color.text_primary')])
      }
      .width(30)
      .height(30)
      .borderRadius(9)
      .backgroundColor($r('app.color.input_bg'))
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)

      Column({ space: 1 }) {
        Text(name)
          .fontSize(13.5)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
        Text(desc)
          .fontSize(11)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
    }
    .width('100%')
    .padding({ left: 9, right: 9, top: 8, bottom: 8 })
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.onPlusPick(kind);
    })
  }

  /** 选入分发：先收菜单再过余量闸门（满 5 仅提示）；拍照需 UI 宿主 Context。 */
  private onPlusPick(kind: string): void {
    this.store.plusPop = false;
    if (this.att.room() <= 0) {
      toastModel.show('最多附 5 个附件', 'warn');
      return;
    }
    if (kind === 'photo') {
      const c: common.Context | undefined = this.getUIContext().getHostContext();
      if (c !== undefined) {
        void this.att.takePhoto(c);
      }
      return;
    }
    if (kind === 'image') {
      void this.att.pickImages();
      return;
    }
    if (kind === 'video') {
      void this.att.pickVideos();
      return;
    }
    if (kind === 'file') {
      void this.att.pickFiles();
    }
  }

  /** 图片灯箱（全屏遮罩 + 计数 + 大图；点遮罩/✕ 关闭；✕ 为兄弟节点不与遮罩竞争手势）。 */
  @Builder
  lightboxView() {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column({ space: 24 }) {
        Text(this.lbCount > 1 ? `${this.lbIdx + 1} / ${this.lbCount}` : '预览')
          .fontSize(12)
          .fontColor('#B3FFFFFF')
          .margin({ top: 40 })
        Image(this.lbUri)
          .objectFit(ImageFit.Contain)
          .constraintSize({ maxWidth: '92%', maxHeight: '76%' })
          .borderRadius(8)
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Center)
      .onClick(() => {
        this.closeLightbox();
      })

      Row() {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(14)
          .fontColor([Color.White])
      }
      .width(34)
      .height(34)
      .borderRadius(17)
      .backgroundColor('#24FFFFFF')
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .margin({ top: 40, right: 16 })
      .onClick(() => {
        this.closeLightbox();
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F00F1014')
    .transition(TransitionEffect.OPACITY.animation({ duration: 200 }))
  }

  /** 停止回复 chip 的悬空位：输入栏上方右对齐（页底背景上浮着，与语音 chip
   *  的时间线浮空同款视觉，不嵌输入栏白卡）；仅回复中渲染，闲态不占位。 */
  @Builder
  stopChipRow() {
    Row() {
      StopChip({
        onStop: () => {
          this.onStopTap();
        }
      })
    }
    .width('100%')
    .justifyContent(FlexAlign.End)
    .padding({ left: 16, right: 16, bottom: 6 })
  }

  private providerLabel(): string {
    const provider = this.pv.activeProvider();
    return provider !== null ? provider.name : (this.pv.refreshing ? '加载供应商…' : '选择供应商');
  }

  /**
   * 输入区（对齐参考图）：上排「＋ / 胶囊 / 发送」，下排「模型 · 档位」。
   * 胶囊里不放模型——模型/档位信息收在胶囊下方一行 12px 灰字里，点开才是浮层
   * （供应商切换挂在浮层首行，见 modelPopView）。
   */
  @Builder
  inputBarView() {
    Column({ space: 0 }) {
      if (this.att.items.length > 0) {
        this.atStripView()
      }
      // 空闲 = ＋ 圆 + 浅灰胶囊两件套；激活 = 两件套融成一整卡（圆底/胶囊底淡出，
      // 容器底色与投影淡入）。animateTo 统一驱动：padding / 圆角 / 间距 / 高度。
      Row({ space: this.inputActive ? 6 : 9 }) {
        this.plusBtn()
        Row() {
          TextArea({ text: this.draft, placeholder: this.inputPlaceholder() })
            .onChange((value: string) => {
              this.draft = value;
              if (value.trim() !== '') {
                this.setInputActive(true);
              }
            })
            .onFocus(() => {
              this.store.handlePopups();
              this.setInputActive(true);
            })
            .onBlur(() => {
              if (this.draft.trim() === '' && this.att.items.length === 0) {
                this.setInputActive(false);
              }
            })
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_secondary'))
            .backgroundColor(Color.Transparent)
            .borderRadius(0)
            .padding({ left: 0, right: 0, top: 6, bottom: 7 })
            .constraintSize({ minHeight: 34, maxHeight: 100 })
            .layoutWeight(1)
            .enabled(this.conn.state === 'authed')
          this.sendBtn()
        }
        .layoutWeight(1)
        .constraintSize({ minHeight: this.inputActive ? 38 : 44 })
        .padding({
          left: this.inputActive ? 4 : 14,
          right: 3,
          top: this.inputActive ? 2 : 3,
          bottom: 3
        })
        .borderRadius(this.inputActive ? 12 : 22)
        .backgroundColor(this.inputActive ? Color.Transparent : $r('app.color.input_bg'))
        .alignItems(VerticalAlign.Bottom)
      }
      .width('100%')
      .padding({
        left: this.inputActive ? 9 : 0,
        right: this.inputActive ? 8 : 0,
        top: this.inputActive ? 7 : 0,
        bottom: this.inputActive ? 7 : 0
      })
      .borderRadius(this.inputActive ? 22 : 24)
      .backgroundColor(this.inputActive ? $r('app.color.card_bg') : Color.Transparent)
      .border({ width: 1, color: this.inputActive ? $r('app.color.line') : Color.Transparent })
      .shadow(this.inputActive
        ? { radius: 30, color: '#1A272724', offsetX: 0, offsetY: 10 }
        : { radius: 0, color: Color.Transparent, offsetX: 0, offsetY: 0 })
      .alignItems(VerticalAlign.Bottom)

      // 模型行：激活才存在——高度 / 透明度 / 位移一起过渡（不靠 if 分支硬切，
      // 否则节点重建没有中间态）。未激活时裁到 0 且不接收点击。
      Row({ space: 2 }) {
        this.modelEffortChip()
        Blank()
        if (this.store.contextUsage !== null) {
          this.contextRing()
        }
      }
      .width('100%')
      .height(this.metarowShown() ? 33 : 0)
      .opacity(this.metarowShown() ? 1 : 0)
      .translate({ x: 0, y: this.metarowShown() ? 0 : -5 })
      .padding({ left: 3, right: 3, top: this.metarowShown() ? 4 : 0 })
      .clip(true)
      .hitTestBehavior(this.metarowShown() ? HitTestMode.Default : HitTestMode.None)
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 2, bottom: 2 })
    .onAreaChange((_o: Area, n: Area) => {
      const h: number = typeof n.height === 'number' ? n.height : 0;
      if (h > 0) {
        this.composerHeight = h;
      }
    })
  }

  /** 输入区激活态切换（聚焦 / 有字 / 有附件）：统一走一条缓动，两态之间有形变。 */
  private setInputActive(next: boolean): void {
    if (this.inputActive === next) {
      return;
    }
    this.getUIContext().animateTo({
      duration: 240,
      curve: curves.cubicBezierCurve(0.2, 0.8, 0.2, 1)
    }, () => {
      this.inputActive = next;
    });
  }

  /**
   * 模型 / 档位浮层的底距：让面板**直接压在输入框正上方**（底缘贴住模型行上沿
   * 留 8），而不是隔着胶囊浮在整块输入区之上。
   *
   * 用窗口坐标差而不是「输入区高度」推算：键盘弹起时页面被顶起/压缩，根高度与
   * 输入区高度都在变，只有「根底 y − 模型行顶 y」这个差是稳定的。
   */
  private popAboveChip(): number {
    if (this.rootTopGlobal <= 0 || this.chipTopGlobal <= 0 || this.rootHeight <= 0) {
      return 44;
    }
    const pageBottom: number = this.rootTopGlobal + this.rootHeight;
    return Math.max(8, pageBottom - this.chipTopGlobal + 8);
  }

  /** 模型行是否露出：激活态或有附件（附件本身属于「有内容」）。 */
  private metarowShown(): boolean {
    return this.inputActive || this.att.items.length > 0;
  }

  /** 发送钮（胶囊内右端）：有可发内容才填墨底白箭头，空态只留半透明箭头。 */
  @Builder
  sendBtn() {
    Row() {
      SymbolGlyph($r('sys.symbol.arrow_up'))
        .fontSize(18)
        .fontColor([this.canSend() ? $r('app.color.accent_foreground') : $r('app.color.text_secondary')])
    }
    .width(34)
    .height(34)
    .borderRadius(17)
    .backgroundColor(this.canSend() ? $r('app.color.accent') : Color.Transparent)
    .shadow({ radius: 10, color: this.canSend() ? '#47B86633' : Color.Transparent, offsetX: 0, offsetY: 3 })
    .opacity(this.canSend() ? 1 : 0.45)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .margin({ left: 2, bottom: 1 })
    .accessibilityText('发送消息')
    .onClick(() => {
      this.onSend();
    })
  }

  /** 模型 · 档位合一（一个视觉簇：模型名按需截断，档位紧贴其后；两段各自可点）：
   *  截断交给 flexShrink，不再用固定宽度上限——上限写小会截断后留一大片空白。 */
  @Builder
  modelEffortChip() {
    Row({ space: 0 }) {
      Row({ space: 5 }) {
        if (this.pv.activeProvider() !== null) {
          ProviderMark({ p: this.pv.activeProvider(), markSize: 12, tint: $r('app.color.text_secondary') })
        }
        Text(this.modelChipLabel())
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1)
      }
      .flexShrink(1)
      .height(28)
      .padding({ left: 8, right: 2 })
      .alignItems(VerticalAlign.Center)
      .accessibilityText('选择模型')
      .onClick(() => {
        this.onModelChipTap();
      })
      .onAreaChange((_o: Area, n: Area) => {
        const w: number = typeof n.width === 'number' ? n.width : 0;
        if (w > 0) {
          this.modelChipWidth = w;
        }
        const top: Length | undefined = n.globalPosition.y;
        if (typeof top === 'number') {
          this.chipTopGlobal = top;
        }
      })

      Row({ space: 3 }) {
        Text('·')
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .opacity(0.5)
        Text(effortLabel(this.store.effort))
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(12)
          .fontColor([$r('app.color.text_secondary')])
          .opacity(0.6)
      }
      .flexShrink(0)
      .height(28)
      .padding({ left: 2, right: 8 })
      .alignItems(VerticalAlign.Center)
      .accessibilityText('选择思考程度')
      .onClick(() => {
        this.store.effortPop = !this.store.effortPop;
        this.store.modelPop = false;
        this.store.plusPop = false;
      })
    }
    .constraintSize({ maxWidth: this.metarowChipMaxW() })
    .borderRadius(8)
    .alignItems(VerticalAlign.Center)
  }

  /** 模型 · 档位簇的宽度上限：给右侧上下文环留位（无环时更宽）。 */
  private metarowChipMaxW(): number {
    if (this.rootWidth <= 0) {
      return 210;
    }
    const reserve: number = this.store.contextUsage !== null ? 74 : 46;
    return Math.max(96, this.rootWidth - reserve);
  }

  /** 模型浮层（原型 .md-pop：radius 14、选项行 accent 描边 + 勾）。
   *  卡宽随最长选项行内容量测自适应（夹在 MODEL_POP_MIN/MAX_W；桌面原型定宽
   *  236 在手机上会在短模型名后留大片空白）。结构同供应商弹层：遮罩即全屏
   *  容器（点空白收起），面板为子节点（空 onClick 防落穿），底缘锚在工具行
   *  上方（composerHeight + 10：盖住胶囊与下方模型行再留 10）。 */
  @Builder
  modelPopView() {
    Column() {
      Column() {
        this.providerSwitchRow()
        ForEach(this.store.modelOptions, (o: ModelOption) => {
          this.modelOptRow(o)
        }, (o: ModelOption) => o.value)
        if (this.store.modelOptions.length === 0) {
          Text(this.store.modelsLoading ? '正在获取模型列表…' : (this.store.modelsError ? '加载失败，点击重试' : '该供应商暂无可用模型'))
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
            .textAlign(TextAlign.Center)
            .padding({ top: 14, bottom: 14 })
            .onClick(() => { void this.model.syncModelEffort(); })
        }
      }
      .width(this.modelPopWidth())
      .padding(6)
      .borderRadius(14)
      .backgroundColor($r('app.color.card_bg'))
      .border({ width: 1, color: $r('app.color.line') })
      .shadow({ radius: 36, color: '#241D2129', offsetX: 0, offsetY: 12 })
      .margin({ left: 12, bottom: this.popAboveChip() })
      .onClick(() => {
        // 空点击拦截落穿：面板内空白不关浮层（选项行有自己的 onClick）
      })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      // 遮罩即容器：空白处点击收起（面板子节点因手势竞争不触发此 onClick）
      this.store.handlePopups();
    })
    .transition(TransitionEffect.OPACITY.animation({ duration: 220 }))
  }

  /**
   * 供应商切换（浮层首行）：输入区不再单独占一行放供应商——它和模型是同一层
   * 信息，收进模型浮层的头里，点一下开抽屉的供应商半模态（原 providerChip 的入口）。
   */
  @Builder
  providerSwitchRow() {
    Row({ space: 6 }) {
      if (this.pv.activeProvider() !== null) {
        ProviderMark({ p: this.pv.activeProvider(), markSize: 13, tint: $r('app.color.accent') })
      }
      Text(`供应商 · ${this.providerLabel()}`)
        .fontSize(12)
        .fontColor($r('app.color.accent'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      Text('切换')
        .fontSize(11)
        .fontColor($r('app.color.accent'))
        .opacity(0.85)
      SymbolGlyph($r('sys.symbol.chevron_down'))
        .fontSize(12)
        .fontColor([$r('app.color.accent')])
        .opacity(0.85)
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
    .borderRadius(12)
    .margin({ bottom: 4 })
    .alignItems(VerticalAlign.Center)
    .accessibilityText('切换供应商')
    .onClick(() => {
      this.store.handlePopups();
      drawerState.openProviderPicker();
    })
  }

  /** 模型选项行（原型 .opt：名称 + mono id + 选中描边/勾；md-pop 无图标位）。 */
  @Builder
  modelOptRow(o: ModelOption) {
    Row({ space: 6 }) {
      // 名称吃满剩余宽度：行尾只留给勾位，不出现「名字截断 + 一大片空白」
      Text(o.displayName)
        .fontSize(14)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (o.value !== o.displayName) {
        Text(o.value)
          .fontSize(10)
          .fontColor($r('app.color.text_secondary'))
          .fontFamily('monospace')
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: MODEL_ROW_ID_MAX_W })
          .flexShrink(1)
      }
      if (this.isModelActive(o.value)) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(15)
          .fontColor([$r('app.color.accent')])
      }
    }
    .width('100%')
    .padding(11)
    .borderRadius(14)
    .backgroundColor(this.isModelActive(o.value) ? $r('app.color.accent_weak') : Color.Transparent)
    .border({
      width: 1.5,
      color: this.isModelActive(o.value) ? $r('app.color.accent') : Color.Transparent
    })
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: 6 })
    .onClick(() => {
      this.onModelPick(o.value);
    })
  }

  /** 思考程度浮层（原型 .ef-pop：宽 218；选项行带 30px 档位图标圆）。
   *  结构同模型浮层：遮罩即全屏容器，左缘锚在思考 chip（模型 chip 右缘 + 间距
   *  8）；锚位 + 卡宽将右缘顶出屏幕时整体左收（effortPopLeft，右边距仍 12）。 */
  @Builder
  effortPopView() {
    Column() {
      Column() {
        ForEach(EFFORT_TIERS, (t: EffortTier) => {
          this.effortOptRow(t)
        }, (t: EffortTier) => t.value)
      }
      .width(EFFORT_POP_W)
      .padding(6)
      .borderRadius(14)
      .backgroundColor($r('app.color.card_bg'))
      .border({ width: 1, color: $r('app.color.line') })
      .shadow({ radius: 36, color: '#241D2129', offsetX: 0, offsetY: 12 })
      .margin({ left: this.effortPopLeft(), bottom: this.popAboveChip() })
      .onClick(() => {
        // 空点击拦截落穿
      })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      // 遮罩即容器：空白处点击收起
      this.store.handlePopups();
    })
    .transition(TransitionEffect.OPACITY.animation({ duration: 220 }))
  }

  /** 思考档选项行（原型 .opt：档位图标圆 + 档名 + mono 档值 + 描述 + 勾）。 */
  @Builder
  effortOptRow(t: EffortTier) {
    Row({ space: 11 }) {
      Row() {
        SymbolGlyph(this.effortIcon(t.value))
          .fontSize(13)
          .fontColor([$r('app.color.text_primary')])
      }
      .width(30)
      .height(30)
      .borderRadius(15)
      .backgroundColor($r('app.color.input_bg'))
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)

      Column({ space: 1 }) {
        Row({ space: 6 }) {
          Text(t.label)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text(t.value)
            .fontSize(10)
            .fontColor($r('app.color.text_secondary'))
            .fontFamily('monospace')
        }
        .alignItems(VerticalAlign.Center)
        Text(t.desc)
          .fontSize(11)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      if (this.store.effort === t.value) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(15)
          .fontColor([$r('app.color.accent')])
      }
    }
    .width('100%')
    .padding(9)
    .borderRadius(14)
    .backgroundColor(this.store.effort === t.value ? $r('app.color.accent_weak') : Color.Transparent)
    .border({
      width: 1.5,
      color: this.store.effort === t.value ? $r('app.color.accent') : Color.Transparent
    })
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: 6 })
    .onClick(() => {
      this.onEffortPick(t.value);
    })
  }

  /** 档位图标（原型 EF_ICONS：低=闪电 / 中=天平 / 高=钻石；sys.symbol 无天平，
   *  以表盘 dial 代「均衡/有度」意）。 */
  private effortIcon(v: string): Resource {
    if (v === 'low') {
      return $r('sys.symbol.bolt');
    }
    if (v === 'max') {
      return $r('sys.symbol.diamond');
    }
    return $r('sys.symbol.dial');
  }

  /** 文本单行宽量测：字号以 fp 传入（与 Text 组件一致），px 结果回 vp。
   *  量测只支持默认字体，mono 文本由调用方加冗余兜住。 */
  private textWidthVp(text: string, fontSize: number, weight: FontWeight): number {
    const w: number = this.getUIContext().getMeasureUtils().measureText({
      textContent: text,
      fontSize: fontSize,
      fontWeight: weight
    });
    return this.getUIContext().px2vp(w);
  }

  /** 模型浮层卡宽：最长选项行内容量测（名称截断上限 + 6 + 值 + 6 + 勾位恒
   *  预留——选中态不改变卡宽）+ 行/面板 padding 与边框，夹在上下限之间。 */
  private modelPopWidth(): number {
    let inner: number = 0;
    for (let i = 0; i < this.store.modelOptions.length; i++) {
      const o: ModelOption = this.store.modelOptions[i];
      const hasValue: boolean = o.value !== o.displayName;
      let w: number = Math.min(this.textWidthVp(o.displayName, 14, FontWeight.Medium), MODEL_ROW_NAME_MAX_W);
      if (hasValue) {
        w += 6 + Math.min(this.textWidthVp(o.value, 10, FontWeight.Normal) * 1.15, MODEL_ROW_ID_MAX_W);
      }
      w += 6 + 16;
      if (w > inner) {
        inner = w;
      }
    }
    const total: number = inner + 36;
    return Math.min(Math.max(total, MODEL_POP_MIN_W), MODEL_POP_MAX_W);
  }

  /** 思考浮层左缘：锚档位 chip（模型 chip 右缘）；锚位 + 卡宽将右缘顶出
   *  屏幕时整体左收（右边距 12 对齐输入栏），极窄屏兜底 12。 */
  private effortPopLeft(): number {
    const anchor: number = 14 + this.modelChipWidth;
    if (this.rootWidth <= 0) {
      return anchor;
    }
    const limit: number = this.rootWidth - EFFORT_POP_W - 12;
    return Math.max(12, Math.min(anchor, limit));
  }

  /** chip 文案：选中项展示名 → 默认（选项集首位）→ 占位「模型」。 */
  private modelChipLabel(): string {
    if (this.store.modelOptions.length === 0) {
      return this.store.modelsLoading ? '加载模型…' : (this.store.modelsError ? '重试加载模型' : '暂无模型');
    }
    const name: string | null = modelDisplayName(this.store.modelOptions, this.store.model);
    if (name !== null) {
      return name;
    }
    return this.store.modelOptions[0].displayName;
  }

  /** 选项是否为当前生效模型（store.model 为空 = 默认首位）。 */
  private isModelActive(v: string): boolean {
    if (this.store.model !== '') {
      return this.store.model === v;
    }
    return this.store.modelOptions.length > 0 && this.store.modelOptions[0].value === v;
  }

  private onModelChipTap(): void {
    const opening: boolean = !this.store.modelPop;
    this.store.modelPop = opening;
    this.store.effortPop = false;
    if (opening && this.store.modelOptions.length === 0) {
      // 选项集缺失兜底重同步（离线期点击 / 同步竞态的自愈通道）
      void this.model.syncModelEffort();
    }
  }

  private onModelPick(value: string): void {
    this.store.modelPop = false;
    this.model.pickModel(value).then((r: string) => {
      if (r === 'live') {
        toastModel.show('已切换模型', 'ok');
      } else if (r === 'deferred') {
        toastModel.show('已选择模型 · 下一条消息生效', 'info');
      } else if (r === 'spawn') {
        toastModel.show('已选择模型 · 随首条消息生效', 'info');
      } else if (r === 'blocked') {
        // 存活会话跨供应商选型被拦：想换供应商得先停会话（docs/session-identity-alignment.md §3.3）
        toastModel.show(`该会话正在 ${this.model.blockedProviderName} 上运行，如需换供应商请先停止会话`, 'warn');
      } else if (r === 'error') {
        toastModel.show('切换失败，请重试', 'warn');
      }
    });
  }

  private onEffortPick(value: string): void {
    this.store.effortPop = false;
    this.model.pickEffort(value).then((r: string) => {
      if (r === 'live') {
        toastModel.show('已切换思考程度', 'ok');
      } else if (r === 'deferred') {
        toastModel.show('已选择思考程度 · 下一条消息生效', 'info');
      } else if (r === 'spawn') {
        toastModel.show('已选择思考程度 · 随首条消息生效', 'info');
      } else if (r === 'error') {
        toastModel.show('切换失败，请重试', 'warn');
      }
    });
  }

  /** 消息时间线列表（listEpoch 翻转经 if 分支强制销毁重建，见类头滚动策略）。 */
  @Builder
  chatList() {
    List({ space: 16, scroller: this.scroller, initialIndex: this.tailAnchorIndex() }) {
      if (this.store.tailOffset > 0) {
        ListItem() {
          this.loadOlderRow()
        }
      }
      if (this.store.hydrateFailed) {
        ListItem() {
          this.failedCard()
        }
      } else if (!this.store.hydrated && this.store.messages.length === 0) {
        ListItem() {
          this.loadingCard()
        }
      } else if (this.store.hydrated && this.store.messages.length === 0) {
        ListItem() {
          this.emptyCard()
        }
      }
      // 消息时间线：LazyForEach 虚拟加载（只建可见项 + cachedCount 预建，
      // 长会话内存/首帧与已加载历史长度解耦；结构变更经数据源对账通知）
      LazyForEach(this.source, (m: ChatMessage, idx: number) => {
        ListItem() {
          this.messageRow(m, idx)
        }
      }, (m: ChatMessage) => m.id)
      ForEach(this.store.liveActivities, (a: LiveActivity) => {
        ListItem() {
          this.liveRow(a)
        }
      }, (a: LiveActivity) => a.id)
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 16, right: 16, top: 8, bottom: 16 })
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .cachedCount(6)
    .onScrollIndex((first: number, last: number) => {
      this.lastIdx = last;
      // 重建后的首次布局：贴底落位一次（尾部已构建，scrollEdge 无估算）
      if (this.pendingSettle && last >= this.tailAnchorIndex()) {
        this.pendingSettle = false;
        this.scroller.scrollEdge(Edge.Bottom);
      }
    })
    .onScrollStop(() => {
      // 跟尾位复估：任何来源的滚动停止后以 isAtEnd 像素级判定——离底即停跟、
      // 回底复跟（拖拽/惯性/程序滚动单一回调全覆盖）
      this.follow = this.scroller.isAtEnd();
    })
    .onAreaChange((_o: Area, n: Area) => {
      const h: number = typeof n.height === 'number' ? n.height : 0;
      if (h > 0) {
        this.listHeight = h;
      }
    })
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      // 主列：顶栏 / 横幅 / 时间线或空态 / 停止 chip / 停靠区 / 输入区
      Column() {
        this.topBar()

        if (this.conn.switching) {
          this.switchingBanner()
        } else if (this.conn.state !== 'authed') {
          this.offlineBanner()
        }

        // 时间线/空态（切换主机期间压暗让位：横幅是唯一的视觉焦点）
        Column() {
          if (this.store.sid === '') {
            // 新会话空态：首条消息即 spawn（发往所选工作区），时间线让位
            this.emptyState()
          } else {
            // if 分支切换 = 销毁重建 List（见 rebuildAtTail）：重建首帧按
            // initialIndex 锚在最后一条，零滚动零动画；流式跟尾照旧走 scrollEdge
            //（仅跟尾位有效时跟随，跟随时尾部恒已构建，精确贴底）
            if (this.listEpoch % 2 === 0) {
              this.chatList()
            } else {
              this.chatList()
            }
          }
        }
        .width('100%')
        .layoutWeight(1)
        .opacity(this.conn.switching ? 0.45 : 1)
        .onClick(() => {
          // 点时间线空白 = 收起键盘；输入区随之回到两件套（有草稿则保持展开）
          if (this.inputActive && this.draft.trim() === '') {
            this.getUIContext().getFocusController().clearFocus();
          }
        })

        if (this.store.sysNote !== '') {
          this.sysNoteView()
        }
        if (this.store.pendingJumps.length > 0) {
          this.pendingJumpsView()
        }
        // 弹窗期间输入框整块让位（对照原型「弹窗期间输入框隐藏」）：未决请求
        // 挂着时新消息本就会排队等答完，答完输入框回归
        if (this.store.pendingPermissions.length > 0) {
          PermissionSheet({ store: this.store, bodyMax: this.sheetBodyMax() })
        } else {
          // 停止回复 chip：输入栏上方右侧悬空（页底背景），仅回复中占位
          if (this.canStop()) {
            this.stopChipRow()
          }
        }
        // 后台任务停靠区：停止 chip 之下、输入栏之上（后台任务跨权限应答存活，
        // 弹窗期间输入框让位但停靠区照常）；列表限高 = 根高 42%（保底 180）
        if (this.store.bgTasks.length > 0) {
          BgTaskDock({ store: this.store, panelMax: Math.max(this.rootHeight * 0.42, 180) })
        }
        if (this.store.pendingPermissions.length === 0) {
          this.inputBarView()
        }
      }
      .width('100%')
      .height('100%')

      // chip / 附件浮层（自绘小面板：遮罩 + 锚输入栏上方；toast/抽屉之下）
      if (this.store.modelPop) {
        this.modelPopView()
      }
      if (this.store.effortPop) {
        this.effortPopView()
      }
      if (this.store.plusPop) {
        this.plusPopView()
      }

      // toast 宿主（顶栏下方居中；toastModel 由抽屉/本页共享写入）
      if (this.toast.message !== '') {
        this.toastView()
      }

      // 抽屉（自遮罩 + 左滑面板 + 供应商/工作区半模态；关闭时零渲染）
      ChatDrawer()

      // 自动化四浮层（全屏页式：详情 / 表单 / 运行转录 / 执行手册；抽屉之上、
      // 灯箱之下——各屏自判 model 态，关闭时零渲染）
      AutomationDetail()
      AutomationEditor()
      AutomationRun()
      AutomationPlaybook()

      // 文件预览层（readChip 点击打开：全屏 md/文本渲染；自动化浮层之上、
      // 灯箱之下，返回键经 store.handlePopups 收）
      if (this.store.fvTitle !== '') {
        FileViewer({
          title: this.store.fvTitle,
          content: this.store.fvContent,
          kind: this.store.fvKind,
          dataUri: this.store.fvDataUri,
          bytes: this.store.fvBytes,
          errorText: this.store.fvError,
          onClose: () => {
            this.store.closeFilePreview();
          }
        })
      }

      // 图片灯箱（最顶层：全屏遮罩 + 大图 + 关闭；点任意处关闭）
      if (this.lbUri !== '') {
        this.lightboxView()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .onAreaChange((_o: Area, n: Area) => {
      const h: number = typeof n.height === 'number' ? n.height : 0;
      if (h > 0) {
        this.rootHeight = h;
      }
      const w: number = typeof n.width === 'number' ? n.width : 0;
      if (w > 0) {
        this.rootWidth = w;
      }
      const top: Length | undefined = n.globalPosition.y;
      if (typeof top === 'number') {
        this.rootTopGlobal = top;
      }
    })
  }
}
