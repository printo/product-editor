'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';

import { surfaceGeometry, type LayoutTemplate } from './layout-template';
import { blankCard } from './template-authoring';
import type { CanvasItem, SurfaceState } from './types';

/** A vector layout is designed with text and shapes, so it
 *  needs no photo: every side gets one blank card as soon as the restore has
 *  answered. Cards otherwise only come from photos. */
export function useVectorCards({
  layout, ready, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey, template, renderCanvas,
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
}) {
  // The open side's cards are `canvases`; every other side's are on its state.
  const isBare = (s: SurfaceState) => (s.key === activeSurfaceKey ? canvases : s.canvases).length === 0;
  const wanted = Boolean(layout?.vectorOutput) && ready && surfaceStates.some(isBare);

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    (async () => {
      const cards = new Map<string, CanvasItem[]>();
      for (const s of surfaceStates) {
        if (!isBare(s)) continue;
        const card = blankCard(s.def, template?.decoration ?? null, null, surfaceGeometry(s.def));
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
