import { QueryKeys, dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MCPQuestion, MCPQuestionField } from 'librechat-data-provider';
import MCPQuestionPanel from '../index';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${values[0]}` : key,
}));
jest.mock('@librechat/chat/react', () => ({ useComposerOverlay: jest.fn() }));
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getActiveJobs: jest.fn(),
      answerMCPQuestion: jest.fn(),
    },
  };
});

const answerSpy = jest.mocked(dataService.answerMCPQuestion);
const getSpy = jest.mocked(dataService.getActiveJobs);

const form = (
  properties: Record<string, MCPQuestionField>,
  required: string[] = [],
): MCPQuestion => ({
  id: 'q1',
  conversationId: 'c1',
  toolName: 'mail__send_mail',
  expiresIn: 245_000,
  requests: {
    ask: {
      mode: 'form',
      message: 'Send to **bob@example.com**? ![x](https://evil.test/a.png) [go](https://evil.test)',
      requestedSchema: { type: 'object', properties, required },
    },
  },
});
const CHOICE: MCPQuestionField = {
  type: 'string',
  title: 'Allow this?',
  enum: ['ALLOW_ONCE', 'DENY_ONCE'],
  enumNames: ['Allow once', 'Deny'],
};
const link: MCPQuestion = {
  ...form({}),
  requests: { page: { mode: 'url', message: 'Connect Mail', url: 'https://console.test/c?x=1' } },
};

function show(question: MCPQuestion, conversationId = 'c1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData([QueryKeys.activeJobs], { activeJobIds: ['c1'], questions: [question] });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MCPQuestionPanel conversationId={conversationId} />
      </QueryClientProvider>,
    ),
  };
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const SEND = 'com_ui_mcp_question_send';

beforeEach(() => {
  jest.clearAllMocks();
  answerSpy.mockResolvedValue({ ok: true });
});

describe('MCPQuestionPanel', () => {
  it('shows the question of this conversation only, and asks the server for nothing', () => {
    const { unmount } = show(form({ choice: CHOICE }), 'c2');
    expect(screen.queryByTestId('mcp-question')).toBeNull();
    unmount();
    show(form({ choice: CHOICE }));
    expect(screen.getByRole('region')).toHaveTextContent('mail__send_mail');
    expect(screen.getByText('4:05')).toBeInTheDocument();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it("draws the tool's text with no image and no link", () => {
    const { container } = show(form({ choice: CHOICE }));
    expect(screen.getByText('bob@example.com').tagName).toBe('STRONG');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
  });

  it('sends the choice, then closes while the list still names the question', async () => {
    show(form({ choice: CHOICE }, ['choice']));
    fireEvent.click(screen.getByLabelText('Allow once'));
    press(SEND);
    await waitFor(() => expect(screen.queryByTestId('mcp-question')).toBeNull());
    expect(answerSpy.mock.calls[0][0]).toEqual({
      id: 'q1',
      conversationId: 'c1',
      responses: { ask: { action: 'accept', content: { choice: 'ALLOW_ONCE' } } },
    });
  });

  it('says what is missing and sends nothing', () => {
    show(form({ choice: CHOICE }, ['choice']));
    press(SEND);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_mcp_question_required');
    expect(answerSpy).not.toHaveBeenCalled();
  });

  it('sends each kind of field as its own type, and leaves an empty optional one out', async () => {
    show(
      form({
        to: { type: 'string', title: 'To', default: 'bob' },
        note: { type: 'string', title: 'Note' },
        copies: { type: 'integer', title: 'Copies' },
        urgent: { type: 'boolean', title: 'Urgent' },
        tags: { type: 'array', title: 'Tags', items: { anyOf: [{ const: 'a', title: 'A' }] } },
      }),
    );
    fireEvent.change(screen.getByLabelText('Copies'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Urgent' }));
    fireEvent.click(screen.getByLabelText('A'));
    fireEvent.keyDown(screen.getByLabelText('To'), { key: 'Enter' });
    await waitFor(() => expect(answerSpy).toHaveBeenCalled());
    expect(answerSpy.mock.calls[0][0].responses).toEqual({
      ask: { action: 'accept', content: { to: 'bob', copies: 2, urgent: true, tags: ['a'] } },
    });
  });

  it('opens a link in a new tab, names its host, and takes "I am done"', async () => {
    show(link);
    const open = screen.getByRole('link', { name: 'com_ui_mcp_question_open' });
    expect(open).toHaveAttribute('href', 'https://console.test/c?x=1');
    expect(open).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('com_ui_mcp_question_opens console.test')).toBeInTheDocument();
    press('com_ui_mcp_question_done');
    await waitFor(() => expect(answerSpy).toHaveBeenCalled());
    expect(answerSpy.mock.calls[0][0].responses).toEqual({ page: { action: 'accept' } });
  });

  describe('a call that waits for the approval of the person', () => {
    const approval: MCPQuestion = {
      ...form({}),
      toolName: 'virolane__delete_annotation',
      requests: {
        'approval:a1': {
          mode: 'url',
          message: 'This call needs an approval before it runs. Approval a1 is waiting.',
          url: 'https://console.test/approvals?id=a1',
        },
      },
    };

    it('names the tool, links to the Approvals page, and names the other way out', () => {
      show(approval);
      expect(
        screen.getByText('com_ui_mcp_approval_title virolane__delete_annotation'),
      ).toBeInTheDocument();
      const open = screen.getByRole('link', { name: 'com_ui_mcp_approval_open' });
      expect(open).toHaveAttribute('href', 'https://console.test/approvals?id=a1');
      expect(open).toHaveAttribute('target', '_blank');
      expect(screen.getByText('com_ui_mcp_question_opens console.test')).toBeInTheDocument();
      expect(screen.getByText('com_ui_mcp_approval_body')).toBeInTheDocument();
      expect(screen.getByText('com_ui_mcp_approval_other')).toBeInTheDocument();
      // The gateway's words are for the model; the card has no approve button.
      expect(screen.queryByText(/Approval a1 is waiting/)).toBeNull();
      expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
    });

    it('sends Continue and Not now as an accept and a decline, with no values', async () => {
      for (const [button, action] of [
        ['com_ui_mcp_approval_continue', 'accept'],
        ['com_ui_mcp_approval_not_now', 'decline'],
      ]) {
        answerSpy.mockClear();
        const { unmount } = show(approval);
        press(button);
        await waitFor(() => expect(answerSpy).toHaveBeenCalled());
        expect(answerSpy.mock.calls[0][0].responses).toEqual({ 'approval:a1': { action } });
        unmount();
      }
    });
  });

  it('declines and cancels with no values, also from an incomplete form', async () => {
    for (const [button, action] of [
      ['com_ui_mcp_question_decline', 'decline'],
      ['com_ui_close', 'cancel'],
    ]) {
      answerSpy.mockClear();
      const { unmount } = show(form({ choice: CHOICE }, ['choice']));
      press(button);
      await waitFor(() => expect(answerSpy).toHaveBeenCalled());
      expect(answerSpy.mock.calls[0][0].responses).toEqual({ ask: { action } });
      unmount();
    }
  });

  it('keeps the card and says so when the answer cannot be sent', async () => {
    answerSpy.mockRejectedValue(new Error('offline'));
    show(link);
    press('com_ui_mcp_question_done');
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_ask_answer_error');
    expect(screen.getByRole('button', { name: 'com_ui_mcp_question_done' })).toBeEnabled();
  });

  it('keeps what the person typed when the list is read again', async () => {
    const question = form({ to: { type: 'string', title: 'To' } });
    const { client } = show(question);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'bob' } });
    act(() => {
      client.setQueryData([QueryKeys.activeJobs], {
        activeJobIds: ['c1'],
        questions: [{ ...question, expiresIn: 200_000 }],
      });
    });
    expect(await screen.findByText(/^3:(19|20|21)$/)).toBeInTheDocument();
    expect(screen.getByLabelText('To')).toHaveValue('bob');
    act(() => {
      client.setQueryData([QueryKeys.activeJobs], { activeJobIds: ['c1'] });
    });
    await waitFor(() => expect(screen.queryByTestId('mcp-question')).toBeNull());
  });
});
