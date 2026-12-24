import { ChatMessage, ContentBlock, TextBlock, ThinkingBlock } from './ChatBlocks';
import { ArtifactTextSource, DocumentArtifact, DocumentPresentation, collectDocumentArtifacts, documentArtifactKind } from './DocumentArtifacts';
import { MarkdownText } from './MarkdownText';
import { extBadgeColor } from './ChatWire';
import { chatModel } from '../ChatModel';

function documentExt(path: string): string {
  const i: number = path.lastIndexOf('.');
  return i < 0 || i === path.length - 1 ? '' : path.substring(i + 1).toLowerCase();
}

function documentKindLabel(path: string): string {
  const kind: string = documentArtifactKind(path);
  if (kind === 'html') {
    return 'HTML';
  }
  if (kind === 'text') {
    return '纯文本';
  }
  return 'Markdown';
}

/** 只用于 assistant 聊天正文。文件预览、用户引用与普通 Markdown 不解释成果协议。 */
@ComponentV2
export struct DocumentMessageContent {
  @Param message: ChatMessage = new ChatMessage();
  @Param workspaceRoot: string = '';
  /** 选词「引用」回调（会话正文开启，文件预览等只读场景不传）。 */
  @Param onQuote: (text: string) => void = (_text: string) => {};
  @BuilderParam renderBlock: (block: ContentBlock, live: boolean) => void = this.emptyBlock;
  /** 一组连续思考段（整组渲染成一张思考卡，见 ThinkingCard）。 */
  @BuilderParam renderThinkingRun: (blocks: ThinkingBlock[], live: boolean) => void = this.emptyRun;

  @Builder
  emptyBlock(block: ContentBlock, live: boolean) {}

  @Builder
  emptyRun(blocks: ThinkingBlock[], live: boolean) {}

  /** 从 index 起连续的同组思考段（渲染层合并的单位）。 */
  private thinkingRunAt(index: number): ThinkingBlock[] {
    const out: ThinkingBlock[] = [];
    for (let i = index; i < this.message.blocks.length; i++) {
      const b: ContentBlock = this.message.blocks[i];
      if (!(b instanceof ThinkingBlock)) {
        break;
      }
      out.push(b);
    }
    return out;
  }

  @Computed
  get presentation(): DocumentPresentation {
    if (this.message.streaming || this.message.role !== 'assistant') return new DocumentPresentation();
    const sources: ArtifactTextSource[] = this.message.blocks.map((b: ContentBlock): ArtifactTextSource => {
      return { type: b.type, text: b instanceof TextBlock ? b.text : '' };
    });
    return collectDocumentArtifacts(sources, this.workspaceRoot);
  }

  private textOf(b: ContentBlock, index: number): string {
    const cleaned: string | undefined = this.presentation.texts.get(index);
    return cleaned !== undefined ? cleaned : (b instanceof TextBlock ? b.text : '');
  }

  @Builder
  documentCard(document: DocumentArtifact) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Row() {
          Text(documentExt(document.path).toUpperCase())
            .fontSize(9.5)
            .fontWeight(FontWeight.Bold)
            .fontColor(Color.White)
        }
        .width(32)
        .height(32)
        .borderRadius(8)
        .backgroundColor(extBadgeColor(documentExt(document.path)))
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        Column({ space: 4 }) {
          Text(document.title)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .width('100%')
          Text(document.path)
            .fontSize(11)
            .fontFamily('monospace')
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
          if (document.summary !== '') {
            Text(document.summary)
              .fontSize(12)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
          }
          Text(`${documentKindLabel(document.path)} · 打开文档`)
            .fontSize(11)
            .fontColor($r('app.color.text_secondary'))
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        Text('↗').fontSize(14).fontColor($r('app.color.text_secondary'))
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
    }
    .width('100%')
    .padding(14)
    .borderRadius(10)
    .backgroundColor($r('app.color.card_bg'))
    .border({ width: 1, color: $r('app.color.line') })
    .accessibilityText(`打开文档：${document.title}`)
    .onClick(() => { chatModel.openDocumentArtifact(document.path); })
  }

  build() {
    Column({ space: 8 }) {
      ForEach(this.message.blocks, (b: ContentBlock, index: number) => {
        if (b instanceof ThinkingBlock) {
          // 组首才渲染：整组一张卡（后续同组段在这里跳过）
          if (index === 0 || !(this.message.blocks[index - 1] instanceof ThinkingBlock)) {
            this.renderThinkingRun(this.thinkingRunAt(index), this.message.streaming)
          }
        } else if (b instanceof TextBlock) {
          if (this.textOf(b, index).trim() !== '') {
            MarkdownText({
              raw: this.textOf(b, index),
              live: this.message.streaming && index === this.message.blocks.length - 1,
              quotable: true,
              onQuote: (text: string) => { this.onQuote(text); }
            })
          }
        } else {
          this.renderBlock(b, this.message.streaming && index === this.message.blocks.length - 1)
        }
      }, (b: ContentBlock) => b.id)
      ForEach(this.presentation.documents, (document: DocumentArtifact) => {
        this.documentCard(document)
      }, (document: DocumentArtifact) => document.path)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
