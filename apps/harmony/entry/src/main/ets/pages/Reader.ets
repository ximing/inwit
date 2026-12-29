import { Ui } from '../core/Layout'
import { storeReading } from '../core/Appearance'
import { util } from '@kit.ArkTS'
import { EditorJournal } from '../core/Drafts'
import { webview } from '@kit.ArkWeb'
import { common } from '@kit.AbilityKit'
import { pasteboard } from '@kit.BasicServicesKit'
import { Frame, Space, message } from '../core/Space'
import { EnginePort, entities, editable, focusEntity, formatting, fromNote, initialise, Passage, ReaderEvent,
  hasHeadings, readFrom, readingStyle, resumeReading, safePreset, signedImages, themeScript } from '../core/Engine'
import { blank, Conflict, saveDraft, saveInfo } from '../core/Writer'
import { uploadAsset } from '../core/Media'
import { SAVE_DEBOUNCE_MS } from '../generated/editor-session'
import { jsonEqual } from '../generated/pm-doc'
import { pdfGoToInjection, pdfMarqueeInjection, pdfPageLabel } from '../generated/pdf-logic'
import { acceptCard, acceptProposedCards, deleteAnnotation, deleteDocument, enqueueSelectionCards,
  getAnnotationImage, getDocument, getDocumentFile, listDocumentAnnotations, rejectCard,
  retryDocument } from '../generated/api'
import { Annotation, DocumentCard, DocumentDetail, PmDoc } from '../generated/models'
import { Mindmap } from '../ui/Mindmap'
import { EditorTools, PassageEditor } from '../ui/EditorTools'
import { ACCENT, Action, BODY, dateText, Field, Glyph, GOLD, GREEN, Heading, Hint, IconButton, INK, LINE,
  LineItem, MUTED, PAPER, Pill, RED, Segments, SURFACE, TopBar, TopicStrip, WASH } from '../ui/Elements'

// Keep ArkWeb text in sync when the system changes the paper while an article is open.
Environment.envProp('colorMode', ColorMode.LIGHT)

@Component
export struct Reader {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('remote') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @StorageLink('theme') @Watch('themeChanged') theme: string = 'system'
  @StorageProp('colorMode') @Watch('themeChanged') colorMode: ColorMode = ColorMode.LIGHT
  @StorageLink('readingPreset') readingPreset: number = 1
  @State doc: DocumentDetail | null = null
  @State notes: Annotation[] = []
  @State tab: number = 0
  @State loading: boolean = true
  @State error: string = ''
  @State webError: string = ''
  @State notesError: string = ''
  @State ready: boolean = false
  @State pdf: boolean = false
  @State currentPage: number = 0
  @State pageCount: number = 0
  @State marquee: boolean = false
  @State title: string = ''
  @State editing: boolean = false
  @State saving: boolean = false
  @State dirty: boolean = false
  @State recovered: boolean = false
  @State localWarning: string = ''
  @State localSaved: boolean = false
  @State changed: boolean = false
  @State saveError: string = ''
  @State working: boolean = false
  @State formats: string[] = []
  @State askFor: string = ''
  @State value: string = ''
  @State form: string = ''
  @State selection: Passage | null = null
  @State picked: Passage = { text: '' }
  @State focused: string = ''
  @State picture: string = ''
  @State actionMenu: boolean = false
  @State topicMenu: boolean = false
  @State renderWeb: boolean = true
  private controller: webview.WebviewController = new webview.WebviewController()
  private port: EnginePort = new EnginePort()
  private journal: EditorJournal | null = null
  private createRequest: string = ''
  private copyRequest: string = ''
  private checkpointTimer: number = 0
  private saveTimer: number = 0
  private loadTimer: number = 0
  private readyTimer: number = 0
  private formBack: () => void = () => { this.form = '' }
  private snapshotVersion: number = 0
  private loadId: number = 0
  private closed: boolean = false
  private busyInit: boolean = false
  private url: string = ''
  private pendingPage: number = 0
  private draftNote: string = ''
  private href: string = ''
  private anchor: string = ''
  private deadline: number = 0

  aboutToAppear(): void {
    this.port.receive = (event: ReaderEvent) => this.receive(event)
    this.app.guard(this.frame.key, () => this.back())
    this.anchor = this.frame.anchor
    if (this.frame.id === 'draft') {
      this.resumeDraft()
    } else if (this.frame.id === 'new') {
      this.startJournal()
      this.doc = blank(this.anchor)
      this.anchor = ''
      this.editing = true
      this.loading = false
    } else {
      this.load()
    }
  }

  aboutToDisappear(): void {
    this.closed = true
    this.loadId++
    this.app.guard(this.frame.key)
    this.port.close()
    this.journal?.close()
    clearTimeout(this.checkpointTimer)
    clearTimeout(this.saveTimer)
    clearTimeout(this.loadTimer)
    clearTimeout(this.readyTimer)
  }

