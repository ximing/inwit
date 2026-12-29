import { Ui } from '../core/Layout'
import { RecentView } from '../core/Client'
import { Frame, Space, message } from '../core/Space'
import { documentWindow, resultCount, search, unique } from '../core/Library'
import { QuickCapture } from '../ui/QuickCapture'
import { DraftLink } from './Drafts'
import { saveInfo } from '../core/Writer'
import { deleteDocument, retryDocument } from '../generated/api'
import { DocumentListItem, SearchAnnotation, SearchCard, SearchResult } from '../generated/models'
import { Action, BODY, DocumentRow, Field, Glyph, Heading, Hint, IconButton, INK, LINE, LineItem, MUTED,
  RED, Segments, SUBTLE, SURFACE, TopBar, TopicStrip, docTitle } from '../ui/Elements'

@Component
export struct Documents {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State docs: DocumentListItem[] = []
  @State topic: string = ''
  @State filter: number = 0
  @State total: number = 0
  @State error: string = ''
  @State busy: boolean = false
  @State pulling: boolean = false
  @State creating: boolean = false
  @State filters: boolean = false
  @State compact: boolean = false
  @State editing: DocumentListItem | null = null
  @State title: string = ''
  @State move: string = ''
  @State working: boolean = false
  private cursor: number = 0
  private retryMore: boolean = false
  private ticket: number = 0
  private timer: number = 0
  private list: Scroller = new Scroller()
  private recent: RecentView = new RecentView()

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.ticket++; clearTimeout(this.timer) }

  private wake(): void {
    clearTimeout(this.timer)
    if (!this.foreground) this.recent.clear()
    if (this.active && this.foreground) {
      if (this.app.allDocuments) {
        this.app.allDocuments = false
        if (this.filter || this.topic) {
          this.filter = 0
          this.topic = ''
          this.load()
          return
        }
        this.list.scrollTo({ xOffset: 0, yOffset: 0 })
      }
      const delay = this.recent.remaining(this.revision)
      if (!delay) this.load(false, true)
      else this.poll(delay)
    } else {
      this.ticket++
      this.busy = false
      this.pulling = false
      if (this.app.tab !== 1) this.close()
    }
  }

  private async load(more: boolean = false, keep: boolean = false): Promise<void> {
    if (more && this.busy) return
    clearTimeout(this.timer)
    const version = ++this.ticket
    const loaded = this.recent.begin(this.revision)
    this.error = ''
    this.retryMore = more
    this.busy = true
    if (!keep && !more) {
      this.total = 0
      this.docs = []
      this.cursor = 0
      this.list.scrollTo({ xOffset: 0, yOffset: 0 })
    }
    try {
      const page = await documentWindow(this.topic, this.filter, this.cursor, more, () => version === this.ticket)
      if (!page || this.ticket !== version) return
      this.docs = more ? unique(this.docs, page.items) : page.items
      this.cursor = page.next
      this.total = page.total
      loaded()
    } catch (e) {
      if (version === this.ticket) this.error = message(e as Error)
    } finally {
      if (version === this.ticket) {
        this.busy = false
        this.pulling = false
        this.poll(5500)
      }
    }
  }

  private poll(delay: number): void {
    if (this.active && this.foreground && !this.error && this.cursor <= 100 &&
      this.docs.some(item => item.status === 'pending')) {
      this.timer = setTimeout(() => this.load(false, true), delay)
    }
  }

  private openEditor(doc: DocumentListItem): void {
    this.filters = false
    this.editing = doc
    this.title = doc.title || ''
    this.move = doc.topicId || ''
    this.creating = false
    this.app.guard(0, () => this.close())
  }

  private close(): void {
    this.creating = false
    this.filters = false
    this.editing = null
    if (this.app.tab === 1) this.app.guard(0)
  }

  private async apply(kind: string, doc: DocumentListItem): Promise<void> {
    if (this.working) return
    this.working = true
    try {
      if (kind === 'delete') {
        await deleteDocument(doc.id)
        this.app.notify('已移至回收站')
      } else if (kind === 'retry') {
        await retryDocument(doc.id)
        this.app.notify('已重新加入队列')
      } else {
        await saveInfo(doc, this.title, this.move)
        this.app.notify('文档信息已更新')
      }
      this.close()
      this.app.refresh++
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally { this.working = false }
  }

  private start(kind: string, mode: string): void {
    this.close()
    if (kind === 'reader') this.app.open('reader', 'new', this.topic)
    else this.app.open(kind, mode, this.topic)
  }

  @Builder
  private actions(doc: DocumentListItem) {
    Column({ space: 14 }) {
      Heading({ title: '文档信息', link: '取消', action: () => this.close() })
      Field({ label: '标题', hint: '使用正文作为标题', value: $title, max: 500 })
      TopicStrip({ first: '无主题', selected: this.move, change: (id: string) => { this.move = id } })
      Action({ label: '保存修改', busy: this.working, action: () => this.apply('save', doc) })
      if (doc.status === 'failed') {
        LineItem({ title: '重新消化', detail: doc.failReason || '', icon: $r('app.media.ic_rotate_cw'),
          action: () => this.app.ask('重新消化文档？', '会再次调用模型处理《' + docTitle(doc) + '》，可能产生用量。', '重新消化',
            () => { this.apply('retry', doc) }) })
      }
      LineItem({ title: '移至回收站', icon: $r('app.media.ic_trash2'), action: () => {
        this.app.ask('移至回收站？', '可在「我的」中恢复《' + docTitle(doc) + '》。', '移至回收站',
          () => { this.apply('delete', doc) })
      } })
    }.padding(Ui.inset).width('100%').backgroundColor(SURFACE).borderRadius(Ui.radius)
  }

  @Builder
  private createMenu() {
    Column() {
      Heading({ title: '新建', link: '收起', action: () => this.close() })
      QuickCapture({ submitted: () => this.close() })
      LineItem({ title: '空白文档', icon: $r('app.media.ic_notebook_pen'), action: () => this.start('reader', '') })
      LineItem({ title: '导入文件', detail: 'PDF、Word、EPUB、Markdown、TXT',
        icon: $r('app.media.ic_file_up'), action: () => this.start('import', 'file') })
      LineItem({ title: '拍照识别', icon: $r('app.media.ic_camera'), action: () => this.start('import', 'camera') })
      LineItem({ title: '从相册选择', icon: $r('app.media.ic_image'), action: () => this.start('import', 'album') })
    }.width('100%')
  }

  private toggleNew(): void {
    if (this.creating) { this.close(); return }
    this.close()
    if (this.app.captureReady && !this.app.draft && !this.app.sending) this.app.pickTopic(this.topic)
    this.creating = true
    this.app.guard(0, () => this.close())
  }

  private selectTopic(id: string): void {
    this.close()
    if (this.topic === id) return
    this.topic = id
    this.load()
  }

  @Builder
  private filterBar() {
    Row({ space: Ui.small }) {
      Column() {
        Segments({ labels: ['全部', '消化中', '已消化', '失败'], index: this.filter, change: (i: number) => {
          this.close()
          this.filter = i
          this.load()
        } })
      }.layoutWeight(1)
      Button({ type: ButtonType.Normal }) {
        Row({ space: 4 }) {
          Glyph($r('app.media.ic_sliders_horizontal'), 15, this.filters || this.topic ? RED : BODY)
          Text('筛选').fontSize(Ui.label).fontColor(this.filters || this.topic ? RED : BODY)
        }
      }.height(Ui.compactTouch).padding({ left: Ui.gap, right: Ui.gap }).backgroundColor(Color.Transparent)
      .accessibilityText('筛选主题与列表显示').accessibilitySelected(this.filters || !!this.topic)
      .onClick(() => {
        if (this.filters) this.close()
        else { this.filters = true; this.app.guard(0, () => this.close()) }
      }).id('document-filter')
    }.width('100%').padding({ left: Ui.inset, right: Ui.gap })
    if (this.filters) {
      Column({ space: Ui.small }) {
        Heading({ title: '按主题筛选', link: '收起', action: () => this.close() })
        TopicStrip({ selected: this.topic, change: (id: string) => this.selectTopic(id) })
        Row() {
          Text('显示文档摘要').fontSize(14).fontColor(BODY)
          Blank()
          Toggle({ type: ToggleType.Switch, isOn: !this.compact }).selectedColor(RED)
            .accessibilityText('显示文档摘要').onChange((value: boolean) => { this.compact = !value })
        }.width('100%').height(Ui.touch)
      }.padding({ left: Ui.edge, right: Ui.edge, top: Ui.small, bottom: Ui.gap }).width('100%')
      .backgroundColor(SURFACE).border({ width: { bottom: Ui.hairline }, color: LINE })
    } else if (this.topic) {
      Row({ space: Ui.gap }) {
        Glyph($r('app.media.ic_tags'), 15, RED)
        Text(this.app.topics.find(t => t.id === this.topic)?.title || '已筛选主题').fontSize(Ui.label)
          .fontColor(RED).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        IconButton({ label: '清除主题筛选', icon: $r('app.media.ic_x'), hitSide: Ui.compactTouch,
          iconSize: 16, action: () => this.selectTopic('') })
      }.padding({ left: Ui.edge, right: Ui.small }).width('100%')
    }
  }

  @Builder
  private library() {
    Refresh({ refreshing: $$this.pulling }) {
      List({ scroller: this.list }) {
        if (this.app.recoveries.length) { ListItem() { DraftLink() } }
        ForEach(this.docs, (doc: DocumentListItem) => {
          ListItem() {
            DocumentRow({ doc: doc, compact: this.compact, onLong: () => this.openEditor(doc) })
          }
        }, (doc: DocumentListItem) => doc.id + doc.updatedAt + doc.status + doc.cardCount + doc.proposedCount)
        ListItem() {
          if (this.busy || this.error || !this.docs.length) {
            Hint({ text: this.topic || this.filter ? '没有符合条件的文档' : '还没有文档',
              detail: this.topic || this.filter ? '换个主题或状态再试。' : '点击右上角的加号，开始写作或导入文件。',
              loading: this.busy && !this.pulling, error: this.error, retry: () => this.load(this.retryMore, true) })
          } else if (this.cursor < this.total) {
            Action({ label: '加载更多', primary: false, action: () => this.load(true) })
          }
        }
      }.width('100%').height('100%').padding({ left: Ui.edge, right: Ui.small, bottom: Ui.edge })
      .scrollBar(BarState.Off)
    }.width('100%').height('100%')
    .onRefreshing(() => { this.app.sync(); this.load(false, true) })
  }

  build() {
    Column() {
      TopBar({ title: '文档', back: false, detail: this.docs.length ? this.total + ' 篇' : '',
        icon: $r('app.media.ic_search'), label: '搜索', action: () => this.app.open('search', this.topic),
        rightIcon: $r('app.media.ic_plus'), rightLabel: '新建', right: () => this.toggleNew() })
      if (!this.creating && !this.editing) { this.filterBar() }
      Stack({ alignContent: Alignment.Top }) {
        Column() { this.library() }.height('100%').width('100%')
          .visibility(this.creating || this.editing ? Visibility.Hidden : Visibility.Visible)
        if (this.creating || this.editing) {
          Scroll() {
            Column() {
              if (this.creating) { this.createMenu() }
              else if (this.editing) { this.actions(this.editing) }
            }.padding({ left: Ui.edge, right: Ui.edge, bottom: 24 }).width('100%').constraintSize({ maxWidth: 700 })
          }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
        }
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%')
  }
}

@Component
export struct SearchPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('resume') active: boolean
  @Prop @Watch('resume') revision: number
  @State topic: string = ''
  @State query: string = ''
  @State busy: boolean = false
  @State error: string = ''
  @State result: SearchResult | null = null
  private version: number = 0
  private timer: number = 0

  aboutToAppear(): void {
    this.topic = this.frame.id
    this.query = this.frame.anchor
    this.resume()
  }
  aboutToDisappear(): void { clearTimeout(this.timer); this.version++ }

  private resume(): void {
    if (this.active && this.query) this.schedule(0)
  }

  private schedule(delay: number = 260): void {
    clearTimeout(this.timer)
    const version = ++this.version
    this.result = null
    this.error = ''
    this.busy = !!this.query.trim()
    if (this.busy) this.timer = setTimeout(() => this.run(version), delay)
  }

  private async run(version: number): Promise<void> {
    try {
      const records = await search(this.query, this.topic)
      if (version === this.version) this.result = records
    } catch (e) {
      if (version === this.version) this.error = message(e as Error)
    } finally {
      if (version === this.version) this.busy = false
    }
  }

  @Builder
  private matches(data: SearchResult) {
    if (data.documents.length) {
      Heading({ title: '文档', hint: String(data.documents.length) })
      ForEach(data.documents, (doc: DocumentListItem) => {
        DocumentRow({ doc: doc })
      }, (doc: DocumentListItem) => doc.id + doc.updatedAt)
    }
    if (data.cards.length) {
      Heading({ title: '卡片', hint: String(data.cards.length) })
      ForEach(data.cards, (card: SearchCard) => {
        LineItem({ title: card.concept, detail: card.example || card.confusionPoint || card.tags.join(' · '),
          icon: $r('app.media.ic_layers'), action: () => this.app.open('card', card.id) })
      }, (card: SearchCard) => card.id)
    }
    if (data.annotations.length) {
      Heading({ title: '批注', hint: String(data.annotations.length) })
      ForEach(data.annotations, (note: SearchAnnotation) => {
        LineItem({ title: note.quote || note.note || '图片批注', detail: [note.note, note.documentTitle].filter((text: string | null) => !!text).join(' · '),
          icon: $r('app.media.ic_quote'), action: () => this.app.open('reader', note.documentId, 'annotation:' + note.id) })
      }, (note: SearchAnnotation) => note.id)
    }
  }

  build() {
    Column() {
      TopBar({ title: '搜索', sub: '文档、卡片与批注' })
      Column({ space: 12 }) {
        TextInput({ text: this.query, placeholder: '搜索知识库' }).height(Ui.touch).fontSize(Ui.item)
          .fontColor(INK).placeholderColor(MUTED).backgroundColor(SUBTLE).borderRadius(15)
          .enterKeyType(EnterKeyType.Search).maxLength(200).defaultFocus(true)
          .cancelButton({ style: CancelButtonStyle.INPUT })
          .onChange((value: string) => { this.query = value; this.schedule() }).onSubmit(() => this.schedule(0))
        TopicStrip({ selected: this.topic, change: (id: string) => { this.topic = id; this.schedule(0) } })
      }.padding({ left: Ui.edge, right: Ui.edge, bottom: 10 })
      Scroll() {
        Column() {
          if (this.result && resultCount(this.result)) {
            this.matches(this.result)
          } else {
            Hint({ loading: this.busy, error: this.error, retry: () => this.schedule(0),
              icon: $r('app.media.ic_search'), text: this.query.trim() ? '没有匹配的内容' : '想找什么？',
              detail: this.query.trim() ? '试试更短的词，或切换主题。' : '输入关键词，在原文、卡片和批注中查找。' })
          }
        }.padding({ left: Ui.edge, right: Ui.edge, bottom: 32 }).width('100%').constraintSize({ maxWidth: 840 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
