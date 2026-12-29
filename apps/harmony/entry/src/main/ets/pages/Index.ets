import { Ui } from '../core/Layout'
import { Today } from './Today'
import { Session } from './Session'
import { Review, ReviewSettingsPage } from './Review'
import { DraftPage } from './Drafts'
import { Documents, SearchPage } from './Documents'
import { Sync } from '../core/Sync'
import { SyncChange } from '../generated/models'
import { ApiError } from '../core/Client'
import { ImportPage } from './Import'
import { Reader } from './Reader'
import { CardPage } from './Card'
import { TopicEditor, Topics } from './Topics'
import { NodePage, TopicPage } from './Topic'
import { Jobs, JobPage } from './Jobs'
import { ChatPage } from './Chat'
import { Me, ProfilePage, AppearancePage } from './Me'
import { ArchivePage, MemoryPage } from './Archive'
import { ModelsPage, OcrPage } from './Models'
import { TokensPage } from './Tokens'
import { Login } from './Login'
import { Frame, message, Space } from '../core/Space'
import { clearSession, connect, restoreAccount } from '../core/Platform'
import { Action, ACCENT, Glyph, BODY, Hint, LINE, MUTED, ON_FILL, PAPER, RED } from '../ui/Elements'

class Tab {
  title: string
  icon: Resource

  constructor(title: string, icon: Resource) {
    this.title = title
    this.icon = icon
  }
}

const TABS: Tab[] = [
  new Tab('今日', $r('app.media.ic_house')), new Tab('文档', $r('app.media.ic_files')),
  new Tab('复习', $r('app.media.ic_layers')), new Tab('主题', $r('app.media.ic_tags')),
  new Tab('任务', $r('app.media.ic_list_checks')), new Tab('我的', $r('app.media.ic_user_round'))
]

@Entry
@Component
struct Index {
  @Provide app: Space = new Space()
  @State loading: boolean = true
  @State error: string = ''
  @StorageLink('foreground') @Watch('resume') active: boolean = true

  private updates: Sync = new Sync((reset: boolean, changes: SyncChange[]) => this.app.applyChanges(reset, changes))

  aboutToDisappear(): void {
    this.app.flushCapture()
    this.updates.watch('', false)
    this.app.onAccount = () => {}
  }

  aboutToAppear(): void {
    this.app.draftDir = this.getUIContext().getHostContext()?.filesDir || ''
    this.app.onAccount = (user: string) => this.updates.watch(user, this.active)
    this.app.notify = (value: string) => {
      this.getUIContext().getPromptAction().showToast({ message: value, duration: 2300 })
    }
    this.app.ask = (title: string, detail: string, action: string, confirm: () => void) => {
      const key = this.app.top
      const owner = this.app.user?.id
      this.getUIContext().showAlertDialog({
        title: title, message: detail,
        primaryButton: { value: '取消', action: () => {} },
        secondaryButton: { value: action, fontColor: RED, action: () => {
          if (this.app.top === key && this.app.user?.id === owner) confirm()
        } }
      })
    }
    connect(() => {
      if (!this.app.user) return
      this.loading = true
      this.app.enter(null)
      clearSession().catch((e: Error) => this.app.notify(message(e))).finally(() => { this.loading = false })
      this.app.notify('登录已失效，请重新登录')
    })
    this.start()
  }

