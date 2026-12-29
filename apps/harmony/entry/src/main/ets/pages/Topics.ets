import { Frame, Space, message } from '../core/Space'
import { acceptTopicSuggestion, archiveTopic, createTopic, deleteTopic, dismissTopicSuggestion,
  getReviewTopicStats, getTopic, listTopicSuggestions, listTopics, restoreTopic,
  scanTopicSuggestions, updateTopic } from '../generated/api'
import { Topic, TopicSuggestion } from '../generated/models'
import { TopicRow, topicRows, TopicViewport } from '../core/Topics'
import { ACCENT, Action, BODY, Field, Glyph, Heading, Hint, INK, LineItem, MUTED, Pill, RED, Segments, SUBTLE,
  SURFACE, TopBar, WASH } from '../ui/Elements'

@Component
export struct Topics {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State current: number = 0
  @State rows: TopicRow[] = []
  @State suggestions: TopicSuggestion[] = []
  @State loading: boolean = true
  @State refreshing: boolean = false
  @State busy: boolean = false
  @State error: string = ''
  private version: number = 0
  private viewport: TopicViewport | null = null
  private first: number = 0
  private last: number = -1

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.stop() }

  private stop(): void {
    this.version++
    this.viewport?.dispose()
    this.viewport = null
  }

  private wake(): void {
    if (this.active && this.foreground) this.load()
    else this.stop()
  }

  private async load(): Promise<void> {
    this.stop()
    if (!this.active || !this.foreground) return
    const ticket = this.version
    this.loading = this.current === 1 ? !this.suggestions.length : !this.rows.length
    this.error = ''
    try {
      if (this.current === 1) {
        const items = await listTopicSuggestions()
        if (ticket === this.version) this.suggestions = items.filter(item => item.status === 'pending')
      } else {
        const results = await Promise.all([
          listTopics(this.current === 2 ? 'archived' : 'active'),
          getReviewTopicStats().catch(() => [])
        ])
        if (ticket !== this.version) return
        this.rows = topicRows(results[0], results[1])
        this.viewport = new TopicViewport(this.rows, (index: number, item: TopicRow) => {
          if (ticket === this.version) this.rows[index] = item
        })
        this.viewport.show(this.first, Math.max(0, this.last))
      }
    } catch (e) {
      if (ticket === this.version) this.error = message(e as Error)
    } finally {
      if (ticket === this.version) { this.loading = false; this.refreshing = false }
    }
  }

  private async suggest(kind: string, key: string = ''): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      if (kind === 'scan') {
        const job = await scanTopicSuggestions()
        this.app.open('job', job.id)
      } else if (kind === 'accept') {
        const result = await acceptTopicSuggestion(key)
        this.app.sync()
        this.app.open('topic', result.topic.id)
      } else {
        await dismissTopicSuggestion(key)
        this.suggestions = this.suggestions.filter(item => item.key !== key)
      }
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  @Builder
  private row(item: TopicRow) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Text(item.topic.title).fontSize(18).fontWeight(FontWeight.Medium).fontColor(INK).layoutWeight(1)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (item.mastery >= 0) { Text(item.mastery + '%').fontSize(15).fontColor(RED).fontWeight(FontWeight.Medium) }
        Glyph($r('app.media.ic_chevron_right'), 16, MUTED)
      }.width('100%')
      if (item.topic.goal) {
        Text(item.topic.goal).fontSize(14).fontColor(BODY).lineHeight(21).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (item.mastery >= 0) {
        Progress({ value: item.mastery, total: 100 }).color(ACCENT).backgroundColor(SUBTLE).width('100%')
      }
      if (item.detail) { Text(item.detail).fontSize(12).lineHeight(19).fontColor(MUTED) }
    }.backgroundColor(SURFACE).borderRadius(17).width('100%').padding(16).alignItems(HorizontalAlign.Start)
    .onClick(() => this.app.open('topic', item.topic.id))
  }

  @Builder
  private suggestion(item: TopicSuggestion) {
    Column({ space: 12 }) {
      Text(item.title).fontSize(18).fontColor(INK).fontWeight(FontWeight.Bold)
      Text(item.reason).fontSize(14).lineHeight(22).fontColor(BODY)
      Text(item.documentCount + ' 篇相关文档').fontSize(13).fontColor(MUTED)
      Row({ space: 10 }) {
        Pill({ label: '建立主题', selected: true, action: () => this.suggest('accept', item.key) })
        Pill({ label: '忽略', action: () => this.suggest('dismiss', item.key) })
      }
    }.padding(18).width('100%').borderRadius(18).backgroundColor(WASH).alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      TopBar({ title: '主题', back: false, icon: $r('app.media.ic_search'), label: '搜索',
        action: () => this.app.open('search'), rightIcon: $r('app.media.ic_plus'), rightLabel: '新建主题',
        right: () => this.app.open('topicEdit') })
      Column() {
        Segments({ labels: ['学习中', '主题建议', '已归档'], index: this.current, change: (i: number) => {
          this.current = i
          this.first = 0
          this.last = -1
          this.rows = []
          this.load()
        } })
      }.padding({ left: 18, right: 18, bottom: 8 })
      Refresh({ refreshing: $$this.refreshing }) {
        List({ space: 12 }) {
          if (this.current === 1) {
            ListItem() {
              Action({ label: '从文档中发现新主题', icon: $r('app.media.ic_sparkles'), primary: false,
                busy: this.busy, action: () => this.suggest('scan') })
            }
            ForEach(this.suggestions, (item: TopicSuggestion) => {
              ListItem() { this.suggestion(item) }
            }, (item: TopicSuggestion) => item.key)
          } else {
            ForEach(this.rows, (item: TopicRow) => {
              ListItem() { this.row(item) }
            }, (item: TopicRow) => item.topic.id + item.topic.updatedAt + item.detail + item.mastery)
          }
          if (this.error || this.loading || !(this.current === 1 ? this.suggestions.length : this.rows.length)) {
            ListItem() {
              Hint({ text: this.current === 1 ? '暂时没有主题建议' : this.current === 2 ? '还没有归档主题' : '从一个想学的问题开始',
                detail: this.current === 0 ? '新建主题，把相关文档和卡片放在一起。' : '', icon: $r('app.media.ic_tags'),
                loading: this.loading, error: this.error, retry: () => this.load() })
            }
          }
        }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 840 }).scrollBar(BarState.Off)
        .onScrollIndex((first: number, last: number) => {
          if (this.current !== 1 && this.rows.length) {
            this.first = first
            this.last = last
            this.viewport?.show(first, last)
          }
        })
      }.layoutWeight(1).onRefreshing(() => this.load())
    }.width('100%').height('100%')
  }
}

