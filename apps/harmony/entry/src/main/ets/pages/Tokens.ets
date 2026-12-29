import { pasteboard } from '@kit.BasicServicesKit'
import { Space, message } from '../core/Space'
import { logs } from '../core/Settings'
import { createAccessToken, deleteAccessToken, getMe, listAccessTokens, revealAccessToken } from '../generated/api'
import { ACCESS_TOKEN_MAX_PER_USER, ACCESS_TOKEN_NAME_MAX } from '../generated/constants'
import { AccessToken, AccessTokenLog } from '../generated/models'
import { Action, BODY, dateText, Field, GREEN, Heading, Hint, INK, LineItem, MUTED, Pill, RED, Segments, SURFACE,
  TopBar } from '../ui/Elements'

@Component
export struct TokensPage {
  @Consume app: Space
  @State tab: number = 0
  @State name: string = ''
  @State tokens: AccessToken[] = []
  @State entries: AccessTokenLog[] = []
  @State filter: string = ''
  @State total: number = 0
  @State page: number = 0
  @State error: string = ''
  @State loading: boolean = true
  @State busy: boolean = false
  private version: number = 0
  private scroller: Scroller = new Scroller()

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.version++ }

  private async load(index: number = 0): Promise<void> {
    const ticket = ++this.version
    this.error = ''
    this.loading = true
    try {
      if (this.tab) {
        const page = await logs(index, this.filter)
        if (this.version !== ticket) return
        this.entries = page.items
        this.page = index
        this.total = page.total
      } else {
        const list = await listAccessTokens()
        if (this.version === ticket) this.tokens = list
      }
    } catch (e) { if (this.version === ticket) this.error = message(e as Error) }
    finally { if (this.version === ticket) this.loading = false }
  }

  private async apply(kind: string, id: string = ''): Promise<void> {
    if (this.busy) return
    const ticket = this.version
    this.busy = true
    try {
      if (kind === 'add') {
        const created = await createAccessToken({ name: this.name.trim() })
        this.tokens = [created].concat(this.tokens)
        this.name = ''
        this.app.notify('已生成，可从列表复制')
      } else if (kind === 'revoke') {
        await deleteAccessToken(id)
        this.tokens = this.tokens.filter(item => item.id !== id)
        this.app.notify('令牌已作废')
        await getMe()
      } else {
        const value = await revealAccessToken(id)
        if (ticket !== this.version || !AppStorage.get<boolean>('foreground')) return
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value.token)
        const property = data.getProperty()
        property.shareOption = pasteboard.ShareOption.LOCALDEVICE
        data.setProperty(property)
        await pasteboard.getSystemPasteboard().setData(data)
        this.app.notify('已复制到本机剪贴板')
      }
    } catch (e) {
      if (this.version === ticket) this.app.notify(kind === 'copy' ? '复制失败，请重试' : message(e as Error))
    } finally { this.busy = false }
  }

  private showLogs(id: string): void {
    this.filter = id
    this.tab = 1
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
    this.load()
  }

  @Builder
  private tokenCard(item: AccessToken) {
    Column({ space: 10 }) {
      Text(item.name).fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
      Text(item.preview + '   ·   ' + dateText(item.createdAt)).fontSize(13).fontColor(MUTED)
      Row({ space: 8 }) {
        Pill({ label: '复制', icon: $r('app.media.ic_copy'), action: () => this.apply('copy', item.id) })
        Pill({ label: '记录', action: () => this.showLogs(item.id) })
        Pill({ label: '作废', action: () => this.app.ask('作废这枚令牌？',
          '使用「' + item.name + '」的脚本和设备将无法继续访问，包括使用它登录的客户端。', '作废',
          () => this.apply('revoke', item.id)) })
      }.enabled(!this.busy)
    }.width('100%').backgroundColor(SURFACE).borderRadius(16).padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private history() {
    if (this.filter) {
      Heading({ title: this.tokens.find(item => item.id === this.filter)?.name || '调用记录',
        link: '查看全部', action: () => this.showLogs('') })
    }
    if (!this.entries.length) { Hint({ text: '还没有调用记录', icon: $r('app.media.ic_history') }) }
    ForEach(this.entries, (log: AccessTokenLog) => {
      LineItem({ title: log.method + '  ' + log.path, detail: log.tokenName + '  ·  ' + dateText(log.createdAt),
        value: String(log.status), arrow: false, tint: log.status >= 400 ? RED : GREEN })
    }, (log: AccessTokenLog) => log.id)
    if (this.total > 20 || this.page > 0) {
      Row() {
        if (this.page > 0) { Pill({ label: '上一页', action: () => this.load(this.page - 1) }) }
        Blank()
        Text((this.page + 1) + ' / ' + Math.max(1, Math.ceil(this.total / 20))).fontSize(13).fontColor(BODY)
        Blank()
        if ((this.page + 1) * 20 < this.total) { Pill({ label: '下一页', action: () => this.load(this.page + 1) }) }
      }.width('100%')
    }
  }

  build() {
    Column() {
      TopBar({ title: '接口令牌' })
      Column() {
        Segments({ labels: ['令牌管理', '调用记录'], index: this.tab, change: (i: number) => {
          if (this.busy) return
          this.tab = i
          this.filter = ''
          this.load()
        } })
      }.padding({ left: 18, right: 18 })
      Scroll(this.scroller) {
        Column({ space: 14 }) {
          if (this.loading || this.error) { Hint({ loading: this.loading, error: this.error, retry: () => this.load() }) }
          else if (this.tab) { this.history() }
          else {
            Text('用于脚本或自动化调用。令牌长期有效，请妥善保管。').fontSize(14).lineHeight(21).fontColor(BODY)
            Field({ label: '令牌名称', value: $name, hint: '例如，个人笔记脚本', max: ACCESS_TOKEN_NAME_MAX })
            Action({ label: '生成令牌', disabled: !this.name.trim() || this.tokens.length >= ACCESS_TOKEN_MAX_PER_USER,
              busy: this.busy, action: () => this.apply('add') })
            Heading({ title: '已生成', hint: this.tokens.length + ' / ' + ACCESS_TOKEN_MAX_PER_USER })
            ForEach(this.tokens, (item: AccessToken) => {
              this.tokenCard(item)
            }, (item: AccessToken) => item.id)
          }
        }.padding(18).width('100%').constraintSize({ maxWidth: 750 }).alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
