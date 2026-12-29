import { common, ConfigurationConstant } from '@kit.AbilityKit'
import { preferences } from '@kit.ArkData'

export function setAppearance(context: common.UIAbilityContext, theme: string): void {
  const mode = theme === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK :
    (theme === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT :
      ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET)
  try {
    context.getApplicationContext().setColorMode(mode)
    AppStorage.setOrCreate('theme', theme)
  } catch { throw new Error('暂时无法切换外观，请重试') }
}

export async function saveAppearance(context: common.UIAbilityContext, theme: string): Promise<void> {
  try {
    const store = preferences.getPreferencesSync(context, { name: 'inwit' })
    await store.put('theme', theme)
    await store.flush()
  } catch { throw new Error('外观设置未能保存，请检查可用空间') }
  setAppearance(context, theme)
}

export async function storeReading(context: common.UIAbilityContext, preset: number): Promise<void> {
  try {
    const store = preferences.getPreferencesSync(context, { name: 'inwit' })
    await store.put('readingPreset', preset)
    await store.flush()
  } catch { throw new Error('阅读设置未能保存，请检查可用空间') }
}
