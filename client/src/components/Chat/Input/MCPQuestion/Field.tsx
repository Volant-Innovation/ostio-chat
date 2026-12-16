import { useId } from 'react';
import { Checkbox, Input, Label } from '@librechat/client';
import type { Draft, FieldView } from './form';
import { useLocalize } from '~/hooks';
import { fieldError } from './form';

const INPUT_TYPES: Record<string, string> = { email: 'email', uri: 'url', date: 'date' };

/** One field of a tool's form. `onEnter` sends the form, as Enter does in a form of its own. */
export default function Field({
  view,
  value,
  disabled,
  showError,
  onChange,
  onEnter,
}: {
  view: FieldView;
  value: Draft;
  disabled: boolean;
  showError: boolean;
  onChange: (value: Draft) => void;
  onEnter: () => void;
}) {
  const id = useId();
  const localize = useLocalize();
  const { kind, field, label, options, required } = view;
  const error = showError ? fieldError(view, value) : null;
  const description = field.description ? `${id}-description` : undefined;
  const describedBy = [description, error && `${id}-error`].filter(Boolean).join(' ') || undefined;

  const notes = (
    <>
      {field.description && (
        <p id={description} className="text-text-secondary text-xs wrap-anywhere">
          {field.description}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-text-warning text-xs">
          {localize(error.key, { 0: error.value ?? '' })}
        </p>
      )}
    </>
  );

  if (kind === 'check') {
    return (
      <div className="space-y-1">
        <div className="flex items-start gap-2">
          <Checkbox
            checked={value === true}
            disabled={disabled}
            aria-labelledby={`${id}-label`}
            aria-describedby={describedBy}
            onCheckedChange={(checked) => onChange(checked === true)}
          />
          <span id={`${id}-label`} className="text-text-primary text-sm wrap-anywhere">
            {label}
          </span>
        </div>
        {notes}
      </div>
    );
  }

  if (kind === 'choice' || kind === 'choices') {
    const selected = Array.isArray(value) ? value : [String(value)];
    const toggle = (option: string) => {
      if (kind === 'choice') {
        onChange(option);
        return;
      }
      onChange(
        selected.includes(option)
          ? selected.filter((entry) => entry !== option)
          : [...selected, option],
      );
    };
    return (
      <fieldset className="space-y-1.5" disabled={disabled} aria-describedby={describedBy}>
        <legend className="text-text-primary text-sm font-medium wrap-anywhere">
          {label}
          {required && <span aria-hidden="true"> *</span>}
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {options.map((option) => (
            <label
              key={option.value}
              className="text-text-primary flex cursor-pointer items-center gap-2 text-sm wrap-anywhere"
            >
              <input
                type={kind === 'choice' ? 'radio' : 'checkbox'}
                name={id}
                value={option.value}
                checked={selected.includes(option.value)}
                onChange={() => toggle(option.value)}
              />
              {option.label}
            </label>
          ))}
        </div>
        {notes}
      </fieldset>
    );
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </Label>
      <Input
        id={id}
        type={kind === 'number' ? 'number' : (INPUT_TYPES[field.format ?? ''] ?? 'text')}
        step={kind === 'number' && field.type === 'number' ? 'any' : undefined}
        value={value as string}
        disabled={disabled}
        aria-required={required}
        aria-invalid={error != null}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          /** The card sits inside the composer's form, which Enter would send. */
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      {notes}
    </div>
  );
}
