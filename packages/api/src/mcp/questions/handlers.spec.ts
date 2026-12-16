import type { Request, Response } from 'express';
import type { MCPQuestions } from './store';
import { createMCPQuestionHandler, listMCPQuestions } from './handlers';

const questions: jest.Mocked<MCPQuestions> = { ask: jest.fn(), list: jest.fn(), answer: jest.fn() };
const getQuestions = () => questions;

beforeEach(() => jest.resetAllMocks());

describe('createMCPQuestionHandler', () => {
  async function post(body: unknown, user: { id: string } | undefined = { id: 'alice' }) {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const req = { params: { questionId: 'q1' }, body, user };
    await createMCPQuestionHandler({ getQuestions })(
      req as unknown as Request<{ questionId: string }>,
      { status } as unknown as Response,
    );
    return { status: (status.mock.calls as unknown as [number][])[0][0], json };
  }
  const body = {
    conversationId: 'c1',
    responses: { q: { action: 'accept', content: { to: 'bob', copies: 2, tags: ['a'] } } },
  };

  it("takes the signed-in person's answer", async () => {
    questions.answer.mockResolvedValue(true);
    expect((await post(body)).status).toBe(200);
    expect(questions.answer).toHaveBeenCalledWith('alice', { id: 'q1', ...body });
  });

  it('answers 404 when the question is not open, and 500 without the reason when it fails', async () => {
    questions.answer.mockResolvedValue(false);
    expect((await post(body)).status).toBe(404);
    questions.answer.mockRejectedValue(new Error('redis password'));
    const failed = await post(body);
    expect(failed.status).toBe(500);
    expect(failed.json).toHaveBeenCalledWith({ error: 'answer_failed' });
  });

  it('refuses what is not an answer', async () => {
    for (const bad of [
      undefined,
      { responses: body.responses },
      { ...body, responses: { q: { action: 'allow' } } },
      { ...body, responses: { q: { action: 'accept', content: { to: { nested: 1 } } } } },
      { ...body, responses: { q: { action: 'accept', content: { to: 'x'.repeat(20_001) } } } },
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(questions.answer).not.toHaveBeenCalled();
  });
});

describe('listMCPQuestions', () => {
  const input = { getQuestions, userId: 'alice', conversationIds: ['c1'] };
  const open = { id: 'q1', conversationId: 'c1', toolName: 'mail', expiresIn: 5, requests: {} };
  afterEach(() => {
    delete process.env.MCP_QUESTION_SERVERS;
  });

  it('reads nothing while the switch is off or nothing runs', async () => {
    expect(await listMCPQuestions(input)).toEqual({});
    process.env.MCP_QUESTION_SERVERS = 'company';
    expect(await listMCPQuestions({ ...input, conversationIds: [] })).toEqual({});
    expect(questions.list).not.toHaveBeenCalled();
  });

  it('adds the open questions, and never fails the list it is part of', async () => {
    process.env.MCP_QUESTION_SERVERS = 'company';
    questions.list.mockResolvedValue([open]);
    expect(await listMCPQuestions(input)).toEqual({ questions: [open] });
    questions.list.mockResolvedValue([]);
    expect(await listMCPQuestions(input)).toEqual({});
    questions.list.mockRejectedValue(new Error('down'));
    expect(await listMCPQuestions(input)).toEqual({});
  });
});
