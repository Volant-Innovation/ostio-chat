import express from 'express';
import request from 'supertest';
import type { Express, Request } from 'express';
import type { DrainCounts } from './drain';
import { createDrain, isGenerationStart, isLoopbackPeer, DRAIN_PATH, UNDRAIN_PATH } from './drain';

jest.mock('@librechat/data-schemas', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

let mockShutdownInProgress = false;
jest.mock('./shutdown', () => ({
  isShutdownInProgress: () => mockShutdownInProgress,
}));

type Gate = { release: () => void; promise: Promise<void> };
const gate = (): Gate => {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
};

const NONE: DrainCounts = {
  ownedJobs: 0,
  openProviderExecutions: 0,
  cleanupPending: 0,
  backgroundTasks: 0,
  failedDrainRecords: 0,
};

/** An app as `api/server/index.js` mounts it: the drain's routes and count before the rest. */
function appWith(
  counts: Partial<DrainCounts> = {},
  { peer, onDrain = jest.fn() }: { peer?: string; onDrain?: jest.Mock } = {},
) {
  const onUndrain = jest.fn();
  const live = { ...NONE, ...counts };
  const drain = createDrain({ counts: () => live, onDrain, onUndrain });
  const app: Express = express();
  if (peer) {
    // The TCP peer a remote client would have; the real one in a test is always loopback.
    app.use((req, _res, next) => {
      Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
      next();
    });
  }
  app.get('/readyz', (_req, res) => {
    res.status(drain.isDraining() ? 503 : 200).end();
  });
  app.use(drain.router);
  app.use(drain.tracker);
  const held = gate();
  app.get('/api/slow', async (_req, res) => {
    await held.promise;
    res.json({ ok: true });
  });
  app.get('/api/stream', async (_req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.flushHeaders();
    await held.promise;
    res.end();
  });
  app.get('/api/fast', (_req, res) => {
    res.json({ ok: true });
  });
  return { app, drain, live, onDrain, onUndrain, held };
}

const status = async (app: Express) => (await request(app).get(DRAIN_PATH).expect(200)).body;
const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

describe('isLoopbackPeer', () => {
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('admits the loopback peer %s', (address) => {
    expect(isLoopbackPeer({ socket: { remoteAddress: address } } as Request)).toBe(true);
  });

  it.each(['172.19.0.5', '10.0.0.2', '::ffff:172.19.0.5', '', undefined])(
    'refuses the peer %s',
    (address) => {
      expect(isLoopbackPeer({ socket: { remoteAddress: address } } as Request)).toBe(false);
    },
  );
});

describe('isGenerationStart', () => {
  const req = (method: string, path: string, peer = '172.19.0.5') =>
    ({ method, path, socket: { remoteAddress: peer } }) as Request;

  it.each(['/', '/agents', '/Ostio'])('is a client POST to %s', (path) => {
    expect(isGenerationStart(req('POST', path))).toBe(true);
  });

  it.each([
    '/abort',
    '/resume',
    '/steer',
    '/steer/cancel',
    '/steer/arm',
    '/queued-turns',
    '/queued-turns/v2',
  ])('is not the run control %s', (path) => {
    expect(isGenerationStart(req('POST', path))).toBe(false);
  });

  it('is not a GET, and not the process own loopback delivery', () => {
    expect(isGenerationStart(req('GET', '/agents'))).toBe(false);
    expect(isGenerationStart(req('POST', '/agents', '127.0.0.1'))).toBe(false);
  });
});

describe('createDrain', () => {
  beforeEach(() => {
    mockShutdownInProgress = false;
  });

  it('answers 404 to every drain route for a peer off the loopback, and changes nothing', async () => {
    const { app, drain, onDrain } = appWith({}, { peer: '172.19.0.5' });
    await request(app).get(DRAIN_PATH).expect(404);
    await request(app).post(DRAIN_PATH).expect(404);
    await request(app).post(UNDRAIN_PATH).expect(404);
    expect(drain.isDraining()).toBe(false);
    expect(onDrain).not.toHaveBeenCalled();
  });

  it('latches a drain once, leaves rotation, and closes the other admission paths once', async () => {
    const { app, drain, onDrain } = appWith();
    await request(app).get('/readyz').expect(200);
    const first = await request(app).post(DRAIN_PATH).expect(200);
    await request(app).post(DRAIN_PATH).expect(200);
    expect(first.body.draining).toBe(true);
    expect(drain.isDraining()).toBe(true);
    expect(onDrain).toHaveBeenCalledTimes(1);
    await request(app).get('/readyz').expect(503);
  });

  it('stays out of rotation and answers 500 when a hook fails', async () => {
    const onDrain = jest.fn(() => {
      throw new Error('boom');
    });
    const { app, drain } = appWith({}, { onDrain });
    const res = await request(app).post(DRAIN_PATH).expect(500);
    expect(res.body.draining).toBe(true);
    expect(drain.isDraining()).toBe(true);
    await request(app).get('/readyz').expect(503);
  });

  it('undrains back into rotation and reopens the other admission paths', async () => {
    const { app, drain, onUndrain } = appWith();
    await request(app).post(DRAIN_PATH).expect(200);
    const back = await request(app).post(UNDRAIN_PATH).expect(200);
    expect(back.body.draining).toBe(false);
    expect(drain.isDraining()).toBe(false);
    expect(onUndrain).toHaveBeenCalledTimes(1);
    await request(app).get('/readyz').expect(200);
  });

  it('refuses to undrain once shutdown has begun', async () => {
    const { app, drain, onUndrain } = appWith();
    await request(app).post(DRAIN_PATH).expect(200);
    mockShutdownInProgress = true;
    await request(app).post(UNDRAIN_PATH).expect(409);
    expect(drain.isDraining()).toBe(true);
    expect(onUndrain).not.toHaveBeenCalled();
  });

  it('is idle only when draining and no job, model call, pending write or request is open', async () => {
    const { app, live, held } = appWith({ ownedJobs: 1 });
    live.ownedJobs = 0;
    // Not draining: never idle, whatever is open.
    expect((await status(app)).idle).toBe(false);

    await request(app).post(DRAIN_PATH).expect(200);
    expect(await status(app)).toMatchObject({ draining: true, inFlightRequests: 0, idle: true });

    for (const key of [
      'ownedJobs',
      'openProviderExecutions',
      'cleanupPending',
      'backgroundTasks',
    ] as const) {
      live[key] = 1;
      expect((await status(app)).idle).toBe(false);
      live[key] = 0;
    }

    // A request in progress holds the drain open until its response ends.
    const slow = request(app)
      .get('/api/slow')
      .then((r) => r.status);
    await tick();
    expect(await status(app)).toMatchObject({ inFlightRequests: 1, idle: false });
    held.release();
    expect(await slow).toBe(200);
    expect(await status(app)).toMatchObject({ inFlightRequests: 0, idle: true });
  });

  it('reports a failed final write, which no open count can show', async () => {
    const { app } = appWith({ failedDrainRecords: 2 });
    await request(app).post(DRAIN_PATH).expect(200);
    expect(await status(app)).toMatchObject({ failedDrainRecords: 2, idle: true });
  });

  it('reports an event stream as an observer, not as work', async () => {
    const { app, held } = appWith();
    await request(app).post(DRAIN_PATH).expect(200);
    const stream = request(app)
      .get('/api/stream')
      .then((r) => r.status);
    await tick();
    expect(await status(app)).toMatchObject({ observers: 1, inFlightRequests: 0, idle: true });
    held.release();
    await stream;
    expect(await status(app)).toMatchObject({ observers: 0 });
  });

  it('counts a request whose client went away only until its connection closes', async () => {
    const { app, held } = appWith();
    await request(app).post(DRAIN_PATH).expect(200);
    await expect(request(app).get('/api/slow').timeout(100)).rejects.toThrow();
    await tick();
    expect(await status(app)).toMatchObject({ inFlightRequests: 0, idle: true });
    held.release();
  });

  it('does not count probes or its own routes', async () => {
    const { app } = appWith();
    await request(app).get('/readyz');
    await request(app).get('/api/fast').expect(200);
    expect((await status(app)).inFlightRequests).toBe(0);
  });
});
