import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import type { MCPQuestionRequest } from 'librechat-data-provider';
import type { MCPQuestionResponses, MCPQuestions } from './store';
import { MCP_QUESTION_WAIT_MS } from './store';

/**
 * "ASK, THEN RETRY": how a tool asks the person a question through a gateway that speaks MCP
 * 2026-07-28 to its tools and 2025-11-25 to LibreChat.
 *
 * The tool does nothing and answers with its questions. LibreChat shows them, waits, and sends
 * the SAME call again with the answers. The 2025 protocol has no fields for this, so they travel
 * in `_meta` under the gateway's keys. Not in the text: the model reads the text, and must not
 * answer in the person's place.
 *
 * Only for the servers `MCP_QUESTION_SERVERS` names (comma separated). Unset, nothing is sent and
 * nothing is read.
 */
const ELICITATION = 'ai.ostio/elicitation';
const INPUT_REQUIRED = 'ai.ostio/inputRequired';
const INPUT_RESPONSES = 'ai.ostio/inputResponses';
const REQUEST_STATE = 'ai.ostio/requestState';

/** The gateway tool that runs another one, named in its `name` argument. */
const EXECUTE_TOOL = 'ostio__execute_tool';

/** The most questions one tool call may ask, one after the other. */
export const MCP_QUESTION_ROUNDS = 5;

type Meta = Record<string, unknown>;

/** What the exchange reads and replaces of a tool result. */
export interface MCPQuestionResult {
  _meta?: Meta;
  content?: unknown;
  isError?: boolean;
  structuredContent?: unknown;
}

/** Puts questions to the person of one run. Null = nobody answered in time. */
export type MCPQuestionAsker = (question: {
  toolName: string;
  requests: Record<string, MCPQuestionRequest>;
  waitMs: number;
}) => Promise<MCPQuestionResponses | null>;

const choice = z.object({ const: z.string(), title: z.string() });
const field = z.object({
  type: z.enum(['string', 'number', 'integer', 'boolean', 'array']),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
  format: z.string().optional(),
  enum: z.array(z.string()).optional(),
  enumNames: z.array(z.string()).optional(),
  oneOf: z.array(choice).optional(),
  items: z
    .object({
      enum: z.array(z.string()).optional(),
      enumNames: z.array(z.string()).optional(),
      anyOf: z.array(choice).optional(),
    })
    .optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
});

const form = z.object({
  mode: z.literal('form'),
  message: z.string(),
  requestedSchema: z.object({
    type: z.literal('object'),
    properties: z.record(z.string(), field),
    required: z.array(z.string()).optional(),
  }),
});

const isWebAddress = (value: string): boolean => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === 'https:' || url?.protocol === 'http:';
};
const link = z.object({
  mode: z.literal('url'),
  message: z.string(),
  url: z.string().refine(isWebAddress),
});

const inputRequired = z.object({
  inputRequests: z
    .record(z.string(), z.object({ params: z.discriminatedUnion('mode', [form, link]) }))
    .refine((requests) => Object.keys(requests).length > 0),
  requestState: z.string().optional(),
});

/** Whether `MCP_QUESTION_SERVERS` names this server. Read on each call. */
export function isMCPQuestionServer(serverName: string): boolean {
  return (process.env.MCP_QUESTION_SERVERS ?? '')
    .split(',')
    .some((name) => name.trim() === serverName && serverName !== '');
}

/**
 * The asker of one tool call, or undefined when nobody could answer: the switch is off, the run
 * has no browser (a schedule, an API client), or it has no owner.
 */
export function createMCPQuestionAsker({
  getQuestions,
  serverName,
  userId,
  conversationId,
  attended,
  signal,
}: {
  getQuestions: () => MCPQuestions;
  serverName: string;
  userId?: string;
  conversationId?: string | null;
  attended: boolean;
  signal?: AbortSignal;
}): MCPQuestionAsker | undefined {
  if (!attended || !userId || !conversationId || !isMCPQuestionServer(serverName)) {
    return undefined;
  }
  return (question) => getQuestions().ask({ ...question, userId, conversationId, signal });
}

/** The key prefix of the gateway's link to one waiting approval. The card reads it too. */
export const APPROVAL_KEY_PREFIX = 'approval:';

/**
 * The questions in a tool result, or null. A waiting approval is one too: a link to the person's
 * own Approvals page, where they can decide a call of their own key. The yes is given on that
 * page and never in the chat, because an answer is never an approval. `approval` marks it; any
 * other shape of a waiting approval stays the text it is.
 */
