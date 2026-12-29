import { common } from '@kit.AbilityKit'
import { Space } from '../core/Space'
import { hrefOf, Paragraph, paragraphs, SpanText } from '../core/Dialogue'
import { BODY, INK, LINE, RED, SUBTLE, SURFACE } from './Elements'

@Component
export struct Markdown {
  @Consume app: Space
  @Prop @Watch('updateText') source: string
  @State blocks: Paragraph[] = []

  aboutToAppear(): void { this.updateText() }

  private updateText(): void { this.blocks = paragraphs(this.source) }

  private follow(href: string): void {
    const safe = hrefOf(href)
    if (safe.startsWith('/docs/')) this.app.open('reader', safe.slice(6))
    else if (safe.startsWith('/topics/')) this.app.open('topic', safe.slice(8))
    else if (safe.startsWith('https://')) {
      this.app.ask('打开外部网页？', safe, '打开', () => {
        const context = this.getUIContext().getHostContext() as common.UIAbilityContext
        context.openLink(safe).catch(() => this.app.notify('无法打开链接'))
      })
    }
  }

  @Builder
  private table(rows: string[][]) {
    Scroll() {
      Column() {
        ForEach(rows, (row: string[], i: number) => {
          Row() {
            ForEach(row, (cell: string, j: number) => {
              Text(cell).width(142).fontSize(14).lineHeight(21).padding(8).fontColor(INK)
                .fontWeight(i === 0 ? FontWeight.Bold : FontWeight.Regular)
            }, (cell: string, j: number) => String(j) + cell)
          }.backgroundColor(i === 0 ? SUBTLE : SURFACE).border({ width: { bottom: 0.6 }, color: LINE })
        }, (row: string[], i: number) => String(i) + row.join('/'))
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.Start)
  }

  @Builder
  private paragraph(block: Paragraph) {
    if (block.cells) {
      this.table(block.cells)
    } else if (block.image) {
      Image(block.image).width('100%').constraintSize({ maxHeight: 260 }).objectFit(ImageFit.Contain)
    } else {
      Text() {
        ForEach(block.parts, (part: SpanText, i: number) => {
          Span(part.text).fontWeight(block.level || part.bold ? FontWeight.Bold : FontWeight.Regular)
            .fontColor(part.href ? RED : block.level ? INK : BODY)
            .fontSize(part.mono ? 14 : block.level ? 20 - Math.min(block.level, 4) : 16)
            .fontStyle(part.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontFamily(part.mono ? 'monospace' : 'HarmonyOS Sans')
            .decoration({ type: part.strike ? TextDecorationType.LineThrough :
              part.href ? TextDecorationType.Underline : TextDecorationType.None })
            .onClick(() => { if (part.href) this.follow(part.href) })
        }, (part: SpanText, i: number) => String(i) + part.text)
      }.fontColor(INK).lineHeight(25).width('100%').copyOption(CopyOptions.LocalDevice)
      .padding(block.code ? 12 : 0).borderRadius(9).backgroundColor(block.code ? SUBTLE : Color.Transparent)
    }
  }

  build() {
    Column({ space: 8 }) {
      ForEach(this.blocks, (item: Paragraph) => {
        this.paragraph(item)
      }, (item: Paragraph) => item.key + JSON.stringify(item))
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
