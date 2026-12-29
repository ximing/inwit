import { util } from '@kit.ArkTS'
import { Space, message } from '../core/Space'
import { ApiError } from '../core/Client'
import { Attempt, attempt, sendAttempt } from '../core/Review'
import { archiveCard, getCardImage, getReviewSettings, getReviewStats, getReviewToday, suspendCard } from '../generated/api'
import { SessionState, applyFlip, applyGradeSuccess, applyRemoveCurrent, applyToday, cardOrdinal,
  completeTitle, dueCountOf, emptySession, progressPct, sessionAnswer,
  sessionCrumb, sessionQuestion } from '../generated/review-session'
import { Action, ACCENT, BODY, GOLD, Glyph, GREEN, Hint, IconButton, INK, LINE, MUTED, Pill, RED,
  SURFACE, WASH } from '../ui/Elements'

@Component
export struct Session {
  @Consume app: Space
  @State state: SessionState = emptySession()
  @State busy: boolean = false
  @State loading: boolean = true
  @State error: string = ''
  @State pending: Attempt | null = null
  @State upcoming: number = -1
  @State more: number = 0
  @State fuzzy: number = 1.2
  @State picture: string = ''
  private retried: string = ''
  private scroll: Scroller = new Scroller()

  private frameKey: number = 0
  private closed: boolean = false

  aboutToAppear(): void {
    this.frameKey = this.app.top
    this.app.guard(this.frameKey, () => {
      if (this.busy) {
        this.app.notify('正在保存复习结果，请稍候')
      } else if (this.pending) {
        this.app.ask('评分还未确认，结束复习？', '留在本页可以重试同一次评分。若现在退出，下次进入会重新核对队列。',
          '结束复习', () => this.app.finish(this.frameKey))
      } else this.app.finish(this.frameKey)
    })
    this.reload()
  }

  aboutToDisappear(): void {
    this.closed = true
    this.app.guard(this.frameKey)
  }

  private async reload(): Promise<void> {
    this.loading = true
    this.error = ''
    this.pending = null
    try {
      const today = await getReviewToday()
      if (this.closed) return
      this.state = applyToday(today)
      this.more = today.truncated
      this.advance()
      getReviewSettings().then(data => { this.fuzzy = data.fuzzyScale }).catch(() => {})
    } catch (e) {
      this.error = message(e as Error)
    } finally {
      this.loading = false
    }
  }

  private advance(): void {
    if (this.closed) return
    this.app.due = dueCountOf(this.state)
    this.picture = ''
    this.retried = ''
    if (this.state.items[0]?.card.hasImage) this.loadImage()
    if (!this.state.items[0]) getReviewStats().then(data => { this.upcoming = data.forecast[1]?.count ?? 0 }).catch(() => {})
    if (!this.loading && this.state.items[0]) this.scroll.scrollTo({ xOffset: 0, yOffset: 0 })
  }

  private async loadImage(retry: boolean = false): Promise<void> {
    const id = this.state.items[0]?.card.id
    if (!id || (retry && this.retried === id)) return
    if (retry) this.retried = id
    try {
      const image = await getCardImage(id)
      if (!this.closed && this.state.items[0]?.card.id === id) this.picture = image.url
    } catch {
      if (!this.closed && this.state.items[0]?.card.id === id) this.app.notify('卡片图片暂时无法加载')
    }
  }

  private flip(): void {
    if (this.busy || this.pending) return
    this.state = applyFlip(this.state)
    this.scroll.scrollTo({ xOffset: 0, yOffset: 0 })
  }

