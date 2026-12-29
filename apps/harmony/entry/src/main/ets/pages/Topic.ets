import { util } from '@kit.ArkTS'
import { preferences } from '@kit.ArkData'
import { Frame, Space, message } from '../core/Space'
import { ApiError } from '../core/Client'
import { capture, isQuestion, statusName } from '../core/Feed'
import { documentWindow, unique } from '../core/Library'
import { firstGap, nodeLabel, overview, runningJob, TreeRow, visibleNodes } from '../core/Topics'
import { fillMapNode, getMapNodeDetail, getTopic, getTopicMap, getTopicMapSummary, organizeTopicMap } from '../generated/api'
import { CardSummary, DocumentListItem, Job, MapNodeDetail, MapNodeDocument, MapSummary, MapTreeNode, Topic } from '../generated/models'
import { ACCENT, Action, BODY, dateText, DocumentRow, Field, Glyph, GOLD, GREEN, Heading, Hint, IconButton, INK,
  LINE, LineItem, MUTED, Pill, RED, Segments, SUBTLE, SURFACE, TopBar, WASH, docTitle } from '../ui/Elements'

@Component
export struct TopicPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State topic: Topic | null = null
  @State job: Job | null = null
  @State docs: DocumentListItem[] = []
  @State total: number = 0
  @State rows: TreeRow[] = []
  @State collapsed: string[] = []
  @State summary: MapSummary | null = null
  @State tab: number = 0
  @State draft: string = ''
  private submittedText: string = ''
  private submittedId: string = ''
  @State input: boolean = false
  @State loading: boolean = true
  @State refreshing: boolean = false
  @State busy: boolean = false
  @State error: string = ''
  @State mapError: string = ''
  @State docsError: string = ''
  private roots: MapTreeNode[] = []
  private version: number = 0
  private timer: number = 0
  private store: preferences.Preferences | null = null
  private collapseKey: string = ''
  private cursor: number = 0
  private retryMore: boolean = false
  private pageTicket: number = 0
  @State paging: boolean = false

  aboutToAppear(): void {
    this.collapseKey = 'map.' + this.app.user!.id + '.' + this.frame.id
    try {
      this.store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!, { name: 'inwit' })
      this.collapsed = JSON.parse(this.store.getSync(this.collapseKey, '[]') as string) as string[]
    } catch {}
    this.app.guard(this.frame.key, () => {
      if (this.busy) return
      if (this.input) this.input = false
      else if (this.draft.trim()) this.app.ask('丢弃草稿？', '主题中还有一条未提交的笔记。', '丢弃', () => this.app.finish(this.frame.key))
      else this.app.finish(this.frame.key)
    })
    this.wake()
  }

  aboutToDisappear(): void { this.version++; clearTimeout(this.timer) }

  private wake(): void {
    clearTimeout(this.timer)
    if (this.active && this.foreground) this.load()
    else this.version++
  }

  private async load(): Promise<void> {
    clearTimeout(this.timer)
    const version = ++this.version
    this.paging = false
    const id = this.frame.id
    this.loading = !this.topic
    this.error = ''
    this.mapError = ''
    this.docsError = ''
    try {
      const topic = await getTopic(id)
      if (version !== this.version) return
      this.topic = topic
      await Promise.all([
        getTopicMap(id).then(data => {
          if (version === this.version) {
            this.roots = data.nodes || []
            this.rows = visibleNodes(this.roots, this.collapsed)
          }
        }).catch((e: Error) => { if (version === this.version) this.mapError = message(e) }),
        getTopicMapSummary(id).then(data => { if (version === this.version) this.summary = data }).catch(() => {}),
        runningJob(id).then(data => { if (version === this.version) this.job = data }).catch(() => {}),
        this.page(false, version)
      ])
    } catch (e) { if (version === this.version) this.error = message(e as Error) }
    finally {
      if (version === this.version) {
        this.loading = false
        this.refreshing = false
        if (this.active && this.foreground && (this.job || (this.cursor <= 100 && this.docs.some(item => item.status === 'pending')))) {
          this.timer = setTimeout(() => this.load(), 5500)
        }
      }
    }
  }

  private async page(more: boolean, version: number): Promise<void> {
    if (more && this.paging) return
    this.docsError = ''
    this.retryMore = more
    this.paging = true
    const ticket = ++this.pageTicket
    try {
      const results = await documentWindow(this.frame.id, 0, this.cursor, more,
        () => version === this.version && ticket === this.pageTicket)
      if (!results || version !== this.version || ticket !== this.pageTicket) return
      this.docs = more ? unique(this.docs, results.items) : results.items
      this.total = results.total
      this.cursor = results.next
    } catch (e) {
      if (version === this.version && ticket === this.pageTicket) this.docsError = message(e as Error)
    } finally {
      if (version === this.version && ticket === this.pageTicket) this.paging = false
    }
  }

  private async send(): Promise<void> {
    if (this.busy) return
    this.busy = true
    const text = this.draft
    try {
      if (!this.submittedId || this.submittedText !== text) {
        this.submittedId = util.generateRandomUUID()
        this.submittedText = text
      }
      const doc = await capture(text, this.frame.id, 0, this.submittedId)
      this.submittedText = ''
      this.submittedId = ''
      if (this.draft === text) this.draft = ''
      this.input = false
      if (this.frame.key === this.app.top) this.app.open('reader', doc.id)
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  private async organize(fill: boolean = false): Promise<void> {
    if (this.busy || this.job) return
    const gap = firstGap(this.roots)
    if (fill && !gap) {
      this.app.notify(this.summary?.uncoveredNodes ? '有卡片待确认，请先查看对应文档' : '没有未覆盖的节点')
      return
    }
    this.busy = true
    try {
      this.job = fill ? await fillMapNode(gap) : await organizeTopicMap(this.frame.id)
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.wake(), 3500)
    } catch (e) {
      this.app.notify(message(e as Error))
      if (e instanceof ApiError && e.status === 409) this.wake()
    } finally { this.busy = false }
  }

  private toggle(id: string): void {
    this.collapsed = this.collapsed.includes(id) ? this.collapsed.filter(item => item !== id) : this.collapsed.concat(id)
    this.rows = visibleNodes(this.roots, this.collapsed)
    try {
      this.store?.putSync(this.collapseKey, JSON.stringify(this.collapsed))
      this.store?.flush().catch(() => {})
    } catch {}
  }

  @Builder
  private mapNode(item: TreeRow) {
    Row({ space: 7 }) {
      if (item.depth) { Blank().width(item.depth * 13).layoutWeight(0) }
      if (item.node.children.length) {
        if (this.collapsed.includes(item.node.id)) {
          IconButton({ icon: $r('app.media.ic_chevron_right'), label: '展开', action: () => this.toggle(item.node.id) })
        } else {
          IconButton({ icon: $r('app.media.ic_chevron_down'), label: '收起', action: () => this.toggle(item.node.id) })
        }
      } else {
        Column() {
          Row().width(9).height(9).borderRadius(5).backgroundColor(item.node.status === 'covered' ? GREEN : item.node.status === 'learning' ? GOLD : LINE)
        }.width(31)
      }
      Column({ space: 6 }) {
        Text(item.node.title).fontSize(16).lineHeight(23).fontColor(INK).fontWeight(FontWeight.Medium)
        Text(nodeLabel(item.node)).fontSize(12).fontColor(MUTED)
      }.alignItems(HorizontalAlign.Start).layoutWeight(1).onClick(() => this.app.open('node', item.node.id, this.frame.id))
      Text(Math.round(item.node.mastery * 100) + '%').fontSize(13).fontColor(RED)
        .onClick(() => this.app.open('node', item.node.id, this.frame.id))
      Glyph($r('app.media.ic_chevron_right'), 14, MUTED)
    }.padding({ top: 12, bottom: 12 }).width('100%').border({ width: { bottom: 0.6 }, color: LINE })
  }

  @Builder
  private mapPane() {
    if (this.job) {
      LineItem({ title: this.job.summary || '整理知识地图', value: statusName(this.job.status), icon: $r('app.media.ic_sparkles'),
        action: () => this.app.open('job', this.job!.id) })
    } else if (this.topic?.status === 'active') {
      Row({ space: 12 }) {
        Pill({ label: '整理地图', icon: $r('app.media.ic_network'), selected: true, action: () => this.organize() })
        if (this.summary?.uncoveredNodes) {
          Pill({ label: '补充节点', icon: $r('app.media.ic_sparkles'), action: () => this.organize(true) })
        }
      }.width('100%')
    }
    if (this.mapError || !this.rows.length) {
      Hint({ error: this.mapError, retry: () => this.load(), text: '还没有知识地图', icon: $r('app.media.ic_map'),
        detail: '添加相关文档后，可以按学习目标整理地图。' })
    }
    ForEach(this.rows, (item: TreeRow) => {
      this.mapNode(item)
    }, (item: TreeRow) => item.node.id + item.node.title + item.depth + nodeLabel(item.node) + item.node.mastery)
  }

  @Builder
  private contributions() {
    Column({ space: 12 }) {
      Field({ value: $draft, multiline: true, hint: '记下新内容，或以问号结尾提问…', max: 100000 })
      Row({ space: 8 }) {
        IconButton({ icon: $r('app.media.ic_file_up'), label: '导入文件', action: () => this.app.open('import', '', this.frame.id) })
        IconButton({ icon: $r('app.media.ic_camera'), label: '拍照', action: () => this.app.open('import', 'camera', this.frame.id) })
        IconButton({ icon: $r('app.media.ic_notebook_pen'), label: '空白文档',
          action: () => this.app.open('reader', 'new', this.frame.id) })
        Blank()
        if (this.busy) {
          LoadingProgress().width(28).height(28).color(ACCENT)
        } else {
          Pill({ label: isQuestion(this.draft, 0) ? '提问' : '记下', selected: !!this.draft.trim(),
            action: () => { if (this.draft.trim()) this.send() } })
        }
      }.width('100%')
    }.width('100%').padding(12).backgroundColor(SURFACE).borderRadius(17)
  }

  @Builder
  private library() {
    if (this.docsError || !this.docs.length) {
      Hint({ error: this.docsError, retry: () => this.page(this.retryMore, this.version), text: '主题下还没有文档',
        detail: '点右上角的加号，写下笔记或导入资料。' })
    }
    ForEach(this.docs, (doc: DocumentListItem) => {
      if (this.tab === 2) {
        Column({ space: 6 }) {
          Text(dateText(doc.updatedAt)).fontSize(12).fontColor(MUTED)
          Text(docTitle(doc)).fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
          Text(doc.answer || doc.preview || doc.description || '查看文档').fontSize(15).lineHeight(23).fontColor(BODY)
            .maxLines(6).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%').padding(15).alignItems(HorizontalAlign.Start).backgroundColor(SURFACE).borderRadius(16)
        .onClick(() => this.app.open('reader', doc.id))
      } else {
        DocumentRow({ doc: doc })
      }
    }, (doc: DocumentListItem) => doc.id + doc.updatedAt + doc.status)
    if (this.cursor < this.total && !this.docsError) {
      Action({ label: '更早的文档', primary: false, busy: this.paging, action: () => this.page(true, this.version) })
    }
  }

  build() {
    Column() {
      TopBar({ title: this.topic?.title || '主题', sub: this.topic?.status === 'archived' ? '已归档' : '',
        icon: $r('app.media.ic_settings'), label: '主题设置', action: () => this.app.open('topicEdit', this.frame.id),
        rightIcon: $r('app.media.ic_plus'), rightLabel: '添加文档', right: () => {
          if (this.topic?.status === 'archived') this.app.notify('请先恢复主题')
          else this.input = !this.input
        } })
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll() {
          Column({ space: 13 }) {
            if (this.loading || this.error) {
              Hint({ loading: this.loading, error: this.error, retry: () => this.load() })
            } else if (this.topic) {
              if (this.input) { this.contributions() }
              Column({ space: 12 }) {
                Text(this.topic.goal || '添加学习目标').fontColor(BODY).fontSize(16).lineHeight(24)
                  .onClick(() => this.app.open('topicEdit', this.frame.id))
                if (this.summary) {
                  Row({ space: 8 }) {
                    Text(overview(this.summary)).fontSize(13).fontColor(BODY).layoutWeight(1)
                    Text(Math.round(this.summary.masteryPct) + '%').fontSize(17).fontWeight(FontWeight.Bold).fontColor(RED)
                  }.width('100%')
                  Progress({ value: this.summary.masteryPct, total: 100 }).color(ACCENT).backgroundColor(SURFACE).width('100%')
                }
              }.padding(16).width('100%').backgroundColor(WASH).borderRadius(18).alignItems(HorizontalAlign.Start)
              Segments({ labels: ['文档 ' + this.total, '知识地图', '动态'], index: this.tab,
                change: (i: number) => { this.tab = i } })
              if (this.tab === 1) { this.mapPane() }
              else { this.library() }
            }
          }.padding(17).width('100%').constraintSize({ maxWidth: 820 }).alignItems(HorizontalAlign.Start)
        }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
      }.layoutWeight(1).onRefreshing(() => this.load())
    }.width('100%').height('100%')
  }
}

