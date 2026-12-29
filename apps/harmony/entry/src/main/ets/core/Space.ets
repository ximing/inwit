import { util } from '@kit.ArkTS'
import { DraftFiles } from './DraftFiles'
import { ReadingHistory } from './Engine'
import { DraftBook } from './Drafts'
import { affected } from './Sync'
import { getReviewToday, listTopics } from '../generated/api'
import { ConversationSelection, SyncChange, Topic, User } from '../generated/models'
import { clearSession } from './Platform'

export class Frame {
  kind: string
  id: string
  anchor: string
  key: number

  constructor(kind: string, id: string, anchor: string, key: number) {
    this.kind = kind
    this.id = id
    this.anchor = anchor
    this.key = key
  }
}

export function message(error: Error): string {
  return error.message || '操作未完成，请重试'
}

@Observed
export class Space {
  user: User | null = null
  tab: number = 0
  todayVisited: boolean = false
  libraryVisited: boolean = false
  allDocuments: boolean = false
  quote: ConversationSelection | null = null
  positions: ReadingHistory = new ReadingHistory()
  frames: Frame[] = []
  top: number = 0
  wide: boolean = false
  topics: Topic[] = []
  due: number = 0
  draft: string = ''
  captureMode: number = 0
  captureReady: boolean = false
  sending: boolean = false
  draftDir: string = ''
  book: DraftBook | null = null
  recoveries: string[] = []
  private captureTimer: number = 0
  private captureDirty: boolean = false
  private captureId: string = ''
  private localWarning: boolean = false
  private topicsLoaded: boolean = false
  private listing: number = 0
  topic: string = ''
  refresh: number = 0
  detailRevision: number = 0
  onAccount: (user: string) => void = () => {}
  notify: (text: string) => void = () => {}
  ask: (title: string, detail: string, action: string, onAccept: () => void) => void = () => {}
  private seq: number = 0
  private rev: number = 0
  private badge: number = 0
  private guards: Map<number, () => void> = new Map()

  open(kind: string, id: string = '', anchor: string = ''): void {
    const current = this.frames[this.frames.length - 1]
    if (current?.kind === kind && current.id === id && current.anchor === anchor) return
    const next = new Frame(kind, id, anchor, ++this.seq)
    this.frames = this.frames.concat(next)
    this.top = next.key
  }

  guard(key: number, onBack?: () => void): void {
    if (onBack) this.guards.set(key, onBack)
    else this.guards.delete(key)
  }

  back(): boolean {
    if (this.top === 0 && !this.guards.has(0)) return false
    const guard = this.guards.get(this.top)
    if (guard) guard()
    else this.pop()
    return true
  }

  pop(): void {
    this.guards.delete(this.top)
    this.frames = this.frames.slice(0, -1)
    this.top = this.frames.length ? this.frames[this.frames.length - 1].key : 0
  }

  finish(key: number): void {
    if (key === this.top) this.pop()
  }

  switchTab(index: number, allDocuments: boolean = false): void {
    if (index === this.tab) return
    this.guards.delete(0)
    if (index === 0) this.todayVisited = true
    this.allDocuments = index === 1 && allDocuments
    if (index === 1) this.libraryVisited = true
    this.flushCapture()
    this.tab = index
  }

  enter(me: User | null): void {
    this.flushCapture()
    this.rev++
    this.badge++
    this.user = me
    this.quote = null
    this.positions.clear()
    this.frames = []
    this.top = 0
    this.guards.clear()
    this.topic = ''
    this.topics = []
    this.tab = 0
    this.todayVisited = !!me
    this.libraryVisited = false
    this.allDocuments = false
    this.draft = ''
    this.book = null
    this.localWarning = false
    this.captureDirty = false
    this.captureReady = false
    this.sending = false
    this.captureMode = 0
    this.captureId = ''
    this.recoveries = []
    this.topicsLoaded = false
    if (me) this.restoreLocal(me.id)
    this.due = 0
    this.onAccount(me?.id || '')
    if (me) this.sync()
  }

