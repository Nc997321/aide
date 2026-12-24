<script setup lang="ts">
import { ref, watch, nextTick, computed } from "vue";
import ReferencePickerDialog from "../ReferencePickerDialog.vue";
import ThemedSelect from "../ThemedSelect.vue";
import ChatSendButton from "../ChatSendButton.vue";
import ModelEffortPicker from "./ModelEffortPicker.vue";
import ComposerPlusMenu from "./ComposerPlusMenu.vue";
import type { PlusAction, PlusOpenTool } from "./composerPlus";
import { useAutoGrow } from "@/composables/useAutoGrow";
import ContextUsageRing from "./ContextUsageRing.vue";
import ContextUsagePanel from "./ContextUsagePanel.vue";
import AToast from "@/ui/AToast.vue";
import type { ProviderConfig } from "@/types";
import type {
  ContextUsage, MediaRef, ModelOption, PermissionModeOption, RateLimitInfo, ModelSwitchResult,
} from "@/types/chat";
import type { ImageAttachment, PendingJump, SendOptions } from "@/composables/useChatSession";
import { api } from "@/api";
import { resolvePastePayload } from "@/utils/paste";
import type { PasteResolution } from "@/utils/paste";
import { resolveFileMentions, formatMentionPath, normalizeMentionPath, attachedDirsFrom, isAbsoluteishPath, joinPath } from "@/utils/fileMentions";
import { useSessionAttachedWorkspaces } from "@/composables/useSessionAttachedWorkspaces";
import { nextPermissionMode } from "@/utils/permissionModeCycle";
import { peekFileClipboard, clearFileClipboard } from "@/composables/useFileClipboard";
import { useInlineMention } from "@/composables/useInlineMention";
import { useMentionInserter } from "@/composables/useMentionInserter";
import { useComposerInserter } from "@/composables/useComposerInserter";
import { useKbSelections } from "@/composables/useKbSelections";
import { useMentionSuggest, applyPick, type MentionSuggestion } from "@/composables/useMentionSuggest";
import { useWorkspaces } from "@/composables/useWorkspaces";
import { pathBasename, FOLDER_ICON_PATH } from "@/utils/fileIcons";
import FileTypeIcon from "@/components/FileTypeIcon.vue";
import { useQuickActions } from "@/composables/useQuickActions";
import { useSlashCommands, filterSlashCommands, type SlashCommandOption } from "@/composables/useSlashCommands";
import type { QuickAction } from "@/composables/useQuickActions";
import { useModal } from "@/composables/useModal";
import { useBtwSession } from "@/composables/useBtwSession";
import { useSessionIdentityView, writeSessionMeta } from "@/composables/sessionIdentity";
import { isPendingSession, isFinalizedSessionPair } from "@/composables/useChatSession";
import { blankDraftKey, useComposerDrafts, type ComposerMediaRef, type ComposerMention } from "@aide/sdk/composables/useComposerDrafts";
import { MAX_MEDIA_FRAME_BASE64_CHARS, MAX_MEDIA_REFS } from "@aide/sdk/utils/mediaRefs";
import { useToast } from "@/composables/useToast";
import { pushInputHistory, useInputHistory } from "@/composables/useInputHistory";
import { EFFORT_OPTIONS, normalizeEffortOption } from "@aide/sdk/utils/effort";
import { defaultEffortFor } from "./effortDefault";
import { inputPlaceholder } from "./inputPlaceholder";
import type { ChatMode } from "./modes";
import SceneBar from "./hero/SceneBar.vue";
import { composeScenePrompt, type Scene, type SceneExample } from "./hero/scenes";
import { memoryObservatoryApi } from "@aide/sdk/api";
import UsageTipText from "./UsageTipText.vue";
import type { UsageTip } from "./usageTips";
import { useUsageTips } from "@/composables/useUsageTips";

const props = defineProps<{
  sessionId: string | null;
  workspacePath?: string;
  isBusy: boolean;
  isHero: boolean;
  /** 日常 / 工程：档位默认值与 hero placeholder 按它分叉（见 modes.ts） */
  mode?: ChatMode;
  /** 模型下拉选项（ChatPanel 算好的 displayModels：第三方 provider 真实列表 / 系统默认 SDK 列表） */
  models: ModelOption[];
  currentModel?: string;
  /** 模型切换坐实回执（sidecar 运行时路径发出）——据此弹成功/失败瞬时提示 */
  modelSwitchResult?: ModelSwitchResult | null;
  /** sidecar 坐实的当前 effort（effort_changed 事件）；空串 = 还没学到 */
  currentEffort?: string;
  /** effort 切换失败回执（sidecar 驳回，选择器已被回滚拉回旧值）——据此弹失败提示 */
  effortSwitchError?: { message: string; seq: number } | null;
  permissionModes: PermissionModeOption[];
  currentPermissionMode?: string;
  contextUsage?: ContextUsage | null;
  /** 本会话收到的 SDK 斜杠命令清单；null = 会话还没开始 */
  slashCommands?: string[] | null;
  /** 账号级订阅额度/速率；null 时不显示 */
  rateLimit?: RateLimitInfo | null;
  /** 忙碌时排队、正在 sidecar 里等安全边界的消息（顺序即发出顺序）；jump_promoted 后清空 */
  pendingJumps?: PendingJump[];
  /** 图片 400 回滚后待放回输入框的文本（useChatSession 透传；空串 = 无待回填）。
   *  回填后 emit rollback-text-consumed 清空，避免重复回填。 */
  rollbackText?: string;
  /** 父层恒传（ChatPanel 的 props.focused），非可选 */
  focused: boolean;
  /** 会话所属 provider（effort 档位读取用；模型/身份已归 L2 身份层） */
  sessionProvider: ProviderConfig;
  /** 发送坐实信号：ChatPanel 门控通过/确认后递增，本组件据此清空输入（取消确认
   *  不递增，输入保留——与旧实现「取消时内容回退对话框」语义一致）。 */
  sendConfirmedNonce: number;
  /** 父层要求收起（有待确认弹窗）：unless-draft = 有草稿就不收；always = 照收。 */
  stow?: "off" | "unless-draft" | "always";
  /** ＋ 菜单的「新建子会话」：null / 缺省 = 本会话不能派（子会话 / 还没定名），不显示 */
  subsession?: { running: number; max: number } | null;
  /** 还没有会话时（空白标签 / 零标签欢迎态）草稿记在哪：PaneGroup 传标签 id（无标签用分屏组 id）。
   *  有会话时草稿记在会话 id 上（useComposerDrafts）。 */
  blankKey?: string;
}>();

const emit = defineEmits<{
  /** 发送请求（不清输入）：ChatPanel 跑发送前确认门控，通过/确认后 emit send +
   *  递增 sendConfirmedNonce，本组件据此清空输入。 */
  /** 发送请求（不清输入）：effectiveProvider/effectiveModel 并入 opts（ChatPanel
   *  的发送前确认门控据此判定是否弹确认形态），相邻 string 不再位置错位 */
  "send-request": [prompt: string, opts: SendOptions & { effectiveProvider: string; effectiveModel: string }];
  /** 「/btw 问题」：直接在 btw 侧栏问。只带问题正文——支线的模型/档位一律继承主会话 */
  "send-btw": [prompt: string];
  "set-model": [model: string];
  "set-effort": [effort: string];
  "set-permission-mode": [mode: string];
  /** 图片 400 回滚文本已回填进输入框（父组件据此清空 store.rollbackText） */
  "rollback-text-consumed": [];
  /** 排队条上点了 ×：撤回这条排队消息 */
  "withdraw-queued": [queueId: string];
  /** 生成中按 Esc：打断（同停止按钮；排队的和还没回复的那条退回输入框） */
  interrupt: [];
  /** hero 头展示的模型名（选中模型变化时上报，ChatPanel 的 hero 标题行用） */
  "hero-model-name": [name: string];
  /** 权限模式变化（用户切换/侧边同步/会话切换）——ChatPanel 的 PermissionDialog
   *  current-mode 展示用（「进入自动模式」按钮的显隐判定）。 */
  "permission-mode-changed": [mode: string];
  /** ＋ 菜单「新建子会话」：浮窗由 ChatPanel 开（与消息里选中「派给子会话」同一张） */
  "new-subsession": [];
  /** ＋ 菜单「打开」分组：终端 / 页面 / 文件树 / 变更 / Git / 应用声明的入口（由宿主按当前会话归属打开） */
  "open-tool": [kind: PlusOpenTool];
}>();

const rootEl = ref<HTMLElement | null>(null);
defineExpose({ rootEl, insertQuote, spawnDefaults });

/** 消息里选中「引用」：引用块接在已有内容后面（空一行），光标停在它下面等用户接着写。 */
function insertQuote(quote: string) {
  const head = inputText.value.replace(/\s+$/, "");
  inputText.value = head ? `${head}\n\n${quote}\n\n` : `${quote}\n\n`;
  nextTick(() => {
    const ta = textareaEl.value;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  });
}

/** 手动派子会话沿用父会话输入框此刻的选择（与发消息带的同一组值）。 */
function spawnDefaults(): { model?: string; effort?: string; permissionMode?: string } {
  return {
    model: selectedModel.value || undefined,
    effort: selectedEffort.value || undefined,
    permissionMode: selectedPermissionMode.value || undefined,
  };
}

// 收起态：弹窗在时空着的输入框是噪音，让位给弹窗。有草稿则留着（弹窗到达那一刻定夺，
// 之后删空也不半路消失），直到这条发出去；发送前确认（always）的「草稿」就是待确认的
// 那条，照收。v-show 而非 v-if——内容、芯片原样留着。
const keptForDraft = ref(false);
const hidden = computed(
  () => props.stow === "always" || (props.stow === "unless-draft" && !keptForDraft.value),
);
function hasDraft(): boolean {
  return !!inputText.value.trim() || pendingImages.value.length > 0
    || pendingMediaRefs.value.length > 0 || pendingMentions.value.length > 0 || kbChips.value.length > 0;
}
watch(() => props.stow, (stow, prev) => {
  if (stow === "unless-draft" && prev !== "unless-draft") keptForDraft.value = hasDraft();
  else if (stow !== "unless-draft") keptForDraft.value = false;
});
// 收起会让输入框丢焦点；回来时只在「收起前焦点就在这、期间没挪去别处」时还回去，
// 不从编辑器 / 终端手里抢。
let hadFocus = false;
watch(hidden, (h) => {
  if (h) {
    hadFocus = !!rootEl.value?.contains(document.activeElement);
    return;
  }
  if (!hadFocus) return;
  hadFocus = false;
  nextTick(() => {
    if (document.activeElement === document.body) textareaEl.value?.focus();
  });
});

const identity = useSessionIdentityView();
/** 使用小提示：用过某功能就让讲它的提示退役（markUsed 散在各功能入口），
 *  时机提示的出场逻辑见下方「时机提示」段。 */
const usageTips = useUsageTips();

const displayModels = computed<ModelOption[]>(() => identity.displayModels.value);
const displayPermissionModes = computed<PermissionModeOption[]>(() => props.permissionModes);

// ── 模型选择器 ──
// selectedModel 已归 L2 身份层（identity.effectiveModel，SSOT）。本组件只读它 + 手选走 setUserChoice。
const selectedModel = computed(() => identity.effectiveModel.value);

/** ThemedSelect 需要 {value,label}，把 {value,displayName} 映射过去 */
const modelSelectOptions = computed(() =>
  displayModels.value.map((m) => ({ value: m.value, label: m.displayName })),
);




watch(
  () => props.sessionId,
  async (sid, prevSid) => {
    // 定名搬迁（tempId→realId）：绑定由 finalizeSession.migrateBinding 迁移，这里 currentSid 跟到 realId。
    if (isFinalizedSessionPair(prevSid, sid)) {
      // 定名搬迁：sid 是 realId（非空），isFinalizedSessionPair 不保证 TS 收窄，显式判。
      if (sid) identity.adoptSid(sid);
      return;
    }
    // 无会话 / 新建（pending）会话：清 currentSid——displayModels 走空白面板分支
    // （activeProvider 列表），首次发送 lastIdentity=null 不弹确认。不 resolve
    // （pending 还没身份可恢复）。
    if (!sid || isPendingSession(sid)) {
      identity.clearCurrent();
      return;
    }
    // 读回期间又切走 → focusSession 的 seq 守卫返回 false（本面板已切到别的会话，
    // 结果不该落到这个 sid 上）；切回来时会再走一遍。
    await identity.focusSession(sid);
  },
  { immediate: true },
);
// 模型下拉的 provider 切换重置已归 L2（identity 内部按 provider 归属重算 displayModels/effectiveModel）。

function handleModelChange(value: string) {
  // 用户手选 → L2 草稿（不落盘；落盘由 model_committed/models_available 的进程坐实事件驱动，见 2026-09-01 设计稿）。
  identity.setUserChoice(value);
  emit("set-model", value);
}

