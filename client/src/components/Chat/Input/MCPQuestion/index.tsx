import { memo, useState } from 'react';
import { isAxiosError } from 'axios';
import ReactMarkdown from 'react-markdown';
import { Button } from '@librechat/client';
import { useComposerOverlay } from '@librechat/chat/react';
import { ExternalLink, MessageCircleQuestion, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import type { MCPQuestion, MCPQuestionResponse } from 'librechat-data-provider';
import type { Draft } from './form';
import { buildResponses, formatTimeLeft, initialDraft, isComplete, readFields } from './form';
import { useAnswerMCPQuestion, useMCPQuestion, useTimeLeft } from './hooks';
import { useLocalize } from '~/hooks';
import Field from './Field';

/** The text is the tool's, not ours: no image (it would load from anywhere) and no link. */
const MESSAGE_ELEMENTS = ['p', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'br'];

const hostOf = (address: string): string =>
  URL.canParse(address) ? new URL(address).host : address;

/**
 * The gateway's link to a call that waits for the person's approval (the server's
 * APPROVAL_KEY_PREFIX). The card says what to do in our words, not the gateway's: those are for
 * the model. The yes is given on the Approvals page, never here.
 */
const isApproval = (question: MCPQuestion): boolean => {
  const requests = Object.entries(question.requests);
  return (
    requests.length > 0 &&
    requests.every(([key, request]) => key.startsWith('approval:') && request.mode === 'url')
  );
};

function OpenLink({ url, label }: { url: string; label: string }) {
  const localize = useLocalize();
  return (
    <div className="space-y-2">
      <p className="text-text-secondary text-xs wrap-anywhere">
        {localize('com_ui_mcp_question_opens', { 0: hostOf(url) })}
      </p>
      <Button asChild variant="outline" size="sm">
        <a href={url} target="_blank" rel="noopener noreferrer">
          {label}
          <ExternalLink className="size-4" aria-hidden />
        </a>
      </Button>
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <div className="text-text-primary space-y-2 text-sm wrap-anywhere">
      <ReactMarkdown allowedElements={MESSAGE_ELEMENTS} unwrapDisallowed>
        {text}
      </ReactMarkdown>
    </div>
  );
}

function Card({
  question,
  endsAt,
  onClosed,
  onRefresh,
}: {
  question: MCPQuestion;
  endsAt: number;
  onClosed: (id: string) => void;
  onRefresh: () => void;
}) {
  const localize = useLocalize();
  const timeLeft = useTimeLeft(endsAt);
  const answer = useAnswerMCPQuestion();
  const [draft, setDraft] = useState(() => initialDraft(question));
  const [tried, setTried] = useState(false);
  const requests = Object.entries(question.requests);
  const approval = isApproval(question);
  const hasForm = requests.some(([, request]) => request.mode === 'form');
  const Icon = approval ? ShieldCheck : MessageCircleQuestion;
  let acceptLabel:
    | 'com_ui_mcp_approval_continue'
    | 'com_ui_mcp_question_send'
    | 'com_ui_mcp_question_done' = hasForm
    ? 'com_ui_mcp_question_send'
    : 'com_ui_mcp_question_done';
  if (approval) {
    acceptLabel = 'com_ui_mcp_approval_continue';
  }
  const locked = answer.isLoading || timeLeft === 0;

  const setValue = (key: string, name: string, value: Draft) =>
    setDraft((current) => ({ ...current, [key]: { ...current[key], [name]: value } }));

  const send = (action: MCPQuestionResponse['action']) => {
    if (locked) {
      return;
    }
    if (action === 'accept' && !isComplete(question, draft)) {
      setTried(true);
      return;
    }
    answer.mutate(
      {
        id: question.id,
        conversationId: question.conversationId,
        responses: buildResponses(question, action, draft),
      },
      {
        onSuccess: () => {
          onClosed(question.id);
          onRefresh();
        },
      },
    );
  };

  const isClosed = isAxiosError(answer.error) && answer.error.response?.status === 404;

  return (
    <div
      role="region"
      aria-live="polite"
      aria-labelledby={`mcp-question-${question.id}`}
      data-testid="mcp-question"
      className="absolute bottom-full z-10 mb-2 w-full"
    >
      <div className="popover border-border-light bg-surface-secondary rounded-theme-popover flex max-h-[60vh] flex-col border shadow-lg">
        <div className="border-border-light flex shrink-0 items-center gap-2 border-b px-3 py-2">
          <Icon className="text-text-secondary size-4 shrink-0" aria-hidden />
          <p
            id={`mcp-question-${question.id}`}
            className="text-text-primary min-w-0 flex-1 text-sm font-medium wrap-anywhere"
          >
            {localize(approval ? 'com_ui_mcp_approval_title' : 'com_ui_mcp_question_title', {
              0: question.toolName,
            })}
          </p>
          {/* Not announced: a screen reader would read every second of it. */}
          <span className="text-text-secondary text-xs tabular-nums" aria-hidden dir="ltr">
            {formatTimeLeft(timeLeft)}
          </span>
          <Button
            variant="quiet"
            size="icon-xs"
            disabled={locked}
            aria-label={localize('com_ui_close')}
            onClick={() => send('cancel')}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
          {approval &&
            requests.map(([key, request]) => (
              <section key={key} className="space-y-3">
                <p className="text-text-primary text-sm">{localize('com_ui_mcp_approval_body')}</p>
                {request.mode === 'url' && (
                  <OpenLink url={request.url} label={localize('com_ui_mcp_approval_open')} />
                )}
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_mcp_approval_other')}
                </p>
              </section>
            ))}
          {!approval &&
            requests.map(([key, request]) => (
              <section key={key} className="space-y-3">
                <Message text={request.message} />
                {request.mode === 'url' ? (
                  <OpenLink url={request.url} label={localize('com_ui_mcp_question_open')} />
                ) : (
                  readFields(request).map((view) => (
                    <Field
                      key={view.name}
                      view={view}
                      value={draft[key][view.name]}
                      disabled={locked}
                      showError={tried}
                      onChange={(value) => setValue(key, view.name, value)}
                      onEnter={() => send('accept')}
                    />
                  ))
                )}
              </section>
            ))}
        </div>
        <div className="border-border-light flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
          {answer.isError && (
            <p role="alert" className="text-text-warning flex flex-1 items-center gap-1.5 text-xs">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              {localize(isClosed ? 'com_ui_mcp_question_closed' : 'com_ui_ask_answer_error')}
            </p>
          )}
          <Button variant="outline" size="sm" disabled={locked} onClick={() => send('decline')}>
            {localize(approval ? 'com_ui_mcp_approval_not_now' : 'com_ui_mcp_question_decline')}
          </Button>
          <Button variant="submit" size="sm" disabled={locked} onClick={() => send('accept')}>
            {localize(acceptLabel)}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The card above the message box while an MCP tool waits for the person's answer. */
const MCPQuestionPanel = memo(function MCPQuestionPanel({
  conversationId,
}: {
  conversationId: string;
}) {
  const { question, endsAt, close, refresh } = useMCPQuestion(conversationId);
  useComposerOverlay(conversationId, question != null);
  if (!question) {
    return null;
  }
  return (
    <Card
      key={question.id}
      question={question}
      endsAt={endsAt}
      onClosed={close}
      onRefresh={refresh}
    />
  );
});

export default MCPQuestionPanel;
