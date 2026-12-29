import { Space, message } from '../core/Space'
import { sessionFence } from '../core/Client'
import { cardInput, noteInput, Passage } from '../core/Engine'
import { uploadExcerpt } from '../core/Media'
import { createAnnotation, createCard, updateAnnotation } from '../generated/api'
import { Action, BODY, Field, Heading, IconButton, INK, LINE, MUTED, RED, SURFACE, WASH } from './Elements'

class Tool {
  tag: string
  label: string
  icon: Resource

  constructor(tag: string, label: string, icon: Resource) {
    this.tag = tag
    this.label = label
    this.icon = icon
  }
}

const TOOLS: Tool[] = [
  new Tool('undo', '撤销', $r('app.media.ic_undo2')),
  new Tool('redo', '重做', $r('app.media.ic_redo2')),
  new Tool('bold', '加粗', $r('app.media.ic_bold')),
  new Tool('italic', '斜体', $r('app.media.ic_italic')),
  new Tool('strike', '删除线', $r('app.media.ic_strikethrough')),
  new Tool('heading1', '一级标题', $r('app.media.ic_heading1')),
  new Tool('heading2', '二级标题', $r('app.media.ic_heading2')),
  new Tool('bulletList', '无序列表', $r('app.media.ic_list')),
  new Tool('orderedList', '有序列表', $r('app.media.ic_list_ordered')),
  new Tool('taskList', '任务列表', $r('app.media.ic_list_todo')),
  new Tool('blockquote', '引用', $r('app.media.ic_text_quote')),
  new Tool('image', '插入图片', $r('app.media.ic_image')),
  new Tool('link', '添加链接', $r('app.media.ic_link')),
  new Tool('unsetLink', '取消链接', $r('app.media.ic_unlink')),
  new Tool('table', '插入表格', $r('app.media.ic_table2')),
  new Tool('math', '数学公式', $r('app.media.ic_sigma')),
  new Tool('codeBlock', '代码块', $r('app.media.ic_code_xml')),
  new Tool('horizontalRule', '分隔线', $r('app.media.ic_minus')),
  new Tool('alignLeft', '左对齐', $r('app.media.ic_align_left')),
  new Tool('alignCenter', '居中', $r('app.media.ic_align_center')),
  new Tool('alignRight', '右对齐', $r('app.media.ic_align_right'))
]

@Component
export struct EditorTools {
  @Prop formats: string[] = []
  pick: (tag: string) => void = () => {}

  build() {
    Scroll() {
      Row({ space: 2 }) {
        ForEach(TOOLS, (item: Tool) => {
          IconButton({ label: item.label, icon: item.icon, iconSize: 19,
            color: this.formats.includes(item.tag) ? RED : BODY,
            fill: this.formats.includes(item.tag) ? WASH : Color.Transparent, action: () => this.pick(item.tag) })
        }, (item: Tool) => item.tag)
      }.padding({ left: 8, right: 8 })
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
    .width('100%').height(48).backgroundColor(SURFACE).border({ width: { top: 0.6 }, color: LINE })
  }
}

@Component
export struct PassageEditor {
  @Consume app: Space
  mode: string = ''
  docId: string = ''
  selection: Passage = { text: '' }
  note: string = ''
  close: (saved: boolean) => void = () => {}
  registerBack: (guard: () => void) => void = () => {}
  @State concept: string = ''
  @State draft: string = ''
  @State error: string = ''
  @State busy: boolean = false
  private imageKey: string = ''

  aboutToAppear(): void {
    if (this.mode === 'card') this.concept = (this.note.trim() || this.selection.text).slice(0, 2000)
    this.draft = this.mode === 'card' ? '' : this.note
    this.registerBack(() => this.cancel())
  }

  private cancel(): void {
    if (this.busy) { this.app.notify('正在保存，请稍候'); return }
    const edited = this.mode === 'card'
      ? this.concept !== (this.note.trim() || this.selection.text).slice(0, 2000) || !!this.draft.trim()
      : this.draft !== this.note
    if (edited) this.app.ask('放弃修改？', '尚未保存的内容会丢失。', '放弃', () => this.close(false))
    else this.close(false)
  }

  private async save(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = ''
    const ensure = sessionFence()
    try {
      if (this.selection.base64 && !this.imageKey) {
        this.imageKey = await uploadExcerpt(this.docId, this.selection.base64, this.selection.mime || 'image/png')
      }
      ensure()
      if (this.imageKey) this.selection.imageKey = this.imageKey
      if (this.mode === 'card') {
        await createCard(cardInput(this.docId, this.selection, this.concept, this.draft))
      } else if (this.mode === 'update' && this.selection.noteId) {
        await updateAnnotation(this.selection.noteId, { note: this.draft })
      } else {
        await createAnnotation(noteInput(this.docId, this.selection, this.draft))
      }
      this.app.notify(this.mode === 'card' ? '已创建卡片' : '批注已保存')
      this.app.refresh++
      this.app.sync()
      this.close(true)
    } catch (e) { this.error = message(e as Error) }
    finally { this.busy = false }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Heading({ title: this.mode === 'card' ? '制作卡片' : this.mode === 'update' ? '编辑批注' :
          this.selection.text ? '添加批注' : '写下想法', link: '取消', action: () => this.cancel() })
        if (this.selection.text) {
          Text(this.selection.text).fontSize(15).fontColor(BODY).lineHeight(23).maxLines(6)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%').padding(14)
            .backgroundColor(WASH).borderRadius(14)
        }
        if (this.selection.base64) {
          Image('data:' + this.selection.mime + ';base64,' + this.selection.base64)
            .height(156).width('100%').objectFit(ImageFit.Contain)
        }
        if (this.mode === 'card') {
          Field({ value: $concept, label: '概念', hint: '这张卡片的要点', multiline: true, max: 2000 })
          Field({ value: $draft, label: '例子（选填）', hint: '用自己的话举个例子', multiline: true })
        } else {
          Field({ value: $draft, label: '想法', hint: this.selection.text ? '可以只保存摘录' : '写点什么…',
            max: 20000, multiline: true })
        }
        if (this.error) { Text(this.error).fontSize(14).fontColor(RED) }
        Action({ label: this.mode === 'card' ? '创建卡片' : '保存', busy: this.busy,
          disabled: this.mode === 'card' ? !this.concept.trim() :
            !this.draft.trim() && !this.selection.text && !this.selection.imageKey, action: () => this.save() })
      }.padding(20).width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