// 模型切换回执 → 瞬时提示：sidecar 运行时坐实（成功 = CLI 已接受；失败 = 被
// 驳回，下拉已被回滚广播拉回旧值）；未启动会话走本地 deferred 回执（无活
// sidecar，选择随下一条消息 initialModel 生效）。此前切换成败在 UI 上完全
// 无法区分。watch seq 而不是整个对象引用：连续两次切同一个模型也要照样弹。
const { toastState, showToast } = useToast();
watch(
  () => props.modelSwitchResult?.seq,
  (seq) => {
    const r = props.modelSwitchResult;
    if (!seq || !r) return;
    // 过期回执不弹：切 tab 离开时 watcher 会随 prop 切换重新触发（seq 从
    // undefined 变回 N），没有这道新鲜度判断，几分钟前切别的会话时的旧提示
    // 会在回到这个 tab 时再弹一遍。
    if (Date.now() - r.at > 5000) return;
    if (r.deferred) {
      showToast(`已选定 ${r.display}，将在发送后生效`, "info");
    } else {
      showToast(
        r.ok ? `模型已切换为 ${r.display}` : `模型切换失败：${r.error ?? "未知原因"}`,
        r.ok ? "success" : "danger",
        r.ok ? undefined : 4200, // 失败原因要读完，留久一点
      );
    }
  },
);

// ── Effort 选择器 ──
// 会话级思考深度：四档制（快速/均衡/进阶/极致，@aide/sdk/utils/effort）。默认解析顺序：
// 会话记忆（sessionEffort 元数据）→ **日常会话的快速** → provider 配置的 effortLevel
// → "high"（见 effortDefault.ts）。切换经
// set-effort 走 sidecar applyFlagSettings 即时生效（SDK 官方中途通道，不重启进程、
// 实测不碰 prompt 缓存）；进程没起时选择随下一条消息的 initialEffort（env 通道）带上。
// sidecar 坐实/回滚由 props.currentEffort 同步。档位只管思考深度，思考恒开、切档不重启
// 会话（2026-10-20：快速档原先连带关思考，而思考只能在建 query 时设定，切快速就得原地
// 重启会话——两样都去掉了）。
const selectedEffort = ref("high");

/** ThemedSelect 的 options 收 mutable 数组；SDK 的 EFFORT_OPTIONS 是 as const
 *  只读常量表（PWA 侧依赖其字面量类型收窄 EffortValue），浅拷贝适配。 */
const effortSelectOptions = [...EFFORT_OPTIONS];
/** 用户在当前会话视图里手动改过 = true——异步恢复/provider 就绪回调不得覆盖。 */
let effortTouchedByUser = false;
/** 上次用户手动切 effort 的时刻——坐实 toast 的新鲜度守卫（仿模型回执的 5s 窗口）。 */
let lastEffortUserActionAt = 0;
/** 已弹过坐实 toast 的档位——同值重复坐实（重连回放开）不重复弹。会话切换时重置。 */
let lastEffortToastValue = "";

/** provider 配置的默认档位（设置面板的 effortLevel 是 LOW/MAX 风格大写）；
 *  没配或非法值 → "high"（用户决定：选择器没有"默认"档，默认就落 high）。
 *  历史 medium/xhigh 值经 normalizeEffortOption 迁移到 进阶/极致。 */
function providerDefaultEffort(): string {
  return normalizeEffortOption(props.sessionProvider.effortLevel);
}

/** 本 tab 的默认档位：记住的 > 日常快速 > provider 默认（见 effortDefault.ts）。 */
function fallbackEffort(): string {
  return defaultEffortFor({
    remembered: null,
    daily: props.mode === "daily",
    providerDefault: providerDefaultEffort(),
  });
}

function handleEffortChange(value: string) {
  if (value === "low") usageTips.markUsed("effort-low");
  effortTouchedByUser = true;
  lastEffortUserActionAt = Date.now();
  selectedEffort.value = value;
  // 会话还没开始时 setEffort 是无会话可发的空操作，安全；真正生效靠
  // handleSend 把 selectedEffort 带进第一条消息的 initialEffort。
  emit("set-effort", value);
  // 会话未起：不会有 effort_changed 坐实事件，立即给 deferred 提示（同模型 deferred 文案）。
  if (!props.sessionId) {
    const label = EFFORT_OPTIONS.find((o) => o.value === value)?.label ?? value;
    showToast(`已选定 ${label}，将在发送后生效`, "info");
  }
}

// sidecar 坐实/回滚同步：失败时选择器被拉回旧值（error toast 由下方 watcher 弹）。
// 成功坐实 → toast（镜像模型回执范式）：坐实值 == 用户选定值才弹——失败回滚带
// 的是旧值 ≠ 选定值，天然不弹（失败提示走 effortSwitchError）。比较必须在回滚
// 同步赋值之前。守卫：用户在本视图手动改过（挡初始同步/恢复）+ 5s 新鲜度窗口
// （挡切 tab 回来的旧回执重弹）+ 同值去重。API 回报的历史档位（medium/xhigh）
// 先归一（max 静默降级 xhigh 时选择器仍显示 极致，不落未知档位）。
watch(() => props.currentEffort, (v) => {
  if (!v) return;
  const nv = normalizeEffortOption(v);
  if (
    nv === selectedEffort.value &&
    effortTouchedByUser &&
    Date.now() - lastEffortUserActionAt <= 5000 &&
    nv !== lastEffortToastValue
  ) {
    lastEffortToastValue = nv;
    const label = EFFORT_OPTIONS.find((o) => o.value === nv)?.label ?? nv;
    showToast(
      `effort 已切换为 ${label}`,
      "success",
    );
  }
  if (nv !== selectedEffort.value) selectedEffort.value = nv;
});

// effort 切换失败 → 瞬时提示（同 modelSwitchResult 的新鲜度守卫语义）。
watch(
  () => props.effortSwitchError?.seq,
  (seq) => {
    if (!seq || !props.effortSwitchError) return;
    showToast(`effort 切换失败：${props.effortSwitchError.message}`, "danger", 4200);
  },
);

// ---- 上下文用量弹层（环形指示的落点与开关，见 ContextUsageRing/Panel）----
// 声明必须在下方 immediate session watch 之前——回调引用 usagePanelOpen，
// 声明滞后会 TDZ（Cannot access before initialization，ChatPanel.test 实锤）。
const usageRingRef = ref<InstanceType<typeof ContextUsageRing> | null>(null);
const usagePanelOpen = ref(false);
const usageRingEl = computed<HTMLElement | null>(
  () => (usageRingRef.value?.$el as HTMLElement | undefined) ?? null,
);

// 会话切换：恢复这个会话记住的 effort（没有则落 provider 默认/high）。
// pending 会话不恢复不重置——选择是用户刚做的/随 initialEffort 走的。
// tempId→realId 定名搬迁同理：同一场会话换名，选择不洗（此前定名时落进下面
// 的 providerDefault 重置，首轮发送后 effort 被洗回默认——首轮 bug 的修复）。
watch(
  () => props.sessionId,
  async (sid, prevSid) => {
    // 用量弹层随会话销毁：面板锚的是旧会话的环形，切走后留在原地只是噪音。
    // 定名搬迁（tempId→realId，同一场会话）不拆面板。
    if (!isFinalizedSessionPair(prevSid, sid)) usagePanelOpen.value = false;
    // 定名搬迁（首轮发送后 SDK 确认真实 id）：不重置不恢复；用户开工前显式
    // 选过的档位随定名持久化进会话元数据（对齐 setEffort 契约，重开会话恢复）。
    if (isFinalizedSessionPair(prevSid, sid)) {
      if (effortTouchedByUser && sid) {
        void writeSessionMeta(sid, { effort: { op: "set", value: selectedEffort.value } }).catch(() => {});
      }
      return;
    }
    if (!sid) {
      effortTouchedByUser = false;
      lastEffortToastValue = "";
      selectedEffort.value = fallbackEffort();
      return;
    }
    // pending 临时会话（首轮已发送、等 SDK 定名）：不恢复不重置；touched 保留
    // 到上面的定名分支，用它决定是否把选择持久化。
    if (isPendingSession(sid)) return;
    effortTouchedByUser = false;
    lastEffortToastValue = "";
    // 先按存活会话坐实的 currentEffort 落值，不带上个会话的 selectedEffort（跨会话串）；
    // currentEffort 无效（停止会话/还没学到）时退默认。再异步恢复 remembered
    // （用户持久化选择优先）——pre-send 选档（pending 时未持久化）靠 currentEffort 兜。
    const ce = props.currentEffort;
    selectedEffort.value = ce ? normalizeEffortOption(ce) : fallbackEffort();
    const remembered = await api.sessionEffort(sid).catch(() => null);
    // 读回期间切走了别的会话，或用户已经手动改过 → 放弃恢复
    if (props.sessionId !== sid || effortTouchedByUser) return;
    // 优先用记忆；**没有记忆就保留上面按 currentEffort 落的值**（pre-send 选档靠它兜），
    // 两者都没有才退默认 —— 顺序：记忆 > 坐实值 > 日常快速 > provider 默认。
    selectedEffort.value = defaultEffortFor({
      remembered: remembered ?? (ce ? normalizeEffortOption(ce) : null),
      daily: props.mode === "daily",
      providerDefault: providerDefaultEffort(),
    });
  },
  { immediate: true },
);

// provider 就绪/切换：只兜底没被用户动过、且不在存活会话里的选择
// （存活会话的 sessionProvider 锁在 spawn 时的 provider，id 不会变，天然跳过）。
watch(() => props.sessionProvider.id, () => {
  if (effortTouchedByUser) return;
  if (props.sessionId && !isPendingSession(props.sessionId)) return;
  selectedEffort.value = fallbackEffort();
});

// 模式切换（日常 ⇄ 工程）→ 按其默认值重算档位：日常「快速」、工程 provider 默认。
// 只在**还没开始会话**时接管（零 tab 欢迎态 / 归属已定但没发过消息的空 tab）——
// 此时模式就是用户刚表达的意图，档位默认值必须跟着它走；用户在 hero 上手选过的
// 档位也让位：一句话都还没发出去，重选一次远比让日常会话按 hero 上的旧选择跑一轮
// 贵推理便宜。已有会话（含 pending）一律不碰：它们的 mode 由 tab 归属推导出来，
// 只是同一次切换的副产品，档位归 sessionId watcher（重置/恢复记忆）。
watch(() => props.mode, () => {
  if (props.sessionId) return;
  effortTouchedByUser = false;
  lastEffortToastValue = "";
  selectedEffort.value = fallbackEffort();
});

// ── 权限模式（plan / auto / manual）——和模型下拉同一套模式：
// 会话没起进程时用静态兜底清单，用户的选择随每条消息的 permission_mode 带走；
// 进程活着时切换走运行时命令，显示状态靠 sidecar 回发的事件坐实。
const selectedPermissionMode = ref("");

function applyDefaultPermissionMode(modes: PermissionModeOption[]) {
  if (selectedPermissionMode.value || !modes.length) return;
  selectedPermissionMode.value = modes[0].value; // 清单首项即 provider 默认模式
}

watch(() => props.currentPermissionMode, (v) => { if (v) selectedPermissionMode.value = v; });
watch(displayPermissionModes, applyDefaultPermissionMode, { immediate: true });
watch(
  () => props.sessionId,
  (sid, prevSid) => {
    // 定名搬迁：不重置（保留用户 pre-send 选的模式，首条消息 permissionMode 带对）。
    if (isFinalizedSessionPair(prevSid, sid)) return;
    if (!sid) {
      selectedPermissionMode.value = "";
      applyDefaultPermissionMode(displayPermissionModes.value);
      return;
    }
    // pending 会话：保留用户刚选的（无 sidecar 权威源可同步）。
    if (isPendingSession(sid)) return;
    // 每次切换都重置（不带上个会话的模式——跨会话串），再从 sidecar 坐实值或默认落值。
    // currentPermissionMode 同值时 currentPermissionMode watcher 不触发，故此处必须主动落。
    selectedPermissionMode.value = "";
    if (props.currentPermissionMode) selectedPermissionMode.value = props.currentPermissionMode;
    else applyDefaultPermissionMode(displayPermissionModes.value);
  },
  { immediate: true },
);

function handlePermissionModeChange(value: string) {
  selectedPermissionMode.value = value;
  emit("set-permission-mode", value);
  // 用户主动切换（下拉/Shift+Tab）→ 瞬时提示；sidecar 广播同步走
  // currentPermissionMode watcher 不经过这里，不会误弹。
  const label = permissionModeSelectOptions.value.find((o) => o.value === value)?.label ?? value;
  showToast(`权限模式：${label}`, "info");
}

// 权限模式变化上报（ChatPanel 的 PermissionDialog current-mode 展示用）。
watch(selectedPermissionMode, (v) => emit("permission-mode-changed", v), { immediate: true });

/** ThemedSelect 需要 {value,label} */
const permissionModeSelectOptions = computed(() =>
  displayPermissionModes.value.map((m) => ({ value: m.value, label: m.displayName })),
);

// 订阅额度展示：工具条上只留**一个**徽标——最吃紧的那个窗口（状态点 + 名字 + 已用%），
// 其余窗口与重置时间进悬浮提示，明细环在用量弹层里。每个窗口各占一条进度条时，
// 两个窗口就吃掉工具条近三分之一宽度，窄栏下把发送按钮挤变形（2026-10-12）。
// 按已用比例降序（最吃紧的排前面），空则不显示。
const rateLimitWindows = computed(() => {
  const wins = props.rateLimit?.windows ?? [];
  return [...wins]
    .sort((a, b) => b.utilization - a.utilization)
    .map((w) => {
      const pct = Math.round(w.utilization);
      const status = pct >= 100 ? "exceeded" : pct >= 80 ? "warning" : "ok";
      const resetText = formatResetTime(w.resetsAt);
      const parts = [`${w.label} 额度已用 ${pct}%`];
      if (resetText) parts.push(`${resetText}重置`);
      if (status === "exceeded") parts.push("已达上限");
      return { key: w.key, label: w.label, pct, status, title: parts.join(" · ") };
    });
});
const quotaBadge = computed(() => {
  const [top] = rateLimitWindows.value;
  if (!top) return null;
  return { ...top, title: rateLimitWindows.value.map((w) => w.title).join("\n") };
});

