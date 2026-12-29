import { Space } from '../core/Space'
import { DocumentListItem, Topic } from '../generated/models'

export const PAPER = $r('app.color.paper')
export const INK = $r('app.color.ink')
export const BODY = $r('app.color.ink2')
export const MUTED = $r('app.color.ink3')
export const RED = $r('app.color.accent_deep')
export const ACCENT = $r('app.color.accent')
export const WASH = $r('app.color.accent_soft')
export const SURFACE = $r('app.color.surface')
export const LINE = $r('app.color.line')
export const DIVIDER = $r('app.color.line_soft')
export const SUBTLE = $r('app.color.bg_sunken')
export const GREEN = $r('app.color.green')
export const GOLD = $r('app.color.gold')

export function dateText(value: string): string {
  const date = new Date(value)
  if (isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  }
  return (date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + ' 年 ') +
    (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日'
}

export function docTitle(doc: DocumentListItem): string {
  return doc.title?.trim() || doc.description?.trim().split('\n')[0].slice(0, 40) ||
    doc.preview?.trim().slice(0, 40) || '未命名文档'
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
  label: string = ''
  @Prop color: ResourceColor = BODY
  @Prop fill: ResourceColor = Color.Transparent
  iconSize: number = 21
  action: () => void = () => {}

  build() {
    Button({ type: ButtonType.Circle }) {
      Glyph(this.icon, this.iconSize, this.color)
    }.width(42).height(42).backgroundColor(this.fill).accessibilityText(this.label).onClick(() => this.action())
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
      Row({ space: 7 }) {
        if (this.busy) {
          LoadingProgress().width(18).height(18).color(this.primary ? Color.White : RED)
        } else if (this.icon) {
          Glyph(this.icon, 18, this.primary ? Color.White : RED)
        }
        Text(this.label).fontSize(15).fontWeight(FontWeight.Medium).maxLines(1)
          .fontColor(this.primary ? Color.White : RED)
      }
    }.height(46).width('100%').borderRadius(14).backgroundColor(this.primary ? ACCENT : WASH)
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
    Button({ type: ButtonType.Capsule }) {
      Row({ space: 5 }) {
        if (this.icon) {
          Glyph(this.icon, 15, this.selected ? RED : BODY)
        }
        Text(this.label).fontSize(13).fontColor(this.selected ? RED : BODY)
          .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 175 })
      }
    }.height(36).padding({ left: 14, right: 14 }).backgroundColor(this.selected ? WASH : SURFACE)
    .border({ color: this.selected ? $r('app.color.accent_line') : LINE, width: 0.7, radius: 20 })
    .onClick(() => this.action())
  }
}

@Component
export struct TopBar {
  @Consume app: Space
  @Prop title: string = ''
  @Prop sub: string = ''
  back: boolean = true
  icon?: Resource
  label: string = ''
  rightIcon?: Resource
  rightLabel: string = ''
  action: () => void = () => {}
  right: () => void = () => {}

  build() {
    Row({ space: 4 }) {
      if (this.back) {
        IconButton({ icon: $r('app.media.ic_chevron_left'), label: '返回', iconSize: 25, action: () => { this.app.back() } })
      }
      Column({ space: 3 }) {
        Text(this.title).fontSize(this.back ? 18 : 27).fontWeight(FontWeight.Bold).fontColor(INK)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.sub) {
          Text(this.sub).fontSize(12).fontColor(MUTED).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (this.icon) {
        IconButton({ icon: this.icon, label: this.label, action: this.action })
      }
      if (this.rightIcon) {
        IconButton({ icon: this.rightIcon, label: this.rightLabel, action: this.right, fill: WASH, color: RED })
      }
    }.width('100%').padding({ left: this.back ? 6 : 20, right: 14, top: 9, bottom: 9 })
    .constraintSize({ minHeight: this.back ? 56 : 70 })
  }
}

@Component
export struct Segments {
  @Prop labels: string[] = []
  @Prop index: number = 0
  change: (index: number) => void = () => {}