  private back(): void {
    if (this.askFor) this.askFor = ''
    else if (this.form) this.formBack()
    else if (this.actionMenu && this.topicMenu) this.topicMenu = false
    else if (this.actionMenu) this.actionMenu = false
    else if (this.working || this.saving) this.app.notify('请等当前操作完成')
    else if (this.editing && this.dirty) {
      if (!this.journal || this.localWarning) {
        this.app.ask('放弃未保存的修改？', '本机暂存失败。留在本页可以重试保存，退出会丢失最新修改。', '放弃修改',
          () => { if (!this.saving) this.app.finish(this.frame.key) })
      } else {
        this.app.ask('将修改保留在本机？', '稍后可从「今日」或「文档」继续编辑，保存时会新建一份副本。',
          '暂存并退出', () => this.keepLocal())
      }
    } else if (this.marquee || this.tab) this.changeView(0)
    else this.app.finish(this.frame.key)
  }

  private remote(): void {
    if (this.active && this.foreground && !this.editing && !this.closed && !this.working &&
      !this.form && !this.askFor && !this.selection && this.doc?.id) this.load()
  }

  private wake(): void {
    clearTimeout(this.loadTimer)
    if (this.closed) return
    if (this.foreground && this.active) {
      this.themeChanged()
      if (!this.editing && this.doc?.id && !this.form && !this.working) this.load()
    } else if (this.editing && this.dirty) {
      if (this.recovered || this.changed || this.saving) this.checkpoint()
      else this.save(false)
    }
  }

  private async load(): Promise<void> {
    const token = ++this.loadId
    const id = this.doc?.id || this.frame.id
    clearTimeout(this.loadTimer)
    this.loading = !this.doc
    this.error = ''
    try {
      const annotations = listDocumentAnnotations(id).catch((e: Error) => {
        if (token === this.loadId) this.notesError = message(e)
        return null
      })
      const doc = await getDocument(id)
      if (token !== this.loadId || this.editing) return
      const pdf = doc.fileMime === 'application/pdf'
      let url = this.url
      if (pdf && !url) url = (await getDocumentFile(id)).url
      if (token !== this.loadId || this.editing) return
      const reset = !this.doc || this.pdf !== pdf || (!pdf &&
        (!jsonEqual(doc.contentJson, this.doc.contentJson) || doc.answer !== this.doc.answer))
      // Show the body as soon as it arrives on a plain open. Deep links
      // need the marks first so that locate() sees the correct paragraph.
      const immediate = !this.doc && !this.anchor
      if (immediate) {
        this.port.pdf = pdf
        this.pdf = pdf
        this.url = url
        this.title = doc.title || ''
        this.doc = doc
      }
      const notes = await annotations
      if (token !== this.loadId || this.editing) return
      if (notes) { this.notes = notes; this.notesError = '' }
      this.pdf = pdf
      this.port.pdf = pdf
      this.url = url
      this.doc = doc
      this.title = doc.title || ''
      this.pageCount = doc.pageCount || this.pageCount
      if (this.ready) {
        if (reset && !immediate) await this.run(initialise(doc, this.notes, url, this.dark(), false, this.readingPreset))
        else await this.run(entities(doc, this.notes, pdf) + (pdf ? '' : readingStyle(doc, this.readingPreset)))
      }
      if (doc.status === 'pending' || this.deadline > Date.now()) this.poll()
    } catch (e) {
      if (token === this.loadId) this.error = message(e as Error)
    } finally { if (token === this.loadId) this.loading = false }
  }

  private poll(): void {
    clearTimeout(this.loadTimer)
    if (!this.closed && this.active && this.foreground && !this.editing) {
      this.loadTimer = setTimeout(() => this.load(), 5000)
    }
  }

  private dark(): boolean {
    return this.theme === 'dark' || (this.theme === 'system' && this.colorMode === ColorMode.DARK)
  }

  private themeChanged(): void {
    if (this.ready) this.send(themeScript(this.dark(), this.pdf))
  }

  private setReading(value: number): void {
    if (this.pdf || !this.doc || !this.ready) return
    this.readingPreset = safePreset(value)
    this.send(readingStyle(this.doc, this.readingPreset))
    storeReading(this.getUIContext().getHostContext() as common.UIAbilityContext, this.readingPreset)
      .catch(() => this.app.notify('本次已调整，下次打开可能需要重新设置'))
  }

  private changeView(index: number): void {
    if (this.marquee) {
      this.marquee = false
      this.send(pdfMarqueeInjection(false))
    }
    this.actionMenu = false
    this.askFor = ''
    this.selection = null
    this.tab = index
  }

  private jumpStart(outline: boolean): void {
    this.changeView(0)
    this.send(readFrom(outline))
  }

  private async run(script: string): Promise<void> {
    if (this.closed) throw new Error('阅读页已关闭')
    try { await this.controller.runJavaScript(script) }
    catch { throw new Error('阅读器无响应，请重试') }
  }

  private send(script: string): void {
    this.run(script).catch(() => {
      if (!this.closed) this.app.notify('当前操作未成功，请重试')
    })
  }

  private async boot(): Promise<void> {
    if (!this.doc || this.busyInit || this.ready || this.closed) return
    this.busyInit = true
    try {
      const doc = this.doc
      const notes = this.notes
      const position = this.editing ? 0 : this.app.positions.lookup(doc.id, doc.updatedAt, this.pdf, this.anchor)
      this.pendingPage = this.pdf ? position : 0
      await this.run(initialise(doc, notes, this.url, this.dark(), this.editing, this.readingPreset) +
        (this.pdf ? '' : resumeReading(position)))
      if (this.closed) return
      this.ready = true
      if (notes !== this.notes) this.send(entities(doc, this.notes, this.pdf))
      clearTimeout(this.readyTimer)
      this.webError = ''
      if (this.anchor && !this.pdf) this.locate()
    } catch {
      this.webError = '阅读器启动失败，请重新加载'
    } finally { this.busyInit = false }
  }

