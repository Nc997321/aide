<script setup lang="ts">
/** 工作区内容搜索的结果列表：按文件分组（文件图标沿用项目 FileTypeIcon）+ 行内命中高亮。 */
import { computed } from "vue";
import type { SearchMatch, SearchResponse } from "@aide/sdk/types";
import FileTypeIcon from "../FileTypeIcon.vue";
import { highlightMatchLine, splitPath } from "./searchHighlight";
import { flattenExpandedMatches, matchKey } from "./searchModel";

const props = defineProps<{
  result: SearchResponse;
  expanded: Set<string>;
  selected: number;
}>();

const emit = defineEmits<{
  toggle: [file: string];
  select: [index: number];
  open: [match: SearchMatch];
}>();

const flat = computed(() => flattenExpandedMatches(props.result, props.expanded));

const indexByKey = computed(() => {
  const map = new Map<string, number>();
  flat.value.forEach((m, i) => map.set(matchKey(m), i));
  return map;
});

function indexOf(match: SearchMatch): number {
  return indexByKey.value.get(matchKey(match)) ?? -1;
}
</script>

<template>
  <div class="sr-list">
    <div v-for="group in result.files" :key="group.file" class="sr-group">
      <button type="button" class="sr-file-head" @click="emit('toggle', group.file)">
        <span class="sr-chev">{{ expanded.has(group.file) ? "▾" : "▸" }}</span>
        <FileTypeIcon :name="group.file" :size="15" />
        <span class="sr-file-path" :title="group.file">
          <span class="sr-file-dir">{{ splitPath(group.file).dir }}</span>
          <span class="sr-file-name">{{ splitPath(group.file).name }}</span>
        </span>
        <span class="sr-file-count">{{ group.matches.length }}</span>
      </button>
      <template v-if="expanded.has(group.file)">
        <div
          v-for="(m, i) in group.matches"
          :key="`${group.file}-${i}`"
          class="sr-match-row"
          :class="{ selected: indexOf(m) === selected }"
          @click="emit('open', m)"
          @mouseenter="emit('select', indexOf(m))"
        >
          <span class="sr-line-no">{{ m.line }}</span>
          <code class="sr-line-text" v-html="highlightMatchLine(m.lineText, m.matchStart, m.matchEnd)"></code>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sr-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sr-group {
  min-width: 0;
}

.sr-file-head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--aide-radius-sm);
  background: transparent;
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  user-select: none;
  transition: background var(--aide-ease-t);
}

.sr-file-head:hover {
  background: var(--aide-surface-hover);
}

.sr-chev {
  flex: none;
  width: 10px;
  color: var(--aide-text-muted);
  font-size: 9px;
}

.sr-file-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sr-file-dir {
  color: var(--aide-text-muted);
}

.sr-file-name {
  color: var(--aide-text-primary);
  font-weight: 500;
}

.sr-file-count {
  margin-left: auto;
  flex: none;
  padding: 1px 7px;
  border-radius: 10px;
  border: 1px solid var(--aide-border-subtle);
  background: var(--aide-surface-default);
  color: var(--aide-text-muted);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.sr-match-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 4px 10px 4px 28px;
  border-left: 2px solid transparent;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-secondary);
  font-family: var(--aide-font-mono);
  font-size: 12px;
  line-height: 1.75;
  cursor: pointer;
}

.sr-match-row:hover {
  background: var(--aide-surface-hover);
}

.sr-match-row.selected {
  border-left-color: var(--aide-accent);
  background: var(--aide-accent-subtle);
  color: var(--aide-text-primary);
}

.sr-line-no {
  flex: none;
  width: 36px;
  color: var(--aide-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  user-select: none;
}

.sr-line-text {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: inherit;
}

.sr-line-text :deep(mark) {
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--aide-warning) 26%, transparent);
  color: var(--aide-text-primary);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--aide-warning) 30%, transparent);
}

.sr-match-row.selected .sr-line-text :deep(mark) {
  background: color-mix(in srgb, var(--aide-warning) 42%, transparent);
}
</style>
