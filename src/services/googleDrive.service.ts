import { env } from '../config/env';

export interface ParsedDriveMeta {
  url: string;
  resourceId: string;
  kind: 'FOLDER' | 'FILE';
  embedListUrl: string | null;
  embedGridUrl: string | null;
  previewUrl: string | null;
}

export interface DriveLockerItem {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  size: number | null;
  modifiedTime: string | null;
  webViewLink: string | null;
  webContentLink: string | null;
  previewUrl: string | null;
  iconLink: string | null;
  thumbnailLink: string | null;
}

function buildError(message: string, statusCode = 400, field?: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  if (field) err.errors = [{ field, message }];
  return err;
}

const VALID_DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;

/**
 * Validates and normalizes a Google Drive / Google Docs URL into structured metadata.
 * Rejects non-Google hosts or invalid URLs to prevent unsafe iframe/link injection.
 */
export function parseGoogleDriveLink(rawUrl?: string | null): ParsedDriveMeta | null {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw buildError(
      'Please enter a valid Google Drive URL (starting with https://drive.google.com/...).',
      400,
      'clientDriveLink'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw buildError('Google Drive link must use http or https.', 400, 'clientDriveLink');
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'drive.google.com' && host !== 'docs.google.com') {
    throw buildError(
      'Only Google Drive or Google Docs links (drive.google.com / docs.google.com) are allowed.',
      400,
      'clientDriveLink'
    );
  }

  const pathname = parsed.pathname;
  let resourceId: string | null = null;
  let kind: 'FOLDER' | 'FILE' = 'FOLDER';

  const folderMatch = pathname.match(/\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]{10,})/);
  const fileMatch = pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  const docsMatch = pathname.match(
    /\/(?:document|spreadsheets|presentation|forms)\/d\/([a-zA-Z0-9_-]{10,})/
  );
  const queryId = parsed.searchParams.get('id')?.trim() || null;

  if (folderMatch) {
    resourceId = folderMatch[1];
    kind = 'FOLDER';
  } else if (fileMatch) {
    resourceId = fileMatch[1];
    kind = 'FILE';
  } else if (docsMatch) {
    resourceId = docsMatch[1];
    kind = 'FILE';
  } else if (
    (pathname.includes('/folderview') || pathname.includes('/embeddedfolderview') || pathname === '/open') &&
    queryId &&
    VALID_DRIVE_ID_RE.test(queryId)
  ) {
    resourceId = queryId;
    kind = 'FOLDER';
  }

  if (!resourceId || !VALID_DRIVE_ID_RE.test(resourceId)) {
    throw buildError(
      'Could not read the Google Drive Folder/File ID from this link. Paste the full Share link from Google Drive.',
      400,
      'clientDriveLink'
    );
  }

  const normalizedUrl = `https://${host}${pathname}${parsed.search}`;
  const embedListUrl =
    kind === 'FOLDER' ? `https://drive.google.com/embeddedfolderview?id=${resourceId}#list` : null;
  const embedGridUrl =
    kind === 'FOLDER' ? `https://drive.google.com/embeddedfolderview?id=${resourceId}#grid` : null;
  const previewUrl =
    kind === 'FILE'
      ? host === 'docs.google.com'
        ? `https://docs.google.com${pathname.replace(/\/(edit|view).*$/, '/preview')}`
        : `https://drive.google.com/file/d/${resourceId}/preview`
      : null;

  return {
    url: normalizedUrl,
    resourceId,
    kind,
    embedListUrl,
    embedGridUrl,
    previewUrl
  };
}

export function normalizeGoogleDriveLink(rawUrl?: string | null): string | null {
  const meta = parseGoogleDriveLink(rawUrl);
  return meta ? meta.url : null;
}