/** resetsAt 可能是秒或毫秒的 unix 时间戳——启发式归一到毫秒后折成"还剩 Xh/Xm"。 */
function formatResetTime(resetsAt: number | null): string | null {
  if (typeof resetsAt !== "number" || resetsAt <= 0) return null;
  const ms = resetsAt < 1e12 ? resetsAt * 1000 : resetsAt; // < 1e12 视作秒
  const diff = ms - Date.now();
  if (diff <= 0) return null;
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `约 ${mins} 分钟后`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `约 ${hours} 小时后`;
  return `约 ${Math.round(hours / 24)} 天后`;
}

// ── 欢迎页场景（见 hero/scenes.ts）──
// 只在欢迎态生效：场景定的是「这次对话做什么」，随首条消息发出后就在上下文里了，
// 之后的消息不再重复带。
const pickedScene = ref<Scene | null>(null);
const activeScene = computed(() => (props.isHero && props.mode !== "chat" ? pickedScene.value : null));

function fillSceneExample(ex: SceneExample) {
  inputText.value = ex.prompt;
  nextTick(() => {
    const el = textareaEl.value;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}

/** placeholder 按优先级线性化（原为三层嵌套三元；加模式分叉会变四层）。 */
const placeholder = computed(() =>
  (props.mode === "chat" ? "聊点什么…" : undefined) ??
  activeScene.value?.placeholder ??
  inputPlaceholder({
    busy: props.isBusy,
    hero: props.isHero,
    daily: props.mode === "daily",
  }),
);
// ── btw 侧边对话入口 ──
// btw 是会话右侧独立的一栏（BtwPanel，自带输入框），主输入框只管主对话、不再有「btw 模式」。
// /btw、分裂按钮菜单 = 打开侧栏并把光标放过去；「/btw 问题」= 直接在侧栏里问。
// 支线没有自己的模型/档位（官方 side_question 只收 question/history），侧栏里也就没有选择器。
const btw = useBtwSession();
const btwPanelOpen = computed(() => btw.threadFor(props.sessionId).open);
function toggleBtwPanel() {
  if (!props.sessionId) return;
  if (btwPanelOpen.value) {
    btw.closePanel(props.sessionId);
    return;
  }
  btw.openPanel(props.sessionId, { focusInput: true });
  usageTips.markUsed("btw");
}

// ── 输入状态 ──
// 草稿（文字 / 图片 / 引用芯片）按会话自持，不挂在组件上：一个分屏组共用这一个输入框，
// 挂组件上会让文字串到别的会话、图片芯片切走就丢（2026-10-19）。见 useComposerDrafts。
const composerDrafts = useComposerDrafts();
const draftKey = computed(() => props.sessionId ?? blankDraftKey(props.blankKey ?? "default"));
// 空白标签发出首条消息拿到临时会话号：同一个标签上的草稿跟过去（下一条已经开始写了也不丢）。
// 只认「同一个标签」——从空白标签切到别的 pending 会话不是这回事。sync：抢在下面建空草稿之前。
watch(
  () => [props.sessionId, props.blankKey] as const,
  ([sid, blank], [prevSid, prevBlank]) => {
    if (!prevSid && sid && blank === prevBlank && isPendingSession(sid)) {
      composerDrafts.migrateDraft(blankDraftKey(blank ?? "default"), sid);
    }
  },
  { flush: "sync" },
);
const draft = computed(() => composerDrafts.draftOf(draftKey.value));
const inputText = computed({
  get: () => draft.value.text,
  set: (v: string) => { draft.value.text = v; },
});
// "/" 下拉的全部候选（命令注册表 + 本地技能 + 本会话的 SDK 清单）；skillList 留给
// 发送路径内联 SKILL.md。
const { options: slashOptions, localSkills: skillList } = useSlashCommands(
  () => props.workspacePath,
  () => props.slashCommands ?? null,
);
const slashDropdownVisible = ref(false);
const slashFilter = ref("");
const slashSelectedIndex = ref(0);

// 图片 400 回滚：sidecar 移除带图消息后把文本放回输入框，用户手动重发。
// 回填后 emit rollback-text-consumed 让父组件清空 store.rollbackText（否则
// 同值不会再次触发 watch，且切会话后旧文本会误回填到新会话输入框）。
watch(
  () => props.rollbackText,
  (text) => {
    if (!text) return;
    // 撤回的文字放在已有草稿前面（它本来就排在草稿之前发出），不覆盖用户正在打的字
    const cur = inputText.value;
    inputText.value = cur.trim() ? `${text}\n\n${cur}` : text;
    emit("rollback-text-consumed");
  },
);

const filteredSkills = computed(() =>
  slashDropdownVisible.value ? filterSlashCommands(slashOptions.value, slashFilter.value) : [],
);
const pendingImages = computed({
  get: () => draft.value.images,
  set: (v: Array<ImageAttachment & { previewUrl: string }>) => { draft.value.images = v; },
});
const pendingMediaRefs = computed({
  get: () => draft.value.mediaRefs,
  set: (v: ComposerMediaRef[]) => { draft.value.mediaRefs = v; },
});
const textareaEl = ref<HTMLTextAreaElement>();
// 空时一行，逐行撑高到上限（12 行 / 会话面板高度 40%）后内滚，发送清空后回落
useAutoGrow(textareaEl, inputText);

// 键盘上下移动时把选中行带进可视区（清单长过下拉框高度）
const slashDropdownEl = ref<HTMLElement>();
watch(slashSelectedIndex, async () => {
  await nextTick();
  // jsdom 没有 scrollIntoView
  slashDropdownEl.value?.querySelector(".skill-item--active")?.scrollIntoView?.({ block: "nearest" });
});

watch(inputText, (val) => {
  if (props.mode === "chat") { slashDropdownVisible.value = false; return; }
  const match = val.match(/^\/(\S*)$/); // / 开头且无空格
  if (match) {
    slashFilter.value = match[1];
    slashDropdownVisible.value = true;
    slashSelectedIndex.value = 0;
    return;
  }
  slashDropdownVisible.value = false;
  // "/btw "（命令名 + 空格）= 点分裂按钮菜单的「顺便问一下」：立即清空并打开 btw 侧栏、
  // 光标落进侧栏输入框，不用等 Enter（"/btw 问题" 的 Enter 直发仍在 handleSend）。
  // prompt 类命令（/compact /clear）由 Enter 执行。
  const cmd = val.match(/^\/(\S+)\s$/)?.[1];
  const action = cmd ? quickActions.find((a) => a.command === cmd) : undefined;
  if (action?.kind === "btw") {
    inputText.value = "";
    if (!btwPanelOpen.value) toggleBtwPanel();
    else if (props.sessionId) btw.openPanel(props.sessionId, { focusInput: true });
  }
});

// 切换会话：草稿各归各的（见上面 useComposerDrafts），这里只收欢迎态的场景选择。
// （滚动/窗口复位 + 切入收紧与落位由 useChatScroll 自己 watch sessionId 处理）
//
// 注意:切会话绝不清理 btw 支线——线程按主会话记(useBtwSession),切走侧栏随之隐藏、
// 切回重现,在途的问答照跑,答复经 onDone 回插主会话 store(模块级,切换不丢)。
// 线程只在关 tab / 删会话时清(clearBtwHistory)。
watch(() => props.sessionId, () => {
  pickedScene.value = null;
});

function selectSkill(skill: SlashCommandOption | undefined) {
  if (!skill) return;
  usageTips.markUsed("slash");
  inputText.value = "/" + skill.name + " ";
  slashDropdownVisible.value = false;
  nextTick(() => textareaEl.value?.focus());
}

// 文件树右键「添加到对话」：所有分屏组的 ChatPanel 都会看到同一个 pending，
// 但只有聚焦组激活 tab（= 选中的会话，props.focused）消费——多工作区会话
// 并存时引用芯片只进选中的那个输入框，与其它会话无关。
const mentionInserter = useMentionInserter();
/** 输入框上方的文件引用芯片（同一文件的同一区间只留一份；整文件与区间引用互不覆盖）；
 *  发送时展开成 `@path` / `@path:12-48` 前缀拼进 prompt。 */
const pendingMentions = computed({
  get: () => draft.value.mentions,
  set: (v: ComposerMention[]) => { draft.value.mentions = v; },
});
/** 芯片去重键：路径 + 区间（同一文件可以既整引又引其中一段）。 */
function mentionKey(path: string, range?: { start: number; end: number }): string {
  return formatMentionPath(path, range);
}
watch(
  () => mentionInserter.pending.value?.nonce,
  () => {
    if (!props.focused) return;
    const m = mentionInserter.consumeMention();
    if (!m) return;
    usageTips.markUsed(m.range ? "range-mention" : "file-mention");
    if (!pendingMentions.value.some((x) => mentionKey(x.path, x.range) === mentionKey(m.path, m.range))) {
      pendingMentions.value.push({ path: m.path, isDir: m.isDir, range: m.range });
    }
    nextTick(() => textareaEl.value?.focus());
  },
);

// 侧栏应用的 `aide.composer.fill`：同一条规则——只有选中会话的输入框认领。接在已有内容后面
// （另起一行），不覆盖用户正在写的；只填不发。
const composerInserter = useComposerInserter();
watch(
  () => composerInserter.pending.value?.nonce,
  () => {
    if (!props.focused) return;
    const req = composerInserter.consumeText();
    if (!req) return;
    inputText.value = inputText.value.trim() ? `${inputText.value.replace(/\s+$/, "")}\n${req.text}` : req.text;
    nextTick(() => textareaEl.value?.focus());
  },
);

// ── 知识库圈选（在文档里圈出来的一处 + 意见）──────────────────────────────────
// 圈选的草稿在 useKbSelections（模块级）。文档里的卡片自己发（一篇文档一个会话，见
// useKbCardSession）；没发出的「待发送」在这里以芯片出现，也能从这里发。
// 只有聚焦（选中会话）的输入框认领它们——与文件引用芯片同一条规则。
const kbSel = useKbSelections();
const kbChips = computed(() => (props.focused ? kbSel.all.value.filter((r) => r.status === "pending") : []));
/** 本次发送带走的圈选 id；发送坐实（sendConfirmedNonce）时把它们标成「已发出」。 */
let sentKbIds: string[] = [];
interface DraftSendSnapshot {
  key: string;
  text: string;
  images: Array<ImageAttachment & { previewUrl: string }>;
  mentions: ComposerMention[];
  mediaRefs: ComposerMediaRef[];
}
let sendSnapshot: DraftSendSnapshot | null = null;
function snapshotDraft(overrides: Partial<DraftSendSnapshot> = {}): DraftSendSnapshot {
  return {
    key: draftKey.value,
    text: inputText.value,
    images: pendingImages.value.slice(),
    mentions: pendingMentions.value.slice(),
    mediaRefs: pendingMediaRefs.value.slice(),
    ...overrides,
  };
}
function removeSnapshotItems<T>(current: T[], sent: T[]): T[] {
  const consumed = new Set(sent);
  return current.filter((item) => !consumed.has(item));
}
function kbChipLabel(r: { ref: { title: string; lineStart: number; lineEnd: number } }): string {
  const lines = r.ref.lineStart === r.ref.lineEnd ? `第 ${r.ref.lineStart} 行` : `第 ${r.ref.lineStart}–${r.ref.lineEnd} 行`;
  return `${r.ref.title || "未命名文档"} · ${lines}`;
}
// 输入框 `@path `→mention 芯片转换层（现在只服务**手打 @** 这一种来源；
// 粘贴/拖入的结构化通道见 applyPasteResolution，不经过文本扫描）。
const { onInput: handleMentionInput, scan: scanMentions } = useInlineMention({
  inputText,
  textareaEl,
  workspacePath: () => props.workspacePath ?? "",
  addMention: addMentionChip,
});

/** 芯片入列（去重键 = 路径 + 区间）。唯一入口：手打扫描、粘贴/拖入、文件树
 *  「添加到对话」都汇到这里。 */
function addMentionChip(path: string, isDir: boolean, range?: { start: number; end: number }) {
  if (!pendingMentions.value.some((m) => mentionKey(m.path, m.range) === mentionKey(path, range))) {
    pendingMentions.value.push({ path, isDir, range });
  }
}

const mentionName = pathBasename;
const folderIconPath = FOLDER_ICON_PATH;
function mediaSelectionLabel(ref: MediaRef): string {
  const selection = ref.selection;
  const start = selection.kind === "point" ? selection.atMs : selection.startMs;
  const end = selection.kind === "range" ? selection.endMs : null;
  return end === null ? `${(start / 1000).toFixed(3)}s` : `${(start / 1000).toFixed(3)}–${(end / 1000).toFixed(3)}s`;
}

// ── `@` 补全下拉（与 `/` 菜单并列的第二套补全）──────────────────────────────
// 取数/排序/缓存/竞态全在 useMentionSuggest 里；这里只管两件事：事件 → 刷新、
// 候选/选择器保留精确路径写入草稿；手输/粘贴仍由 useInlineMention 解析。
// 两套补全互斥：`/` 看整串文本（须以 / 开头且无空格），`@` 看光标锚定的 token。
const mentionMode = ref<"project" | "files">("project");
const {
  token: suggestToken,
  items: suggestItems,
  active: suggestActive,
  refresh: refreshMentions,
  hide: hideSuggest,
  move: moveSuggest,
  current: currentSuggest,
} = useMentionSuggest({
  workspacePath: () => props.workspacePath ?? "",
  // 其它已注册工作区（跨项目开发的主力用法）：候选里排在前面，选中即 @目录 授权
  projects: () => useWorkspaces().workspaces.value,
  mode: () => mentionMode.value,
});
const suggestVisible = computed(() => suggestToken.value !== null && !slashDropdownVisible.value);
function selectMentionMode(mode: "project" | "files") {
  mentionMode.value = mode;
  lastSuggestSig = "";
  refreshSuggest();
  nextTick(() => textareaEl.value?.focus());
}
const referencePickerOpen = ref(false);
let referenceToken: { at: number; query: string } | null = null;
let referenceDraftKey = "";
function openReferencePicker() {
  referenceToken = suggestToken.value ? { ...suggestToken.value } : null;
  referenceDraftKey = draftKey.value;
  hideSuggest();
  referencePickerOpen.value = true;
}
function addPickedReference(path: string, isDir: boolean) {
  if (draftKey.value !== referenceDraftKey) return;
  const existing = pendingMentions.value.find((m) => m.path === path && !m.range);
  if (!existing) pendingMentions.value.push({ path, isDir });
  const tok = referenceToken;
  if (tok && inputText.value.slice(tok.at, tok.at + tok.query.length + 1) === `@${tok.query}`) {
    inputText.value = inputText.value.slice(0, tok.at) + inputText.value.slice(tok.at + tok.query.length + 1);
  }
  referenceToken = null;
  nextTick(() => textareaEl.value?.focus());
}
watch(draftKey, () => { referencePickerOpen.value = false; });
const mentionDropdownEl = ref<HTMLElement | null>(null);
watch([suggestActive, suggestVisible], async () => {
  await nextTick();
  mentionDropdownEl.value?.querySelector(".skill-item--active")?.scrollIntoView?.({ block: "nearest" });
});

/** 上一次已算过的「光标 + 文本」指纹：input/keyup/click 会为同一次编辑都到这儿，
 *  去重后既省一次 IPC，也保证方向键选行（keyup 会跟一发）不会把高亮打回首行。 */
let lastSuggestSig = "";

/** 按当前文本 + 光标重算候选（@ 比 / 多一维：selectionStart）。 */
function refreshSuggest() {
  const ta = textareaEl.value;
  if (!ta) return;
  const caret = ta.selectionStart ?? ta.value.length;
  const sig = `${caret}|${ta.value}`;
  if (sig === lastSuggestSig) return;
  lastSuggestSig = sig;
  void refreshMentions(ta.value, caret);
}

/** textarea 的 input：先走既有的 `@path `→芯片转换层，再刷新补全菜单。
 *  IME 组合期不弹菜单（与转换层同一判据，避免打断中文输入）。 */
function handleInput(e: InputEvent) {
  inputHistory.reset();
  handleMentionInput(e);
  if (e.isComposing) return;
  refreshSuggest();
}

/** 光标动了就重算：@ 是光标锚定的，←/→/Home/End 都可能让菜单该关或该换层。 */
function onSuggestCaretKey(e: KeyboardEvent) {
  if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") refreshSuggest();
}

/** 选中一项：改写文本 → 下钻留在菜单里换层；引用则交回转换层转芯片。 */
function pickSuggest(action: "commit" | "drill") {
  const ta = textareaEl.value;
  const item = currentSuggest();
  const tok = suggestToken.value;
  if (!ta || !item || !tok) return;
  // 防御：token 必须还在原处（菜单开着时文本若已变，先重新同步再让用户选）
  if (ta.value.slice(tok.at, tok.at + 1 + tok.query.length) !== `@${tok.query}`) return refreshSuggest();

  if (action === "commit") {
    // 候选已经携带精确路径和类型，直接写入草稿；不要按空格重解析文件名。
    const path = isAbsoluteishPath(item.rel) ? item.rel : joinPath(props.workspacePath ?? "", item.rel);
    const existing = pendingMentions.value.find((m) => m.path === path && !m.range);
    if (existing && item.origin === "project") existing.collaboration = true;
    else if (!existing) pendingMentions.value.push({ path, isDir: item.isDir, ...(item.origin === "project" ? { collaboration: true } : {}) });
    inputText.value = ta.value.slice(0, tok.at) + ta.value.slice(tok.at + 1 + tok.query.length);
    hideSuggest();
    nextTick(() => { ta.focus(); ta.setSelectionRange(tok.at, tok.at); });
    return;
  }
  if (action === "drill") mentionMode.value = "files";
  const { text, caret } = applyPick(ta.value, tok, item, action);
  inputText.value = text;
  nextTick(() => {
    ta.setSelectionRange(caret, caret);
    refreshSuggest();
  });
}

/** 点某一行：先把它设为高亮，再按同一套动作走（点「进入」用 drill）。 */
function pickSuggestAt(index: number, action: "commit" | "drill") {
  suggestActive.value = index;
  pickSuggest(action);
}

/** 行尾目录提示：项目行给**父目录**（同名项目靠它区分）、文件行给所在目录；
 *  本层目录行不给——你在哪一层是输入框里明摆着的，重复显示只是噪音。 */
function suggestDirHint(item: MentionSuggestion): string {
  return item.origin === "project" || !item.isDir ? item.dir : "";
}

/** Enter：@ 菜单开着时选中、不发消息（与 / 菜单同款「先吃掉按键」语义）。 */
function onEnterKey() {
  if (suggestVisible.value && currentSuggest()) return pickSuggest("commit");
  if (slashDropdownVisible.value && filteredSkills.value.length) {
    return selectSkill(filteredSkills.value[slashSelectedIndex.value]);
  }
  return handleSend();
}

/** Esc：有补全菜单先关菜单（文本保留）；否则生成中就打断，与 Claude Code CLI 的 Esc 一致——
 *  排队的消息、以及模型还没回复的那条，退回输入框。输入法组字时的 Esc 归输入法。 */
function onEscapeKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (suggestVisible.value || slashDropdownVisible.value) {
    hideSuggest();
    slashDropdownVisible.value = false;
    return;
  }
  if (props.isBusy) {
    e.preventDefault();
    emit("interrupt");
  }
}

/** → 只在「@ 菜单开着且高亮的是目录」时接管：进该目录继续列子项。 */
function onArrowRight(e: KeyboardEvent) {
  if (!suggestVisible.value || !currentSuggest()?.isDir) return;
  e.preventDefault();
  pickSuggest("drill");
}

// ── 附加目录（@目录 授权）的粘性状态 ────────────────────────────────────────
// 只读镜像：真相在 sidecar worker 的账本里，这里只认 `workspace_attached` 事件
// （全量、幂等）。发送时把已知全量一起报上去（D9），重连自愈靠它。
const attachStore = useSessionAttachedWorkspaces();
const collaborationRoots = computed(() => props.sessionId ? attachStore.collaborationOf(props.sessionId) : []);
const attachedDirs = computed(() => (props.sessionId ? attachStore.attachedOf(props.sessionId) : []));
/** 被 Rust 判掉（无效路径）的目录——回声，不参与授权。 */
const rejectedDirs = computed(() => (props.sessionId ? attachStore.rejectedOf(props.sessionId) : []));
/** 活体扩根失败的原文（有值 = 本轮没扩成功，下条消息/新会话会再落）。 */
const attachError = computed(() => (props.sessionId ? attachStore.errorOf(props.sessionId) : undefined));

// ── 时机提示（使用小提示里「在用户正需要它时出现」的那几条，文案见 usageTips.ts）──
// 每条一出场就锁住（latch）直到这一时机结束：出场计数在出场瞬间 +1，若按「是否还在役」
// 实时算，第 maxShows 次会刚出来就自己消失。只有聚焦的输入框出提示。

/** 生成中开始打字 → 「直接发会排队；只想顺便问一句用 /btw」。一个忙碌期至多出一次，
 *  出来后留到这一轮结束。 */
const busyTypingTip = ref<UsageTip | null>(null);
let busyTypingLatched = false;
watch(
  [() => props.isBusy, () => inputText.value.trim().length > 0, () => props.focused],
  ([busy, typing, focused]) => {
    if (!busy) busyTypingLatched = false;
    if (!busy || !focused) {
      busyTypingTip.value = null;
      return;
    }
    if (!typing || busyTypingLatched) return;
    const tip = usageTips.slotTip("busy-typing");
    if (!tip) return;
    busyTypingLatched = true;
    usageTips.markShown(tip.id);
    busyTypingTip.value = tip;
  },
);

/** 上下文用量过线（与圆环转 warning 同一条 80% 线）→ 提示 /compact。每个会话至多出一次。 */
const CONTEXT_TIP_PCT = 80;
const contextHighTip = ref<UsageTip | null>(null);
const contextTipSessions = new Set<string>();
watch(
  [() => props.contextUsage?.percentage ?? 0, () => props.sessionId, () => props.focused],
  ([pct, sid, focused]) => {
    if (!sid || !focused || pct < CONTEXT_TIP_PCT) {
      contextHighTip.value = null;
      return;
    }
    if (contextHighTip.value || contextTipSessions.has(sid)) return;
    const tip = usageTips.slotTip("context-high");
    if (!tip) return;
    contextTipSessions.add(sid);
    usageTips.markShown(tip.id);
    contextHighTip.value = tip;
  },
);

/** 输入框上方的提示行：生成中打字优先（那一刻正要做决定）。 */
const inputHintTip = computed(() => busyTypingTip.value ?? contextHighTip.value);
function dismissInputHint() {
  const tip = inputHintTip.value;
  if (!tip) return;
  usageTips.dismiss(tip.id);
  if (busyTypingTip.value?.id === tip.id) busyTypingTip.value = null;
  else contextHighTip.value = null;
}

/** @ 菜单里出现了别的项目 → 「@ 另一个项目 = 授权它的目录」。每次菜单打开至多计一次。 */
const mentionProjectTip = ref<UsageTip | null>(null);
watch(
  [suggestVisible, () => suggestItems.value.some((it) => it.origin === "project")],
  ([visible, hasProject]) => {
    if (!visible) {
      mentionProjectTip.value = null;
      return;
    }
    if (!hasProject || mentionProjectTip.value) return;
    const tip = usageTips.slotTip("mention-project");
    if (!tip) return;
    usageTips.markShown(tip.id);
    mentionProjectTip.value = tip;
  },
);

/** 本会话里第一次授权了别的项目（附加目录 0 → 有）→ 说明它整个会话有效、怎么解除。
 *  同时这就是「会跨项目了」的信号。切会话即收起（重开老会话不算「刚授权」）。 */
const attachedTip = ref<UsageTip | null>(null);
watch(
  [() => props.sessionId, () => attachedDirs.value.length],
  ([sid, len], [prevSid, prevLen]) => {
    if (sid !== prevSid) {
      attachedTip.value = null;
      return;
    }
    if (!(prevLen === 0 && len > 0)) return;
    usageTips.markUsed("cross-project");
    const tip = usageTips.slotTip("project-attached");
    if (!tip) return;
    usageTips.markShown(tip.id);
    attachedTip.value = tip;
  },
);

// ── 键盘 / 粘贴 / 拖放 ──
function handleTabKey(e: KeyboardEvent) {
  // Shift+Tab = 循环权限模式（CLI 同款），与 slash 补全互斥
  if (e.shiftKey) {
    cyclePermissionMode(e);
    return;
  }
  if (suggestVisible.value && currentSuggest()) {
    e.preventDefault();
    pickSuggest("commit");
    return;
  }
  if (slashDropdownVisible.value && filteredSkills.value.length) {
    e.preventDefault();
    selectSkill(filteredSkills.value[slashSelectedIndex.value]);
  }
}

/** Shift+Tab 循环权限模式：序列剔除 bypassPermissions（见 permissionModeCycle）。
 *  无可切（清单未就位/剔除后不足两项）时不拦截按键，焦点正常移动。 */
function cyclePermissionMode(e: KeyboardEvent) {
  const next = nextPermissionMode(selectedPermissionMode.value, displayPermissionModes.value);
  if (!next) return;
  e.preventDefault();
  usageTips.markUsed("perm-cycle");
  handlePermissionModeChange(next);
}

function handleArrowUp(e: KeyboardEvent) {
  if (suggestVisible.value) {
    e.preventDefault();
    moveSuggest(-1);
    return;
  }
  if (slashDropdownVisible.value) {
    e.preventDefault();
    slashSelectedIndex.value = Math.max(0, slashSelectedIndex.value - 1);
    return;
  }
  recallHistory(e, -1);
}

function handleArrowDown(e: KeyboardEvent) {
  if (suggestVisible.value) {
    e.preventDefault();
    moveSuggest(1);
    return;
  }
  if (slashDropdownVisible.value) {
    e.preventDefault();
    slashSelectedIndex.value = Math.min(filteredSkills.value.length - 1, slashSelectedIndex.value + 1);
    return;
  }
  recallHistory(e, 1);
}

/** 终端式发送历史：↑ 上一条、↓ 下一条（翻过最新一条回到原内容）。
 *  只在输入框为空或已在回溯时接管——有草稿时方向键仍是移动光标；多行内容里
 *  光标到了首/末行才翻页。动手改了回溯出来的内容即成草稿（handleInput 里 reset）。 */
const inputHistory = useInputHistory();
function recallHistory(e: KeyboardEvent, dir: -1 | 1) {
  const ta = textareaEl.value;
  if (!ta || e.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  if (inputText.value && !inputHistory.browsing()) return;
  if (ta.selectionStart !== ta.selectionEnd) return;
  const beyond = dir < 0 ? ta.value.slice(0, ta.selectionStart) : ta.value.slice(ta.selectionEnd);
  if (beyond.includes("\n")) return;
  const text = dir < 0 ? inputHistory.prev(inputText.value) : inputHistory.next();
  if (text === null) return;
  e.preventDefault();
  inputText.value = text;
  nextTick(() => ta.setSelectionRange(ta.value.length, ta.value.length));
}

function insertAtCursor(text: string) {
  const ta = textareaEl.value;
  if (!ta) { inputText.value += text; return; }
  const start = ta.selectionStart ?? inputText.value.length;
  const end = ta.selectionEnd ?? inputText.value.length;
  inputText.value = inputText.value.slice(0, start) + text + inputText.value.slice(end);
  nextTick(() => {
    const pos = start + text.length;
    ta.setSelectionRange(pos, pos);
  });
}

async function handlePaste(e: ClipboardEvent) {
  e.preventDefault();
  const plainText = e.clipboardData?.getData("text/plain") ?? "";
  try {
    // 串行读：clipboardReadFiles 与 clipboardReadImage 各自 OpenClipboard，
    // 同进程并发打开会互斥失败（粘贴偶发为空的真实根因），先 files 后 image。
    const filesRes = await api.clipboardReadFiles();
    const img = await api.clipboardReadImage();
    // 剪贴板里的文件与截图都在 GUI 这台机器上：先让它们进到本窗口的 Host（本机窗口原样）
    const local = img ? [...filesRes.paths, img] : filesRes.paths;
    const onHost = local.length ? await api.uploadLocalFiles(local) : [];
    const hostFiles = img ? onHost.slice(0, -1) : onHost;
    const hostImg = img ? (onHost[onHost.length - 1] ?? null) : null;
    const res = resolvePastePayload(hostFiles, hostImg, peekFileClipboard(), plainText);
    await applyPasteResolution(res);
  } catch {
    if (plainText) insertAtCursor(plainText);
  }
}

/** 把 resolvePastePayload 的结果落进输入框：文本→光标插入；文件路径→芯片；
 *  图片路径→base64 附件。paste 与 drop 共用这条管道，确保两种"把文件弄进输入"的来源行为一致。 */
async function applyPasteResolution(res: PasteResolution) {
  if (res.text) {
    insertAtCursor(res.text);
    // paste/drop 是程序化改 inputText（insertAtCursor 直接赋值），不触发 textarea
    // 的 @input 事件——检测器不会自醒。这里插入 @path 文本后主动扫一次，让芯片
    // 转换立即发生，不必等用户再按键。纯文本扫描无 token 即 no-op。
    void scanMentions();
  }
  // 结构化通道：确切路径直接建芯片，**不**插 `@path ` 文本再走扫描——文本词法
  // 以空白为界，文件名带空格会被截断成不存在的前缀而静默丢失（2026-11-23 事故）。
  // 校验不存在的（如纯文本粘贴里的相对引用）才回退成文本，交给扫描/发送时解析。
  if (res.mentionPaths.length) {
    let types: ("file" | "dir" | "none")[] = [];
    try {
      types = await api.pathTypes(res.mentionPaths);
    } catch {
      /* IPC 失败：全部回退文本，不阻断输入 */
    }
    const missed: string[] = [];
    res.mentionPaths.forEach((p, i) => {
      const t = types[i];
      if (t === "file" || t === "dir") addMentionChip(normalizeMentionPath(p), t === "dir");
      else missed.push(p);
    });
    if (missed.length) {
      insertAtCursor(missed.map((p) => `@${p}`).join(" ") + " ");
      void scanMentions();
    }
  }
  if (res.imagePaths.length) usageTips.markUsed("paste-image");
  let failed = 0;
  for (const imgPath of res.imagePaths) {
    try {
      const data = await api.readFileBase64(imgPath);
      const mediaType = imgPath.toLowerCase().endsWith(".png") ? "image/png"
        : imgPath.toLowerCase().endsWith(".gif") ? "image/gif"
        : imgPath.toLowerCase().endsWith(".webp") ? "image/webp"
        : "image/jpeg";
      pendingImages.value.push({
        data,
        mediaType,
        previewUrl: `data:${mediaType};base64,${data}`,
      });
    } catch (e) {
      // 单张读取失败不阻断其余图片；累计后一次性提示，避免用户以为贴上了
      failed++;
      console.warn("[ChatInputBox] 图片读取失败，已跳过:", e);
    }
  }
  if (failed > 0) showToast(`图片读取失败，已跳过 ${failed} 张`, "danger");
}

/** Uint8Array → base64（分块，避免超大文件一次展开爆栈）。 */
function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 允许 OS 文件拖入输入框（OLE 已禁用，WebView2 原生 HTML5 DnD 才会触发）。
 *  preventDefault + dropEffect=copy 消除禁止光标、让 drop 事件落地。 */
function handleDragOver(e: DragEvent) {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
}

/** 把拖入的文件接进现有粘贴管道。两路来源：
 *  - 外部 OS 文件：dataTransfer.files。WebView2 不一定暴露 File.path——有则
 *    用真实路径（零额外设施），无则读字节落临时盘兜底拿路径。统一走
 *    resolvePastePayload → 芯片（确切路径，支持空格文件名）/ 图片附件。
 *  - 文件树内部拖入：TreeNodeItem.onDragStart 同时 cut(path) 设了 in-app 剪贴板，
 *    以其为准（WebView2 下 dataTransfer.getData 偶发返回空）。拖入输入框是
 *    "引用"不是"移动"，处理后清 cut 态，避免残留半透明与误移。
 *  文件树→文件树的移动走 TreeNodeItem.onDrop，与此处互不干扰（不同落点）。 */
async function handleDrop(e: DragEvent) {
  e.preventDefault();
  e.stopPropagation();
  const dt = e.dataTransfer;
  if (!dt) return;
  await ingestFiles(Array.from(dt.files ?? []));
}

/** 拖入 / `＋` 菜单选取的文件进对话：图片成附件，其余成芯片（与粘贴同一套判定）。
 *  dropped 为空 = 内部文件树拖入（走文件剪贴板条目）。 */
async function ingestFiles(dropped: File[]) {
  let paths: string[] = [];
  const localPaths: string[] = [];
  let entry: ReturnType<typeof peekFileClipboard> = null;

  let stagedFailed = 0;
  if (dropped.length > 0) {
    for (const file of dropped) {
      const fp = (file as File & { path?: string }).path;
      if (typeof fp === "string" && fp) {
        localPaths.push(fp);
      } else {
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          const staged = await api.stageDroppedFile(file.name, encodeBase64(buf));
          paths.push(staged);
        } catch (e) {
          // 单个文件失败不阻断其余；循环结束后一次性提示失败数
          stagedFailed++;
          console.warn("[ChatInputBox] 拖入文件暂存失败，已跳过:", e);
        }
      }
    }
    // 带 File.path 的是 GUI 机器上的路径：进到本窗口的 Host（本机窗口原样）
    if (localPaths.length) {
      try {
        paths.push(...(await api.uploadLocalFiles(localPaths)));
      } catch (e) {
        stagedFailed += localPaths.length;
        console.warn("[ChatInputBox] 拖入文件上传到 Host 失败，已跳过:", e);
      }
    }
    if (stagedFailed > 0) showToast(`${stagedFailed} 个文件读取失败已跳过`, "danger");
  } else {
    // 内部文件树拖入：onDragStart 调的是 cut(path)，而 resolvePastePayload 只认
    // copy 条目，所以不把 entry 喂给它——直接把路径推进 paths 走 files 分支
    // （拖入输入框一律当"引用"，且图片文件能正确转成附件而非 @path）。
    entry = peekFileClipboard();
    if (entry) paths.push(...entry.paths);
  }

  const res = resolvePastePayload(paths, null, null, "");
  if (paths.length) usageTips.markUsed("file-mention");
  await applyPasteResolution(res);
  if (entry) clearFileClipboard();
}

// ── `＋` 菜单（单行输入框，2026-10-16）：把粘贴 / 拖入 / @ / / / btw / 用量这些入口摆成可见菜单 ──
const filePickerEl = ref<HTMLInputElement | null>(null);

async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = ""; // 同一文件再选一次也要触发 change
  if (files.length) await ingestFiles(files);
}

