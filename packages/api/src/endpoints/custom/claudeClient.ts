import type { AnthropicModelOptions } from '~/types';
import { checkPromptCacheSupport } from '~/endpoints/anthropic/helpers';

/**
 * Claude models on an OpenAI-compatible custom endpoint, sent through the Anthropic client.
 *
 * Anthropic caches a request only up to a `cache_control` marker, and the agents runtime
 * writes markers only for its Anthropic, OpenRouter and Bedrock clients. A custom endpoint can
 * take the Anthropic client (`provider: anthropic`), but only for EVERY model it lists. An
 * endpoint named in `ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS` (comma separated, any case) sends
 * a model that LibreChat knows as a cacheable Claude model through the Anthropic client, and
 * every other model through the OpenAI client as before. The endpoint must also serve
 * Anthropic's `/v1/messages` beside its OpenAI routes, as a gateway does. Read on each call.
 */
export function sendsClaudeThroughAnthropic(endpoint: string, model: string | undefined): boolean {
  const list = process.env.ANTHROPIC_CLIENT_FOR_CLAUDE_ENDPOINTS;
  if (!list || !endpoint) {
    return false;
  }
  const listed = list
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .includes(endpoint.toLowerCase());
  return listed && checkPromptCacheSupport(model ?? '');
}

/** The Anthropic client adds `/v1/messages` itself, so the endpoint's `/v1` goes. */
export function anthropicBaseURL(baseURL: string): string {
  return baseURL.replace(/\/v1\/?$/, '');
}

/**
 * The request's options for the Anthropic client.
 *
 * - The composer's Thinking choice arrives as `reasoning_effort`, which the Anthropic client
 *   does not read. Unset, empty or `none` is thinking off; `minimal` is the lowest effort,
 *   `low`; any other level keeps its name. Without this, the Anthropic client would think on
 *   every message (its own default) and the control would do nothing.
 * - The cache lives 5 minutes, not the agents runtime's one hour: a one-hour write costs twice
 *   the input price, a five-minute write 1.25 times, and the steps of one answer and most
 *   replies come within five minutes.
 */
export function toAnthropicModelOptions(
  modelOptions: Record<string, unknown>,
): AnthropicModelOptions {
  const { reasoning_effort: requested, ...rest } = modelOptions;
  const thinking = typeof requested === 'string' && requested !== '' && requested !== 'none';
  let effort = '';
  if (thinking && typeof requested === 'string') {
    effort = requested === 'minimal' ? 'low' : requested;
  }
  return { ...rest, thinking, effort, promptCacheTtl: '5m' } as AnthropicModelOptions;
}
