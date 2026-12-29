'use client';

import { useState } from 'react';

import { ColorPicker } from '@/components/ColorPicker';
import { versionName } from './colour-versions';

interface Props {
  /** The ways this picture can print, and the one on the card. */
  versions: File[];
  current?: File;
  getFileUrl: (file: File) => string;
  productUrl?: string | null;
  onUse: (version: File) => void;
  /** Set where a colour of the customer's own may be picked; `from` is the black version. */
  onOwn?: (colour: string, from: File) => void;
}

/** "Print as" for a selected picture, each way drawn on the product picture. */
export function ColourVersions({ versions, current, getFileUrl, productUrl, onUse, onOwn }: Props) {
  const [own, setOwn] = useState('#dc2626');
  const black = onOwn && versions.find(v => versionName(v) === 'Black');
  return (
    <div role="group" aria-label="Print as" className="space-y-2">
      <p className="text-[11px] font-medium uppercase text-slate-500">Print as</p>
      <div className="grid grid-cols-3 gap-2">
        {versions.map((file, i) => {
          const label = versionName(file);
          return (
            <button key={`${label}${i}`} type="button" aria-pressed={file === current} onClick={() => onUse(file)}
              className={`rounded-lg border-2 p-1 transition-colors ${file === current ? 'border-indigo-600' : 'border-slate-200 hover:border-indigo-300'}`}>
              <span className={`relative block aspect-square overflow-hidden rounded-lg ${label === 'White' && !productUrl ? 'bg-slate-700' : 'bg-white'}`}>
                {productUrl && <img src={productUrl} crossOrigin="anonymous" alt="" className="absolute inset-0 w-full h-full object-cover" />}
                <img src={getFileUrl(file)} alt="" className="absolute inset-[8%] w-[84%] h-[84%] object-contain" />
              </span>
              <span className="block mt-1 text-[10px] font-medium uppercase text-slate-700">{label}</span>
            </button>
          );
        })}
      </div>
      {black && (
        <div className="flex items-center justify-between gap-2">
          <ColorPicker value={own} onChange={setOwn} showHex={false} ariaLabel="Your own colour" />
          <button type="button" onClick={() => onOwn(own, black)}
            className="min-h-9 px-3 rounded-lg border border-indigo-200 bg-indigo-50 text-[11px] font-medium uppercase text-indigo-700 hover:bg-indigo-100">
            Use your colour
          </button>
        </div>
      )}
    </div>
  );
}
