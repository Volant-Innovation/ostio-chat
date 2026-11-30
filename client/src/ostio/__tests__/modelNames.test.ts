import type { useLocalize } from '~/hooks';
import type { Endpoint } from '~/common';
import { fetchModelNames, isOstioEndpoint, parseModelNames } from '../modelNames';
import { getDisplayValue } from '~/components/Chat/Menus/Endpoints/utils';

const localize = ((key: string) => key) as unknown as ReturnType<typeof useLocalize>;

const ostio: Endpoint = {
  value: 'Ostio',
  label: 'Ostio',
  hasModels: true,
  icon: null,
  models: [{ name: 'openai/gpt-5.1' }, { name: 'auto' }],
  modelNames: { 'openai/gpt-5.1': 'GPT 5.1' },
};

describe('parseModelNames', () => {
  it('keeps string names only', () => {
    expect(parseModelNames({ names: { a: 'A', b: 3, c: ' ', d: null } })).toEqual({ a: 'A' });
  });

  it('gives no names for any other shape', () => {
    expect(parseModelNames(null)).toEqual({});
    expect(parseModelNames('x')).toEqual({});
    expect(parseModelNames({ names: 'x' })).toEqual({});
    expect(parseModelNames({})).toEqual({});
  });
});

describe('fetchModelNames', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('gives no names when the read fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('down')) as unknown as typeof fetch;
    await expect(fetchModelNames()).resolves.toEqual({});
  });

  it('gives no names on a non-OK answer', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, json: async () => ({}) }) as unknown as typeof fetch;
    await expect(fetchModelNames()).resolves.toEqual({});
  });

  it('reads the names on an OK answer', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ names: { 'openai/gpt-5.1': 'GPT 5.1' } }),
    }) as unknown as typeof fetch;
    await expect(fetchModelNames()).resolves.toEqual({ 'openai/gpt-5.1': 'GPT 5.1' });
  });
});

describe('isOstioEndpoint', () => {
  it('matches the endpoint name in any case', () => {
    expect(isOstioEndpoint('Ostio')).toBe(true);
    expect(isOstioEndpoint('openAI')).toBe(false);
    expect(isOstioEndpoint(null)).toBe(false);
  });
});

describe('the selected-model button', () => {
  const display = (model: string) =>
    getDisplayValue({
      localize,
      mappedEndpoints: [ostio],
      selectedValues: { endpoint: 'Ostio', model, modelSpec: null },
      modelSpecs: [],
    });

  it('shows the friendly name of a named id', () => {
    expect(display('openai/gpt-5.1')).toBe('GPT 5.1');
  });

  it('shows the id when the id has no name', () => {
    expect(display('auto')).toBe('auto');
  });
});
