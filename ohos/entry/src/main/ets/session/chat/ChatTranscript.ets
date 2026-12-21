/**
 * transcript 映射（纯函数层）：Rust 侧重建的历史 block → 前端渲染用内容块。
 *
 * 过筛自 packages/aide-sdk/src/composables/useChatSession/transcriptMapping.ts。
 * 分页首载与上滚取回必须走同一映射——否则取回的消息形状与首次加载不一致
 * （渲染/回填分叉）。上游 evict 降级块（truncated 占位）未过筛，历史块恒为
 * 完整态；后续接入 evict 时本文件与上游同步补 truncated 分支。
 * 语义裁剪：assistant 的 tool_call 块只保留 Edit/Write（常驻折叠行，与
 * 流式路径同形），其余不入时间线（仅运行期经 liveActivities 瞬态可见）；
 * 被（被滤除的）工具打断的相邻思考段合并为一张卡；
 * user 的 tool_call / @引用附件保留为文件卡片。
 */
import { HistoryBlock, ChatMessageItem } from '../../sdk/types';
import {
  ContentBlock, TextBlock, ThinkingBlock, ToolCallBlock, ChatMessage,
  SubsessionReportBlock, SubsessionInstructionBlock
} from './ChatBlocks';
import { uuid, emptyRecord, isEditTool } from './ChatWire';
import { parseReportPrompt, parseInstructionPrompt } from './SubsessionText';

/** @mention 引用段：transcript 落盘的用户文本 = 原文 + 引用文件展开内容。 */
interface MentionSection {
  path: string;
  content: string;
}

interface MentionSplit {
  displayText: string;
  sections: MentionSection[];
}

/**
 * 拆出用户文本里的 @mention 引用段（上游 fileMentions.splitMentionSections）。
 * 不拆的话整个文件原文会灌进用户气泡；拆回「原文 + N 个 Read 附件卡片」。
 * 上游用 replace(regex, cb) 拼接，ArkTS 改 exec 循环拼接等价实现。
 */
function splitMentionSections(text: string): MentionSplit {
  const sections: MentionSection[] = [];
  const re: RegExp = new RegExp('\\n*--- 引用文件：(.+) ---\\n([\\s\\S]*?)\\n--- 文件结束：\\1 ---', 'g');
  let display: string = '';
  let last: number = 0;
  let m: RegExpExecArray | null = re.exec(text);
  while (m !== null) {
    const s: MentionSection = { path: m[1], content: m[2] };
    sections.push(s);
    display += text.substring(last, m.index);
    last = m.index + m[0].length;
    m = re.exec(text);
  }
  if (sections.length === 0) {
    return { displayText: text, sections: sections };
  }
  display += text.substring(last);
  return { displayText: display.trim(), sections: sections };
}

/**
 * load_messages 返回的历史 block → 前端渲染块。tool_call 历史消息永远是
 * 「已完成」状态（isPending=false）——它来自一份早就落盘的 transcript，
 * 不会再有新的 tool_result 追上来。
 */
function historyBlockToContentBlocks(block: HistoryBlock, isUser: boolean): ContentBlock[] {
  if (block.type === 'tool_call') {
    // assistant 侧只保留 Edit/Write（常驻折叠行，与流式路径同形）；user 侧是
    // @引用 Read 卡片——同为 ToolCallBlock，渲染端按消息角色分发
    if (!isUser && !isEditTool(block.name !== undefined ? block.name : '')) {
      return [];
    }
    const result: string = block.result !== undefined && block.result !== null ? block.result : '';
    return [new ToolCallBlock(
      block.id !== undefined ? block.id : uuid(),
      block.name !== undefined ? block.name : '',
      block.input !== undefined ? block.input : emptyRecord(),
      result,
      block.isError === true,
      false
    )];
  }
  if (block.type === 'thinking') {
    // 历史思考块：text 空（provider display=omitted）时不进 blocks，避免空思考区
    const t: string = block.text !== undefined ? block.text : '';
    if (t === '') {
      return [];
    }
    // 历史思考默认收起（对照 V1 原型：时间线干净，可点开回看）
    return [ThinkingBlock.history(uuid(), t)];
  }
  const text: string = block.text !== undefined ? block.text : '';
  if (!isUser) {
    return [new TextBlock(uuid(), text)];
  }
  // 子会话回报 / 父会话派来的任务：Host 投递的 prompt 按固定格式拆回卡片（与实时
  // display 块同形；认不出 → 落到下面的普通用户文本分支，整条不消失）
  const reports: SubsessionReportBlock[] | null = parseReportPrompt(text);
  if (reports !== null) {
    const cards: ContentBlock[] = [];
    for (let i = 0; i < reports.length; i++) {
      cards.push(reports[i]);
    }
    return cards;
  }
  const instruction: SubsessionInstructionBlock | null = parseInstructionPrompt(text);
  if (instruction !== null) {
    return [instruction];
  }
  // user 文本块拆引用段：原文 text 块 + N 个 Read 附件卡片（与直发路径同形）
  const split: MentionSplit = splitMentionSections(text);
  if (split.sections.length === 0) {
    return [new TextBlock(uuid(), split.displayText)];
  }
  const out: ContentBlock[] = [];
  if (split.displayText !== '') {
    out.push(new TextBlock(uuid(), split.displayText));
  }
  for (let i = 0; i < split.sections.length; i++) {
    const readInput: Record<string, Object> = { 'file_path': split.sections[i].path };
    out.push(new ToolCallBlock(uuid(), 'Read', readInput, split.sections[i].content, false, false));
  }
  return out;
}

