<script setup lang="ts">
/**
 * 输入框左侧的 `＋` 菜单（单行输入框，2026-10-16）：把散在框里框外的入口收成一个可见菜单。
 * 键盘直接输 `@` `/`、粘贴 / 拖入文件的行为都不变——菜单只是让这些能力看得见。
 *
 * 只发事件，动作由 ChatInputBox 落实（文件走既有的暂存 / 附件管线，@ 与 / 走既有补全）。
 * 「顺便问一下」在发送按钮的悬停列表里、上下文与用量在环形图上，这里不重复（2026-10-17）。
 * 「新建子会话」只在能派的会话里出现（分隔线下），满额时置灰并写明原因。
 */
import { computed, ref } from "vue";
import Icon from "../Icon.vue";
import ComposerPopover from "./ComposerPopover.vue";
import type { PlusAction } from "./composerPlus";
import { useApps } from "../../composables/useApps";
import { hasWorkspacePermissions } from "../../composables/useTabOpeners";

const props = defineProps<{
  chatOnly?: boolean;
  subsession?: { running: number; max: number } | null;
  /** 已有会话才显示「打开」分组（终端/页面/文件树/变更/Git/应用入口）；新会话页只留输入三项 */
  canOpen?: boolean;
  /** 当前上下文是否有工作区（纯聊天/无工作区时隐藏文件树与 Git；日常有日常目录，不隐藏） */
  workspaceAvailable?: boolean;
}>();
const emit = defineEmits<{ pick: [action: PlusAction] }>();

const { apps, icons } = useApps();

