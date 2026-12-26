import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../config/env';

export type StorageProvider = 'CLOUDINARY' | 'LOCAL';

export interface StoredFileResult {
  filePath: string;
  storageProvider: StorageProvider;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

const LOCAL_UPLOAD_ROOT = path.resolve(process.cwd(), 'uploads');
let cloudinaryConfigured = false;

function parseCloudinaryUrl(url: string) {
  const match = url.trim().match(/^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)$/i);
  if (!match) return null;
  return {
    api_key: match[1],
    api_secret: match[2],
    cloud_name: match[3]
  };
}

export function isCloudinaryConfigured(): boolean {
  if (
    env.CLOUDINARY_CLOUD_NAME.trim() &&
    env.CLOUDINARY_API_KEY.trim() &&
      env.CLOUDINARY_API_SECRET.trim()
  ) {
    return true;
  }
  return Boolean(parseCloudinaryUrl(env.CLOUDINARY_URL));
}

function ensureCloudinaryConfigured() {
  if (cloudinaryConfigured) return;

  if (
    env.CLOUDINARY_CLOUD_NAME.trim() &&
    env.CLOUDINARY_API_KEY.trim() &&
    env.CLOUDINARY_API_SECRET.trim()
  ) {
    cloudinary.config({
      cloud_name: env.CLOUDINARY_CLOUD_NAME.trim(),
      api_key: env.CLOUDINARY_API_KEY.trim(),
      api_secret: env.CLOUDINARY_API_SECRET.trim(),
      secure: true
    });
    cloudinaryConfigured = true;
    return;
  }

  const parsed = parseCloudinaryUrl(env.CLOUDINARY_URL);
  if (parsed) {
    cloudinary.config({
      cloud_name: parsed.cloud_name,
      api_key: parsed.api_key,
      api_secret: parsed.api_secret,
      secure: true
    });
    cloudinaryConfigured = true;
    return;
  }

  const err: any = new Error('Cloudinary credentials are not configured on the server.');
  err.statusCode = 500;
  throw err;
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw || 'document').replace(/[^a-zA-Z0-9._-]/g, '_');
  return (base || 'document').slice(0, 120);
}

function parseCloudinaryRef(filePath: string, fallbackMime = '') {
  if (filePath.startsWith('image:')) {
    const rest = filePath.slice('image:'.length);
    const ext = path.extname(rest);
    const format = ext.replace('.', '').toLowerCase() || fallbackMime.split('/')[1] || 'png';
    const publicId = ext ? rest.slice(0, -ext.length) : rest;
    return { resourceType: 'image' as const, publicId, format };
  }
  if (filePath.startsWith('raw:')) {
    const publicId = filePath.slice('raw:'.length);
    return { resourceType: 'raw' as const, publicId, format: '' };
  }
  const resourceType = fallbackMime.startsWith('image/') ? ('image' as const) : ('raw' as const);
  return {
    resourceType,
    publicId: filePath,
    format: resourceType === 'image' ? fallbackMime.split('/')[1] || 'png' : ''
  };
}

function resolveSafeLocalPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const fullPath = path.resolve(LOCAL_UPLOAD_ROOT, normalized);
  if (!fullPath.startsWith(LOCAL_UPLOAD_ROOT + path.sep) && fullPath !== LOCAL_UPLOAD_ROOT) {
    const err: any = new Error('Invalid local attachment path.');
    err.statusCode = 400;
    throw err;
  }
  return fullPath;
}

export class StorageService {
  static async uploadFile(params: {
    folder: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<StoredFileResult> {
    const cleanFolder = params.folder.replace(/[^a-zA-Z0-9/_-]/g, '').replace(/^\/+|\/+$/g, '');
    const cleanName = sanitizeFileName(params.fileName);
    const uniquePrefix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

    if (isCloudinaryConfigured()) {
      ensureCloudinaryConfigured();
      const isImage = params.mimeType.startsWith('image/');
      const resourceType = isImage ? 'image' : 'raw';
      const ext = path.extname(cleanName);
      const baseWithoutExt = ext ? cleanName.slice(0, -ext.length) : cleanName;
      const publicIdLeaf = isImage
        ? `${uniquePrefix}-${baseWithoutExt || 'image'}`
        : `${uniquePrefix}-${cleanName}`;

      const result = await new Promise<any>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: `erp-documents/${cleanFolder}`,
            public_id: publicIdLeaf,
            resource_type: resourceType,
            type: 'private',
            overwrite: false
          },
          (err, uploadResult) => {
            if (err || !uploadResult) {
              return reject(err || new Error('Cloudinary upload failed.'));
            }
            return resolve(uploadResult);
          }
        );
        stream.end(params.buffer);
      });