  build() {
    Row({ space: 3 }) {
      ForEach(this.labels, (label: string, index: number) => {
        Button(label, { type: ButtonType.Normal }).layoutWeight(1).borderRadius(10).height(36)
          .padding({ left: 2, right: 2 }).labelStyle({ maxLines: 1, minFontSize: 12, maxFontSize: 14 })
          .fontSize(14).fontColor(this.index === index ? RED : BODY)
          .fontWeight(this.index === index ? FontWeight.Medium : FontWeight.Regular)
          .backgroundColor(this.index === index ? SURFACE : Color.Transparent)
          .onClick(() => this.change(index))
      }, (label: string) => label)
    }.padding(4).borderRadius(14).backgroundColor(SUBTLE).width('100%')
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
      Text(this.title).fontSize(18).fontWeight(FontWeight.Bold).fontColor(INK)
      if (this.hint) {
        Text(this.hint).fontSize(13).fontColor(MUTED)
      }
      Blank()
      if (this.link) {
        Row({ space: 3 }) {
          Text(this.link).fontColor(RED).fontSize(13)
          Glyph($r('app.media.ic_chevron_right'), 14, RED)
        }.height(36).onClick(() => this.action())
      }
    }.width('100%').constraintSize({ minHeight: 36 })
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
    }.width('100%').padding({ top: 38, bottom: 38, left: 16, right: 16 })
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
        Glyph(this.icon, 21, this.tint)
      }
      Column({ space: 4 }) {
        Text(this.title).fontSize(16).fontColor(INK).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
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
    }.width('100%').constraintSize({ minHeight: 54 }).padding({ top: 13, bottom: 13 })
    .border({ width: { bottom: 0.5 }, color: LINE }).onClick(() => this.action())
  }
}

@Component
export struct DocumentRow {
  @Consume app: Space
  @Prop doc: DocumentListItem
  compact: boolean = false
  onLong?: () => void

  build() {
    Column({ space: 7 }) {
      Row({ space: 7 }) {
        Text(sourceName(this.doc)).fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(this.doc.source === 'chat' ? GOLD : RED)
        if (this.doc.topicTitle) {
          Text('·  ' + this.doc.topicTitle).fontSize(12).fontColor(MUTED)
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        } else {
          Blank()
        }
        Text(dateText(this.doc.updatedAt)).fontSize(12).fontColor(MUTED)
      }.width('100%')
      Text(docTitle(this.doc)).fontSize(17).lineHeight(24).fontColor(INK).fontWeight(FontWeight.Medium)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (!this.compact && (this.doc.answer || this.doc.preview || this.doc.description)) {
        Text(this.doc.answer || this.doc.preview || this.doc.description || '')
          .fontSize(14).lineHeight(21).fontColor(BODY).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (this.doc.status !== 'digested' || this.doc.cardCount || this.doc.proposedCount) {
        Row({ space: 10 }) {
          if (this.doc.status !== 'digested') {
            Text(this.doc.status === 'failed' ? '消化失败' : '消化中…').fontSize(12)
              .fontColor(this.doc.status === 'failed' ? RED : GOLD)
          }
          if (this.doc.cardCount) {
            Text(this.doc.cardCount + ' 张卡片').fontSize(12).fontColor(MUTED)
          }
          if (this.doc.proposedCount) {
            Text(this.doc.proposedCount + ' 张待确认').fontSize(12).fontColor(RED)
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 15, bottom: 15 })
    .border({ width: { bottom: 0.6 }, color: LINE })
    .onClick(() => this.app.open('reader', this.doc.id))
    .gesture(LongPressGesture().onAction(() => { if (this.onLong) this.onLong() }))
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
          .height(104).backgroundColor(SURFACE).borderRadius(14).fontColor(INK).placeholderColor(MUTED)
          .border({ width: 0.7, color: LINE }).maxLength(this.max)
      } else {
        TextInput({ text: this.value, placeholder: this.hint }).onChange((v: string) => this.value = v)
          .type(this.secure ? InputType.Password : InputType.Normal)
          .height(48).backgroundColor(SURFACE).borderRadius(14).fontColor(INK).placeholderColor(MUTED)
          .border({ width: 0.7, color: LINE }).maxLength(this.max)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
