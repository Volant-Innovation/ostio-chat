import type { MCPQuestionResult } from './exchange';
import type { MCPQuestionResponses } from './store';
import { callWithQuestions, createMCPQuestionAsker, MCP_QUESTION_ROUNDS } from './exchange';
import { MCP_QUESTION_WAIT_MS } from './store';

const SUPPORT = { 'ai.ostio/elicitation': { form: {}, url: {} } };
const FORM = {
  method: 'elicitation/create',
  params: {
    mode: 'form',
    message: 'Send it?',
    requestedSchema: {
      type: 'object',
      properties: { choice: { type: 'string', enum: ['YES', 'NO'] } },
      required: ['choice'],
    },
  },
};
const LINK = {
  method: 'elicitation/create',
  params: { mode: 'url', message: 'Connect', url: 'https://console.test/connections' },
};
const asking = (requests: object, requestState?: string): MCPQuestionResult => ({
  isError: true,
  content: [{ type: 'text', text: 'The tool asks the person a question.' }],
  _meta: { 'ai.ostio/inputRequired': { inputRequests: requests, requestState }, kept: 1 },
});
const DONE: MCPQuestionResult = { content: [{ type: 'text', text: 'sent' }] };
const YES: MCPQuestionResponses = { q: { action: 'accept', content: { choice: 'YES' } } };

/** Runs a call whose server gives `results` in order; the last one repeats. */
async function run(results: MCPQuestionResult[], answer: MCPQuestionResponses | null = YES) {
  const call = jest.fn(async (_meta?: Record<string, unknown>) =>
    results.length > 1 ? results.shift()! : results[0],
  );
  const ask = jest.fn(async () => answer);
  const result = await callWithQuestions({ ask, call, toolName: 'mail__send' });
  return { call, ask, result };
}

