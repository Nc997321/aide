<script setup lang="ts">
/**
 * 会话里的记忆卡：把对 `memory/*.md` 的 Write / Edit 渲染成「写入记忆 / 更新记忆 /
 * 更新记忆索引」，与普通文件修改的 diff 卡一眼分开（设计见
 * docs/prototypes/2026-12-17-memory-write-card.html）。
 *
 * 图标「圈点」（一笔圈起来 + 墨点）与问答卡的「?」同属页边批注语言；铜色沿用记忆
 * 观测台的身份色。写入展示笔记本身，更新用「改前 / 改后」两段正文，不是代码 diff。
 */
import { computed, ref, watch } from "vue";
import type { ToolCallBlock } from "@/types/chat";
import { memoryCardModel } from "@/utils/memoryCard";
import { renderMarkdown } from "@/utils/markdown";
import { useFileResolver } from "@/composables/useFileResolver";

const props = defineProps<{
  block: ToolCallBlock;
  workspacePath?: string;
}>();

const card = computed(() => memoryCardModel(props.block));
const { openResolved } = useFileResolver();
const expanded = ref(false);
watch(
  () => props.block.id,
  () => {
    expanded.value = false;
  },
);

/** 圈点：粗细不匀的一笔圈（开口在右上）+ 一点墨，24 网格。 */
const RING_PATH =
  "M20.08 9.38L20.37 10.51L20.62 11.67L20.70 12.87L20.60 14.08L20.30 15.27L19.83 16.41L19.19 17.48" +
  "L18.39 18.44L17.46 19.27L16.41 19.96L15.27 20.49L14.07 20.84L12.84 21.02L11.59 21.02L10.36 20.85" +
  "L9.17 20.51L8.04 20.01L6.99 19.37L6.04 18.59L5.21 17.70L4.50 16.70L3.93 15.63L3.51 14.48" +
  "L3.24 13.29L3.14 12.08L3.20 10.86L3.42 9.65L3.81 8.49L4.35 7.39L5.05 6.37L5.88 5.46L6.84 4.69" +
  "L7.90 4.06L9.04 3.59L10.23 3.30L11.45 3.20L12.66 3.29L13.82 3.56L14.93 4.00L16.00 4.48" +
  "L15.56 5.31L14.60 4.88L13.58 4.70L12.55 4.66L11.54 4.73L10.56 4.92L9.61 5.22L8.72 5.64L7.88 6.16" +
  "L7.12 6.78L6.44 7.50L5.86 8.30L5.39 9.17L5.05 10.10L4.84 11.07L4.76 12.06L4.83 13.06" +
  "L5.04 14.04L5.38 14.97L5.86 15.85L6.46 16.65L7.16 17.35L7.96 17.95L8.83 18.42L9.75 18.76" +
  "L10.71 18.98L11.68 19.06L12.65 19.01L13.60 18.83L14.52 18.54L15.39 18.12L16.21 17.60" +
  "L16.95 16.99L17.62 16.28L18.19 15.49L18.68 14.63L19.05 13.71L19.32 12.73L19.47 11.71" +
  "L19.48 10.67L19.24 9.65Z";

const kindLabel = computed(() => {
  const current = card.value;
  if (!current) return "";
  if (current.op === "index") return current.changes.length ? "更新记忆索引" : "写入记忆索引";
  if (current.op === "edit") return "更新记忆";
  return current.created ? "写入记忆" : "更新记忆";
});

const changes = computed(() => card.value?.changes ?? []);
const bodyHtml = computed(() => (card.value?.body ? renderMarkdown(card.value.body) : ""));
const bodyLong = computed(() => {
  const body = card.value?.body ?? "";
  return body.split("\n").length > 6 || body.length > 360;
});
const bodyClamped = computed(() => bodyLong.value && !expanded.value);

function openFile(): void {
  const current = card.value;
  if (!current || current.isPending) return;
  void openResolved(current.filePath, props.workspacePath);
}
</script>

<template>
  <section v-if="card" class="mem" :aria-label="kindLabel">
    <header class="mem-head">
      <span class="mem-seal" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path :d="RING_PATH" />
          <circle cx="12.25" cy="12.15" r="2" />
        </svg>
      </span>
      <span class="mem-kind">{{ kindLabel }}</span>
      <span class="mem-grow"></span>
      <span class="mem-file" :title="card.filePath">{{ card.fileName }}</span>
      <span v-if="card.isPending" class="mem-wait"><i></i>写入中</span>
      <button v-else type="button" class="mem-open" @click="openFile">打开 ↗</button>
    </header>
    <div class="mem-body">
      <!-- 写入 / 重写：笔记本身（描述 + 正文预览） -->
      <template v-if="card.body !== undefined">
        <p v-if="card.description" class="mem-desc">{{ card.description }}</p>
        <!-- 内容来自 renderMarkdown（与主对话同一渲染与消毒管道） -->
        <div
          v-if="bodyHtml"
          class="mem-md"
          :class="{ 'mem-md-clamp': bodyClamped }"
          v-html="bodyHtml"
        ></div>
        <button v-if="bodyLong" type="button" class="mem-more" @click="expanded = !expanded">
          {{ expanded ? "收起" : "展开全文" }}
        </button>
      </template>
      <!-- 改写 / 索引维护：改前 → 改后 -->
      <template v-else>
        <div v-for="(change, index) in changes" :key="index" class="mem-change">
          <div class="mem-row mem-row--old">
            <span class="mem-tag">改前</span>
            <div v-if="change.oldEntry" class="mem-line">
              <div class="mem-line-title">{{ change.oldEntry.title }}</div>
              <div
                v-if="change.oldEntry.desc"
                class="mem-line-desc"
                v-html="renderMarkdown(change.oldEntry.desc)"
              ></div>
            </div>
            <div v-else class="mem-md" v-html="renderMarkdown(change.oldText)"></div>
          </div>
          <div class="mem-row mem-row--new">
            <span class="mem-tag">改后</span>
            <div v-if="change.newEntry" class="mem-line">
              <div class="mem-line-title">{{ change.newEntry.title }}</div>
              <div
                v-if="change.newEntry.desc"
                class="mem-line-desc"
                v-html="renderMarkdown(change.newEntry.desc)"
              ></div>
            </div>
            <div v-else class="mem-md" v-html="renderMarkdown(change.newText)"></div>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
