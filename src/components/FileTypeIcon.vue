<script setup lang="ts">
/**
 * 文件类型图标：16 格画布上的裸描边（彩色字母或几何符号，无底板，2026-12-11 起
 * 全项目统一这一种画法）。文件树 / 变更列表 / 输入框引用芯片 / 知识库目录树共用，
 * 定义见 utils/fileIcons.ts。传 `name` 按文件名查，或直接传 `icon`。
 *
 * 字母字形按 scale 围绕画布中心放大（见 fileIcons 的 LETTER_SCALE），放大是整组
 * 变换，所以笔宽也跟着放大；符号按最终坐标画，不放大。
 */
import { computed } from "vue";
import { getFileIcon, type FileIconDef } from "@/utils/fileIcons";

const props = withDefaults(
  defineProps<{ name?: string; icon?: FileIconDef; size?: number }>(),
  { size: 16 },
);

const def = computed(() => props.icon ?? getFileIcon(props.name ?? ""));

const glyphTransform = computed(() => {
  const s = def.value.glyph.scale;
  return s && s !== 1 ? `translate(8 8) scale(${s}) translate(-8 -8)` : undefined;
});
</script>

<template>
  <svg
    class="file-type-icon"
    :style="{ color: def.color }"
    :width="size" :height="size" viewBox="0 0 16 16" fill="none" aria-hidden="true"
  >
    <g :transform="glyphTransform" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path
        v-for="(s, i) in def.glyph.strokes" :key="i"
        :d="s.d"
        :transform="s.dx || s.dy ? `translate(${s.dx} ${s.dy})` : undefined"
        :fill="def.glyph.filled ? 'currentColor' : 'none'"
        :stroke="def.glyph.filled ? 'none' : 'currentColor'"
        :stroke-width="def.glyph.width"
      />
    </g>
  </svg>
</template>

<style scoped>
.file-type-icon { flex-shrink: 0; }
</style>
