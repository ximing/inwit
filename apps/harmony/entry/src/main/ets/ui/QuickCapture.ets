import { Space, message } from '../core/Space'
import { capture, isQuestion } from '../core/Feed'
import { ACCENT, BODY, Glyph, INK, LINE, MUTED, RED, SURFACE, TopicStrip } from './Elements'

// Today and Documents share one scratch note. Preserve an explicit capture
// mode and the topic, including when the component is recreated on a tab switch.
@Component
export struct QuickCapture {
  @Consume app: Space
  @State choosing: boolean = false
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
    app.flushCapture()
    try {
      await capture(text, topic, mode)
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
    Column({ space: 9 }) {
      TextArea({ text: this.app.draft, placeholder: '记下刚学到的，或问个问题…' })
        .onChange((v: string) => { this.app.editCapture(v, this.app.captureMode, this.app.topic) }).fontSize(17).lineHeight(26)
        .fontColor(INK).placeholderColor(MUTED).maxLength(100000).padding(1)
        .height(this.app.wide ? 136 : 94).backgroundColor(Color.Transparent).id('capture')
      if (this.choosing) {
        TopicStrip({ selected: this.app.topic, first: '不指定主题',
          change: (value: string) => { this.app.pickTopic(value); this.choosing = false } })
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
        Button(this.app.captureMode === 0 ? '自动' : this.app.captureMode === 1 ? '笔记' : '提问')
          .backgroundColor(Color.Transparent).fontSize(14).fontColor(BODY).padding(4)
          .bindMenu([{ value: '自动识别问号', action: () => { this.app.editCapture(this.app.draft, 0, this.app.topic) } },
            { value: '保存为笔记', action: () => { this.app.editCapture(this.app.draft, 1, this.app.topic) } }, { value: '作为问题', action: () => { this.app.editCapture(this.app.draft, 2, this.app.topic) } }])
        Button({ type: ButtonType.Capsule }) {
          Row({ space: 6 }) {
            Text(this.app.sending ? '提交中' : isQuestion(this.app.draft, this.app.captureMode) ? '提问' : '记下')
              .fontColor(Color.White).fontSize(14).fontWeight(FontWeight.Medium)
            Glyph($r('app.media.ic_arrow_up'), 16, Color.White)
          }
        }.height(39).padding({ left: 15, right: 14 }).backgroundColor(ACCENT)
        .enabled(!this.app.sending && !!this.app.draft.trim()).onClick(() => { this.send() }).id('send-note')
      }.width('100%')
    }.width('100%').backgroundColor(SURFACE).borderRadius(20).padding(16)
    .border({ color: LINE, width: 0.75 }).shadow({ radius: 12, offsetY: 4, color: '#083C301E' })
    .enabled(this.app.captureReady && !this.app.sending)
  }
}
