import { Readable } from 'node:stream';
import { FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import {
  FORWARD_MAX_BYTES,
  UPLOADS_FORWARD_USER_HEADER,
  forwardAttachments,
  forwardName,
  forwardedFileId,
  forwardedFilesNote,
  uploadsForwardUrl,
} from './forward';

const URL_ENV = 'http://gateway:8081/v1/tool-files';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const bytes = Buffer.from('PK\u0003\u0004 a spreadsheet');

const req = { user: { id: 'user-1', email: 'anna@example.com' } } as unknown as ServerRequest;

const file = (over: Partial<IMongoFile> = {}): IMongoFile =>
  ({
    file_id: 'lc-file-1',
    user: 'user-1',
    filename: 'sales.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filepath: '/uploads/user-1/lc-file-1__sales.xlsx',
    source: FileSources.local,
    bytes: bytes.length,
    ...over,
  }) as IMongoFile;

describe('UPLOADS_FORWARD_URL', () => {
  const saved = { url: process.env.UPLOADS_FORWARD_URL, key: process.env.UPLOADS_FORWARD_KEY };
  let fetchImpl: jest.Mock;
  let recordFileForwardedCopy: jest.Mock;
  let getDownloadStream: jest.Mock;
  const deps = () => ({
    getStrategyFunctions: () => ({ getDownloadStream }),
    recordFileForwardedCopy,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => NOW,
  });
  const answer = (status: number, body: unknown) =>
    fetchImpl.mockImplementation(async (_url: URL, init: RequestInit) => {
      // Read the body as the gateway would, so the stream is used.
      await new Response(init.body as BodyInit).arrayBuffer();
      return new Response(JSON.stringify(body), { status });
    });

  beforeEach(() => {
    process.env.UPLOADS_FORWARD_URL = URL_ENV;
    process.env.UPLOADS_FORWARD_KEY = 'sk-shared';
    fetchImpl = jest.fn();
    recordFileForwardedCopy = jest.fn(async () => null);
    getDownloadStream = jest.fn(async () => Readable.from(bytes));
  });
  afterEach(() => {
    for (const [name, value] of [
      ['UPLOADS_FORWARD_URL', saved.url],
      ['UPLOADS_FORWARD_KEY', saved.key],
    ] as const) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('is off when the variable is not set, and sends nothing', async () => {
    delete process.env.UPLOADS_FORWARD_URL;
    expect(uploadsForwardUrl()).toBeNull();
    await forwardAttachments(req, [file()], deps());
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends the user's upload once, names the user, and records the copy on the file", async () => {
    const expiresAt = Math.floor((NOW + 7 * DAY) / 1000);
    let sent: Buffer | null = null;
    fetchImpl.mockImplementation(async (_url: URL, init: RequestInit) => {
      sent = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
      return new Response(
        JSON.stringify({ id: 'file_abcdefghijklmnopqrstuvwx', expires_at: expiresAt }),
        { status: 201 },
      );
    });
    const upload = file();

    await forwardAttachments(req, [upload], deps());

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [target, init] = fetchImpl.mock.calls[0] as [
      URL,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(target.toString()).toBe(`${URL_ENV}?filename=sales.xlsx`);
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe('Bearer sk-shared');
    expect(init.headers[UPLOADS_FORWARD_USER_HEADER]).toBe('anna@example.com');
    expect(sent).toEqual(bytes);
    const copy = { fileId: 'file_abcdefghijklmnopqrstuvwx', expiresAt: new Date(expiresAt * 1000) };
    expect(recordFileForwardedCopy).toHaveBeenCalledWith({ file_id: 'lc-file-1', forwarded: copy });
    expect(forwardedFileId(upload, NOW)).toBe('file_abcdefghijklmnopqrstuvwx');

    // A live copy is not sent again.
    await forwardAttachments(req, [upload], deps());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("never sends another user's file, a text source, a file over the limit, or one with no stored bytes", async () => {
    answer(201, { id: 'file_x', expires_at: NOW / 1000 + 86400 });
    await forwardAttachments(
      req,
      [
        file({ user: 'user-2' } as unknown as Partial<IMongoFile>),
        file({ source: FileSources.text }),
        file({ bytes: FORWARD_MAX_BYTES + 1 }),
        file({ filepath: undefined, storageKey: undefined } as Partial<IMongoFile>),
      ],
      deps(),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends a copy again when it ends within the hour', async () => {
    answer(201, { id: 'file_new', expires_at: (NOW + 7 * DAY) / 1000 });
    const upload = file({
      metadata: { forwarded: { fileId: 'file_old', expiresAt: new Date(NOW + 30 * 60 * 1000) } },
    });
    expect(forwardedFileId(upload, NOW)).toBeNull();
    await forwardAttachments(req, [upload], deps());
    expect(forwardedFileId(upload, NOW)).toBe('file_new');
  });

  it('leaves the file as it was when the gateway refuses, answers nonsense, or cannot be reached', async () => {
    const upload = file();
    for (const failing of [
      () => answer(413, { error: { code: 'over_quota' } }),
      () => answer(201, { id: 42 }),
      () => fetchImpl.mockRejectedValue(new Error('connect ECONNREFUSED')),
    ]) {
      fetchImpl.mockReset();
      failing();
      await forwardAttachments(req, [upload], deps());
    }
    expect(recordFileForwardedCopy).not.toHaveBeenCalled();
    expect(upload.metadata?.forwarded).toBeUndefined();
  });

  it('sends nothing without a key or a user email', async () => {
    delete process.env.UPLOADS_FORWARD_KEY;
    await forwardAttachments(req, [file()], deps());
    process.env.UPLOADS_FORWARD_KEY = 'sk-shared';
    await forwardAttachments(
      { user: { id: 'user-1' } } as unknown as ServerRequest,
      [file()],
      deps(),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('forwardName', () => {
  it("adds the stored type's extension to a converted image, and keeps every other name", () => {
    expect(forwardName({ filename: 'photo.heic', type: 'image/webp' })).toBe('photo.heic.webp');
    expect(forwardName({ filename: 'photo.JPEG', type: 'image/jpeg' })).toBe('photo.JPEG');
    expect(forwardName({ filename: 'beach.png', type: 'image/png' })).toBe('beach.png');
    expect(forwardName({ filename: 'sales.xlsx', type: 'application/vnd.ms-excel' })).toBe(
      'sales.xlsx',
    );
  });
});

describe('forwardedFilesNote', () => {
  it('names each live copy by the file name, and nothing for a file with no copy', () => {
    const live = { fileId: 'file_live', expiresAt: new Date(NOW + DAY) };
    expect(
      forwardedFilesNote(
        [file({ metadata: { forwarded: live } }), file({ filename: 'notes.txt' })],
        NOW,
      ),
    ).toBe('Uploaded file "sales.xlsx", file_id: file_live');
    expect(forwardedFilesNote([file()], NOW)).toBeNull();
  });
});
