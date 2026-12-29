import { Space, message } from '../core/Space'
import { checkModel, modelConfig, options, preset, presetUrl, providerLabel, saveOcr } from '../core/Settings'
import { deleteLlmConfig, getOcrConfig, listLlmConfigs, setDefaultLlmConfig } from '../generated/api'
import { LLM_PROVIDERS, OCR_DEFAULT_MODEL } from '../generated/constants'
import { LlmConfig, OcrConfig } from '../generated/models'
import { ACCENT, Action, BODY, Field, GREEN, Heading, Hint, INK, LineItem, MUTED, Pill, RED, SURFACE,
  TopBar, WASH } from '../ui/Elements'

@Component
export struct ModelsPage {
  @Consume app: Space
  @State configs: LlmConfig[] = []
  @State adding: boolean = false
  @State provider: string = 'openai'
  @State model: string = preset('openai')
  @State secret: string = ''
  @State address: string = ''
  @State main: boolean = false
  @State loading: boolean = true
  @State error: string = ''
  @State busy: boolean = false
  @State notice: string = ''
  @State checked: string = ''
  @State result: string = ''
  private scroller: Scroller = new Scroller()

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.secret = '' }

  private async load(): Promise<void> {
    this.loading = true
    this.error = ''
    try {
      this.configs = await listLlmConfigs()
      if (!this.configs.length) this.adding = true
    } catch (e) { this.error = message(e as Error) }
    finally { this.loading = false }
  }

  private choose(provider: string): void {
    if (this.provider === provider) return
    this.provider = provider
    this.model = preset(provider)
    this.address = ''
    this.secret = ''
    this.notice = ''
  }

  private async apply(kind: string, id: string = ''): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.notice = ''
    try {
      if (kind === 'add') {
        await modelConfig(this.provider, this.model, this.secret, this.address, this.main)
        this.secret = ''
        this.address = ''
        this.main = false
        this.adding = false
        this.app.notify('模型已添加')
      } else if (kind === 'test') {
        this.checked = id
        this.result = '测试中…'
        this.result = await checkModel(id)
        return
      } else if (kind === 'delete') {
        await deleteLlmConfig(id)
      } else await setDefaultLlmConfig(id)
      await this.load()
    } catch (e) {
      if (kind === 'test') this.result = message(e as Error)
      else if (kind === 'add') this.notice = message(e as Error)
      else this.app.notify(message(e as Error))
    } finally { this.busy = false }
  }

  @Builder
  private addPanel() {
    Column({ space: 14 }) {
      Heading({ title: '添加模型', link: this.configs.length ? '取消' : '', action: () => {
        this.adding = false
        this.secret = ''
      } })
      Scroll() {
        Row({ space: 7 }) {
          ForEach(LLM_PROVIDERS, (id: string) => {
            Pill({ label: providerLabel(id), selected: this.provider === id, action: () => this.choose(id) })
          }, (id: string) => id)
        }
      }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
      Field({ label: '模型名', hint: preset(this.provider), value: $model, max: 128 })
      if (options(this.provider).length > 1) {
        Scroll() {
          Row({ space: 7 }) {
            ForEach(options(this.provider), (name: string) => {
              Pill({ label: name, selected: name === this.model, action: () => { this.model = name } })
            }, (name: string) => name)
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
      }
      Field({ label: 'API 密钥', value: $secret, secure: true, hint: '输入服务商密钥', max: 512 })
      Field({ label: '服务地址（选填）', value: $address, hint: presetUrl(this.provider), max: 512 })
      Row() {
        Text('设为默认模型').fontColor(INK).fontSize(15)
        Blank()
        Toggle({ type: ToggleType.Switch, isOn: this.main }).selectedColor(ACCENT).onChange((value: boolean) => {
          this.main = value
        })
      }.width('100%')
      Text('密钥将保存到你的 Inwit 账号。留空服务地址时使用服务商默认地址。').fontSize(13).lineHeight(20).fontColor(MUTED)
      if (this.notice) { Text(this.notice).fontSize(13).fontColor(RED) }
      Action({ label: '添加模型', busy: this.busy, disabled: !this.model.trim() || !this.secret.trim(),
        action: () => this.apply('add') })
    }.width('100%').padding(16).borderRadius(18).backgroundColor(SURFACE).enabled(!this.busy)
  }

  @Builder
  private modelBox(item: LlmConfig) {
    Column({ space: 10 }) {
      Row({ space: 9 }) {
        Text(providerLabel(item.provider)).fontSize(14).fontColor(RED)
        if (item.isDefault) { Text('默认').fontSize(12).fontColor(RED).padding(5).backgroundColor(WASH).borderRadius(7) }
      }
      Text(item.model).fontWeight(FontWeight.Medium).fontSize(18).fontColor(INK)
      Text(item.apiKeyPreview).fontFamily('monospace').fontSize(14).fontColor(MUTED)
      if (item.baseUrl) { Text(item.baseUrl).fontSize(13).fontColor(BODY) }
      if (this.checked === item.id) {
        Text(this.result).fontColor(this.result === '连接成功' ? GREEN : RED).fontSize(14).lineHeight(20)
      }
      Scroll() {
        Row({ space: 8 }) {
          Pill({ label: '测试连通', action: () => this.apply('test', item.id) })
          if (!item.isDefault) {
            Pill({ label: '设为默认', action: () => this.apply('default', item.id) })
          }
          Pill({ label: '删除', action: () => this.app.ask('删除模型配置？', item.model, '删除',
            () => this.apply('delete', item.id)) })
        }.enabled(!this.busy)
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start).width('100%')
    }.padding(17).backgroundColor(SURFACE).borderRadius(18).alignItems(HorizontalAlign.Start).width('100%')
  }

  build() {
    Column() {
      TopBar({ title: '模型配置', rightIcon: $r('app.media.ic_plus'), rightLabel: '添加模型', right: () => {
        this.adding = true
        this.scroller.scrollTo({ xOffset: 0, yOffset: 0 })
      } })
      Scroll(this.scroller) {
        Column({ space: 16 }) {
          if (this.loading || this.error) {
            Hint({ loading: this.loading, error: this.error, retry: () => this.load() })
          } else {
            if (this.adding) { this.addPanel() }
            ForEach(this.configs, (item: LlmConfig) => {
              this.modelBox(item)
            }, (item: LlmConfig) => item.id + item.updatedAt + item.isDefault)
          }
        }.padding(17).width('100%').constraintSize({ maxWidth: 700 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}

@Component
export struct OcrPage {
  @Consume app: Space
  @State config: OcrConfig | null = null
  @State loading: boolean = true
  @State busy: boolean = false
  @State model: string = OCR_DEFAULT_MODEL
  @State secret: string = ''
  @State address: string = ''
  @State error: string = ''
  @State result: string = ''

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { this.secret = '' }

  private async load(): Promise<void> {
    this.error = ''
    this.loading = true
    try {
      this.config = await getOcrConfig()
      this.model = this.config?.model || OCR_DEFAULT_MODEL
      this.address = this.config?.baseUrl || ''
    } catch (e) { this.error = message(e as Error) }
    finally { this.loading = false }
  }

  private async save(test: boolean): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.result = ''
    try {
      if (test) this.result = await checkModel('')
      else {
        this.config = await saveOcr(this.secret, this.model, this.address, !!this.config)
        this.model = this.config.model
        this.secret = ''
        this.address = this.config.baseUrl || ''
        this.app.notify('解析设置已保存')
      }
    } catch (e) { this.result = message(e as Error) }
    finally { this.busy = false }
  }

  build() {
    Column() {
      TopBar({ title: '文档解析' })
      Scroll() {
        Column({ space: 16 }) {
          if (this.error || this.loading) {
            Hint({ error: this.error, loading: this.loading, retry: () => this.load() })
          } else {
            Heading({ title: '扫描件文字识别' })
            Text('扫描版 PDF 会使用这里的 OCR 模型提取文字。').fontSize(14).fontColor(BODY).lineHeight(22)
            Field({ value: $model, label: '模型', hint: OCR_DEFAULT_MODEL, max: 128 })
            Field({ value: $secret, label: 'API 密钥', secure: true, max: 512,
              hint: this.config ? this.config.apiKeyPreview + '，留空保留原密钥' : '输入密钥' })
            Field({ value: $address, label: '服务地址（选填）', hint: '留空使用默认地址', max: 512 })
            if (this.result) {
              Text(this.result).fontSize(14).lineHeight(20).fontColor(this.result === '连接成功' ? GREEN : RED)
            }
            Action({ label: '保存', busy: this.busy, disabled: !this.config && !this.secret.trim(),
              action: () => this.save(false) })
            if (this.config) {
              Action({ label: '测试已保存的配置', disabled: this.busy, primary: false, action: () => this.save(true) })
            }
          }
        }.width('100%').padding(20).alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: 640 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
