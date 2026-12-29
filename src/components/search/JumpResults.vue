<script setup lang="ts">
/** 跳转档结果列表：会话 / 文件 / 命令分段；文件项沿用项目 FileTypeIcon。 */
import { computed } from "vue";
import Icon from "../Icon.vue";
import IconOrChar from "../IconOrChar.vue";
import FileTypeIcon from "../FileTypeIcon.vue";
import type { JumpItem, JumpSection } from "./types";

const props = defineProps<{
  sections: JumpSection[];
  selected: number;
}>();

const emit = defineEmits<{
  select: [index: number];
  run: [item: JumpItem];
}>();

const KIND_LABEL: Record<JumpItem["kind"], string> = {
  file: "文件",
  session: "会话",
  command: "操作",
  workspace: "项目",
};

const flat = computed(() => props.sections.flatMap((s) => s.items));

function indexOf(item: JumpItem): number {
  return flat.value.indexOf(item);
}
</script>

<template>
  <div class="jr-list">
    <template v-for="section in sections" :key="section.title">
      <div class="jr-section">{{ section.title }}</div>
      <div
        v-for="item in section.items"
        :key="item.id"
        class="jr-row"
        :class="{ selected: indexOf(item) === selected }"
        @click="emit('run', item)"
        @mouseenter="emit('select', indexOf(item))"
      >
        <span class="jr-ico">
          <FileTypeIcon v-if="item.kind === 'file'" :name="item.path || item.label" :size="16" />
          <Icon v-else-if="item.kind === 'session'" name="session" :size="15" />
          <Icon v-else-if="item.kind === 'workspace'" name="folder" :size="15" />
          <IconOrChar v-else :text="item.icon || 'terminal'" :size="15" />
        </span>
        <div class="jr-text">
          <div class="jr-label">{{ item.label }}</div>
          <div v-if="item.description" class="jr-desc">{{ item.description }}</div>
        </div>
        <span class="jr-kind">{{ KIND_LABEL[item.kind] }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.jr-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.jr-section {
  padding: 9px 10px 4px;
  color: var(--aide-text-muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.jr-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 3px;
  padding: 7px 10px;
  border-left: 2px solid transparent;
  border-radius: var(--aide-radius-sm);
  cursor: pointer;
  transition: background var(--aide-ease-t);
}

.jr-row:hover {
  background: var(--aide-surface-hover);
}

.jr-row.selected {
  border-left-color: var(--aide-accent);
  background: var(--aide-accent-subtle);
}

.jr-ico {
  flex: none;
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border: 1px solid var(--aide-border-subtle);
  border-radius: 8px;
  background: var(--aide-surface-default);
  color: var(--aide-accent);
}

.jr-text {
  flex: 1;
  min-width: 0;
}

.jr-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--aide-text-primary);
  font-size: 12.5px;
}

.jr-desc {
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--aide-text-muted);
  font-size: 11px;
}

.jr-kind {
  flex: none;
  padding: 1px 7px;
  border: 1px solid var(--aide-border-subtle);
  border-radius: 999px;
  background: var(--aide-surface-default);
  color: var(--aide-text-muted);
  font-size: 10px;
}
</style>
