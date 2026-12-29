import { BusinessError } from '@kit.BasicServicesKit'
import { readLocal, replaceLocal } from './LocalFiles'
import { common } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { rcp } from '@kit.RemoteCommunicationKit'
import { fileIo as fs, hash, picker } from '@kit.CoreFileKit'
import { photoAccessHelper } from '@kit.MediaLibraryKit'
import { camera, cameraPicker } from '@kit.CameraKit'
import { image } from '@kit.ImageKit'
import { completeScreenshot, confirmAvatar, initScreenshot, presignAsset, requestAvatarUploadUrl,
  requestExcerptUpload } from '../generated/api'
import { ASSET_IMAGE_MAX_BYTES, ASSET_IMAGE_MIMES, AVATAR_MAX_BYTES, EXCERPT_MAX_BYTES,
  SCREENSHOT_MAX_BYTES, SCREENSHOT_MIMES } from '../generated/constants'
import { User, Document } from '../generated/models'
import { checkFileSize, fileMime, LocalFile, restoreProgress, trustedUpload, Progress, TransferIO } from './Transfer'
import { sessionFence } from './Client'

export async function pickUri(context: common.UIAbilityContext, mode: string): Promise<string> {
  if (mode === 'camera') {
    const photo = await cameraPicker.pick(context, [cameraPicker.PickerMediaType.PHOTO],
      { cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK })
    return photo.resultUri || ''
  }
  if (mode === 'file') {
    const dialog = new picker.DocumentViewPicker(context)
    const files = await dialog.select({ maxSelectNumber: 1,
      fileSuffixFilters: ['文档|.pdf,.docx,.epub,.txt,.md'] })
    return files[0] || ''
  }
  try {
    const gallery = new photoAccessHelper.PhotoViewPicker()
    const result = await gallery.select({ MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE, maxSelectNumber: 1 })
    return result.photoUris[0] || ''
  } catch { throw new Error('无法打开相册，请重新选择') }
}

async function openInput(uri: string): Promise<fs.File> {
  try { return await fs.open(uri, fs.OpenMode.READ_ONLY) }
  catch { throw new Error('无法再访问原文件，请重新选择') }
}

async function closeInput(file: fs.File): Promise<void> {
  try { await fs.close(file) }
  catch { throw new Error('文件关闭失败，请重新选择') }
}

function mediaError(error: Error, fallback: string): Error {
  return (error as BusinessError).code !== undefined ? new Error(fallback) : error
}

export async function inspect(uri: string): Promise<LocalFile> {
  const file = await openInput(uri)
  try {
    const stat = await fs.stat(file.fd)
    const name = file.name
    checkFileSize(stat.size)
    const mime = fileMime(name)
    // Picker URIs need not be file paths. Hash the descriptor in bounded
    // chunks while the provider's read grant is still valid.
    const stream = hash.createHash('sha256')
    const step = 1024 * 1024
    for (let i = 0; i < stat.size; i += step) {
      stream.update(await readBytes(file.fd, i, Math.min(step, stat.size - i)))
    }
    const fingerprint = stream.digest()
    return { uri: uri, name: name, size: stat.size, mime: mime, fingerprint: fingerprint }
  } catch (e) { throw mediaError(e as Error, '无法检查文件，请确认原文件仍然可用') }
  finally { await closeInput(file) }
}

async function readBytes(fd: number, offset: number, length: number): Promise<ArrayBuffer> {
  try {
    if (fs.lseek(fd, offset, fs.WhenceType.SEEK_SET) !== offset) throw new Error('无法定位文件，请重新选择')
    const buffer = new ArrayBuffer(length)
    let read = await fs.read(fd, buffer)
    while (read < length) {
      const tail = new ArrayBuffer(length - read)
      const bytes = await fs.read(fd, tail)
      if (!bytes) throw new Error('文件已更改，请重新选择')
      new Uint8Array(buffer).set(new Uint8Array(tail, 0, bytes), read)
      read += bytes
    }
    return buffer
  } catch (e) { throw mediaError(e as Error, '无法读取文件，请重新选择') }
}

// Signed object storage requests never inherit Inwit headers, cookies or redirects.
export async function putBytes(url: string, bytes: ArrayBuffer, mime: string): Promise<string> {
  if (!trustedUpload(url)) throw new Error('上传地址无效')
  try {
    const session = rcp.createSession()
    try {
      const headers: rcp.RequestHeaders = {}
      if (mime) headers['Content-Type'] = mime
      const request = new rcp.Request(url, 'PUT', headers, bytes)
      request.configuration = { transfer: { autoRedirect: false, timeout: { connectMs: 15000, transferMs: 120000 } },
        processing: { validateResponse: (_response: rcp.Response): boolean => true } }
      const response = await session.fetch(request).catch(() => { throw new Error('上传中断，请检查网络后重试') })
      if (response.statusCode < 200 || response.statusCode >= 300) throw new Error('上传失败（' + response.statusCode + '）')
      const tag = response.headers?.etag || response.headers?.['ETag']
      return Array.isArray(tag) ? (tag[0] || '') : (tag || '')
    } finally { session.close() }
  } catch (e) { throw mediaError(e as Error, '无法连接上传服务，请检查网络后重试') }
}

