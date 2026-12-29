import { bundleManager, common } from '@kit.AbilityKit'
import { Space, message, Frame } from '../core/Space'
import { saveAppearance } from '../core/Appearance'
import { uploadAvatar } from '../core/Media'
import { updateMe, getMe } from '../generated/api'
import { Action, BODY, Field, Glyph, Heading, INK, LINE, LineItem, MUTED, RED, SURFACE, TopBar, WASH, Pill } from '../ui/Elements'

function versionLabel(): string {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT)
    return 'Inwit   ·   HarmonyOS  ' + info.versionName
  } catch {
    return 'Inwit   ·   HarmonyOS'
  }
}

function themeName(theme: string): string {
  return theme === 'dark' ? '深色' : theme === 'light' ? '浅色' : '跟随系统'
}

@Component
struct Portrait {
  @Consume app: Space
  side: number = 64

  build() {
    Stack() {
      Text((this.app.user?.displayName || this.app.user?.email || 'I').slice(0, 1).toUpperCase())
        .fontSize(this.side * 0.38).fontWeight(FontWeight.Bold).fontColor(RED)
      if (this.app.user?.avatarUrl) {
        Image(this.app.user!.avatarUrl!).width(this.side).height(this.side).objectFit(ImageFit.Cover)
      }
    }.width(this.side).height(this.side).borderRadius(this.side / 2).backgroundColor(WASH).clip(true)
  }
}

@Component
export struct Me {
  @Consume app: Space
  @StorageLink('theme') theme: string = 'system'

  aboutToAppear(): void {
    getMe().then(user => { if (user.id === this.app.user?.id) this.app.user = user }).catch(() => {})
  }

  @Builder
  private profile() {
    Row({ space: 14 }) {
      Portrait()
      Column({ space: 6 }) {
        Text(this.app.user?.displayName || '个人资料').fontColor(INK).fontSize(20).fontWeight(FontWeight.Bold)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.app.user?.email || '').fontSize(13).fontColor(MUTED).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      Glyph($r('app.media.ic_chevron_right'), 18, MUTED)
    }.padding(16).width('100%').backgroundColor(SURFACE).borderRadius(20).onClick(() => this.app.open('profile'))
  }

  @Builder
  private study() {
    Column() {
      LineItem({ title: '记忆', detail: '记忆集合和整理记录', icon: $r('app.media.ic_brain'),
        action: () => this.app.open('memory') })
      LineItem({ title: '回收站', detail: '30 天内可恢复文档、卡片和批注', icon: $r('app.media.ic_trash2'),
        action: () => this.app.open('archive') })
      LineItem({ title: '复习设置', icon: $r('app.media.ic_sliders_horizontal'), action: () => this.app.open('reviewSettings') })
      LineItem({ title: '外观', value: themeName(this.theme), icon: $r('app.media.ic_palette'),
        action: () => this.app.open('appearance') })
    }.padding({ left: 16, right: 16 }).width('100%').backgroundColor(SURFACE).borderRadius(18)
  }

  @Builder
  private services() {
    Column() {
      LineItem({ title: '模型配置', icon: $r('app.media.ic_circuit_board'), action: () => this.app.open('models') })
      LineItem({ title: '文档解析', detail: '扫描版 PDF 的文字识别', icon: $r('app.media.ic_scan_text'),
        action: () => this.app.open('ocr') })
      LineItem({ title: '接口令牌', detail: '脚本调用和使用记录', icon: $r('app.media.ic_key_round'),
        action: () => this.app.open('tokens') })
    }.padding({ left: 16, right: 16 }).width('100%').backgroundColor(SURFACE).borderRadius(18)
  }

