import { Ui } from '../core/Layout'
import { Frame, Space, message } from '../core/Space'
import { generateWeeklyReport, getReviewCheckins, getReviewSettings, getReviewStats, getReviewToday,
  getReviewTopicStats, getStrugglingCards, listWeeklyReports, updateReviewSettings } from '../generated/api'
import { DocumentListItem, ReviewStats, ReviewToday, ReviewStrugglingCard, ReviewTopicStat,
  ReviewDailyBucket, ReviewForecastBucket } from '../generated/models'
import { CalendarDay, calendar, settings } from '../core/Review'
import { monthKeyOf, shiftMonthKey } from '../generated/checkins'
import { ACCENT, Action, BODY, DocumentRow, Field, Glyph, GOLD, GREEN, Heading, Hint, IconButton,
  INK, LINE, LineItem, MUTED, Pill, RED, Segments, SUBTLE, SURFACE, TopBar, WASH } from '../ui/Elements'

@Component
export struct Review {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean = true
  @Prop @Watch('wake') revision: number = 0
  @State today: ReviewToday | null = null
  @State stats: ReviewStats | null = null
  @State weak: ReviewStrugglingCard[] = []
  @State topics: ReviewTopicStat[] = []
  @State days: CalendarDay[] = []
  @State month: string = monthKeyOf(new Date())
  @State tab: number = 0
  @State history: DocumentListItem[] = []
  @State total: number = 0
  @State more: boolean = false
  @State pending: boolean = false
  @State loading: boolean = true
  @State refreshing: boolean = false
  @State error: string = ''
  @State calError: string = ''
  private serial: number = 0
  private calendarSerial: number = 0

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.serial++; this.calendarSerial++ }

  private wake(): void {
    if (this.active) this.load()
  }

  private async load(next: boolean = false): Promise<void> {
    const key = ++this.serial
    this.error = ''
    this.more = next
    this.loading = !next && (!this.today || this.tab === 1 && !this.history.length)
    try {
      if (this.tab === 1) {
        const page = await listWeeklyReports(next ? this.history.length : 0)
        if (key !== this.serial) return
        this.total = page.total
        this.history = next ? this.history.concat(page.items) : page.items
      } else {
        const today = getReviewToday()
        const stats = getReviewStats()
        this.loadCalendar()
        getStrugglingCards().then(items => { if (key === this.serial) this.weak = items }).catch(() => {})
        getReviewTopicStats().then(items => { if (key === this.serial) this.topics = items }).catch(() => {})
        const loaded = await Promise.all([today, stats])
        if (key !== this.serial) return
        this.today = loaded[0]
        this.stats = loaded[1]
        this.app.due = Math.max(0, this.today.total - this.today.reviewedToday)
      }
    } catch (error) {
      if (key === this.serial) this.error = message(error as Error)
    } finally {
      if (key === this.serial) {
        this.more = false
        this.loading = false
        this.refreshing = false
      }
    }
  }

  private async loadCalendar(delta: number = 0): Promise<void> {
    const key = ++this.calendarSerial
    this.month = shiftMonthKey(this.month, delta)
    this.calError = ''
    if (delta) this.days = []
    try {
      const result = await getReviewCheckins(this.month)
      if (key === this.calendarSerial) this.days = calendar(this.month, result.days, new Date())
    } catch (e) {
      if (key === this.calendarSerial) this.calError = message(e as Error)
    }
  }

  private async generate(): Promise<void> {
    if (this.pending) return
    this.pending = true
    try {
      const job = await generateWeeklyReport()
      this.app.notify('已提交周报任务')
      this.app.open('job', job.id)
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally {
      this.pending = false
    }
  }

  @Builder
  private metric(value: string, title: string) {
    Column({ space: 4 }) {
      Text(value).fontColor(INK).fontSize(21).fontWeight(FontWeight.Bold)
      Text(title).fontColor(MUTED).fontSize(12)
    }.layoutWeight(1)
  }

  @Builder
  private summary() {
    Column({ space: Ui.inset }) {
      Row() {
        Column({ space: 5 }) {
          Text('今日待复习').fontSize(15).fontColor(BODY)
          Text(this.app.due + ' 张').fontSize(27).fontWeight(FontWeight.Bold).fontColor(INK)
          Text('已复习 ' + this.today!.reviewedToday + ' 张  ·  连续 ' + this.stats!.streak.current + ' 天')
            .fontSize(13).fontColor(BODY)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        Stack() {
          Progress({ value: this.today!.reviewedToday, total: Math.max(1, this.today!.total),
            type: ProgressType.Ring }).width(58).height(58).style({ strokeWidth: 4 }).color(ACCENT)
            .backgroundColor($r('app.color.accent_line'))
          Glyph(this.app.due ? $r('app.media.ic_layers') : $r('app.media.ic_check'), 21, RED)
        }
      }.width('100%')
      if (this.stats!.overdueCount > this.app.due) {
        Text('另有 ' + (this.stats!.overdueCount - this.app.due) + ' 张超出今日计划，将顺延复习。')
          .fontColor(BODY).fontSize(13)
      }
      Action({ label: this.app.due ? '开始复习' : '今天已完成', disabled: !this.app.due,
        action: () => this.app.open('session') })
    }.padding(Ui.inset).borderRadius(Ui.radius).backgroundColor(WASH).width('100%')
    Row() {
      this.metric(String(this.stats!.totalCards), '全部卡片')
      this.metric(String(this.stats!.masteredCount), '已掌握')
      this.metric(this.stats!.retention7d === null ? '—' : this.stats!.retention7d + '%', '7 天想起率')
      this.metric(String(this.stats!.reviews7d), '7 天复习')
    }.width('100%').margin({ top: Ui.edge, bottom: Ui.inset })
  }

  private dailyMax(): number {
    return Math.max(1, ...this.stats!.daily.slice(-7).map(b => b.remembered + b.forgot + b.fuzzy))
  }

  private forecastMax(): number {
    return Math.max(1, ...this.stats!.forecast.slice(0, 7).map(b => b.count))
  }

  @Builder
  private plot() {
    Heading({ title: '近 7 天', hint: '复习次数' })
    Column({ space: 10 }) {
      Row() {
        ForEach(this.stats!.daily.slice(-7), (bucket: ReviewDailyBucket) => {
          Column({ space: 4 }) {
            Text(String(bucket.remembered + bucket.fuzzy + bucket.forgot)).fontSize(11).fontColor(BODY)
            Column() {
              Row().width(16).height(82 * bucket.forgot / this.dailyMax()).backgroundColor(ACCENT)
              Row().width(16).height(82 * bucket.fuzzy / this.dailyMax()).backgroundColor(GOLD)
              Row().width(16).height(82 * bucket.remembered / this.dailyMax()).backgroundColor(GREEN)
            }.borderRadius(4).clip(true)
            Text(bucket.date.slice(5).replace('-', '/')).fontSize(11).fontColor(MUTED)
          }.layoutWeight(1).height(125).justifyContent(FlexAlign.End)
        }, (bucket: ReviewDailyBucket) => JSON.stringify(bucket))
      }.width('100%')
      Row({ space: 16 }) {
        Text('忘了 ' + this.stats!.last7Days.forgot).fontSize(12).fontColor(RED)
        Text('模糊 ' + this.stats!.last7Days.fuzzy).fontSize(12).fontColor(GOLD)
        Text('想起来了 ' + this.stats!.last7Days.remembered).fontSize(12).fontColor(GREEN)
      }
    }.padding(14).backgroundColor(SURFACE).borderRadius(16).width('100%')
    Heading({ title: '未来 7 天', hint: '到期卡片' })
    Row() {
      ForEach(this.stats!.forecast.slice(0, 7), (bucket: ReviewForecastBucket) => {
        Column({ space: 5 }) {
          Text(String(bucket.count)).fontColor(BODY).fontSize(12)
          Row().height(Math.max(2, 72 * bucket.count / this.forecastMax())).width(16)
            .backgroundColor(bucket.count ? ACCENT : LINE).borderRadius(5)
          Text(bucket.date.slice(5).replace('-', '/')).fontColor(MUTED).fontSize(11)
        }.layoutWeight(1).height(113).justifyContent(FlexAlign.End)
      }, (bucket: ReviewForecastBucket) => JSON.stringify(bucket))
    }.width('100%').padding(14).borderRadius(16).backgroundColor(SURFACE)
  }

  private cellColor(day: CalendarDay): ResourceColor {
    if (!day.label) return Color.Transparent
    if (!day.level) return SUBTLE
    return day.level === 1 ? $r('app.color.green_soft') : day.level === 2 ? $r('app.color.green_line') : GREEN
  }

  @Builder
  private checkins() {
    Row() {
      Text('打卡').fontSize(18).fontWeight(FontWeight.Bold).fontColor(INK)
      Blank()
      IconButton({ icon: $r('app.media.ic_chevron_left'), label: '上个月', action: () => { this.loadCalendar(-1) } })
      Text(this.month).fontColor(BODY).fontSize(14)
      IconButton({ icon: $r('app.media.ic_chevron_right'), label: '下个月',
        action: () => { if (this.month < monthKeyOf(new Date())) this.loadCalendar(1) } })
        .opacity(this.month === monthKeyOf(new Date()) ? 0.3 : 1)
    }.width('100%')
    if (this.calError) {
      Hint({ error: this.calError, retry: () => { this.loadCalendar() } })
    } else {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(['一', '二', '三', '四', '五', '六', '日'], (label: string) => {
          Text(label).width('14.28%').height(30).textAlign(TextAlign.Center).fontSize(12).fontColor(MUTED)
        }, (label: string) => label)
        ForEach(this.days, (cell: CalendarDay) => {
          Column() {
            Text(cell.label).height(32).width('94%').textAlign(TextAlign.Center)
              .fontSize(14).fontColor(cell.level === 3 ? Color.White : INK).backgroundColor(this.cellColor(cell))
              .borderRadius(8).border({ color: ACCENT, width: cell.today ? 1 : 0 })
              .accessibilityText(cell.label ? cell.key + '复习 ' + cell.count + ' 次' : '')
              .onClick(() => { if (cell.label) this.app.notify(cell.key + ' 复习 ' + cell.count + ' 次') })
          }.height(36).width('14.28%')
        }, (cell: CalendarDay) => cell.key + String(cell.count))
      }.width('100%').padding(10).borderRadius(16).backgroundColor(SURFACE)
    }
  }

  @Builder
  private overview() {
    Flex({ direction: this.app.wide ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
      Column({ space: 9 }) {
        this.summary()
        this.plot()
      }.width(this.app.wide ? '50%' : '100%')
      Column({ space: 9 }) {
        this.checkins()
        Heading({ title: '薄弱卡片', hint: '近 30 天' })
        if (!this.weak.length) {
          Text('暂无反复遗忘的卡片').fontSize(14).fontColor(MUTED).padding(12)
        }
        ForEach(this.weak, (item: ReviewStrugglingCard) => {
          LineItem({ title: item.concept, value: item.struggleCount + ' 次', action: () => this.app.open('card', item.id) })
        }, (item: ReviewStrugglingCard) => item.id + item.struggleCount)
        if (this.topics.length) {
          Heading({ title: '各主题想起率', hint: '近 7 天' })
          ForEach(this.topics, (entry: ReviewTopicStat) => {
            LineItem({ title: entry.title, detail: '复习 ' + entry.reviews7d + ' 次', tint: GREEN,
              value: entry.retention7d === null ? '—' : entry.retention7d + '%',
              action: () => this.app.open('topic', entry.topicId) })
          }, (entry: ReviewTopicStat) => JSON.stringify(entry))
        }
      }.width(this.app.wide ? '50%' : '100%').padding({ left: this.app.wide ? 26 : 0, top: this.app.wide ? 0 : 14 })
    }.width('100%')
  }

  build() {
    Column({ space: 10 }) {
      TopBar({ title: '复习', back: false, icon: $r('app.media.ic_sliders_horizontal'), label: '复习设置',
        action: () => this.app.open('reviewSettings') })
      Column() {
        Segments({ labels: ['复习概览', '学习周报'], index: this.tab, change: (v: number) => { this.tab = v; this.load() } })
      }.padding({ left: Ui.edge, right: Ui.edge })
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll() {
          Column() {
            if (this.loading || this.error) {
              Hint({ loading: this.loading, error: this.error, retry: () => { this.load() } })
            } else if (this.tab === 1) {
              Action({ label: '生成本周报告', icon: $r('app.media.ic_sparkles'), busy: this.pending,
                action: () => { this.generate() } })
              if (!this.history.length) { Hint({ text: '还没有周报', detail: '生成后，可在这里回顾每周的学习和复习情况。' }) }
              ForEach(this.history, (item: DocumentListItem) => {
                DocumentRow({ doc: item })
              }, (item: DocumentListItem) => item.id + item.updatedAt)
              if (this.history.length < this.total) {
                Action({ label: '加载更多', busy: this.more, primary: false, action: () => { this.load(true) } })
              }
            } else if (this.stats && this.today) {
              this.overview()
            }
          }.width('100%').padding({ left: Ui.edge, right: Ui.edge, top: 8, bottom: 28 })
        }.scrollBar(BarState.Off).width('100%').height('100%').align(Alignment.Top)
      }.layoutWeight(1).width('100%').onRefreshing(() => { this.load() })
    }.height('100%').width('100%')
  }
}

