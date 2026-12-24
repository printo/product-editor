'use client';

import { useId, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';

/** Asked before moving to another side or design in the canvas editor, or closing a full-screen editor (its close button or Back), with changes that were not saved. */
export function UnsavedSideDialog({ onLeave, onStay }: { onLeave: () => void; onStay: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  useModalA11y(dialogRef, onStay, true, stayRef);
  const titleId = useId();
  const messageId = useId();
  return (
    <div className="fixed inset-0 overflow-hidden overscroll-contain z-[200003] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div ref={dialogRef} className="bg-white rounded-xl shadow-xl ring-1 ring-slate-900/5 w-full max-w-sm mx-4 p-7" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={messageId}>
        <p id={titleId} className="text-sm font-black text-slate-900 uppercase tracking-tight mb-2">Your changes are not saved</p>
        <p id={messageId} className="text-xs text-slate-500 leading-relaxed mb-6">If you move on now, the changes you made here will be lost. To keep them, stay here and save them first.</p>
        <div className="flex items-center gap-3">
          <button
            ref={stayRef}
            onClick={onStay}
            className="flex-1 py-3 text-xs font-black uppercase tracking-widest bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-all motion-safe:active:scale-95"
          >
            Stay here
          </button>
          <button
            onClick={onLeave}
            className="flex-1 py-3 text-xs font-black uppercase tracking-widest bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-all motion-safe:active:scale-95"
          >
            Lose changes
          </button>
        </div>
      </div>
    </div>
  );
}
