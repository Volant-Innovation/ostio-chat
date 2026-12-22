import { Readable } from 'node:stream';
import { logger } from '@librechat/data-schemas';
import { FileSources } from 'librechat-data-provider';
import type { TFileForwardedCopy } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest, StrategyFunctions } from '~/types';
import { resolveDownloadPath } from '~/storage/path';

/**
 * `UPLOADS_FORWARD_URL`: a gateway endpoint that keeps a copy of each upload for the user's
 * tools and answers the copy's id (for example `POST /v1/tool-files` of an Ostio gateway).
 * Set, each upload the model is given is sent there once, at the first turn that gives it to
 * the model, and the model reads the copy's id beside the upload. A tool behind the gateway
 * then reads the file by that id. Unset: LibreChat's own behaviour. Read on each call.
 */
export function uploadsForwardUrl(): string | null {
  const url = (process.env.UPLOADS_FORWARD_URL ?? '').trim();
  return url || null;
}

/** The bearer the gateway is called with (`UPLOADS_FORWARD_KEY`). */
function uploadsForwardKey(): string | null {
  const key = (process.env.UPLOADS_FORWARD_KEY ?? '').trim();
  return key || null;
}

/** The header that names the user to the gateway, as the endpoint's own requests do. */
export const UPLOADS_FORWARD_USER_HEADER: string = 'x-claude-gateway-user-email';

/** The words the model reads before a forwarded upload that is not shown as an image. */
export const UPLOADED_FILE_LABEL: string = 'Uploaded file';

/** The largest upload sent: the largest file the gateway's tools read. A larger one stays here only. */
export const FORWARD_MAX_BYTES: number = 100 * 1024 * 1024;

/** How long one send may take. */
const FORWARD_TIMEOUT_MS = 60_000;

/** A copy with less time left than this is sent again, so the id outlasts the turn. */
const RENEW_BEFORE_MS = 60 * 60 * 1000;

/** The longest id taken from the gateway's answer. */
const MAX_ID_LENGTH = 200;

/** The extension the gateway decides a type by, for each image type LibreChat stores. */
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

/**
 * The name the copy is sent under. A converted image keeps the name it was uploaded with
 * (`photo.heic` stored as WebP), and the gateway decides a type by the extension, so the
 * stored type's extension is added when the name does not end with it.
 */
export function forwardName(file: Pick<IMongoFile, 'filename' | 'type'>): string {
  const name = (file.filename ?? '').trim() || 'file';
  const ext = IMAGE_EXTENSIONS[file.type ?? ''];
  if (!ext) {
    return name;
  }
  const lower = name.toLowerCase();
  const matches =
    ext === '.jpg' ? lower.endsWith('.jpg') || lower.endsWith('.jpeg') : lower.endsWith(ext);
  return matches ? name : `${name}${ext}`;
}

/** The id of the file's live copy at `now`, or null when it has none or the copy ends within the hour. */
export function forwardedFileId(
  file: Pick<IMongoFile, 'metadata'> | null | undefined,
  now: number = Date.now(),
): string | null {
  const copy = file?.metadata?.forwarded;
  if (!copy?.fileId) {
    return null;
  }
  const ends = new Date(copy.expiresAt).getTime();
  return Number.isFinite(ends) && ends - now > RENEW_BEFORE_MS ? copy.fileId : null;
}

/** The copy the gateway answered, when the answer is the shape it promises. */
function copyOf(payload: unknown): TFileForwardedCopy | null {
  if (payload == null || typeof payload !== 'object') {
    return null;
  }
  const { id, expires_at } = payload as { id?: unknown; expires_at?: unknown };
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH) {
    return null;
  }
  if (typeof expires_at !== 'number' || !Number.isFinite(expires_at)) {
    return null;
  }
  return { fileId: id, expiresAt: new Date(expires_at * 1000) };
}

