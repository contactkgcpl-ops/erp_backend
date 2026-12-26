import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { MAX_ATTACHMENTS_PER_UPLOAD, MAX_ATTACHMENT_BYTES } from '../utils/attachment';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: MAX_ATTACHMENTS_PER_UPLOAD,
    fileSize: MAX_ATTACHMENT_BYTES
  }
});

/**
 * Parses multipart/form-data file arrays when present, while leaving JSON requests untouched.
 */
export function optionalUploadAttachments(fieldName = 'files') {
  const handler = upload.array(fieldName, MAX_ATTACHMENTS_PER_UPLOAD);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.is('multipart/form-data')) {
      return next();
    }
    handler(req, res, (err: any) => {
      if (!err) return next();
      let message = err.message || 'Invalid file upload.';
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          message = 'Each file must be 5 MB or smaller.';
        } else if (err.code === 'LIMIT_FILE_COUNT') {
          message = `Maximum ${MAX_ATTACHMENTS_PER_UPLOAD} documents allowed per upload.`;
        }
      }
      const wrapped: any = new Error(message);
      wrapped.statusCode = 400;
      wrapped.errors = [{ field: 'attachments', message }];
      return next(wrapped);
    });
  };
}
