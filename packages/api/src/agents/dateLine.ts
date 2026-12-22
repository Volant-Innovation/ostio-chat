import { replaceSpecialVars } from 'librechat-data-provider';

/**
 * The line every agent gets at the end of its system prompt: `AGENT_DATE_LINE`, a
 * template with the date variables (`{{current_date}}`, `{{current_datetime}}`,
 * `{{iso_datetime}}`), filled for the turn's start in the time zone the browser sent.
 * Without it a model guesses today's date, and every answer about "today" or "the
 * latest" inherits the guess.
 *
 * The caller adds it to the dynamic tail (`additional_instructions`), after the prompt
 * cache point, so a time that changes on every turn costs no cache miss. No user is
 * passed: `{{current_user}}` is not filled here, so a person's name never enters a
 * prompt through this switch. Unset or blank: LibreChat's own behaviour. Read on each
 * call.
 */
export function resolveAgentDateLine({
  now,
  timezone,
}: {
  now?: string | number | Date;
  timezone?: string;
}): string {
  const template = (process.env.AGENT_DATE_LINE ?? '').trim();
  if (template === '') {
    return '';
  }
  return replaceSpecialVars({ text: template, now, timezone });
}
