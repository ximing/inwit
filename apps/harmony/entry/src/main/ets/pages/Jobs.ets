import { Frame, Space, message } from '../core/Space'
import { cancelable, compact, history, jobInfo, peak, related, retryable, typeLabel, types, when } from '../core/Jobs'
import { jobName, statusName } from '../core/Feed'
import { cancelJob, getJob, getJobQueue, getJobUsage, listJobExecutions, retryJob } from '../generated/api'
import { AgentExecution, AgentExecutionStep, AgentExecutionTurn, Job, JobQueue, JobUsage, JobUsageByType,
  JobUsageDay } from '../generated/models'
import { ACCENT, Action, BODY, dateText, GOLD, GREEN, Heading, Hint, INK, LINE, LineItem, MUTED, Pill, RED,
  Segments, SUBTLE, SURFACE, TopBar, WASH } from '../ui/Elements'

function tint(status: string): ResourceColor {
  return status === 'failed' ? RED : status === 'done' ? GREEN : GOLD
}

@Component
export struct Jobs {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State tab: number = 0
  @State filter: number = 0
  @State kind: string = ''
  @State page: number = 0
  @State total: number = 0
  @State rows: Job[] = []
  @State queue: JobQueue | null = null
  @State usage: JobUsage | null = null
  @State tick: number = 0
  @State error: string = ''
  @State loading: boolean = true
  @State refreshing: boolean = false
  private version: number = 0
  private timer: number = 0
  private interval: number = 0
  private scroller: Scroller = new Scroller()

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.stop() }

  private stop(): void {
    this.version++
    clearTimeout(this.timer)
    clearInterval(this.interval)
  }

  private wake(): void {
    this.stop()
    if (this.active && this.foreground) this.load(true)
  }

  private async load(silent: boolean = false): Promise<void> {
    this.stop()
    const version = this.version
    this.error = ''
    if (!silent) this.loading = true
    try {
      if (this.tab === 0) {
        const queue = await getJobQueue()
        if (version !== this.version) return
        this.queue = queue
        this.tick = 0
        if (queue.running.length) this.interval = setInterval(() => { this.tick++ }, 1000)
      } else if (this.tab === 1) {
        const page = await history(this.filter, this.kind, this.page)
        if (version !== this.version) return
        this.rows = page.items
        this.total = page.total
      } else {
        const current = await getJobUsage()
        if (version === this.version) this.usage = current
      }
    } catch (e) { if (version === this.version) this.error = message(e as Error) }
    finally {
      if (version === this.version) {
        this.loading = false
        this.refreshing = false
        if (this.active && this.foreground && !this.error &&
          (this.tab === 0 || (this.tab === 1 && this.rows.some(x => x.status === 'running' || x.status === 'pending')))) {
          // Sync delivers new jobs. Keep a slower fallback for servers without it.
          const idle = this.tab === 0 && !this.queue?.running.length && !this.queue?.pending.length
          this.timer = setTimeout(() => this.load(true), idle ? 30000 : 5000)
        }
      }
    }
  }

  @Builder
  private counter(label: string, count: number, filter: number) {
    Column({ space: 4 }) {
      Text(String(count)).fontSize(23).fontWeight(FontWeight.Bold).fontColor(filter === 4 && count ? RED : INK)
      Text(label).fontSize(12).fontColor(MUTED)
    }.layoutWeight(1).onClick(() => {
      this.filter = filter
      this.kind = ''
      this.page = 0
      this.tab = 1
      this.load()
    })
  }

  @Builder
  private listJobs(entries: Job[]) {
    ForEach(entries, (job: Job) => {
      LineItem({ title: job.summary || jobName(job.type),
        detail: this.tab === 1 ? jobInfo(job) : job.description || jobName(job.type),
        value: when(job, this.tick), tint: tint(job.status), action: () => this.app.open('job', job.id) })
    }, (job: Job) => job.id + job.updatedAt + job.startedElapsedSec + job.status)
  }

  @Builder
  private queuePane(data: JobQueue) {
    Row() {
      this.counter('进行中', data.counts.running, 1)
      this.counter('排队中', data.counts.pending, 2)
      this.counter('今日完成', data.counts.doneToday, 3)
      this.counter('失败', data.counts.failed, 4)
    }.width('100%').padding({ top: 19, bottom: 19 }).borderRadius(18).backgroundColor(WASH)
    if (!data.running.length && !data.pending.length) {
      Hint({ text: '队列已清空', detail: '可在历史记录中查看处理结果。', icon: $r('app.media.ic_check_circle2') })
    }
    if (data.running.length) {
      Heading({ title: '进行中', hint: String(data.running.length) })
      this.listJobs(data.running)
    }
    if (data.pending.length) {
      Heading({ title: '等待处理', hint: String(data.pending.length) })
      this.listJobs(data.pending)
    }
  }

  @Builder
  private filters() {
    Segments({ labels: ['全部', '运行', '排队', '完成', '失败'], index: this.filter, change: (i: number) => {
      this.filter = i
      this.page = 0
      this.load()
    } })
    Scroll() {
      Row({ space: 7 }) {
        ForEach(types, (kind: string) => {
          Pill({ label: typeLabel(kind), selected: this.kind === kind, action: () => {
            this.kind = kind
            this.page = 0
            this.load()
          } })
        }, (kind: string) => kind)
      }
    }.align(Alignment.Start).scrollBar(BarState.Off).scrollable(ScrollDirection.Horizontal).width('100%')
  }

  @Builder
  private historyPane() {
    if (!this.rows.length) { Hint({ text: '没有符合条件的任务', icon: $r('app.media.ic_list_checks') }) }
    this.listJobs(this.rows)
    if (this.total > 20 || this.page) {
      Row() {
        if (this.page > 0) {
          Pill({ label: '上一页', action: () => {
            this.page--
            this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
            this.load()
          } })
        }
        Blank()
        Text((this.page + 1) + ' / ' + Math.max(1, Math.ceil(this.total / 20))).fontColor(BODY).fontSize(14)
        Blank()
        if ((this.page + 1) * 20 < this.total) {
          Pill({ label: '下一页', action: () => {
            this.page++
            this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
            this.load()
          } })
        }
      }.width('100%')
    }
  }

  @Builder
  private usagePane(data: JobUsage) {
    Column({ space: 12 }) {
      Text('近 7 天 Token 用量').fontSize(14).fontColor(BODY)
      Text(data.total.toLocaleString()).fontSize(32).fontWeight(FontWeight.Bold).fontColor(INK)
      if (data.daily.length) {
        Row({ space: 5 }) {
          ForEach(data.daily, (day: JobUsageDay) => {
            Column({ space: 8 }) {
              Blank()
              Text(compact(day.tokens)).fontSize(10).fontColor(BODY).maxLines(1)
              Row().width('58%').height(Math.max(3, day.tokens / peak(data) * 106)).borderRadius(5).backgroundColor(ACCENT)
              Text(day.date.slice(-5).replace('-', '/')).fontSize(11).fontColor(MUTED)
            }.height(160).layoutWeight(1)
          }, (day: JobUsageDay) => day.date + day.tokens)
        }.width('100%')
      }
      if (data.unknownUsageCalls) {
        Text('另有 ' + data.unknownUsageCalls + ' 次调用缺少完整用量。').fontSize(13).fontColor(MUTED)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor(SURFACE).borderRadius(18)
    if (data.byType.length) {
      Heading({ title: '按任务类型' })
      ForEach(data.byType, (item: JobUsageByType) => {
        Column({ space: 7 }) {
          Row() {
            Text(typeLabel(item.type)).fontSize(15).fontColor(INK)
            Blank()
            Text(item.tokens.toLocaleString()).fontSize(14).fontColor(BODY)
          }.width('100%')
          Progress({ value: item.tokens, total: Math.max(1, data.total) }).width('100%').color(ACCENT).backgroundColor(SUBTLE)
        }.padding({ top: 5, bottom: 7 })
      }, (item: JobUsageByType) => item.type + item.tokens)
    }
  }

  build() {
    Column() {
      TopBar({ title: '任务', back: false, rightIcon: $r('app.media.ic_refresh_cw'), rightLabel: '刷新',
        right: () => this.load() })
      Column() {
        Segments({ labels: ['当前队列', '历史记录', '用量'], index: this.tab, change: (i: number) => {
          this.tab = i
          this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
          this.load()
        } })
      }.padding({ left: 18, right: 18 })
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll(this.scroller) {
          Column({ space: 10 }) {
            if (this.tab === 1) { this.filters() }
            if (this.loading || this.error) {
              Hint({ loading: this.loading, error: this.error, retry: () => this.load() })
            } else if (this.tab === 0 && this.queue) {
              this.queuePane(this.queue)
            } else if (this.tab === 1) {
              this.historyPane()
            } else if (this.usage) {
              this.usagePane(this.usage)
            }
          }.padding(18).width('100%').constraintSize({ maxWidth: 820 })
        }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
      }.layoutWeight(1).onRefreshing(() => this.load(true))
    }.width('100%').height('100%')
  }
}

