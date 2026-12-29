import { Ui } from '../core/Layout'
import { RowFace, rowFace, rowMeta, rowStatus } from '../core/Library'
import { Space } from '../core/Space'
import { DocumentListItem, Topic } from '../generated/models'

export const PAPER = $r('app.color.paper')
export const INK = $r('app.color.ink')
export const BODY = $r('app.color.ink2')
export const MUTED = $r('app.color.hint_text')
export const RED = $r('app.color.accent_deep')
export const ACCENT = $r('app.color.accent')
export const WASH = $r('app.color.accent_soft')
export const SURFACE = $r('app.color.surface')
export const LINE = $r('app.color.line')
export const DIVIDER = $r('app.color.line_soft')
export const SUBTLE = $r('app.color.bg_sunken')
export const GREEN = $r('app.color.success_text')
export const GOLD = $r('app.color.amber_text')
export const ON_FILL = $r('app.color.on_fill')

export function dateText(value: string): string {
  const date = new Date(value)
  if (isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  }
  return (date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + '/') +
    (date.getMonth() + 1) + '/' + date.getDate()
}

export function docTitle(doc: DocumentListItem): string {
  const title = rowFace(doc).title
  return title.length > 60 ? title.slice(0, 60) + '…' : title
}

export function sourceName(doc: DocumentListItem): string {
  if (doc.fileMime === 'application/pdf') return 'PDF'
  if (doc.kind === 'weekly_report') return '周报'
  if (doc.source === 'chat') return '提问'
  if (doc.source === 'screenshot') return '图片'
  if (doc.source === 'import') return '导入'
  if (doc.source === 'agent') return '专题'
  return '笔记'
}


// SVG fillColor also fills open Lucide paths. Tint their alpha mask instead.
@Builder
export function Glyph(icon: Resource, side: number, tint: ResourceColor) {
  Stack() {
    Image(icon).width(side).height(side).draggable(false)
    Row().height(side).width(side).backgroundColor(tint).blendMode(BlendMode.SRC_IN)
  }.width(side).height(side).blendMode(BlendMode.SRC_OVER, BlendApplyType.OFFSCREEN)
}

@Component
export struct IconButton {
  icon: Resource = $r('app.media.ic_plus')
  @Prop label: string = ''
  @Prop color: ResourceColor = BODY
  @Prop fill: ResourceColor = Color.Transparent
  iconSize: number = Ui.icon
  hitSide: number = Ui.touch
  action: () => void = () => {}

  build() {
    Button({ type: ButtonType.Circle }) {
      Stack() {
        Glyph(this.icon, this.iconSize, this.color)
      }.height(31).width(31).borderRadius(16).backgroundColor(this.fill)
    }.width(this.hitSide).height(this.hitSide).padding(0).backgroundColor(Color.Transparent)
    .accessibilityText(this.label).onClick(() => this.action())
  }
}

@Component
export struct Action {
  @Prop label: string = ''
  @Prop primary: boolean = true
  @Prop busy: boolean = false
  @Prop disabled: boolean = false
  icon?: Resource
  action: () => void = () => {}

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        if (this.busy) {
          LoadingProgress().width(16).height(16).color(this.primary ? ON_FILL : RED)
        } else if (this.icon) {
          Glyph(this.icon, 16, this.primary ? ON_FILL : RED)
        }
        Text(this.label).fontSize(14).fontWeight(FontWeight.Medium).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor(this.primary ? ON_FILL : RED)
      }.justifyContent(FlexAlign.Center).width('100%').height(Ui.button)
      .borderRadius(Ui.controlRadius).backgroundColor(this.primary ? ACCENT : WASH)
    }.height(Ui.touch).width('100%').padding(0).borderRadius(Ui.controlRadius).backgroundColor(Color.Transparent)
    .enabled(!this.disabled && !this.busy).opacity(this.disabled ? 0.5 : 1).onClick(() => this.action())
  }
}

@Component
export struct Pill {
  @Prop label: string = ''
  @Prop selected: boolean = false
  icon?: Resource
  action: () => void = () => {}

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 4 }) {
        if (this.icon) {
          Glyph(this.icon, 14, this.selected ? RED : BODY)
        }
        Text(this.label).fontSize(Ui.label).fontColor(this.selected ? RED : BODY)
          .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 165 })
      }.height(Ui.chip).constraintSize({ minWidth: Ui.compactTouch }).justifyContent(FlexAlign.Center)
      .padding({ left: 10, right: 10 }).backgroundColor(this.selected ? WASH : SURFACE)
      .border({ color: this.selected ? $r('app.color.accent_line') : LINE, width: Ui.hairline, radius: Ui.controlRadius })
    }.height(Ui.compactTouch).padding(0).borderRadius(Ui.controlRadius).backgroundColor(Color.Transparent)
    .accessibilitySelected(this.selected).onClick(() => this.action())
  }
}

@Component
export struct TopBar {
  @Consume app: Space
  @Prop title: string = ''
  @Prop sub: string = ''
  @Prop detail: string = ''
  back: boolean = true
  icon?: Resource
  label: string = ''
  rightIcon?: Resource
  rightLabel: string = ''
  action: () => void = () => {}
  right: () => void = () => {}