/** 在光标处插入触发符并让既有补全接手（@ 走提及补全，/ 只在行首才是命令）。 */
function insertTrigger(ch: "@" | "/") {
  const ta = textareaEl.value;
  ta?.focus();
  if (ch === "/") {
    if (!inputText.value.trim()) inputText.value = "/";
    else insertAtCursor(" /");
    return;
  }
  const before = inputText.value.slice(0, ta?.selectionStart ?? inputText.value.length);
  insertAtCursor(before && !/\s$/.test(before) ? " @" : "@");
  void nextTick(() => {
    lastSuggestSig = "";
    refreshSuggest();
  });
}

function onPlusAction(action: PlusAction) {
  if (action.startsWith("open-app:")) {
    emit("open-tool", action as `open-app:${string}`);
    return;
  }
  switch (action) {
    case "files":
      filePickerEl.value?.click();
      return;
    case "mention":
      insertTrigger("@");
      return;
    case "slash":
      insertTrigger("/");
      return;
    case "subsession":
      emit("new-subsession");
      return;
    case "open-terminal":
      emit("open-tool", "terminal");
      return;
    case "open-page":
      emit("open-tool", "page");
      return;
    case "open-files":
      emit("open-tool", "files");
      return;
    case "open-changes":
      emit("open-tool", "changes");
      return;
    case "open-git":
      emit("open-tool", "git");
      return;
  }
}

