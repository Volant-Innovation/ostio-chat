import { useCallback, useEffect, useState } from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MCPQuestion } from 'librechat-data-provider';
import type { ActiveJobsResponse } from '~/data-provider';

/**
 * The question an MCP tool asks in this conversation now, oldest first. It comes with the list of
 * running answers, which the app polls while one runs: this only reads that list (`enabled:
 * false`), so a question costs no request of its own, and it is there again after a reload.
 */
export function useMCPQuestion(conversationId: string) {
  const queryClient = useQueryClient();
  const { data, dataUpdatedAt } = useQuery<ActiveJobsResponse>({
    queryKey: [QueryKeys.activeJobs],
    queryFn: () => dataService.getActiveJobs(),
    enabled: false,
  });
  /** The list may name a question for some seconds after its answer. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const close = useCallback((id: string) => {
    setClosed((ids) => new Set(ids).add(id));
  }, []);
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: [QueryKeys.activeJobs] }),
    [queryClient],
  );

  const open = (data?.questions ?? []).filter(
    (question) => question.conversationId === conversationId && !closed.has(question.id),
  );
  const question: MCPQuestion | undefined = open[0];
  return {
    question,
    close,
    refresh,
    endsAt: question ? dataUpdatedAt + question.expiresIn : 0,
  };
}

export function useAnswerMCPQuestion() {
  return useMutation(dataService.answerMCPQuestion);
}

/** Milliseconds until `endsAt`, each second. */
export function useTimeLeft(endsAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, endsAt - now);
}