/**
 * 追加内容块，并合并相邻的两段思考：被（被滤除的）工具块打断的推理本是
 * 连续的一段（对照官方 app 每轮一个 Thinking 块）。隔 text/subagent/Edit-Write
 * 折叠行不合并（编辑行是时间线事件，非可滤除块）。
 * 分页续接（ChatPagination.stitchContinuation）也复用本函数，保证跨页缝上的
 * 两段思考合并成同一张卡。
 */
export function pushMergedBlocks(target: ContentBlock[], incoming: ContentBlock[]): void {
  for (let k = 0; k < incoming.length; k++) {
    const cb: ContentBlock = incoming[k];
    const prev: ContentBlock | undefined = target[target.length - 1];
    if (cb instanceof ThinkingBlock && prev instanceof ThinkingBlock) {
      prev.text = prev.text === '' ? cb.text : `${prev.text}\n${cb.text}`;
      continue;
    }
    target.push(cb);
  }
}

/** 历史行 → ChatMessage（消息 id 每次重新生成；role 'claude' → 'assistant'）。 */
export function itemsToChatMessages(items: ChatMessageItem[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < items.length; i++) {
    const item: ChatMessageItem = items[i];
    // JSON 边界防御：坏行（形状异常）跳过，不让单条脏数据中断整页历史
    if (!Array.isArray(item.blocks)) {
      continue;
    }
    const m: ChatMessage = new ChatMessage();
    m.id = uuid();
    m.role = item.role === 'claude' ? 'assistant' : item.role;
    m.timestamp = item.timestamp;
    const blocks: ContentBlock[] = [];
    for (let j = 0; j < item.blocks.length; j++) {
      pushMergedBlocks(
        blocks,
        historyBlockToContentBlocks(item.blocks[j], item.role === 'user')
      );
    }
    m.blocks = blocks;
    // 子会话卡片整条消息 role = system（与实时路径 ChatMessage.subsession 同形）
    if (m.isSubsessionCard()) {
      m.role = 'system';
    }
    out.push(m);
  }
  return foldThinkingMessages(out);
}

/** 这条消息是否「整条只由思考块组成」（可并入上一条思考组）。 */
function isThinkingOnly(m: ChatMessage): boolean {
  if (m.role !== 'assistant' || m.streaming || m.blocks.length === 0) {
    return false;
  }
  for (let i = 0; i < m.blocks.length; i++) {
    const b: ContentBlock = m.blocks[i];
    if (!(b instanceof ThinkingBlock) || b.text === '') {
      return false;
    }
  }
  return true;
}

/**
 * 连续只含思考的消息并成一条（历史里一次推理可能被切成多条行）。
 *
 * 为什么不并文本：并成一条 `ThinkingBlock` 会丢掉「几段」的结构，渲染层
 * 需要按段分隔展示（ThinkingCard 的「· N 段」）。这里只搬块、保留各段身份，
 * 时间沿用最早的那条；块引用不动，`@Trace` 增量照常驱动。
 */
export function foldThinkingMessages(msgs: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m: ChatMessage = msgs[i];
    const prev: ChatMessage | undefined = out[out.length - 1];
    if (prev !== undefined && prev.id !== m.id && isThinkingOnly(prev) && isThinkingOnly(m)) {
      prev.blocks = prev.blocks.concat(m.blocks);
      continue;
    }
    out.push(m);
  }
  return out;
}
