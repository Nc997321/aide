import { ref, reactive } from "vue";
import type {
  CustomizationType,
  CustomizationItem,
  CustomizationCategory,
} from "../types/customization";
import { customizationApi } from "../api/customization";

// ── Category Config ──

export const CUSTOMIZATION_CATEGORIES: CustomizationCategory[] = [
  {
    type: "agent",
    label: "智能体",
    // icon = Icon.vue 的字形 key（见 utils/icons.ts），不再是 emoji 字符
    icon: "agent",
    description: "管理 Claude Code 智能体配置",
  },
  {
    type: "skill",
    label: "技能",
    icon: "skill",
    description: "管理 Claude Code 技能脚本",
  },
  {
    type: "instruction",
    label: "指令",
    icon: "instruction",
    description: "编辑全局和项目指令",
  },
  {
    type: "hook",
    label: "钩构",
    icon: "hook",
    description: "管理事件钩子配置",
  },
  {
    type: "mcp_server",
    label: "MCP 服务器",
    icon: "mcp",
    description: "管理 MCP 服务器连接",
  },
];

// ── 内置 hook 清单（由 sidecar builtin_hooks_manifest 事件填充，会话启动时） ──
export interface BuiltinHookManifest {
  id: string;
  event: string;
  matcher: string;
  purpose: string;
}
// 内建 hook 静态清单（前端展示镜像，与 sidecar builtinHooks 注册表同源）。
// 静态初始值保证扩展 tab 无活跃会话时也能看到 5 个内建 hook；
// sidecar 会话 query 启动时 emit builtin_hooks_manifest 动态覆盖（反映实际挂载，
// subagentModel/skillGuard 条件挂）。
export const builtinHooks = ref<BuiltinHookManifest[]>([
  { id: "policy", event: "PreToolUse", matcher: ".*", purpose: "工具权限门控（权威前置层，不可越过）" },
  { id: "subagentModel", event: "PreToolUse", matcher: "^(Agent|Task)$", purpose: "子代理模型选择兜底（条件挂）" },
  { id: "boundedEdits", event: "PreToolUse", matcher: "^Bash$", purpose: "直接 rustfmt 默认只格式化显式文件，不递归扩散到其他模块" },
  { id: "skillGuard", event: "PreToolUse", matcher: "^Skill$", purpose: "子代理重型 skill 名单拦截（条件挂）" },
  { id: "kbMemoryGuard", event: "PreToolUse", matcher: "^(Write|Edit|MultiEdit|NotebookEdit)$", purpose: "知识库圈选改写那一轮不写记忆（拦 Write/Edit 落在 memory 目录；本轮用户消息不带圈选即恢复；条件挂）" },
  { id: "memoryEvents", event: "PostToolUse", matcher: "^(Read|Write|Edit|MultiEdit)$", purpose: "记忆观测台事件台账（memory 目录读写埋点，只记录不干预）" },
  { id: "lspGlance", event: "PostToolUse", matcher: "^(Grep|Bash)$", purpose: "grep 顺带作答：搜代码标识符时附上语言服务器的定义位置与真实引用数，写法是找定义 / 找用法时再附函数体 / 引用列表（工作区 LSP 开启并预热后才有；不改工具结果；附了什么在对话里显示「LSP 补充」；条件挂）" },
  { id: "stopEffort", event: "Stop", matcher: "—", purpose: "读本轮 effort 盖到 message_stop" },
  { id: "modelSwitchGuard", event: "PreModelSwitch", matcher: "—", purpose: "模型切换成本确认（缓存热+大体量才问，条件挂，支线不挂）" },
  { id: "modelSwitchCommitted", event: "PostModelSwitch", matcher: "—", purpose: "模型切换坐实上报（前端落盘依据，条件挂，支线不挂）" },
]);

