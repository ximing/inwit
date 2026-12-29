import { acceptAnnotationResurface, dismissAnnotationResurface, acceptTopicSuggestion, dismissTopicSuggestion } from '../generated/api'
import { DocumentListItem, Job } from '../generated/models'
import { Space, message } from '../core/Space'
import { capture, HomeData, homeBusy, isQuestion, jobName, loadHome, statusName, todayText } from '../core/Feed'
import { ACCENT, BODY, DocumentRow, Glyph, GOLD, GREEN, Heading, Hint, IconButton, INK, LINE,
  LineItem, MUTED, Pill, RED, SUBTLE, SURFACE, TopicStrip, WASH } from '../ui/Elements'

@Component
export struct Today {
  @Consume app: Space
  @Prop @Watch('wake') active: boolean = true
  @Prop @Watch('wake') revision: number = 0
  @StorageLink('foreground') @Watch('wake') awake: boolean = true
  @State data: HomeData | null = null
  @State loading: boolean = true
  @State refreshing: boolean = false
  @State sending: boolean = false
  @State working: boolean = false
  @State error: string = ''
  @State choosing: boolean = false
  @State mode: number = 0
  @State dateLabel: string = todayText(new Date())
  private timer: number = -1
  private serial: number = 0

  aboutToAppear(): void { this.wake() }
  aboutToDisappear(): void { this.stop() }

  private stop(): void {
    this.serial++
    clearTimeout(this.timer)
  }

  private wake(): void {
    this.stop()
    if (this.active && this.awake) {
      this.dateLabel = todayText(new Date())
      this.reload()
    }
  }

