import { acceptAnnotationResurface, dismissAnnotationResurface, acceptTopicSuggestion, dismissTopicSuggestion } from '../generated/api'
import { DocumentListItem, Job } from '../generated/models'
import { Space, message } from '../core/Space'
import { Ui } from '../core/Layout'
import { RecentView } from '../core/Client'
import { QuickCapture } from '../ui/QuickCapture'
import { DraftLink } from './Drafts'
import { HomeData, homeBusy, jobName, loadHome, statusName, todayText } from '../core/Feed'
import { ACCENT, BODY, DocumentRow, Glyph, GOLD, GREEN, Heading, Hint, INK, LINE,
  LineItem, MUTED, Pill, RED, SURFACE, TopBar } from '../ui/Elements'

@Component
export struct Today {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean = true
  @Prop @Watch('wake') revision: number = 0
  @StorageLink('foreground') @Watch('wake') awake: boolean = true
  @State data: HomeData | null = null
  @State loading: boolean = true
  @State refreshing: boolean = false
  @State working: boolean = false
  @State error: string = ''
  @State dateLabel: string = todayText(new Date())
  private timer: number = -1
  private serial: number = 0
  private recent: RecentView = new RecentView()

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.stop() }

  private stop(): void {
    this.serial++
    clearTimeout(this.timer)
  }

  private wake(): void {
    this.stop()
    if (!this.awake) this.recent.clear()
    if (!this.active || !this.awake) {
      this.refreshing = false
      return
    }
    const date = todayText(new Date())
    const delay = date === this.dateLabel ? this.recent.remaining(this.revision) : 0
    this.dateLabel = date
    if (!this.data || !delay) this.reload()
    else if (homeBusy(this.data)) this.timer = setTimeout(() => this.reload(true), delay)
  }

  private async reload(activityOnly: boolean = false): Promise<void> {
    this.stop()
    if (!this.active || !this.awake) return
    const ticket = this.serial
    const loaded = this.recent.begin(this.revision)
    const account = this.app.user?.id
    try {
      const home = await loadHome(this.data, activityOnly, (snapshot: HomeData, docsReady: boolean, reviewChanged: boolean) => {
        if (ticket !== this.serial || account !== this.app.user?.id) return
        this.data = snapshot
        if (docsReady) {
          this.error = ''
          this.loading = false
          this.refreshing = false
        }
        if (reviewChanged && snapshot.today) {
          this.app.due = Math.max(0, snapshot.today.total - snapshot.today.reviewedToday)
        }
      })
      if (ticket !== this.serial || account !== this.app.user?.id) return
      loaded()
      if (homeBusy(home)) {
        this.timer = setTimeout(() => { this.reload(true) }, 5000)
      } else if (activityOnly) {
        // Refresh review counts and generated content once the queue drains.
        this.reload()
      }
    } catch (e) {
      if (ticket === this.serial) this.error = message(e as Error)
    } finally {
      if (ticket === this.serial) {
        this.loading = false
        this.refreshing = false
      }
    }
  }

  private async decide(topic: boolean, accept: boolean): Promise<void> {
    if (!this.data || this.working) return
    this.working = true
    try {
      if (topic && this.data.suggestion) {
        if (accept) {
          const result = await acceptTopicSuggestion(this.data.suggestion.key)
          this.app.pickTopic(result.topic.id)
          this.app.sync()
          this.app.notify('已创建主题「' + result.topic.title + '」')
        } else {
          await dismissTopicSuggestion(this.data.suggestion.key)
        }
      } else if (!topic && this.data.resurface) {
        const item = this.data.resurface
        if (accept && item.annotations.length) {
          await acceptAnnotationResurface(item.key, item.annotations[0].id)
          this.app.notify('已转为复习卡片')
        } else {
          await dismissAnnotationResurface(item.key)
        }
      }
      await this.reload()
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally {
      this.working = false
    }
  }

  @Builder
  private shortcut(label: string, icon: Resource, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        Glyph(icon, 16, BODY)
        Text(label).fontSize(Ui.label).fontColor(BODY).maxLines(1)
      }
    }.layoutWeight(1).height(Ui.touch).padding(0).borderRadius(Ui.controlRadius)
    .backgroundColor(Color.Transparent).onClick(action)
  }

  @Builder
  private compose() {
    QuickCapture()
    Row() {
      this.shortcut('导入', $r('app.media.ic_file_up'), () => this.app.open('import', '', this.app.topic))
      Divider().vertical(true).height(13).color(LINE)
      this.shortcut('拍照', $r('app.media.ic_camera'), () => this.app.open('import', 'camera', this.app.topic))
      Divider().vertical(true).height(13).color(LINE)
      this.shortcut('写文档', $r('app.media.ic_pen_line'), () => this.app.open('reader', 'new', this.app.topic))
    }.width('100%').margin({ bottom: Ui.gap })
  }

  @Builder
  private review() {
    Row({ space: 11 }) {
      Stack() {
        Progress({ value: this.data?.today?.reviewedToday ?? 0, total: Math.max(1, this.data?.today?.total ?? 1),
          type: ProgressType.Ring }).height(38).width(38).color(ACCENT).backgroundColor($r('app.color.accent_line'))
          .style({ strokeWidth: 3 })
        Glyph(this.data?.today && !this.app.due ? $r('app.media.ic_check') : $r('app.media.ic_layers'), 17, RED)
      }
      Column({ space: 3 }) {
        Text(!this.data?.today ? '今日复习' : this.app.due ? this.app.due + ' 张待复习' : '今日复习已完成')
          .fontColor(INK).fontSize(Ui.item).fontWeight(FontWeight.Medium)
        Text(this.data?.today ? '已复习 ' + this.data!.today!.reviewedToday + ' 张' +
          (this.data?.stats ? '   连续 ' + this.data!.stats!.streak.current + ' 天' : '') : '查看复习计划')
          .fontColor(MUTED).fontSize(Ui.meta).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Row({ space: 3 }) {
        Text(this.app.due ? '开始复习' : '查看').fontColor(RED).fontSize(Ui.label).fontWeight(FontWeight.Medium)
        Glyph($r('app.media.ic_arrow_right'), 15, RED)
      }
    }.borderRadius(Ui.radius).backgroundColor(SURFACE).width('100%').padding(Ui.inset)
    .border({ color: LINE, width: Ui.hairline }).accessibilityGroup(true).focusable(true)
    .onClick(() => {
      if (this.app.due) this.app.open('session')
      else this.app.switchTab(2)
    }).id('today-review')
  }

  @Builder
  private suggestion(title: string, body: string, topic: boolean) {
    Column({ space: 9 }) {
      Text(title).fontColor(INK).fontWeight(FontWeight.Medium).fontSize(16)
      Text(body).fontSize(14).lineHeight(22).fontColor(BODY).maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
        .onClick(() => {
          if (!topic && this.data?.resurface) {
            const first = this.data!.resurface!.annotations[0]
            this.app.open('reader', first.documentId, 'annotation:' + first.id)
          }
        })
      Row({ space: 8 }) {
        Pill({ label: topic ? '创建主题' : '转为卡片', selected: true, action: () => { this.decide(topic, true) } })
        Pill({ label: '忽略', action: () => { this.decide(topic, false) } })
      }.enabled(!this.working)
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16)
    .backgroundColor(SURFACE).margin({ top: 15 })
  }

  @Builder
  private recents() {
    if (this.error) {
      Hint({ error: this.error, retry: () => { this.reload() } })
    }
    Heading({ title: '最近文档', hint: this.data ? String(this.data!.total) : '', link: '全部',
      action: () => this.app.switchTab(1, true) })
    if (this.loading || (!this.data?.items.length && !this.error)) {
      Hint({ text: '从第一条笔记开始', detail: '写下闪念或导入一篇文章，消化后在这里确认卡片。', loading: this.loading })
    }
    ForEach(this.data?.items ?? [], (doc: DocumentListItem) => {
      DocumentRow({ doc: doc, compact: true })
    }, (doc: DocumentListItem) => doc.id + doc.updatedAt + doc.proposedCount + doc.cardCount)
    if (this.data?.jobs.length) {
      Column() {
        Heading({ title: '最近任务', link: '全部', action: () => this.app.switchTab(4) })
        ForEach(this.data!.jobs.slice(0, 3), (job: Job) => {
          LineItem({ title: job.summary || jobName(job.type), value: statusName(job.status),
            tint: job.status === 'failed' ? RED : job.status === 'done' ? GREEN : GOLD,
            action: () => this.app.open('job', job.id) })
        }, (job: Job) => job.id + job.updatedAt)
      }.width('100%').margin({ top: Ui.inset })
    }
  }

  build() {
    Column() {
      TopBar({ title: '今日', back: false, detail: this.dateLabel, icon: $r('app.media.ic_search'), label: '搜索',
        action: () => this.app.open('search'), rightIcon: $r('app.media.ic_message_circle'), rightLabel: '学习对话',
        right: () => this.app.open('chat') })
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll() {
          Column() {
            Flex({ direction: this.app.wide ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
              Column() {
                this.compose()
                if (this.app.recoveries.length) { DraftLink() }
                this.review()
                if (this.data?.report) {
                  LineItem({ title: this.data!.report!.title, icon: $r('app.media.ic_book_marked'),
                    detail: this.data!.report!.summary || '本周复习成功率 ' + this.data!.report!.successRate + '%',
                    action: () => this.app.open('reader', this.data!.report!.documentId) })
                }
                if (this.data?.suggestion) {
                  this.suggestion('建议新建「' + this.data!.suggestion!.title + '」', this.data!.suggestion!.reason, true)
                }
                if (this.data?.resurface?.annotations.length) {
                  this.suggestion('重读一条批注', this.data!.resurface!.annotations[0].quote ||
                    this.data!.resurface!.annotations[0].note, false)
                }
              }.width(this.app.wide ? '48%' : '100%').alignItems(HorizontalAlign.Start)
              Column() { this.recents() }.width(this.app.wide ? '52%' : '100%')
                .padding({ left: this.app.wide ? 24 : 0, top: this.app.wide ? 0 : Ui.inset })
            }.width('100%')
          }.padding({ left: Ui.edge, right: Ui.edge, top: Ui.small, bottom: 24 }).width('100%')
        }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
      }.layoutWeight(1).width('100%').onRefreshing(() => { this.reload(); this.app.sync() })
    }.width('100%').height('100%')
  }
}
