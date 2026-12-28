import { nextTick, onMounted, onUnmounted, watch, type Ref } from "vue";

/**
 * 文本框随内容自动撑高（单行输入框，2026-10-16）：空时一行，逐行长高到上限后内部滚动，
 * 内容清空（发送后）回落一行。
 *
 * 上限 = min(maxLines 行, 所在会话面板高度的 maxRatio)：窄高的分屏里不至于一个输入框
 * 吃掉半屏。高度直接写 style.height（先置 auto 量 scrollHeight 再定），不引测量库。
 */
export interface AutoGrowOptions {
  maxLines?: number;
  maxRatio?: number;
}

/** 纯计算：给定内容高度与上限，算出框高与是否需要内部滚动（单测入口）。 */
export function autoGrowHeight(
  scrollHeight: number,
  limits: { lineHeight: number; paddingY: number; maxLines: number; containerHeight: number; maxRatio: number },
): { height: number; scroll: boolean } {
  const min = limits.lineHeight + limits.paddingY;
  const byLines = limits.lineHeight * limits.maxLines + limits.paddingY;
  const byContainer = limits.containerHeight > 0 ? limits.containerHeight * limits.maxRatio : Infinity;
  const max = Math.max(min, Math.min(byLines, byContainer));
  // 读数比一行还矮（面板隐藏 / 样式还没落定时 scrollHeight 会偏小或为 0）：按一行兜底，
  // 否则输入框会被钉在装不下文字的高度上——占位字只露出上半截（2026-12-25 现场）。
  return { height: Math.min(Math.max(scrollHeight, min), max), scroll: scrollHeight > max };
}

export function useAutoGrow(
  el: Ref<HTMLTextAreaElement | undefined | null>,
  text: Ref<string>,
  opts: AutoGrowOptions = {},
) {
  const maxLines = opts.maxLines ?? 12;
  const maxRatio = opts.maxRatio ?? 0.4;
  let observer: ResizeObserver | null = null;
  let raf = 0;
  let disposed = false;

  function resize() {
    const ta = el.value;
    if (!ta) return;
    const cs = getComputedStyle(ta);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const paddingY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const container = ta.closest(".chat-panel") as HTMLElement | null;
    ta.style.height = "auto";
    const { height, scroll } = autoGrowHeight(ta.scrollHeight, {
      lineHeight,
      paddingY,
      maxLines,
      containerHeight: container?.clientHeight ?? window.innerHeight,
      maxRatio,
    });
    ta.style.height = `${height}px`;
    ta.style.overflowY = scroll ? "auto" : "hidden";
  }

  /** 挂载时测的那一次可能撞上「样式/字体/面板还没落定」或「面板正被 v-show 藏着」，
   *  读到一个偏小的 scrollHeight 就会把框高永久写小。补几处重测，让错误读数自愈：
   *  首帧后、字体就绪后、所在会话面板尺寸变化时（分屏/切回隐藏的标签）。 */
  function watchLayout() {
    if (typeof requestAnimationFrame !== "undefined") {
      raf = requestAnimationFrame(() => { if (!disposed) resize(); });
    }
    void document.fonts?.ready.then(() => { if (!disposed) resize(); });
    const container = el.value?.closest(".chat-panel") as HTMLElement | null;
    if (!container || typeof ResizeObserver === "undefined") return;
    let lastSig = "";
    observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      const sig = r ? `${Math.round(r.width)}x${Math.round(r.height)}` : "";
      if (sig === lastSig) return; // 高度变化是我们自己写出来的，不再自激
      lastSig = sig;
      resize();
    });
    observer.observe(container);
  }

  watch(text, () => void nextTick(resize));
  onMounted(() => {
    resize();
    watchLayout();
  });
  onUnmounted(() => {
    disposed = true;
    if (raf && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(raf);
    observer?.disconnect();
    observer = null;
  });
  return { resize };
}