/* 记忆卡：与问答卡同一族（印 + 类型词 + 内容），身份色取 accent（与记忆观测台一致） */
.mem {
  --mem-tone: var(--aide-accent);
  border: 1px solid color-mix(in srgb, var(--mem-tone) 24%, var(--aide-border));
  border-radius: var(--aide-radius-md);
  background: color-mix(in srgb, var(--mem-tone) 4%, var(--aide-bg-base));
  box-shadow: var(--aide-highlight-inset);
  overflow: hidden;
}

.mem-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--mem-tone) 14%, transparent);
  font-size: 12px;
  min-width: 0;
}

.mem-seal {
  flex: none;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--mem-tone) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--mem-tone) 35%, transparent);
  color: var(--mem-tone);
}

.mem-kind {
  flex: none;
  font-weight: 600;
  color: var(--mem-tone);
}

.mem-grow {
  flex: 1;
}

.mem-file {
  flex: none;
  font-family: var(--aide-font-mono);
  font-size: 11px;
  color: var(--aide-text-muted);
  max-width: 48%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mem-open {
  flex: none;
  font-size: 11px;
  color: var(--aide-text-muted);
  padding: 1px 6px;
  border-radius: var(--aide-radius-sm);
  border: 0;
  background: none;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}

.mem-open:hover {
  color: var(--mem-tone);
  background: var(--aide-surface-hover);
}

.mem-wait {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-size: 11px;
  color: var(--mem-tone);
}

.mem-wait i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--mem-tone);
  animation: mem-breathe 1.5s ease-in-out infinite;
}

@keyframes mem-breathe {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}

.mem-body {
  padding: 10px 12px 12px;
}

.mem-desc {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.55;
  color: var(--aide-text-primary);
  margin: 0 0 6px;
  overflow-wrap: anywhere;
}

.mem-md {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--aide-text-secondary);
  overflow-wrap: anywhere;
}

.mem-md :deep(p) {
  margin: 0 0 6px;
}

.mem-md :deep(p:last-child) {
  margin-bottom: 0;
}

.mem-md :deep(strong) {
  color: var(--aide-text-primary);
  font-weight: 600;
}

.mem-md :deep(code) {
  font-family: var(--aide-font-mono);
  font-size: 11.5px;
  background: var(--aide-bg-deep);
  padding: 1px 4px;
  border-radius: 3px;
}

.mem-md :deep(img) {
  max-width: 100%;
}

.mem-md-clamp {
  max-height: 6.8em;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, currentColor 62%, transparent);
  mask-image: linear-gradient(to bottom, currentColor 62%, transparent);
}

.mem-more {
  margin-top: 5px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--aide-accent);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.mem-more:hover {
  color: var(--aide-accent-hover);
}

/* 更新：改前 / 改后上下两段正文，读作「这段话变了」，不是代码 diff */
.mem-change + .mem-change {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--mem-tone) 11%, transparent);
}

.mem-row {
  display: grid;
  grid-template-columns: 30px 1fr;
  gap: 8px;
  align-items: start;
}

.mem-row + .mem-row {
  margin-top: 5px;
}

.mem-tag {
  font-size: 10.5px;
  line-height: 1.75;
  white-space: nowrap;
}

.mem-row--old .mem-tag {
  color: var(--aide-text-muted);
}

.mem-row--new .mem-tag {
  color: var(--mem-tone);
  font-weight: 600;
}

.mem-row--old .mem-md {
  color: var(--aide-text-muted);
}

.mem-row--old .mem-md :deep(strong) {
  color: var(--aide-text-secondary);
}

.mem-row--new .mem-md {
  color: var(--aide-text-primary);
}

/* MEMORY.md 索引条目：标题 + 描述 */
.mem-line {
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.mem-line-title {
  font-weight: 600;
  color: var(--aide-text-primary);
}

.mem-row--old .mem-line-title {
  color: var(--aide-text-muted);
  font-weight: 500;
}

.mem-line-desc {
  color: var(--aide-text-secondary);
  font-size: 12px;
  margin-top: 1px;
}

.mem-row--old .mem-line-desc {
  color: var(--aide-text-muted);
}

.mem-line-desc :deep(p) {
  margin: 0;
}

.mem-line-desc :deep(code) {
  font-family: var(--aide-font-mono);
  font-size: 11px;
  background: var(--aide-bg-deep);
  padding: 1px 4px;
  border-radius: 3px;
}

@media (prefers-reduced-motion: reduce) {
  .mem-wait i {
    animation: none;
  }
}
</style>
