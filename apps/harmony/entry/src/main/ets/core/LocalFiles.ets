import { fileIo as fs } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'

// Store application state behind one replace. A failed or short write leaves
// the last complete checkpoint intact. Never surface device paths in the UI.
export async function readLocal(path: string): Promise<string | null> {
  try {
    if (!await fs.access(path)) return null
    return await fs.readText(path)
  } catch { throw new Error('无法读取本机记录，请稍后重试') }
}

export async function replaceLocal(path: string, data: string | null): Promise<void> {
  const temp = path + '.next'
  try {
    if (data === null) {
      if (await fs.access(temp)) await fs.unlink(temp)
      if (await fs.access(path)) await fs.unlink(path)
      return
    }
    const file = await fs.open(temp, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC)
    try {
      const bytes = new util.TextEncoder().encodeInto(data)
      const body = bytes.buffer as ArrayBuffer
      const buffer = body.byteLength === bytes.byteLength ? body : body.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      if ((await fs.write(file.fd, buffer)) !== bytes.byteLength) throw new Error('写入不完整')
      await fs.fsync(file.fd)
    } finally { await fs.close(file) }
    await fs.rename(temp, path)
  } catch {
    throw new Error(data === null ? '无法清除本机记录' : '无法保存本机记录，请检查可用空间')
  }
}
