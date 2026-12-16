import type {
  MCPQuestion,
  MCPQuestionField,
  MCPQuestionForm,
  MCPQuestionResponse,
  MCPQuestionValue,
} from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';

export type FieldKind = 'choice' | 'choices' | 'check' | 'number' | 'text';

/** One form field, ready to draw. */
export interface FieldView {
  name: string;
  kind: FieldKind;
  label: string;
  required: boolean;
  options: { value: string; label: string }[];
  field: MCPQuestionField;
}

/** What the person entered. A number stays text until it is sent, as it is typed. */
export type Draft = string | boolean | string[];
export type FormDraft = Record<string, Draft>;
/** The drafts of every form in a question, under the request's key. */
export type QuestionDraft = Record<string, FormDraft>;

export interface FieldError {
  key: TranslationKeys;
  value?: number;
}

function readOptions({
  enum: values,
  enumNames,
  oneOf,
  anyOf,
}: {
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title: string }[];
  anyOf?: { const: string; title: string }[];
}): FieldView['options'] {
  const titled = oneOf ?? anyOf;
  if (titled) {
    return titled.map((choice) => ({ value: choice.const, label: choice.title }));
  }
  return (values ?? []).map((value, index) => ({ value, label: enumNames?.[index] ?? value }));
}

function readKind(field: MCPQuestionField, options: FieldView['options']): FieldKind {
  if (field.type === 'array') return 'choices';
  if (field.type === 'boolean') return 'check';
  if (field.type === 'string') return options.length > 0 ? 'choice' : 'text';
  return 'number';
}

export function readFields({ requestedSchema }: MCPQuestionForm): FieldView[] {
  const required = new Set(requestedSchema.required);
  return Object.entries(requestedSchema.properties).map(([name, field]) => {
    const options = readOptions(field.type === 'array' ? (field.items ?? {}) : field);
    return {
      name,
      field,
      options,
      kind: readKind(field, options),
      label: field.title ?? name,
      required: required.has(name),
    };
  });
}

function initialValue({ kind, field }: FieldView): Draft {
  if (kind === 'choices') return Array.isArray(field.default) ? field.default : [];
  if (kind === 'check') return field.default === true;
  return field.default == null ? '' : String(field.default);
}

export function initialDraft({ requests }: Pick<MCPQuestion, 'requests'>): QuestionDraft {
  return Object.fromEntries(
    Object.entries(requests).map(([key, request]) => [
      key,
      request.mode === 'form'
        ? Object.fromEntries(readFields(request).map((view) => [view.name, initialValue(view)]))
        : {},
    ]),
  );
}

function rangeError(
  size: number,
  [min, minKey]: [number | undefined, TranslationKeys],
  [max, maxKey]: [number | undefined, TranslationKeys],
): FieldError | null {
  if (min != null && size < min) return { key: minKey, value: min };
  if (max != null && size > max) return { key: maxKey, value: max };
  return null;
}

/** Why the tool would refuse this value, or null. An empty optional field is simply left out. */
export function fieldError({ kind, field, required }: FieldView, draft: Draft): FieldError | null {
  if (kind === 'check') {
    return null;
  }
  if (draft.toString() === '' && (!Array.isArray(draft) || draft.length === 0)) {
    return required ? { key: 'com_ui_mcp_question_required' } : null;
  }
  if (kind === 'choices') {
    return rangeError(
      (draft as string[]).length,
      [field.minItems, 'com_ui_mcp_question_min_items'],
      [field.maxItems, 'com_ui_mcp_question_max_items'],
    );
  }
  if (kind === 'number') {
    const number = Number(draft);
    if (!Number.isFinite(number)) return { key: 'com_ui_mcp_question_number' };
    if (field.type === 'integer' && !Number.isInteger(number)) {
      return { key: 'com_ui_mcp_question_integer' };
    }
    return rangeError(
      number,
      [field.minimum, 'com_ui_mcp_question_minimum'],
      [field.maximum, 'com_ui_mcp_question_maximum'],
    );
  }
  if (kind === 'text') {
    return rangeError(
      (draft as string).length,
      [field.minLength, 'com_ui_mcp_question_min_length'],
      [field.maxLength, 'com_ui_mcp_question_max_length'],
    );
  }
  return null;
}

/** True when every form of the question can be sent. */
export function isComplete({ requests }: Pick<MCPQuestion, 'requests'>, draft: QuestionDraft) {
  return Object.entries(requests).every(
    ([key, request]) =>
      request.mode === 'url' ||
      readFields(request).every((view) => fieldError(view, draft[key][view.name]) == null),
  );
}

function readContent(form: MCPQuestionForm, draft: FormDraft): Record<string, MCPQuestionValue> {
  const entries: [string, MCPQuestionValue][] = [];
  for (const { name, kind } of readFields(form)) {
    const value = draft[name];
    if (typeof value !== 'boolean' && value.length === 0) {
      continue;
    }
    entries.push([name, kind === 'number' ? Number(value) : value]);
  }
  return Object.fromEntries(entries);
}

/** The answer to everything the tool asked: the values on `accept`, the action alone otherwise. */
export function buildResponses(
  { requests }: Pick<MCPQuestion, 'requests'>,
  action: MCPQuestionResponse['action'],
  draft: QuestionDraft,
): Record<string, MCPQuestionResponse> {
  return Object.fromEntries(
    Object.entries(requests).map(([key, request]) => [
      key,
      action === 'accept' && request.mode === 'form'
        ? { action, content: readContent(request, draft[key]) }
        : { action },
    ]),
  );
}

/** `4:05` */
export function formatTimeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
