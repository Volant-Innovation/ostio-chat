import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  MCPQuestion,
  MCPQuestionAnswer,
  MCPQuestionRequest,
  MCPQuestionResponse,
} from 'librechat-data-provider';

/**
 * How long one tool call waits for its person, all its questions together. The wait holds the
 * call, so a process that drains before it stops waits for it too.
 */
export const MCP_QUESTION_WAIT_MS: number = 5 * 60 * 1000;
const POLL_MS = 1000;

/** The shared cache, as far as questions use it. With Redis every process reads the same entries. */
export interface MCPQuestionCache {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttl?: number): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

type OpenQuestion = Omit<MCPQuestion, 'expiresIn'> & { expiresAt: number };
export type MCPQuestionResponses = Record<string, MCPQuestionResponse>;

export interface MCPQuestionAsk {
  userId: string;
  conversationId: string;
  toolName: string;
  requests: Record<string, MCPQuestionRequest>;
  /** How long to wait for the answer. */
  waitMs: number;
  signal?: AbortSignal;
}

export interface MCPQuestions {
  /** Shows the question and waits. Null = nobody answered in time. Throws when `signal` aborts. */
  ask(ask: MCPQuestionAsk): Promise<MCPQuestionResponses | null>;
  /** The person's open questions in the given conversations. */
  list(userId: string, conversationIds: string[]): Promise<MCPQuestion[]>;
  /** Takes an answer. False = no such open question of this person, or not an answer to it. */
  answer(userId: string, answer: MCPQuestionAnswer): Promise<boolean>;
}

/**
 * The open questions of MCP tools, kept in the shared cache.
 *
 * The process that runs the tool call waits here; the browser may reach any process. So the
 * question and its answer are two cache entries:
 *
 *  - the open questions of one conversation. Only the process that runs the conversation writes
 *    it, from its own memory, so parallel tool calls cannot lose each other's question.
 *  - the answer to one question, which any process writes and the waiting one polls.
 *
 * Both expire by themselves. A process that dies leaves a question nobody waits for, and the
 * reader lists questions of running conversations only.
 */
export function createMCPQuestions(
  cache: MCPQuestionCache,
  { pollMs = POLL_MS }: { pollMs?: number } = {},
): MCPQuestions {
  const own = new Map<string, Map<string, OpenQuestion>>();
  const openKey = (userId: string, conversationId: string) =>
    `mcp_questions:${userId}:${conversationId}`;
  const answerKey = (id: string) => `mcp_question_answer:${id}`;

  const publish = async (key: string): Promise<void> => {
    const questions = own.get(key);
    if (!questions?.size) {
      own.delete(key);
      await cache.delete(key);
      return;
    }
    await cache.set(key, [...questions.values()], MCP_QUESTION_WAIT_MS);
  };

  const read = async (userId: string, conversationId: string): Promise<OpenQuestion[]> => {
    const stored = (await cache.get(openKey(userId, conversationId))) as OpenQuestion[] | undefined;
    const now = Date.now();
    return (stored ?? []).filter((question) => question.expiresAt > now);
  };

  return {
    async ask({ userId, conversationId, toolName, requests, waitMs, signal }) {
      const key = openKey(userId, conversationId);
      const id = randomUUID();
      const expiresAt = Date.now() + waitMs;
      const questions = own.get(key) ?? new Map<string, OpenQuestion>();
      own.set(key, questions.set(id, { id, conversationId, toolName, requests, expiresAt }));
      try {
        await publish(key);
        while (Date.now() < expiresAt) {
          const answer = (await cache.get(answerKey(id))) as MCPQuestionResponses | undefined;
          if (answer) {
            return answer;
          }
          await sleep(pollMs, undefined, { signal });
        }
        return null;
      } finally {
        questions.delete(id);
        await Promise.all([publish(key), cache.delete(answerKey(id))]);
      }
    },

    async list(userId, conversationIds) {
      const found = await Promise.all(conversationIds.map((id) => read(userId, id)));
      const now = Date.now();
      return found
        .flat()
        .map(({ expiresAt, ...question }) => ({ ...question, expiresIn: expiresAt - now }));
    },

    async answer(userId, { id, conversationId, responses }) {
      const question = (await read(userId, conversationId)).find((open) => open.id === id);
      if (!question) {
        return false;
      }
      const asked = Object.keys(question.requests);
      const answered = Object.keys(responses);
      if (asked.length !== answered.length || !asked.every((key) => answered.includes(key))) {
        return false;
      }
      if (await cache.get(answerKey(id))) {
        return false;
      }
      await cache.set(answerKey(id), responses, MCP_QUESTION_WAIT_MS);
      return true;
    },
  };
}
