import { UIAbility } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { preferences } from '@kit.ArkData'
import { setAppearance } from '../core/Appearance'

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      const store = preferences.getPreferencesSync(this.context, { name: 'inwit' })
      setAppearance(this.context, store.getSync('theme', 'system') as string)
    } catch {
      // Preferences are optional. A storage failure must not block login.
      AppStorage.setOrCreate('theme', 'system')
    }
    stage.loadContent('pages/Index')
  }

  onForeground(): void {
    AppStorage.setOrCreate('foreground', true)
  }

  onBackground(): void {
    AppStorage.setOrCreate('foreground', false)
  }
}
