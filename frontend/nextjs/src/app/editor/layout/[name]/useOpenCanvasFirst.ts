'use client';

import { useEffect, useRef } from 'react';

import { isUntouchedCard } from './blank-design';
import type { LayoutTemplate } from './layout-template';
import type { CanvasItem } from './types';

/** A one-design product opens straight in the canvas editor, once per page
 *  load and only while nothing is on the card: a saved design, or photos
 *  already added, leave the customer on the page. */
export function useOpenCanvasFirst({ enabled, cards, hasPhotos, photosComing, template, surfaceKey, open }: {
  /** The product asks for it, the restore has settled and no first step (the template picker) is up. */
  enabled: boolean;
  cards: ReadonlyArray<CanvasItem>;
  hasPhotos: boolean;
  /** Photos of an earlier order are being placed again: the customer meets them, and any question about them, on the page. */
  photosComing: boolean;
  template: LayoutTemplate | null;
  surfaceKey: string;
  open: () => void;
}) {
  const decidedRef = useRef(false);
  useEffect(() => {
    if (photosComing) decidedRef.current = true;
    if (!enabled || decidedRef.current || (cards.length === 0 && !hasPhotos)) return;
    decidedRef.current = true;
    if (!hasPhotos && cards.length === 1 && isUntouchedCard(cards[0], template, surfaceKey)) open();
  }, [enabled, cards, hasPhotos, photosComing, template, surfaceKey, open]);
}
