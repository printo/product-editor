'use client';

import { useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { MAX_COLOURS } from '../useLayoutLoader';

/** Dashboard only: how many colours this order prints in, asked as a layout
 *  set to print in colour opens. There is no way past it, as nothing can be
 *  matched without the number. */
export function ColourCountDialog({ onPick }: { onPick: (colours: number) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, null);
  return (
    <div className="fixed inset-0 overflow-hidden overscroll-contain z-[200003] flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="colour-count-title"
        className="bg-white w-full sm:max-w-sm sm:mx-4 rounded-t-2xl sm:rounded-xl shadow-xl ring-1 ring-slate-900/5 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6"
      >
        <p id="colour-count-title" className="text-sm font-black text-slate-900 uppercase tracking-tight">How many colours will this print in?</p>
        <p className="text-[12px] text-slate-500 leading-relaxed mt-1.5 mb-4">
          Logos, icons and text are matched to this number. 1 prints in black only.
        </p>
        <div className="grid grid-cols-4 gap-2.5">
          {Array.from({ length: MAX_COLOURS }, (_, i) => i + 1).map(n => (
            <button
              key={n}
              onClick={() => onPick(n)}
              aria-label={n === 1 ? '1 colour, black only' : `${n} colours`}
              className="min-h-[48px] rounded-lg border-2 border-slate-200 text-base font-black text-slate-800 hover:border-indigo-500 hover:bg-indigo-50 transition-all"
            >
              {n}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
