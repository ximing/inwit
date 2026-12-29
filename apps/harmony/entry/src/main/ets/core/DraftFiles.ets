import { fileIo as fs } from '@kit.CoreFileKit'
import { DraftIO } from './Drafts'
import { readLocal, replaceLocal } from './LocalFiles'

export class DraftFiles implements DraftIO {
  private dir: string

  constructor(dir: string) { this.dir = dir }

  async keys(): Promise<string[]> {
    try { return await fs.listFile(this.dir) }
    catch { throw new Error('无法读取本机草稿列表') }
  }

  read(key: string): Promise<string | null> { return readLocal(this.dir + '/' + key) }

  replace(key: string, data: string | null): Promise<void> { return replaceLocal(this.dir + '/' + key, data) }
}
