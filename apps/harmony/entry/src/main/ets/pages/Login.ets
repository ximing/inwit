import { webview } from '@kit.ArkWeb'
import { Space, message } from '../core/Space'
import { API_BASE, request } from '../core/Client'
import { signIn } from '../core/Platform'
import { OidcStatus } from '../generated/models'
import { Action, Field, Glyph, IconButton, INK, BODY, MUTED, RED, PAPER, ACCENT, SURFACE, LINE, WASH } from '../ui/Elements'

const CALLBACK = API_BASE + '/api/auth/me?from=harmony'
const START = API_BASE + '/api/auth/oidc/start?return=' + encodeURIComponent('/api/auth/me?from=harmony')
const ISSUER = 'https://super-agent-auth.aimo.plus/'

@Component
export struct Login {
  @Consume app: Space
  @State email: string = ''
  @State secret: string = ''
  @State mode: string = 'login'
  @State busy: boolean = false
  @State error: string = ''
  @State sso: boolean = false
  @State browser: boolean = false
  private authView: webview.WebviewController = new webview.WebviewController()
  private page: string = ''

  aboutToAppear(): void {
    request<OidcStatus>('/api/auth/oidc/status', { skipAuth: true })
      .then((status: OidcStatus) => { this.sso = status.enabled })
      .catch(() => { this.sso = false })
  }

  aboutToDisappear(): void {
    this.app.guard(0)
  }

  private closeLogin(): void {
    this.browser = false
    this.app.guard(0)
  }

  private choose(mode: string): void {
    this.mode = mode
    this.error = ''
    this.secret = ''
  }

  private async submit(mode: string, secret: string): Promise<void> {
    if (this.busy) return
    if (mode !== 'oidc' && mode !== 'token' && (!this.email.trim().includes('@') || secret.length < 8)) {
      this.error = '请输入邮箱和至少 8 位密码'
      return
    }
    this.busy = true
    this.error = ''
    try {
      const me = await signIn(mode, this.email, secret)
      this.secret = ''
      this.app.enter(me)
    } catch (error) {
      this.error = message(error as Error)
    } finally {
      this.closeLogin()
      this.busy = false
    }
  }

  private async finish(url: string): Promise<void> {
    if (!this.browser || this.busy) return
    if (url.startsWith(API_BASE + '/login')) {
      this.error = '统一登录未完成，请重试或使用邮箱登录'
      this.closeLogin()
      return
    }
    if (url !== CALLBACK) return
    try {
      const cookies = await webview.WebCookieManager.fetchCookie(API_BASE + '/', true)
      if (!this.browser || this.page !== CALLBACK) return
      await this.submit('oidc', cookies)
    } catch {
      this.error = '未能完成统一登录'
      this.closeLogin()
    }
  }

  @Builder
  private identity() {
    Column({ space: 12 }) {
      Row({ space: 4 }) {
        Image($r('app.media.startIcon')).width(45).height(45)
        Text('Inwit').fontColor(INK).fontSize(32).fontWeight(FontWeight.Bold).letterSpacing(-1)
      }.margin({ left: -9 })
      Text('把好奇写下来，记住所学。').fontSize(16).fontColor(BODY)
      Stack() {
        Row().width(126).height(82).backgroundColor($r('app.color.gold_soft'))
          .borderRadius(14).border({ width: 1, color: $r('app.color.gold_line') }).rotate({ angle: -14 })
          .translate({ x: -31, y: -1 })
        Column({ space: 9 }) {
          Row() {
            Glyph($r('app.media.ic_book_open'), 24, RED)
            Blank()
            Glyph($r('app.media.ic_bookmark'), 18, ACCENT)
          }.width('100%')
          Row().width('95%').height(3).backgroundColor(LINE).borderRadius(2)
          Row().width('62%').height(3).backgroundColor(LINE).borderRadius(2)
        }.width(133).height(90).padding(15).borderRadius(14).backgroundColor(SURFACE)
        .border({ width: 1, color: LINE }).alignItems(HorizontalAlign.Start)
        .rotate({ angle: 7 }).translate({ x: 14, y: 8 })
      }.height(150).width(198).margin({ top: 14 }).visibility(this.app.wide ? Visibility.Visible : Visibility.None)
    }.alignItems(HorizontalAlign.Start)
  }

