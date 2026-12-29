import { asset } from '@kit.AssetStoreKit'
import { util } from '@kit.ArkTS'
import { BusinessError } from '@kit.BasicServicesKit'

const SESSION = 'inwit.harmony.session'

function query(): asset.AssetMap {
  const values: asset.AssetMap = new Map()
  values.set(asset.Tag.ALIAS, new util.TextEncoder().encodeInto(SESSION))
  return values
}

export async function storeSession(value: string): Promise<void> {
  const values = query()
  values.set(asset.Tag.SECRET, new util.TextEncoder().encodeInto(value))
  values.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED)
  values.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
  try {
    await asset.add(values)
  } catch {
    throw new Error('无法保存登录状态，请解锁设备后重试')
  }
}

export async function eraseSession(): Promise<void> {
  try {
    await asset.remove(query())
  } catch (error) {
    if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
      throw new Error('未能清除登录状态，请解锁后重试')
    }
  }
}

export async function savedSession(): Promise<string> {
  const key = query()
  key.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
  try {
    const records = await asset.query(key)
    if (records.length === 0) return ''
    const bytes = records[0].get(asset.Tag.SECRET) as Uint8Array
    return util.TextDecoder.create('utf-8').decodeToString(bytes)
  } catch (error) {
    if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) return ''
    throw new Error('无法读取登录状态，请解锁设备后重试')
  }
}
