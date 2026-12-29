'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { hexColour, isWhite, matchColours, type UsedColour } from '@/lib/colour-match';
import { MIN_RASTER_PX, rasterFileName, rasterizeSvgUrl } from '@/lib/icon-raster';
import { ownIconUrl } from '@/lib/icon-source';
import { fetchColourArt, inksOf, rememberInks } from '@/lib/line-art';
import { transparentBackground } from '@/lib/print-sheet';
import { isLostLocalImage } from './editor-utils';
import type { RestoredPhotos } from './restored-photos';
import type { CanvasItem, ImageOverlay, Overlay, SurfaceState } from './types';

const BLACK = '#000000';
const ICON_PX = 1024;
/** A match settles in one change; more in a row would be a fault, and must not freeze the page. */
const MAX_CHANGES_IN_A_ROW = 5;

export type ColourMatch = 'same' | 'changed' | 'failed';

/** `anyColour`: every side is a product that is not white paper, so the one ink may be any colour. */
export function colourLimitText(limit: number, anyColour = false): string {
  if (limit > 1) return `in up to ${limit} colours`;
  return anyColour ? 'in one colour' : 'in black only';
}

/** Where one colour prints: black, or where any colour may, the most used of the
 *  others. Things start black, or white on a dark product, so those never outvote
 *  a colour someone chose (a new icon must not turn their red back), and white
 *  outvotes black. */
function oneInk(used: ReadonlyMap<string, UsedColour>, anyColour: boolean, picked: string | null): Map<string, string> {
  const most = [...used].filter(([c]) => c !== BLACK)
    .sort(([a, x], [b, y]) => Number(isWhite(a)) - Number(isWhite(b)) || y.amount - x.amount);
  const ink = (anyColour && (picked || most[0]?.[0])) || BLACK;
  return new Map([...used.keys()].filter(c => c !== ink).map(c => [c, ink]));
}

/** An overlay with its colours passed through `change`. */
function repaint(o: Overlay, change: (colour: string) => string): Overlay {
  const swap = (colour: string) => {
    const hex = hexColour(colour);
    return hex ? change(hex) : colour;
  };
  if (o.type === 'image') return o;
  if (o.type === 'shape') return { ...o, fill: swap(o.fill), stroke: o.strokeWidth > 0 ? swap(o.stroke || BLACK) : o.stroke };
  return { ...o, color: swap(o.color || BLACK) };
}

/** The colours an overlay other than a picture prints. */
function coloursOf(o: Overlay): string[] {
  if (o.type === 'image') return [];
  const shown = o.type === 'shape'
    ? o.opacity === 0 ? [] : [o.fill, o.strokeWidth > 0 ? o.stroke || BLACK : null]
    : o.text.trim() ? [o.color || BLACK] : [];
  return shown.map(hexColour).filter((c): c is string => c !== null);
}

/**
 * Keeps the whole design, every side together, within the number of colours the
 * order prints in. Pictures and icons become solid shapes in exact colours;
 * past the number, the closest colours become one (lib/colour-match.ts). It runs
 * on the page's cards whenever they change, never on the card being edited, so
 * the customer sees the result before ordering, and once more at the submit.
 * The server only checks what arrives (`refuse_colours`).
 */
