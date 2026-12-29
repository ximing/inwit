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
  quote: ConversationSelection | null = null
  frames: Frame[] = []
  top: number = 0
  wide: boolean = false
  topics: Topic[] = []
  due: number = 0
  draft: string = ''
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

  switchTab(index: number): void {
    this.guards.delete(0)
    this.tab = index
    this.refresh++
  }

  enter(me: User | null): void {
    this.rev++
    this.badge++
    this.user = me
    this.quote = null
    this.frames = []
    this.top = 0
    this.guards.clear()
    this.topic = ''
    this.topics = []
    this.tab = 0
    this.draft = ''
    this.due = 0
    this.onAccount(me?.id || '')
    if (me) this.sync()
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
      if (!topics.some(t => t.id === this.topic)) this.topic = ''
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