@Component
export struct ReviewSettingsPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @State limit: number = 20
  @State fresh: number = 5
  @State ease: number = 2.5
  @State fuzzy: number = 1.2
  @State steps: string = ''
  @State loading: boolean = true
  @State busy: boolean = false
  @State error: string = ''

  aboutToAppear(): void {
    this.app.guard(this.frame.key, () => {
      if (this.busy) this.app.notify('正在保存，请稍候')
      else this.app.finish(this.frame.key)
    })
    this.load()
  }

  private async load(): Promise<void> {
    this.error = ''
    this.loading = true
    try {
      const data = await getReviewSettings()
      this.limit = data.dailyReviewLimit
      this.fresh = data.dailyNewLimit
      this.ease = data.startingEase
      this.fuzzy = data.fuzzyScale
      this.steps = data.learningSteps.join('，')
    } catch (error) {
      this.error = message(error as Error)
    } finally {
      this.loading = false
    }
  }

  private async save(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const value = settings(this.limit, this.fresh, this.ease, this.fuzzy, this.steps)
      await updateReviewSettings(value)
      this.app.notify('复习设置已保存')
      this.app.finish(this.frame.key)
      this.app.sync()
    } catch (error) {
      this.app.notify(message(error as Error))
    } finally {
      this.busy = false
    }
  }

  @Builder
  private control(label: string, value: number, min: number, max: number, step: number, change: (v: number) => void) {
    Row() {
      Text(label).fontSize(16).fontColor(INK)
      Blank()
      Text(step === 1 ? value + ' 张' : value.toFixed(1)).fontSize(16).fontWeight(FontWeight.Medium).fontColor(RED)
    }.width('100%')
    Slider({ value: value, min: min, max: max, step: step }).selectedColor(ACCENT).blockColor(ACCENT)
      .trackColor(LINE).onChange((v: number) => { change(v) })
  }

  build() {
    Column() {
      TopBar({ title: '复习设置' })
      if (this.loading || this.error) {
        Hint({ loading: this.loading, error: this.error, retry: () => { this.load() } })
      } else {
        Scroll() {
          Column({ space: 17 }) {
            this.control('每日复习上限', this.limit, 5, 100, 1, (v: number) => { this.limit = v })
            this.control('每日新卡上限', this.fresh, 0, 30, 1, (v: number) => { this.fresh = v })
            this.control('初始难度系数', this.ease, 1.3, 3, 0.1, (v: number) => { this.ease = v })
            this.control('模糊时的间隔系数', this.fuzzy, 1, 1.5, 0.1, (v: number) => { this.fuzzy = v })
            Field({ value: $steps, label: '初学间隔（天）', hint: '例如 1，3，6' })
            Action({ label: '保存设置', busy: this.busy, action: () => { this.save() } })
          }.width('100%').padding(22)
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      }
    }.height('100%').width('100%').constraintSize({ maxWidth: 640 })
  }
}