// ── 发送流 ──
/** 忙碌时发送 = 排队：不排队，交给 sidecar 在安全边界（当前工具调用跑完）
 *  打断当前这轮再发出——见 useChatSession.sendMessage 的注释。
 *
 *  重入守卫 sending：发送期间输入框文本/图片尚未清空——若无守卫，连按两次
 *  Enter 会两次都读到尚在的输入并各 emit 一次，发出两条消息。finally 复位
 *  确保所有早退路径（btw 无参 / skill 读取失败）都能正确解锁，下一次发送可
 *  正常进入。图片不再预检（探测已移除）：模型不支持时由 sidecar 回滚并提示。 */
const sending = ref(false);
async function handleSend() {
  if (sending.value) return;
  sending.value = true;
  try {
    await performSend();
  } finally {
    sending.value = false;
  }
}

async function performSend() {
  const captured = snapshotDraft();
  const text = captured.text.trim();
  const hasImages = captured.images.length > 0;
  const hasMediaRefs = captured.mediaRefs.length > 0;
  const kbrefs = kbChips.value.map((r) => ({ ...r.ref }));
  // 引用芯片是**结构化通道**：不序列化进 prompt 文本。用户气泡只放原文（芯片由
  // useChatSession 渲染成 mention 卡片块），展开内容只走 mentions.sendText 给模型。
  // 历史教训：曾把芯片展开成 "@path " 文本前缀，文本词法以空白为界，带空格的路径
  // 被截断成不存在的前缀、静默丢失（2026-11-23 事故）；且只有手打 @ 才应被文本扫描。
  const hasMentions = captured.mentions.length > 0;
  // 忙碌时不再拦截：useChatSession 会带排队标记透传，sidecar 在安全边界续发
  if (!text && !hasImages && !hasMediaRefs && !hasMentions && !kbrefs.length) return;
  if (captured.mediaRefs.length > MAX_MEDIA_REFS) {
    showToast(`媒体引用最多 ${MAX_MEDIA_REFS} 条，请先移除多余项`, "danger");
    return;
  }
  if (captured.mediaRefs.some((entry) => entry.frame && entry.frame.data.length > MAX_MEDIA_FRAME_BASE64_CHARS)) {
    showToast("截图太大，当前上限为 8 MB；请重新选取较小截图", "danger");
    return;
  }

  // 斜杠命令统一分发：/name 命中命令注册表（useQuickActions，/... 的唯一事实源）
  // 就按 kind 执行——prompt 类与点分裂按钮菜单完全同路径（原文发引擎 + 动作胶囊
  // + 二次确认）；btw 无参数打开侧栏、有参数直接在侧栏问。查不到才走 skill / 普通文本。
  {
    const cmdMatch = text.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
    const action = props.mode !== "chat" && cmdMatch ? quickActions.find((a) => a.command === cmdMatch[1]) : undefined;
    if (action) {
      const args = (cmdMatch?.[2] ?? "").trim();
      if (action.kind === "btw") {
        if (!props.sessionId) return; // 还没有主会话可问：入口已置灰，保留输入
        inputText.value = "";
        if (!args) {
          if (!btwPanelOpen.value) toggleBtwPanel();
          return;
        }
        // 引用芯片在 btw 里只能带 @path 字面量（支线没有 mention 展开通道），模型可自行 Read。
        const btwPrefix = captured.mentions.map((m) => "@" + formatMentionPath(m.path, m.range)).join(" ");
        emit("send-btw", btwPrefix ? `${btwPrefix} ${args}` : args);
        pendingImages.value = [];
        pendingMentions.value = [];
        usageTips.markUsed("btw");
        return;
      }
      // prompt 类：菜单点击与手打同出口；取消确认则保留输入、什么都不发。
      // 发送坐实后的输入清空由 sendConfirmedNonce watcher 统一负责。
      // 快捷动作没有 mention 展开通道，同 btw：芯片只能带 @path 字面量。
      const actionPrefix = captured.mentions.map((m) => "@" + formatMentionPath(m.path, m.range)).join(" ");
      await runPromptAction(action, actionPrefix ? `${actionPrefix} ${text}` : text);
      return;
    }
  }

  let finalPrompt = text;
  const slashMatch = text.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (slashMatch && props.mode !== "chat") {
    const skillName = slashMatch[1];
    const userText = (slashMatch[2] ?? "").trim();
    const skill = skillList.value.find((s) => s.name === skillName);
    if (skill) {
      try {
        const content = await api.readFileContent(skill.filePath);
        finalPrompt = userText ? `${content}\n\n---\n\n${userText}` : content;
      } catch { /* 读取失败则原样发送 */ }
    }
  }

  // headless 的 query() 不会像交互式终端那样把 @path 自动展开成文件内容——
  // 那是 TUI 按键输入层的行为，这里必须自己在发送前把引用的文件读出来拼进
  // 发给模型的文本里，否则模型收到的只是字面量文本，读不读全凭它自己判断
  // （见踩坑记录）。展开后的内容不进 finalPrompt（用户气泡显示用的原文），
  // 只进 mentionResolution.sendText（发给模型用）——避免文件内容和用户
  // 自己打的字混在一个气泡里，读起来很差。
  // 两通道：芯片 = 结构化（explicitMentions，含空格路径安全）；finalPrompt 里
  // 剩下的 @字面量 = 手打未转芯片，发送时由唯一词法扫描兜底。别把芯片路径
  // 序列化进 finalPrompt（见上方 hasMentions 注释的事故记录）。
  const collaborationDirs = captured.mentions.filter((m) => m.collaboration).map((m) => m.path);
  const inputDocuments: string[] = [];
  const mentionResolution = await resolveFileMentions(finalPrompt, {
    readFile: async (path) => {
      if (props.mode === "chat" && /\.(pdf|docx)$/i.test(path)) {
        inputDocuments.push(path);
        return "（文档将在发送时解析）";
      }
      return api.readFileContent(path);
    },
    // 有 listDir 才认得目录（@目录 = 授权 + 一级清单）；attachedDirs 命中则只发一行
    // 宣告，不把清单和指令每轮重注一遍。
    listDir: props.mode === "chat" ? undefined : api.listDirectory,
    attachedDirs: attachedDirs.value,
    collaborationDirs,
    knownCollaborationDirs: collaborationRoots.value,
    // 对方仓的 auto memory 索引（F6：query 只 spawn 一次，中途 @ 的记忆只有这条路
    // 当轮可达）。memory 目录的 key 规则在 Rust，前端不抄——由命令按目录解析。
    memoryIndex: props.mode === "chat" ? undefined : (dir) => memoryObservatoryApi.indexForDir(dir),
  }, captured.mentions.map((m) => formatMentionPath(m.path, m.range)));

  // @目录 授权：本条 @ 的目录（剔主根、去重后）并上本端已知账本 —— **已知全量**语义
  // （D9）：sidecar 侧并集合并幂等，杀 sidecar / 重连后重报一遍就自愈。
  const newlyAttached = attachedDirsFrom(mentionResolution, props.workspacePath ?? null);
  const allAttached = [...new Set([...attachedDirs.value, ...newlyAttached])];

  const images = captured.images.map(({ data, mediaType }) => ({ data, mediaType }));
  const mediarefs = captured.mediaRefs.map(({ ref, frame }) => {
    if (!frame) return { source: ref.source, selection: ref.selection };
    const frameIndex = images.length;
    images.push({ data: frame.data, mediaType: frame.mediaType });
    return { ...ref, frameIndex };
  });
  const scene = activeScene.value;
  sentKbIds = kbrefs.map((r) => r.selectionId);
  if (kbrefs.length) usageTips.markUsed("kb-selection");
  const sendOpts: SendOptions = {
    inputDocuments: inputDocuments.length ? inputDocuments : undefined,
    images: images.length ? images : undefined,
    mediarefs: mediarefs.length ? mediarefs : undefined,
    kbrefs: kbrefs.length ? kbrefs : undefined,
    // Rust 只在 sidecar 进程还没起来时才会用这个值（见 chat.rs），已有会话时
    // 无害地被忽略，不需要在这里判断"是否已有会话"。
    initialModel: selectedModel.value || undefined,
    // effort 选择器当前值：每条消息都带（存活会话同值幂等），新会话 spawn 时
    // 是初始档位——没有选择器默认值以外的"隐式 effort"。
    initialEffort: selectedEffort.value || undefined,
    // 场景指引只进发给模型的文本（sendText），不进用户气泡的正文；气泡里是 scene 标签。
    mentions: scene
      ? { ...mentionResolution, sendText: composeScenePrompt(scene, mentionResolution.sendText) }
      : mentionResolution,
    scene: scene ? { id: scene.id, label: scene.label, icon: scene.icon } : undefined,
    permissionMode: selectedPermissionMode.value || undefined,
    additionalDirs: allAttached.length ? allAttached : undefined,
    collaborationDirs: [...new Set([...collaborationRoots.value, ...collaborationDirs])],
  };

  // 发送前确认门控（变体 C）已上移到 ChatPanel（onSendRequest）：这里把本次发送
  // 的 provider/模型并进 opts 上报，由 ChatPanel 判定是否弹确认形态。确认后/直接
  // 发送后经 sendConfirmedNonce 坐实清空输入；取消确认不递增，输入保留。
  sendSnapshot = captured;
  emit("send-request", finalPrompt, {
    ...sendOpts,
    effectiveProvider: identity.effectiveProvider.value,
    effectiveModel: selectedModel.value,
  });
}