      const storedPath =
        resourceType === 'image'
          ? `image:${result.public_id}${result.format ? `.${result.format}` : ext}`
          : `raw:${result.public_id}`;

      return {
        filePath: storedPath,
        storageProvider: 'CLOUDINARY',
        fileName: cleanName,
        mimeType: params.mimeType,
        fileSize: params.buffer.length
      };
    }

    const objectKey = `${cleanFolder}/${uniquePrefix}-${cleanName}`;
    const diskPath = resolveSafeLocalPath(objectKey);
    await fs.promises.mkdir(path.dirname(diskPath), { recursive: true });
    await fs.promises.writeFile(diskPath, params.buffer);

    return {
      filePath: objectKey,
      storageProvider: 'LOCAL',
      fileName: cleanName,
      mimeType: params.mimeType,
      fileSize: params.buffer.length
    };
  }

  static async getSignedUrl(params: {
    filePath: string;
    fileName: string;
    mimeType: string;
    storageProvider?: string;
    download?: boolean;
  }): Promise<string | null> {
    const provider =
      params.storageProvider || (isCloudinaryConfigured() ? 'CLOUDINARY' : 'LOCAL');

    if (provider === 'CLOUDINARY') {
      if (!isCloudinaryConfigured()) return null;
      ensureCloudinaryConfigured();
      const { resourceType, publicId, format } = parseCloudinaryRef(
        params.filePath,
        params.mimeType
      );
      const expiresAt = Math.floor(Date.now() / 1000) + 120;
      return cloudinary.utils.private_download_url(publicId, format, {
        resource_type: resourceType,
        type: 'private',
        expires_at: expiresAt,
        attachment: Boolean(params.download)
      });
    }

    return null;
  }

  static async getFileBuffer(filePath: string, storageProvider: string): Promise<Buffer> {
    if (storageProvider === 'CLOUDINARY') {
      ensureCloudinaryConfigured();
      const { resourceType, publicId, format } = parseCloudinaryRef(filePath);
      const expiresAt = Math.floor(Date.now() / 1000) + 60;
      const downloadUrl = cloudinary.utils.private_download_url(publicId, format, {
        resource_type: resourceType,
        type: 'private',
        expires_at: expiresAt,
        attachment: false
      });

      const res = await fetch(downloadUrl);
      if (res.status === 404) {
        const notFound: any = new Error('Document file not found in Cloudinary.');
        notFound.statusCode = 404;
        throw notFound;
      }
      if (!res.ok) {
        const err: any = new Error(`Failed to fetch document from Cloudinary (${res.status}).`);
        err.statusCode = 502;
        throw err;
      }
      const arrayBuf = await res.arrayBuffer();
      return Buffer.from(arrayBuf);
    }

    const diskPath = resolveSafeLocalPath(filePath);
    try {
      return await fs.promises.readFile(diskPath);
    } catch {
      const notFound: any = new Error('Document file not found on server storage.');
      notFound.statusCode = 404;
      throw notFound;
    }
  }

  static async deleteFile(filePath: string, storageProvider: string): Promise<void> {
    if (!filePath) return;

    if (storageProvider === 'CLOUDINARY') {
      if (!isCloudinaryConfigured()) return;
      ensureCloudinaryConfigured();
      const { resourceType, publicId } = parseCloudinaryRef(filePath);
      try {
        await cloudinary.uploader.destroy(publicId, {
          resource_type: resourceType,
          type: 'private'
        });
      } catch {
        // Best-effort cleanup
      }
      return;
    }

    try {
      const diskPath = resolveSafeLocalPath(filePath);
      await fs.promises.unlink(diskPath);
    } catch {
      // Ignore already missing files
    }
  }
}
