import { Readable } from 'node:stream';
import { FileSources, VisionModes } from 'librechat-data-provider';
import type { ServerRequest } from '~/types';
import { UPLOAD_FILE_ID_LABEL, encodeAndFormatImages, showsUploadFileIds } from './image';

const imageBytes = Buffer.from('image-content-bytes');
const content = imageBytes.toString('base64');
const dataUrl = `data:image/png;base64,${content}`;
const file = {
  file_id: 'image-1',
  filepath: 'https://storage.example/image.png',
  storageKey: 'images/user/image.png',
  filename: 'image.png',
  type: 'image/png',
  bytes: imageBytes.length,
  height: 10,
  width: 10,
  source: FileSources.s3,
};
const makeReq = () => ({ body: {}, config: {} }) as ServerRequest;

describe('SHOW_UPLOAD_FILE_IDS', () => {
  const original = process.env.SHOW_UPLOAD_FILE_IDS;
  const getDownloadStream = jest.fn();
  const getStrategyFunctions: jest.MockedFunction<
    Parameters<typeof encodeAndFormatImages>[3]['getStrategyFunctions']
  > = jest.fn();
  const deps = { getStrategyFunctions, httpClient: { get: jest.fn() } };
  const image = { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } };

  beforeEach(() => {
    getDownloadStream.mockImplementation(async () => Readable.from(imageBytes));
    getStrategyFunctions.mockImplementation(() => ({ getDownloadStream }));
  });

  afterEach(() => {
    jest.resetAllMocks();
    if (original === undefined) {
      delete process.env.SHOW_UPLOAD_FILE_IDS;
      return;
    }
    process.env.SHOW_UPLOAD_FILE_IDS = original;
  });

  const encode = (mode?: VisionModes) =>
    encodeAndFormatImages(makeReq(), [file], { provider: 'ostio' }, deps, mode);

  it('sends pixels only when the variable is not set', async () => {
    delete process.env.SHOW_UPLOAD_FILE_IDS;
    expect(showsUploadFileIds()).toBe(false);
    expect((await encode(VisionModes.agents)).image_urls).toEqual([image]);
  });

  it('names the file id before the image in agents mode', async () => {
    process.env.SHOW_UPLOAD_FILE_IDS = 'TRUE';
    expect((await encode(VisionModes.agents)).image_urls).toEqual([
      { type: 'text', text: `${UPLOAD_FILE_ID_LABEL} image-1` },
      image,
    ]);
  });

  it("names the gateway's copy in place of the file id while the copy is live", async () => {
    process.env.SHOW_UPLOAD_FILE_IDS = 'true';
    const forwarded = {
      fileId: 'file_abcdefghijklmnopqrstuvwx',
      expiresAt: new Date(Date.now() + 86_400_000),
    };
    const result = await encodeAndFormatImages(
      makeReq(),
      [{ ...file, metadata: { forwarded } }],
      { provider: 'ostio' },
      deps,
      VisionModes.agents,
    );
    expect(result.image_urls[0]).toEqual({
      type: 'text',
      text: `${UPLOAD_FILE_ID_LABEL} file_abcdefghijklmnopqrstuvwx`,
    });
  });

  it('adds nothing outside agents mode', async () => {
    process.env.SHOW_UPLOAD_FILE_IDS = 'true';
    expect((await encode()).image_urls).toEqual([image]);
  });

  it('keeps the label the gateway video tool expects', () => {
    expect(UPLOAD_FILE_ID_LABEL).toBe('Uploaded image, file_id:');
  });
});
