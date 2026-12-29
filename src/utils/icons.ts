/**
 * 铜线图标字形库（面板图标系统 · 方案甲「墨线」）。
 *
 * 每个条目是 viewBox 0 0 16 16 的内嵌 SVG 片段（path / circle / rect），由
 * `components/Icon.vue` 包成完整 <svg> 统一渲染。纯数据层，不依赖 Vue。
 *
 * 寓意：不用 emoji 默认，每个字形扣它的语义——
 *   general   滑块      通用设置=调参（不用齿轮）
 *   model     神经网    模型=分层的网络（不用大脑 emoji）
 *   extension 拼图块    扩展互相咬合拼入主程序
 *   market    购物袋    市场=取货
 *   agent     节点图    中心节点派发子节点=agent 派生子任务
 *   skill     闪电      技能=一种能力/招式
 *   instruction 文档    指令=写下的条文
 *   hook      鱼钩      字面即 hook，把回调钩住
 *   mcp       插头      接入外部工具服务=插上即连
 *   task-pending / task-run / task-done   任务三态
 *   bracket   方括号    SubagentCallBlock 节点同形，跨表面呼应子代理来源
 *   close / back / reset / warning / cursor 内联控件
 *
 * 渲染约定：所有 stroke 由 Icon.vue 统一设为铜色 var(--aide-accent)；
 *   .f 子元素填充铜色（实心部件）；.k 子元素填充底色（在铜块上刻反色细节）。
 */