// 快捷操作（压缩/清空上下文）：跟手打消息走同一条路径（忙碌排队/权限模式透传都
// 免费拿到），但用户气泡渲染成动作胶囊（emit 时带 action 描述符，见
// useChatSession.dispatchSend）。/clear 不可逆，执行前弹 useModal.confirm 二次确认。
// 菜单点击与手打 /name 统一走 runPromptAction——取消确认则什么都不发、不入队、不推气泡。
async function runPromptAction(action: QuickAction, prompt: string): Promise<boolean> {
  if (action.id === "compact" || action.id === "clear") usageTips.markUsed("compact");
  if (action.confirm) {
    const ok = await useModal().confirm(
      action.label,
      "将清空当前会话上下文，不可撤销。是否继续？",
      "清空",
      true,
    );
    if (!ok) return false;
  }
  const sendOpts: SendOptions = {
    initialModel: selectedModel.value || undefined,
    initialEffort: selectedEffort.value || undefined,
    permissionMode: selectedPermissionMode.value || undefined,
    action: { id: action.id, label: action.label, icon: action.icon },
  };
  sendSnapshot = snapshotDraft({ images: [], mentions: [], mediaRefs: [] });
  // 发送前确认门控已上移到 ChatPanel（onSendRequest）：这里把 provider/模型并进 opts。
  emit("send-request", prompt, {
    ...sendOpts,
    effectiveProvider: identity.effectiveProvider.value,
    effectiveModel: selectedModel.value,
  });
  return true;
}

/** 分裂按钮菜单选择：btw = 开合会话右侧的 btw 侧栏（不发消息），prompt 类与手打 /name 同路径。 */
async function handleQuickAction(action: QuickAction) {
  if (action.kind === "btw") {
    toggleBtwPanel();
    return;
  }
  await runPromptAction(action, "/" + action.command);
}

// 发送坐实（ChatPanel 门控通过/确认后递增 nonce）：清空输入。取消确认不递增，
// 输入保留——与旧实现「取消时内容回退对话框」语义一致。
watch(() => props.sendConfirmedNonce, () => {
  // 圈选：发出去了 → 标成 sent（之后的状态只由聊天事件推进）。无论是不是文档侧发起的都要标。
  if (sentKbIds.length) kbSel.markSent(sentKbIds, props.sessionId ?? undefined);
  sentKbIds = [];
  const sent = sendSnapshot ?? snapshotDraft();
  sendSnapshot = null;
  if (sent.key !== draftKey.value) return;
  pushInputHistory(sent.text);
  inputHistory.reset();
  if (inputText.value === sent.text) inputText.value = "";
  pendingImages.value = removeSnapshotItems(pendingImages.value, sent.images);
  pendingMentions.value = removeSnapshotItems(pendingMentions.value, sent.mentions);
  pendingMediaRefs.value = removeSnapshotItems(pendingMediaRefs.value, sent.mediaRefs);
  keptForDraft.value = hasDraft();
  pickedScene.value = null;
});

// hero 头展示的模型名（ChatPanel 的 hero 标题行用）：选中模型变化时上报。
const heroModelName = computed(
  () => displayModels.value.find((m) => m.value === selectedModel.value)?.displayName ?? "",
);
watch(heroModelName, (v) => emit("hero-model-name", v), { immediate: true });

// 工具栏快捷操作（/compact /clear）：composable 早就写好且有单测，但从没接到
// UI 上过——之前工具栏里完全看不到这两个按钮。见 handleQuickAction。
const { actions: quickActions } = useQuickActions();
</script>