function readQuestions(
  result: MCPQuestionResult,
): { requests: Record<string, MCPQuestionRequest>; state?: string; approval: boolean } | null {
  const raw = result._meta?.[INPUT_REQUIRED];
  if (raw == null) {
    return null;
  }
  const parsed = inputRequired.safeParse(raw);
  if (!parsed.success) {
    logger.warn('[MCP] A tool asked a question in a shape this version cannot show');
    return null;
  }
  const requests = Object.fromEntries(
    Object.entries(parsed.data.inputRequests).map(([key, { params }]) => [key, params]),
  );
  const structured = result.structuredContent as { status?: unknown } | null | undefined;
  if (structured?.status !== 'approval_pending') {
    return { requests, state: parsed.data.requestState, approval: false };
  }
  const isLink = Object.entries(requests).every(
    ([key, request]) => key.startsWith(APPROVAL_KEY_PREFIX) && request.mode === 'url',
  );
  return isLink ? { requests, approval: true } : null;
}

/** What the model is told when the chat stops waiting for an approval. The approval stays open. */
const APPROVAL_NOT_NOW =
  'The person closed the approval card, so the call was not made. The approval still waits on their Approvals page. Tell the person. Call the tool again with the same arguments only when the person asks for it.';
const APPROVAL_LATE =
  'The person did not approve the call in time, so the chat stopped waiting and the call was not made. The approval still waits on their Approvals page. Tell the person to approve it there and then to ask you to run the call again. Call the tool again with the same arguments only when the person asks for it.';

/** The result the model gets when the call ends at the question. */
function ended<T extends MCPQuestionResult>(result: T, text: string): T {
  const { [INPUT_REQUIRED]: _asked, ...meta } = result._meta ?? {};
  return {
    ...result,
    _meta: meta,
    content: [{ type: 'text', text }],
    structuredContent: undefined,
    isError: true,
  };
}

function askingTool(toolName: string, toolArguments?: Record<string, unknown>): string {
  const inner = toolArguments?.name;
  return toolName === EXECUTE_TOOL && typeof inner === 'string' ? inner : toolName;
}

/**
 * Runs one tool call, and puts each question it ends in to the person. `call` sends the request
 * with the given `_meta`; it runs once more for each answer.
 */
export async function callWithQuestions<T extends MCPQuestionResult>({
  ask,
  call,
  toolName,
  toolArguments,
}: {
  ask?: MCPQuestionAsker;
  call: (meta?: Meta) => Promise<T>;
  toolName: string;
  toolArguments?: Record<string, unknown>;
}): Promise<T> {
  if (!ask) {
    return call();
  }
  const support: Meta = { [ELICITATION]: { form: {}, url: {} } };
  let meta = support;
  let waitMs = MCP_QUESTION_WAIT_MS;
  for (let round = 0; ; round += 1) {
    const result = await call(meta);
    const asked = readQuestions(result);
    if (!asked) {
      return result;
    }
    if (round === MCP_QUESTION_ROUNDS) {
      return ended(
        result,
        asked.approval
          ? APPROVAL_LATE
          : `The tool asked the person more than ${MCP_QUESTION_ROUNDS} questions in one call, so the call was stopped. Tell the person.`,
      );
    }
    const askedAt = Date.now();
    const responses = await ask({
      toolName: askingTool(toolName, toolArguments),
      requests: asked.requests,
      waitMs,
    });
    waitMs -= Date.now() - askedAt;
    if (!responses) {
      return ended(
        result,
        asked.approval
          ? APPROVAL_LATE
          : 'The tool asked the person a question, and the person did not answer in time. The tool did nothing. Tell the person, and call the tool again only when they want it. Do not answer for them.',
      );
    }
    /** "Continue" on the approval card: the plain call is the retry. Still waiting = the card
     *  again; approved = the call runs; rejected = the gateway's refusal reaches the model. */
    if (asked.approval) {
      if (Object.values(responses).some(({ action }) => action !== 'accept')) {
        return ended(result, APPROVAL_NOT_NOW);
      }
      meta = support;
      continue;
    }
    if (asked.state !== undefined) {
      meta = { ...support, [INPUT_RESPONSES]: responses, [REQUEST_STATE]: asked.state };
      continue;
    }
    /** No state = the gateway's own link, e.g. to connect an account. It reads what the person
     *  did there by itself, so the plain call is the retry, and a "no" has nowhere to go. */
    if (Object.values(responses).some(({ action }) => action !== 'accept')) {
      return ended(
        result,
        'The tool needs the person to open a page first, and the person chose not to. The tool did nothing. Do not call it again unless they ask for it.',
      );
    }
    meta = support;
  }
}
