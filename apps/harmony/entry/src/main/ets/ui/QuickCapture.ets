import { Ui } from '../core/Layout'
import { Space, message } from '../core/Space'
import { capture, isQuestion } from '../core/Feed'
import { ACCENT, BODY, Glyph, INK, LINE, MUTED, ON_FILL, RED, SUBTLE, SURFACE, TopicStrip } from './Elements'

// Today and Documents share one scratch note. Preserve an explicit capture
// mode and the topic, including when the component is recreated on a tab switch.
@Component
export struct QuickCapture {
  @Consume app: Space
  @State choosing: boolean = false
  @State composing: boolean = false
  submitted: () => void = () => {}
  private closed: boolean = false

  aboutToDisappear(): void {
    this.closed = true
    this.app.flushCapture()
  }

  private async send(): Promise<void> {
    if (this.app.sending || !this.app.captureReady || !this.app.draft.trim()) return
    const app = this.app
    const book = app.book
    const owner = app.user?.id
    const text = app.draft
    const topic = app.topic
    const mode = app.captureMode
    const question = isQuestion(text, mode)
    this.getUIContext().getFocusController().clearFocus()
    app.sending = true
    try {
      const requestId = await app.prepareCapture()
      if (app.book !== book || app.user?.id !== owner) return
      await capture(text, topic, mode, requestId)
      if (app.book !== book || app.user?.id !== owner) return
      if (app.draft === text && app.topic === topic && app.captureMode === mode) {
        app.editCapture('', 0, app.topic)
        app.flushCapture()
      }
      if (!this.closed) {
        this.choosing = false
        this.submitted()
      }
      app.refresh++
      app.notify(question ? '已提交问题，正在回答' : '已保存到文档，正在消化')
    } catch (e) {
      if (app.book === book && app.user?.id === owner) app.notify(message(e as Error))
    } finally {
      if (app.book === book && app.user?.id === owner) app.sending = false
    }
  }

  build() {
    Column({ space: Ui.small }) {
      TextArea({ text: this.app.draft, placeholder: this.app.captureMode === 1 ? '记下刚学到的…' : this.app.captureMode === 2 ? '想问什么？' : '记下刚学到的，或问个问题…' })
        .onChange((v: string) => { this.app.editCapture(v, this.app.captureMode, this.app.topic) }).fontSize(Ui.item).lineHeight(22)
        .fontColor(INK).placeholderColor(MUTED).maxLength(100000).padding(1)
        .onFocus(() => { this.composing = true }).onBlur(() => { this.composing = false })
        .height(this.composing || this.app.draft.length > 38 ? 100 : this.app.wide ? 76 : 48).backgroundColor(Color.Transparent).id('capture')
      if (this.choosing) {
        TopicStrip({ selected: this.app.topic, first: '不指定主题',
          change: (value: string) => { this.app.pickTopic(value); this.choosing = false } })
        Row() {
          Text('新建主题').fontSize(Ui.label).fontColor(RED).height(Ui.compactTouch).onClick(() => this.app.open('topicEdit', '', 'capture'))
          Blank()
          Text('收起').fontSize(Ui.label).fontColor(MUTED).height(Ui.compactTouch).onClick(() => { this.choosing = false })
        }.width('100%')
      }
      Row({ space: Ui.small }) {
        Row({ space: 5 }) {
          Glyph($r('app.media.ic_tags'), 15, this.app.topic ? RED : MUTED)
          Text(this.app.topics.find(t => t.id === this.app.topic)?.title || '主题')
            .fontSize(Ui.label).fontColor(this.app.topic ? RED : BODY).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        }.height(Ui.compactTouch).layoutWeight(1).accessibilityGroup(true).focusable(true).onClick(() => { this.choosing = !this.choosing })
        Button({ type: ButtonType.Normal }) {
          Row({ space: 2 }) {
            Text(this.app.captureMode === 0 ? '自动' : this.app.captureMode === 1 ? '笔记' : '提问')
              .fontSize(Ui.label).fontColor(BODY)
            Glyph($r('app.media.ic_chevron_down'), 13, MUTED)
          }
        }.height(Ui.compactTouch).padding({ left: 6, right: 6 }).backgroundColor(Color.Transparent)
          .bindMenu([{ value: '自动识别问号', action: () => { this.app.editCapture(this.app.draft, 0, this.app.topic) } },
            { value: '保存为笔记', action: () => { this.app.editCapture(this.app.draft, 1, this.app.topic) } }, { value: '作为问题', action: () => { this.app.editCapture(this.app.draft, 2, this.app.topic) } }])
        Button({ type: ButtonType.Normal }) {
          Row({ space: 3 }) {
            Text(this.app.sending ? '提交中' : isQuestion(this.app.draft, this.app.captureMode) ? '提问' : '记下')
              .fontColor(this.app.draft.trim() ? ON_FILL : MUTED).fontSize(Ui.label).fontWeight(FontWeight.Medium)
            Glyph($r('app.media.ic_arrow_up'), 14, this.app.draft.trim() ? ON_FILL : MUTED)
          }.height(30).padding({ left: 11, right: 9 }).borderRadius(Ui.controlRadius)
          .backgroundColor(this.app.draft.trim() ? ACCENT : SUBTLE)
        }.height(Ui.compactTouch).padding(0).backgroundColor(Color.Transparent)
        .enabled(!this.app.sending && !!this.app.draft.trim()).onClick(() => { this.send() }).id('send-note')
      }.width('100%')
    }.width('100%').backgroundColor(SURFACE).borderRadius(Ui.radius)
    .padding({ left: Ui.inset, right: Ui.inset, top: Ui.inset, bottom: Ui.small })
    .border({ color: LINE, width: Ui.hairline })
    .enabled(this.app.captureReady && !this.app.sending)
  }
}
