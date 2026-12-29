import { common, ConfigurationConstant } from '@kit.AbilityKit'
import { preferences } from '@kit.ArkData'

export function setAppearance(context: common.UIAbilityContext, theme: string): void {
  AppStorage.setOrCreate('theme', theme)
  const mode = theme === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK :
    (theme === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT :
      ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET)
  context.getApplicationContext().setColorMode(mode)
}

export async function saveAppearance(context: common.UIAbilityContext, theme: string): Promise<void> {
  const store = preferences.getPreferencesSync(context, { name: 'inwit' })
  await store.put('theme', theme)
  await store.flush()
  setAppearance(context, theme)
}