<template>
  <div v-show="!hidden" ref="rootEl" class="chat-input-area" :class="{ 'chat-input-area--hero': isHero }">
    <!-- Slash command dropdown -->
    <div v-if="filteredSkills.length" ref="slashDropdownEl" class="skill-dropdown">
      <div
        v-for="(skill, i) in filteredSkills"
        :key="skill.name"
        :class="['skill-item', i === slashSelectedIndex ? 'skill-item--active' : '']"
        @mousedown.prevent="selectSkill(skill)"
      >
        <span class="skill-item-name">/{{ skill.name }}</span>
        <span v-if="skill.source" class="skill-item-source">{{ skill.source }}</span>
        <span class="skill-item-desc">{{ skill.description }}</span>
      </div>
    </div>
    <!-- @ 提及补全下拉：与 / 菜单同位置（输入盒上方、贴左右边距），锚在输入盒而非光标。
         同层命中行尾留空、全仓兜底挂「全仓」弱标签并显示所在目录（两者一眼可分）。 -->
    <div v-if="suggestVisible" ref="mentionDropdownEl" class="skill-dropdown mention-dropdown" @wheel.stop>
      <div class="mention-modes" role="tablist" aria-label="引用类型">
        <button type="button" role="tab" :aria-selected="mentionMode === 'project'" @mousedown.prevent @click="selectMentionMode('project')">工程协作</button>
        <button type="button" role="tab" :aria-selected="mentionMode === 'files'" @mousedown.prevent @click="selectMentionMode('files')">文件与目录</button>
      </div>
      <div class="mention-mode-hint">{{ mentionMode === 'project' ? '加载所选工程的规则与记忆' : '引用文件，或允许访问目录；不自动加载工程规则与记忆' }}</div>
      <div class="mention-results">
      <div
        v-for="(item, i) in suggestItems"
        :key="item.rel"
        :class="['skill-item', 'mention-item', i === suggestActive ? 'skill-item--active' : '']"
        @mousedown.prevent="pickSuggestAt(i, 'commit')"
      >
        <svg
          v-if="item.isDir"
          class="mention-item-icon"
          width="13" height="13" viewBox="0 0 24 24" fill="none"
        >
          <path
            d="M3 6.2a1.6 1.6 0 0 1 1.6-1.6h3.1l1.7 1.9h7.4A1.6 1.6 0 0 1 18.4 8v8.2a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 16.4z"
            fill="currentColor" opacity="0.85"
          />
        </svg>
        <svg v-else class="mention-item-icon" width="13" height="13" viewBox="0 0 24 24" fill="none">
          <path
            d="M7 2.6h6.2L18 7.4v13a1.6 1.6 0 0 1-1.6 1.6H7a1.6 1.6 0 0 1-1.6-1.6V4.2A1.6 1.6 0 0 1 7 2.6zm6 1.6v3.6h3.6"
            fill="currentColor" opacity="0.85"
          />
        </svg>
        <span class="mention-item-name">{{ item.name }}</span>
        <span
          v-if="item.origin !== 'local'"
          :class="['mention-item-tag', item.origin === 'project' && 'mention-item-tag--project']"
        >{{ item.origin === 'project' ? '项目' : '全仓' }}</span>
        <span class="mention-item-right">
          <!-- 行尾所在目录：不带尾斜杠——RTL 省略会把尾斜杠翻到左边显示成 "/src"，反而像绝对路径 -->
          <span v-if="suggestDirHint(item)" class="mention-item-rel">{{ suggestDirHint(item) }}</span>
          <button
            v-if="item.isDir"
            type="button"
            class="mention-item-enter"
            @mousedown.prevent.stop="pickSuggestAt(i, 'drill')"
          >→ 进入</button>
        </span>
      </div>
      <div v-if="!suggestItems.length" class="mention-empty">没有匹配项</div>
      </div>
      <button v-if="mentionMode === 'files'" type="button" class="mention-browse" @mousedown.prevent @click="openReferencePicker">＋ 浏览其他文件或文件夹…</button>
      <div v-if="mentionProjectTip" class="mention-tip">
        <UsageTipText :text="mentionProjectTip.text" />
      </div>
      <div class="mention-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>→</kbd> 进入目录</span>
        <span><kbd>回车</kbd> 引用</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </div>
    </div>
    <ReferencePickerDialog v-model:visible="referencePickerOpen" :initial-path="workspacePath ?? ''" @confirm="addPickedReference" />
    <!-- 输入框、图片缩略图、模型工具栏放进同一个带边框的盒子里，工具栏焊在底部——
         不再是"模型栏单独一行浮在输入框上方"，避免贴图片时模型栏被顶得到处跑。 -->
    <!-- 忙碌时排队、正在等安全边界（当前回合结束）的消息：sidecar 已登记，不可撤回 -->
    <div v-if="inputHintTip" class="input-tip-row">
      <UsageTipText :text="inputHintTip.text" />
      <button type="button" class="input-tip-x" v-tooltip="'知道了，不再提示'" @click="dismissInputHint">×</button>
    </div>
    <div v-if="pendingJumps?.length" class="jump-strip">
      <div v-for="p in pendingJumps" :key="p.id" class="jump-item">
        <span class="jump-item-tag">排队</span>
        <span class="jump-item-text">{{ p.text }}</span>
        <template v-if="p.withdrawFailed">
          <span class="jump-item-hint">已送达，撤不回了</span>
        </template>
        <template v-else>
          <span class="jump-item-hint">当前这一步做完就送达</span>
          <button
            type="button"
            class="jump-item-x"
            v-tooltip="'撤回，文字放回输入框'"
            @click="emit('withdraw-queued', p.id)"
          >×</button>
        </template>
      </div>
    </div>
    <!-- 欢迎页场景条：选场景 → 换成该场景的示例提示词 -->
    <SceneBar
      v-if="isHero && props.mode !== 'chat'"
      :active="activeScene"
      @select="pickedScene = $event"
      @example="fillSceneExample"
    />
    <div
      class="chat-input-box"
      :class="{ 'session-running': isBusy }"
      @dragover.prevent="handleDragOver"
      @drop.prevent="handleDrop"
    >
      <!-- 选中的场景：× = 取消，回到场景条 -->
      <div v-if="activeScene" class="mention-strip">
        <div class="mention-chip scene-capsule">
          <span class="scene-capsule-icon">{{ activeScene.icon }}</span>
          <span class="mention-chip-name">{{ activeScene.label }}</span>
          <button class="mention-chip-remove" v-tooltip="'取消场景'" @click="pickedScene = null">×</button>
        </div>
      </div>
      <!-- 知识库圈选芯片：在文档里圈出来、还没发送的几处。× = 不要这一处（文档里的角标同步消失） -->
      <div v-if="kbChips.length" class="mention-strip">
        <div v-for="(r, i) in kbChips" :key="r.ref.selectionId" class="mention-chip kb-chip" v-tooltip="r.ref.text">
          <span class="kb-chip-pin">{{ i + 1 }}</span>
          <span class="mention-chip-name">{{ kbChipLabel(r) }}<span v-if="r.ref.comment" class="kb-chip-note"> · {{ r.ref.comment }}</span></span>
          <button class="mention-chip-remove" @click="kbSel.discard(r.ref.selectionId)">×</button>
        </div>
      </div>
      <!-- 文件引用芯片（文件树右键「添加到对话」）：发送时展开成 @path 前缀 -->
      <div v-if="pendingMentions.length" class="mention-strip">
        <div
          v-for="(m, i) in pendingMentions"
          :key="mentionKey(m.path, m.range)"
          class="mention-chip"
          v-tooltip="formatMentionPath(m.path, m.range)"
        >
          <svg
            v-if="m.isDir"
            class="mention-chip-icon mention-chip-icon--folder"
            width="13" height="13" viewBox="0 0 24 24" fill="none"
          >
            <path :d="folderIconPath" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <FileTypeIcon v-else class="mention-chip-icon" :name="mentionName(m.path)" :size="13" />
          <!-- 区间引用（编辑器选区）在文件名后带 :起-止，一眼区分整文件引用 -->
          <span class="mention-chip-name">
            <span v-if="m.isDir">{{ m.collaboration ? '协作工程 · ' : '目录 · ' }}</span>{{ mentionName(m.path) }}<span v-if="m.range" class="mention-chip-range">:{{ m.range.start }}-{{ m.range.end }}</span>
          </span>
          <button class="mention-chip-remove" @click="pendingMentions.splice(i, 1)">×</button>
        </div>
      </div>
      <div v-if="pendingMediaRefs.length" class="mention-strip media-ref-strip">
        <div v-for="(entry, i) in pendingMediaRefs" :key="`${entry.ref.source.path}:${i}`" class="mention-chip media-ref-chip" :title="entry.ref.source.path">
          <img v-if="entry.frame" :src="entry.frame.previewUrl" class="media-ref-frame" alt="媒体截图" />
          <span class="mention-chip-name">{{ entry.ref.source.title || mentionName(entry.ref.source.path) }} · {{ mediaSelectionLabel(entry.ref) }}</span>
          <button class="mention-chip-remove" aria-label="移除媒体引用" @click="pendingMediaRefs.splice(i, 1)">×</button>
        </div>
      </div>
      <!-- 已授权的附加目录（@目录，本会话内粘性）：只读——来源是 sidecar 的全量账本事件，
           不做移除按钮（要解除就开新会话）。拒绝/失败同样在这里回声，不许静默。 -->
      <div v-if="attachedDirs.length || rejectedDirs.length || attachError" class="attach-strip">
        <div v-for="d in attachedDirs" :key="d" class="attach-chip" v-tooltip="d">
          <svg class="attach-chip-icon" width="13" height="13" viewBox="0 0 24 24" fill="none">
            <path :d="folderIconPath" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="attach-chip-name">{{ mentionName(d) }}</span>
          <span class="attach-chip-tag">{{ collaborationRoots.includes(d) ? '工程协作' : '目录访问' }}</span>
        </div>
        <UsageTipText v-if="attachedTip" class="attach-tip" :text="attachedTip.text" />
        <div v-if="rejectedDirs.length" class="attach-warn" v-tooltip="rejectedDirs.join('\n')">
          目录无效，已忽略：{{ mentionName(rejectedDirs[0])
          }}<span v-if="rejectedDirs.length > 1"> 等 {{ rejectedDirs.length }} 个</span>
        </div>
        <div v-else-if="attachError" class="attach-warn" v-tooltip="attachError">
          附加目录本轮未生效，下条消息会重试
        </div>
      </div>
      <div v-if="pendingImages.length" class="image-attachment-strip">
        <div
          v-for="(img, i) in pendingImages"
          :key="i"
          class="image-thumb"
        >
          <img :src="img.previewUrl" class="image-thumb-img" alt="附图" />
          <button class="image-thumb-remove" @click="pendingImages.splice(i, 1)">×</button>
        </div>
      </div>
      <!-- 单行输入（2026-10-16）：[＋] 文本 [发送] 一行横排（模型 / 权限 / 用量在下方状态行），
           文本随内容撑高（useAutoGrow），两侧控件贴底（align-items:flex-end）。 -->
      <div class="composer-row">
        <ComposerPlusMenu :chat-only="props.mode === 'chat'" :can-open="!!props.sessionId" :workspace-available="props.mode !== 'daily'" :subsession="props.mode === 'chat' ? null : (props.subsession ?? null)" @pick="onPlusAction" />
        <input
          ref="filePickerEl"
          type="file"
          multiple
          class="composer-file-input"
          tabindex="-1"
          aria-hidden="true"
          @change="onFilesPicked"
        />
        <textarea
          ref="textareaEl"
          v-model="inputText"
          class="chat-input"
          :placeholder="placeholder"
          rows="1"
          @keydown.enter.exact.prevent="onEnterKey"
          @keydown.enter.shift.exact.prevent="insertAtCursor('\n')"
          @keydown.tab="handleTabKey"
          @keydown.escape="onEscapeKey"
          @keydown.right="onArrowRight"
          @keydown.up="handleArrowUp"
          @keydown.down="handleArrowDown"
          @keyup="onSuggestCaretKey"
          @click="refreshSuggest"
          @focus="refreshSuggest"
          @paste="handlePaste"
          @input="handleInput"
        />
        <div class="composer-controls">
          <ChatSendButton
            :disabled="(!inputText.trim() && !pendingImages.length && !pendingMentions.length && !pendingMediaRefs.length && !kbChips.length) || sending"
            :busy="isBusy"
            :actions="quickActions"
            :btw-active="btwPanelOpen"
            :btw-disabled="!sessionId"
            :btw-disabled-reason="'先发送一条消息开始主对话，才能顺便问一下'"
            @send="handleSend()"
            @select="handleQuickAction"
          />
        </div>
      </div>
    </div>
    <!-- 输入框下方的状态行（2026-10-17，参考 Claude Code）：左 = 权限模式，右 = 模型·档位 / 额度 / 上下文环。
         框内只留 [＋] 文本 [发送]。 -->
    <div class="composer-foot">
      <div class="composer-foot-side">
        <div
          v-if="props.mode !== 'chat' && displayPermissionModes.length"
          class="perm-mode-wrap"
          :class="{ 'perm-mode-wrap--bypass': selectedPermissionMode === 'bypassPermissions' }"
          v-tooltip="selectedPermissionMode === 'bypassPermissions'
            ? '已跳过所有工具权限确认（含本会话派生的所有子代理，子代理会继承此模式且不能单独覆盖），仅本会话生效；切换/新建会话会恢复默认权限模式'
            : ''"
        >
          <ThemedSelect
            compact
            :model-value="selectedPermissionMode"
            :options="permissionModeSelectOptions"
            title="权限模式"
            @update:model-value="handlePermissionModeChange"
          />
        </div>
      </div>
      <div class="composer-foot-side composer-foot-side--end">
        <!-- 模型 · 档位合一：选择仍各走 handleModelChange / handleEffortChange。
             effort 是会话级思考深度，切换即时生效（sidecar applyFlagSettings，不重启进程、
             不碰 prompt 缓存）。三档都思考，只是深浅不同。 -->
        <ModelEffortPicker
          :models="modelSelectOptions"
          :model="selectedModel"
          :efforts="effortSelectOptions"
          :effort="selectedEffort"
          title="模型与思考深度"
          @update:model="handleModelChange"
          @update:effort="handleEffortChange"
        />
        <!-- 额度：只在吃紧（≥80%）时露面，平时明细在环的用量弹层里 -->
        <component
          :is="contextUsage ? 'button' : 'div'"
          v-if="quotaBadge && quotaBadge.status !== 'ok'"
          :type="contextUsage ? 'button' : undefined"
          class="chat-quota"
          :class="[`chat-quota--${quotaBadge.status}`, { 'chat-quota--clickable': !!contextUsage }]"
          v-tooltip="quotaBadge.title"
          @click="contextUsage && (usagePanelOpen = true)"
        >
          <span class="chat-quota-dot" />
          <span class="chat-quota-label">{{ quotaBadge.label }}</span>
          <span class="chat-quota-pct">{{ quotaBadge.pct }}%</span>
        </component>
        <ContextUsageRing
          v-if="contextUsage"
          ref="usageRingRef"
          :usage="contextUsage"
          @open="usagePanelOpen = true; usageTips.markUsed('context-ring')"
        />
      </div>
    </div>
    <AToast :state="toastState" />
    <ContextUsagePanel
      v-if="usagePanelOpen"
      :usage="contextUsage ?? null"
      :anchor="usageRingEl"
      :rate-limit="rateLimit ?? null"
      @close="usagePanelOpen = false"
    />
  </div>
</template>

<style scoped>
.chat-input-area {
  padding: 4px 12px 12px;
  flex-shrink: 0;
  position: relative;
}

/* ── hero（零会话欢迎态）────────────────────────────────────────────
   同一棵 DOM 换布局：输入盒居中放大（hero 的标题行/消息区布局在 ChatPanel，
   这里只管输入盒自身的 hero 形态）。进出 hero 的动画只动 transform/opacity
   （FLIP 的 JS 部分在 ChatPanel 的 isHero watch，量的是本组件根元素）。 */
.chat-input-area--hero {
  flex: none;
  width: min(680px, 92%);
  margin: 0 auto;
  padding: 0;
  border-top: none;
  animation: hero-rise .22s var(--aide-ease);
}

.chat-input-area--hero .chat-input-box {
  box-shadow: var(--aide-shadow-lg);
}

@keyframes hero-rise {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .chat-input-area--hero {
    animation: none;
  }
}