  private locate(): void {
    const note = this.anchor.startsWith('annotation:')
    const id = note ? this.anchor.slice(11) : this.anchor
    if (this.pdf) {
      const target = this.notes.find(item => item.id === id)
      if (target?.pageIndex !== undefined && target?.pageIndex !== null) this.go(target.pageIndex)
    } else {
      this.send(focusEntity(id, note))
    }
    this.anchor = ''
  }

  private receive(event: ReaderEvent): void {
    if (this.closed) return
    if (event.type === 'ready') {
      setTimeout(() => this.boot(), 0)
    } else if (event.type === 'error') {
      this.webError = event.message || '阅读器未正常启动'
    } else if (event.type === 'docChanged' && this.editing) {
      this.mark()
    } else if (event.type === 'formatState') {
      this.formats = event.formats || []
      this.href = event.href || ''
    } else if (event.type === 'assetNeeded' && event.srcs?.length) {
      signedImages(event.srcs).then((script: string) => this.send(script))
        .catch(() => this.app.notify('部分图片暂未加载'))
    } else if (event.type === 'selection' && !this.editing && !this.form) {
      this.selection = event.passage || null
      if (event.passage && event.action) {
        if (event.action === 'digest') this.digest(event.passage)
        else if (event.action === 'card' || event.action === 'annotate') this.compose(event.action, event.passage)
      }
    } else if (event.type === 'anchorClick' && event.id && this.doc?.cards.some(c => c.id === event.id)) {
      this.app.open('card', event.id)
    } else if (event.type === 'annotationClick' && event.id) {
      const note = this.notes.find(item => item.id === event.id)
      if (note) this.showNote(note)
    } else if (event.type === 'linkClick' && event.href) {
      this.value = event.href
      this.askFor = 'copy'
    } else if (event.type === 'loaded') {
      this.pageCount = event.number || 0
      if (this.anchor) this.locate()
      else if (this.pendingPage > 0 && this.pendingPage < this.pageCount) this.go(this.pendingPage)
      this.pendingPage = 0
    } else if (event.type === 'page' || event.type === 'readingPosition') {
      const position = event.number || 0
      if (this.pdf) this.currentPage = position
      if (this.doc && this.active && this.foreground && !this.editing && !this.tab && !this.anchor &&
        (this.ready || this.pdf) && !this.pendingPage) {
        this.app.positions.remember(this.doc.id, this.doc.updatedAt, this.pdf, position)
      }
    }
  }

  private edit(): void {
    if (!this.ready || this.webError || this.working) return
    this.loadId++
    clearTimeout(this.loadTimer)
    this.changeView(0)
    this.startJournal()
    this.editing = true
    this.send(editable(true))
  }

  private startJournal(key: string = '', pending: string = ''): void {
    this.journal?.close()
    this.localSaved = false
    this.localWarning = ''
    this.createRequest = pending || util.generateRandomUUID()
    this.copyRequest = ''
    if (this.app.book) this.journal = new EditorJournal(this.app.book, key || this.createRequest)
  }

  private async resumeDraft(): Promise<void> {
    const book = this.app.book
    this.loading = true
    this.error = ''
    try {
      if (!book) throw new Error('无法访问本机草稿')
      const saved = await book.read(this.frame.anchor)
      if (this.closed || this.app.book !== book) return
      this.startJournal(this.frame.anchor, saved.requestId || '')
      this.anchor = ''
      // Never reuse the source document ID. Recovery is local until the user
      // explicitly saves a new copy, even during background transitions.
      const doc = blank(saved.topic)
      doc.title = saved.title
      doc.contentJson = saved.content
      this.doc = doc
      this.title = saved.title
      this.editing = true
      this.recovered = true
      this.localSaved = true
    } catch (e) { this.error = message(e as Error) }
    finally { this.loading = false }
  }

  private mark(): void {
    this.snapshotVersion++
    this.journal?.changed()
    this.localSaved = false
    this.dirty = true
    clearTimeout(this.checkpointTimer)
    clearTimeout(this.saveTimer)
    if (this.journal) this.checkpointTimer = setTimeout(() => this.checkpoint(), 600)
    if (!this.recovered && !this.changed) this.saveTimer = setTimeout(() => this.save(false), SAVE_DEBOUNCE_MS)
  }

  private snapshot(): Promise<PmDoc> {
    const capture = (): Promise<PmDoc> => this.port.snapshot((script: string) => this.run(script))
    if (!this.journal) return capture()
    return this.journal.snapshot(this.title, this.doc?.topicId || '', capture, () => {
      this.localWarning = '本机草稿写入失败，请检查可用空间'
    }, this.copyRequest || (this.doc?.id ? undefined : this.createRequest))
  }

  private async checkpoint(): Promise<void> {
    clearTimeout(this.checkpointTimer)
    if (!this.ready || !this.dirty || this.closed || !this.journal) return
    const version = this.snapshotVersion
    try {
      await this.snapshot()
      if (this.closed || version !== this.snapshotVersion || !this.dirty) return
      if (this.journal.checkpointed()) {
        this.localWarning = ''
        this.localSaved = true
      }
    } catch (e) {
      if (!this.closed && version === this.snapshotVersion) this.localWarning = message(e as Error)
    }
  }