  private async start(): Promise<void> {
    this.error = ''
    this.loading = true
    try {
      this.app.enter(await restoreAccount())
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.code === 'INVALID_TOKEN')) {
        await clearSession().catch((e: Error) => { this.error = message(e) })
      } else {
        this.error = message(error as Error)
      }
    } finally {
      this.loading = false
    }
  }

  private resume(): void {
    if (!this.active) this.app.flushCapture()
    this.updates.watch(this.app.user?.id || '', this.active)
    if (this.active && this.app.user) {
      this.app.refresh++
      this.app.sync()
    }
  }

  onBackPress(): boolean {
    if (this.app.back()) return true
    if (this.app.tab !== 0) {
      this.app.switchTab(0)
      return true
    }
    return false
  }

  @Builder
  private tabItem(tab: Tab, index: number) {
    Button({ type: ButtonType.Normal }) {
      Stack({ alignContent: this.app.wide ? Alignment.Start : Alignment.Top }) {
        Column({ space: 2 }) {
          Stack({ alignContent: Alignment.TopEnd }) {
            Glyph(tab.icon, Ui.icon, this.app.tab === index ? RED : MUTED)
            if (index === 2 && this.app.due > 0) {
              Text(this.app.due > 99 ? '99+' : String(this.app.due)).fontSize(10).fontColor(ON_FILL)
                .padding({ left: 3, right: 3 }).constraintSize({ minWidth: 14 })
                .height(14).textAlign(TextAlign.Center).borderRadius(7).backgroundColor(ACCENT)
                .translate({ x: 12, y: -4 })
            }
          }
          Text(tab.title).fontSize(Ui.navLabel).fontColor(this.app.tab === index ? RED : BODY)
            .fontWeight(this.app.tab === index ? FontWeight.Bold : FontWeight.Regular).maxLines(1)
        }.justifyContent(FlexAlign.Center).width('100%').height('100%')
        Row().width(this.app.wide ? 2 : 20).height(this.app.wide ? 20 : 2).borderRadius(1)
          .backgroundColor(this.app.tab === index ? ACCENT : Color.Transparent)
      }.width('100%').height('100%')
    }.width('100%').height(Ui.nav).padding(0).borderRadius(0).backgroundColor(Color.Transparent)
    .onClick(() => this.app.switchTab(index)).accessibilitySelected(this.app.tab === index)
    .accessibilityText(tab.title + (index === 2 && this.app.due ? '，' + this.app.due + ' 张待复习' : ''))
    .id('tab-' + index)
  }

  @Builder
  private rail() {
    Scroll() {
      Column({ space: Ui.gap }) {
        Image($r('app.media.startIcon')).width(34).height(34).margin({ bottom: Ui.inset })
        ForEach(TABS, (item: Tab, i: number) => {
          this.tabItem(item, i)
        }, (item: Tab) => item.title)
      }.padding({ top: Ui.edge, bottom: Ui.edge }).width('100%')
    }.width(Ui.rail).height('100%').align(Alignment.Top).scrollBar(BarState.Off)
    .border({ width: { right: Ui.hairline }, color: LINE })
  }

  @Builder
  private bottom() {
    Row() {
      ForEach(TABS, (item: Tab, i: number) => {
        Column() { this.tabItem(item, i) }.layoutWeight(1)
      }, (item: Tab) => item.title)
    }.width('100%').padding({ left: Ui.small, right: Ui.small })
    .backgroundColor(PAPER).border({ width: { top: Ui.hairline }, color: LINE })
  }

  @Builder
  private home() {
    // Keep just the two reading entry points warm, never start a hidden tab.
    Stack() {
      if (this.app.todayVisited) {
        Column() {
          Today({ active: this.app.tab === 0 && this.app.top === 0, revision: this.app.refresh })
        }.width('100%').height('100%').visibility(this.app.tab === 0 ? Visibility.Visible : Visibility.Hidden)
      }
      if (this.app.libraryVisited) {
        Column() {
          Documents({ active: this.app.tab === 1 && this.app.top === 0, revision: this.app.refresh })
        }.width('100%').height('100%').visibility(this.app.tab === 1 ? Visibility.Visible : Visibility.Hidden)
      }
      if (this.app.tab === 3) {
        Topics({ active: this.app.top === 0, revision: this.app.refresh })
      } else if (this.app.tab === 4) {
        Jobs({ active: this.app.top === 0, revision: this.app.refresh })
      } else if (this.app.tab === 5) {
        Me()
      } else if (this.app.tab === 2) {
        Review({ active: this.app.top === 0, revision: this.app.refresh })
      }
    }.width('100%').height('100%')
  }

  @Builder
  private detail(frame: Frame) {
    if (frame.kind === 'reviewSettings') {
      ReviewSettingsPage({ frame: frame })
    } else if (frame.kind === 'search') {
      SearchPage({ frame: frame, active: this.app.top === frame.key, revision: this.app.detailRevision })
    } else if (frame.kind === 'import') {
      ImportPage({ frame: frame })
    } else if (frame.kind === 'drafts') {
      DraftPage({ active: this.app.top === frame.key })
    } else if (frame.kind === 'reader') {
      Reader({ frame: frame, active: this.app.top === frame.key, revision: this.app.detailRevision })
    } else if (frame.kind === 'card') {
      CardPage({ frame: frame })
    } else if (frame.kind === 'topicEdit') {
      TopicEditor({ frame: frame })
    } else if (frame.kind === 'topic') {
      TopicPage({ frame: frame, active: this.app.top === frame.key, revision: this.app.detailRevision })
    } else if (frame.kind === 'node') {
      NodePage({ frame: frame, active: this.app.top === frame.key, revision: this.app.detailRevision })
    } else if (frame.kind === 'job') {
      JobPage({ frame: frame, active: this.app.top === frame.key, revision: this.app.detailRevision })
    } else if (frame.kind === 'chat') {
      ChatPage({ frame: frame, active: this.app.top === frame.key })
    } else if (frame.kind === 'appearance') {
      AppearancePage()
    } else if (frame.kind === 'profile') {
      ProfilePage({ frame: frame })
    } else if (frame.kind === 'memory') {
      MemoryPage()
    } else if (frame.kind === 'archive') {
      ArchivePage()
    } else if (frame.kind === 'models') {
      ModelsPage()
    } else if (frame.kind === 'ocr') {
      OcrPage()
    } else if (frame.kind === 'tokens') {
      TokensPage()
    } else if (frame.kind === 'session') {
      Session()
    }
  }

  @Builder
  private workspace() {
    Row() {
      if (this.app.wide && !this.app.top) {
        this.rail()
      }
      Stack() {
        Column() {
          Column() { this.home() }.width('100%').layoutWeight(1)
          if (!this.app.wide) { this.bottom() }
        }.width('100%').height('100%').visibility(this.app.top ? Visibility.Hidden : Visibility.Visible)
        ForEach(this.app.frames, (frame: Frame) => {
          Column() { this.detail(frame) }.width('100%').height('100%')
            .backgroundColor(PAPER).visibility(this.app.top === frame.key ? Visibility.Visible : Visibility.Hidden)
        }, (frame: Frame) => String(frame.key))
      }.layoutWeight(1).height('100%')
    }.width('100%').height('100%').constraintSize({ maxWidth: 1280 })
  }

  build() {
    Column() {
      if (this.loading) {
        Image($r('app.media.startIcon')).height(65).width(65)
        LoadingProgress().height(28).width(28).color(ACCENT).margin({ top: 14 })
      } else if (this.error) {
        Hint({ error: this.error, retry: () => { this.start() } })
        Column() {
          Action({ label: '切换账号', primary: false, action: () => { this.error = '' } })
        }.width(210)
      } else if (!this.app.user) {
        Login()
      } else {
        this.workspace()
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(PAPER)
    // Extend the paper behind system bars. Children and keyboard avoidance keep their safe bounds.
    .expandSafeArea([SafeAreaType.SYSTEM, SafeAreaType.CUTOUT], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    .onAreaChange((_, area) => {
      this.app.wide = Number(area.width) >= Ui.wide
    })
  }
}
