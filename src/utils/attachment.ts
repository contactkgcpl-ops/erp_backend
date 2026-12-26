import path from 'path';
import { StorageService, StoredFileResult } from '../services/storage.service';

export interface AttachmentInput {
  fileName: string;
  mimeType: string;
  fileSize?: number;
  fileData: string;
}

export interface PreparedAttachmentFile {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}

export const MAX_ATTACHMENTS_PER_UPLOAD = 5;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB per file

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

export const taskAttachmentMetaSelect = {
  id: true,
  fileName: true,
  mimeType: true,
  fileSize: true,
  filePath: true,
  storageProvider: true,
  commentId: true,
  uploadedById: true,
  createdAt: true,
  uploadedBy: { select: { id: true, firstName: true, lastName: true, email: true } }
} as const;

export const projectUpdateAttachmentMetaSelect = {
  id: true,
  fileName: true,
  mimeType: true,
  fileSize: true,
  filePath: true,
  storageProvider: true,
  uploadedById: true,
  createdAt: true,
  uploadedBy: { select: { id: true, firstName: true, lastName: true, email: true } }
} as const;

function buildAttachmentError(message: string) {
  const err: any = new Error(message);
  err.statusCode = 400;
  err.errors = [{ field: 'attachments', message }];
  return err;
}

export function parseBooleanField(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === '0') return false;
  }
  return fallback;
}

function resolveAllowedMime(fileName: string, rawMime?: string): string {
  const trimmed = (rawMime || '').trim().toLowerCase();
  if (ALLOWED_MIME_TYPES.has(trimmed)) return trimmed;
  const ext = path.extname(fileName || '').toLowerCase();
  const mapped = EXT_TO_MIME[ext];
  if (mapped && ALLOWED_MIME_TYPES.has(mapped)) return mapped;
  throw buildAttachmentError(
    `Unsupported file type for "${fileName || 'file'}". Allowed: PDF, PNG, JPG, WEBP, GIF, DOC, DOCX, XLS, XLSX, CSV, TXT.`
  );
}

/**
 * Normalizes uploaded files from either multipart/form-data (Multer) or JSON base64 payloads.
 */
export function prepareAttachmentFiles(
  multerFiles?: Express.Multer.File[],
  jsonAttachments?: unknown
): PreparedAttachmentFile[] {
  const prepared: PreparedAttachmentFile[] = [];

  if (Array.isArray(multerFiles) && multerFiles.length > 0) {
    if (multerFiles.length > MAX_ATTACHMENTS_PER_UPLOAD) {
      throw buildAttachmentError(`Maximum ${MAX_ATTACHMENTS_PER_UPLOAD} documents allowed per upload.`);
    }
    for (const file of multerFiles) {
      const fileName = (file.originalname || 'document').trim();
      const mimeType = resolveAllowedMime(fileName, file.mimetype);
      if (!file.buffer || file.buffer.length === 0) {
        throw buildAttachmentError(`Document "${fileName}" is empty.`);
      }
      if (file.buffer.length > MAX_ATTACHMENT_BYTES) {
        throw buildAttachmentError(`Document "${fileName}" exceeds the 5 MB limit.`);
      }
      prepared.push({ fileName, mimeType, buffer: file.buffer });
    }
    return prepared;
  }

  let parsedJson = jsonAttachments;
  if (typeof parsedJson === 'string' && parsedJson.trim()) {
    try {
      parsedJson = JSON.parse(parsedJson);
    } catch {
      throw buildAttachmentError('Invalid attachments format.');
    }
  }

  if (parsedJson === undefined || parsedJson === null) return [];
  if (!Array.isArray(parsedJson)) {
    throw buildAttachmentError('Attachments must be an array.');
  }
  if (parsedJson.length > MAX_ATTACHMENTS_PER_UPLOAD) {
    throw buildAttachmentError(`Maximum ${MAX_ATTACHMENTS_PER_UPLOAD} documents allowed per upload.`);
  }

  for (let i = 0; i < parsedJson.length; i += 1) {
    const item = parsedJson[i] as Partial<AttachmentInput>;
    const fileName = typeof item?.fileName === 'string' ? item.fileName.trim() : '';
    const fileData = typeof item?.fileData === 'string' ? item.fileData.trim() : '';
    if (!fileName || !fileData) {
      throw buildAttachmentError(`Attachment #${i + 1} is incomplete.`);
    }
    const match = fileData.match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw buildAttachmentError(`Attachment "${fileName}" must be a valid base64 data URI.`);
    }
    const mimeType = resolveAllowedMime(fileName, item?.mimeType || match[1]);
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0) {
      throw buildAttachmentError(`Attachment "${fileName}" is empty.`);
    }
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      throw buildAttachmentError(`Attachment "${fileName}" exceeds the 5 MB limit.`);
    }
    prepared.push({ fileName, mimeType, buffer });
  }

  return prepared;
}

export async function uploadPreparedFiles(
  folder: string,
  files: PreparedAttachmentFile[]
): Promise<StoredFileResult[]> {
  if (files.length === 0) return [];
  const uploaded: StoredFileResult[] = [];
  try {
    for (const f of files) {
      const stored = await StorageService.uploadFile({
        folder,
        fileName: f.fileName,
        mimeType: f.mimeType,
        buffer: f.buffer
      });
      uploaded.push(stored);
    }
    return uploaded;
  } catch (err) {
    await Promise.all(uploaded.map((u) => StorageService.deleteFile(u.filePath, u.storageProvider)));
    throw err;
  }
}

export async function cleanupStoredFiles(files: Array<{ filePath: string; storageProvider: string }>) {
  await Promise.all(files.map((f) => StorageService.deleteFile(f.filePath, f.storageProvider)));
}
