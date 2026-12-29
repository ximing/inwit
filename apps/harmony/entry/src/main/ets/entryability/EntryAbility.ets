import { hilog } from '@kit.PerformanceAnalysisKit'
import { UIAbility } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { preferences } from '@kit.ArkData'
import { safePreset } from '../core/Engine'
import { setAppearance } from '../core/Appearance'

export default class EntryAbility extends UIAbility {
  private currentStage: window.WindowStage | null = null

  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      const store = preferences.getPreferencesSync(this.context, { name: 'inwit' })
      setAppearance(this.context, store.getSync('theme', 'system') as string)
      AppStorage.setOrCreate('readingPreset', safePreset(store.getSync('readingPreset', 1) as number))
    } catch {
      // Preferences are optional. A storage failure must not block login.
      AppStorage.setOrCreate('theme', 'system')
    }
    this.currentStage = stage
    this.showWorkspace(stage)
  }

  onWindowStageDestroy(): void { this.currentStage = null }

  private async showWorkspace(stage: window.WindowStage, retry: boolean = true): Promise<void> {
    if (stage !== this.currentStage) return
    try {
      await stage.loadContent('pages/Index')
    } catch {
      if (retry) setTimeout(() => this.showWorkspace(stage, false), 300)
      else hilog.error(0x0001, 'Inwit', 'Unable to load application window')
    }
  }

  onForeground(): void {
    AppStorage.setOrCreate('foreground', true)
  }

  onBackground(): void {
    AppStorage.setOrCreate('foreground', false)
  }
}
