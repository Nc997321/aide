<script setup lang="ts">
/**
 * 新会话页下方「打开」卡片（spec 2026-12-16 §3.1）：
 *   - 终端 = 用户目录；页面 = 当前标签组；文件树 = 最近打开的工作区（写明目标）；
 *   - 不放「变更」卡片（没有会话就没有变更）；
 *   - 没有最近会话 / 日常模式：文件树卡片直接不显示（用户拍板：结构简单优先）。
 */
import { computed } from "vue";
import type { ChatMode } from "../modes";
import { usePaneLayout } from "../../../composables/usePaneLayout";

const props = defineProps<{ mode?: ChatMode }>();
const emit = defineEmits<{ open: [kind: "terminal" | "page" | "files"] }>();

const pl = usePaneLayout();
const recent = computed(() => pl.recentWorkspace.value);
const showFiles = computed(() => props.mode !== "daily" && !!recent.value);
</script>

<template>
  <section class="open-section" aria-label="打开">
    <div class="open-head"><span>打开</span></div>
    <div class="open-cards" :class="{ 'open-cards--two': !showFiles }">
      <button class="open-card" type="button" data-kind="terminal" @click="emit('open', 'terminal')">
        <span class="open-card__ico" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="1.8" y="3" width="12.4" height="10" rx="1.8" stroke="currentColor" stroke-width="1.2"/><path d="m4.6 6.4 2 1.7-2 1.7M8.4 10h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <span class="open-card__text">终端<small>用户目录</small></span>
      </button>
      <button class="open-card" type="button" data-kind="page" @click="emit('open', 'page')">
        <span class="open-card__ico" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.4c1.7 1.5 2.6 3.4 2.6 5.6S9.7 12.1 8 13.6C6.3 12.1 5.4 10.2 5.4 8S6.3 3.9 8 2.4Z" stroke="currentColor" stroke-width="1.1"/></svg>
        </span>
        <span class="open-card__text">页面<small>当前标签组</small></span>
      </button>
      <button v-if="showFiles" class="open-card" type="button" data-kind="files" @click="emit('open', 'files')">
        <span class="open-card__ico" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.4 4.4A1.4 1.4 0 0 1 3.8 3h2.5l1.3 1.5h4.6a1.4 1.4 0 0 1 1.4 1.4v5.7a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4V4.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>
        </span>
        <span class="open-card__text">文件树<small>最近工作区 · {{ recent?.label }}</small></span>
      </button>
    </div>
    <p class="open-note">
      新标签页还没有会话，不做归属关联：终端开在用户目录，文件树开在最近打开的工作区；这些标签要自己手动关闭。变更在会话里看，进入会话后从输入框左侧的 ＋ 菜单打开。
    </p>
  </section>
</template>

<style scoped>
.open-section {
  width: min(620px, 100%);
  margin: 16px auto 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-self: center;
}
.open-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--aide-text-secondary);
}
.open-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: 10px;
}
.open-cards--two { grid-template-columns: repeat(2, minmax(128px, 1fr)); }
.open-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 12px 11px;
  border-radius: var(--aide-radius-md);
  border: 1px solid var(--aide-border-subtle);
  background: var(--aide-surface-default);
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  transition: background var(--aide-ease-t), border-color var(--aide-ease-t), transform var(--aide-ease-t);
}
.open-card:hover {
  background: var(--aide-surface-hover);
  border-color: var(--aide-border);
  color: var(--aide-text-primary);
  transform: translateY(-1px);
}
.open-card__ico {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: 1px solid var(--aide-border);
  display: grid;
  place-items: center;
  color: var(--aide-text-secondary);
  background: var(--aide-bg-raised);
}
.open-card__text { display: block; }
.open-card__text small {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--aide-text-muted);
}
.open-note {
  margin: 0;
  font-size: 11px;
  color: var(--aide-text-muted);
  line-height: 1.6;
}
@media (prefers-reduced-motion: reduce) {
  .open-card { transition: none; }
}
</style>
