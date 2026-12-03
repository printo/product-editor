'use client';

import { useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value'> & {
  value: number | string | undefined;
};

/** What a number box shows at rest: nothing for zero or blank, never a stray "0". */
export function restingText(value: number | string | undefined): string {
  if (value === undefined || value === '' || Number(value) === 0) return '';
  return String(value);
}

/** Does the text being typed still stand for this number? A half-typed "-" or "1e" does. */
function draftStandsFor(draft: string, value: number | string | undefined): boolean {
  const typed = draft === '' ? 0 : Number(draft);
  if (!Number.isFinite(typed)) return true;
  return typed === Number(value || 0);
}

/**
 * A number box that can be emptied. At rest a zero or blank shows as an empty box with
 * a grey placeholder (a hint, not text, so there is nothing to delete). While the cursor
 * is in it, it shows exactly what was typed. If the owner changes the number from
 * outside meanwhile (a unit switch, a button), the box follows it. The stored number
 * stands in for "blank" (0); fields that must not be blank are checked on save.
 */
export default function BlankZeroInput({ value, onChange, onBlur, placeholder = '0', ...rest }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const typing = draft !== null && draftStandsFor(draft, value);
  return (
    <input
      {...rest}
      type="number"
      placeholder={placeholder}
      value={typing ? draft : restingText(value)}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange?.(e);
      }}
      onBlur={(e) => {
        setDraft(null);
        onBlur?.(e);
      }}
      onWheel={(e) => {
        e.currentTarget.blur();
        rest.onWheel?.(e);
      }}
    />
  );
}
