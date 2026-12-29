import { Space, message } from '../core/Space'
import { archivePage, ArchivedItem, changeArchive, entryList, revisionDetails, revisions } from '../core/Settings'
import { unique } from '../core/Library'
import { listMemoryCollections } from '../generated/api'
import { MemoryCollection, MemoryEntry, MemoryRevision } from '../generated/models'
import { Action, BODY, dateText, Heading, Hint, INK, LINE, LineItem, MUTED, Pill, RED, Segments, SURFACE, TopBar } from '../ui/Elements'

@Component
export struct ArchivePage {
  @Consume app: Space
  @State tab: number = 0
  @State items: ArchivedItem[] = []
  @State total: number = 0
  @State loading: boolean = true
  @State busy: boolean = false
  @State error: string = ''
  private version: number = 0
  private page: number = 1
  private scroller: Scroller = new Scroller()

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.version++ }

  private async load(append: boolean = false): Promise<void> {
    const token = ++this.version
    const page = append ? this.page + 1 : 1
    this.error = ''
    this.loading = true
    try {
      const data = await archivePage(this.tab, page)
      if (token !== this.version) return
      this.items = append ? unique(this.items, data.items) : data.items
      this.total = data.total
      this.page = page
    } catch (e) { if (token === this.version) this.error = message(e as Error) }
    finally { if (token === this.version) this.loading = false }
  }

  private async apply(id: string, destroy: boolean, type: number): Promise<void> {
    if (this.busy || type !== this.tab) return
    this.busy = true
    try {
      await changeArchive(type, id, destroy)
      this.items = this.items.filter(item => item.id !== id)
      this.app.notify(destroy ? '已永久删除' : '已恢复')
      this.app.sync()
      this.app.refresh++
      this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
      await this.load()
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  private remove(item: ArchivedItem): void {
    const index = this.tab
    const detail = index === 0 ? '文档和随文档回收的卡片会一并删除，无法恢复。' : '删除后无法恢复。'
    this.app.ask('永久删除？', item.title.slice(0, 72) + '\n' + detail, '永久删除', () => this.apply(item.id, true, index))
  }

  build() {
    Column() {
      TopBar({ title: '回收站', sub: '移入后 30 天内可恢复' })
      Column() {
        Segments({ labels: ['文档', '卡片', '批注'], index: this.tab, change: (i: number) => {
          if (this.busy) return
          this.tab = i
          this.items = []
          this.total = 0
          this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
          this.load()
        } })
      }.padding({ left: 18, right: 18 })
      Scroll(this.scroller) {
        Column({ space: 12 }) {
          ForEach(this.items, (item: ArchivedItem) => {
            Column({ space: 10 }) {
              Text(item.title).fontSize(17).lineHeight(24).fontWeight(FontWeight.Medium).fontColor(INK)
                .maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (item.subtitle) {
                Text(item.subtitle).fontSize(14).fontColor(BODY).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              Text(dateText(item.deleted) + ' 移入').fontSize(12).fontColor(MUTED)
              Row({ space: 10 }) {
                Pill({ label: '恢复', selected: true, icon: $r('app.media.ic_rotate_ccw'),
                  action: () => this.apply(item.id, false, this.tab) })
                Pill({ label: '永久删除', action: () => this.remove(item) })
              }.enabled(!this.busy)
            }.width('100%').padding(16).backgroundColor(SURFACE).borderRadius(16).alignItems(HorizontalAlign.Start)
          }, (item: ArchivedItem) => item.id + item.deleted)
          if (this.loading || this.error || !this.items.length) {
            Hint({ text: '这里是空的', icon: $r('app.media.ic_trash2'), loading: this.loading, error: this.error,
              retry: () => this.load() })
          } else if (this.items.length < this.total) {
            Action({ label: '加载更多', primary: false, action: () => this.load(true) })
          }
        }.padding(18).constraintSize({ maxWidth: 760 }).width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}

@Component
export struct MemoryPage {
  @Consume app: Space
  @State groups: MemoryCollection[] = []
  @State entries: MemoryEntry[] = []
  @State history: MemoryRevision[] = []
  @State tab: number = 0
  @State total: number = 0
  @State error: string = ''
  @State expanded: string = ''
  @State loading: boolean = true
  private version: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.version++ }

  private async load(append: boolean = false): Promise<void> {
    const token = ++this.version
    this.loading = true
    this.error = ''
    try {
      if (this.tab === 2) {
        const page = await revisions(append ? this.history.length : 0)
        if (token !== this.version) return
        this.history = append ? unique(this.history, page.items) : page.items
        this.total = page.total
      } else {
        const data = await listMemoryCollections()
        if (token !== this.version) return
        this.groups = data.collections.filter(item => item.status === (this.tab === 0 ? 'active' : 'retired'))
        this.entries = data.entries
      }
    } catch (e) { if (token === this.version) this.error = message(e as Error) }
    finally { if (token === this.version) this.loading = false }
  }

  @Builder
  private collection(item: MemoryCollection) {
    Column({ space: 6 }) {
      LineItem({ title: item.title, value: item.entryCount + ' 条', detail: item.description,
        action: () => { this.expanded = this.expanded === item.id ? '' : item.id } })
      if (this.expanded === item.id) {
        ForEach(entryList(this.entries, item.id), (entry: MemoryEntry) => {
          Column({ space: 6 }) {
            Text(entry.body).fontSize(15).lineHeight(24).fontColor(entry.status === 'active' ? INK : MUTED)
              .copyOption(CopyOptions.InApp)
            Text((entry.status === 'retired' ? '已停用  ·  ' : '') + dateText(entry.updatedAt)).fontSize(12).fontColor(MUTED)
          }.padding({ top: 9, bottom: 12 }).width('100%').alignItems(HorizontalAlign.Start)
          .border({ width: { bottom: 0.6 }, color: LINE })
        }, (entry: MemoryEntry) => entry.id + entry.updatedAt)
      }
    }.width('100%').backgroundColor(SURFACE).borderRadius(17).padding({ left: 14, right: 14, bottom: 5 })
  }

  @Builder
  private changes(item: MemoryRevision) {
    Column({ space: 9 }) {
      Text(dateText(item.createdAt)).fontSize(12).fontColor(MUTED)
      Text(item.summary || '整理记忆').fontSize(16).lineHeight(23).fontColor(INK).fontWeight(FontWeight.Medium)
      ForEach(revisionDetails(item), (detail: string) => {
        Text(detail).fontSize(14).fontColor(BODY).lineHeight(21)
      }, (detail: string, index: number) => String(index) + detail)
      if (item.jobId) {
        Pill({ label: '查看任务', icon: $r('app.media.ic_list_checks'), action: () => this.app.open('job', item.jobId!) })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).backgroundColor(SURFACE).padding(15).borderRadius(16)
  }

  build() {
    Column() {
      TopBar({ title: '记忆', rightIcon: $r('app.media.ic_refresh_cw'), rightLabel: '刷新', right: () => this.load() })
      Column() {
        Segments({ labels: ['记忆集合', '已停用', '整理记录'], index: this.tab, change: (i: number) => {
          this.tab = i
          this.groups = []
          this.history = []
          this.expanded = ''
          this.load()
        } })
      }.padding({ left: 18, right: 18 })
      Scroll() {
        Column({ space: 12 }) {
          if (this.tab === 2) {
            ForEach(this.history, (revision: MemoryRevision) => {
              this.changes(revision)
            }, (revision: MemoryRevision) => revision.id)
            if (this.history.length < this.total && !this.error && !this.loading) {
              Action({ label: '更早的记录', primary: false, action: () => this.load(true) })
            }
          } else {
            ForEach(this.groups, (group: MemoryCollection) => {
              this.collection(group)
            }, (group: MemoryCollection) => group.id + group.updatedAt)
          }
          if (this.loading || this.error || (!this.history.length && !this.groups.length)) {
            Hint({ text: this.tab === 2 ? '暂无整理记录' : '暂无记忆集合', loading: this.loading,
              icon: $r('app.media.ic_brain'), error: this.error, retry: () => this.load() })
          }
        }.padding(18).width('100%').constraintSize({ maxWidth: 800 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
