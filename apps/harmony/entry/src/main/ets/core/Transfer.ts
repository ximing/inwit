import * as api from '../generated/api.js';
import { ApiError, sessionFence } from './Client.js';
import type { Document, ImportCompletePart, ImportInitResponse } from '../generated/models.js';
import { FORMAT_BY_EXT, MIME_BY_FORMAT, MULTIPART_PART_SIZE } from '../generated/constants.js';

export interface LocalFile {
  uri: string;
  name: string;
  size: number;
  mime: string;
  fingerprint: string;
}

export interface Progress {
  file: LocalFile;
  topic: string;
  documentId: string;
  uploadId: string;
  parts: ImportCompletePart[];
  completing?: boolean;
}

export interface TransferIO {
  read(offset: number, size: number): Promise<ArrayBuffer>;
  put(url: string, body: ArrayBuffer, mime: string): Promise<string>;
  checkpoint(data: Progress | null): Promise<void>;
}

export function fileMime(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const format = (FORMAT_BY_EXT as Record<string, string>)[ext];
  const mime = (MIME_BY_FORMAT as Record<string, string>)[format];
  if (!mime || typeof mime !== 'string') throw new Error('请选择 PDF、DOCX、EPUB、TXT 或 Markdown 文件');
  return mime;
}

export function checkFileSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 1 || size > 10000 * MULTIPART_PART_SIZE) {
    throw new Error(size === 0 ? '空文件无法导入' : '文件大小不支持');
  }
}

function uploadedBytes(progress: Progress): number {
  const { file, parts } = progress;
  checkFileSize(file.size);
  const count = Math.ceil(file.size / MULTIPART_PART_SIZE);
  if (!Array.isArray(parts) || parts.length > count || (progress.completing && parts.length !== count)) {
    throw new Error('续传记录不完整，请检查文档状态');
  }
  let total = 0;
  for (const part of parts) {
    if (!part || part.partNumber !== Math.floor(total / MULTIPART_PART_SIZE) + 1 ||
        part.size !== Math.min(file.size - total, MULTIPART_PART_SIZE) ||
        typeof part.etag !== 'string' || !part.etag.trim() || part.etag.length > 200) {
      throw new Error('续传记录不完整，请检查文档状态');
    }
    total += part.size;
  }
  return total;
}

export function restoreProgress(raw: string): Progress {
  try {
    const data = JSON.parse(raw) as Progress;
    if (!data?.file || typeof data.file.name !== 'string' || data.file.mime !== fileMime(data.file.name) ||
        typeof data.file.uri !== 'string' || !data.file.uri || !/^[a-fA-F0-9]{64}$/.test(data.file.fingerprint) ||
        typeof data.topic !== 'string' || typeof data.documentId !== 'string' || !data.documentId ||
        typeof data.uploadId !== 'string' || !data.uploadId ||
        (data.completing !== undefined && typeof data.completing !== 'boolean')) throw new Error();
    uploadedBytes(data);
    return data;
  } catch {
    throw new Error('本机续传记录不完整，请先检查文档是否已经导入');
  }
}

export function sameUpload(record: Progress, file: LocalFile, topic: string): boolean {
  return !!file.fingerprint && file.fingerprint === record.file.fingerprint &&
    record.file.size === file.size && record.file.mime === file.mime && record.topic === topic;
}

export function fileSize(size: number): string {
  return size < 1048576 ? Math.ceil(size / 1024) + ' KB' : (size / 1048576).toFixed(1) + ' MB';
}

export function trustedUpload(url: string): boolean {
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[^\s]+$/.test(url);
}

export class FileTransfer {
  pause = false;
  progress: Progress | null = null;
  private running = false;
  private readonly ensure = sessionFence();

  async upload(file: LocalFile, topic: string, io: TransferIO, changed: (bytes: number) => void): Promise<Document | null> {
    if (this.running) throw new Error('文件正在上传中');
    checkFileSize(file.size);
    if (this.progress && !sameUpload(this.progress, file, topic)) {
      throw new Error('上传进度属于另一份文件，请重新选择');
    }
    this.running = true;
    this.pause = false;
    try {
      this.ensure();
      if (!this.progress) {
        const init: ImportInitResponse = await api.initImport({ filename: file.name, size: file.size,
          mime: file.mime, topicId: topic || undefined });
        this.progress = { documentId: init.documentId, uploadId: init.uploadId, file, topic, parts: [] };
        await io.checkpoint(this.progress);
      }
      const progress = this.progress;
      const { documentId, uploadId, parts } = progress;
      const count = Math.ceil(file.size / MULTIPART_PART_SIZE);
      let total = uploadedBytes(progress);
      changed(total);
      for (let partNumber = parts.length + 1; partNumber <= count; partNumber++) {
        if (this.pause) return null;
        const size = Math.min(file.size - total, MULTIPART_PART_SIZE);
        const chunk = await io.read(total, size);
        if (chunk.byteLength !== size) throw new Error('文件已更改，请重新选择');
        this.ensure();
        if (this.pause) return null;
        const signed = await api.presignImportParts(documentId, { uploadId, partNumbers: [partNumber] });
        const url = signed.parts.find(item => item.partNumber === partNumber)?.url;
        if (!url || !trustedUpload(url)) throw new Error('未取得有效的分片地址');
        const etag = await io.put(url, chunk, '');
        this.ensure();
        if (!etag?.trim() || etag.length > 200) throw new Error('未收到上传回执，可重试本片');
        parts.push({ partNumber, etag, size });
        total += size;
        await io.checkpoint(progress);
        changed(total);
      }
      if (this.pause) return null;
      this.ensure();
      // A timeout does not mean the server rolled back. Mark the ambiguous
      // state before requesting completion: abort would destroy the document.
      progress.completing = true;
      await io.checkpoint(progress);
      this.ensure();
      const saved = await api.completeImport(documentId, { uploadId, parts });
      this.progress = null;
      await io.checkpoint(null);
      return saved;
    } finally {
      this.running = false;
    }
  }

  async abort(): Promise<void> {
    if (!this.progress || this.running) return;
    this.ensure();
    if (this.progress.completing) throw new Error('文件可能已导入，请先检查文档');
    const { documentId, uploadId } = this.progress;
    try {
      await api.abortImport(documentId, { uploadId });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'DOCUMENT_NOT_FOUND')) throw error;
    }
    this.progress = null;
  }
}
