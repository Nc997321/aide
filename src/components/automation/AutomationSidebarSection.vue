<script setup lang="ts">
/** 侧栏「自动化」分区：分区树里的根分区之一（会话工作区树之下），
 *  大导航行范式——可折叠、右槽位 计数⇄⋯（⋯ = 新建任务菜单）、
 *  有任务在跑时亮呼吸点。数据全走 useAutomation 单例；
 *  选中任务 → 主区 AutomationDetail。 */
import { computed } from "vue";
import { useAutomation, scheduleText, shortTime } from "../../composables/useAutomation";
import { useTabOpeners } from "../../composables/useTabOpeners";
import { usePaneLayout } from "../../composables/usePaneLayout";
import { useContextMenu } from "../../composables/useContextMenu";
import { automationSectionMenuItems, automationTaskMenuItems } from "../../menus/contextMenus";
import SidebarSectionHead from "../SidebarSectionHead.vue";
import type { AutomationTask } from "../../api/automation";

const auto = useAutomation();
const openers = useTabOpeners();
const pl = usePaneLayout();
/** 高亮只跟「正在看的标签」走：自动化视图在前台才算选中（旧判据 view !== null 残留，
 *  视图改成中标签后没人重置它，切去聊天后任务行仍亮着）。 */
const viewActive = computed(() => pl.activeViewKind.value === "automation");
const { show } = useContextMenu();
/** 折叠态：父级可 v-model 接管（侧栏「全部折叠/展开」），不接管时是组件自己的本地态 */
const collapsed = defineModel<boolean>("collapsed", { default: false });

/** 导航行 ⋯：新建任务入口（与右键体系同一个 useContextMenu）。 */
function onSectionMenu(e: MouseEvent) {
  show(e.clientX, e.clientY, automationSectionMenuItems(() => { openers.openView("automation"); auto.openEditor(null); }));
}

/** 任务节点右键：Aide 自己的任务菜单（不是 WebView2 默认菜单）。 */
function onTaskMenu(e: MouseEvent, t: AutomationTask) {
  e.preventDefault();
  show(e.clientX, e.clientY, automationTaskMenuItems(t));
}

/** 节点第二行的状态摘要 */
function metaText(t: AutomationTask): string {
  if (t.lastRunStatus === "running") return "running";
  if (!t.enabled) return "已暂停";
  if (!t.lastRunAt) return "从未运行";
  const status = t.lastRunStatus === "failed" ? "失败" : t.lastRunStatus === "skipped" ? "跳过" : "成功";
  return `上次 ${shortTime(t.lastRunAt)} · ${status}`;
}
</script>

<template>
  <div class="auto-sec">
    <SidebarSectionHead
      label="自动化"
      :count="auto.state.tasks.length || undefined"
      :live="auto.state.runningIds.size > 0"
      live-title="有任务正在运行"
      :expanded="!collapsed"
      @toggle="collapsed = !collapsed"
      @menu="onSectionMenu"
    >
      <template #icon>
        <!-- 闹钟：定时任务的直觉符号（原闪电与「技能/AI 能力」的语义撞车） -->
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="13.5" r="7.5"/>
          <path d="M7 8L4.4 5.4"/>
          <path d="M17 8L19.6 5.4"/>
          <path d="M7.6 19.5L5.8 21.4"/>
          <path d="M16.4 19.5L18.2 21.4"/>
          <path d="M12 9.8V13.5l2.6 1.7"/>
        </svg>
      </template>
    </SidebarSectionHead>

    <!-- 任务节点（行式，与会话行同一语言） -->
    <div v-if="!collapsed" class="sec-children">
      <div v-if="auto.state.tasks.length === 0" class="sec-empty">
        还没有任务，点上方 ⋯ 新建一个定时助手
      </div>
      <div
        v-for="t in auto.state.tasks"
        :key="t.id"
        class="task-node"
        :class="{ on: auto.state.selectedTaskId === t.id && viewActive }"
        @click="openers.openView('automation'); auto.selectTask(t.id)"
        @contextmenu="onTaskMenu($event, t)"
      >
        <div class="r1">
          <span class="nm">{{ t.name }}<span v-if="!t.enabled" class="off">停</span></span>
          <span class="sched">{{ scheduleText(t.schedule) }}</span>
        </div>
        <div class="r2" :class="{ live: t.lastRunStatus === 'running' }">{{ metaText(t) }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.auto-sec {
  margin-top: 2px;
}

.sec-children {
  padding: 3px 0 6px;
  display: flex;
  flex-direction: column;
  /* 与会话分区同一语言（v3.1 层级修正方案A）：沿分区头 chevron 中轴（28px）
     右移 + 1px 引导线，任务节点是「自动化」的子级 */
  margin-left: 28px;
  border-left: 1px solid var(--aide-border-subtle);
}

.sec-empty {
  font-size: 11.5px;
  color: var(--aide-text-muted);
  padding: 10px 12px 10px 20px;
  margin: 3px 8px 0 7px;
  line-height: 1.6;
}

/* 行式任务节点：与会话行同一语言（20px 缩进 / 常态透明底跟侧栏底色 / 悬停淡底 / 选中 accent 竖条） */
.task-node {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px 10px 20px;
  margin: 3px 8px 0 7px;
  background: transparent;
  border-radius: var(--aide-radius-md);
  cursor: pointer;
  transition: background var(--aide-ease-t);
}
.task-node:hover {
  background: var(--aide-surface-hover);
}
.task-node.on {
  background: var(--aide-accent-subtle);
}
.task-node.on::before {
  content: "";
  position: absolute;
  left: 12px;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 2px;
  background: var(--aide-accent);
}

.r1 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.nm {
  font-size: 13px;
  font-weight: 600;
  color: var(--aide-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.nm .off {
  color: var(--aide-text-muted);
  font-weight: 400;
  font-size: 10px;
  margin-left: 4px;
}
.sched {
  font-size: 10.5px;
  color: var(--aide-text-muted);
  font-family: "Cascadia Code", "Consolas", monospace;
  flex-shrink: 0;
}
.r2 {
  font-size: 11.5px;
  color: var(--aide-text-muted);
  /* meta 行左缘与标题左缘对齐（任务节点 padding-left=20px） */
  padding-left: 0;
  line-height: 1.45;
}
.r2.live {
  color: var(--aide-info);
}
</style>
