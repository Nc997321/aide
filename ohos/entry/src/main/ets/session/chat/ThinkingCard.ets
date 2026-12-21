/**
 * 思考卡：一组连续思考段的展示（单段也走本组件）。
 *
 * 生命周期语义（状态机在 ChatStore.appendThinkingDelta / sealThinking，本组件
 * 只做展示与跟尾，不持有业务状态）：
 *  - 全程默认收起（含流式中）：仅用户点头行翻转，store 永不自动展开；
 *    头行以「思考中…」标记 active 段（收起态下唯一的进行中信号）
 *  - 多段合并：同一轮里被滤除工具打断的相邻推理、以及历史里连续的只含思考的
 *    消息，都由渲染层并成同一张卡（ChatTranscript.foldThinkingMessages +
 *    ChatPage.thinkingRun），头行给「· N 段」，正文按段分隔
 *  - active 段（流式中）正文常显走渐显波（ThinkingWaveView，块只追加不重建 +
 *    按块数窗口滚动退役）；内容增长自动贴内底；用户上滚离底即停跟、回底复跟
 *  - 段收尾（sealed）：卡片自动收起，点开回看从顶部开始，不再自动滚动
 *  - 头行动画（对齐桌面 .aide-narr-live）：字面渐变扫光 1.8s 一轮 + 星点呼吸
 *  - 限高一屏：内容区 maxHeight 由页面按列表视口传入，「思考」头行恒可见
 */
import { ThinkingBlock } from './ChatBlocks';
import { WaveStream, WaveTail } from './StreamWave';

/** 尾巴块数上界（桌面同值）：可见窗口约 15 行 ≈ 650 字，800 字（400 块）留足
 *  余量；超出即把最老的整行批量并进 settled（见 WaveStream.drain）。 */
const TAIL_MAX_CHUNKS: number = 400;

/** 扫光节拍与一轮时长（桌面 .aide-narr-shimmer 为 1.8s linear）。 */
const SHIMMER_TICK_MS: number = 60;
const SHIMMER_SWEEP_MS: number = 1800;

/** 流式思考的渐显波视图：思考是纯文本，没有 markdown 安全边界问题，不做
 *  分段/降级，只按块数窗口滚动退役（WaveStream.maxChunks）。 */
@ComponentV2
struct ThinkingWaveView {
  @Param text: string = '';
  @Local wave: WaveStream = new WaveStream();

  aboutToAppear(): void {
    this.wave.maxChunks = TAIL_MAX_CHUNKS;
    this.wave.push(this.text);
  }

  @Monitor('text')
  onTextChange(m: IMonitor): void {
    this.wave.push(this.text);
  }

  build() {
    WaveTail({
      stream: this.wave,
      textSize: 13,
      rowHeight: 21,
      textColor: $r('app.color.text_secondary')
    })
  }
}

@ComponentV2
export struct ThinkingCard {
  /** 同一张卡里的连续思考段（至少 1 段；段间按 12 间距分隔）。 */
  @Param blocks: ThinkingBlock[] = [];
  /** 内容区一屏限高（页面按列表视口高换算传入）。 */
  @Param maxHeight: number = 320;
  private scroller: Scroller = new Scroller();
  /** 内滚跟尾位：最近一次滚动停止时是否在底部（isAtEnd 复估，见文件头）。 */
  private follow: boolean = true;
  /** 扫光位置 0..1（越界钳在端点，正好让亮带从左侧出、右侧隐）。 */
  @Local shimmer: number = 0;
  private shimmerTimer: number = -1;

  /** 任一段仍在流式增长。 */
  @Computed
  get live(): boolean {
    for (let i = 0; i < this.blocks.length; i++) {
      if (this.blocks[i].active) {
        return true;
      }
    }
    return false;
  }

  /** 展开态：以首段的 collapsed 为准（点一下整组一起翻）。 */
  @Computed
  get open(): boolean {
    return this.blocks.length > 0 && !this.blocks[0].collapsed;
  }

  aboutToAppear(): void {
    this.syncShimmer();
  }

  aboutToDisappear(): void {
    this.stopShimmer();
  }