@Component
export struct TopicEditor {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @State topic: Topic | null = null
  @State title: string = ''
  @State goal: string = ''
  @State error: string = ''
  @State loading: boolean = false
  @State busy: boolean = false

  aboutToAppear(): void {
    if (this.frame.id) this.load()
    this.app.guard(this.frame.key, () => {
      if (this.busy) return
      if (this.title !== (this.topic?.title || '') || this.goal !== (this.topic?.goal || '')) {
        this.app.ask('放弃修改？', '尚未保存的主题信息会丢失。', '放弃', () => this.app.finish(this.frame.key))
      } else this.app.finish(this.frame.key)
    })
  }

  private async load(): Promise<void> {
    this.error = ''
    this.loading = true
    try {
      this.topic = await getTopic(this.frame.id)
      this.title = this.topic.title
      this.goal = this.topic.goal || ''
    } catch (e) { this.error = message(e as Error) }
    finally { this.loading = false }
  }

  private async apply(kind: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    const id = this.frame.id
    try {
      let topic: Topic | null = null
      if (kind === 'archive') await archiveTopic(id)
      else if (kind === 'restore') await restoreTopic(id)
      else if (kind === 'delete') await deleteTopic(id)
      else if (id) topic = await updateTopic(id, { title: this.title.trim(), goal: this.goal.trim() || null })
      else topic = await createTopic({ title: this.title.trim(), goal: this.goal.trim() || undefined })
      if (this.app.top !== this.frame.key) return
      this.app.pop()
      if (kind === 'delete' && this.app.frames[this.app.frames.length - 1]?.id === id) this.app.pop()
      if (topic && !id) {
        if (this.frame.anchor === 'capture') this.app.pickTopic(topic.id)
        else this.app.open('topic', topic.id)
      }
      this.app.refresh++
      this.app.sync()
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  build() {
    Column() {
      TopBar({ title: this.frame.id ? '主题设置' : '新建主题' })
      Scroll() {
        Column({ space: 16 }) {
          if (this.loading || this.error) {
            Hint({ loading: this.loading, error: this.error, retry: () => this.load() })
          } else {
            Field({ label: '主题名称', hint: '例如，认知科学', value: $title, max: 200 })
            Field({ label: '学习目标（选填）', hint: '学完后，你希望自己能做什么？', value: $goal, multiline: true })
            Action({ label: this.frame.id ? '保存' : '创建主题', busy: this.busy, disabled: !this.title.trim(),
              action: () => this.apply('save') })
            if (this.topic) {
              if (this.topic.status === 'archived') {
                LineItem({ title: '恢复主题', icon: $r('app.media.ic_rotate_ccw'), action: () => this.apply('restore') })
              } else {
                LineItem({ title: '归档主题', detail: '之后可以在「已归档」中恢复。', icon: $r('app.media.ic_archive'),
                  action: () => this.app.ask('归档这个主题？', this.title, '归档', () => this.apply('archive')) })
              }
              LineItem({ title: '删除主题', icon: $r('app.media.ic_trash2'),
                action: () => this.app.ask('删除这个主题？', '文档会保留，知识地图将一并删除。', '删除', () => this.apply('delete')) })
            }
          }
        }.width('100%').padding(20).constraintSize({ maxWidth: 620 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
