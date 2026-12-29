import { common } from '@kit.AbilityKit'
import { Frame, message, Space } from '../core/Space'
import { FileTransfer, fileSize, LocalFile, sameUpload } from '../core/Transfer'
import { inspect, LocalTransfer, pickUri, Screenshot } from '../core/Media'
import { ACCENT, Action, BODY, Field, Heading, INK, LineItem, MUTED, Pill, RED, SURFACE, TopBar, TopicStrip } from '../ui/Elements'

@Component
export struct ImportPage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @State topic: string = ''
  @State file: LocalFile | null = null
  @State uri: string = ''
  @State title: string = ''
  @State completed: number = 0
  @State busy: boolean = false
  @State choosing: boolean = true
  @State pending: boolean = false
  @State restoreFailed: boolean = false
  @State completing: boolean = false
  @State paused: boolean = false
  @State error: string = ''
  private io: LocalTransfer | null = null
  private transfer: FileTransfer = new FileTransfer()
  private photo: Screenshot = new Screenshot()
  private closing: boolean = false

  aboutToAppear(): void {
    this.topic = this.frame.anchor
    this.io = new LocalTransfer(this.getUIContext().getHostContext() as common.UIAbilityContext, this.app.user!.id)
    this.app.guard(this.frame.key, () => {
      if (!this.busy) this.app.finish(this.frame.key)
      else if (this.file) {
        this.transfer.pause = true
        this.closing = true
        this.app.notify('当前分片传完后将暂停并返回')
      } else this.app.notify('图片上传中，请稍候')
    })
    this.restore()
  }

  aboutToDisappear(): void {
    this.transfer.pause = true
    this.app.guard(this.frame.key)
  }

  private async restore(): Promise<void> {
    this.choosing = true
    this.error = ''
    this.restoreFailed = false
    const saved = await this.io!.restore().catch((e: Error) => {
      this.error = message(e)
      this.restoreFailed = true
      return null
    })
    if (this.app.top !== this.frame.key) return
    this.choosing = false
    if (saved) {
      this.transfer.progress = saved
      this.topic = saved.topic
      this.file = saved.file
      this.pending = true
      this.completing = !!saved.completing
      this.paused = !this.completing
      this.completed = saved.parts.reduce((sum, part) => sum + part.size, 0)
    } else if (!this.restoreFailed && ['camera', 'file', 'album'].includes(this.frame.id)) {
      this.select(this.frame.id)
    }
  }

  private async select(mode: string): Promise<void> {
    if (this.choosing || this.busy) return
    this.choosing = true
    this.error = ''
    try {
      const uri = await pickUri(this.getUIContext().getHostContext() as common.UIAbilityContext, mode)
      if (!uri || this.app.top !== this.frame.key) return
      if (mode === 'file') {
        const picked = await inspect(uri)
        if (this.transfer.progress && !sameUpload(this.transfer.progress, picked, this.topic)) {
          throw new Error('文件与上次不同。请选取原文件，或先取消这次导入。')
        }
        this.file = picked
        this.uri = ''
      } else {
        this.uri = uri
        this.file = null
        this.photo = new Screenshot()
      }
    } catch (e) { this.error = message(e as Error) }
    finally { this.choosing = false }
  }

  private async send(): Promise<void> {
    if (this.busy || !this.io) return
    this.busy = true
    this.paused = false
    this.error = ''
    this.closing = false
    try {
      let id = ''
      if (this.file) {
        if (this.pending && !this.completing) {
          const current = await inspect(this.file.uri).catch(() => null)
          if (!current || !sameUpload(this.transfer.progress!, current, this.topic)) {
            throw new Error('需要重新选择原文件，已上传的分片会保留。')
          }
        }
        if (!this.completing) await this.io.open(this.file.uri)
        const doc = await this.transfer.upload(this.file, this.topic, this.io, (bytes: number) => {
          this.completed = bytes
        })
        if (!doc) {
          this.paused = true
          if (this.io.checkpointFailed) this.error = '进度仅在当前页面保留，建议在此继续。'
          else if (this.closing) this.app.finish(this.frame.key)
          return
        }
        id = doc.id
      } else {
        const doc = await this.photo.upload(this.uri, this.title, this.topic)
        id = doc.id
      }
      if (this.app.top === this.frame.key) {
        this.app.refresh++
        this.app.pop()
        this.app.open('reader', id)
      }
    } catch (e) { this.error = message(e as Error) }
    finally {
      this.pending = !!this.transfer.progress
      this.completing = !!this.transfer.progress?.completing
      await this.io.close().catch(() => { this.error = '无法关闭文件，请重新选择' })
      this.busy = false
    }
  }

  private async cancelImport(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      if (this.completing) this.transfer.progress = null
      else await this.transfer.abort()
      await this.io?.checkpoint(null)
      if (this.io?.checkpointFailed) throw new Error('本机续传记录清理失败，请重试')
      this.restoreFailed = false
      this.pending = false
      this.completing = false
      this.file = null
      this.uri = ''
      this.completed = 0
      this.paused = false
      this.error = ''
      this.app.refresh++
    } catch (e) { this.error = message(e as Error) }
    finally { this.busy = false }
  }

  @Builder
  private pickerMenu() {
    Column() {
      LineItem({ title: '导入文件', detail: 'PDF、DOCX、EPUB、TXT 或 Markdown',
        icon: $r('app.media.ic_file_up'), action: () => this.select('file') })
      LineItem({ title: '拍照识别', detail: '拍下书页或手写笔记',
        icon: $r('app.media.ic_camera'), action: () => this.select('camera') })
      LineItem({ title: '相册图片', detail: '选择一张照片或截图',
        icon: $r('app.media.ic_image'), action: () => this.select('album') })
    }.padding({ left: 16, right: 16, top: 4, bottom: 4 }).borderRadius(20).backgroundColor(SURFACE)
  }

  build() {
    Column() {
      TopBar({ title: this.pending ? '继续导入' : '导入资料' })
      Scroll() {
        Column({ space: 18 }) {
          if (this.choosing) {
            LoadingProgress().width(32).height(32).color(ACCENT)
          } else if (this.restoreFailed) {
            Action({ label: '重新读取续传记录', busy: this.busy, action: () => this.restore() })
            LineItem({ title: '仅清除本机续传记录', icon: $r('app.media.ic_x'), action: () => {
              this.app.ask('清除本机记录？', '请先确认文档是否已经导入。服务器上的资料会保留，本机将无法继续上次的上传。',
                '清除', () => this.cancelImport())
            } })
          } else if (!this.file && !this.uri) {
            this.pickerMenu()
          } else {
            if (this.file) {
              Column({ space: 10 }) {
                Text(this.file.name).fontSize(18).fontWeight(FontWeight.Medium).fontColor(INK).maxLines(3)
                Text(fileSize(this.completed) + ' / ' + fileSize(this.file.size)).fontSize(13).fontColor(MUTED)
                Progress({ value: this.completed, total: this.file.size }).color(ACCENT).width('100%')
                if (this.completing) {
                  Text('文件已传完，尚未收到合并结果。请先查看文档，确认导入成功后可清除本机记录。')
                    .fontSize(13).lineHeight(20).fontColor(BODY)
                } else if (this.paused) {
                  Text('已暂停，继续时会校验原文件。').fontSize(13).fontColor(BODY)
                }
              }.alignItems(HorizontalAlign.Start).padding(18).backgroundColor(SURFACE).borderRadius(18).width('100%')
            } else if (this.uri) {
              Image(this.uri).width('100%').height(232).objectFit(ImageFit.Contain).borderRadius(14)
              Field({ label: '标题（选填）', hint: '识别后自动生成', value: $title, max: 40 })
            }
            if (!this.pending && !this.busy) {
              Heading({ title: '归入主题' })
              TopicStrip({ first: '无主题', selected: this.topic, change: (id: string) => { this.topic = id } })
            }
            if (this.busy && this.file && this.completed < this.file.size) {
              Action({ label: '暂停上传', primary: false, action: () => { this.transfer.pause = true } })
            } else {
              Action({ label: this.completing ? '重试合并' : this.pending ? '继续上传' : this.file ? '开始导入' : '上传并识别',
                busy: this.busy, action: () => this.send() })
            }
            if (this.completing && !this.busy) {
              LineItem({ title: '查看文档', icon: $r('app.media.ic_file_text'), action: () => {
                if (this.transfer.progress) this.app.open('reader', this.transfer.progress.documentId)
              } })
              LineItem({ title: '仅清除本机续传记录', icon: $r('app.media.ic_x'), action: () => {
                this.app.ask('清除本机记录？', '这条记录将无法继续使用，服务器上的文档会保留。', '清除', () => this.cancelImport())
              } })
            } else if (this.pending && !this.busy) {
              LineItem({ title: '重新选择原文件', icon: $r('app.media.ic_folder_open'), action: () => this.select('file') })
              LineItem({ title: '取消此次导入', icon: $r('app.media.ic_trash2'), action: () => {
                this.app.ask('取消导入？', '已传的分片会被丢弃，设备上的原文件会保留。', '取消导入', () => this.cancelImport())
              } })
            } else if (!this.busy) {
              Pill({ label: '重新选择', action: () => { this.file = null; this.uri = ''; this.completed = 0 } })
            }
          }
          if (this.error) {
            Text(this.error).fontSize(14).fontColor(RED).lineHeight(22)
          }
        }.padding(20).constraintSize({ maxWidth: 620 }).width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
