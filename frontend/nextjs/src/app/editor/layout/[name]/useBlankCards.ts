'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';

import { emptyCard } from './blank-design';
import type { LayoutTemplate } from './layout-template';
import type { CanvasItem, FitMode, SurfaceState } from './types';

/** Cards that start without a photo: a vector layout is designed with text
 *  and shapes, and a one-design product opens in the canvas editor, where its
 *  photo is added. Every side gets one blank card as soon as the restore has
 *  answered. Cards otherwise only come from photos. */
export function useBlankCards({
  layout, ready, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey, template, renderCanvas,
  hasPhotos = false, look,
}: {
  layout: any;
  /** The restore has settled: a saved design, if any, is already on screen. */
  ready: boolean;
  canvases: CanvasItem[];
  setCanvases: Dispatch<SetStateAction<CanvasItem[]>>;
  surfaceStates: SurfaceState[];
  setSurfaceStates: Dispatch<SetStateAction<SurfaceState[]>>;
  activeSurfaceKey: string;
  template: LayoutTemplate | null;
  renderCanvas: (item: CanvasItem, options: { thumbnail: boolean; layoutOverride: any }) => Promise<string | null>;
  /** Photos are in and their cards are on the way (a restore from the embedding page): no blank one. */
  hasPhotos?: boolean;
  /** Fit / Cover and blur the photo of a one-design card starts with. */
  look?: { fitMode: FitMode; blur: boolean };
}) {
  // The open side's cards are `canvases`; every other side's are on its state.
  const isBare = (s: SurfaceState) => (s.key === activeSurfaceKey ? canvases : s.canvases).length === 0;
  const wanted = Boolean(layout?.vectorOutput || (layout?.singleDesign && !hasPhotos)) && ready && surfaceStates.some(isBare);

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    (async () => {
      const cards = new Map<string, CanvasItem[]>();
      for (const s of surfaceStates) {
        if (!isBare(s)) continue;
        const card = emptyCard(s.def, template, layout.vectorOutput ? undefined : look);
        card.dataUrl = await renderCanvas(card, { thumbnail: true, layoutOverride: { ...layout, ...s.def } });
        cards.set(s.key, [card]);
      }
      if (cancelled) return;
      setSurfaceStates(prev => prev.map(s => (cards.has(s.key) ? { ...s, canvases: cards.get(s.key)! } : s)));
      const open = cards.get(activeSurfaceKey);
      if (open) setCanvases(open);
    })();
    return () => { cancelled = true; };
    // Runs when the page finds itself without a card; the rest is read then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
}