async function isFolderDescendantOfRoot(
  targetId: string,
  rootId: string,
  apiKey: string
): Promise<boolean> {
  if (targetId === rootId) return true;
  let currentId: string | null = targetId;
  for (let depth = 0; depth < 6 && currentId; depth += 1) {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        currentId
      )}?fields=id,parents&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${encodeURIComponent(
        apiKey
      )}`
    );
    if (!res.ok) return false;
    const json: any = await res.json();
    const parents: string[] = Array.isArray(json.parents) ? json.parents : [];
    if (parents.includes(rootId)) return true;
    currentId = parents[0] || null;
  }
  return false;
}

export class GoogleDriveService {
  static async getDocumentLockerData(rawDriveLink?: string | null, requestedFolderId?: string) {
    const meta = parseGoogleDriveLink(rawDriveLink);
    if (!meta) {
      return {
        configured: false,
        driveLink: null,
        kind: null,
        mode: 'NONE' as const,
        rootFolderId: null,
        currentFolderId: null,
        folderTitle: null,
        openUrl: null,
        embedListUrl: null,
        embedGridUrl: null,
        previewUrl: null,
        items: [] as DriveLockerItem[],
        apiError: null as string | null
      };
    }

    const cleanSubfolder = requestedFolderId?.trim();
    if (cleanSubfolder && !VALID_DRIVE_ID_RE.test(cleanSubfolder)) {
      throw buildError('Invalid Google Drive folder ID.', 400, 'folderId');
    }

    const targetFolderId =
      meta.kind === 'FOLDER' && cleanSubfolder ? cleanSubfolder : meta.resourceId;
    const openUrl =
      meta.kind === 'FOLDER'
        ? `https://drive.google.com/drive/folders/${targetFolderId}`
        : meta.url;
    const embedListUrl =
      meta.kind === 'FOLDER'
        ? `https://drive.google.com/embeddedfolderview?id=${targetFolderId}#list`
        : null;
    const embedGridUrl =
      meta.kind === 'FOLDER'
        ? `https://drive.google.com/embeddedfolderview?id=${targetFolderId}#grid`
        : null;

    const apiKey = env.GOOGLE_DRIVE_API_KEY.trim();
    if (apiKey && meta.kind === 'FOLDER') {
      try {
        if (targetFolderId !== meta.resourceId) {
          const allowed = await isFolderDescendantOfRoot(targetFolderId, meta.resourceId, apiKey);
          if (!allowed) {
            throw buildError('Forbidden: Folder does not belong to your linked Drive root.', 403, 'folderId');
          }
        }

        const [folderMetaRes, filesRes] = await Promise.all([
          fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              targetFolderId
            )}?fields=id,name,mimeType,webViewLink&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${encodeURIComponent(
              apiKey
            )}`
          ),
          fetch(
            `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
              `'${targetFolderId}' in parents and trashed = false`
            )}&orderBy=folder,name&pageSize=100&fields=${encodeURIComponent(
              'files(id,name,mimeType,size,modifiedTime,webViewLink,webContentLink,iconLink,thumbnailLink)'
            )}&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${encodeURIComponent(apiKey)}`
          )
        ]);

        if (filesRes.ok) {
          const folderMetaJson: any = folderMetaRes.ok ? await folderMetaRes.json() : null;
          const filesJson: any = await filesRes.json();
          const rawFiles: any[] = Array.isArray(filesJson.files) ? filesJson.files : [];

          const items: DriveLockerItem[] = rawFiles.map((f) => {
            const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
            return {
              id: f.id,
              name: f.name,
              mimeType: f.mimeType,
              isFolder,
              size: f.size ? Number(f.size) : null,
              modifiedTime: f.modifiedTime || null,
              webViewLink:
                f.webViewLink ||
                (isFolder
                  ? `https://drive.google.com/drive/folders/${f.id}`
                  : `https://drive.google.com/file/d/${f.id}/view`),
              webContentLink: f.webContentLink || null,
              previewUrl: isFolder ? null : `https://drive.google.com/file/d/${f.id}/preview`,
              iconLink: f.iconLink || null,
              thumbnailLink: f.thumbnailLink || null
            };
          });

          return {
            configured: true,
            driveLink: meta.url,
            kind: meta.kind,
            mode: 'API' as const,
            rootFolderId: meta.resourceId,
            currentFolderId: targetFolderId,
            folderTitle: folderMetaJson?.name || 'Shared Google Drive Folder',
            openUrl: folderMetaJson?.webViewLink || openUrl,
            embedListUrl,
            embedGridUrl,
            previewUrl: meta.previewUrl,
            items,
            apiError: null
          };
        }

        const errText = await filesRes.text().catch(() => '');
        return {
          configured: true,
          driveLink: meta.url,
          kind: meta.kind,
          mode: 'EMBED' as const,
          rootFolderId: meta.resourceId,
          currentFolderId: targetFolderId,
          folderTitle: null,
          openUrl,
          embedListUrl,
          embedGridUrl,
          previewUrl: meta.previewUrl,
          items: [] as DriveLockerItem[],
          apiError: errText ? `Google Drive API fallback (${filesRes.status})` : null
        };
      } catch (err: any) {
        if (err?.statusCode === 403 || err?.statusCode === 400) {
          throw err;
        }
        return {
          configured: true,
          driveLink: meta.url,
          kind: meta.kind,
          mode: 'EMBED' as const,
          rootFolderId: meta.resourceId,
          currentFolderId: targetFolderId,
          folderTitle: null,
          openUrl,
          embedListUrl,
          embedGridUrl,
          previewUrl: meta.previewUrl,
          items: [] as DriveLockerItem[],
          apiError: err?.message || 'Unable to query Google Drive API; showing embedded view.'
        };
      }
    }

    return {
      configured: true,
      driveLink: meta.url,
      kind: meta.kind,
      mode: 'EMBED' as const,
      rootFolderId: meta.resourceId,
      currentFolderId: targetFolderId,
      folderTitle: null,
      openUrl,
      embedListUrl,
      embedGridUrl,
      previewUrl: meta.previewUrl,
      items: [] as DriveLockerItem[],
      apiError: null
    };
  }
}