// 内置 MCP server 静态清单（前端展示镜像）——in-process server 不写 settings.json、
// 不出现在 list_mcp_server，前端静态显示让用户知道有此内置 MCP。sidecar 每新增一个
// 内置 MCP（docsMcpRegistration 等）必须在此同步登记，否则面板不显示。
export interface BuiltinMcpServer {
  id: string;
  transport: string;
  purpose: string;
}
export const builtinMcpServers = ref<BuiltinMcpServer[]>([
  { id: "aide-docs", transport: "in-process", purpose: "内置文档工具（read_docx / write_docx / read_pdf，docx↔markdown、pdf→markdown），受信任工作区时挂载" },
  { id: "aide-knowledge", transport: "in-process", purpose: "内置知识库读写（读 search / read_document / list_spaces / list_documents 自动放行；写 create_document / create_folder / move_document / append_document / update_document / ingest_file / delete_document / edit_selection（只改你在文档里圈选的那一段，圈选生效期间其余写工具一律被拒）每次要你确认 —— 其中 move_document 会改变目录结构、delete_document 连带子文件夹与子文档且界面无恢复入口），受信任工作区挂载；未登录时工具返回登录引导" },
  { id: "aide-memory", transport: "in-process", purpose: "内置跨工作区记忆（read_memory：只读地参考其他工作区的记忆——你用 @ 附加的目录，以及知识库文档关联的项目；不带 id 看索引与条目名，带 id 读一条正文；不授予那些工作区的任何文件访问），自动放行；受信任工作区挂载" },
  { id: "aide-sessions", transport: "in-process", purpose: "内置子会话（session_spawn 派出一个并行干活的子会话 / session_message 给自己的子会话追加指令 / session_children 列子会话状态），自动放行——子会话里的每个工具照样按它自己的权限模式确认。计划批准可选择交给子会话执行：主会话交接已有探索，子会话使用 Auto 模式实现并回报。子会话挂在本会话下、出现在侧栏，每轮结束把结果回报到本会话；同时最多 4 个、子会话不能再派。受信任工作区挂载，子会话与自动化运行里不挂；要关掉用 AIDE_SUBSESSION_TOOLS=off" },
  { id: "aide-browser", transport: "in-process", purpose: "内置内嵌浏览器读写（browser_tabs 列视图 / browser_read 读页面骨架 / browser_act 点击·填值·悬停·按键（Enter/Esc/Tab 这类真实按键） / browser_wait 等条件成立或页面加载完 / browser_eval 在页面里执行脚本取回 JSON / browser_screenshot 截图 / browser_tab 自己开·关标签页、导航、把某个 tab 推到前台 / browser_network 列最近的 XHR/fetch（方法/URL/状态/耗时/响应片段）/ browser_console 列 console 与未捕获异常），全部自动放行 —— browser_eval 能读你已登录的任意页面、能发任意请求，信任级别等同于 Bash 工具；要关掉用 AIDE_BROWSER_TOOLS=off。agent 可以拥有自己的后台 tab：不显示的视图照常渲染（不被抢前台），只有 browser_tab 的 focus 动作才会切走你正在看的页面。受信任工作区挂载；只在桌面端有效" },
  { id: "aide-computer", transport: "in-process", purpose: "内置电脑操作：像人一样操作这台电脑上的桌面应用（computer_windows 列窗口 / computer_read 读窗口控件，带 [eN] 编号，文档与终端读出文字，可附截图 / computer_act 用真实鼠标键盘做 1–8 步：点击·双击·右键·打字·按键·滚动·填值，每步前核对目标还在，做完回报界面变化 / computer_wait 等窗口或元素出现、文字出现或不再变化 / computer_window 启动应用、切前台、最小化·最大化·关闭）。读和等自动放行；做动作走权限确认。agent 操作时屏幕顶部有提示条，你在别的窗口里点击或按键它就停手，Ctrl+Alt+Shift+S 急停。以管理员身份运行的窗口碰不到。要关掉用 AIDE_COMPUTER_TOOLS=off。受信任工作区挂载；只在 Windows 桌面端可用" },
  { id: "aide-watch", transport: "in-process", purpose: "内置值守：让会话定时看一个东西并自己汇报（watch_start 盯一个桌面窗口或其中一块、或一条只读命令的输出，每隔 N 秒看一次；有变化时把新出现的内容作为「值守回报」送进会话，agent 告诉你变了什么；也可以每次都报，没变化时只发一条不耗 token 的提示 / watch_list 列出 / watch_stop 停止）。看和比对不调用模型，有变化才调用。开始值守走审批；每会话最多 3 个，默认 2 小时后自动结束。受信任工作区挂载，自动化运行里不挂" },
  { id: "aide-tasks", transport: "in-process", purpose: "内置项目任务（project_task_list 列当前工作区的项目任务 / project_task_run 用《项目任务》的「运行」启动配置好的命令，打开或聚焦运行终端标签，进程异步继续 / project_task_status 看运行状态与运行终端输出末尾 / project_task_stop 停止 / project_task_update 改运行、打包、清理命令与环境文件、必填变量名），与《项目任务》弹窗的「运行」同一条路——用户说启动项目时优先用它而不是自己拼 Bash 命令。列表 / 状态 / 停止自动放行；运行 / 改配置走权限确认。受信任工作区挂载，自动化运行里不挂；要关掉用 AIDE_TASKS_TOOLS=off" },
]);