@Component
export struct JobPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @Prop @Watch('wake') active: boolean
  @Prop @Watch('wake') revision: number
  @StorageLink('foreground') @Watch('wake') foreground: boolean = true
  @State job: Job | null = null
  @State logs: AgentExecution[] = []
  @State error: string = ''
  @State logError: string = ''
  @State expanded: string = ''
  @State loading: boolean = true
  @State busy: boolean = false
  private version: number = 0
  private timer: number = 0

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { ++this.version; clearTimeout(this.timer) }

  private wake(): void {
    clearTimeout(this.timer)
    if (this.active && this.foreground && !this.busy) this.load()
  }

  private async load(): Promise<void> {
    clearTimeout(this.timer)
    const ticket = ++this.version
    const id = this.job?.id || this.frame.id
    this.error = ''
    try {
      const job = await getJob(id)
      if (this.version !== ticket) return
      this.job = job
      this.loading = false
      this.logError = ''
      const logs = await listJobExecutions(id).catch((e: Error) => {
        if (ticket === this.version) this.logError = message(e)
        return []
      })
      if (this.version !== ticket) return
      this.logs = logs
      if ((job.status === 'pending' || job.status === 'running') && this.active && this.foreground) {
        this.timer = setTimeout(() => this.load(), 5000)
      }
    } catch (e) { if (ticket === this.version) this.error = message(e as Error) }
    finally { if (ticket === this.version) this.loading = false }
  }

  private async act(retry: boolean): Promise<void> {
    if (this.busy || !this.job) return
    this.busy = true
    clearTimeout(this.timer)
    ++this.version
    try {
      this.job = retry ? await retryJob(this.job.id) : await cancelJob(this.job.id)
      this.app.refresh++
      this.app.notify(retry ? '已重新排队' : '已提交停止请求')
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false; this.wake() }
  }

  @Builder
  private details(data: Job) {
    Column({ space: 12 }) {
      Row() {
        Text(jobName(data.type)).fontColor(RED).fontSize(14)
        Blank()
        Text(statusName(data.status)).fontSize(14).fontWeight(FontWeight.Medium).fontColor(tint(data.status))
      }.width('100%')
      Text(data.summary || jobName(data.type)).fontSize(19).fontWeight(FontWeight.Medium).fontColor(INK)
      if (data.description) {
        Text(data.description).fontColor(BODY).fontSize(15).lineHeight(22).copyOption(CopyOptions.InApp)
      }
      Text('创建于 ' + dateText(data.createdAt) + '  ·  尝试 ' + data.attempts + ' 次').fontColor(MUTED).fontSize(13)
      if (data.modelNames?.length) {
        Text(data.modelNames.join(' · ')).fontColor(MUTED).fontSize(13)
      }
      if (data.lastError) {
        Text(data.lastError).fontSize(14).fontColor(RED).lineHeight(21).copyOption(CopyOptions.InApp)
      }
      if (cancelable(data)) {
        Action({ label: data.status === 'pending' ? '取消任务' : '停止任务', primary: false, busy: this.busy,
          action: () => this.app.ask('停止这个任务？', data.summary || jobName(data.type), '停止', () => this.act(false)) })
      } else if (retryable(data)) {
        Action({ label: '重新执行', busy: this.busy, action: () => this.app.ask('重新执行任务？',
          '模型调用可能产生额外用量。', '重试', () => this.act(true)) })
      }
    }.alignItems(HorizontalAlign.Start).padding(17).backgroundColor(SURFACE).borderRadius(17).width('100%')
    if (related(data, 'documentId')) {
      LineItem({ title: '打开关联文档', icon: $r('app.media.ic_book_open'),
        action: () => this.app.open('reader', related(data, 'documentId')) })
    }
    if (related(data, 'topicId')) {
      LineItem({ title: '查看主题', icon: $r('app.media.ic_tags'),
        action: () => this.app.open('topic', related(data, 'topicId')) })
    }
    if (related(data, 'conversationId')) {
      LineItem({ title: '返回对话', icon: $r('app.media.ic_message_circle'),
        action: () => this.app.open('chat', '', 'history:' + related(data, 'conversationId')) })
    }
  }

  @Builder
  private log(item: AgentExecution) {
    LineItem({ title: jobName(item.agentType) + '  ·  ' + dateText(item.startedAt),
      detail: item.error || item.resultSummary || '', value: item.steps.length + ' 步',
      tint: item.error ? RED : MUTED, action: () => { this.expanded = this.expanded === item.id ? '' : item.id } })
    if (this.expanded === item.id) {
      ForEach(item.steps, (step: AgentExecutionStep, i: number) => {
        Column({ space: 6 }) {
          Text((i + 1) + '  ·  ' + step.tool + '  ·  ' + step.duration_ms + ' ms').fontColor(RED).fontSize(13)
          if (step.input_summary) { Text(step.input_summary).fontColor(MUTED).fontSize(13).lineHeight(19) }
          if (step.output_summary) { Text(step.output_summary).fontColor(BODY).fontSize(14).lineHeight(21) }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12).backgroundColor(SURFACE)
      }, (step: AgentExecutionStep, i: number) => i + step.tool + step.duration_ms)
      if (item.turns?.length) {
        ForEach(item.turns, (turn: AgentExecutionTurn) => {
          LineItem({ title: turn.model + '  ·  第 ' + turn.index + ' 轮', arrow: false,
            detail: turn.error || '输入 ' + turn.prompt_tokens + '  ·  输出 ' + turn.completion_tokens +
              '  ·  ' + turn.stop_reason })
        }, (turn: AgentExecutionTurn) => turn.phase + turn.index + turn.stop_reason + turn.completion_tokens)
      }
    }
  }

  build() {
    Column() {
      TopBar({ title: '任务详情', rightIcon: $r('app.media.ic_refresh_cw'), rightLabel: '刷新', right: () => this.wake() })
      Scroll() {
        Column({ space: 12 }) {
          if (this.loading || this.error) {
            Hint({ loading: this.loading, error: this.error, retry: () => this.load() })
          } else if (this.job) {
            this.details(this.job)
            Heading({ title: '执行记录', hint: String(this.logs.length) })
            if (this.logError || !this.logs.length) {
              Hint({ icon: $r('app.media.ic_history'), error: this.logError, retry: () => this.load(), text: '暂无执行记录' })
            }
            ForEach(this.logs, (log: AgentExecution) => {
              this.log(log)
            }, (log: AgentExecution) => log.id + log.status + log.steps.length + log.turns?.length)
          }
        }.width('100%').padding(18).constraintSize({ maxWidth: 780 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
