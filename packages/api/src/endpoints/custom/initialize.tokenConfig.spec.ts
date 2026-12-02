import type { BaseInitializeParams } from '~/types';

jest.mock('~/auth', () => ({
  validateEndpointURL: jest.fn(),
  createSSRFSafeUndiciConnect: jest.fn(() => ({ lookup: jest.fn() })),
}));
jest.mock('~/endpoints/openai/config', () => ({
  getOpenAIConfig: jest.fn().mockReturnValue({ llmConfig: { model: 'auto' }, configOptions: {} }),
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
import { fetchesTokenConfig } from './tokenConfigEndpoints';

const { fetchModels } = jest.requireMock('~/endpoints/models');

function params(endpoint: string): BaseInitializeParams {
  mockGetCustomEndpointConfig.mockReturnValue({
    apiKey: 'sk-test-key',
    baseURL: 'https://gateway.example/v1',
    models: { fetch: true },
  });
  return {
    req: {
      user: { id: 'user-1' },
      body: { key: '2099-01-01' },
      config: {},
    } as unknown as BaseInitializeParams['req'],
    endpoint,
    model_parameters: { model: 'auto' },
    db: { getUserKeyValues: jest.fn() } as unknown as BaseInitializeParams['db'],
  };
}

describe('CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG', () => {
  const original = process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchModels.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG;
      return;
    }
    process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG = original;
  });

  it('matches a listed endpoint in any case, and nothing else', () => {
    process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG = ' other, OSTIO ';
    expect(fetchesTokenConfig('Ostio')).toBe(true);
    expect(fetchesTokenConfig('another')).toBe(false);
    expect(fetchesTokenConfig('')).toBe(false);
  });

  it('does not read the model list of an unlisted custom endpoint', async () => {
    delete process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG;
    await initializeCustom(params('Ostio'));
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it('reads the model list of a listed custom endpoint for its context sizes', async () => {
    process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG = 'ostio';
    await initializeCustom(params('Ostio'));
    expect(fetchModels).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Ostio', baseURL: 'https://gateway.example/v1' }),
    );
  });
});
