<script setup lang="ts">
/**
 * 会话里的问答卡：展示一次 AskUserQuestion 的问题与回答（设计见
 * docs/prototypes/2026-12-17-question-answer-card.html）。
 *
 * 它是对话里的一个节点，不是可折叠的过程：与代码变更一样原地显示、始终展开。
 * 视觉沿用 PermissionDialog 的「问号火漆印 + 问题标签」——弹窗里问你的和落进
 * 会话里的是同一个东西。三种状态（还等你答 / 已回答 / 跳过）共用同一张卡。
 */
import { computed } from "vue";
import type { ToolCallBlock } from "@/types/chat";
import { questionCardModel } from "@/utils/questionCard";

const props = defineProps<{ block: ToolCallBlock }>();
const card = computed(() => questionCardModel(props.block));
</script>

<template>
  <section
    v-if="card"
    :class="[
      'qa',
      card.state === 'pending' ? 'qa--pending' : '',
      card.state === 'skipped' ? 'qa--skipped' : '',
    ]"
    aria-label="问答记录"
  >
    <header class="qa-head">
      <span class="qa-seal" aria-hidden="true">?</span>
      <span class="qa-kind">{{ card.state === "pending" ? "Aide 问了你" : "你的回答" }}</span>
      <span class="qa-grow"></span>
      <span v-if="card.state === 'pending'" class="qa-wait"><i></i>在等你回答</span>
      <span v-else class="qa-count">{{ card.items.length }} 个问题</span>
    </header>
    <ol class="qa-list">
      <li v-for="(item, index) in card.items" :key="index" class="qa-item">
        <div class="qa-q">
          <span v-if="item.header" class="qa-chip">{{ item.header }}</span>
          <span class="qa-qtext">{{ item.question }}</span>
        </div>
        <div v-if="card.state === 'skipped'" class="qa-a">
          <span class="qa-pick qa-pick--muted">
            <span class="qa-pick-text">{{ card.skipKind === "policy" ? "未回答（被规则拦截）" : "未回答（跳过了）" }}</span>
          </span>
        </div>
        <div v-else-if="card.state === 'answered'" class="qa-a">
          <template v-if="item.picks.length">
            <span v-for="(pick, pickIndex) in item.picks" :key="pickIndex" class="qa-pick">
              <svg
                class="qa-check"
                width="11"
                height="11"
                viewBox="0 0 12 12"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M2 6.3l2.6 2.6L10 3.4"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="qa-pick-text">{{ pick.text }}</span>
              <span v-if="pick.custom" class="written">自填</span>
            </span>
          </template>
          <span v-else class="qa-pick qa-pick--muted">
            <span class="qa-pick-text">未回答</span>
          </span>
        </div>
      </li>
    </ol>
  </section>
</template>

<style scoped>
/* 问答卡：与弹窗里的提问同一身份色（warning 琥珀），落到会话里沿用暖色卡片语言 */
.qa {
  --qa-tone: var(--aide-warning);
  border: 1px solid color-mix(in srgb, var(--qa-tone) 24%, var(--aide-border));
  border-radius: var(--aide-radius-md);
  background: color-mix(in srgb, var(--qa-tone) 4%, var(--aide-bg-base));
  box-shadow: var(--aide-highlight-inset);
  overflow: hidden;
}

.qa-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--qa-tone) 14%, transparent);
  font-size: 12px;
  min-width: 0;
}

/* 与 PermissionDialog 的「问号火漆印」同形：弹窗里问你的是什么颜色，落下来还是什么颜色 */
.qa-seal {
  flex: none;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--qa-tone) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--qa-tone) 35%, transparent);
  color: var(--qa-tone);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

.qa-kind {
  flex: none;
  font-weight: 600;
  color: var(--qa-tone);
}

.qa-grow {
  flex: 1;
}

.qa-count {
  flex: none;
  font-size: 11px;
  color: var(--aide-text-muted);
}

.qa-list {
  list-style: none;
  margin: 0;
  padding: 11px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.qa-item + .qa-item {
  padding-top: 11px;
  border-top: 1px solid color-mix(in srgb, var(--qa-tone) 11%, transparent);
}

.qa-q {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.qa-chip {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.6;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--qa-tone) 11%, transparent);
  color: var(--qa-tone);
  white-space: nowrap;
}

.qa-qtext {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.55;
  color: var(--aide-text-primary);
  overflow-wrap: anywhere;
}

.qa-a {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 5px 0 0 0;
  padding-left: 2px;
}

.qa-pick {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  max-width: 100%;
  padding: 2px 9px 2px 7px;
  border-radius: var(--aide-radius-sm);
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  color: var(--aide-text-primary);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.6;
}

.qa-check {
  flex: none;
  margin-top: 3px;
  color: var(--qa-tone);
}

.qa-pick-text {
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.qa-pick .written {
  flex: none;
  font-size: 10px;
  color: var(--aide-text-muted);
  border: 1px solid var(--aide-border);
  border-radius: 4px;
  padding: 0 4px;
  line-height: 1.55;
  margin-top: 1px;
}

/* 没有答案可展示（跳过 / 记录缺失）：安静虚线签，不摆成报错 */
.qa-pick--muted {
  background: transparent;
  border-style: dashed;
  color: var(--aide-text-muted);
  font-weight: 400;
}

/* 跳过：同一张卡，只是安静下来——不再用警告色，也不留红叉 */
.qa--skipped {
  --qa-tone: var(--aide-text-muted);
}

.qa--skipped .qa-qtext {
  color: var(--aide-text-secondary);
  font-weight: 500;
}

/* 等待回答：标出「在等你」并呼吸 */
.qa-wait {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-size: 11px;
  color: var(--qa-tone);
}

.qa-wait i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--qa-tone);
  animation: qa-breathe 1.5s ease-in-out infinite;
}

@keyframes qa-breathe {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .qa-wait i {
    animation: none;
  }
}
</style>