  @Monitor('blocks')
  onBlocksChange(m: IMonitor): void {
    this.syncShimmer();
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 6 }) {
        Text('✦')
          .fontSize(12)
          .fontColor(this.live ? $r('app.color.accent') : $r('app.color.text_secondary'))
          .opacity(this.sparkOpacity())
        if (this.live) {
          Text('思考中…')
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .shaderStyle(new LinearGradientStyle({
              direction: GradientDirection.Right,
              colors: [
                [$r('app.color.text_secondary'), this.stopA()],
                [$r('app.color.text_primary'), this.stopB()],
                [$r('app.color.text_secondary'), this.stopC()]
              ]
            }))
        } else {
          Text('思考')
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))
        }
        if (this.blocks.length > 1) {
          Text(`· ${this.blocks.length} 段`)
            .fontSize(12.5)
            .fontColor($r('app.color.text_secondary'))
        }
        Blank()
        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(13)
          .fontColor([$r('app.color.text_secondary')])
          .opacity(0.7)
          .rotate({ angle: this.open || this.live ? 180 : 0 })
      }
      .width('100%')
      .height(32)
      .padding({ left: 2, right: 2 })
      .alignItems(VerticalAlign.Center)
      .onClick(() => {
        this.toggle();
      })

      if (this.open || this.live) {
        Scroll(this.scroller) {
          Column({ space: 12 }) {
            ForEach(this.blocks, (b: ThinkingBlock, i: number) => {
              if (b.active && i === this.blocks.length - 1) {
                ThinkingWaveView({ text: b.text })
                  .onAreaChange((_o: Area, _n: Area) => {
                    this.followTail();
                  })
              } else if (b.text !== '') {
                Text(b.text)
                  .fontSize(13)
                  .lineHeight(21)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
              }
            }, (b: ThinkingBlock) => b.id)
          }
          .width('100%')
          .padding({ left: 13 })
          .border({ width: { left: 2 }, color: $r('app.color.line') })
          .alignItems(HorizontalAlign.Start)
        }
        .constraintSize({ maxHeight: this.maxHeight })
        .width('100%')
        .padding({ left: 10 })
        .scrollBar(BarState.Auto)
        .edgeEffect(EdgeEffect.Spring)
        .margin({ bottom: 8 })
        .onScrollStop(() => {
          this.follow = this.scroller.isAtEnd();
        })
      }
    }
    .width('100%')
    .padding({ top: 2, bottom: 2 })
    .alignItems(HorizontalAlign.Start)
  }

  /** 点一下整组翻转（写回各段的 collapsed，滚动回收后展开态仍在）。 */
  private toggle(): void {
    const next: boolean = !this.open;
    for (let i = 0; i < this.blocks.length; i++) {
      this.blocks[i].collapsed = next;
    }
  }

  /** 内容增长贴内底：仅 active 段且跟尾位有效（onAreaChange 布局完成后触发）。 */
  private followTail(): void {
    if (this.live && this.follow) {
      this.scroller.scrollEdge(Edge.Bottom);
    }
  }

  // ── 扫光头行（桌面 nar-live 的手机侧等价物）──

  private syncShimmer(): void {
    if (!this.live) {
      this.stopShimmer();
      return;
    }
    if (this.shimmerTimer >= 0) {
      return;
    }
    const step: number = SHIMMER_TICK_MS / SHIMMER_SWEEP_MS;
    this.shimmerTimer = setInterval(() => {
      if (!this.live) {
        this.stopShimmer();
        return;
      }
      this.shimmer += step;
      if (this.shimmer > 1.2) {
        this.shimmer = -0.2;
      }
    }, SHIMMER_TICK_MS);
  }

  private stopShimmer(): void {
    if (this.shimmerTimer >= 0) {
      clearInterval(this.shimmerTimer);
      this.shimmerTimer = -1;
    }
  }

  /** 三个色标位置：亮带中心 this.shimmer，两侧各差 0.1（越界由引擎钳到端点）。 */
  private stopA(): number {
    return this.shimmer - 0.1;
  }

  private stopB(): number {
    return this.shimmer;
  }

  private stopC(): number {
    return this.shimmer + 0.1;
  }

  /** 星点呼吸：0.3 → 1 的三角波（与桌面 breathe 同节奏，不用额外定时器）。 */
  private sparkOpacity(): number {
    if (!this.live) {
      return 0.8;
    }
    const p: number = Math.abs(Math.sin(this.shimmer * Math.PI * 2));
    return 0.35 + 0.65 * p;
  }
}