export interface ForwardDeps {
  getStrategyFunctions: (source: string) => StrategyFunctions;
  recordFileForwardedCopy: (data: {
    file_id: string;
    forwarded: TFileForwardedCopy;
  }) => Promise<unknown>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Whether this file is one to send: the user's own stored upload, within the size limit,
 * with no live copy yet. Another user's file (an agent's resource, a shared one) is never
 * copied into this user's store.
 */
function needsCopy(req: ServerRequest, file: IMongoFile, now: number): boolean {
  if (!file?.file_id || (!file.filepath && !file.storageKey)) {
    return false;
  }
  if ((file.source ?? FileSources.local) === FileSources.text) {
    return false;
  }
  if (req.user?.id == null || String(file.user) !== String(req.user.id)) {
    return false;
  }
  if (typeof file.bytes === 'number' && file.bytes > FORWARD_MAX_BYTES) {
    return false;
  }
  return forwardedFileId(file, now) === null;
}

/** Send one file and record its copy. A failure is logged by file id and leaves the file as it was. */
async function forwardOne(
  req: ServerRequest,
  file: IMongoFile,
  url: string,
  key: string,
  deps: ForwardDeps,
): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    return;
  }
  const signal = AbortSignal.timeout(FORWARD_TIMEOUT_MS);
  try {
    const { getDownloadStream } = deps.getStrategyFunctions(file.source ?? FileSources.local);
    const stream = await getDownloadStream(req, resolveDownloadPath(file), { signal });
    const target = new URL(url);
    target.searchParams.set('filename', forwardName(file));
    const response = await (deps.fetchImpl ?? fetch)(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/octet-stream',
        [UPLOADS_FORWARD_USER_HEADER]: email,
      },
      body: Readable.toWeb(stream) as unknown as BodyInit,
      duplex: 'half',
      signal,
    } as RequestInit);
    const payload = await response.json().catch(() => null);
    const copy = response.ok ? copyOf(payload) : null;
    if (!copy) {
      logger.warn(
        `[uploads-forward] the gateway kept no copy of file ${file.file_id} (status ${response.status})`,
      );
      return;
    }
    await deps.recordFileForwardedCopy({ file_id: file.file_id, forwarded: copy });
    file.metadata = { ...(file.metadata ?? {}), forwarded: copy };
  } catch (error) {
    logger.warn(
      `[uploads-forward] file ${file.file_id} was not sent: ${error instanceof Error ? error.name : 'error'}`,
    );
  }
}

/**
 * Send each of the user's uploads that has no live copy to `UPLOADS_FORWARD_URL`, and record
 * the copy on the file, in place on the objects given too. A failed send changes nothing: the
 * upload still reaches the model as before, under its own id. Never throws.
 */
export async function forwardAttachments(
  req: ServerRequest,
  files: IMongoFile[] | null | undefined,
  deps: ForwardDeps,
): Promise<void> {
  const url = uploadsForwardUrl();
  const key = uploadsForwardKey();
  if (!url || !key || !files?.length) {
    return;
  }
  const now = (deps.now ?? Date.now)();
  const due = files.filter((file) => needsCopy(req, file, now));
  await Promise.all(due.map((file) => forwardOne(req, file, url, key, deps)));
}

/**
 * The text that names each forwarded upload's copy, for the files the model is not shown as
 * an image (an image's id comes before the image itself). The caller asks
 * `showsUploadFileIds()` first. Null when there is nothing to name.
 */
export function forwardedFilesNote(
  files: IMongoFile[] | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!files?.length) {
    return null;
  }
  const lines = files
    .map((file) => {
      const id = forwardedFileId(file, now);
      return id
        ? `${UPLOADED_FILE_LABEL} ${JSON.stringify(file.filename ?? 'file')}, file_id: ${id}`
        : null;
    })
    .filter((line): line is string => line !== null);
  return lines.length > 0 ? lines.join('\n') : null;
}
