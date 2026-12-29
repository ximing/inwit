import { preferences } from '@kit.ArkData'
import { Frame, Space, message } from '../core/Space'
import { ApiError } from '../core/Client'
import { changes, Change, pending, searchMentions, turn } from '../core/Dialogue'
import { CONVERSATION_MENTION_MAX, CONVERSATION_TEXT_MAX } from '../generated/constants'
import { pendingStatusLine } from '../generated/chat-logic'
import { createConversation, deleteConversation, getConversation, listConversations, listLlmConfigs,
  retryConversationMessage, sendConversationMessage, stopConversation } from '../generated/api'
import { Conversation, ConversationDetail, ConversationDocumentRef, ConversationMessage, ConversationNodeRef,
  ConversationSelection, DocumentListItem, LlmConfig } from '../generated/models'
import { Markdown } from '../ui/Markdown'
import { ACCENT, Action, BODY, dateText, docTitle, Glyph, Heading, Hint, IconButton, INK, LINE, LineItem, MUTED,
  Pill, RED, SUBTLE, SURFACE, TopBar, WASH } from '../ui/Elements'

@Component
export struct ChatPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('wake') active: boolean
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State current: ConversationDetail | null = null
  @State recent: Conversation[] = []
  @State models: LlmConfig[] = []
  @State model: string = ''
  @State docs: DocumentListItem[] = []
  @State mentions: ConversationDocumentRef[] = []
  @State quote: ConversationSelection | null = null
  @State text: string = ''
  @State query: string = ''
  @State panel: string = ''
  @State thinking: string = ''
  @State error: string = ''
  @State panelError: string = ''
  @State querying: boolean = false
  @State loading: boolean = false
  @State busy: boolean = false
  private scroller: Scroller = new Scroller()
  private store: preferences.Preferences | null = null
  private owner: string = ''
  private version: number = 0
  private requestId: number = 0
  private timer: number = 0
  private delay: number = 0
  private bottomTimer: number = 0

  aboutToAppear(): void {
    this.owner = 'chat.' + this.app.user!.id
    let last = ''
    try {
      this.store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!, { name: 'inwit' })
      this.model = this.store.getSync(this.owner + '.model', '') as string
      last = this.store.getSync(this.owner, '') as string
    } catch {}
    this.app.guard(this.frame.key, () => {
      if (this.panel) this.closePanel()
      else if (this.busy) this.app.notify('请求正在发送')
      else if (this.text.trim()) this.app.ask('退出对话？', '未发送的草稿将丢失。', '退出', () => this.app.finish(this.frame.key))
      else this.app.finish(this.frame.key)
    })
    this.loadModels()
    if (this.frame.id) {
      this.mentions = [{ id: this.frame.id, title: this.frame.anchor || '当前文档' }]
      this.quote = this.app.quote
      this.app.quote = null
    } else if (this.frame.anchor.startsWith('history:')) {
      this.openThread(this.frame.anchor.slice(8))
    } else if (last) this.openThread(last, true)
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer)
    clearTimeout(this.delay)
    clearTimeout(this.bottomTimer)
    this.version++
    this.requestId++
    this.app.guard(this.frame.key)
  }

  private remember(id: string, model: boolean = false): void {
    try {
      this.store?.putSync(this.owner + (model ? '.model' : ''), id)
      this.store?.flush().catch(() => {})
    } catch {}
  }

  private async loadModels(): Promise<void> {
    try {
      this.models = await listLlmConfigs()
      if (!this.models.some(item => item.id === this.model)) this.model = ''
    } catch { this.model = '' }
  }

  private wake(): void {
    clearTimeout(this.timer)
    if (this.active && this.foreground && this.current && !this.busy && !this.loading) this.poll()
  }

  private follow(force: boolean = false): void {
    if (this.panel || !this.active) return
    let bottom = force
    if (!bottom) {
      try { bottom = this.scroller.isAtEnd() } catch {}
    }
    if (bottom) {
      clearTimeout(this.bottomTimer)
      this.bottomTimer = setTimeout(() => {
        if (!this.panel && this.active) this.scroller.scrollEdge(Edge.Bottom)
      }, 90)
    }
  }

  private watch(): void {
    clearTimeout(this.timer)
    if (this.active && this.foreground && pending(this.current)) this.timer = setTimeout(() => this.poll(), 2100)
  }

  private async poll(): Promise<void> {
    if (!this.current || this.busy || this.loading || !this.active || !this.foreground) return
    const ticket = ++this.version
    const working = pending(this.current)
    try {
      const data = await getConversation(this.current.id)
      if (ticket !== this.version) return
      this.follow()
      this.current = data
      this.error = ''
      if (working && !pending(data)) {
        this.app.refresh++
        this.app.sync()
      }
    } catch (e) {
      if (ticket === this.version) this.error = message(e as Error)
    } finally { if (ticket === this.version) this.watch() }
  }

  private async openThread(id: string, quiet: boolean = false): Promise<void> {
    if (this.busy) return
    const ticket = ++this.version
    clearTimeout(this.timer)
    this.loading = true
    this.error = ''
    this.closePanel()
    try {
      if (!id) {
        this.current = null
        this.remember('')
      } else {
        const data = await getConversation(id)
        if (ticket !== this.version) return
        this.current = data
        this.remember(id)
        this.follow(true)
      }
      this.mentions = []
      this.quote = null
      this.text = ''
      this.thinking = ''
    } catch (e) {
      if (ticket !== this.version) return
      if (quiet && e instanceof ApiError && e.status === 404) this.remember('')
      else this.error = message(e as Error)
    } finally {
      if (ticket === this.version) { this.loading = false; this.watch() }
    }
  }

  private switchThread(id: string): void {
    if (this.text.trim()) {
      this.app.ask('切换对话？', '当前未发送的草稿将丢失。', '切换', () => this.openThread(id))
    } else this.openThread(id)
  }

  private async submit(action: string, messageId: string = ''): Promise<void> {
    if (this.busy || this.loading || (pending(this.current) && action !== 'stop')) return
    const ticket = ++this.version
    clearTimeout(this.timer)
    this.error = ''
    this.busy = true
    try {
      let detail: ConversationDetail
      if (action === 'stop' && this.current) {
        detail = await stopConversation(this.current.id)
      } else if (action === 'retry' && this.current) {
        detail = await retryConversationMessage(this.current.id, messageId, {
          dirtyDocumentIds: [], llmConfigId: this.model || undefined
        })
      } else {
        const input = turn(this.text, this.mentions, this.quote, this.model)
        detail = this.current ? await sendConversationMessage(this.current.id, input) : await createConversation(input)
        if (ticket === this.version) {
          this.text = ''
          this.mentions = []
          this.quote = null
        }
      }
      if (this.version !== ticket) return
      this.current = detail
      this.remember(detail.id)
      this.follow(true)
    } catch (e) { if (ticket === this.version) this.error = message(e as Error) }
    finally {
      this.busy = false
      if (ticket === this.version) this.watch()
    }
  }

  private closePanel(): void {
    this.panel = ''
    this.panelError = ''
    this.requestId++
    clearTimeout(this.delay)
  }

  private async historyPanel(): Promise<void> {
    this.closePanel()
    this.panel = 'history'
    this.querying = true
    const ticket = ++this.requestId
    try {
      const list = await listConversations(50)
      if (ticket === this.requestId) this.recent = list.items
    } catch (e) { if (ticket === this.requestId) this.panelError = message(e as Error) }
    finally { if (ticket === this.requestId) this.querying = false }
  }

  private async remove(id: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await deleteConversation(id)
      this.recent = this.recent.filter(item => item.id !== id)
      if (this.current?.id === id) {
        this.version++
        clearTimeout(this.timer)
        this.current = null
        this.remember('')
      }
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  private findDocs(query: string): void {
    this.query = query
    this.panel = 'docs'
    this.panelError = ''
    this.querying = true
    const ticket = ++this.requestId
    clearTimeout(this.delay)
    this.delay = setTimeout(async () => {
      try {
        const rows = await searchMentions(query)
        if (ticket === this.requestId) this.docs = rows
      } catch (e) { if (ticket === this.requestId) this.panelError = message(e as Error) }
      finally { if (ticket === this.requestId) this.querying = false }
    }, query ? 250 : 0)
  }

  private mention(doc: DocumentListItem): void {
    if (!this.mentions.some(item => item.id === doc.id)) {
      if (this.mentions.length >= CONVERSATION_MENTION_MAX) {
        this.app.notify('最多引用 5 篇文档')
        return
      }
      const item: ConversationDocumentRef = { id: doc.id, title: docTitle(doc) }
      this.mentions = this.mentions.concat(item)
    }
    this.closePanel()
  }

  @Builder
  private historyMenu() {
    Heading({ title: '历史对话', link: '关闭', action: () => this.closePanel() })
    Action({ label: '新对话', icon: $r('app.media.ic_plus'), primary: false, action: () => this.switchThread('') })
    if (this.querying || this.panelError || !this.recent.length) {
      Hint({ loading: this.querying, error: this.panelError, retry: () => this.historyPanel(), text: '还没有对话' })
    } else {
      ForEach(this.recent, (item: Conversation) => {
        Row() {
          Column() {
            LineItem({ title: item.title || '未命名对话', detail: dateText(item.updatedAt),
              value: this.current?.id === item.id ? '当前' : '', arrow: false, action: () => this.switchThread(item.id) })
          }.layoutWeight(1)
          IconButton({ icon: $r('app.media.ic_trash2'), label: '删除对话', iconSize: 17, color: RED,
            action: () => this.app.ask('删除这段对话？', '删除后无法恢复。', '删除', () => this.remove(item.id)) })
        }.width('100%')
      }, (item: Conversation) => item.id + item.updatedAt)
    }
  }

  @Builder
  private docMenu() {
    Heading({ title: '引用文档', link: '关闭', action: () => this.closePanel() })
    TextInput({ text: this.query, placeholder: '输入关键词查找' }).height(44).fontSize(15)
      .fontColor(INK).placeholderColor(MUTED).backgroundColor(SUBTLE).borderRadius(14)
      .onChange((v: string) => this.findDocs(v)).maxLength(200)
    if (this.querying || this.panelError || !this.docs.length) {
      Hint({ text: '没有找到文档', loading: this.querying, error: this.panelError, retry: () => this.findDocs(this.query) })
    } else {
      ForEach(this.docs, (doc: DocumentListItem) => {
        LineItem({ title: docTitle(doc), detail: doc.topicTitle || '', icon: $r('app.media.ic_file_text'),
          value: this.mentions.some(item => item.id === doc.id) ? '已引用' : '', action: () => this.mention(doc) })
      }, (doc: DocumentListItem) => doc.id + doc.updatedAt)
    }
  }

  @Builder
  private modelMenu() {
    Heading({ title: '选择模型', link: '关闭', action: () => this.closePanel() })
    LineItem({ title: '使用默认模型', value: this.model ? '' : '已选择', arrow: false,
      action: () => { this.model = ''; this.remember('', true); this.closePanel() } })
    ForEach(this.models, (model: LlmConfig) => {
      LineItem({ title: model.model, detail: model.provider + (model.isDefault ? '  ·  默认' : ''),
        value: model.id === this.model ? '已选择' : '', arrow: false,
        action: () => { this.model = model.id; this.remember(model.id, true); this.closePanel() } })
    }, (model: LlmConfig) => model.id)
    LineItem({ title: '管理模型', icon: $r('app.media.ic_settings'), action: () => this.app.open('models') })
  }

  @Builder
  private bubble(item: ConversationMessage) {
    Column({ space: 8 }) {
      if (item.role === 'assistant') {
        Row({ space: 6 }) {
          Image($r('app.media.startIcon')).width(22).height(22)
          Text('Inwit').fontSize(15).fontWeight(FontWeight.Bold).fontColor(INK)
          if (item.status === 'pending') {
            LoadingProgress().width(16).height(16).color(ACCENT)
            Text(pendingStatusLine(item.activity)).fontColor(MUTED).fontSize(12).maxLines(1).layoutWeight(1)
          }
        }.width('100%')
        if (item.thinking?.trim()) {
          Pill({ label: this.thinking === item.id ? '收起思考' : '查看思考', action: () => {
            this.thinking = this.thinking === item.id ? '' : item.id
          } })
          if (this.thinking === item.id) {
            Column() { Markdown({ source: item.thinking || '' }) }.padding(12).borderRadius(16).backgroundColor(SUBTLE)
          }
        }
        if (item.content) { Markdown({ source: item.content }) }
      } else {
        Text(item.content).fontSize(16).lineHeight(25).fontColor(INK).copyOption(CopyOptions.LocalDevice)
          .padding(14).constraintSize({ maxWidth: '91%' }).borderRadius(17).backgroundColor(WASH)
      }
      if (item.selection) {
        Text(item.selection.quote).fontSize(13).lineHeight(19).fontColor(MUTED).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).onClick(() => this.app.open('reader', item.selection!.documentId))
      }
      ForEach(item.documents, (doc: ConversationDocumentRef) => {
        Pill({ label: doc.title || '引用文档', icon: $r('app.media.ic_file_text'), action: () => this.app.open('reader', doc.id) })
      }, (doc: ConversationDocumentRef) => doc.id)
      if (item.nodes) {
        ForEach(item.nodes, (node: ConversationNodeRef) => {
          Pill({ label: node.label, icon: $r('app.media.ic_network'), action: () => {
            this.app.open('reader', node.documentId, node.kind === 'annotation' ? 'annotation:' + node.nodeId : node.nodeId)
          } })
        }, (node: ConversationNodeRef) => node.nodeId)
      }
      ForEach(changes(item), (change: Change) => {
        LineItem({ title: change.text, icon: $r('app.media.ic_corner_down_right'),
          arrow: !!change.documentId || !!change.topicId, action: () => {
            if (change.documentId) this.app.open('reader', change.documentId)
            else if (change.topicId) this.app.open('topic', change.topicId)
          } })
      }, (change: Change, i: number) => i + change.text)
      if (item.status === 'failed') {
        Text(item.failReason || '回复失败').fontSize(14).fontColor(RED)
        Pill({ label: '重试', icon: $r('app.media.ic_rotate_cw'), action: () => this.submit('retry', item.id) })
      }
    }.alignItems(item.role === 'user' ? HorizontalAlign.End : HorizontalAlign.Start).width('100%')
    .padding({ top: 6, bottom: 9 })
  }

  @Builder
  private composer() {
    Column({ space: 7 }) {
      if (this.mentions.length) {
        Scroll() {
          Row({ space: 7 }) {
            ForEach(this.mentions, (doc: ConversationDocumentRef) => {
              Pill({ label: doc.title.slice(0, 22), icon: $r('app.media.ic_x'), selected: true, action: () => {
                this.mentions = this.mentions.filter(item => item.id !== doc.id)
                if (this.quote?.documentId === doc.id) this.quote = null
              } })
            }, (doc: ConversationDocumentRef) => doc.id)
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
      }
      if (this.quote) {
        Row() {
          Text(this.quote.quote).fontSize(13).fontColor(BODY).maxLines(2).layoutWeight(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          IconButton({ label: '取消选段', icon: $r('app.media.ic_x'), action: () => { this.quote = null } })
        }.width('100%')
      }
      if (this.error) {
        Text(this.error).fontSize(13).fontColor(RED).maxLines(3).onClick(() => this.wake())
      }
      TextArea({ text: this.text, placeholder: '问一个问题，或请 Inwit 整理文档…' })
        .fontSize(16).lineHeight(23).fontColor(INK).placeholderColor(MUTED)
        .backgroundColor(SURFACE).borderRadius(14).maxLength(CONVERSATION_TEXT_MAX).enabled(!this.busy)
        .constraintSize({ minHeight: 56, maxHeight: 144 })
        .onChange((v: string) => { this.text = v })
      Row({ space: 7 }) {
        IconButton({ icon: $r('app.media.ic_at_sign'), label: '引用文档', fill: WASH, color: RED, action: () => this.findDocs('') })
        Row({ space: 4 }) {
          Text(this.models.find(item => item.id === this.model)?.model || '默认模型').fontColor(BODY)
            .fontSize(13).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Glyph($r('app.media.ic_chevron_down'), 14, MUTED)
        }.layoutWeight(1).height(42).onClick(() => { this.panel = 'model'; this.loadModels() })
        if (this.busy) { LoadingProgress().width(34).height(34).color(ACCENT) }
        else if (pending(this.current)) {
          Pill({ label: '停止', icon: $r('app.media.ic_square'), action: () => this.submit('stop') })
        } else {
          Pill({ label: '发送', icon: $r('app.media.ic_send'), selected: !!this.text.trim(),
            action: () => { if (this.text.trim()) this.submit('send') } })
        }
      }.width('100%')
    }.width('100%').padding({ top: 10, left: 16, right: 16, bottom: 9 })
    .border({ width: { top: 0.7 }, color: LINE }).constraintSize({ maxWidth: 820 })
  }

  build() {
    Column() {
      TopBar({ title: this.current?.title || '学习对话', icon: $r('app.media.ic_history'), label: '历史对话',
        action: () => this.historyPanel(), rightIcon: $r('app.media.ic_square_pen'), rightLabel: '新对话',
        right: () => this.switchThread('') })
      if (this.panel) {
        Scroll() {
          Column({ space: 10 }) {
            if (this.panel === 'history') { this.historyMenu() }
            else if (this.panel === 'docs') { this.docMenu() }
            else { this.modelMenu() }
          }.width('100%').padding(18).constraintSize({ maxWidth: 800 })
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
      } else {
        Scroll(this.scroller) {
          Column({ space: 10 }) {
            if (this.loading || !this.current) {
              Hint({ loading: this.loading, icon: $r('app.media.ic_message_circle'), text: '今天想弄懂什么？',
                detail: '点 @ 引用文档，一次最多 5 篇。你也可以请 Inwit 写入笔记或整理知识地图。' })
              if (!this.loading) {
                Pill({ label: '帮我梳理这篇文档的重点', action: () => {
                  if (!this.text) this.text = '帮我梳理这篇文档的重点'
                  if (!this.mentions.length) this.findDocs('')
                } })
                Pill({ label: '为我安排一周的复习计划', action: () => {
                  if (!this.text) this.text = '为我安排一周的复习计划'
                } })
              }
            } else {
              ForEach(this.current.messages, (item: ConversationMessage) => {
                this.bubble(item)
              }, (item: ConversationMessage) => item.id + item.status + item.content + item.activity +
                item.thinking?.length + item.actions.length)
            }
          }.width('100%').padding(18).constraintSize({ maxWidth: 820 })
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
        this.composer()
      }
    }.width('100%').height('100%')
  }
}