  private async keepLocal(): Promise<void> {
    if (this.saving || this.working || this.closed) return
    if (!this.dirty) { this.app.finish(this.frame.key); return }
    clearTimeout(this.saveTimer)
    this.saving = true
    try {
      await this.checkpoint()
      if (this.closed) return
      if (!this.journal?.checkpointed()) {
        this.app.notify('最新修改未能暂存，请留在本页重试')
        return
      }
      this.app.refreshDrafts()
      this.app.finish(this.frame.key)
    } finally { this.saving = false }
  }

  private async save(done: boolean, copy: boolean = false): Promise<void> {
    if (this.saving || !this.doc || !this.ready || !this.editing || this.working || this.closed) return
    if ((this.recovered && !done) || (this.changed && !copy)) return
    if (!this.doc.id && !this.dirty && !this.recovered) {
      if (done) this.app.notify('请先写下标题或正文')
      return
    }
    const version = this.snapshotVersion
    const title = this.title
    this.saving = true
    clearTimeout(this.saveTimer)
    if (copy && !this.copyRequest) this.copyRequest = util.generateRandomUUID()
    try {
      const doc = await this.snapshot()
      if (this.closed) return
      if (version !== this.snapshotVersion) {
        this.saveTimer = setTimeout(() => this.save(done, copy), 300)
        return
      }
      if (this.dirty || !this.doc.id || copy) {
        const saved = await saveDraft(this.doc, title, doc, copy, copy ? this.copyRequest : this.createRequest)
        if (this.closed) return
        this.doc = saved
        this.copyRequest = ''
        this.recovered = false
        this.app.refresh++
      }
      this.saveError = ''
      this.changed = false
      if (version !== this.snapshotVersion) {
        this.saveTimer = setTimeout(() => this.save(done), 300)
        return
      }
      this.dirty = false
      this.localSaved = false
      this.localWarning = ''
      clearTimeout(this.checkpointTimer)
      if (this.journal) {
        try { await this.journal.clear() }
        catch { this.app.notify('文档已同步，本机草稿清理失败') }
        if (this.closed) return
        this.app.refreshDrafts()
      }
      if (version !== this.snapshotVersion) {
        this.saveTimer = setTimeout(() => this.save(done), 300)
        return
      }
      if (done) {
        this.editing = false
        this.send(editable(false))
        this.title = this.doc.title || ''
        this.load()
      }
    } catch (e) {
      this.saveError = message(e as Error)
      this.changed = e instanceof Conflict || copy
      if (copy && e instanceof Conflict) this.copyRequest = ''
      if (this.changed) clearTimeout(this.saveTimer)
    } finally { this.saving = false }
  }

  private async tool(tag: string): Promise<void> {
    if (this.working) return
    try {
      if (tag === 'link' || tag === 'math') {
        this.value = tag === 'link' ? this.href : ''
        this.askFor = tag
      } else if (tag === 'image') {
        this.working = true
        const src = await uploadAsset(this.getUIContext().getHostContext() as common.UIAbilityContext)
        if (src) this.send(formatting('image', src))
      } else {
        this.send(formatting(tag))
      }
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.working = false }
  }

  private go(page: number): void {
    if (!Number.isInteger(page) || page < 0 || page >= this.pageCount) {
      this.app.notify('请输入有效页码')
      return
    }
    this.send(pdfGoToInjection(page))
  }