export class LocalTransfer implements TransferIO {
  private dir: string
  private key: string
  private file: fs.File | null = null
  checkpointFailed: boolean = false
  constructor(context: common.UIAbilityContext, owner: string) {
    this.dir = context.filesDir
    this.key = this.dir + '/import-' + encodeURIComponent(owner) + '.json'
  }

  async open(uri: string): Promise<void> {
    this.file = await openInput(uri)
  }

  async close(): Promise<void> {
    const file = this.file
    this.file = null
    if (file) await closeInput(file)
  }

  read(offset: number, length: number): Promise<ArrayBuffer> { return readBytes(this.file!.fd, offset, length) }
  put(url: string, bytes: ArrayBuffer, mime: string): Promise<string> { return putBytes(url, bytes, mime) }

  async restore(): Promise<Progress | null> {
    const raw = await readLocal(this.key)
    return raw === null ? null : restoreProgress(raw)
  }

  async checkpoint(value: Progress | null): Promise<void> {
    try {
      if (value && !value.file.fingerprint) throw new Error('无法确认文件内容')
      await replaceLocal(this.key, value ? JSON.stringify(value) : null)
      this.checkpointFailed = false
    } catch { this.checkpointFailed = true }
  }
}

class Photo {
  bytes: ArrayBuffer
  mime: string
  constructor(bytes: ArrayBuffer, mime: string) { this.bytes = bytes; this.mime = mime }
}

// Keep supported photos unchanged. Decode HEIF and reduce oversized camera images before upload.
async function photoData(uri: string, max: number, editor: boolean = false): Promise<Photo> {
  const file = await openInput(uri)
  try {
    const source = image.createImageSource(file.fd)
    try {
      const info = await source.getImageInfo()
      const size = (await fs.stat(file.fd)).size
      const allowed = editor ? ASSET_IMAGE_MIMES : SCREENSHOT_MIMES
      if (size > 0 && size <= max && allowed.includes(info.mimeType)) {
        return new Photo(await readBytes(file.fd, 0, size), info.mimeType)
      }
      const scale = Math.min(1, 3072 / Math.max(info.size.width, info.size.height))
      const pixels = await source.createPixelMap({ desiredSize: {
        width: Math.max(1, Math.round(info.size.width * scale)), height: Math.max(1, Math.round(info.size.height * scale))
      } })
      const packer = image.createImagePacker()
      try {
        for (let quality = 92; quality >= 52; quality -= 20) {
          const bytes = await packer.packToData(pixels, { format: 'image/jpeg', quality: quality })
          if (bytes.byteLength <= max) return new Photo(bytes, 'image/jpeg')
        }
        throw new Error('图片太大，请裁剪后再试')
      } finally {
        try { await packer.release() } finally { await pixels.release() }
      }
    } finally { await source.release() }
  } catch (e) { throw mediaError(e as Error, '图片解码失败，请换一张图片后重试') }
  finally { await closeInput(file) }
}

export async function uploadAvatar(context: common.UIAbilityContext): Promise<User | null> {
  const ensure = sessionFence()
  const uri = await pickUri(context, 'album')
  if (!uri) return null
  const photo = await photoData(uri, AVATAR_MAX_BYTES)
  ensure()
  const signed = await requestAvatarUploadUrl({ contentType: photo.mime, sizeBytes: photo.bytes.byteLength })
  await putBytes(signed.uploadUrl, photo.bytes, photo.mime)
  ensure()
  return await confirmAvatar({ key: signed.key })
}

export async function uploadAsset(context: common.UIAbilityContext): Promise<string> {
  const ensure = sessionFence()
  const uri = await pickUri(context, 'album')
  if (!uri) return ''
  const photo = await photoData(uri, ASSET_IMAGE_MAX_BYTES, true)
  ensure()
  const signed = await presignAsset({ kind: 'image', contentType: photo.mime, sizeBytes: photo.bytes.byteLength })
  await putBytes(signed.uploadUrl, photo.bytes, photo.mime)
  ensure()
  return signed.assetSrc
}

export async function uploadExcerpt(id: string, base64: string, mime: string): Promise<string> {
  const bytes = new util.Base64Helper().decodeSync(base64)
  if (bytes.byteLength > EXCERPT_MAX_BYTES) throw new Error('摘录超过 5 MB，请缩小选区')
  const signed = await requestExcerptUpload(id, { contentType: mime, sizeBytes: bytes.byteLength })
  await putBytes(signed.uploadUrl, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), mime)
  return signed.key
}

export class Screenshot {
  private id: string = ''
  private sent: boolean = false
  private signedUrl: string = ''
  private ensure: () => void = sessionFence()

  async upload(uri: string, title: string, topic: string): Promise<Document> {
    this.ensure()
    if (!this.sent) {
      const photo = await photoData(uri, SCREENSHOT_MAX_BYTES)
      this.ensure()
      if (!this.id) {
        if (photo.mime !== 'image/png' && photo.mime !== 'image/jpeg' && photo.mime !== 'image/webp') {
          throw new Error('图片格式暂不支持')
        }
        const init = await initScreenshot({ title: title.trim() || undefined, topicId: topic || undefined,
          contentType: photo.mime, sizeBytes: photo.bytes.byteLength })
        this.id = init.document.id
        this.signedUrl = init.uploadUrl
      }
      await putBytes(this.signedUrl, photo.bytes, photo.mime)
      this.sent = true
    }
    this.ensure()
    return await completeScreenshot(this.id)
  }
}
