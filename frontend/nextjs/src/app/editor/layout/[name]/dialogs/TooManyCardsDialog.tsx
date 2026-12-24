'use client';

import { useRef, useState } from 'react';
import { clsx } from 'clsx';
import { Check, X } from 'lucide-react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { isWaitingFrame } from '../card-photos';
import type { CanvasItem } from '../types';

/** A design that came back with more cards than are ordered now: the customer
 *  picks the ones to keep. The first ones are ticked already, so one tap is
 *  enough. Same shell as AutoFillPickerDialog. */
export function TooManyCardsDialog({ cards, allowed, oneDesign, photosPerCard, onKeep, onClose }: {
  cards: CanvasItem[];
  allowed: number;
  oneDesign: boolean;
  photosPerCard: number;
  onKeep: (kept: Set<number>) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, null);
  const [kept, setKept] = useState(() => new Set(cards.slice(0, allowed).map((_, i) => i)));
  const noun = (n: number) => `${oneDesign ? 'design' : photosPerCard > 1 ? 'card' : 'image'}${n === 1 ? '' : 's'}`;
  const isFull = kept.size >= allowed;
  const toggle = (i: number) => setKept(prev => {
    if (allowed === 1) return new Set([i]);
    const next = new Set(prev);
    if (!next.delete(i) && next.size < allowed) next.add(i);
    return next;
  });
  return (
    <div className="fixed inset-0 overflow-hidden overscroll-contain z-[200003] flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Choose ${allowed} ${noun(allowed)} to keep`}
        className="bg-white w-full sm:max-w-lg sm:mx-4 rounded-t-2xl sm:rounded-xl shadow-xl ring-1 ring-slate-900/5 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 max-h-[88vh] sm:max-h-[80vh] flex flex-col"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4 shrink-0" />
        <div className="flex items-start justify-between gap-3 shrink-0">
          <p className="text-[13px] sm:text-sm font-black text-slate-900 uppercase tracking-tight">Choose {allowed} {noun(allowed)} to keep</p>
          <button onClick={onClose} aria-label="Close" className="p-2 -mt-1 -mr-1 hover:bg-slate-100 rounded-lg transition-all shrink-0">
            <X className="w-4 h-4 text-slate-500" />
          </button>
        </div>
        <p className="text-[12px] text-slate-500 leading-relaxed mt-1.5 mb-4 shrink-0">
          {oneDesign ? `This product is printed with one design, but you have ${cards.length} saved.` : `Your order is for ${allowed}, but this design has ${cards.length} ${noun(cards.length)}.`}{' '}
          {allowed === 1 ? `Tap the ${noun(1)} you want to keep.` : `The first ${allowed} are selected. To change one, tap it to leave it out, then tap another.`} The rest will be removed.
        </p>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 mb-5 flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar">
          {cards.map((card, i) => {
            const isKept = kept.has(i);
            return (
              <button
                key={i}
                aria-pressed={isKept}
                aria-label={`Image ${i + 1}`}
                disabled={!isKept && isFull && allowed > 1}
                onClick={() => toggle(i)}
                className={clsx('relative aspect-square rounded-lg overflow-hidden border-2 bg-slate-50 transition-all motion-safe:active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed', isKept ? 'border-indigo-500 shadow-md shadow-indigo-200' : 'border-slate-200 hover:border-indigo-300')}
              >
                {card.dataUrl
                  ? <img src={card.dataUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-contain" />
                  : card.frames.some(isWaitingFrame) && <span className="block p-2 text-[10px] font-semibold text-slate-500">Photo not on this device</span>}
                <span className="absolute bottom-1 left-1 px-1.5 rounded-full bg-white/90 text-[10px] font-bold text-slate-700">{i + 1}</span>
                {isKept && (
                  <span className="absolute top-1 right-1 w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                    <Check className="w-3.5 h-3.5" strokeWidth={3} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <button
          onClick={() => onKeep(kept)}
          disabled={kept.size === 0}
          className="w-full min-h-[48px] py-3.5 text-[11px] font-black uppercase tracking-widest bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed transition-all shrink-0"
        >
          {allowed === 1 ? 'Keep this one' : `Keep these ${kept.size}${isFull ? '' : ` (you can keep ${allowed})`}`}
        </button>
      </div>
    </div>
  );
}