  build() {
    Row() {
      if (this.back) {
        IconButton({ icon: $r('app.media.ic_chevron_left'), label: '返回', iconSize: 23, action: () => { this.app.back() } })
      }
      Column({ space: 2 }) {
        Row({ space: Ui.gap }) {
          Text(this.title).fontSize(this.back ? Ui.heading : Ui.pageTitle).fontWeight(FontWeight.Bold).fontColor(INK)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.detail) {
            Text(this.detail).fontSize(Ui.meta).fontColor(MUTED).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          }
        }.width('100%')
        if (this.sub) {
          Text(this.sub).fontSize(Ui.meta).fontColor(MUTED).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (this.icon) {
        IconButton({ icon: this.icon, label: this.label, action: this.action })
      }
      if (this.rightIcon) {
        IconButton({ icon: this.rightIcon, label: this.rightLabel, action: this.right, color: RED })
      }
    }.width('100%').padding({ left: this.back ? 2 : Ui.edge, right: 6, top: 2, bottom: 2 })
    .constraintSize({ minHeight: this.back ? 48 : Ui.top })
  }
}

// The indicator has a fixed width, so switching a label never moves its neighbours.
@Component
export struct Segments {
  @Prop labels: string[] = []
  @Prop index: number = 0
  @Prop marked: number = -1
  @Prop dense: boolean = false
  change: (index: number) => void = () => {}

  build() {
    Row() {
      ForEach(this.labels, (label: string, index: number) => {
        Button({ type: ButtonType.Normal }) {
          Stack({ alignContent: Alignment.Bottom }) {
            Row() {
              Text(label).fontSize(this.dense ? Ui.label : 14).fontColor(this.index === index ? RED : BODY)
                .fontWeight(this.index === index ? FontWeight.Bold : FontWeight.Regular)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.marked === index) {
                Row().height(5).width(5).borderRadius(3).backgroundColor(ACCENT).margin({ left: 2 }).translate({ y: -5 })
              }
            }.height('100%').justifyContent(FlexAlign.Center)
            Row().height(2).width(20).borderRadius(1).backgroundColor(this.index === index ? ACCENT : Color.Transparent)
          }.width('100%').height('100%')
        }.padding(0).borderRadius(0).layoutWeight(1).height(this.dense ? Ui.reader : Ui.compactTouch)
        .backgroundColor(Color.Transparent).accessibilityText(label + (this.marked === index ? '，有待确认' : ''))
        .accessibilitySelected(this.index === index)
        .onClick(() => { if (index !== this.index) this.change(index) })
      }, (label: string) => label)
    }.width('100%').border({ width: { bottom: this.dense ? 0 : Ui.hairline }, color: LINE })
  }
}

@Component
export struct Heading {
  @Prop title: string = ''
  @Prop hint: string = ''
  @Prop link: string = ''
  action: () => void = () => {}

  build() {
    Row({ space: 8 }) {
      Text(this.title).fontSize(Ui.heading).fontWeight(FontWeight.Bold).fontColor(INK)
      if (this.hint) {
        Text(this.hint).fontSize(13).fontColor(MUTED)
      }
      Blank()
      if (this.link) {
        Row({ space: 3 }) {
          Text(this.link).fontColor(RED).fontSize(13)
          Glyph($r('app.media.ic_chevron_right'), 14, RED)
        }.height(Ui.compactTouch).constraintSize({ minWidth: Ui.compactTouch }).onClick(() => this.action())
      }
    }.width('100%').constraintSize({ minHeight: Ui.compactTouch })
  }
}

@Component
export struct Hint {
  @Prop text: string = ''
  @Prop loading: boolean = false
  @Prop error: string = ''
  @Prop detail: string = ''
  icon: Resource = $r('app.media.ic_book_open')
  retry: () => void = () => {}

  build() {
    Column({ space: 10 }) {
      if (this.loading) {
        LoadingProgress().width(28).height(28).color(ACCENT)
      } else {
        Glyph(this.error ? $r('app.media.ic_cloud_off') : this.icon, 30, MUTED)
        Text(this.error || this.text).fontColor(BODY).fontSize(15).textAlign(TextAlign.Center)
        if (this.error) {
          Pill({ label: '重新加载', icon: $r('app.media.ic_rotate_cw'), action: this.retry })
        } else if (this.detail) {
          Text(this.detail).fontColor(MUTED).fontSize(13).lineHeight(20).textAlign(TextAlign.Center)
        }
      }
    }.width('100%').padding({ top: 26, bottom: 26, left: 16, right: 16 })
  }
}

@Component
export struct LineItem {
  @Prop title: string = ''
  @Prop detail: string = ''
  @Prop value: string = ''
  @Prop tint: ResourceColor = RED
  icon?: Resource
  arrow: boolean = true
  action: () => void = () => {}

