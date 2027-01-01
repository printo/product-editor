'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { normalizeLayout, filterSurfaces, type NormalizedLayout } from '@/lib/layout-utils';
import { coverSurfaceDefs } from '@/lib/calendar-covers';
import { calendarPageCount, calendarPhotoSlots, monthHeadingEnabled, printedHolidayLocale } from '@/lib/calendar';
import type { BookLayoutLike } from '@/lib/book-layout';
import { DEFAULT_OVERLAY_FONT, pickerFonts } from '@/lib/overlay-fonts';
import { reconcilePageCount } from './book-pages';
import type { FitMode, SurfaceState } from './types';
import { isLayoutTemplate, type LayoutTemplate } from './layout-template';
import type { OrientationReport } from './orientation';

type Setter<T> = Dispatch<SetStateAction<T>>;

export const MAX_COLOURS = 8;

/** How many colours this order prints in: 1 is black only, undefined any (or,
 *  on a colour layout on the dashboard, not chosen yet). In the embed the
 *  number is the session's, and an order without one prints in black, as the
 *  server has it (`colour_limit`). On the dashboard staff choose it as the
 *  layout opens (ColourCountDialog), and it rides the address. */
function colourLimitOf(ink: unknown, sessionColours: unknown, embedded: boolean): number | undefined {
  if (ink === 'black') return 1;
  if (ink !== 'colour') return undefined;
  const n = Number(embedded ? sessionColours : new URLSearchParams(window.location.search).get('colours'));
  if (Number.isInteger(n) && n >= 1 && n <= MAX_COLOURS) return n;
  return embedded ? 1 : undefined;
}

/** Loads the layout through /editor/init (layout JSON, fonts, and in the embed
 *  the session's order id and quantity) and seeds the page state from it; also
 *  loads the selected Google fonts. The state stays the page's; this sets it. */