/* 统一的带边框输入盒子——图片缩略图、文本框、模型工具栏都在里面，
   焦点样式挂在盒子本身（:focus-within），不是内层 textarea 单独一圈边框。 */
.chat-input-box {
  display: flex;
  flex-direction: column;
  border-radius: var(--aide-radius-lg);
  background: var(--aide-bg-deep);
  border: 1px solid var(--aide-border);
  transition: border-color var(--aide-ease-t);
}

.chat-input-box:focus-within {
  border-color: var(--aide-focus-border);
}

/* 运行中聚焦不再整圈 accent 描边——边框保持素色，让彗星环成为唯一的彩色信号 */
.chat-input-box.session-running:focus-within {
  border-color: var(--aide-border);
}

/* 运行状态沿输入框边缘转动；轮廓与父元素贴合，不向外扩散光晕。 */
@property --aide-input-comet {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: false;
}

.chat-input-box.session-running {
  position: relative;
  isolation: isolate;
}

.chat-input-box.session-running::before {
  content: "";
  position: absolute;
  /* 补齐父元素的 1px 边框，圆角直接继承输入框。 */
  inset: -1px;
  padding: 1px;
  border-radius: inherit;
  pointer-events: none;
  background: conic-gradient(
    from var(--aide-input-comet),
    color-mix(in srgb, var(--aide-accent) 0%, transparent) 0deg,
    var(--aide-accent) 30deg,
    var(--aide-accent-hover) 42deg,
    color-mix(in srgb, var(--aide-accent-hover) 0%, transparent) 55deg,
    color-mix(in srgb, var(--aide-accent) 0%, transparent) 180deg,
    var(--aide-accent) 210deg,
    var(--aide-accent-hover) 222deg,
    color-mix(in srgb, var(--aide-accent-hover) 0%, transparent) 235deg,
    color-mix(in srgb, var(--aide-accent) 0%, transparent) 360deg
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  animation: chat-input-comet 3.2s linear infinite;
}

@keyframes chat-input-comet {
  to { --aide-input-comet: 360deg; }
}

/* 单行输入（2026-10-16）：[＋] 文本 [发送] 一行横排；文本撑高时两侧贴底 */
.composer-row {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  padding: 6px 6px 6px 6px;
}

.composer-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  font-size: 12px;
  color: var(--aide-text-secondary);
}

/* 输入框下方的状态行：两侧控件贴着框的左右内缘对齐 */
.composer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  padding: 4px 2px 0;
  font-size: 12px;
  color: var(--aide-text-secondary);
}

.composer-foot-side {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.composer-foot-side--end {
  margin-left: auto;
}

.composer-file-input {
  display: none;
}

/* bypassPermissions（跳过所有确认）常驻警示：不用一次性确认框，而是选中期间持续
 * 可见的红色信号，提醒当前会话正在跳过所有工具权限确认。注意类名用 --bypass 而非
 * --auto：auto 是另一个独立的权限模式（模型分类器判断），不要和这里的危险模式混淆。 */
.perm-mode-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.perm-mode-wrap--bypass :deep(.themed-select) {
  border-color: var(--aide-danger);
  color: var(--aide-danger);
  background: color-mix(in srgb, var(--aide-danger) 12%, transparent);
}

.chat-quota {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 11px;
  color: var(--aide-text-muted);
  white-space: nowrap;
  cursor: default;
}

.chat-quota--clickable {
  cursor: pointer;
}

.chat-quota--clickable:hover {
  color: var(--aide-text-secondary);
}

.chat-quota-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--aide-accent);
}

/* 归一化状态色：ok 走强调色、warning 橙、exceeded 红（点 + 文字同步变色）。 */
.chat-quota--warning .chat-quota-dot { background: var(--aide-warning); }
.chat-quota--warning { color: var(--aide-warning); }

.chat-quota--exceeded .chat-quota-dot { background: var(--aide-danger); }
.chat-quota--exceeded { color: var(--aide-danger); font-weight: 600; }

.chat-input {
  flex: 1;
  min-width: 0;
  resize: none;
  border: none;
  background: transparent;
  padding: 5px 4px;
  font-size: 13px;
  color: var(--aide-text-primary);
  outline: none;
  font-family: inherit;
  line-height: 20px;
  overflow-y: hidden;
}

.chat-input::placeholder {
  color: var(--aide-text-muted);
}

.chat-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 发送按钮（ChatSendButton 根元素，方形回车键 + 悬停列表）：始终靠右。按钮自身的外观在
 * ChatSendButton.vue 内。 */
/* 工具条右侧组（环形 + 发送分裂按钮）整体吸边；auto 在组容器上，
   环形才真正贴着发送按钮，且环形缺省（无用量数据）时发送仍吸右 */
.skill-dropdown {
  position: absolute;
  bottom: 100%;
  left: 12px;
  right: 12px;
  background: var(--aide-bg-raised);
  /* 玻璃主题的 raised 是半透明，必须配毛玻璃，否则下面的正文透上来 */
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-sm);
  box-shadow: var(--aide-shadow-lg);
  z-index: 100;
  max-height: 280px;
  overflow-y: auto;
  margin-bottom: 4px;
}

.skill-item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 10px;
  cursor: pointer;
  font-size: 12px;
  overflow: hidden;
}

.skill-item:hover,
.skill-item--active {
  background: var(--aide-surface-hover);
}

.skill-item-name {
  font-weight: 600;
  color: var(--aide-accent);
  flex-shrink: 0;
  font-family: var(--aide-font-mono);
}

.skill-item-source {
  font-size: 10px;
  color: var(--aide-text-muted);
  flex-shrink: 0;
  background: var(--aide-bg-deep);
  padding: 1px 4px;
  border-radius: 3px;
}

.skill-item-desc {
  color: var(--aide-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

/* ── `@` 提及补全行（容器复用 .skill-dropdown，行密度与 .skill-item 对齐） ── */
.mention-dropdown { display: flex; flex-direction: column; overflow: hidden; }
.mention-modes { display: flex; flex-shrink: 0; border-bottom: 1px solid var(--aide-border); }
.mention-modes button { flex: 1; padding: 8px; border: 0; background: transparent; color: var(--aide-text-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.mention-modes button[aria-selected="true"] { color: var(--aide-accent); background: var(--aide-surface-hover); }
.mention-empty { padding: 8px 10px; color: var(--aide-text-muted); font-size: 12px; }
.mention-mode-hint { flex-shrink: 0; padding: 6px 10px; color: var(--aide-text-muted); font-size: 11px; }
.mention-results { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.mention-browse {
  flex-shrink: 0; width: 100%; text-align: left; padding: 8px 10px;
  border: 0; border-top: 1px solid var(--aide-border); background: transparent;
  color: var(--aide-text-secondary); font: inherit; font-size: 12px; cursor: pointer;
}
.mention-browse:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.mention-dropdown > .mention-foot, .mention-dropdown > .mention-tip { flex-shrink: 0; }
.mention-item {
  align-items: center;
  gap: 7px;
}

.mention-item-icon {
  flex-shrink: 0;
  color: var(--aide-text-muted);
}

.mention-item-name {
  font-family: var(--aide-font-mono);
  font-size: 12px;
  color: var(--aide-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 0;
}

/* 全仓兜底行的弱标签：同层命中行尾留空，靠它 + 行尾相对路径区分两种来源 */
.mention-item-tag {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--aide-text-muted);
  background: var(--aide-bg-deep);
  padding: 1px 4px;
  border-radius: 3px;
}

/* 项目（其它已注册工作区）用 accent 弱标签：它与「全仓」是两种来源，不能长一样 */
.mention-item-tag--project {
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
}

/* 行尾区（目录提示 + 「进入」胶囊）：两者可同时出现——项目行就是两个都要 */
.mention-item-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

/* 行尾相对路径：RTL 省略保尾部（长路径下最该看见的是它所在的深层目录） */
.mention-item-rel {
  min-width: 0;
  font-family: var(--aide-font-mono);
  font-size: 10.5px;
  color: var(--aide-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

/* 目录行的「进入」：目录默认动作是引用，这个非默认动作必须在行内可见 */
.mention-item-enter {
  flex-shrink: 0;
  font-family: inherit;
  font-size: 10px;
  color: var(--aide-text-muted);
  background: transparent;
  border: 1px solid var(--aide-border);
  border-radius: 999px;
  padding: 0 6px;
  cursor: pointer;
  white-space: nowrap;
}

.mention-item:hover .mention-item-enter,
.skill-item--active .mention-item-enter {
  color: var(--aide-accent);
  border-color: var(--aide-accent);
}

/* 操作提示钉在底部：滚动列表时也在（「→ 能进入」不是默认行为，得让人知道） */
.mention-foot {
  position: sticky;
  bottom: 0;
  display: flex;
  gap: 12px;
  padding: 4px 10px 5px;
  background: var(--aide-bg-raised);
  border-top: 1px solid var(--aide-border-subtle);
  font-size: 10px;
  color: var(--aide-text-muted);
}

.mention-foot span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mention-foot kbd {
  font-family: var(--aide-font-mono);
  font-size: 10px;
  color: var(--aide-text-secondary);
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: 3px;
  padding: 0 4px;
}

/* ── 使用小提示（时机提示）── */
.input-tip-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  padding: 3px 4px 3px 8px;
  min-width: 0;
}

.input-tip-row > .usage-tip {
  flex: 1;
}

.input-tip-x {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--aide-text-muted);
  font-size: 13px;
  line-height: 1;
  padding: 0 4px;
  cursor: pointer;
  border-radius: 3px;
}

.input-tip-x:hover {
  color: var(--aide-text-secondary);
  background: var(--aide-surface-hover);
}

.mention-tip {
  display: flex;
  padding: 4px 10px;
  border-top: 1px solid var(--aide-border-subtle);
  background: var(--aide-bg-raised);
}

.attach-tip {
  align-self: center;
}

.jump-strip {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 6px;
}

.jump-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  font-size: 12px;
  color: var(--aide-text-secondary);
  background: var(--aide-surface-default);
  border: 1px dashed var(--aide-border);
  border-radius: var(--aide-radius-sm);
}

.jump-item-tag {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
  padding: 1px 4px;
  border-radius: 3px;
}

.jump-item-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jump-item-hint {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--aide-text-muted);
}

.jump-item-x {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--aide-text-muted);
  font-size: 13px;
  line-height: 1;
  padding: 0 4px;
  cursor: pointer;
  border-radius: 3px;
}

.jump-item-x:hover {
  color: var(--aide-text-secondary);
  background: var(--aide-surface-hover);
}

/* ── 文件引用芯片 ── */
.mention-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 12px 0;
}

.mention-chip.scene-capsule {
  border-color: transparent;
  border-radius: 999px;
  padding-left: 10px;
  background: var(--aide-accent-gradient);
  color: var(--aide-text-on-accent);
  font-weight: 600;
}
.scene-capsule .mention-chip-remove {
  color: inherit;
}
.scene-capsule-icon {
  font-size: 12px;
  line-height: 1;
}

.mention-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  padding: 3px 5px 3px 7px;
  border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border);
  background: var(--aide-surface-default);
  font-size: 11px;
  color: var(--aide-text-secondary);
  user-select: none;
}

.mention-chip-icon {
  flex-shrink: 0;
}

.mention-chip-icon--folder {
  color: var(--aide-text-muted);
}

/* ── 已授权附加目录（只读 · 粘性） ── */
.attach-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px 0;
}

.attach-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  max-width: 260px;
  padding: 3px 7px;
  border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border);
  background: var(--aide-surface-default);
  font-size: 11px;
  color: var(--aide-text-secondary);
  user-select: none;
}

.attach-chip-icon {
  flex-shrink: 0;
  color: var(--aide-text-muted);
}

.attach-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attach-chip-tag {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: var(--aide-radius-sm);
  background: var(--aide-accent-subtle);
  color: var(--aide-accent);
  font-size: 10px;
}

.attach-warn {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--aide-text-muted);
}

.mention-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 选区引用的行号后缀：弱化成次要色，不与文件名抢视线 */
.kb-chip {
  max-width: 320px;
  border-color: color-mix(in srgb, var(--aide-accent) 40%, var(--aide-border));
  background: color-mix(in srgb, var(--aide-accent) 8%, var(--aide-surface-default));
}
.kb-chip-pin {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--aide-accent-gradient, var(--aide-accent));
  color: var(--aide-text-on-accent);
  font-size: 9.5px;
  font-weight: 700;
}
.kb-chip-note {
  color: var(--aide-text-primary);
}
.mention-chip-range {
  color: var(--aide-text-muted);
}

.mention-chip-remove {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  font-size: 11px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.mention-chip-remove:hover {
  background: var(--aide-danger);
  color: var(--aide-text-primary);
}

.media-ref-strip { padding-top: 8px; }
.media-ref-chip { max-width: 100%; }
.media-ref-frame { width: 32px; height: 24px; object-fit: cover; border-radius: 4px; flex: 0 0 auto; }

.image-attachment-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 12px 0;
}

.image-thumb {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: var(--aide-radius-sm);
  overflow: hidden;
  border: 1px solid var(--aide-border);
  flex-shrink: 0;
}

.image-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.image-thumb-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--aide-bg-overlay);
  color: var(--aide-text-primary);
  border: none;
  cursor: pointer;
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  line-height: 1;
}

.image-thumb-remove:hover {
  background: var(--aide-danger);
}
</style>
