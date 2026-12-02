import type { BaseInitializeParams } from '~/types';

jest.mock('~/auth', () => ({
  validateEndpointURL: jest.fn(),
  createSSRFSafeUndiciConnect: jest.fn(() => ({ lookup: jest.fn() })),
}));
const mockGetOpenAIConfig = jest
  .fn()
  .mockReturnValue({ llmConfig: { model: 'auto' }, configOptions: {} });
jest.mock('~/endpoints/openai/config', () => ({
  getOpenAIConfig: (...args: unknown[]) => mockGetOpenAIConfig(...args),
}));
jest.mock('~/endpoints/models', () => ({ fetchModels: jest.fn() }));
jest.mock('~/cache', () => ({
  standardCache: jest.fn(() => ({ get: jest.fn().mockResolvedValue(null) })),
  tokenConfigCache: jest.fn(() => ({ get: jest.fn().mockResolvedValue(null) })),
}));
jest.mock('~/utils', () => ({
  isUserProvided: (val: string) => val === 'user_provided',
  checkUserKeyExpiry: jest.fn(),
  resolveHeaders: ({ headers }: { headers?: Record<string, string> }) => ({ ...headers }),
  applyAxiosProxyConfig: jest.fn(),
}));
const mockGetCustomEndpointConfig = jest.fn();
jest.mock('~/app/config', () => ({
  getCustomEndpointConfig: (...args: unknown[]) => mockGetCustomEndpointConfig(...args),
}));

import { initializeCustom } from './initialize';
import {
  anthropicBaseURL,
  sendsClaudeThroughAnthropic,
  toAnthropicModelOptions,
} from './claudeClient';

function params(model: string, extra: Record<string, unknown> = {}): BaseInitializeParams {
  mockGetCustomEndpointConfig.mockReturnValue({
    apiKey: 'sk-test-key',
    baseURL: 'https://gateway.example/v1',
    models: {},
  });
  return {
    req: {
      user: { id: 'user-1' },
      body: { key: '2099-01-01' },
      config: {},
    } as unknown as BaseInitializeParams['req'],
    endpoint: 'Ostio',
    model_parameters: { model, ...extra },
    db: { getUserKeyValues: jest.fn() } as unknown as BaseInitializeParams['db'],
  };
}

describe('ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS', () => {
  const original = process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS;
  const claude = 'anthropic/claude-sonnet-4-6';

  beforeEach(() => jest.clearAllMocks());

  afterEach(() => {
    if (original === undefined) {
      delete process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS;
      return;
    }
    process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS = original;
  });

  it('keeps the OpenAI client when the variable is not set', async () => {
    delete process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS;
    expect(sendsClaudeThroughAnthropic('Ostio', claude)).toBe(false);
    await initializeCustom(params(claude));
    expect(mockGetOpenAIConfig).toHaveBeenCalled();
  });

  it('sends a Claude model on a listed endpoint through the Anthropic client', async () => {
    process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS = 'ostio';
    const result = await initializeCustom(params(claude));
    expect(mockGetOpenAIConfig).not.toHaveBeenCalled();
    expect(result.provider).toBe('anthropic');
  });

  it('keeps every other model of the endpoint on the OpenAI client', async () => {
    process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS = 'ostio';
    expect(sendsClaudeThroughAnthropic('Ostio', 'auto')).toBe(false);
    expect(sendsClaudeThroughAnthropic('Ostio', 'openai/gpt-5.1')).toBe(false);
    await initializeCustom(params('auto'));
    expect(mockGetOpenAIConfig).toHaveBeenCalled();
  });

  it('removes the endpoint /v1 for the Anthropic client', () => {
    expect(anthropicBaseURL('https://gateway.example/v1')).toBe('https://gateway.example');
    expect(anthropicBaseURL('https://gateway.example/v1/')).toBe('https://gateway.example');
    expect(anthropicBaseURL('https://gateway.example')).toBe('https://gateway.example');
  });

  it.each([
    [undefined, false, ''],
    ['', false, ''],
    ['none', false, ''],
    ['minimal', true, 'low'],
    ['low', true, 'low'],
    ['high', true, 'high'],
  ])('maps the Thinking choice %p to thinking %p, effort %p', (requested, thinking, effort) => {
    const options = toAnthropicModelOptions({ model: claude, reasoning_effort: requested });
    expect(options).toEqual({ model: claude, thinking, effort, promptCacheTtl: '5m' });
  });
});