export function useLayoutLoader({
  layoutName, embedToken, status, apiBase, getAuthHeaders, orderId, setOrderId, setSessionQty,
  selectedFonts, setSelectedFonts, setFontLanguages, loadGoogleFont, setError, setLayout, setLayoutLoading,
  setNormalizedLayoutState, setSurfaceStates, setActiveSurfaceKey, setBookPageCount, setBookHiddenPages,
  urlTemplateId, setActiveTemplate, setTemplateNotice, urlOrientation, setOrientationReport, layoutVersionRef,
}: {
  /** Receives the layout's version as served (`layout_version`), for telling
   *  a restored order that the product has changed since. */
  layoutVersionRef?: { current: number | null };
  layoutName: string;
  embedToken: string | null;
  status: string;
  apiBase: string;
  getAuthHeaders: () => Record<string, string>;
  orderId: string;
  setOrderId: Setter<string>;
  setSessionQty: Setter<number | null>;
  selectedFonts: string[];
  setSelectedFonts: Setter<string[]>;
  setFontLanguages: Setter<Record<string, string[]>>;
  loadGoogleFont: (font: string) => void;
  setError: Setter<string | null>;
  setLayout: Setter<any>;
  setLayoutLoading: Setter<boolean>;
  setNormalizedLayoutState: Setter<NormalizedLayout | null>;
  setSurfaceStates: Setter<SurfaceState[]>;
  setActiveSurfaceKey: Setter<string>;
  setBookPageCount: Setter<number>;
  setBookHiddenPages: Setter<Record<string, SurfaceState>>;
  /** `?template=` from the address; loaded with the layout in the same call. */
  urlTemplateId?: string | null;
  setActiveTemplate?: Setter<LayoutTemplate | null>;
  /** Told when the address named a template that is no longer available. */
  setTemplateNotice?: Setter<string | null>;
  /** Dashboard `?orientation=`; sent with the layout request. */
  urlOrientation?: 'portrait' | 'landscape' | null;
  /** What the server did with the orientation: see services/layout_orientation.py. */
  setOrientationReport?: Setter<OrientationReport | null>;
}) {
  // (Fonts are no longer fetched here — they're batched with the layout JSON
  //  in the single /editor/init request below.)

  useEffect(() => {
    // The default is loaded even when ops didn't list it: older designs and
    // text without a family draw in it (lib/overlay-fonts.ts).
    new Set([DEFAULT_OVERLAY_FONT, ...selectedFonts]).forEach(f => loadGoogleFont(f));
  }, [selectedFonts, loadGoogleFont]);

  useEffect(() => {
    const canFetch = embedToken || status === 'authenticated';
    if (!canFetch || !layoutName) return;

    const fetchLayout = async () => {
      setLayoutLoading(true);
      try {
        // C6 batched mount: one round trip for layout JSON + fonts list.
        // /editor/init re-uses GetLayoutView's cache, so no extra disk hit.
        const surfacesParam = new URLSearchParams(window.location.search).get('surfaces') || '';
        const baseInitUrl = `${apiBase}/editor/init?layout=${encodeURIComponent(layoutName)}${surfacesParam ? `&surfaces=${encodeURIComponent(surfacesParam)}` : ''}${urlOrientation ? `&orientation=${urlOrientation}` : ''}`;
        // The template named on the address comes back with the layout.
        // A link to a template that has since been unpublished must not
        // take the editor down with it: retry without, and say so.
        let res = await fetch(urlTemplateId ? `${baseInitUrl}&template=${encodeURIComponent(urlTemplateId)}` : baseInitUrl, {
          headers: { ...getAuthHeaders(), Accept: 'application/json' },
        });
        if (!res.ok && urlTemplateId && (res.status === 404 || res.status === 400)) {
          res = await fetch(baseInitUrl, { headers: { ...getAuthHeaders(), Accept: 'application/json' } });
          if (res.ok) setTemplateNotice?.('That template is no longer available. You can pick another one, or start blank.');
        }
        if (!res.ok) {
          if (res.status === 404) setError('Layout not found.');
          else if (res.status === 401 && embedToken) setError('This editing session has expired or the link is not valid. Please open the editor again from your order.');
          else setError((res.status === 400 && (await res.json().catch(() => null))?.detail) || 'Failed to load layout.');
          return;
        }
        const payload = await res.json();
        const item = payload.layout;
        if (layoutVersionRef) layoutVersionRef.current = typeof payload.layout_version === 'number' ? payload.layout_version : null;
        setOrientationReport?.(payload.orientation ?? null);
        if (isLayoutTemplate(payload.template)) {
          setActiveTemplate?.(payload.template);
        }
        // Embed mode adopts the SESSION order id (Phase 3): the proxy injects
        // it upstream and editor/init echoes it, so autosave/restore and the
        // eventual submit all key the same server row — an iframe reload
        // without ?order_id= no longer orphans the design. Set BEFORE
        // setLayout so React batches them and the run-once restore effect
        // fires with the adopted id. Dashboard: payload.order_id is null.
        if (embedToken && typeof payload.order_id === 'string' && payload.order_id && payload.order_id !== orderId) {
          setOrderId(payload.order_id);
        }
        // Adopt the SESSION quantity when the caller set one — it outranks the
        // ?qty=N URL param because it is what editor/render enforces. Absent
        // (null) leaves the URL fallback in place; the layout resolves before
        // any file pick, so this is set before the first qty comparison runs.
        if (typeof payload.qty === 'number' && Number.isInteger(payload.qty) && payload.qty > 0) {
          setSessionQty(payload.qty);
        }
        if (Array.isArray(payload.fonts) && payload.fonts.length) {
          setSelectedFonts(pickerFonts(payload.fonts));
        }
        if (payload.font_languages) setFontLanguages(payload.font_languages);
        let normalized: NormalizedLayout;
        let initSurfaces: SurfaceState[];
        // A book's surfaces are the customer's chosen page count, not a
        // fixed list — normalizeLayout() has no concept of that, so build
        // surfaceStates via the same reconciliation used for every later
        // page-count change (book-pages.ts::reconcilePageCount), starting
        // from the template's default count (BOOK_LAYOUT_PRD.md D2/R1).
        if (item.productType === 'book') {
          const { visible, resolvedCount } = reconcilePageCount(item as BookLayoutLike, undefined, [], {});
          initSurfaces = visible;
          setBookPageCount(resolvedCount);
          setBookHiddenPages({});
          normalized = {
            name: item.name || '',
            type: 'product',
            surfaces: visible.map(s => s.def),
            tags: item.tags || [],
            createdAt: item.createdAt ?? null,
            updatedAt: item.updatedAt ?? null,
            createdBy: item.createdBy || '',
            updatedBy: item.updatedBy || '',
            metadata: item.metadata || [],
            _raw: item,
          };
        } else {
          normalized = normalizeLayout(item);
          if (surfacesParam) {
            normalized = filterSurfaces(normalized, surfacesParam.split(',').map(s => s.trim()));
          }
          initSurfaces = normalized.surfaces.map(s => ({
            key: s.key,
            label: s.label,
            def: s,
            files: [],
            canvases: [],
            globalFitMode: 'contain' as FitMode,
          }));
          // A calendar's front and back cover sheets ride along as surfaces
          // after the month surface (which stays first: it is the layout the
          // page opens on). They are never counted as sides; see
          // lib/calendar-covers.ts.
          if (item.productType === 'calendar') {
            const covers = coverSurfaceDefs(item);
            if (covers.length > 0) {
              normalized = { ...normalized, surfaces: [...normalized.surfaces, ...covers] };
              initSurfaces = [
                ...initSurfaces,
                ...covers.map(def => ({
                  key: def.key, label: def.label, def, files: [], canvases: [], globalFitMode: 'cover' as FitMode,
                })),
              ];
            }
          }
        }
        setNormalizedLayoutState(normalized);
        setSurfaceStates(initSurfaces);
        const firstKey = normalized.surfaces[0]?.key || 'default';
        setActiveSurfaceKey(firstKey);
        const firstSurface = normalized.surfaces[0];
        setLayout({
          id: item.name,
          name: item.name,
          displayName: item.displayName || null,
          productType: item.productType || null,
          vectorOutput: item.vectorOutput === true,
          vectorInk: item.vectorInk,
          vectorColours: colourLimitOf(item.vectorInk, payload.colours, Boolean(embedToken)),
          singleDesign: item.singleDesign === true,
          splitPanels: item.splitPanels,
          dimensions: firstSurface?.canvas?.widthMm && firstSurface?.canvas?.heightMm
            ? `${firstSurface.canvas.widthMm.toFixed(2)}x${firstSurface.canvas.heightMm.toFixed(2)}mm` : null,
          height: firstSurface?.canvas?.height || 0,
          canvas: firstSurface?.canvas || {},
          frames: firstSurface?.frames || [],
          tags: item.tags || [],
          maskUrl: firstSurface?.maskUrl || null,
          maskOnExport: firstSurface?.maskOnExport ?? false,
          frameMaskUrl: firstSurface?.frameMaskUrl ?? null,
          artworkMaskUrl: firstSurface?.artworkMaskUrl ?? null,
          printSheet: firstSurface?.printSheet ?? { mode: 'canvas' },
          createdAt: item.createdAt || null,
          updatedAt: item.updatedAt || null,
          createdBy: item.createdBy || 'System',
          updatedBy: item.updatedBy || 'System',
          metadata: item.metadata || [],
          weekStart: item.calendar?.weekStart || 'sunday',
          // null when the print carries no holidays (holidaySource off/absent).
          holidayLocale: printedHolidayLocale(item.calendar),
          calendarShowMonthName: monthHeadingEnabled(item.calendar),
          calendarPageCount: calendarPageCount(item),
          calendarPhotoSlots: calendarPhotoSlots(item),
          calendarDefaultYear: item.monthRange?.defaultYear ?? 'current',
          // Where the date grid sits on a page (fractions), for drawing it on the cards.
          calendarBlocks: Array.isArray(item.calendars) ? item.calendars : [],
          calendarSurfaceOverrides: item.surfaceOverrides && typeof item.surfaceOverrides === 'object' ? item.surfaceOverrides : {},
        });
      } catch {
        setError('Failed to load layout.');
      } finally {
        setLayoutLoading(false);
      }
    };
    fetchLayout();
    // orderId is read only for the embed adoption comparison — including it
    // would re-fetch the layout every time the id is adopted (loop).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutName, embedToken, status, apiBase, getAuthHeaders, urlTemplateId, urlOrientation]);

}

/** Keeps the page's `layout` (canvas, frames, mask, dimensions) on the active
 *  surface of a multi-surface product. */
export function useActiveSurfaceLayout({ activeSurfaceKey, activeSurface, normalizedLayoutState, setLayout }: {
  activeSurfaceKey: string;
  activeSurface: SurfaceState | undefined;
  normalizedLayoutState: NormalizedLayout | null;
  setLayout: Setter<any>;
}) {
  useEffect(() => {
    if (!activeSurface?.def || !normalizedLayoutState) return;
    setLayout((prev: any) => prev ? {
      ...prev,
      canvas: activeSurface.def.canvas,
      frames: activeSurface.def.frames,
      maskUrl: activeSurface.def.maskUrl,
      maskOnExport: activeSurface.def.maskOnExport,
      frameMaskUrl: activeSurface.def.frameMaskUrl,
      artworkMaskUrl: activeSurface.def.artworkMaskUrl,
      printSheet: activeSurface.def.printSheet,
      dimensions: activeSurface.def.canvas?.widthMm && activeSurface.def.canvas?.heightMm
        ? `${activeSurface.def.canvas.widthMm.toFixed(2)}x${activeSurface.def.canvas.heightMm.toFixed(2)}mm` : prev?.dimensions,
    } : prev);
  }, [activeSurfaceKey, activeSurface?.def, normalizedLayoutState, setLayout]);
}
