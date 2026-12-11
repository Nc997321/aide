<script setup lang="ts">
/**
 * 「正在思考」的标记：A 字轮廓，底下一道静态描边，上面一段流光沿轮廓跑（2026-12-11 换成 SVG）。
 *
 * 只有图形，不带文字：状态词由调用方给（消息流末尾 ThinkingLine、活动带 ActivityStrip、
 * btw 面板 BtwPanel 三处），这里再写一遍会重复。
 *
 * 流光用 `pathLength="100"` 把路径长度归一化，dasharray 就是百分比：18 是光段长、82 是空档，
 * 偏移一路走到 -100 刚好回到起点，所以首尾没有跳帧。配色走主题槽位（--aide-logo-*）。
 * 尺寸 = 父层给的 size（px）；系统开了「减少动态效果」就停成一道静态亮线。
 */
import { computed } from "vue";

const props = withDefaults(defineProps<{ size?: number }>(), { size: 16 });

const A_PATH = "M 5 25 L 15 5 Q 16 3 18 6 L 28 26 L 22 15 L 5 25";

const rootStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
}));
</script>

<template>
  <svg
    class="tm"
    :style="rootStyle"
    viewBox="0 0 32 32"
    fill="none"
    aria-hidden="true"
  >
    <path :d="A_PATH" class="tm-base" />
    <path :d="A_PATH" pathLength="100" class="tm-flow" />
  </svg>
</template>

<style scoped>
.tm {
  display: inline-block;
  flex-shrink: 0;
}

.tm-base,
.tm-flow {
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tm-base {
  stroke: var(--aide-logo-base);
}

.tm-flow {
  stroke: var(--aide-logo-flow);
  stroke-dasharray: 18 82;
  animation: tm-flow 1.65s linear infinite;
}

@keyframes tm-flow {
  to {
    stroke-dashoffset: -100;
  }
}

@media (prefers-reduced-motion: reduce) {
  /* 停成静态亮线：整条轮廓都是流光色，压暗一点才不刺眼 */
  .tm-flow {
    animation: none;
    stroke-dasharray: none;
    opacity: 0.65;
  }
}
</style>
