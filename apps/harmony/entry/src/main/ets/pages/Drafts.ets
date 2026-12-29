import { Space, message } from '../core/Space'
import { DraftSummary } from '../core/Drafts'
import { BODY, dateText, Hint, IconButton, INK, LineItem, MUTED, RED, SURFACE, TopBar, WASH } from '../ui/Elements'

@Component
export struct DraftLink {
  @Consume app: Space

  build() {
    Column() {
      LineItem({ title: '本机有 ' + this.app.recoveries.length + ' 份未同步草稿', detail: '可继续编辑并另存为文档',
        icon: $r('app.media.ic_notebook_pen'), action: () => this.app.open('drafts') })
    }.width('100%').backgroundColor(WASH).borderRadius(16).padding({ left: 14, right: 14 }).margin({ bottom: 12 })
  }
}

@Component
export struct DraftPage {
  @Consume app: Space
  @Prop @Watch('load') active: boolean
  @State rows: DraftSummary[] = []
  @State error: string = ''
  @State loading: boolean = true
  private version: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.version++ }

  private async load(): Promise<void> {
    const version = ++this.version
    const book = this.app.book
    if (!this.active || !book) return
    this.error = ''
    this.loading = true
    try {
      const keys = await book.list()
      const rows: DraftSummary[] = []
      for (const key of keys) {
        if (version !== this.version || book !== this.app.book) return
        rows.push(await book.summary(key))
      }
      if (version !== this.version || book !== this.app.book) return
      this.rows = rows.sort((a: DraftSummary, b: DraftSummary) => b.updated - a.updated)
      this.app.recoveries = keys
    } catch (e) {
      if (version === this.version) this.error = message(e as Error)
    } finally {
      if (version === this.version) this.loading = false
    }
  }

  private async discard(item: DraftSummary): Promise<void> {
    const book = this.app.book
    if (!book) return
    try {
      await book.remove(item.key)
      if (book === this.app.book) this.load()
    } catch { this.app.notify('草稿未删除，请重试') }
  }

  build() {
    Column() {
      TopBar({ title: '本机草稿' })
      List({ space: 12 }) {
        ListItem() {
          Text('草稿仅保存在这台设备上，只有当前账号能查看。打开后可继续编辑，点「保存副本」会新建文档，原文档保持不变。')
            .fontSize(14).fontColor(BODY).lineHeight(22)
        }
        if (this.loading || this.error || !this.rows.length) {
          ListItem() { Hint({ text: '没有未同步的草稿', loading: this.loading, error: this.error, retry: () => this.load() }) }
        }
        ForEach(this.rows, (row: DraftSummary) => {
          ListItem() {
            Row({ space: 8 }) {
              Column({ space: 6 }) {
                Text(row.title).fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(row.unreadable ? '文件仍在本机，请稍后重试' : dateText(new Date(row.updated).toISOString()) + '  ·  继续编辑')
                  .fontSize(13).fontColor(MUTED)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start).onClick(() => {
                if (row.unreadable) this.load()
                else this.app.open('reader', 'draft', row.key)
              })
              IconButton({ icon: $r('app.media.ic_trash2'), label: '删除本机草稿', color: RED,
                action: () => this.app.ask('删除这份本机草稿？', '删除后无法恢复，线上文档不会受到影响。', '删除',
                  () => this.discard(row)) })
            }.padding(16).width('100%').backgroundColor(SURFACE).borderRadius(16)
          }
        }, (row: DraftSummary) => row.key + String(row.updated))
      }.width('100%').layoutWeight(1).padding(18).constraintSize({ maxWidth: 720 }).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
