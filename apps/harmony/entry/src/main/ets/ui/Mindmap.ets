import { common } from '@kit.AbilityKit'
import { message, Space } from '../core/Space'
import { Branch, branches, canvasPicture, reparent } from '../core/Map'
import { uploadAsset } from '../core/Media'
import { imageKeyFromAssetSrc } from '../generated/canvas-logic'
import { createCanvasNote, deleteCanvasNode, listCanvasNodes, listCanvasRevisions,
  restoreCanvasRevision, updateCanvasNode } from '../generated/api'
import { Annotation, CanvasNode, CanvasRevision, DocumentDetail } from '../generated/models'
import { Action, BODY, dateText, Field, Glyph, Heading, Hint, IconButton, INK, LINE, LineItem, MUTED, Pill, RED, SURFACE,
  WASH } from './Elements'

@Component
export struct Mindmap {
  @Consume app: Space
  @Prop @Watch('arrange') doc: DocumentDetail
  @Prop @Watch('arrange') notes: Annotation[]
  note: (id: string) => void = () => {}
  refresh: () => void = () => {}
  @State rows: Branch[] = []
  @State versions: CanvasRevision[] = []
  @State error: string = ''
  @State loading: boolean = true
  @State saving: boolean = false
  @State selected: string = ''
  @State mode: string = ''
  @State picture: string = ''
  @State text: string = ''
  private nodes: CanvasNode[] = []
  private scroll: Scroller = new Scroller()
  private generation: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.generation++ }

  private arrange(): void {
    this.rows = branches(this.doc, this.notes, this.nodes)
  }

  private async load(): Promise<void> {
    const token = ++this.generation
    this.error = ''
    this.loading = true
    try {
      const nodes = await listCanvasNodes(this.doc.id)
      if (this.generation !== token) return
      this.nodes = nodes
      this.arrange()
    } catch (e) { this.error = message(e as Error) }
    finally { if (this.generation === token) this.loading = false }
  }

  private async showHistory(): Promise<void> {
    if (this.mode === 'history') { this.mode = ''; return }
    this.saving = true
    try {
      this.versions = await listCanvasRevisions(this.doc.id)
      this.mode = 'history'
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.saving = false }
  }

  private async apply(kind: string, id: string): Promise<void> {
    if (this.saving) return
    this.saving = true
    try {
      if (kind === 'move') await reparent(this.doc, this.notes, this.nodes, this.selected, id)
      else if (kind === 'note') await createCanvasNote(this.doc.id, { note: this.text.trim(), parentId: id || null })
      else if (kind === 'edit') await updateCanvasNode(this.doc.id, id, { text: this.text.trim() })
      else if (kind === 'image') {
        const src = await uploadAsset(this.getUIContext().getHostContext() as common.UIAbilityContext)
        if (!src) return
        await createCanvasNote(this.doc.id, { imageKey: imageKeyFromAssetSrc(src), parentId: id || null })
      } else if (kind === 'remove') await deleteCanvasNode(this.doc.id, id)
      else if (kind === 'restore') await restoreCanvasRevision(this.doc.id, id)
      this.resetPanel()
      this.refresh()
      await this.load()
    } catch (e) { this.app.notify(message(e as Error)) }
    finally { this.saving = false }
  }

  private resetPanel(): void {
    this.mode = ''
    this.text = ''
    this.selected = ''
    this.picture = ''
  }

  private focusNode(node: Branch): void {
    if (this.mode === 'move') { this.apply('move', node.id); return }
    if (this.selected === node.id) { this.resetPanel(); return }
    this.resetPanel()
    this.selected = node.id
    if (node.imageKey) {
      canvasPicture(node.imageKey).then(url => { if (this.selected === node.id) this.picture = url })
        .catch(() => this.app.notify('图片加载失败'))
    }
  }

  private writeNode(id: string, current: string = ''): void {
    this.mode = current ? 'edit' : 'note'
    this.text = current
    this.selected = id
    this.scroll.scrollTo({ xOffset: 0, yOffset: 0 })
  }

  @Builder
  private controls(node: Branch) {
    if (this.picture) {
      Image(this.picture).width('100%').height(145).objectFit(ImageFit.Contain)
    }
    Scroll() {
      Row({ space: 7 }) {
        if (node.kind === 'card' || node.kind === 'annotation') {
          Pill({ label: node.kind === 'card' ? '查看卡片' : '查看批注', action: () => {
            if (node.kind === 'card') this.app.open('card', node.id)
            else this.note(node.id)
          } })
        }
        Pill({ label: '加想法', action: () => this.writeNode(node.id) })
        Pill({ label: '加图片', action: () => this.apply('image', node.id) })
        Pill({ label: '移动', action: () => {
          this.mode = 'move'
          this.scroll.scrollTo({ xOffset: 0, yOffset: 0 })
        } })
        if (node.kind === 'text') { Pill({ label: '编辑', action: () => this.writeNode(node.id, node.title) }) }
        if (node.kind === 'text' || node.kind === 'image') {
          Pill({ label: '删除', action: () => this.app.ask('删除这个节点？', '下级节点将各自成为根节点。', '删除',
            () => this.apply('remove', node.id)) })
        }
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
  }

  @Builder
  private nodeBox(node: Branch) {
    Row({ space: 5 }) {
      if (node.depth) {
        Column() { Glyph($r('app.media.ic_corner_down_right'), 16, MUTED) }
          .width(Math.min(8, node.depth) * 14).alignItems(HorizontalAlign.End)
      }
      Column({ space: 5 }) {
        Text(node.label).fontSize(12).fontColor(RED)
        Text(node.title).fontSize(15).lineHeight(22).fontColor(INK).maxLines(node.id === this.selected ? 100 : 2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (node.id === this.selected && !this.mode) { this.controls(node) }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding(12).borderRadius(13)
      .backgroundColor(node.id === this.selected ? WASH : SURFACE)
      .border({ width: 0.7, color: node.id === this.selected ? RED : LINE }).onClick(() => this.focusNode(node))
    }.width('100%')
  }

  @Builder
  private history() {
    Heading({ title: '脑图历史', link: '关闭', action: () => this.resetPanel() })
    if (!this.versions.length) { Hint({ text: '暂时没有历史版本' }) }
    ForEach(this.versions, (version: CanvasRevision) => {
      LineItem({ title: version.summary || '历史版本', detail: dateText(version.createdAt),
        value: version.current ? '当前' : '恢复', arrow: false, action: () => {
          if (!version.current) this.app.ask('恢复这个版本？', version.summary || '将恢复此时的脑图结构。', '恢复',
            () => this.apply('restore', version.id))
        } })
    }, (version: CanvasRevision) => version.id)
  }

  build() {
    Scroll(this.scroll) {
      Column({ space: 10 }) {
        if (this.mode === 'history') {
          this.history()
        } else {
          if (this.mode === 'note' || this.mode === 'edit') {
            Heading({ title: this.mode === 'edit' ? '编辑文本' : '添加想法', link: '取消', action: () => this.resetPanel() })
            Field({ hint: '写下新的想法', value: $text, multiline: true })
            Action({ label: '保存', busy: this.saving, disabled: !this.text.trim(),
              action: () => this.apply(this.mode, this.selected) })
          } else if (this.mode === 'move') {
            Heading({ title: '选择新的上级节点', link: '取消', action: () => this.resetPanel() })
            LineItem({ title: '独立成树', icon: $r('app.media.ic_list_tree'), action: () => this.apply('move', '') })
          } else {
            Row({ space: 9 }) {
              Pill({ label: '加想法', icon: $r('app.media.ic_plus'), action: () => this.writeNode('') })
              Pill({ label: '图片', icon: $r('app.media.ic_image'), action: () => this.apply('image', '') })
              Blank()
              IconButton({ label: '历史版本', icon: $r('app.media.ic_history'), action: () => this.showHistory() })
            }.width('100%')
          }
          if (this.loading || this.error || !this.rows.length) {
            Hint({ text: '还没有节点', detail: '卡片、批注和想法会组成这篇文档的脑图。', loading: this.loading,
              error: this.error, icon: $r('app.media.ic_network'), retry: () => this.load() })
          }
          ForEach(this.rows, (item: Branch) => {
            this.nodeBox(item)
          }, (item: Branch) => item.id + item.depth + item.title)
          if (this.rows.length && !this.mode) {
            Text('轻触节点，查看内容或调整层级。').fontSize(12).fontColor(MUTED)
          }
        }
      }.padding(16).width('100%').constraintSize({ maxWidth: 800 })
    }.align(Alignment.Top).scrollBar(BarState.Off).width('100%').height('100%').enabled(!this.saving)
  }
}
