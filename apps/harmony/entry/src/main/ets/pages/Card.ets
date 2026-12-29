import { Frame, Space, message } from '../core/Space'
import { cardLabel, changeQuestion, questions, writeCard } from '../core/Card'
import { acceptCard, archiveCard, deleteCardLink, getCard, getCardImage, getCardLinks, rejectCard,
  resumeCard, suspendCard } from '../generated/api'
import { CardDetail, CardLinkWithCard, CardQuestionInput } from '../generated/models'
import { stripCloze } from '../generated/cloze'
import { Action, BODY, dateText, Field, Heading, Hint, IconButton, INK, LineItem, MUTED, Pill, RED,
  Segments, SURFACE, TopBar, WASH } from '../ui/Elements'

const TYPES: string[] = ['cloze', 'compare', 'judge']

@Component
export struct CardPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @State card: CardDetail | null = null
  @State picture: string = ''
  @State links: CardLinkWithCard[] = []
  @State linkError: string = ''
  @State error: string = ''
  @State busy: boolean = false
  @State loading: boolean = true
  @State editing: boolean = false
  @State concept: string = ''
  @State example: string = ''
  @State confusion: string = ''
  @State labels: string = ''
  @State reason: string = ''
  @State rejection: boolean = false
  @State items: CardQuestionInput[] = []
  @State question: string = ''
  @State answer: string = ''
  @State index: number = -1
  @State kind: number = 0
  private scroll: Scroller = new Scroller()
  private version: number = 0

  aboutToAppear(): void {
    this.load()
    this.app.guard(this.frame.key, () => {
      if (this.busy) return
      if (this.index !== -1) this.index = -1
      else if (this.editing) this.app.ask('放弃卡片修改？', '未保存的修改将丢失。', '放弃', () => this.resetFields())
      else if (this.rejection) this.rejection = false
      else this.app.finish(this.frame.key)
    })
  }

  aboutToDisappear(): void { this.version++; this.app.guard(this.frame.key) }

  private async load(): Promise<void> {
    this.error = ''
    this.loading = !this.card
    const ticket = ++this.version
    try {
      const card = await getCard(this.frame.id)
      if (ticket !== this.version) return
      this.card = card
      this.resetFields()
      this.linkError = ''
      getCardLinks(card.id).then(data => {
        if (ticket === this.version) this.links = data.outgoing.concat(data.incoming)
      }).catch((e: Error) => { if (ticket === this.version) this.linkError = message(e) })
      if (card.hasImage) {
        this.picture = (await getCardImage(card.id)).url
      }
    } catch (e) { this.error = message(e as Error) }
    finally { if (ticket === this.version) this.loading = false }
  }

  private resetFields(): void {
    if (!this.card) return
    this.editing = false
    this.rejection = false
    this.index = -1
    this.concept = this.card.concept
    this.example = this.card.example || ''
    this.confusion = this.card.confusionPoint || ''
    this.labels = this.card.tags.join('，')
    this.items = questions(this.card)
  }

  private async apply(action: string, link: string = ''): Promise<void> {
    if (!this.card || this.busy) return
    this.busy = true
    const id = this.card.id
    try {
      if (action === 'archive') {
        await archiveCard(id)
        this.app.finish(this.frame.key)
      } else if (action === 'save') {
        this.card = await writeCard(this.card, this.concept, this.example, this.confusion, this.labels, this.items)
        this.resetFields()
        this.app.notify('卡片已保存')
      } else if (action === 'accept') {
        this.card = await acceptCard(id)
        this.resetFields()
      } else if (action === 'reject') {
        await rejectCard(id, { reason: this.reason.trim() || undefined })
        this.app.finish(this.frame.key)
      } else if (action === 'unlink') {
        await deleteCardLink(link)
        this.links = this.links.filter(item => item.id !== link)
      } else {
        if (action === 'suspend') await suspendCard(id)
        else await resumeCard(id)
        await this.load()
      }
      this.app.refresh++
      this.app.sync()
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.busy = false }
  }

  private selectItem(i: number): void {
    this.question = this.items[i]?.question || ''
    this.answer = this.items[i]?.answer || ''
    this.kind = Math.max(0, TYPES.indexOf(this.items[i]?.type || 'cloze'))
    this.index = i
    this.scroll.scrollTo({ xOffset: 0, yOffset: 0 })
  }

  private updateItem(): void {
    try {
      this.items = changeQuestion(this.items, this.index, TYPES[this.kind], this.question, this.answer)
      this.index = -1
    } catch (e) { this.app.notify(message(e as Error)) }
  }

  @Builder
  private questionEditor() {
    Heading({ title: '问题 ' + (this.index + 1), link: '取消', action: () => { this.index = -1 } })
    Segments({ labels: ['填空', '比较', '判断'], index: this.kind, change: (i: number) => { this.kind = i } })
    Field({ label: '问题', hint: '问题内容', value: $question, multiline: true, max: 2000 })
    Field({ label: '答案', hint: '用自己的话作答', value: $answer, multiline: true })
    Action({ label: '应用到草稿', disabled: !this.question.trim() || !this.answer.trim(), action: () => this.updateItem() })
    if (this.index < this.items.length) {
      Action({ label: '从草稿中移除问题', primary: false, action: () => {
        this.items = this.items.filter((item, index) => index !== this.index)
        this.index = -1
      } })
    }
  }

  @Builder
  private detailBlock(title: string, value: string) {
    if (value) {
      Column({ space: 7 }) {
        Text(title).fontSize(13).fontColor(MUTED)
        Text(value).fontSize(16).lineHeight(25).fontColor(BODY).copyOption(CopyOptions.InApp)
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private content(doc: CardDetail) {
    if (this.editing) {
      Field({ label: '概念', value: $concept, max: 2000, multiline: true })
      Field({ label: '例子', value: $example, multiline: true })
      Field({ label: '易混点', value: $confusion, multiline: true })
      Field({ label: '标签', value: $labels, hint: '使用逗号分隔' })
    } else {
      Column({ space: 16 }) {
        Text(doc.concept).fontColor(INK).fontWeight(FontWeight.Medium).fontSize(21).lineHeight(31)
          .copyOption(CopyOptions.InApp)
        if (this.picture) { Image(this.picture).width('100%').height(190).objectFit(ImageFit.Contain) }
        this.detailBlock('例子', doc.example)
        this.detailBlock('易混点', doc.confusionPoint)
        if (doc.tags.length) { Text(doc.tags.join('  ·  ')).fontSize(13).fontColor(RED) }
      }.width('100%').alignItems(HorizontalAlign.Start).backgroundColor(SURFACE).padding(18).borderRadius(18)
      if (doc.documentId) {
        LineItem({ title: doc.documentTitle || '查看原文', detail: doc.anchorText || '', icon: $r('app.media.ic_book_open'),
          action: () => this.app.open('reader', doc.documentId!, doc.id) })
      }
      if (doc.acceptance === 'proposed') {
        if (this.rejection) {
          Field({ value: $reason, label: '跳过理由（选填）', max: 500, multiline: true })
          Action({ label: '确认跳过', primary: false, busy: this.busy, action: () => this.apply('reject') })
        } else {
          Action({ label: '确认并加入复习', busy: this.busy, action: () => this.apply('accept') })
          Action({ label: '跳过', primary: false, action: () => { this.rejection = true } })
        }
      } else if (doc.review) {
        LineItem({ title: doc.review.suspendedAt ? '已暂停复习' : '下次复习  ' + dateText(doc.review.dueAt),
          detail: '当前间隔 ' + doc.review.intervalDays + ' 天', value: doc.review.suspendedAt ? '继续复习' : '暂停复习',
          arrow: false, icon: $r('app.media.ic_calendar_days'),
          action: () => this.apply(doc.review?.suspendedAt ? 'resume' : 'suspend') })
      }
    }
    if (this.items.length || this.editing) {
      Heading({ title: '复习题', hint: String(this.items.length), link: this.editing && this.items.length < 50 ? '添加问题' : '',
        action: () => this.selectItem(this.items.length) })
      ForEach(this.items, (item: CardQuestionInput, i: number) => {
        Column({ space: 10 }) {
          Row() {
            Text((i + 1) + '  ·  ' + cardLabel(item.type)).fontColor(RED).fontSize(12)
            Blank()
            if (this.editing) {
              Pill({ label: '编辑', action: () => this.selectItem(i) })
            }
          }.width('100%')
          Text(stripCloze(item.question)).fontSize(16).lineHeight(25).fontColor(INK)
          Text(item.answer).fontSize(15).lineHeight(23).fontColor(BODY)
        }.padding(16).borderRadius(16).backgroundColor(SURFACE).width('100%').alignItems(HorizontalAlign.Start)
      }, (item: CardQuestionInput, i: number) => i + item.question + item.answer + item.type)
    }
    if (this.editing) {
      Action({ label: '保存卡片', disabled: !this.concept.trim(), busy: this.busy, action: () => this.apply('save') })
    } else {
      if (this.links.length || this.linkError) {
        Heading({ title: '关联卡片', hint: String(this.links.length) })
        if (this.linkError) { Hint({ error: this.linkError, retry: () => this.load() }) }
        ForEach(this.links, (link: CardLinkWithCard) => {
          Row({ space: 6 }) {
            Column() {
              LineItem({ title: link.card.concept, detail: link.reason || '', value: cardLabel(link.type),
                action: () => this.app.open('card', link.card.id) })
            }.layoutWeight(1)
            IconButton({ label: '解除关联', icon: $r('app.media.ic_unlink'), iconSize: 17,
              action: () => this.app.ask('解除卡片关联？', '两张卡片的内容都会保留。', '解除', () => this.apply('unlink', link.id)) })
          }.width('100%')
        }, (link: CardLinkWithCard) => link.id)
      }
      LineItem({ title: '移至回收站', icon: $r('app.media.ic_trash2'), action: () => {
        this.app.ask('移至回收站？', '移入后暂停复习，可在「我的」中恢复。', '移至回收站', () => this.apply('archive'))
      } })
    }
  }

  build() {
    Column() {
      if (this.editing) {
        TopBar({ title: this.index >= 0 ? '编辑问题' : '编辑卡片', rightIcon: $r('app.media.ic_check'), rightLabel: '保存',
          right: () => { if (this.index >= 0) this.updateItem(); else this.apply('save') } })
      } else {
        TopBar({ title: '卡片', rightIcon: $r('app.media.ic_pencil'), rightLabel: '编辑',
          right: () => { if (this.card) this.editing = true } })
      }
      Scroll(this.scroll) {
        Column({ space: 14 }) {
          if (this.error || this.loading) { Hint({ error: this.error, loading: this.loading, retry: () => this.load() }) }
          if (this.index >= 0) { this.questionEditor() }
          else if (this.card) { this.content(this.card) }
        }.padding(18).width('100%').constraintSize({ maxWidth: 720 }).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