  private async confirmInput(): Promise<void> {
    try {
      if (this.askFor === 'page') this.go(Number(this.value) - 1)
      else if (this.askFor === 'copy') {
        await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.value))
        this.app.notify('已复制链接')
      } else this.send(formatting(this.askFor, this.value))
      this.askFor = ''
    } catch (e) { this.app.notify(message(e as Error)) }
  }

  private compose(kind: string, passage: Passage, note: string = ''): void {
    this.draftNote = note
    this.picked = passage
    this.form = kind
    this.selection = null
    if (this.marquee) {
      this.marquee = false
      this.send(pdfMarqueeInjection(false))
    }
  }

  private async digest(passage: Passage): Promise<void> {
    if (!this.doc || this.working) return
    if (!passage.block) { this.app.notify('请选择正文段落'); return }
    this.working = true
    try {
      const job = await enqueueSelectionCards(this.doc.id, { text: passage.text.slice(0, 100000), blockIndex: passage.block })
      this.selection = null
      this.deadline = Date.now() + 90000
      this.app.open('job', job.id)
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.working = false }
  }

  private showNote(note: Annotation): void {
    this.changeView(2)
    this.focused = note.id
    this.picture = ''
    if (note.imageKey) {
      getAnnotationImage(note.id).then(result => {
        if (this.focused === note.id) this.picture = result.url
      }).catch(() => this.app.notify('摘录图片加载失败'))
    }
  }

  private async assignTopic(topic: string): Promise<void> {
    if (this.working || !this.doc || (this.doc.topicId || '') === topic) return
    this.working = true
    try {
      await saveInfo(this.doc, this.doc.title || '', topic)
      this.app.refresh++
      this.actionMenu = false
      this.app.notify(topic ? '已更换主题' : '已移出主题')
      await this.load()
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally { this.working = false }
  }

  private async act(kind: string, id: string): Promise<void> {
    if (this.working) return
    this.working = true
    try {
      if (kind === 'accept') await acceptCard(id)
      else if (kind === 'reject') await rejectCard(id)
      else if (kind === 'note') await deleteAnnotation(id)
      else if (kind === 'all') {
        const result = await acceptProposedCards(id)
        this.app.notify('已确认 ' + result.acceptedIds.length + ' 张' +
          (result.failedIds.length ? '，' + result.failedIds.length + ' 张未成功' : ''))
      } else if (kind === 'retry') await retryDocument(id)
      else if (kind === 'trash') {
        await deleteDocument(id)
        this.app.refresh++
        this.app.finish(this.frame.key)
        return
      }
      this.app.sync()
      this.app.refresh++
      await this.load()
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.working = false }
  }

  private chat(text: string = ''): void {
    if (!this.doc?.id) return
    this.app.quote = text ? { documentId: this.doc.id, quote: text.slice(0, 8000),
      blockIndex: this.selection?.block, pageIndex: this.selection?.page } : null
    this.app.open('chat', this.doc.id, this.title)
  }

  private retryViewer(): void {
    if (this.dirty) {
      this.app.notify('请先保存正文，防止丢失修改')
      return
    }
    this.webError = ''
    this.ready = false
    this.renderWeb = false
    clearTimeout(this.readyTimer)
    setTimeout(async () => {
      if (this.closed) return
      try {
        if (this.pdf && this.doc) this.url = (await getDocumentFile(this.doc.id)).url
        this.controller = new webview.WebviewController()
        this.renderWeb = true
      } catch (e) { this.webError = message(e as Error) }
    }, 40)
  }

  private saveStatus(): string {
    if (this.working) return '图片上传中…'
    if (this.saving) return this.recovered || this.changed ? '正在保存副本…' : '保存中…'
    if (this.saveError) return '未同步'
    if (this.recovered) return this.localSaved ? '本机草稿，保存后同步副本' : '本机草稿，正在暂存…'
    if (this.dirty) return this.localSaved ? '已暂存到本机' : '尚未保存'
    return this.doc?.id ? '已保存' : '开始写作后自动保存'
  }

  @Builder
  private editorBar() {
    Column() {
      Row({ space: Ui.small }) {
        IconButton({ icon: $r('app.media.ic_chevron_left'), label: '返回', iconSize: 23, action: () => { this.app.back() } })
        Column() {
          TextInput({ text: this.title, placeholder: '文档标题' }).fontWeight(FontWeight.Medium)
            .maxLength(500).fontSize(Ui.heading).backgroundColor(Color.Transparent).fontColor(INK)
            .height(30).padding(0).width('100%').enabled(this.ready).onChange((v: string) => { this.title = v; this.mark() })
          Text(this.saveStatus()).fontSize(Ui.meta).fontColor(this.saveError ? RED : MUTED)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        if (this.saving || this.working) {
          Stack() { LoadingProgress().height(19).width(19).color(ACCENT) }.width(Ui.touch).height(Ui.touch)
        } else {
          Pill({ label: this.recovered || this.changed ? '保存副本' : this.saveError ? '重试' : '完成',
            icon: $r('app.media.ic_check'), selected: true, action: () => this.save(true, this.changed) })
            .enabled(this.ready)
        }
      }.width('100%').padding({ left: 2, right: Ui.inset, top: Ui.small, bottom: 6 })
      if (this.saveError || this.localWarning) {
        Text(this.saveError || this.localWarning).fontSize(Ui.label).lineHeight(19).fontColor(RED).width('100%')
          .padding({ left: Ui.edge, right: Ui.edge, bottom: Ui.gap }).maxLines(3)
      }
    }.border({ width: { bottom: Ui.hairline }, color: LINE })
  }

  @Builder
  private titleBar() {
    Row() {
      IconButton({ label: '返回', icon: $r('app.media.ic_chevron_left'), hitSide: Ui.compactTouch,
        iconSize: 23, action: () => { this.app.back() } })
      if (this.app.wide) {
        Text(this.title || this.doc?.topicTitle || '文档').fontSize(Ui.item).fontColor(INK)
          .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      Column() {
        Segments({ labels: ['正文', '卡片', '批注', '脑图'], index: this.tab, dense: true,
          marked: this.doc?.cards.some(c => c.acceptance === 'proposed') ? 1 : -1,
          change: (index: number) => this.changeView(index) })
      }.layoutWeight(this.app.wide ? 1.6 : 1)
      if (!this.pdf && this.doc?.kind !== 'weekly_report') {
        IconButton({ icon: $r('app.media.ic_pencil'), label: '编辑正文', hitSide: Ui.compactTouch,
          iconSize: 17, action: () => this.edit() }).enabled(this.ready && !this.webError && !this.working)
      }
      IconButton({ icon: $r('app.media.ic_message_circle'), label: '与文档对话',
        hitSide: Ui.compactTouch, iconSize: 18, color: RED,
        action: () => { this.actionMenu = false; this.chat() } })
      IconButton({ icon: $r('app.media.ic_ellipsis'), label: this.actionMenu ? '收起文档操作' : '文档操作与排版',
        hitSide: Ui.compactTouch, color: this.actionMenu ? RED : BODY,
        action: () => { this.topicMenu = false; this.actionMenu = !this.actionMenu } })
    }.width('100%').height(Ui.reader).backgroundColor(PAPER)
    .border({ width: { bottom: Ui.hairline }, color: LINE }).id('reader-nav')
    if (this.error || this.doc?.status === 'failed') {
      Row({ space: Ui.gap }) {
        Text(this.error || this.doc?.failReason || '消化失败').fontSize(Ui.label).fontColor(RED).maxLines(3).layoutWeight(1)
        Pill({ label: '重试', action: () => {
          if (this.error) this.load()
          else this.app.ask('重新消化文档？', '会再次调用模型，可能产生用量。', '重新消化',
            () => this.act('retry', this.doc!.id))
        } })
      }.padding({ left: Ui.edge, right: Ui.edge }).width('100%')
    } else if (this.doc?.status === 'pending') {
      Text('资料处理中，完成后会自动更新。').fontSize(Ui.meta).fontColor(GOLD).padding(6)
    }
  }

  @Builder
  private option(icon: Resource, label: string, action: () => void, color: ResourceColor = BODY) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: Ui.small }) {
        Glyph(icon, 17, color)
        Text(label).fontSize(Ui.meta).fontColor(color).maxLines(1)
      }.justifyContent(FlexAlign.Center)
    }.layoutWeight(1).height(52).padding(0).borderRadius(Ui.controlRadius).backgroundColor(Color.Transparent)
    .accessibilityText(label).onClick(() => action())
  }

  @Builder
  private moreActions(doc: DocumentDetail) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Row().width('100%').height('100%').backgroundColor('#38000000')
        .accessibilityText('收起文档操作').onClick(() => { this.actionMenu = false })
      Scroll() {
        Column({ space: Ui.small }) {
          Row({ space: Ui.gap }) {
            Text(this.title || doc.topicTitle || '文档').fontSize(Ui.heading).fontWeight(FontWeight.Medium)
              .fontColor(INK).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            IconButton({ icon: $r('app.media.ic_x'), label: '关闭', hitSide: Ui.compactTouch,
              action: () => { this.actionMenu = false } })
          }.width('100%')
          if (!this.pdf) {
            Row({ space: Ui.gap }) {
              Text('字号').fontSize(Ui.label).fontColor(MUTED)
              Column() {
                Segments({ labels: ['小', '标准', '大', '特大'], index: this.readingPreset % 4,
                  change: (i: number) => this.setReading((this.readingPreset >= 4 ? 4 : 0) + i) })
              }.layoutWeight(1)
            }.width('100%').enabled(this.ready)
            Row({ space: Ui.small }) {
              Text('宽行距').fontSize(Ui.label).fontColor(BODY)
              Toggle({ type: ToggleType.Switch, isOn: this.readingPreset >= 4 }).selectedColor(RED)
                .accessibilityText('宽松行距').onChange((roomy: boolean) => this.setReading(this.readingPreset % 4 + (roomy ? 4 : 0)))
              Blank()
              if (hasHeadings(doc)) {
                Pill({ label: '目录', icon: $r('app.media.ic_list'), action: () => this.jumpStart(true) })
              }
              Pill({ label: '回到开头', icon: $r('app.media.ic_arrow_up'), action: () => this.jumpStart(false) })
            }.width('100%').height(Ui.touch).enabled(this.ready)
          }
          Row() {
            this.option($r('app.media.ic_pen_line'), '写想法', () => {
              this.actionMenu = false
              this.compose('annotate', { text: '' })
            })
            this.option($r('app.media.ic_tags'), '主题', () => { this.topicMenu = !this.topicMenu }, this.topicMenu ? RED : BODY)
            this.option($r('app.media.ic_refresh_cw'), '刷新', () => { this.actionMenu = false; this.load() })
            this.option($r('app.media.ic_trash2'), '移至回收站', () => {
              this.app.ask('移至回收站？', '可从「我的」中恢复此文档。', '移至回收站', () => this.act('trash', doc.id))
            }, RED)
          }.width('100%').border({ width: { top: Ui.hairline }, color: LINE })
          if (this.topicMenu) {
            Heading({ title: '归入主题', link: doc.topicId ? '查看主题' : '', action: () => {
              if (doc.topicId) {
                this.actionMenu = false
                this.app.open('topic', doc.topicId)
              }
            } })
            TopicStrip({ first: '无主题', selected: doc.topicId || '', change: (id: string) => this.assignTopic(id) })
          }
        }.padding({ left: Ui.edge, right: Ui.edge, top: Ui.gap, bottom: Ui.inset }).width('100%')
        .backgroundColor(SURFACE).enabled(!this.working)
      }.width(this.app.wide ? 360 : '100%').constraintSize({ maxHeight: '94%' })
      .borderRadius({ bottomLeft: Ui.radius, bottomRight: Ui.radius }).clip(true).scrollBar(BarState.Auto)
    }.width('100%').height('100%').id('reader-options')
  }

  @Builder
  private pageControls() {
    Row({ space: 3 }) {
      IconButton({ icon: $r('app.media.ic_chevron_left'), label: '上一页', action: () => this.go(this.currentPage - 1) })
      Text(pdfPageLabel(this.currentPage, this.pageCount) || '加载中').fontSize(14).fontColor(INK)
        .padding(8).onClick(() => { this.value = String(this.currentPage + 1); this.askFor = 'page' })
      IconButton({ icon: $r('app.media.ic_chevron_right'), label: '下一页', action: () => this.go(this.currentPage + 1) })
      Blank()
      Pill({ label: this.marquee ? '取消框选' : '框选摘录', selected: this.marquee, icon: $r('app.media.ic_crop'),
        action: () => { this.marquee = !this.marquee; this.send(pdfMarqueeInjection(this.marquee)) } })
    }.height(Ui.reader).padding({ left: 2, right: Ui.inset }).width('100%')
  }

  @Builder
  private selectionBar() {
    Scroll() {
      Row({ space: 8 }) {
        Pill({ label: '批注', icon: $r('app.media.ic_highlighter'), action: () => { if (this.selection) this.compose('annotate', this.selection) } })
        Pill({ label: '制卡', icon: $r('app.media.ic_layers'), action: () => { if (this.selection) this.compose('card', this.selection) } })
        Pill({ label: '提问', icon: $r('app.media.ic_message_circle'), action: () => { if (this.selection) this.chat(this.selection.text) } })
        if (this.selection?.block) {
          Pill({ label: '智能制卡', icon: $r('app.media.ic_sparkles'), action: () => { if (this.selection) this.digest(this.selection) } })
        }
      }.padding({ left: 12, right: 12 })
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').height(Ui.reader)
  }

  @Builder
  private viewer() {
    Column() {
      Stack() {
        if (this.renderWeb) {
          Web({ src: this.pdf ? $rawfile('pdf-viewer.html') : $rawfile('doc-engine.html'),
            controller: this.controller, incognitoMode: true })
            .width('100%').height('100%').backgroundColor(this.pdf ? PAPER : Color.Transparent)
            .javaScriptAccess(true).domStorageAccess(false).fileAccess(false)
            .javaScriptProxy({ object: this.port, name: 'ReactNativeWebView',
              methodList: ['postMessage'], controller: this.controller })
            .onLoadIntercept(event => {
              if (!event.data.isMainFrame()) return false
              const url = event.data.getRequestUrl()
              return !/^resource:\/{1,2}rawfile\/(pdf-viewer|doc-engine)\.html$/i.test(url) &&
                !/^file:\/\/\/data\/storage\/el1\/bundle\/[^?#]*\/(pdf-viewer|doc-engine)\.html$/.test(url)
            })
            .onPageEnd(() => {
              if (!this.ready) this.boot()
            })
            .onAppear(() => {
              this.readyTimer = setTimeout(() => {
                if (!this.ready && !this.webError) this.webError = '阅读器启动超时'
              }, 12000)
            })
        }
        if (this.webError || !this.ready) {
          Column() {
            Hint({ loading: !this.webError, error: this.webError, retry: () => this.retryViewer() })
          }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(PAPER)
        }
      }.layoutWeight(1).width('100%')
      if (this.editing) {
        EditorTools({ formats: this.formats, pick: (tag: string) => this.tool(tag) })
      } else if (this.selection) {
        this.selectionBar()
      } else if (this.pdf) {
        this.pageControls()
      }
    }.width('100%').height('100%').visibility(this.tab === 0 && !this.form ? Visibility.Visible : Visibility.Hidden)
  }

  @Builder
  private cards(doc: DocumentDetail) {
    Scroll() {
      Column({ space: 12 }) {
        Heading({ title: '文档卡片', hint: String(doc.cards.filter(c => c.acceptance !== 'rejected').length),
          link: '手动制卡', action: () => this.compose('card', { text: '' }) })
        if (doc.status === 'digested' && doc.cards.some(c => c.acceptance === 'proposed')) {
          Action({ label: '确认所有待选卡片', primary: false, busy: this.working,
            action: () => this.app.ask('确认全部待选卡片？', '确认后会加入复习计划。', '全部确认', () => this.act('all', doc.id)) })
        }
        if (!doc.cards.some(c => c.acceptance !== 'rejected')) {
          Hint({ icon: $r('app.media.ic_layers'), text: '还没有卡片', detail: '可以回到正文选取重点，也可以手动制卡。' })
        }
        ForEach(doc.cards, (card: DocumentCard) => {
          if (card.acceptance !== 'rejected') {
            Column({ space: 10 }) {
              LineItem({ title: card.concept, detail: card.example || card.anchorText || '',
                value: card.acceptance === 'proposed' ? '待确认' : card.review?.suspendedAt ? '已暂停' : '已确认',
                action: () => this.app.open('card', card.id) })
              Row({ space: 8 }) {
                if (card.acceptance === 'proposed') {
                  Pill({ label: '确认', selected: true, action: () => this.act('accept', card.id) })
                  Pill({ label: '跳过', action: () => this.app.ask('跳过这张卡片？', card.concept, '跳过',
                    () => this.act('reject', card.id)) })
                }
                Blank()
                if (card.anchorText && !this.pdf) {
                  Pill({ label: '定位原文', action: () => { this.tab = 0; this.send(focusEntity(card.id, false)) } })
                }
              }.width('100%')
            }.padding({ left: 14, right: 14, bottom: 12 }).backgroundColor(SURFACE).borderRadius(16)
          }
        }, (card: DocumentCard) => card.id + card.updatedAt + card.acceptance + card.review?.suspendedAt)
      }.width('100%').padding(16).constraintSize({ maxWidth: 760 })
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
  }

  @Builder
  private noteBox(note: Annotation) {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text(note.pageIndex !== null && note.pageIndex !== undefined ? '第 ' + (note.pageIndex + 1) + ' 页' :
          note.kind === 'note' ? '想法' : note.kind === 'outline' ? '大纲' : '批注').fontSize(13).fontColor(RED)
        if (note.hasConvertedCard) { Text('已制卡').fontSize(12).fontColor(GREEN) }
        Blank()
        Text(dateText(note.createdAt)).fontSize(12).fontColor(MUTED)
      }.width('100%')
      if (note.quote) {
        Text(note.quote).width('100%').fontSize(15).lineHeight(23).fontColor(BODY)
          .padding({ left: 12 }).border({ width: { left: 2 }, color: ACCENT })
          .maxLines(this.focused === note.id ? 500 : 5).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (note.note) {
        Text(note.note).fontSize(16).lineHeight(24).fontColor(INK).width('100%').copyOption(CopyOptions.InApp)
      }
      if (this.focused === note.id && this.picture) {
        Image(this.picture).height(185).width('100%').objectFit(ImageFit.Contain)
      }
      Scroll() {
        Row({ space: 7 }) {
          if (note.quote) {
            Pill({ label: '定位', action: () => {
              this.anchor = 'annotation:' + note.id
              this.tab = 0
              this.locate()
            } })
          }
          if (!note.hasConvertedCard && note.kind !== 'outline') {
            Pill({ label: '制卡', action: () => this.compose('card', fromNote(note), note.note) })
          }
          Pill({ label: '编辑', action: () => this.compose('update', fromNote(note), note.note) })
          if (note.imageKey && this.focused !== note.id) {
            Pill({ label: '查看图片', action: () => this.showNote(note) })
          }
          IconButton({ icon: $r('app.media.ic_trash2'), label: '删除批注', iconSize: 17, color: RED,
            action: () => this.app.ask('移至回收站？', '可从「我的」中恢复此批注。', '移至回收站',
              () => this.act('note', note.id)) })
        }
      }.scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off).width('100%')
    }.padding(15).backgroundColor(SURFACE).borderRadius(16).width('100%')
    .border({ width: 0.8, color: this.focused === note.id ? ACCENT : LINE })
    .onClick(() => this.showNote(note))
  }

  @Builder
  private annotations() {
    Scroll() {
      Column({ space: 12 }) {
        Heading({ title: '批注与想法', hint: String(this.notes.length), link: '写想法',
          action: () => this.compose('annotate', { text: '' }) })
        if (this.notesError || !this.notes.length) {
          Hint({ icon: $r('app.media.ic_quote'), text: '还没有批注', detail: '在正文中选中文字，为它写下第一条批注。',
            loading: this.loading && !this.notesError, error: this.notesError, retry: () => this.load() })
        }
        ForEach(this.notes, (item: Annotation) => {
          if (item.id === this.focused) { this.noteBox(item) }
        }, (item: Annotation) => item.id + item.updatedAt)
        ForEach(this.notes, (item: Annotation) => {
          if (item.id !== this.focused) { this.noteBox(item) }
        }, (item: Annotation) => item.id + item.updatedAt + item.hasConvertedCard)
      }.width('100%').padding(16).constraintSize({ maxWidth: 760 })
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
  }

  @Builder
  private prompt() {
    Column({ space: 12 }) {
      Field({ label: this.askFor === 'math' ? 'LaTeX 公式' : this.askFor === 'page' ? '跳转到第几页' : '链接',
        hint: this.askFor === 'link' ? 'https://' : '', value: $value })
      Row({ space: 12 }) {
        Pill({ label: '取消', action: () => { this.askFor = '' } })
        Pill({ label: this.askFor === 'copy' ? '复制链接' : '确定', selected: true, action: () => this.confirmInput() })
      }.width('100%').justifyContent(FlexAlign.End)
    }.padding(18).width('100%').backgroundColor(PAPER)
  }

  build() {
    Column() {
      if (this.editing) {
        this.editorBar()
      } else if (this.doc && !this.form) {
        this.titleBar()
      } else {
        TopBar({ title: this.doc?.title || '文档' })
      }
      if (!this.doc) {
        Hint({ loading: this.loading, error: this.error,
          retry: () => { if (this.frame.id === 'draft') this.resumeDraft(); else this.load() } })
        Blank()
      } else {
        Stack() {
          this.viewer()
          if (this.form) {
            PassageEditor({ registerBack: (guard: () => void) => { this.formBack = guard },
              mode: this.form, selection: this.picked, note: this.draftNote, docId: this.doc.id,
              close: (saved: boolean) => {
                this.formBack = () => { this.form = '' }
                this.form = ''
                if (saved || this.active) this.load()
              } })
          } else if (this.tab === 1) {
            this.cards(this.doc)
          } else if (this.tab === 2) {
            this.annotations()
          } else if (this.tab === 3) {
            Mindmap({ doc: this.doc, notes: this.notes, refresh: () => this.load(), note: (id: string) => {
              const item = this.notes.find(n => n.id === id)
              if (item) this.showNote(item)
            } })
          }
          if (this.actionMenu && !this.editing && !this.form) { this.moreActions(this.doc) }
        }.layoutWeight(1).width('100%')
        if (this.askFor) { this.prompt() }
      }
    }.height('100%').width('100%')
  }
}