  private async restoreLocal(owner: string): Promise<void> {
    let book: DraftBook | null = null
    try {
      if (!this.draftDir) throw new Error('无法访问应用目录')
      book = new DraftBook(new DraftFiles(this.draftDir), owner)
      this.book = book
      this.refreshDrafts()
      const saved = await book.quick()
      if (saved && this.book === book) {
        this.draft = saved.text
        this.captureMode = saved.mode
        this.captureId = saved.requestId || ''
        this.topic = !this.topicsLoaded || this.topics.some(item => item.id === saved.topic) ? saved.topic : ''
      }
    } catch {
      if (this.book === book) this.notify('暂时无法读取本机草稿')
    } finally {
      if (this.book === book) this.captureReady = true
    }
  }

  async refreshDrafts(): Promise<void> {
    const book = this.book
    const ticket = ++this.listing
    if (!book) return
    try {
      const keys = await book.list()
      if (this.book === book && ticket === this.listing) this.recoveries = keys
    } catch {
      if (this.book === book) this.notify('暂时无法列出本机草稿')
    }
  }

  editCapture(text: string, mode: number, topic: string): void {
    if (text !== this.draft || mode !== this.captureMode || topic !== this.topic) this.captureId = ''
    this.draft = text
    this.captureMode = mode
    this.topic = topic
    this.captureDirty = true
    clearTimeout(this.captureTimer)
    this.captureTimer = setTimeout(() => this.flushCapture(), 300)
  }

  pickTopic(topic: string): void {
    this.editCapture(this.draft, this.captureMode, topic)
  }

  async prepareCapture(): Promise<string> {
    if (!this.captureId) this.captureId = util.generateRandomUUID()
    const requestId = this.captureId
    this.captureDirty = true
    await this.flushCapture()
    return requestId
  }

  async flushCapture(): Promise<void> {
    clearTimeout(this.captureTimer)
    const book = this.book
    if (!this.captureDirty || !book) return
    this.captureDirty = false
    await book.saveQuick({ text: this.draft, topic: this.topic, mode: this.captureMode,
      requestId: this.captureId || undefined }).then(() => {
      if (book === this.book) this.localWarning = false
    }).catch(() => {
      if (book !== this.book) return
      this.captureDirty = true
      if (!this.localWarning) this.notify('本机草稿保存失败，请检查可用空间')
      this.localWarning = true
    })
  }

  async logout(): Promise<void> {
    try {
      await clearSession()
      this.enter(null)
    } catch (e) {
      this.notify(message(e as Error))
    }
  }

  applyChanges(reset: boolean, changes: SyncChange[]): void {
    const frame = this.frames[this.frames.length - 1]
    const refresh = affected(this.tab, frame?.kind || '', frame?.id || '', reset, changes)
    if (refresh.topics) this.syncTopics()
    if (refresh.badge) this.syncBadge()
    if (refresh.home) this.refresh++
    if (refresh.detail) this.detailRevision++
  }

  async sync(): Promise<void> {
    await Promise.all([this.syncTopics(), this.syncBadge()])
  }

  private async syncTopics(): Promise<void> {
    const generation = ++this.rev
    try {
      const topics = await listTopics('active')
      if (generation !== this.rev) return
      this.topics = topics
      this.topicsLoaded = true
      if (this.topic && !topics.some(t => t.id === this.topic)) this.pickTopic('')
    } catch {
      // Keep the previous list if offline. Topics has a visible retry action.
    }
  }

  private async syncBadge(): Promise<void> {
    const generation = ++this.badge
    try {
      const today = await getReviewToday()
      if (generation === this.badge) this.due = Math.max(0, today.total - today.reviewedToday)
    } catch {
      // Optional badge. The review screen has a visible retry action.
    }
  }
}