  build() {
    Column() {
      TopBar({ title: '我的', back: false, rightIcon: $r('app.media.ic_pencil'), rightLabel: '编辑个人资料',
        right: () => this.app.open('profile') })
      Scroll() {
        Column({ space: 14 }) {
          this.profile()
          if (this.app.wide) {
            Row({ space: 16 }) {
              Column() { this.study() }.layoutWeight(1)
              Column() { this.services() }.layoutWeight(1)
            }.alignItems(VerticalAlign.Top).width('100%')
          } else {
            this.study()
            this.services()
          }
          Action({ label: '退出登录', icon: $r('app.media.ic_log_out'), primary: false, action: () => {
            this.app.ask('退出登录？', '下次在这台设备上打开 Inwit 时需要重新登录。', '退出', () => this.app.logout())
          } })
          Text(versionLabel()).fontSize(12).fontColor(MUTED).padding(8)
        }.width('100%').padding({ left: 18, right: 18, bottom: 24 }).constraintSize({ maxWidth: 980 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}

@Component
export struct AppearancePage {
  @Consume app: Space
  @StorageLink('theme') theme: string = 'system'

  private async choose(name: string): Promise<void> {
    try {
      await saveAppearance(this.getUIContext().getHostContext() as common.UIAbilityContext, name)
    } catch (e) { this.app.notify(message(e as Error)) }
  }

  @Builder
  private option(mode: string, icon: Resource) {
    LineItem({ title: themeName(mode), value: this.theme === mode ? '已选择' : '', icon: icon, arrow: false,
      action: () => this.choose(mode) })
  }

  build() {
    Column() {
      TopBar({ title: '外观' })
      Column({ space: 12 }) {
        Row({ space: 14 }) {
          Image($r('app.media.startIcon')).width(48).height(48)
          Column({ space: 5 }) {
            Text('间隔效应与长期记忆').fontColor(INK).fontSize(17).fontWeight(FontWeight.Medium)
            Text('认知科学  ·  4 张卡片').fontSize(13).fontColor(MUTED)
          }.alignItems(HorizontalAlign.Start)
        }.padding(18).borderRadius(18).width('100%').backgroundColor(SURFACE)
        this.option('system', $r('app.media.ic_monitor'))
        this.option('light', $r('app.media.ic_sun'))
        this.option('dark', $r('app.media.ic_moon'))
      }.padding(18).width('100%').constraintSize({ maxWidth: 600 })
    }.height('100%').width('100%')
  }
}

@Component
export struct ProfilePage {
  @Consume app: Space
  frame: Frame = new Frame('', '', '', 0)
  @State nickname: string = ''
  @State email: string = ''
  @State error: string = ''
  @State busy: boolean = false

  aboutToAppear(): void {
    this.nickname = this.app.user?.displayName || ''
    this.email = this.app.user?.email || ''
    this.app.guard(this.frame.key, () => {
      if (this.busy) return
      if (this.nickname !== (this.app.user?.displayName || '') || this.email !== this.app.user?.email) {
        this.app.ask('放弃修改？', '用户名和邮箱的修改尚未保存。', '放弃', () => this.app.finish(this.frame.key))
      } else this.app.finish(this.frame.key)
    })
  }

  private async save(avatar: boolean): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = ''
    try {
      const user = avatar ? await uploadAvatar(this.getUIContext().getHostContext() as common.UIAbilityContext) :
        await updateMe({ displayName: this.nickname.trim() || undefined, email: this.email.trim() })
      if (user && user.id === this.app.user?.id) {
        this.app.user = user
        if (!avatar) this.app.finish(this.frame.key)
        this.app.notify(avatar ? '头像已更新' : '个人资料已保存')
      }
    } catch (e) { this.error = message(e as Error) }
    finally { this.busy = false }
  }

  build() {
    Column() {
      TopBar({ title: '个人资料' })
      Scroll() {
        Column({ space: 18 }) {
          Portrait({ side: 88 })
          Pill({ label: '从相册更换头像', icon: $r('app.media.ic_image'), action: () => this.save(true) })
          Field({ value: $nickname, label: '用户名', hint: '你的名字', max: 64 })
          Field({ value: $email, label: '登录邮箱', hint: '邮箱', max: 255 })
          if (this.error) { Text(this.error).fontSize(14).fontColor(RED) }
          Action({ label: '保存', busy: this.busy, disabled: !this.email.trim(), action: () => {
            if (this.email.trim() !== this.app.user?.email) {
              this.app.ask('更改登录邮箱？', '将改用 ' + this.email.trim() + ' 登录。', '更改', () => this.save(false))
            } else this.save(false)
          } })
        }.width('100%').padding(22).constraintSize({ maxWidth: 600 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
