import type * as t from '../types';
import { formatToolContent, isRecognizedMCPProvider } from '../parsers';

describe('MCP_RECOGNIZED_PROVIDERS', () => {
  const original = process.env.MCP_RECOGNIZED_PROVIDERS;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.MCP_RECOGNIZED_PROVIDERS;
      return;
    }
    process.env.MCP_RECOGNIZED_PROVIDERS = original;
  });

  const imageResult: t.MCPToolCallResponse = {
    content: [
      { type: 'text', text: 'Before image' },
      { type: 'image', data: 'base64data', mimeType: 'image/png' },
    ],
  };

  it('keeps a custom endpoint unrecognized when the variable is not set', () => {
    delete process.env.MCP_RECOGNIZED_PROVIDERS;
    expect(isRecognizedMCPProvider('ostio')).toBe(false);
    const [content] = formatToolContent(imageResult, 'ostio' as t.Provider);
    expect(content).toContain('base64data');
  });

  it('gives a listed custom endpoint the recognized path: text for the model, the image as an artifact', () => {
    process.env.MCP_RECOGNIZED_PROVIDERS = ' Other , OSTIO ';
    expect(isRecognizedMCPProvider('ostio')).toBe(true);
    const [content, artifacts] = formatToolContent(imageResult, 'ostio' as t.Provider);
    expect(content).toBe('Before image');
    expect(artifacts).toEqual({
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,base64data' } }],
    });
  });

  it('does not recognize an unlisted provider or an empty one', () => {
    process.env.MCP_RECOGNIZED_PROVIDERS = 'ostio,';
    expect(isRecognizedMCPProvider('another')).toBe(false);
    expect(isRecognizedMCPProvider('')).toBe(false);
    expect(isRecognizedMCPProvider(undefined)).toBe(false);
  });

  it('still recognizes the built-in providers', () => {
    delete process.env.MCP_RECOGNIZED_PROVIDERS;
    expect(isRecognizedMCPProvider('openai')).toBe(true);
  });
});