  private async grade(value: string): Promise<void> {
    const item = this.state.items[0]
    if (!item || this.busy || !this.state.flipped) return
    this.busy = true
    this.error = ''
    try {
      this.pending = attempt(item, value, util.generateRandomUUID(), this.pending)
      await sendAttempt(this.pending)
      this.pending = null
      this.state = applyGradeSuccess(this.state)
      this.advance()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REVIEW_CONTENT_CHANGED') {
        this.app.notify('题目已更新，已刷新队列')
        await this.reload()
      } else {
        this.error = message(e as Error)
      }
    } finally {
      this.busy = false
    }
  }

  private remove(archive: boolean): void {
    const id = this.state.items[0]?.card.id
    if (!id || this.busy || this.pending) return
    this.app.ask(archive ? '移到回收站？' : '标为已熟悉？',
      archive ? '可从「我的」恢复这张卡片。' : '这张卡将暂停复习，可在卡片详情恢复。',
      archive ? '移入' : '已熟悉', () => { this.performRemove(id, archive) })
  }

  private async performRemove(id: string, archive: boolean): Promise<void> {
    if (this.busy || this.state.items[0]?.card.id !== id) return
    this.busy = true
    try {
      if (archive) await archiveCard(id)
      else await suspendCard(id)
      this.state = applyRemoveCurrent(this.state)
      this.advance()
    } catch (e) {
      this.app.notify(message(e as Error))
    } finally {
      this.busy = false
    }
  }

  @Builder
  private gradeButton(label: string, hint: string, value: string, color: Resource, bg: Resource) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 5 }) {
        Text(label).fontSize(16).fontWeight(FontWeight.Medium).fontColor(color)
        Text(hint).fontSize(12).fontColor(BODY)
      }
    }.height(68).layoutWeight(1).borderRadius(15).backgroundColor(bg).onClick(() => { this.grade(value) }).id(value)
  }

  @Builder
  private card() {
    Row() {
      Text(sessionCrumb(this.state.items[0]) || this.state.items[0]?.knowledgeTarget?.label || '今日复习')
        .layoutWeight(1).fontColor(BODY).fontSize(14).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.state.items[0]?.card.documentId) {
        Pill({ label: '原文', icon: $r('app.media.ic_book_open'),
          action: () => this.app.open('reader', this.state.items[0]!.card.documentId!, this.state.items[0]!.card.id) })
      }
    }.height(58).width('100%')
    Column({ space: 18 }) {
      Row() {
        Text(this.state.flipped ? '答案' : '问题').fontColor(RED).fontSize(14).fontWeight(FontWeight.Medium)
        Blank()
        Glyph(this.state.flipped ? $r('app.media.ic_book_open') : $r('app.media.ic_layers'), 21, ACCENT)
      }.width('100%')
      Scroll(this.scroll) {
        Column({ space: 16 }) {
          if (this.picture) {
            Image(this.picture).objectFit(ImageFit.Contain).width('100%').constraintSize({ maxHeight: 196 })
              .onError(() => { this.loadImage(true) })
          }
          if (this.state.flipped) {
            Text(sessionQuestion(this.state.items[0])).fontSize(15).fontColor(MUTED).lineHeight(23)
            Divider().color(LINE)
            Text(sessionAnswer(this.state.items[0])).fontSize(19).lineHeight(31).fontColor(INK).copyOption(CopyOptions.LocalDevice)
          } else {
            Text(sessionQuestion(this.state.items[0])).fontSize(23).lineHeight(36).fontColor(INK).fontWeight(FontWeight.Medium)
          }
        }.alignItems(HorizontalAlign.Start).width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.Center)
      Text(this.state.flipped ? '点击卡片返回问题' : '想好后，点击卡片翻面').fontColor(MUTED).fontSize(13)
    }.borderRadius(24).border({ width: 0.8, color: LINE }).width('100%')
    .padding(22).backgroundColor(SURFACE).layoutWeight(1)
    .onClick(() => this.flip()).id('review-card')
    if (this.error && this.pending) {
      Column({ space: 9 }) {
        Text(this.error).fontColor(RED).fontSize(14)
        Action({ label: '重试本次评分', busy: this.busy, action: () => { this.grade(this.pending!.feedback) } })
        Pill({ label: '重新读取队列', action: () => { if (!this.busy) this.reload() } })
      }.width('100%').margin({ top: 12 })
    } else if (this.state.flipped) {
      Row({ space: 9 }) {
        this.gradeButton('忘了', '明天再见', 'forgot', RED, WASH)
        this.gradeButton('模糊', '间隔 ×' + this.fuzzy.toFixed(1), 'fuzzy', GOLD, $r('app.color.gold_soft'))
        this.gradeButton('想起来了', '间隔 ×' + (this.state.items[0]?.reviewState?.ease ?? 2.5).toFixed(1),
          'remembered', GREEN, $r('app.color.green_soft'))
      }.width('100%').margin({ top: 18 }).enabled(!this.busy).opacity(this.busy ? 0.6 : 1)
    } else {
      Column() {
        Action({ label: '查看答案', icon: $r('app.media.ic_eye'), action: () => this.flip() })
      }.padding({ top: 20, bottom: 11 })
    }
  }

  build() {
    Column() {
      Row() {
        IconButton({ icon: $r('app.media.ic_x'), label: '结束复习', action: () => { this.app.back() } })
        Blank()
        Text(this.state.items[0] ? cardOrdinal(this.state) + '  /  ' + this.state.total : '今日复习')
          .fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
        Blank()
        Button({ type: ButtonType.Circle }) {
          Glyph($r('app.media.ic_ellipsis'), 22, BODY)
        }.width(42).height(42).backgroundColor(Color.Transparent).accessibilityText('卡片操作')
        .visibility(this.state.items[0] ? Visibility.Visible : Visibility.Hidden)
        .enabled(!this.busy && !this.pending).bindMenu([
          { value: '已熟悉，不复习', action: () => this.remove(false) },
          { value: '移到回收站', action: () => this.remove(true) }
        ])
      }.width('100%').height(56)
      Progress({ value: progressPct(this.state), total: 100, type: ProgressType.Linear })
        .width('100%').color(ACCENT).backgroundColor(LINE).style({ strokeWidth: 4 })
      if (this.loading || (this.error && !this.state.items[0])) {
        Hint({ loading: this.loading, error: this.error, retry: () => { this.reload() } })
      } else if (this.state.items[0]) {
        this.card()
      } else {
        Column({ space: 14 }) {
          Glyph($r('app.media.ic_check_circle2'), 62, GREEN)
          Text(this.more ? '这一组复习完成' : completeTitle(this.state.reviewedToday))
            .fontColor(INK).fontSize(24).fontWeight(FontWeight.Bold)
          Text('今天已复习 ' + this.state.reviewedToday + ' 张' + (this.upcoming >= 0 ? '  ·  明天到期 ' + this.upcoming + ' 张' : ''))
            .fontColor(BODY).fontSize(14)
          Action({ label: this.more ? '继续复习' : '完成',
            action: () => { if (this.more) this.reload(); else this.app.back() } })
        }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
      }
    }.width('100%').height('100%').padding({ left: 18, right: 18, top: 5, bottom: 24 })
    .constraintSize({ maxWidth: 680 })
  }
}