@Component
export struct NodePage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @State detail: MapNodeDetail | null = null
  @State error: string = ''
  @State loading: boolean = true
  @State busy: boolean = false
  @State archived: boolean = false
  @State job: Job | null = null

  aboutToAppear(): void { this.wake() }

  private async wake(): Promise<void> {
    if (!this.active) return
    this.error = ''
    try {
      this.detail = await getMapNodeDetail(this.frame.id)
      const topic = await getTopic(this.detail.node.topicId)
      this.archived = topic.status === 'archived'
      this.job = await runningJob(topic.id)
    } catch (e) { this.error = message(e as Error) }
    finally { this.loading = false }
  }

  private async fill(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const job = await fillMapNode(this.frame.id)
      this.job = job
      this.app.open('job', job.id)
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  build() {
    Column() {
      TopBar({ title: this.detail?.node.title || '知识点', sub: '知识地图' })
      Scroll() {
        Column({ space: 10 }) {
          if (this.loading || this.error) {
            Hint({ loading: this.loading, error: this.error, retry: () => this.wake() })
          } else if (this.detail) {
            Text(this.detail.node.title).fontSize(22).fontWeight(FontWeight.Bold).fontColor(INK)
            if (this.detail.node.note) { Text(this.detail.node.note).fontSize(16).lineHeight(25).fontColor(BODY) }
            Text('掌握率 ' + Math.round(this.detail.node.mastery * 100) + '%').fontColor(RED).fontSize(14)
            if (this.job) {
              LineItem({ title: this.job.summary || '正在整理', value: statusName(this.job.status),
                action: () => this.app.open('job', this.job!.id) })
            } else if (!this.archived && this.detail.node.status === 'uncovered') {
              Action({ label: this.detail.node.proposedCount ? '有卡片待确认' : '让 AI 补充这个节点',
                disabled: this.detail.node.proposedCount > 0, busy: this.busy, action: () => this.fill() })
            }
            Heading({ title: '卡片', hint: String(this.detail.cards.length) })
            ForEach(this.detail.cards, (card: CardSummary) => {
              LineItem({ title: card.concept, detail: card.tags.join(' · '), icon: $r('app.media.ic_layers'),
                action: () => this.app.open('card', card.id) })
            }, (card: CardSummary) => card.id + card.concept)
            Heading({ title: '文档', hint: String(this.detail.documents.length) })
            ForEach(this.detail.documents, (doc: MapNodeDocument) => {
              LineItem({ title: doc.title || '未命名文档', value: dateText(doc.updatedAt), icon: $r('app.media.ic_file_text'),
                action: () => this.app.open('reader', doc.id) })
            }, (doc: MapNodeDocument) => doc.id + doc.updatedAt)
          }
        }.padding(20).width('100%').constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
