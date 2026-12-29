'use client';

import { useState } from 'react';

import { ColorPicker } from '@/components/ColorPicker';
import { versionName } from '../colour-versions';

export interface ColourChoice {
  name: string;
  options: { file: File; url: string }[];
  /** The black version's address, when a colour of the customer's own may be picked. */
  ownFrom?: string;
  /** A version, `#rrggbb` for their own colour, or null to leave the picture out. */
  onPick: (picked: File | string | null) => void;
}

/** How one added picture should print, each way drawn on the product picture.
 *  A native modal, so it sits over the canvas editor. */
export function ColourChoiceDialog({ choice, productUrl }: { choice: ColourChoice; productUrl?: string | null }) {
  const [own, setOwn] = useState('#dc2626');
  const product = productUrl && <img src={productUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />;
  return (
    <dialog
      ref={el => { if (el && !el.open) el.showModal(); }}
      aria-labelledby="colour-choice-title"
      onCancel={e => { e.preventDefault(); choice.onPick(null); }}
      // Escape must close this window only, not the editor behind it.
      onKeyDown={e => e.stopPropagation()}
      className="m-auto w-[min(92vw,40rem)] rounded-xl bg-white p-4 shadow-xl ring-1 ring-slate-900/5 backdrop:bg-black/40"
    >
      <p id="colour-choice-title" className="text-sm font-black text-slate-900 uppercase tracking-tight">How should this print?</p>
      <p className="text-[12px] text-slate-500 mt-1 mb-3 truncate">{choice.name}. Check that all the lettering is there.</p>
      <div className={`grid gap-2.5 ${choice.ownFrom ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3'}`}>
        {choice.options.map(({ file, url }) => {
          const label = versionName(file);
          return (
            <button key={label} type="button" onClick={() => choice.onPick(file)}
              className="rounded-lg border-2 border-slate-200 p-2 hover:border-indigo-500 focus-visible:border-indigo-500 transition-colors">
              <span className={`relative block aspect-square overflow-hidden rounded-lg ${label === 'White' && !productUrl ? 'bg-slate-700' : 'bg-white'}`}>
                {product}
                <img src={url} alt="" className="absolute inset-[12%] w-[76%] h-[76%] object-contain" />
              </span>
              <span className="block mt-1.5 text-[11px] font-medium uppercase text-slate-700">{label}</span>
            </button>
          );
        })}
        {choice.ownFrom && (
          <div className="rounded-lg border-2 border-slate-200 p-2 text-center">
            <button type="button" aria-label="Use your own colour" onClick={() => choice.onPick(own)}
              className="relative block w-full aspect-square overflow-hidden rounded-lg bg-white">
              {product}
              {/* The black version's shape filled with the colour, so it follows the picker without asking the server. */}
              <span className="absolute inset-[12%]" style={{
                backgroundColor: own, maskImage: `url(${choice.ownFrom})`, maskSize: 'contain',
                maskRepeat: 'no-repeat', maskPosition: 'center',
              }} />
            </button>
            <ColorPicker value={own} onChange={setOwn} showHex={false} ariaLabel="Your own colour" className="justify-center mt-1.5" />
            <span className="block mt-1 text-[11px] font-medium uppercase text-slate-700">Your colour</span>
          </div>
        )}
      </div>
      <button type="button" onClick={() => choice.onPick(null)}
        className="mt-3 w-full min-h-9 rounded-lg text-[11px] font-medium uppercase text-slate-500 hover:bg-slate-50">
        Don&apos;t add this picture
      </button>
    </dialog>
  );
}