const OPEN_ITEMS = [
  { kind: "terminal", label: "终端", needsWs: false, icon: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.8" stroke="currentColor" stroke-width="1.2"/><path d="m4.6 6.4 2 1.7-2 1.7M8.4 10h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>' },
  { kind: "page", label: "页面", needsWs: false, icon: '<circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.4c1.7 1.5 2.6 3.4 2.6 5.6S9.7 12.1 8 13.6C6.3 12.1 5.4 10.2 5.4 8S6.3 3.9 8 2.4Z" stroke="currentColor" stroke-width="1.1"/>' },
  { kind: "files", label: "文件树", needsWs: true, icon: '<path d="M2.4 4.4A1.4 1.4 0 0 1 3.8 3h2.5l1.3 1.5h4.6a1.4 1.4 0 0 1 1.4 1.4v5.7a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4V4.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>' },
  { kind: "changes", label: "变更", needsWs: false, icon: '<rect x="3" y="2.2" width="10" height="11.6" rx="1.6" stroke="currentColor" stroke-width="1.2"/><path d="M5.5 5.6h5M5.5 8h5M5.5 10.4h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>' },
  { kind: "git", label: "Git", needsWs: true, icon: '<circle cx="5" cy="3.6" r="1.6" stroke="currentColor" stroke-width="1.2"/><circle cx="5" cy="12.4" r="1.6" stroke="currentColor" stroke-width="1.2"/><circle cx="11" cy="6.4" r="1.6" stroke="currentColor" stroke-width="1.2"/><path d="M5 5.2v5.6M11 8v.6c0 1.6-2 1.8-3.4 2.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>' },
] as const;

const visibleOpenItems = computed(() =>
  OPEN_ITEMS.filter((item) => !item.needsWs || props.workspaceAvailable !== false),
);

/** 「打开」分组里由应用声明的入口（`entries[].slot = "composer-plus"`），接在静态项后面。 */
const appOpenItems = computed(() =>
  apps.value
    .filter((app) => app.enabled && !app.error && app.entries.some((e) => e.slot === "composer-plus"))
    .filter((app) => !hasWorkspacePermissions(app) || props.workspaceAvailable !== false)
    .map((app) => {
      const entry = app.entries.find((e) => e.slot === "composer-plus")!;
      return {
        appId: app.id,
        label: entry.label,
        iconUrl: icons[app.id]?.url ?? null,
        mask: icons[app.id]?.kind === "mask",
      };
    }),
);

const subFull = computed(() => !!props.subsession && props.subsession.running >= props.subsession.max);

const open = ref(false);
const triggerRef = ref<HTMLElement | null>(null);

function pick(action: PlusAction) {
  open.value = false;
  emit("pick", action);
}
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="cplus"
    :class="{ 'cplus--open': open }"
    aria-label="添加"
    :aria-expanded="open"
    @click="open = !open"
  >
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  </button>
  <ComposerPopover :open="open" :anchor="triggerRef" :min-width="230" @close="open = false">
    <div role="menu" aria-label="添加">
      <button type="button" role="menuitem" class="cplus-item" @click="pick('files')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></svg>
        <span class="cplus-label">添加图片或文件</span>
        <span class="cplus-key">粘贴 / 拖入</span>
      </button>
      <button type="button" role="menuitem" class="cplus-item" @click="pick('mention')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /></svg>
        <span class="cplus-label">引用文件或目录</span>
        <span class="cplus-key">@</span>
      </button>
      <button v-if="!chatOnly" type="button" role="menuitem" class="cplus-item" @click="pick('slash')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M9 20L15 4" /></svg>
        <span class="cplus-label">命令与技能</span>
        <span class="cplus-key">/</span>
      </button>
      <template v-if="subsession">
        <div class="cplus-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          class="cplus-item"
          :class="{ 'cplus-item--off': subFull }"
          :aria-disabled="subFull"
          v-tooltip="subFull ? `已有 ${subsession.running} 个子会话在跑，等其中一个回报后再派` : ''"
          @click="!subFull && pick('subsession')"
        >
          <Icon name="subsession" :size="15" :stroke-width="1.5" class="cplus-accent" />
          <span class="cplus-label">新建子会话</span>
          <span class="cplus-key">{{ subFull ? `${subsession.running}/${subsession.max} 已满` : `在跑 ${subsession.running}/${subsession.max}` }}</span>
        </button>
      </template>
      <template v-if="canOpen">
        <div class="cplus-sep" role="separator" />
        <div class="cplus-section">打开</div>
        <button
          v-for="item in visibleOpenItems"
          :key="item.kind"
          type="button"
          role="menuitem"
          class="cplus-item"
          :data-open-kind="item.kind"
          @click="pick(`open-${item.kind}` as PlusAction)"
        >
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" v-html="item.icon" />
          <span class="cplus-label">{{ item.label }}</span>
        </button>
        <button
          v-for="item in appOpenItems"
          :key="`app-${item.appId}`"
          type="button"
          role="menuitem"
          class="cplus-item"
          :data-open-app="item.appId"
          @click="pick(`open-app:${item.appId}` as PlusAction)"
        >
          <span
            v-if="item.mask && item.iconUrl"
            class="cplus-app-icon cplus-app-icon--mask"
            :style="{ '--app-icon': `url(${item.iconUrl})` }"
            aria-hidden="true"
          />
          <img v-else-if="item.iconUrl" class="cplus-app-icon" :src="item.iconUrl" alt="" aria-hidden="true" />
          <svg v-else viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M5.2 3.3v9.4L12.5 8Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
          </svg>
          <span class="cplus-label">{{ item.label }}</span>
        </button>
      </template>
    </div>
  </ComposerPopover>
</template>

<style scoped>
.cplus {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--aide-radius-sm);
  background: none;
  color: var(--aide-text-secondary);
  cursor: pointer;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}
.cplus:hover,
.cplus--open {
  background: var(--aide-surface-default);
  color: var(--aide-text-primary);
}

.cplus-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--aide-radius-sm);
  background: none;
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.cplus-item:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}
.cplus-item :deep(svg) {
  flex: none;
  width: 15px;
  height: 15px;
  color: var(--aide-text-muted);
}
.cplus-label {
  flex: 1;
}
.cplus-app-icon {
  flex: none;
  width: 15px;
  height: 15px;
  object-fit: contain;
  color: var(--aide-text-muted);
}
.cplus-app-icon--mask {
  background: currentColor;
  -webkit-mask: var(--app-icon) center / contain no-repeat;
  mask: var(--app-icon) center / contain no-repeat;
}
.cplus-key {
  font-size: 11px;
  color: var(--aide-text-muted);
}
.cplus-sep {
  height: 1px;
  margin: 4px 8px;
  background: var(--aide-border);
}
.cplus-section {
  padding: 4px 10px 2px;
  font-size: 10.5px;
  color: var(--aide-text-muted);
  letter-spacing: 0.04em;
}
.cplus-item .cplus-accent {
  color: var(--aide-accent);
}
.cplus-item--off,
.cplus-item--off:hover {
  background: none;
  color: var(--aide-text-muted);
  cursor: default;
}
.cplus-item--off .cplus-accent {
  color: inherit;
}
</style>
