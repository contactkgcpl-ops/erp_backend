import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env';

export type StorageProvider = 'R2' | 'LOCAL';

export interface StoredFileResult {
  filePath: string;
  storageProvider: StorageProvider;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

const LOCAL_UPLOAD_ROOT = path.resolve(process.cwd(), 'uploads');
let cachedR2Client: S3Client | null = null;

export function isR2Configured(): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID.trim() &&
      env.R2_ACCESS_KEY_ID.trim() &&
      env.R2_SECRET_ACCESS_KEY.trim() &&
      env.R2_BUCKET_NAME.trim()
  );
}

function getR2Client(): S3Client {
  if (!cachedR2Client) {
    cachedR2Client = new S3Client({
      region: 'auto',
      endpoint: `https://${env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: env.R2_ACCESS_KEY_ID.trim(),
        secretAccessKey: env.R2_SECRET_ACCESS_KEY.trim()
      }
    });
  }
  return cachedR2Client;
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw || 'document').replace(/[^a-zA-Z0-9._-]/g, '_');
  return (base || 'document').slice(0, 120);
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
    const objectKey = `${cleanFolder}/${uniquePrefix}-${cleanName}`;

    if (isR2Configured()) {
      const client = getR2Client();
      await client.send(
        new PutObjectCommand({
          Bucket: env.R2_BUCKET_NAME.trim(),
          Key: objectKey,
          Body: params.buffer,
          ContentType: params.mimeType,
          ContentDisposition: `inline; filename="${cleanName}"`
        })
      );

      return {
        filePath: objectKey,
        storageProvider: 'R2',
        fileName: cleanName,
        mimeType: params.mimeType,
        fileSize: params.buffer.length
      };
    }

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
    download?: boolean;
  }): Promise<string | null> {
    if (!isR2Configured()) return null;
    const cleanName = sanitizeFileName(params.fileName);
    const disposition = params.download ? 'attachment' : 'inline';
    const command = new GetObjectCommand({
      Bucket: env.R2_BUCKET_NAME.trim(),
      Key: params.filePath,
      ResponseContentType: params.mimeType,
      ResponseContentDisposition: `${disposition}; filename="${cleanName}"`
    });
    return getSignedUrl(getR2Client(), command, { expiresIn: 120 });
  }

  static async getFileBuffer(filePath: string, storageProvider: string): Promise<Buffer> {
    if (storageProvider === 'R2') {
      if (!isR2Configured()) {
        const err: any = new Error('Cloudflare R2 credentials are not configured on the server.');
        err.statusCode = 500;
        throw err;
      }
      try {
        const res = await getR2Client().send(
          new GetObjectCommand({
            Bucket: env.R2_BUCKET_NAME.trim(),
            Key: filePath
          })
        );
        if (!res.Body) {
          const err: any = new Error('Document object is empty.');
          err.statusCode = 404;
          throw err;
        }
        const bytes = await res.Body.transformToByteArray();
        return Buffer.from(bytes);
      } catch (err: any) {
        if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NoSuchKey') {
          const notFound: any = new Error('Document file not found in R2 storage.');
          notFound.statusCode = 404;
          throw notFound;
        }
        throw err;
      }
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
    if (storageProvider === 'R2') {
      if (!isR2Configured()) return;
      try {
        await getR2Client().send(
          new DeleteObjectCommand({
            Bucket: env.R2_BUCKET_NAME.trim(),
            Key: filePath
          })
        );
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