export function useColourLimit({
  limit, ready, layout, surfaceStates, canvases, activeSurfaceKey, surfaceStatesRef, canvasesRef,
  setSurfaceStates, setCanvases, renderCanvas, getFileUrl, apiBase, getAuthHeaders, restoredPhotos, onChanged,
}: {
  /** 1 is black only; undefined for a layout that prints any colour. */
  limit: number | undefined;
  /** The design is on the page and nobody is editing a card. */
  ready: boolean;
  layout: any;
  surfaceStates: SurfaceState[];
  canvases: CanvasItem[];
  activeSurfaceKey: string;
  surfaceStatesRef: { current: SurfaceState[] };
  canvasesRef: { current: CanvasItem[] };
  setSurfaceStates: Dispatch<SetStateAction<SurfaceState[]>>;
  setCanvases: Dispatch<SetStateAction<CanvasItem[]>>;
  renderCanvas: (item: CanvasItem, options: { thumbnail: boolean; layoutOverride: any }) => Promise<string | null>;
  getFileUrl: (file: File) => string;
  apiBase: string;
  getAuthHeaders: () => Record<string, string>;
  restoredPhotos: RestoredPhotos;
  /** The design was just changed: the customer must see it, so nothing may cover it. */
  onChanged: () => void;
}) {
  const [matching, setMatching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // What each picture was made into, so a run that is overtaken, or a logo used twice, converts nothing again.
  const [madeFrom] = useState(() => new WeakMap<object, Map<string, Promise<File | null>>>());
  const converted = (from: object, key: string, make: () => Promise<File | null>) => {
    const made = madeFrom.get(from) ?? new Map<string, Promise<File | null>>();
    madeFrom.set(from, made);
    const art = made.get(key) ?? make();
    made.set(key, art);
    const forget = () => { made.delete(key); };
    void art.then(file => { if (!file) forget(); }, forget);
    return art;
  };

  /** The colour the customer just chose for the whole design, until a run has applied it. */
  const picked = useRef<string | null>(null);

  /** null when a card was changed while it was being matched: start over. */
  const matchOnce = async (): Promise<ColourMatch | null> => {
    if (!limit) return 'same';
    const chosen = picked.current;
    const sides = surfaceStatesRef.current.map(s => ({
      def: s.def, white: transparentBackground(s.def.printSheet),
      cards: s.key === activeSurfaceKey ? canvasesRef.current : s.canvases,
    }));
    let failed = false;
    const anyColour = sides.every(s => s.white);

    // A restored picture is on screen as a smaller preview; the server holds the one that prints.
    const original = async (file: File): Promise<File> => {
      const held = restoredPhotos.serverPhotoOf(file);
      if (!held) return file;
      const res = await fetch(`${apiBase}/photos/${held.uploadId}/preview?size=full`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(`photo ${res.status}`);
      return new File([await res.blob()], file.name, { type: 'image/png' });
    };
    const printed = (file: File, white: boolean) => inksOf(file)?.filter(([ink]) => white || !isWhite(ink));
    const fits = (file: File, white: boolean) => {
      const inks = printed(file, white);
      if (!inks) return false;
      if (limit > 1) return inks.length <= limit;
      return inks.every(([ink]) => ink === BLACK) || (anyColour && inks.length === 1);
    };
    const withFile = (o: ImageOverlay, file: File): ImageOverlay => ({
      ...o, source: 'local', src: getFileUrl(file), originalFile: file, fileId: undefined, altFile: undefined, versions: undefined, isLineArt: true,
    });

    /** The picture in exact colours, itself when it already is. */
    const solid = async (o: { type: 'image' } & ImageOverlay, white: boolean, canvas: any): Promise<Overlay> => {
      if (o.opacity === 0 || isLostLocalImage(o)) return o;
      const whole = o.opacity === 1 ? o : { ...o, opacity: 1 };
      if (o.originalFile && fits(o.originalFile, white)) return whole;
      setMatching(true);
      try {
        const [w, h] = [o.width * (canvas?.width || 1), o.height * (canvas?.height || 1)];
        const px = (side: number) => Math.max(MIN_RASTER_PX, Math.round((side / Math.max(w, h)) * ICON_PX));
        const key = o.originalFile ? '' : `${o.src} ${px(w)}x${px(h)}`;
        const art = await converted(o.originalFile ?? madeFrom, `${key} ${limit} ${white}`, async () => {
          const source = await original(o.originalFile ?? await rasterizeSvgUrl(ownIconUrl(o.src), px(w), px(h), rasterFileName(o.label)));
          const made = await fetchColourArt(source, apiBase, getAuthHeaders, { colours: limit, white });
          if (made !== source || !o.originalFile) return made;
          rememberInks(o.originalFile, inksOf(source)!);
          return o.originalFile;
        });
        if (art && art === o.originalFile) return whole;
        if (art) return { ...whole, ...withFile(whole, art), type: 'image' };
      } catch (err) {
        console.error('[colours]', err);
      }
      failed = true;
      return o;
    };

    const next = [];
    for (const side of sides) {
      const cards = [];
      for (const card of side.cards) {
        const overlays: Overlay[] = [];
        // One at a time: the server converts one picture at a time.
        for (const o of card.overlays) overlays.push(o.type === 'image' ? await solid(o, side.white, side.def.canvas) : o);
        cards.push({ card, overlays });
      }
      next.push({ ...side, cards });
    }

    const used = new Map<string, UsedColour>();
    const add = (colour: string, amount: number, inPicture: boolean) => {
      const u = used.get(colour);
      used.set(colour, { amount: (u?.amount ?? 0) + amount, inPicture: inPicture || !!u?.inPicture });
    };
    for (const { white, cards } of next) for (const { overlays } of cards) for (const o of overlays) {
      if (o.type === 'image') {
        if (o.originalFile) printed(o.originalFile, white)?.forEach(([ink, pixels]) => add(ink, pixels, true));
      } else coloursOf(o).forEach(c => { if (white || !isWhite(c)) add(c, 1, false); });
    }
    const changes = limit === 1
      ? oneInk(used, anyColour, chosen)
      : matchColours(used, limit, next.every(s => s.white));

    const drawn = new Map<CanvasItem, CanvasItem>();
    for (const { def, white, cards } of next) {
      const change = (c: string) => ((white || !isWhite(c)) && changes.get(c)) || c;
      for (const { card, overlays } of cards) {
        for (const [i, o] of overlays.entries()) {
          if (o.type !== 'image') {
            if (coloursOf(o).some(c => change(c) !== c)) overlays[i] = repaint(o, change);
            continue;
          }
          const recolour = new Map((o.originalFile ? printed(o.originalFile, white) ?? [] : [])
            .map(([ink]) => [ink, change(ink)] as const).filter(([from, to]) => from !== to));
          if (recolour.size === 0) continue;
          setMatching(true);
          const art = await converted(o.originalFile!, `${limit} ${white} ${[...recolour]}`, async () =>
            fetchColourArt(await original(o.originalFile!), apiBase, getAuthHeaders, { colours: limit, white, recolour }));
          if (art) overlays[i] = { ...o, ...withFile(o, art), type: 'image' };
          else failed = true;
        }
        if (overlays.every((o, i) => o === card.overlays[i])) continue;
        const item = { ...card, overlays };
        drawn.set(card, { ...item, dataUrl: await renderCanvas(item, { thumbnail: true, layoutOverride: { ...layout, ...def } }) });
      }
    }
    const onPage = () => new Set(surfaceStatesRef.current.flatMap(s => (s.key === activeSurfaceKey ? canvasesRef.current : s.canvases)));
    const now = onPage();
    if ([...drawn.keys()].some(card => !now.has(card))) return null;
    if (picked.current === chosen) picked.current = null;
    if (drawn.size > 0) {
      // By the card itself, so one changed in this very moment is left alone.
      const swap = (cards: CanvasItem[]) => (cards.some(c => drawn.has(c)) ? cards.map(c => drawn.get(c) ?? c) : cards);
      setSurfaceStates(prev => prev.map(s => ({ ...s, canvases: swap(s.canvases) })));
      setCanvases(swap);
      // Their own choice needs no warning.
      setNotice(chosen ? null : `This product prints ${colourLimitText(limit, anyColour)}, so we changed some of your design to match. Please check it before you continue.`);
      onChanged();
    }
    if (failed) return 'failed';
    // The next run, or the submit, must read the changed cards: wait until the page holds them.
    const waiting = () => [...onPage()].some(c => drawn.has(c));
    for (let i = 0; i < 100 && waiting(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    return drawn.size > 0 ? 'changed' : 'same';
  };

  const latest = useRef(matchOnce);
  useEffect(() => { latest.current = matchOnce; });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waitingRun = useRef<Promise<ColourMatch> | null>(null);
  const changes = useRef({ total: 0, inARow: 0 });
  /** Match the design now, one run at a time; a run still waiting does for every
   *  caller. 'changed' also when a run under way at the call changed it. */
  const matchNow = useCallback(async (): Promise<ColourMatch> => {
    const before = changes.current.total;
    waitingRun.current ??= queue.current.then(async () => {
      waitingRun.current = null;
      try {
        let match = await latest.current();
        while (match === null) match = await latest.current();
        changes.current = match === 'changed'
          ? { total: changes.current.total + 1, inARow: changes.current.inARow + 1 } : { ...changes.current, inARow: 0 };
        return match;
      } catch (err) {
        console.error('[colours]', err);
        return 'failed' as const;
      } finally { setMatching(false); }
    });
    queue.current = waitingRun.current;
    const match = await waitingRun.current;
    return match === 'same' && changes.current.total !== before ? 'changed' : match;
  }, []);

  useEffect(() => {
    if (limit && ready && changes.current.inARow < MAX_CHANGES_IN_A_ROW) void matchNow();
  }, [limit, ready, canvases, surfaceStates, matchNow]);

  const pickColour = useCallback((colour: string) => { picked.current = colour; void matchNow(); }, [matchNow]);
  const canPickColour = limit === 1 && surfaceStates.every(s => transparentBackground(s.def.printSheet))
    && [...canvases, ...surfaceStates.flatMap(s => s.canvases)].some(c => c.overlays.length > 0);

  return { matching, matchNow, canPickColour, pickColour, colourNotice: notice, dismissColourNotice: useCallback(() => setNotice(null), []) };
}
