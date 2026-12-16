import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import type { MCPQuestion } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import type { MCPQuestions } from './store';
import { getSafeErrorMetadata } from '~/utils/errors';

const MAX_REQUESTS = 10;
const MAX_FIELDS = 50;
const MAX_TEXT = 20_000;

const text = z.string().max(MAX_TEXT);
const value = z.union([text, z.number().finite(), z.boolean(), z.array(text).max(MAX_FIELDS)]);
const atMost = (max: number) => (record: Record<string, unknown>) =>
  Object.keys(record).length <= max;

const answerBody = z.object({
  conversationId: z.string().min(1).max(200),
  responses: z
    .record(
      z.string(),
      z.object({
        action: z.enum(['accept', 'decline', 'cancel']),
        content: z.record(z.string(), value).refine(atMost(MAX_FIELDS)).optional(),
      }),
    )
    .refine(atMost(MAX_REQUESTS)),
});

/** `POST /api/mcp/questions/:questionId`: the person's answer. Their own open question only. */
export function createMCPQuestionHandler({ getQuestions }: { getQuestions: () => MCPQuestions }) {
  return async (
    req: Request<{ questionId: string }> & { user?: { id?: string } },
    res: Response,
  ): Promise<void> => {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const body = answerBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'invalid_answer' });
      return;
    }
    try {
      const taken = await getQuestions().answer(userId, {
        id: req.params.questionId,
        ...body.data,
      });
      if (taken) {
        res.status(200).json({ ok: true });
        return;
      }
      res.status(404).json({ error: 'question_closed' });
    } catch (error) {
      logger.error('[MCP] The answer to a question was not kept', getSafeErrorMetadata(error));
      res.status(500).json({ error: 'answer_failed' });
    }
  };
}

/**
 * The person's open questions, for the list of running answers the browser already polls. Costs
 * nothing while the switch is off, and a failed read never fails that list.
 */
export async function listMCPQuestions({
  getQuestions,
  userId,
  conversationIds,
}: {
  getQuestions: () => MCPQuestions;
  userId: string;
  conversationIds: string[];
}): Promise<{ questions?: MCPQuestion[] }> {
  if (!process.env.MCP_QUESTION_SERVERS || conversationIds.length === 0) {
    return {};
  }
  try {
    const questions = await getQuestions().list(userId, conversationIds);
    return questions.length > 0 ? { questions } : {};
  } catch (error) {
    logger.warn('[MCP] Open questions could not be read', getSafeErrorMetadata(error));
    return {};
  }
}
