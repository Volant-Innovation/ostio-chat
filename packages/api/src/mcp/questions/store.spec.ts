import type { MCPQuestionCache, MCPQuestionResponses } from './store';
import { createMCPQuestions } from './store';

/** One cache for several processes, as Redis is. Values are copied, as Redis copies them. */
function sharedCache(): MCPQuestionCache & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: async (key) => (entries.has(key) ? JSON.parse(entries.get(key)!) : undefined),
    set: async (key, value) => entries.set(key, JSON.stringify(value)),
    delete: async (key) => entries.delete(key),
  };
}

const request = { mode: 'url' as const, message: 'Open this', url: 'https://mail.test/ok' };
const ask = {
  userId: 'alice',
  conversationId: 'c1',
  toolName: 'mail',
  requests: { q: request },
  waitMs: 2000,
};
const yes: MCPQuestionResponses = { q: { action: 'accept' } };
const fast = { pollMs: 5 };

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('never happened');
}

describe('createMCPQuestions', () => {
  it('shows a question and takes the answer in ANOTHER process', async () => {
    const cache = sharedCache();
    const [runs, serves] = [createMCPQuestions(cache, fast), createMCPQuestions(cache, fast)];
    const waiting = runs.ask(ask);
    const [open] = await until(async () => {
      const list = await serves.list('alice', ['c1']);
      return list.length > 0 ? list : undefined;
    });
    expect(open).toMatchObject({
      conversationId: 'c1',
      toolName: 'mail',
      requests: { q: request },
    });
    expect(open.expiresIn).toBeGreaterThan(0);

    const answer = { id: open.id, conversationId: 'c1', responses: yes };
    expect(await serves.answer('alice', answer)).toBe(true);
    expect(await serves.answer('alice', answer)).toBe(false);
    expect(await waiting).toEqual(yes);
    expect(cache.entries.size).toBe(0);
  });

  it('refuses another person, another conversation and an answer that does not fit', async () => {
    const questions = createMCPQuestions(sharedCache(), fast);
    const stop = new AbortController();
    const waiting = questions.ask({ ...ask, signal: stop.signal }).catch(() => 'stopped');
    const id = await until(async () => (await questions.list('alice', ['c1']))[0]?.id);

    expect(await questions.list('bob', ['c1'])).toEqual([]);
    const answer = { id, conversationId: 'c1', responses: yes };
    expect(await questions.answer('bob', answer)).toBe(false);
    expect(await questions.answer('alice', { ...answer, conversationId: 'c2' })).toBe(false);
    expect(await questions.answer('alice', { ...answer, responses: {} })).toBe(false);
    expect(
      await questions.answer('alice', { ...answer, responses: { other: { action: 'accept' } } }),
    ).toBe(false);

    stop.abort();
    expect(await waiting).toBe('stopped');
    expect(await questions.list('alice', ['c1'])).toEqual([]);
  });

  it('keeps parallel questions of one conversation apart', async () => {
    const questions = createMCPQuestions(sharedCache(), fast);
    const first = questions.ask(ask);
    const second = questions.ask({ ...ask, toolName: 'drive' });
    const open = await until(async () => {
      const list = await questions.list('alice', ['c1']);
      return list.length === 2 ? list : undefined;
    });
    const drive = open.find(({ toolName }) => toolName === 'drive')!;
    const no: MCPQuestionResponses = { q: { action: 'decline' } };
    await questions.answer('alice', { id: drive.id, conversationId: 'c1', responses: no });
    expect(await second).toEqual(no);
    expect((await questions.list('alice', ['c1'])).map(({ toolName }) => toolName)).toEqual([
      'mail',
    ]);
    await questions.answer('alice', {
      id: open.find(({ toolName }) => toolName === 'mail')!.id,
      conversationId: 'c1',
      responses: yes,
    });
    expect(await first).toEqual(yes);
  });

  it('answers null when nobody answers in time, and leaves nothing behind', async () => {
    const cache = sharedCache();
    expect(await createMCPQuestions(cache, fast).ask({ ...ask, waitMs: 20 })).toBeNull();
    expect(cache.entries.size).toBe(0);
  });
});
