'use client';

import { useState } from 'react';

import { ColorPicker } from '@/components/ColorPicker';

/** One print colour for the whole design, every side, where one colour prints
 *  and it may be any colour. */
export function DesignColour({ disabled, onPick }: { disabled: boolean; onPick: (colour: string) => void }) {
  const [own, setOwn] = useState('#dc2626');
  const button = 'px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 bg-white hover:border-indigo-400 disabled:opacity-50';
  return (
    <div role="group" aria-label="Print colour" className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5">
      <span className="text-xs font-semibold text-slate-700">Colour for the whole design</span>
      <button type="button" className={button} disabled={disabled} onClick={() => onPick('#000000')}>Black</button>
      <button type="button" className={button} disabled={disabled} onClick={() => onPick('#ffffff')}>White</button>
      <ColorPicker value={own} onChange={setOwn} showHex={false} ariaLabel="Colour for the whole design" />
      <button type="button" className={button} disabled={disabled} onClick={() => onPick(own)}>Use this colour</button>
    </div>
  );
}