describe('callWithQuestions', () => {
  it('sends the call as before when nobody can be asked', async () => {
    const call = jest.fn(async () => asking({ q: FORM }, 's1'));
    const result = await callWithQuestions({ call, toolName: 'mail__send' });
    expect(call.mock.calls).toEqual([[]]);
    expect(result._meta).toHaveProperty(['ai.ostio/inputRequired']);
  });

  it('asks, then sends the same call with the answers and the state unchanged', async () => {
    const { call, ask, result } = await run([asking({ q: FORM }, 's1'), DONE]);
    expect(ask).toHaveBeenCalledWith({
      toolName: 'mail__send',
      requests: { q: FORM.params },
      waitMs: MCP_QUESTION_WAIT_MS,
    });
    expect(call.mock.calls.map(([meta]) => meta)).toEqual([
      SUPPORT,
      { ...SUPPORT, 'ai.ostio/inputResponses': YES, 'ai.ostio/requestState': 's1' },
    ]);
    expect(result).toBe(DONE);
  });

  it('takes a decline to the tool: the tool decides what it means', async () => {
    const no: MCPQuestionResponses = { q: { action: 'decline' } };
    const { call } = await run([asking({ q: FORM }, 's1'), DONE], no);
    expect(call.mock.calls[1][0]).toMatchObject({ 'ai.ostio/inputResponses': no });
  });

  it('repeats the plain call after a link of the gateway, which has no state', async () => {
    const { call, result } = await run([asking({ q: LINK }), DONE], { q: { action: 'accept' } });
    expect(call.mock.calls.map(([meta]) => meta)).toEqual([SUPPORT, SUPPORT]);
    expect(result).toBe(DONE);
  });

  it('makes no second call when the person does not open such a link', async () => {
    const { call, result } = await run([asking({ q: LINK })], { q: { action: 'decline' } });
    expect(call).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result.content)).toMatch(/chose not to/);
    expect(result.isError).toBe(true);
  });

  it('tells the model when nobody answers, without the question', async () => {
    const { call, result } = await run([asking({ q: FORM }, 's1')], null);
    expect(call).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result.content)).toMatch(/did not answer in time/);
    expect(JSON.stringify(result)).not.toContain('Send it?');
    expect(result._meta).toEqual({ kept: 1 });
  });

  it('stops a tool that asks without end', async () => {
    const { ask, result } = await run([asking({ q: FORM }, 's1')]);
    expect(ask).toHaveBeenCalledTimes(MCP_QUESTION_ROUNDS);
    expect(JSON.stringify(result.content)).toMatch(/so the call was stopped/);
  });

  it('gives all questions of one call one time together', async () => {
    const now = jest.spyOn(Date, 'now');
    let clock = 0;
    now.mockImplementation(() => clock);
    const waits: number[] = [];
    await callWithQuestions({
      ask: async ({ waitMs }) => {
        waits.push(waitMs);
        clock += 120_000;
        return waits.length < 3 ? YES : null;
      },
      call: async () => asking({ q: FORM }, 's1'),
      toolName: 'mail__send',
    });
    now.mockRestore();
    expect(waits).toEqual([300_000, 180_000, 60_000]);
  });

  describe('a call that waits for an approval', () => {
    const APPROVAL = {
      method: 'elicitation/create',
      params: {
        mode: 'url',
        message: 'This call needs an approval before it runs.',
        url: 'https://console.test/approvals?id=a1',
      },
    };
    const parked: MCPQuestionResult = {
      ...asking({ 'approval:a1': APPROVAL }),
      structuredContent: { status: 'approval_pending', approvalId: 'a1' },
    };
    const CONTINUE: MCPQuestionResponses = { 'approval:a1': { action: 'accept' } };

    it('shows the link to the Approvals page, and sends the plain call again on Continue', async () => {
      const { call, ask, result } = await run([parked, DONE], CONTINUE);
      expect(ask).toHaveBeenCalledWith({
        toolName: 'mail__send',
        requests: { 'approval:a1': APPROVAL.params },
        waitMs: MCP_QUESTION_WAIT_MS,
      });
      expect(call.mock.calls.map(([meta]) => meta)).toEqual([SUPPORT, SUPPORT]);
      expect(result).toBe(DONE);
    });

    it('shows the card again while the call still waits', async () => {
      const { call, ask, result } = await run([parked, parked, DONE], CONTINUE);
      expect(ask).toHaveBeenCalledTimes(2);
      expect(call).toHaveBeenCalledTimes(3);
      expect(result).toBe(DONE);
    });

    it('tells the model when the person closes the card, and keeps the approval open', async () => {
      const { call, result } = await run([parked], { 'approval:a1': { action: 'decline' } });
      expect(call).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result.content)).toMatch(/closed the approval card/);
      expect(JSON.stringify(result.content)).toMatch(/still waits on their Approvals page/);
      expect(result.isError).toBe(true);
    });

    it('tells the model to wait for the person when the time is over', async () => {
      const { call, result } = await run([parked], null);
      expect(call).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result.content)).toMatch(/did not approve the call in time/);
      expect(JSON.stringify(result.content)).toMatch(/only when the person asks for it/);
      expect(result._meta).toEqual({ kept: 1 });
    });

    it('stops after the last round with the same words', async () => {
      const { ask, result } = await run([parked], CONTINUE);
      expect(ask).toHaveBeenCalledTimes(MCP_QUESTION_ROUNDS);
      expect(JSON.stringify(result.content)).toMatch(/did not approve the call in time/);
    });

    it('shows no card for a waiting approval in another shape: its text tells the model', async () => {
      const other = { ...asking({ q: LINK }), structuredContent: { status: 'approval_pending' } };
      const { ask, result } = await run([other]);
      expect(ask).not.toHaveBeenCalled();
      expect(result).toBe(other);
    });
  });

  it('shows no question it cannot read, and no link that is not a web address', async () => {
    const script = { ...LINK, params: { ...LINK.params, url: 'javascript:alert(1)' } };
    const nested = {
      ...FORM,
      params: {
        ...FORM.params,
        requestedSchema: { type: 'object', properties: { a: { type: 'object' } } },
      },
    };
    for (const request of [script, nested, {}]) {
      const { ask } = await run([asking({ q: request }, 's1')]);
      expect(ask).not.toHaveBeenCalled();
    }
  });

  it('names the tool that another one runs', async () => {
    const ask = jest.fn(async () => null);
    await callWithQuestions({
      ask,
      call: async () => asking({ q: FORM }, 's1'),
      toolName: 'ostio__execute_tool',
      toolArguments: { name: 'mail__send', arguments: {} },
    });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'mail__send' }));
  });
});

describe('createMCPQuestionAsker', () => {
  const questions = { ask: jest.fn(), list: jest.fn(), answer: jest.fn() };
  const input = {
    getQuestions: () => questions,
    serverName: 'company',
    userId: 'alice',
    conversationId: 'c1',
    attended: true,
  };
  afterEach(() => {
    delete process.env.MCP_QUESTION_SERVERS;
  });

  it('is off without the switch, for another server, and where nobody reads', () => {
    expect(createMCPQuestionAsker(input)).toBeUndefined();
    process.env.MCP_QUESTION_SERVERS = 'ostio, company';
    expect(createMCPQuestionAsker({ ...input, serverName: 'other' })).toBeUndefined();
    expect(createMCPQuestionAsker({ ...input, attended: false })).toBeUndefined();
    expect(createMCPQuestionAsker({ ...input, conversationId: null })).toBeUndefined();
    expect(createMCPQuestionAsker({ ...input, userId: undefined })).toBeUndefined();
  });

  it('asks the person of this run', async () => {
    process.env.MCP_QUESTION_SERVERS = 'ostio, company';
    await createMCPQuestionAsker(input)!({ toolName: 'mail', requests: {}, waitMs: 1 });
    expect(questions.ask).toHaveBeenCalledWith({
      toolName: 'mail',
      requests: {},
      waitMs: 1,
      userId: 'alice',
      conversationId: 'c1',
      signal: undefined,
    });
  });
});
