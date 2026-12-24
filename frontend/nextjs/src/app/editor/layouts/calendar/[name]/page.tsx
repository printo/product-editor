'use client';

/**
 * Ops-only wrapper page that hosts CalendarLayoutEditor with real
 * load + save plumbing.
 *
 * Routes:
 *   /editor/layouts/calendar/new            → blank editor
 *   /editor/layouts/calendar/<existing>     → fetch + populate editor
 *
 * All API calls go through `/api/internal/proxy/*` — the server-side
 * proxy gated by the NextAuth session cookie + ops-team check. No
 * customer-facing exposure. Mirrors the existing /editor/layouts page's
 * proxy convention.
 *
 * `name` is immutable once a layout exists (2026-09-16) — the editor locks
 * that field for an existing layout (isExistingLayout prop) and there is no
 * rename path any more; edit displayName for anything customer-facing.
 */

import { coverFromJson } from '@/components/CalendarCoversPanel';
import { useEffect, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useHeader } from '@/context/HeaderContext';
import { CalendarLayoutEditor, type CalendarLayoutDraft } from '@/components/CalendarLayoutEditor';
import type {
  LayoutCalendarStyle,
  GenzPalette,
  HolidayEntry,
  HolidayLocale,
  LayoutCalendar,
} from '@/types/calendar';
import { layoutTagKeys, useLayoutTags } from '@/lib/layout-tags';

interface ExistingLayoutJson {
  name: string;
  displayName?: string;
  tagKeys?: string[];
  productType?: string;
  canvas?: {
    width?: number;
    height?: number;
    widthMm?: number;
    heightMm?: number;
    dpi?: number;
  };
  frames?: Array<{ x: number; y: number; width: number; height: number }>;
  calendars?: LayoutCalendar[];
  calendar?: LayoutCalendarStyle;
  monthRange?: { count?: number; defaultYear?: number | 'current' };
  maskUrl?: string | null;
  maskOnExport?: boolean;
  // Per-month overrides (PRD §10.2.1) — must round-trip through the editor
  // or re-saving an existing layout would wipe all customisations. Holistic-
  // audit fix.
  surfaceOverrides?: import('@/types/calendar').SurfaceOverrideMap;
  // Cover sheets must round-trip too, or re-saving would drop them.
  frontCover?: unknown;
  backCover?: unknown;
}

/** Preview holidays for one locale + year. A year with no file is a 404 — an
 *  empty year, not a failure; anything else rejects so the editor retries. */