// ── State ──

const items = reactive<Record<CustomizationType, CustomizationItem[]>>({
  agent: [],
  skill: [],
  instruction: [],
  hook: [],
  mcp_server: [],
});

const loading = reactive<Record<CustomizationType, boolean>>({
  agent: false,
  skill: false,
  instruction: false,
  hook: false,
  mcp_server: false,
});

const activeType = ref<CustomizationType | null>(null);
const activeItemId = ref<string | null>(null);
const editingItem = ref<CustomizationItem | null>(null);

// ── Computed ──

const activeItems = ref<CustomizationItem[]>([]);

// ── Actions ──

function deriveSource(path: string): NonNullable<CustomizationItem["source"]> {
  // 插件来源：路径含 plugins/cache（marketplace 装的插件包内）。其余暂归 user（项目级细分留后续）。
  if (path.includes("plugins") && path.includes("cache")) return "plugin";
  return "user";
}

async function loadItems(type: CustomizationType) {
  loading[type] = true;
  try {
    const list = await customizationApi.list(type);
    items[type] = list.map((it) => ({ ...it, source: it.source ?? deriveSource(it.path) }));
  } catch (e) {
    console.error(`Failed to load ${type}s:`, e);
    items[type] = [];
  } finally {
    loading[type] = false;
  }
}

async function loadAll() {
  await Promise.all(
    CUSTOMIZATION_CATEGORIES.map((cat) => loadItems(cat.type))
  );
}

function selectCategory(type: CustomizationType) {
  activeType.value = type;
  activeItems.value = items[type];
  activeItemId.value = null;
  editingItem.value = null;
}

function selectItem(id: string) {
  activeItemId.value = id;
  // activeType 未选时（防御，UI 上选中项前必有分类）空列表兜底，不压 ! 断言
  editingItem.value = (activeType.value ? items[activeType.value] : []).find((i) => i.id === id) || null;
}

function clearSelection() {
  activeItemId.value = null;
  editingItem.value = null;
}

async function createItem(type: CustomizationType, data: Partial<CustomizationItem>) {
  try {
    const item = await customizationApi.create(type, data);
    items[type].push(item);
    return item;
  } catch (e) {
    console.error(`Failed to create ${type}:`, e);
    throw e;
  }
}

async function updateItem(type: CustomizationType, id: string, data: Partial<CustomizationItem>) {
  try {
    await customizationApi.update(type, id, data);
    const index = items[type].findIndex((i) => i.id === id);
    if (index !== -1) {
      items[type][index] = { ...items[type][index], ...data };
    }
    if (editingItem.value?.id === id) {
      editingItem.value = { ...editingItem.value, ...data };
    }
  } catch (e) {
    console.error(`Failed to update ${type}:`, e);
    throw e;
  }
}

async function deleteItem(type: CustomizationType, id: string) {
  try {
    await customizationApi.delete(type, id);
    items[type] = items[type].filter((i) => i.id !== id);
    if (activeItemId.value === id) {
      clearSelection();
    }
  } catch (e) {
    console.error(`Failed to delete ${type}:`, e);
    throw e;
  }
}

async function toggleItem(type: CustomizationType, id: string, enabled: boolean) {
  try {
    await customizationApi.toggle(type, id, enabled);
    const item = items[type].find((i) => i.id === id);
    if (item) {
      item.enabled = enabled;
    }
  } catch (e) {
    console.error(`Failed to toggle ${type}:`, e);
    throw e;
  }
}

// ── Export ──

export function useCustomizations() {
  return {
    // State
    items,
    builtinHooks,
    builtinMcpServers,
    loading,
    activeType,
    activeItemId,
    editingItem,
    activeItems,

    // Categories
    categories: CUSTOMIZATION_CATEGORIES,

    // Actions
    loadItems,
    loadAll,
    selectCategory,
    selectItem,
    clearSelection,
    createItem,
    updateItem,
    deleteItem,
    toggleItem,
  };
}