export const GLYPHS: Record<string, string> = {
  // ── 设置导航 ──
  general: '<path d="M2.5 5h11M2.5 11h11"/><circle cx="10" cy="5" r="1.7" class="f"/><circle cx="6" cy="11" r="1.7" class="f"/>',
  model: '<path d="M3.5 8L8 4.5M3.5 8L8 11.5M8 4.5L12.5 8M8 11.5L12.5 8"/><circle cx="3.5" cy="8" r="1.5" class="f"/><circle cx="8" cy="4.5" r="1.5" class="f"/><circle cx="8" cy="11.5" r="1.5" class="f"/><circle cx="12.5" cy="8" r="1.5" class="f"/>',
  extension: '<path d="M2 2H14V6a2 2 0 0 1 0 4V14H2V10a2 2 0 0 1 0 -4Z"/>',
  market: '<path d="M3.5 6h9l-1 8h-7z"/><path d="M5.5 6V4.5a2.5 2.5 0 0 1 5 0V6"/>',
  /** 信息圈：关于页（圆圈内刻 i，与 warning 同族的点线结构） */
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.4V11.2"/><circle cx="8" cy="5.1" r="0.55" class="f"/>',
  // ── 扩展分类 ──
  agent: '<path d="M8 8L3.8 4.5M8 8L3.8 11.5M8 8L12.5 8"/><circle cx="8" cy="8" r="1.8" class="f"/><circle cx="3.8" cy="4.5" r="1.3" class="f"/><circle cx="3.8" cy="11.5" r="1.3" class="f"/><circle cx="12.5" cy="8" r="1.3" class="f"/>',
  skill: '<path d="M9 2L4 9h3.5L7 14l5-7H8.5Z" class="f"/>',
  instruction: '<path d="M3 2H8.5L12 5.5V14H3Z"/><path d="M8.5 2V5.5H12"/><path d="M5 8H9.5M5 10H9.5M5 12H7.5"/>',
  hook: '<path d="M8 3.5V10a3 3 0 0 1 -3.3 -3.3"/><path d="M4.7 6.7L3 5.2"/><circle cx="8" cy="3" r="1.2"/>',
  mcp: '<path d="M6 3.5H10V8H6Z"/><path d="M6.6 8V12.6M9.4 8V12.6"/>',
  // ── 任务三态 ──
  "task-pending": '<rect x="3" y="3" width="10" height="10" rx="2.5"/>',
  "task-run": '<circle cx="8" cy="8" r="3" class="f"/>',
  "task-done": '<rect x="3" y="3" width="10" height="10" rx="2.5" class="f"/><path d="M5.4 8.2L7 9.8L10.6 5.8" class="k"/>',
  // ── 子代理来源徽章：与 SubagentCallBlock 方括号节点同形 ──
  bracket: '<path d="M6 2H3.5V14H6"/>',
  // ── 内联控件 ──
  close: '<path d="M4 4L12 12M12 4L4 12"/>',
  back: '<path d="M13 8H4M4 8L7 5M4 8L7 11"/>',
  /** 循环箭头：观测台「刷新」按钮。半弧 + 端点 V 形箭头，双向组成回环观感 */
  refresh:
    '<path d="M3.5 8a4.5 4.5 0 0 1 8.8 -1.4"/>' +
    '<path d="M10.7 4.7l1.6 2 -2.1 .9"/>' +
    '<path d="M12.5 8a4.5 4.5 0 0 1 -8.8 1.4"/>' +
    '<path d="M5.3 11.3l-1.6 -2 2.1 -.9"/>',
  /** 向下箭头：回到底部 */
  "arrow-down": '<path d="M8 3v10M8 13l-4.5-4.5M8 13l4.5-4.5"/>',
  "arrow-up-left": '<path d="M12 12L4.5 4.5M4.5 4.5v6M4.5 4.5h6"/>',
  /** 回车键：发送按钮 */
  enter: '<path d="M12.5 3.5v4.5a1.5 1.5 0 0 1 -1.5 1.5H4"/><path d="M6.5 7L4 9.5L6.5 12"/>',
  reset: '<path d="M4 8A4 4 0 1 1 4 4"/><path d="M2.6 5.4L4 4L5.4 5.4"/>',
  warning: '<path d="M8 2.5L14 13H2Z"/><path d="M8 6.2V9.6"/><circle cx="8" cy="11.4" r="0.55" class="f"/>',
  cursor: '<path d="M3.5 3L3.5 12.5L6 10L8 14L9.4 13.5L7.4 9.5L11 9.5Z" class="f"/>',
  // ── provider 字形选择器（供应商"头像"用）──
  /** 芯片：模型供应商=后端，IC 芯片 + 四脚（默认） */
  provider: '<path d="M5 5h6v6h-6z"/><path d="M8 5V3M8 11v2M5 8H3M11 8h2"/>',
  /** 立方体：一个打包好的模型 */
  cube: '<path d="M8 3L12.5 5.5L8 8L3.5 5.5Z"/><path d="M3.5 5.5V10.5M12.5 5.5V10.5M8 8V13M3.5 10.5L8 13L12.5 10.5"/>',
  /** 地球：网络/API 端点 */
  globe: '<circle cx="8" cy="8" r="5"/><path d="M8 3a2.5 5 0 0 0 0 10a2.5 5 0 0 0 0-10Z"/><path d="M3.2 8h9.6"/>',
  /** 钥匙：API key / 接入凭证 */
  key: '<circle cx="4.5" cy="8" r="2.3"/><path d="M6.8 8H13"/><path d="M10 8v2M12.5 8v2"/>',
  /** 服务器：堆叠的服务器单元 + 指示灯 */
  server: '<rect x="3" y="3.5" width="10" height="3.5" rx="1"/><rect x="3" y="9" width="10" height="3.5" rx="1"/><circle cx="11" cy="5.25" r="0.7" class="f"/><circle cx="11" cy="10.75" r="0.7" class="f"/>',
  /** 火花：AI 能力（区别于技能的闪电） */
  spark: '<path d="M8 2L9 6.8L14 8L9 9.2L8 14L7 9.2L2 8L7 6.8Z" class="f"/>',
  /** 头脑：记忆观测台（左右两半球 + 四条脑沟）。24 网格的 lucide brain 等比缩到 16 网格 */
  brain:
    '<path d="M8 3.3a2 2 0 1 0-4 .1 2.7 2.7 0 0 0-1.68 3.85 2.7 2.7 0 0 0 .37 4.39A2.7 2.7 0 1 0 8 12Z"/>' +
    '<path d="M8 3.3a2 2 0 1 1 4 .1 2.7 2.7 0 0 1 1.68 3.85 2.7 2.7 0 0 1-.37 4.39A2.7 2.7 0 1 1 8 12Z"/>' +
    '<path d="M10 8.7a3 3 0 0 0-.94 1.85"/><path d="M6 8.7a3 3 0 0 1-.94 1.85"/>' +
    '<path d="M12 6.1a3 3 0 0 1 0 3.83"/><path d="M4 6.1a3 3 0 0 0 0 3.83"/>',
  // ── 搜索结果类型 ──
  /** 会话：聊天气泡 */
  session: '<path d="M3.5 3.5h9a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1H6l-2 2v-2H3.5a1 1 0 0 1 -1-1V4.5a1 1 0 0 1 1-1z"/>',
  /** 文件：带折角的页面 */
  file: '<path d="M4 2.5h5l3 3v8h-8z"/><path d="M9 2.5v3h3"/>',
  /** 收藏夹目录：文件夹（带页签的直角轮廓，与 file / link 同族） */
  folder: '<path d="M2.5 12.5V4.3h4l1.3 1.7h5.7v6.5z"/>',
  sidebar: '<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M6.5 3v10"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  /** 子会话：主干上分出一枝（派出去的活） */
  subsession: '<circle cx="4.5" cy="3.5" r="1.3"/><circle cx="4.5" cy="12.5" r="1.3"/><circle cx="11.5" cy="8" r="1.3"/><path d="M4.5 4.8v6.4M4.5 5.5c0 1.8 1.2 2.5 3 2.5h2.7"/>',
  /** 引用：几行文字 + 一个指向输入框的小箭头 */
  quote: '<path d="M2.5 4.5h11M2.5 8h7M2.5 11.5h4.5"/><path d="M11 10l2.5 1.5L11 13"/>',
  more: '<circle cx="4" cy="8" r="0.9" class="f"/><circle cx="8" cy="8" r="0.9" class="f"/><circle cx="12" cy="8" r="0.9" class="f"/>',
  star: '<path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 1.9.7-4.1-3-2.9 4.1-.6Z"/>',
  history: '<path d="M2.5 3.5v3h3M2.5 6.5a5.5 5.5 0 1 1 .8 5M8 4.8v3.5l2 1.2"/>',
  film: '<rect x="2.5" y="2" width="11" height="12" rx="1.5"/><path d="M5.3 2v12M10.7 2v12M2.5 5.3h11M2.5 10.7h11"/>',
  cut: '<circle cx="4" cy="4" r="2"/><circle cx="4" cy="12" r="2"/><path d="m5.4 5.4 8 8M5.4 10.6 13.4 2.6"/>',
  play: '<rect x="2" y="3.5" width="12" height="9" rx="1.8"/><path d="m6.5 5.5 4 2.5-4 2.5Z"/>',
  // 折叠箭头。默认朝右（折叠态），展开时用 CSS 转 90° 指向下——
  // 一个字形两种状态，省掉两个几乎一样的路径
  caret: '<path d="M6.5 4L10.5 8L6.5 12"/>',
  /** 链接：跳转到定义（精确结构匹配） */
  tag: '<path d="M2.5 8.2V3.5h4.7l6.3 6.3-4.7 4.7z"/><circle cx="5.3" cy="6.3" r="0.9" class="f"/>',
  link: '<rect x="2.5" y="5" width="7" height="4.5" rx="2.25"/><rect x="6.5" y="6.5" width="7" height="4.5" rx="2.25"/>',
  /** 搜索：放大镜（语义匹配） */
  search: '<circle cx="6.5" cy="6.5" r="3.8"/><path d="M9.2 9.2L13 13"/>',
  // ── marketplace 空态 ──
  /** 包裹：marketplace 空态（无可用插件） */
  package: '<path d="M8 2.5L13 5v6L8 13.5L3 11V5z"/><path d="M3 5l5 2.5 5-2.5M8 7.5v6"/>',
  /** 咖啡杯：JDK / Java（双关——Java 即咖啡） */
  java: '<path d="M4.5 6H11l-0.5 7a1 1 0 0 1-1 0.9H6a1 1 0 0 1-1-0.9Z"/><path d="M11 7.5h1.3a1.4 1.4 0 0 1 0 2.8H11"/><path d="M6.4 4.2c-.5-.5-.5-1.2 0-1.9M8.4 4.2c-.5-.5-.5-1.2 0-1.9"/>',
  // ── 中标签 / 窄标签（命令面板与标签共用语义）──
  /** 终端：屏幕框 + 提示符 */
  terminal: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.8"/><path d="m4.6 6.4 2 1.7-2 1.7M8.4 10h3"/>',
  /** 变更：文档 + 三行 */
  changes: '<rect x="3" y="2.2" width="10" height="11.6" rx="1.6"/><path d="M5.5 5.6h5M5.5 8h5M5.5 10.4h3"/>',
  /** Git：分支提交图 */
  git: '<circle cx="5" cy="3.6" r="1.6"/><circle cx="5" cy="12.4" r="1.6"/><circle cx="11" cy="6.4" r="1.6"/><path d="M5 5.2v5.6M11 8v.6c0 1.6-2 1.8-3.4 2.2"/>',
  /** 权限：盾牌 */
  permissions: '<path d="M8 2.2 12.6 4v3.8c0 2.8-1.9 4.8-4.6 5.9-2.7-1.1-4.6-3.1-4.6-5.9V4L8 2.2Z"/>',
  /** 调用层级：上下折返箭头 */
  callhierarchy: '<path d="M11.3 2.5v4h-4"/><path d="M4.7 13.5v-4h4"/><path d="M11.3 6.5c0 3.2-2 5-6.6 5"/>',
  /** 资料库：书架三册 */
  kb: '<path d="M3 2.5h10v11H3z"/><path d="M5.3 6.5v7M8 6.5v7M10.7 5.4v8.1"/>',
  /** 自动化：闹钟（定时任务的直觉符号） */
  automation: '<circle cx="8" cy="9" r="5"/><path d="M4.9 5.3 3.2 3.7M11.1 5.3l1.7-1.6"/><path d="M5.2 13.2l-1 1.2M10.8 13.2l1 1.2"/><path d="M8 6.6V9l1.8 1.2"/>',
  /** 应用：四格 */
  app: '<rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.2"/><rect x="9" y="2.2" width="4.8" height="4.8" rx="1.2"/><rect x="2.2" y="9" width="4.8" height="4.8" rx="1.2"/><rect x="9" y="9" width="4.8" height="4.8" rx="1.2"/>',
  // ── 右键菜单（ContextMenu）──
  /** 重命名 / 编辑：铅笔 */
  edit: '<path d="M10.6 2.8l2.6 2.6L5.4 13.2l-3.3.7.7-3.3z"/><path d="M9.2 4.2l2.6 2.6"/>',
  /** 删除：垃圾桶 */
  trash: '<path d="M3 4.5h10"/><path d="M6.2 4.5V3h3.6v1.5"/><path d="M4.3 4.5l.6 8.4a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.6-8.4"/><path d="M6.5 7.2v4M9.5 7.2v4"/>',
  /** 复制：两张叠页 */
  copy: '<rect x="5.5" y="5" width="7.5" height="8.5" rx="1.2"/><path d="M3.5 10.7V3.7a1.2 1.2 0 0 1 1.2-1.2h5.6"/>',
  /** 粘贴：剪贴板 + 两行 */
  paste: '<rect x="3.2" y="3.5" width="9.6" height="10" rx="1.3"/><path d="M6 3.5v-.7h4v.7"/><path d="M5.8 7.3h4.4M5.8 10h4.4"/>',
  /** 在文件资源管理器中打开：展开的文件夹 */
  "folder-open": '<path d="M2.5 12.5V4.3h4l1.3 1.7h4.4a1 1 0 0 1 1 1v1"/><path d="M2.5 12.5l1.7-4.6h9.3l-1.7 4.6z"/>',
  /** 外部打开：方框 + 向右上箭头 */
  external: '<path d="M9.2 2.5h4.3v4.3"/><path d="M13.5 2.5L7.8 8.2"/><path d="M12 9.8v2.7a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.2a1 1 0 0 1 1-1H6.5"/>',
  /** 新建文件：带折角的页 + 加号 */
  "file-plus": '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/><path d="M8 8v3.6M6.2 9.8h3.6"/>',
  /** 新建文件夹 / 新建项目：文件夹 + 加号 */
  "folder-plus": '<path d="M2.5 12.5V4.3h4l1.3 1.7h5.7v6.5z"/><path d="M8 8v3.2M6.4 9.6h3.2"/>',
  /** 上传：向上箭头 + 托盘 */
  upload: '<path d="M8 10.5V3.2M8 3.2L5.2 6M8 3.2L10.8 6"/><path d="M3 10.8v1.7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1.7"/>',
  /** 在新标签页打开：带顶栏的窗口 + 加号 */
  "tab-new": '<rect x="2.2" y="3" width="11.6" height="10" rx="1.6"/><path d="M2.2 6.2h11.6"/><path d="M8 8.2v3.2M6.4 9.8h3.2"/>',
  /** 向右侧分屏：窗口竖切 */
  "split-right": '<rect x="2.2" y="3" width="11.6" height="10" rx="1.6"/><path d="M8 3v10"/>',
  /** 向下方分屏：窗口横切 */
  "split-down": '<rect x="2.2" y="3" width="11.6" height="10" rx="1.6"/><path d="M2.2 8h11.6"/>',
  /** 关闭其他：前后叠放的两个窗口 */
  "close-others": '<rect x="2.5" y="5" width="8" height="8" rx="1.3"/><path d="M5.5 5V3.8a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1.2"/>',
  /** 接续到新会话：气泡 + 引出箭头 */
  handoff: '<path d="M3.5 3.5h6.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H6l-2 2v-2H3.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/><path d="M11.5 8h3M12.8 6.7L14.5 8l-1.7 1.3"/>',
  /** 移动：文件夹 + 向右箭头 */
  move: '<path d="M2.5 12.5V4.3h4l1.3 1.7h5.7v6.5z"/><path d="M5.8 9.6h4.6M8.6 7.8l1.8 1.8-1.8 1.8"/>',
  /** 全选：虚线框 + 勾 */
  "select-all": '<rect x="2.5" y="2.5" width="11" height="11" rx="1.6" stroke-dasharray="2.2 1.8"/><path d="M5.2 8.2L7.1 10.1L10.8 5.6"/>',
  /** 格式化：三行文字 + 星光 */
  format: '<path d="M2.5 4h11M2.5 8h6.5M2.5 11.5h4.5"/><path d="M11.3 8.3l.9 2 2 1-2 1-.9 2-1-2-2-1 2-1z" class="f"/>',
  /** 保存：向下箭头 + 托盘 */
  save: '<path d="M8 2.8v7M8 9.8L5.5 7.3M8 9.8l2.5-2.5"/><path d="M3 10.8v1.7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1.7"/>',
  /** 置顶：图钉 */
  pin: '<path d="M5.6 2.5h4.8l-.5 3.1 1.6 1.6v1.1H4.5V7.2l1.6-1.6z"/><path d="M8 8.3v5.2"/>',
};

/** provider 图标选择器可选的字形（供应商"头像"候选集） */
export const PROVIDER_GLYPHS = ["provider", "cube", "globe", "key", "server", "spark"] as const;

/** 字形是否存在（未知 name 渲染为空，不报错——便于扩展分类等数据驱动的 key 容错） */
export function hasGlyph(name: string): boolean {
  return name in GLYPHS;
}