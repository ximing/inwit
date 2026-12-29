// Only the temporary Previewer project imports these sample records.
import { DraftIO } from './Drafts'

export class DraftFiles implements DraftIO {
  private readonly data: Map<string, string> = new Map()

  constructor(_dir: string) {
    const prefix = 'inwit-draft-v1-demo@'
    const screen = 'PREVIEW_SCREEN' as string
    if (screen === 'create' || screen === 'drafts') {
      this.data.set(prefix + 'capture.json', '{"owner":"demo","topic":"t","text":"为什么间隔练习有助于长期记忆？","mode":1}')
    }
    if (screen === 'drafts') {
      const titles = ['分散学习与复习时间表', '当换一个环境还能回想起同一句话时，我们到底在提取什么？', '']
      titles.forEach((title: string, i: number) => {
        const key = 'sample-' + i
        this.data.set(prefix + 'editor-' + key + '.json', '{"owner":"demo","key":"' + key + '","title":' +
          JSON.stringify(title) + ',"topic":"t","updated":' + (Date.now() - i * 3600000) +
          ',"content":{"type":"doc","content":[]}}')
      })
    }
  }

  async keys(): Promise<string[]> { return Array.from(this.data.keys()) }
  async read(key: string): Promise<string | null> { return this.data.get(key) || null }
  async replace(key: string, data: string | null): Promise<void> {
    if (data === null) this.data.delete(key)
    else this.data.set(key, data)
  }
}