async function loadHolidays(locale: HolidayLocale, year: number): Promise<HolidayEntry[]> {
  const r = await fetch(`/api/internal/proxy/holidays/${encodeURIComponent(locale)}/${year}`);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Holidays ${locale}/${year}: HTTP ${r.status}`);
  const body = (await r.json()) as { events?: HolidayEntry[] };
  return body.events ?? [];
}

function existingToInitial(layout: ExistingLayoutJson): Partial<CalendarLayoutDraft> {
  const count = layout.monthRange?.count ?? 12;
  const calCount = layout.calendars?.length ?? 1;
  return {
    name: layout.name,
    displayName: layout.displayName ?? '',
    tagKeys: layoutTagKeys(layout),
    mode: count === 1 && calCount === 12 ? 'poster' : 'multi-surface',
    canvasWidthMm: layout.canvas?.widthMm ?? 127,
    canvasHeightMm: layout.canvas?.heightMm ?? 177.8,
    dpi: layout.canvas?.dpi ?? 300,
    frames: layout.frames ?? [],
    calendars: layout.calendars ?? [],
    style: layout.calendar,
    defaultYear: layout.monthRange?.defaultYear ?? 'current',
    maskUrl: layout.maskUrl ?? null,
    maskOnExport: layout.maskOnExport ?? false,
    surfaceOverrides: layout.surfaceOverrides,
    frontCover: coverFromJson(layout.frontCover),
    backCover: coverFromJson(layout.backCover),
  };
}

const SAVED_TOAST_MS = 1500;

export default function CalendarLayoutEditorPage() {
  const router = useRouter();
  const params = useParams<{ name: string }>();
  const routeName = String(params?.name ?? 'new');
  const isNew = routeName === 'new';

  const [saveSuccess, setSaveSuccess] = useState(false);
  const { tags: tagOptions, error: tagOptionsError } = useLayoutTags();
  const { setTitle, setDescription, setCenterActions, setRightActions } = useHeader();
  useEffect(() => {
    setTitle('Calendar Editor');
    setDescription(isNew ? 'New calendar layout' : `Editing ${routeName}`);
    setCenterActions(null);
    setRightActions(null);
    return () => {
      setTitle('');
      setDescription('');
      setCenterActions(null);
      setRightActions(null);
    };
  }, [isNew, routeName, setTitle, setDescription, setCenterActions, setRightActions]);

  const [initial, setInitial] = useState<Partial<CalendarLayoutDraft> | null>(null);
  const [genzPalettes, setGenzPalettes] = useState<GenzPalette[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch the existing layout JSON (if any) + Gen-Z palettes. Preview
  // holidays depend on the draft's year/type/locale, so the editor asks for
  // them itself via loadHolidays.
  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setLoading(true);
      setLoadError(null);
      try {
        const tasks: Promise<unknown>[] = [
          fetch('/api/internal/proxy/calendar-styles/modern-genz').then((r) =>
            r.ok ? r.json() : null,
          ),
        ];
        if (!isNew) {
          tasks.push(
            fetch(`/api/internal/proxy/layouts/${encodeURIComponent(routeName)}`).then(
              async (r) => {
                if (!r.ok) {
                  throw new Error(`Layout '${routeName}' not found (HTTP ${r.status}).`);
                }
                return r.json();
              },
            ),
          );
        }
        const [styleRes, existing] = await Promise.all(tasks);
        if (cancelled) return;

        const palettes = (styleRes as { palettes?: GenzPalette[] } | null)?.palettes ?? [];
        setGenzPalettes(palettes);

        if (existing) {
          const layout = existing as ExistingLayoutJson;
          if (layout.productType !== 'calendar') {
            setLoadError(
              `Layout '${routeName}' is productType=${layout.productType ?? 'undefined'}, ` +
              `not 'calendar'. Use the regular layout editor.`,
            );
          } else {
            setInitial(existingToInitial(layout));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : 'Failed to load.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [isNew, routeName]);

  async function handleSave(
    layoutJson: Record<string, unknown>,
    displayName: string,
    maskFile: File | null,
    coverMaskFiles: Partial<Record<'frontCover' | 'backCover', File>> = {},
  ): Promise<Record<string, unknown> | undefined> {
    const name = String(layoutJson.name ?? routeName);
    if (!name) throw new Error('Layout name missing from serialised JSON.');

    // `name` is immutable once created (2026-09-16) — the editor locks the
    // identifier input once isExistingLayout is true, so this is always a
    // create (isNew) or an update to the SAME name, never a rename.
    // A newly chosen mask goes up as multipart: the server stores the PNG
    // (S3 on prod) and sets maskUrl itself. JSON otherwise, as before.
    let init: RequestInit;
    if (maskFile || coverMaskFiles.frontCover || coverMaskFiles.backCover) {
      const form = new FormData();
      form.append('name', name);
      form.append('display_name', displayName);
      form.append('layout_data', JSON.stringify(layoutJson));
      if (maskFile) form.append('mask', maskFile);
      // A cover's own mask goes up with it; the server sets that cover's maskUrl.
      if (coverMaskFiles.frontCover) form.append('mask_frontCover', coverMaskFiles.frontCover);
      if (coverMaskFiles.backCover) form.append('mask_backCover', coverMaskFiles.backCover);
      init = { method: 'POST', body: form };
    } else {
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, display_name: displayName, layout_data: layoutJson }),
      };
    }

    const res = await fetch(`/api/internal/proxy/ops/layouts/${encodeURIComponent(name)}`, init);
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(
        (detail as { detail?: string }).detail || `Save failed (HTTP ${res.status}).`,
      );
    }
    const saved = (await res.json().catch(() => ({}))) as { layout?: Record<string, unknown> };

    if (isNew) {
      router.replace(`/editor/layouts/calendar/${encodeURIComponent(name)}`);
    } else {
      // Show the success toast, then go back to the layouts list. The save ends
      // only then, so the form stays locked and no edit is made just to be lost.
      setSaveSuccess(true);
      await new Promise((resolve) => setTimeout(resolve, SAVED_TOAST_MS));
      router.push('/editor/layouts');
    }
    return saved.layout;
  }

  if (loading) {
    return (
      <div className="p-8 text-zinc-500 text-sm">
        Loading calendar layout editor…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p-8">
        <div className="rounded-md bg-red-50 border border-red-200 text-red-700 p-4 text-sm">
          {loadError}
        </div>
        <button
          type="button"
          onClick={() => router.push('/editor/layouts')}
          className="mt-3 text-sm text-zinc-600 hover:text-zinc-900 underline"
        >
          ← back to layouts
        </button>
      </div>
    );
  }

  return (
    <>
      {saveSuccess && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-4 right-4 z-50 px-4 py-3 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium shadow-lg"
          data-testid="save-success-toast"
        >
          ✓ Layout saved successfully
        </div>
      )}
      <CalendarLayoutEditor
        initial={initial ?? undefined}
        newLayoutName={isNew ? 'untitled_calendar' : routeName}
        isExistingLayout={!isNew}
        genzPalettes={genzPalettes}
        loadHolidays={loadHolidays}
        tagOptions={tagOptions}
        tagOptionsError={tagOptionsError}
        onSave={handleSave}
        onCancel={(lost) => (lost ? router.replace('/editor/layouts') : router.push('/editor/layouts'))}
      />
    </>
  );
}