  @Builder
  private form() {
    Column({ space: 14 }) {
      Text(this.mode === 'register' ? '注册账号' : this.mode === 'token' ? '用接口令牌登录' : '欢迎回来')
        .fontSize(25).fontWeight(FontWeight.Bold).fontColor(INK).margin({ bottom: 6 })
      if (this.mode !== 'token') {
        Field({ value: $email, hint: '邮箱', max: 255 })
      } else {
        Text('在 Inwit 设置中创建专用令牌，可随时撤销。').fontSize(14).lineHeight(21).fontColor(BODY)
      }
      Field({ value: $secret, hint: this.mode === 'token' ? '接口令牌' : '密码，至少 8 位', secure: true, max: 128 })
      if (this.error) {
        Text(this.error).fontColor(RED).fontSize(14).lineHeight(20)
      }
      Action({ label: this.mode === 'register' ? '注册并登录' : '登录', busy: this.busy,
        disabled: !this.secret.trim() || (this.mode !== 'token' && !this.email.trim()),
        action: () => { this.submit(this.mode, this.secret) } })
      if (this.sso && this.mode === 'login') {
        Action({ label: '使用统一账号登录', icon: $r('app.media.ic_key_round'), primary: false,
          disabled: this.busy, action: () => { this.error = ''; this.browser = true; this.app.guard(0, () => this.closeLogin()) } })
      }
      Row() {
        Button(this.mode === 'login' ? '注册账号' : '返回登录').fontColor(RED).fontSize(14)
          .padding(0).backgroundColor(Color.Transparent)
          .onClick(() => this.choose(this.mode === 'login' ? 'register' : 'login'))
        Blank()
        if (this.mode !== 'token') {
          Button('接口令牌登录').fontColor(MUTED).fontSize(14).padding(0)
            .backgroundColor(Color.Transparent).onClick(() => this.choose('token'))
        }
      }.width('100%').enabled(!this.busy)
    }.alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: 390 }).width('100%')
  }

  build() {
    Column() {
      if (this.browser) {
        Row() {
          IconButton({ icon: $r('app.media.ic_x'), label: '关闭登录', action: () => { this.closeLogin() } })
          Text('统一账号登录').fontColor(INK).fontSize(17).fontWeight(FontWeight.Medium)
          Blank()
          if (this.busy) { LoadingProgress().width(24).height(24).color(ACCENT) }
        }.width('100%').padding({ left: 6, right: 16 })
        Web({ src: START, controller: this.authView, incognitoMode: true }).width('100%').layoutWeight(1)
          .javaScriptAccess(true).domStorageAccess(true).fileAccess(false)
          .onLoadIntercept((event) => {
            const url = event.data.getRequestUrl()
            return !url.startsWith(API_BASE + '/') && !url.startsWith(ISSUER)
          })
          .onPageBegin(event => { this.page = event?.url || '' })
          .onPageEnd(event => { this.finish(event?.url || '') })
      } else {
        Scroll() {
          if (this.app.wide) {
            Row({ space: 45 }) {
              Column() { this.identity() }.layoutWeight(1)
              Column() { this.form() }.layoutWeight(1)
            }.padding(40).width('100%').constraintSize({ maxWidth: 940 })
          } else {
            Column({ space: 48 }) {
              this.identity()
              this.form()
            }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({ maxWidth: 446 })
            .padding({ left: 28, right: 28, top: 44, bottom: 40 })
          }
        }.width('100%').height('100%').scrollBar(BarState.Off)
      }
    }.height('100%').width('100%').backgroundColor(PAPER)
  }
}
