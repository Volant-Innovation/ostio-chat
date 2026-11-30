import { useQuery } from '@tanstack/react-query';

/**
 * Friendly model names for the Ostio endpoint ("GPT 5.1", not `openai/gpt-5.1`).
 *
 * The gateway names every id a client can pick. The chat site forwards
 * `/ostio/model-names` to the gateway's `/v1/model-names`, behind the chat's sign-in gate.
 * Names are labels only: the id stays what LibreChat selects, stores and sends.
 * A failed read (gate off, gateway down, timeout) gives no names, and the picker shows ids.
 */

/** The endpoint's name in librechat.yaml (`endpoints.custom[].name`), in lower case. */
export const OSTIO_ENDPOINT = 'ostio';

/** The chat-site path the reverse proxy forwards to the gateway. */
export const OSTIO_MODEL_NAMES_PATH = '/ostio/model-names';

const TIMEOUT_MS = 1500;

/** The `names` object of the gateway's answer, with string values only. Anything else is `{}`. */
export function parseModelNames(body: unknown): Record<string, string> {
  if (body == null || typeof body !== 'object') {
    return {};
  }
  const names = (body as { names?: unknown }).names;
  if (names == null || typeof names !== 'object') {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [id, name] of Object.entries(names as Record<string, unknown>)) {
    if (typeof name === 'string' && name.trim() !== '') {
      result[id] = name;
    }
  }
  return result;
}

export async function fetchModelNames(): Promise<Record<string, string>> {
  try {
    const response = await fetch(OSTIO_MODEL_NAMES_PATH, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok ? parseModelNames(await response.json()) : {};
  } catch {
    return {};
  }
}

/** The names, read once per page load. */
export function useOstioModelNames(): Record<string, string> {
  const { data } = useQuery(['ostio', 'modelNames'], fetchModelNames, {
    staleTime: Infinity,
    cacheTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return data ?? {};
}

/** True for the endpoint that gets the names. */
export function isOstioEndpoint(endpoint: string | null | undefined): boolean {
  return typeof endpoint === 'string' && endpoint.toLowerCase() === OSTIO_ENDPOINT;
}
