import type { MCPQuestionField, MCPQuestionForm } from 'librechat-data-provider';
import { fieldError, formatTimeLeft, readFields } from '../form';

const view = (field: MCPQuestionField, required = false) =>
  readFields({
    mode: 'form',
    message: '?',
    requestedSchema: { type: 'object', properties: { f: field }, required: required ? ['f'] : [] },
  } satisfies MCPQuestionForm)[0];

describe('fieldError', () => {
  it('asks for a required value only', () => {
    expect(fieldError(view({ type: 'string' }), '')).toBeNull();
    expect(fieldError(view({ type: 'string' }, true), '')?.key).toBe(
      'com_ui_mcp_question_required',
    );
    expect(fieldError(view({ type: 'array', items: { enum: ['a'] } }, true), [])?.key).toBe(
      'com_ui_mcp_question_required',
    );
    /** An unchecked box is an answer: false. */
    expect(fieldError(view({ type: 'boolean' }, true), false)).toBeNull();
  });

  it.each([
    [{ type: 'string', minLength: 3 }, 'ab', 'com_ui_mcp_question_min_length', 3],
    [{ type: 'string', maxLength: 1 }, 'ab', 'com_ui_mcp_question_max_length', 1],
    [{ type: 'number', minimum: 2 }, '1.5', 'com_ui_mcp_question_minimum', 2],
    [{ type: 'number', maximum: 1 }, '1.5', 'com_ui_mcp_question_maximum', 1],
    [{ type: 'integer' }, '1.5', 'com_ui_mcp_question_integer', undefined],
    [{ type: 'number' }, 'x', 'com_ui_mcp_question_number', undefined],
    [
      { type: 'array', minItems: 2, items: { enum: ['a', 'b'] } },
      ['a'],
      'com_ui_mcp_question_min_items',
      2,
    ],
    [
      { type: 'array', maxItems: 1, items: { enum: ['a', 'b'] } },
      ['a', 'b'],
      'com_ui_mcp_question_max_items',
      1,
    ],
  ] as const)('checks %j', (field, draft, key, value) => {
    const error = fieldError(
      view(field as unknown as MCPQuestionField),
      typeof draft === 'string' ? draft : [...draft],
    );
    expect(error?.key).toBe(key);
    expect(error?.value).toBe(value);
  });
});

it('reads both spellings of a choice, and its name where it has one', () => {
  expect(view({ type: 'string', enum: ['a', 'b'], enumNames: ['A'] }).options).toEqual([
    { value: 'a', label: 'A' },
    { value: 'b', label: 'b' },
  ]);
  expect(view({ type: 'string', oneOf: [{ const: 'a', title: 'A' }] }).options).toEqual([
    { value: 'a', label: 'A' },
  ]);
});

it('writes the time left', () => {
  expect([300_000, 245_001, 59_000, 0, -5].map(formatTimeLeft)).toEqual([
    '5:00',
    '4:06',
    '0:59',
    '0:00',
    '0:00',
  ]);
});