  build() {
    Row({ space: 12 }) {
      if (this.icon) {
        Glyph(this.icon, 18, this.tint)
      }
      Column({ space: 4 }) {
        Text(this.title).fontSize(Ui.item).fontColor(INK).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.detail) {
          Text(this.detail).fontSize(13).lineHeight(19).fontColor(MUTED)
            .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (this.value) {
        Text(this.value).fontSize(13).fontColor(this.tint)
          .constraintSize({ maxWidth: '36%' }).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (this.arrow) {
        Glyph($r('app.media.ic_chevron_right'), 16, MUTED)
      }
    }.width('100%').constraintSize({ minHeight: 46 }).padding({ top: 10, bottom: 10 })
    .border({ width: { bottom: 0.5 }, color: LINE }).onClick(() => this.action())
  }
}

@Component
export struct DocumentRow {
  @Consume app: Space
  @Prop doc: DocumentListItem
  @Prop compact: boolean = false
  onLong?: () => void

  private sourceIcon(): Resource {
    if (this.doc.fileMime === 'application/pdf') return $r('app.media.ic_file_text')
    if (this.doc.kind === 'weekly_report') return $r('app.media.ic_book_marked')
    if (this.doc.source === 'chat') return $r('app.media.ic_message_circle')
    if (this.doc.source === 'screenshot') return $r('app.media.ic_image')
    if (this.doc.source === 'import') return $r('app.media.ic_file')
    return $r('app.media.ic_notebook_pen')
  }

  build() {
    this.item(rowFace(this.doc))
  }

  @Builder
  private item(face: RowFace) {
    Row() {
      Row({ space: 10 }) {
        Column() {
          Glyph(this.sourceIcon(), 17, this.doc.source === 'chat' ? GOLD : this.doc.fileMime === 'application/pdf' ? RED : BODY)
        }.padding({ top: 2 })
        Column({ space: Ui.small }) {
          Text(face.title).fontSize(Ui.item).lineHeight(21).fontColor(INK)
            .fontWeight(face.untitled ? FontWeight.Regular : FontWeight.Medium)
            .maxLines(this.compact ? 1 : 2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (!this.compact && face.excerpt) {
            Text(face.excerpt).fontSize(Ui.label).lineHeight(19).fontColor(BODY)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          Row({ space: 6 }) {
            Text(rowMeta(this.doc, sourceName(this.doc))).fontSize(Ui.meta).fontColor(MUTED)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            if (rowStatus(this.doc)) {
              Text(rowStatus(this.doc)).fontSize(Ui.meta).fontColor(this.doc.status === 'pending' ? GOLD : RED)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            Text(dateText(this.doc.updatedAt)).fontSize(Ui.meta).fontColor(MUTED).maxLines(1)
          }.width('100%').constraintSize({ minHeight: 17 })
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.alignItems(VerticalAlign.Top).layoutWeight(1)
      .padding({ top: this.compact ? 9 : 12, bottom: this.compact ? 9 : 12 })
      .accessibilityGroup(true).focusable(true)
      .onClick(() => this.app.open('reader', this.doc.id))
      .gesture(LongPressGesture().onAction(() => { if (this.onLong) this.onLong() }))
      if (this.onLong) {
        IconButton({ label: '管理文档，' + face.title.slice(0, 60), icon: $r('app.media.ic_ellipsis'),
          iconSize: 17, color: MUTED, hitSide: Ui.compactTouch, action: () => { if (this.onLong) this.onLong() } })
      }
    }.width('100%').border({ width: { bottom: Ui.hairline }, color: LINE })
  }
}

@Component
export struct TopicStrip {
  @Consume app: Space
  @Prop selected: string = ''
  @Prop first: string = '全部主题'
  change: (id: string) => void = () => {}

  build() {
    Scroll() {
      Row({ space: 8 }) {
        Pill({ label: this.first, selected: this.selected === '', action: () => this.change('') })
        ForEach(this.app.topics, (item: Topic) => {
          Pill({ label: item.title, selected: this.selected === item.id, action: () => this.change(item.id) })
        }, (item: Topic) => item.id + item.updatedAt)
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start).width('100%')
  }
}

@Component
export struct Field {
  @Link value: string
  @Prop hint: string = ''
  @Prop label: string = ''
  @Prop secure: boolean = false
  @Prop multiline: boolean = false
  @Prop max: number = 4000

  build() {
    Column({ space: 7 }) {
      if (this.label) {
        Text(this.label).fontSize(13).fontColor(BODY)
      }
      if (this.multiline) {
        TextArea({ text: this.value, placeholder: this.hint }).onChange((v: string) => this.value = v)
          .height(96).backgroundColor(SURFACE).borderRadius(Ui.controlRadius).fontColor(INK).placeholderColor(MUTED)
          .border({ width: 0.7, color: LINE }).maxLength(this.max)
      } else {
        TextInput({ text: this.value, placeholder: this.hint }).onChange((v: string) => this.value = v)
          .type(this.secure ? InputType.Password : InputType.Normal)
          .height(Ui.touch).backgroundColor(SURFACE).borderRadius(Ui.controlRadius).fontColor(INK).placeholderColor(MUTED)
          .border({ width: 0.7, color: LINE }).maxLength(this.max)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
