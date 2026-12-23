<script setup lang="ts">
/** 替换预览：左文件列表（沿用 FileTypeIcon）+ 右统一 diff（DiffViewer）。 */
import { computed, ref, watch } from "vue";
import type { ReplacePreviewResponse } from "@aide/sdk/types";
import FileTypeIcon from "../FileTypeIcon.vue";
import DiffViewer from "../fileviewer/DiffViewer.vue";

const props = defineProps<{
  preview: ReplacePreviewResponse;
}>();

const activeFile = ref<string | null>(props.preview.files[0]?.file ?? null);

watch(
  () => props.preview,
  (next) => {
    activeFile.value = next.files[0]?.file ?? null;
  },
);

const current = computed(
  () => props.preview.files.find((f) => f.file === activeFile.value) ?? null,
);

function diffPair(file: NonNullable<typeof current.value>) {
  return {
    oldText: file.original,
    newText: file.replaced,
    oldLabel: "原",
    newLabel: "替换后",
    status: "modified" as const,
    isBinary: false,
    eolOnly: false,
    tooBig: false,
  };
}
</script>

<template>
  <div class="rp-root">
    <template v-if="preview.files.length">
      <div class="rp-files">
        <button
          v-for="f in preview.files"
          :key="f.file"
          type="button"
          class="rp-file"
          :class="{ active: activeFile === f.file }"
          :title="f.file"
          @click="activeFile = f.file"
        >
          <FileTypeIcon :name="f.file" :size="14" />
          <span class="rp-file-name">{{ f.file.split("/").pop() }}</span>
          <span class="rp-file-count">{{ f.matchCount }} 处</span>
        </button>
      </div>
      <div class="rp-diff">
        <div class="rp-diff-head">
          {{ current?.file }} · 替换预览（统一 diff）
          <span v-if="preview.truncated" class="rp-trunc">预览已截断（仅前 {{ preview.files.length }} 个文件）</span>
        </div>
        <DiffViewer
          v-if="current"
          :pair="diffPair(current)"
          :file-path="current.file"
          initial-mode="unified"
        />
      </div>
    </template>
    <div v-else class="rp-empty">没有可替换的命中</div>
  </div>
</template>

<style scoped>
.rp-root {
  display: flex;
  min-height: 280px;
  height: 100%;
  min-width: 0;
}

.rp-files {
  flex: none;
  width: 220px;
  overflow-y: auto;
  padding: 4px;
  border-right: 1px solid var(--aide-border-subtle);
}

.rp-file {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--aide-radius-sm);
  background: transparent;
  color: var(--aide-text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.rp-file:hover {
  background: var(--aide-surface-hover);
}

.rp-file.active {
  background: var(--aide-accent-subtle);
  color: var(--aide-text-primary);
}

.rp-file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rp-file-count {
  flex: none;
  color: var(--aide-text-muted);
  font-size: 10.5px;
}

.rp-diff {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rp-diff :deep(.dv-root) {
  flex: 1;
  min-height: 0;
  height: auto;
}

.rp-diff-head {
  flex: none;
  padding: 8px 12px 6px;
  color: var(--aide-text-muted);
  font-size: 10.5px;
}

.rp-trunc {
  margin-left: 8px;
  color: var(--aide-warning);
}

.rp-empty {
  padding: 24px 12px;
  color: var(--aide-text-muted);
  font-size: 12px;
}
</style>
