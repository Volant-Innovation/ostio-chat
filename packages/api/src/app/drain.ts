import { Router } from 'express';
import { logger } from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import { isShutdownInProgress } from './shutdown';

/**
 * A DRAIN, before a process stops, for a deployment that runs more than one LibreChat
 * process behind a load balancer and replaces them one at a time.
 *
 * A stop (SIGTERM) aborts each generation the process still runs. A drain comes first:
 * the process leaves rotation (`/readyz` answers 503) and refuses NEW generation starts
 * from clients (503 `SERVER_NOT_READY`, which the client retries through the load
 * balancer). Everything else goes on: the controls of a running answer (abort, resume,
 * steering, queued turns) and the process's own trigger deliveries, which reach it over
 * its loopback. The deployment reads the status until nothing is open, then stops the
 * process. Nothing is aborted.
 *
 * The routes answer ONLY a client on the process's own loopback, e.g. `docker exec ...
 * wget http://127.0.0.1:3080/internal/drain`. The TCP peer decides
 * (`req.socket.remoteAddress`), never `req.ip`, which follows `X-Forwarded-For` behind a
 * trusted proxy. Elsewhere the routes answer 404. The trust this gives: a process in the
 * same network namespace (the container itself, a sidecar) and a request the server
 * makes to its own loopback. A deployment where the server fetches client-chosen URLs on
 * its loopback must not enable it.
 *
 * Off unless `LOCAL_DRAIN_API` is enabled: then nothing is mounted and the process
 * behaves as before.
 */

/** What a process still runs, from its generation job manager. */
export type DrainCounts = {
  /** Generation jobs this process owns. */
  ownedJobs: number;
  /** Model calls this process has open, titles and final writes included. */
  openProviderExecutions: number;
  /** Partial answers of disconnected clients still being written. */
  cleanupPending: number;
  /** Background tool tasks whose result is not stored yet. A stop would interrupt them. */
  backgroundTasks: number;
  /** Since start: final writes that failed. Open work cannot show them; this can. */
  failedDrainRecords: number;
};

export type DrainStatus = DrainCounts & {
  draining: boolean;
  /** HTTP requests in progress; event streams, probes and the drain's routes excluded. */
  inFlightRequests: number;
  /** Open event streams. Not work: after the stop the client reconnects elsewhere. */
  observers: number;
  /** Draining, and no job, model call, pending write, background task or request is open. */
  idle: boolean;
};

export type DrainOptions = {
  counts: () => DrainCounts;
  /** Close other admission paths (e.g. background tasks). Called once per drain. */
  onDrain?: () => void;
  /** Reopen them. Called once per undrain. */
  onUndrain?: () => void;
};

export type Drain = {
  isDraining: () => boolean;
  /** Tracks open responses. Mount before every route. */
  tracker: RequestHandler;
  /** `GET|POST /internal/drain`, `POST /internal/undrain`. Mount before every route. */
  router: Router;
  status: () => DrainStatus;
};

export const DRAIN_PATH = '/internal/drain';
export const UNDRAIN_PATH = '/internal/undrain';

/** Probes and the drain's own routes: a reader of the status must not count itself. */
const UNCOUNTED = [/^\/internal\//, /^\/health$/, /^\/livez$/, /^\/readyz$/, /^\/metrics(\/|$)/];

/** The first path segments under `/api/agents/chat` that act on a run that exists. */
const RUN_CONTROLS = new Set(['abort', 'resume', 'steer', 'queued-turns']);

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** True when the TCP peer is this host's loopback. Proxy headers are never read. */
export function isLoopbackPeer(req: Pick<Request, 'socket'>): boolean {
  return LOOPBACK.has(req.socket?.remoteAddress ?? '');
}

/**
 * True for a request, under `/api/agents/chat`, that starts a NEW generation: `POST /`
 * or `POST /:endpoint`, from outside the process. A drain refuses only these. The
 * process's own trigger deliveries come over its loopback and pass, so a delivery never
 * spends an attempt on a 503.
 */
export function isGenerationStart(req: Pick<Request, 'method' | 'path' | 'socket'>): boolean {
  if (req.method !== 'POST' || isLoopbackPeer(req)) {
    return false;
  }
  const segments = req.path.split('/').filter(Boolean);
  if (segments.length === 0) {
    return true;
  }
  return segments.length === 1 && !RUN_CONTROLS.has(segments[0]);
}

const isEventStream = (res: Response): boolean =>
  String(res.getHeader('content-type') ?? '').startsWith('text/event-stream');

export function createDrain({ counts, onDrain, onUndrain }: DrainOptions): Drain {
  let draining = false;
  const open = new Set<Response>();

  const tracker: RequestHandler = (req, res, next) => {
    if (UNCOUNTED.some((path) => path.test(req.path))) {
      next();
      return;
    }
    open.add(res);
    // `close` follows both a finished response and a connection the client dropped.
    res.on('close', () => open.delete(res));
    next();
  };

  const status = (): DrainStatus => {
    const current = counts();
    let observers = 0;
    for (const res of open) {
      if (isEventStream(res)) {
        observers += 1;
      }
    }
    const inFlightRequests = open.size - observers;
    const busy =
      current.ownedJobs +
      current.openProviderExecutions +
      current.cleanupPending +
      current.backgroundTasks +
      inFlightRequests;
    return { draining, ...current, inFlightRequests, observers, idle: draining && busy === 0 };
  };

  const router = Router();
  router.use([DRAIN_PATH, UNDRAIN_PATH], (req, res, next) => {
    if (isLoopbackPeer(req)) {
      next();
      return;
    }
    res.status(404).end();
  });
  router.get(DRAIN_PATH, (_req, res) => {
    res.json(status());
  });
  router.post(DRAIN_PATH, (_req, res) => {
    if (!draining) {
      // Out of rotation first: a failing hook below must not leave the process serving.
      draining = true;
      logger.info('[drain] Draining: out of rotation, new generation starts refused');
      try {
        onDrain?.();
      } catch (error) {
        logger.error('[drain] Closing the other admission paths failed:', error);
        res.status(500).json({ ...status(), error: 'The drain started, but a hook failed' });
        return;
      }
    }
    res.json(status());
  });
  router.post(UNDRAIN_PATH, (_req, res) => {
    // Shutdown dominates: a stopping process never returns to rotation.
    if (isShutdownInProgress()) {
      res.status(409).json({ error: 'Shutdown has begun; the process cannot return to rotation' });
      return;
    }
    if (draining) {
      draining = false;
      logger.info('[drain] Undrained: back in rotation');
      onUndrain?.();
    }
    res.json(status());
  });

  return { isDraining: () => draining, tracker, router, status };
}
