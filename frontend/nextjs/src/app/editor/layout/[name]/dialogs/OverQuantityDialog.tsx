'use client';

import { useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useModalA11y } from '@/lib/use-modal-a11y';

/** More photos picked than the order's quantity: keep the first N or choose
 *  again. A hard cap, so there is no proceed-with-all choice — see "Order
 *  quantity" in CLAUDE.md. Also asked, with `room`, when Add Photos on a
 *  product of separate sides (a set of magnets) is given more photos than
 *  there are empty spaces left; `orderQty` is then how many spaces are free.
 *  With `oneDesign` the product takes one design whatever the quantity, and
 *  `orderQty` is how many images that design holds. */
export function OverQuantityDialog({ orderQty, selectedCount, onDecide, room = false, oneDesign = false }: {
  orderQty: number;
  selectedCount: number;
  onDecide: (keepFirst: boolean) => void;
  room?: boolean;
  oneDesign?: boolean;
}) {
  let title = 'More images than ordered';
  if (room) title = 'More photos than spaces';
  else if (oneDesign) title = 'One design per order';
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, null);
  return (
    <div className="fixed inset-0 overflow-hidden overscroll-contain z-[200003] flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="bg-white w-full sm:max-w-md sm:mx-4 rounded-t-2xl sm:rounded-xl shadow-xl ring-1 ring-slate-900/5 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4" />
        <div className="flex items-start gap-3 sm:gap-4">
          <div className="w-10 h-10 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[13px] sm:text-sm font-black text-slate-900 uppercase tracking-tight leading-tight">{title}</p>
            {oneDesign && !room && (
            <p className="text-[12px] text-slate-500 leading-relaxed mt-1.5">
              This product is printed with one design, the same on every piece you order. It takes <span className="font-black text-slate-800">{orderQty} {orderQty === 1 ? 'image' : 'images'}</span> but you selected <span className="font-black text-slate-800">{selectedCount}</span>. Keep the first {orderQty === 1 ? 'one' : orderQty}, or choose again to pick the {orderQty === 1 ? 'one' : 'ones'} you want.
            </p>
            )}
            {room && (
            <p className="text-[12px] text-slate-500 leading-relaxed mt-1.5">
              There {orderQty === 1 ? 'is' : 'are'} only <span className="font-black text-slate-800">{orderQty} empty {orderQty === 1 ? 'space' : 'spaces'}</span> left but you selected <span className="font-black text-slate-800">{selectedCount}</span>. Keep the first {orderQty}, or choose again to pick exactly the ones you want.
            </p>
            )}
            {!room && !oneDesign && (
            <p className="text-[12px] text-slate-500 leading-relaxed mt-1.5">
              Your order is for <span className="font-black text-slate-800">{orderQty} {orderQty === 1 ? 'image' : 'images'}</span> but you selected <span className="font-black text-slate-800">{selectedCount}</span>. Only {orderQty} can be printed on this order — keep the first {orderQty}, or choose again to pick exactly the ones you want.
            </p>
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-col sm:flex-row items-stretch gap-2">
          <button
            onClick={() => onDecide(true)}
            className="flex-1 min-h-[44px] px-4 py-3 text-[11px] font-black uppercase tracking-widest bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-all motion-safe:active:scale-95"
          >
            Keep first {orderQty}
          </button>
          <button
            onClick={() => onDecide(false)}
            className="flex-1 min-h-[44px] px-4 py-3 text-[11px] font-black uppercase tracking-widest bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-all motion-safe:active:scale-95"
          >
            Choose again
          </button>
        </div>
      </div>
    </div>
  );
}