  private async reload(activityOnly: boolean = false): Promise<void> {
    this.stop()
    if (!this.active || !this.awake) return
    const ticket = this.serial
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

  private async send(): Promise<void> {
    if (this.sending || !this.app.draft.trim()) return
    const submitted = this.app.draft
    const question = isQuestion(submitted, this.mode)
    this.sending = true
    try {
      await capture(submitted, this.app.topic, this.mode)
      if (this.app.draft === submitted) this.app.draft = ''
      this.mode = 0
      this.choosing = false
      this.getUIContext().getFocusController().clearFocus()
      this.app.notify(question ? '已提交问题，正在回答' : '已保存到文档，正在消化')
      if (this.active) this.reload()
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally {
      this.sending = false
    }
  }

  private async decide(topic: boolean, accept: boolean): Promise<void> {
    if (!this.data || this.working) return
    this.working = true
    try {
      if (topic && this.data.suggestion) {
        if (accept) {
          const result = await acceptTopicSuggestion(this.data.suggestion.key)
          this.app.topic = result.topic.id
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
  private masthead() {
    Row({ space: 4 }) {
      Column({ space: 4 }) {
        Text(this.dateLabel).fontSize(13).fontColor(MUTED)
        Text('今日').fontSize(31).fontWeight(FontWeight.Bold).fontColor(INK)
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      IconButton({ icon: $r('app.media.ic_search'), label: '搜索', action: () => this.app.open('search') })
      IconButton({ icon: $r('app.media.ic_message_circle'), label: '学习对话', fill: SURFACE, color: RED,
        action: () => this.app.open('chat') })
    }.width('100%').margin({ bottom: 20 })
  }

  @Builder
  private compose() {
    Column({ space: 9 }) {
      TextArea({ text: this.app.draft, placeholder: '记下刚学到的，或问个问题…' })
        .onChange((v: string) => { this.app.draft = v }).fontSize(17).lineHeight(26)
        .fontColor(INK).placeholderColor(MUTED).maxLength(100000).padding(1)
        .height(this.app.wide ? 136 : 94).backgroundColor(Color.Transparent).id('capture')
      if (this.choosing) {
        TopicStrip({ selected: this.app.topic, first: '不指定主题',
          change: (value: string) => { this.app.topic = value; this.choosing = false } })
        Row() {
          Text('新建主题').fontSize(14).fontColor(RED).height(34).onClick(() => this.app.open('topicEdit', '', 'capture'))
          Blank()
          Text('收起').fontSize(14).fontColor(MUTED).height(34).onClick(() => { this.choosing = false })
        }.width('100%')
      }
      Row({ space: 8 }) {
        Row({ space: 5 }) {
          Glyph($r('app.media.ic_tags'), 17, this.app.topic ? RED : MUTED)
          Text(this.app.topics.find(t => t.id === this.app.topic)?.title || '主题')
            .fontSize(14).fontColor(this.app.topic ? RED : BODY).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        }.height(40).layoutWeight(1).onClick(() => { this.choosing = !this.choosing })
        Button(this.mode === 0 ? '自动' : this.mode === 1 ? '笔记' : '提问')
          .backgroundColor(Color.Transparent).fontSize(14).fontColor(BODY).padding(4)
          .bindMenu([{ value: '自动识别问号', action: () => { this.mode = 0 } },
            { value: '保存为笔记', action: () => { this.mode = 1 } }, { value: '作为问题', action: () => { this.mode = 2 } }])
        Button({ type: ButtonType.Capsule }) {
          Row({ space: 6 }) {
            Text(this.sending ? '提交中' : isQuestion(this.app.draft, this.mode) ? '提问' : '记下')
              .fontColor(Color.White).fontSize(14).fontWeight(FontWeight.Medium)
            Glyph($r('app.media.ic_arrow_up'), 16, Color.White)
          }
        }.height(39).padding({ left: 15, right: 14 }).backgroundColor(ACCENT)
        .enabled(!this.sending && !!this.app.draft.trim()).onClick(() => { this.send() }).id('send-note')
      }.width('100%')
    }.width('100%').backgroundColor(SURFACE).borderRadius(20).padding(16)
    .border({ color: LINE, width: 0.75 }).shadow({ radius: 12, offsetY: 4, color: '#083C301E' })
    Row({ space: 10 }) {
      Pill({ label: '导入', icon: $r('app.media.ic_file_up'), action: () => this.app.open('import', '', this.app.topic) })
      Pill({ label: '拍照', icon: $r('app.media.ic_camera'), action: () => this.app.open('import', 'camera', this.app.topic) })
      Pill({ label: '写文档', icon: $r('app.media.ic_pen_line'), action: () => this.app.open('reader', 'new', this.app.topic) })
    }.width('100%').margin({ top: 13, bottom: 22 })
  }

  @Builder
  private review() {
    Row({ space: 15 }) {
      Stack() {
        Progress({ value: this.data?.today?.reviewedToday ?? 0, total: Math.max(1, this.data?.today?.total ?? 1),
          type: ProgressType.Ring }).height(58).width(58).color(ACCENT).backgroundColor($r('app.color.accent_line'))
          .style({ strokeWidth: 4 })
        if (this.app.due || !this.data?.today) {
          Text(this.data?.today ? String(this.app.due) : '—').fontWeight(FontWeight.Bold).fontColor(RED).fontSize(22)
        } else {
          Glyph($r('app.media.ic_check'), 24, RED)
        }
      }
      Column({ space: 5 }) {
        Text(!this.data?.today ? '今日复习' : this.app.due ? '还有 ' + this.app.due + ' 张待复习' : '今日复习已完成')
          .fontColor(INK).fontSize(17).fontWeight(FontWeight.Bold)
        Text(this.data?.stats ? '连续 ' + this.data!.stats!.streak.current + ' 天  ·  共 ' + this.data!.stats!.totalCards + ' 张卡片' :
          '查看复习计划').fontColor(BODY).fontSize(13)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Glyph($r('app.media.ic_arrow_right'), 22, RED)
    }.borderRadius(18).backgroundColor(WASH).width('100%').padding(16)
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
      action: () => this.app.switchTab(1) })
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
      }.width('100%').margin({ top: 22 })
    }
  }

  build() {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll() {
        Column() {
          this.masthead()
          Flex({ direction: this.app.wide ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
            Column() {
              this.compose()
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
              .padding({ left: this.app.wide ? 30 : 0, top: this.app.wide ? 0 : 22 })
          }.width('100%')
        }.padding({ left: 20, right: 20, top: 18, bottom: 30 }).width('100%')
      }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.height('100%').width('100%').onRefreshing(() => { this.reload(); this.app.sync() })
  }
}
