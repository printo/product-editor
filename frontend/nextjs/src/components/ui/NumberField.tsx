'use client';

import BlankZeroInput from './BlankZeroInput';

/**
 * A labelled number box. It can be emptied: an empty box reports 0, and the owner's
 * save-time check (`validateDraft` in the calendar and book editors) decides whether
 * 0 is acceptable. At rest a 0 shows as an empty box with a grey hint: "Required"
 * where the field's minimum is above 0, "0" otherwise.
 */
export function NumberField({
  label, value, onChange, step = 0.01, min, max, suffix,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-medium text-zinc-700">{label}</span>
      <span className="flex items-center gap-1">
        <BlankZeroInput
          value={value}
          step={step}
          min={min}
          max={max}
          placeholder={min !== undefined && min > 0 ? 'Required' : '0'}
          onChange={(e) => {
            const raw = e.target.value;
            const n = raw === '' ? 0 : parseFloat(raw);
            if (Number.isFinite(n)) onChange(n);
          }}
          className="w-24 rounded border border-zinc-300 px-2 py-1 text-sm
                     focus:outline-none focus:ring-2 focus:ring-zinc-900"
        />
        {suffix && <span className="text-zinc-500">{suffix}</span>}
      </span>
    </label>
  );
}

export default NumberField;
