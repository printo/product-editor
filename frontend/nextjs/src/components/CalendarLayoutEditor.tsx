'use client';

/**
 * Ops authoring UI for calendar product layouts
 * (CALENDAR_FEATURE_PRD §5 Phase 6 Day 1).
 *
 * Controlled component — parent owns the layout JSON + handles HTTP.
 * The component composes:
 *   - Product-type picker (Single / Multi-surface / Calendar)
 *   - Mode toggle (multi-surface 12×1 vs poster 1×12)
 *   - Canvas dimensions (mm + pixel readback)
 *   - Calendar primitive placer (numeric x/y/w/h percentages for v1;
 *     drag-and-drop is a Day 2+ enhancement)
 *   - Calendar style controls (theme, calendarType default, weekStart,
 *     defaultGenzPalette when theme=Gen-Z, holidaySource)
 *   - Live `MonthTileThumb` preview of January under the active style
 *
 * Validation mirrors `validate_calendar_layout()` in api/validators.py
 * so ops gets immediate feedback before hitting Save. Submitted JSON is
 * still validated server-side as a defence in depth.
 *
 * The component intentionally does NOT call fetch() — the host page wires
 * onSave to `/api/internal/proxy/ops/layouts/<name>` (and loadHolidays to
 * the holidays endpoint) so this stays unit-testable without HTTP mocks.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  MONTH_NAMES_EN,
  displayLabelFor,
  monthHeadingEnabled,
  printedHolidayLocale,
  resolveDefaultYear,
  resolveSurfaceMonth,
  resolveThemeColors,
  yearOfMonth,
} from '@/lib/calendar';
import { UnsavedSideDialog } from '@/app/editor/layout/[name]/dialogs/UnsavedSideDialog';
import { MonthTileThumb } from '@/components/MonthTileThumb';
import { CalendarCoversPanel, coverToJson, validateCover, type CoverDraft, type CoverKey } from '@/components/CalendarCoversPanel';
import { MmRectFields } from '@/components/CalendarMmRectFields';
import { NumberField } from '@/components/ui/NumberField';
import { TagPicker } from '@/components/ui/TagPicker';
import type { LayoutTagInfo } from '@/lib/layout-tags';
import { snapshotOf, useAskBeforeLeaving } from '@/lib/use-ask-before-leaving';

// Fabric.js references `window` at module load time — skip SSR.
const CalendarFabricPreview = dynamic(
  () => import('@/components/CalendarFabricPreview').then((m) => ({
    default: m.CalendarFabricPreview,
  })),
  {
    ssr: false,
    loading: () => (
      <div className="w-full min-h-[400px] rounded-xl bg-slate-100 animate-pulse" />
    ),
  },
);
import type {
  CalendarTheme,
  CalendarType,
  GenzPalette,
  HolidayLocale,
  HolidayEntry,
  HolidaySource,
  LayoutCalendar,
  LayoutCalendarStyle,
  SurfaceOverride,
  WeekStart,
} from '@/types/calendar';

// ─── Mode helpers ───────────────────────────────────────────────────────────

export type CalendarMode = 'multi-surface' | 'poster';

/**
 * Map an ops UI mode choice to (monthRange.count, calendars.length). v1 only
 * ships the two configurations enumerated by PRD §11.1.
 */
function modeToCounts(mode: CalendarMode): { count: number; calendars: number } {
  return mode === 'poster'
    ? { count: 1, calendars: 12 }
    : { count: 12, calendars: 1 };
}

// ─── Field defaults for "new layout" mode ───────────────────────────────────

// A brand-new layout starts with holidays ON — a product default. An
// existing layout never inherits it: see holidaySourceAsPrinted.
const NEW_LAYOUT_HOLIDAY_SOURCE: HolidaySource = { enabled: true, locale: 'en-IN' };

function defaultCalendarLayout(name: string): CalendarLayoutDraft {
  return {
    name,
    displayName: '',
    tagKeys: [],
    productType: 'calendar',
    mode: 'multi-surface',
    canvasWidthMm: 127,
    canvasHeightMm: 177.8,
    dpi: 300,
    frames: [{ x: 0.05, y: 0.05, width: 0.9, height: 0.42 }],
    calendars: [{ x: 0.05, y: 0.55, width: 0.9, height: 0.42 }],
    style: {
      themePreset: 'modern-minimalist',
      calendarType: 'english',
      weekStart: 'sunday',
      holidaySource: { ...NEW_LAYOUT_HOLIDAY_SOURCE },
      defaultGenzPalette: 'butter',
    },
    defaultYear: 'current',
    maskUrl: null,
    maskOnExport: false,
  };
}

// ─── Public types ───────────────────────────────────────────────────────────

/**
 * Draft state held by this editor — keeps mm + pixel coords un-coupled so
 * the user can edit either independently. The `toLayoutJson()` helper
 * flattens this into the canonical layout JSON shape that the validator
 * + materialize_surfaces expect.
 */
export interface CalendarLayoutDraft {
  name: string;
  /**
   * Ops-editable customer-facing name (2026-09-16) — independent of `name`,
   * which is immutable once the layout exists. Optional: an empty value
   * makes the server auto-derive one from `name` (default_display_name_for).
   */
  displayName?: string;
  /** Tag keys from the ops tag list (several allowed). */
  tagKeys?: string[];
  productType: 'calendar';
  mode: CalendarMode;
  canvasWidthMm: number;
  canvasHeightMm: number;
  dpi: number;
  frames: Array<{ x: number; y: number; width: number; height: number }>;
  calendars: LayoutCalendar[];
  style: LayoutCalendarStyle;
  defaultYear: number | 'current';
  /** Path to the paper mask in storage/masks/ (review fix #5). Empty → no mask. */
  maskUrl?: string | null;
  maskOnExport?: boolean;
  /**
   * Per-month structural overrides (PRD §10.2.1 + Phase 6.2). Sparse map
   * keyed by surface key ("month_01".."month_12"). Each entry can override
   * `frames` and/or `calendars` and/or `overlays` for that month; absent
   * keys inherit the template. Banned fields (canvas, monthRange,
   * themePreset, calendarType, weekStart) are rejected by the server-side
   * validator at save time.
   */
  surfaceOverrides?: import('@/types/calendar').SurfaceOverrideMap;
  /** Optional cover sheets: printed before the months (front) and after (back). */
  frontCover?: CoverDraft | null;
  backCover?: CoverDraft | null;
}

export interface CalendarLayoutEditorProps {
  /** Initial draft to seed the editor — pass undefined for a brand-new layout. */
  initial?: Partial<CalendarLayoutDraft>;
  /** Override the new-layout name (defaults to "untitled_calendar"). */
  newLayoutName?: string;
  /**
   * True when editing a layout that already exists in LayoutCatalogue —
   * locks the "Layout name" input, since `name` is immutable once created
   * (2026-09-16). False (default) for a brand-new layout, where it's still
   * freely editable up to the first save.
   */
  isExistingLayout?: boolean;
  /** Available Gen-Z palettes — host page fetches from /api/calendar-styles/modern-genz. */
  genzPalettes: GenzPalette[];
  /**
   * Loads one locale's holidays for one year, for the preview dots. The
   * editor asks for exactly the years its months fall in, and asks again
   * when the year anchor, calendar type or locale changes. Resolve `[]` for
   * a year with no holiday file; reject on a transient failure and that
   * year is retried on the next change. Omit it and no dots are shown.
   */
  loadHolidays?: (locale: HolidayLocale, year: number) => Promise<HolidayEntry[]>;
  /** Clock override for tests — pins the year "Auto-roll" resolves to. */
  now?: Date;
  /** The ops tag list (`useLayoutTags`). Omit it and the Tags field is hidden;
   *  the layout's tags are still saved as loaded. */
  tagOptions?: LayoutTagInfo[];
  tagOptionsError?: string | null;
  /** Called when ops clicks Save. Parent serialises + POSTs `layoutJson` as
   *  `layout_data` and `displayName` as the separate `display_name` field.
   *  `maskFile` is a newly chosen mask PNG to upload with it (the server
   *  stores it and sets `maskUrl`); null when the mask is unchanged. Resolve
   *  with the layout as the server stored it so the editor can adopt the
   *  stored mask path in place of the chosen file's name. */
  onSave: (
    layoutJson: Record<string, unknown>,
    displayName: string,
    maskFile: File | null,
    /** Newly chosen cover masks, uploaded with the save as `mask_frontCover` / `mask_backCover`. */
    coverMaskFiles?: Partial<Record<CoverKey, File>>,
  ) => void | Record<string, unknown> | Promise<void | Record<string, unknown>>;
  /** Leaves the editor, once unsaved changes were asked about. `lost`: some were
   *  given up, so replace the address instead of adding one (`useAskBeforeLeaving`). */
  onCancel?: (lost: boolean) => void;
}

// ─── Holiday source as the print reads it ───────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The holiday settings an EXISTING layout's print actually uses, as a full
 * block the Holidays controls can show. The print loads holidays only when
 * `holidaySource` is an object with a truthy `enabled`, with a missing
 * locale meaning "generic" (`printedHolidayLocale`). So an absent block
 * reads as OFF here: seeding it from the new-layout default would preview
 * dots the print lacks, and the first save would switch holidays ON in the
 * real print. A switched-off block keeps its stored locale, so ticking the
 * box brings that locale back. A stored `showInCells` (see HolidaySource)
 * is left out, so the next save drops it.
 */
export function holidaySourceAsPrinted(style: unknown): HolidaySource {
  const stored = isRecord(style) && isRecord(style.holidaySource) ? style.holidaySource : {};
  const printedLocale = printedHolidayLocale(style);
  const storedLocale = typeof stored.locale === 'string' && stored.locale ? stored.locale : null;
  return {
    enabled: printedLocale !== null,
    locale: printedLocale ?? storedLocale ?? NEW_LAYOUT_HOLIDAY_SOURCE.locale,
  };
}

// ─── Layout-JSON serializer ─────────────────────────────────────────────────

/**
 * Flatten the editor draft into the canonical layout JSON shape consumed
 * by api/validators.py::validate_calendar_layout +
 * services/calendar_layout.py::materialize_surfaces.
 *
 * In v1 the mode toggle drives both monthRange.count and how many
 * calendar primitives are emitted; ops doesn't directly edit those
 * fields.
 */
export function draftToLayoutJson(
  draft: CalendarLayoutDraft,
  options?: { posterCustomLayout?: boolean },
): Record<string, unknown> {
  const { count } = modeToCounts(draft.mode);

  let outCalendars: LayoutCalendar[];
  if (draft.mode === 'poster') {
    if (options?.posterCustomLayout && draft.calendars.length === 12) {
      // Custom layout — pass draft.calendars verbatim, only ensuring every
      // entry has a monthOffset. Fix #3 from P6.1 review.
      outCalendars = draft.calendars.map((c, i) => ({ ...c, monthOffset: i }));
    } else {
      // Default 4×3 auto-tile from the first entry's size. Ops gets a
      // sensible starting point without having to position each one.
      const base = draft.calendars[0] ?? { x: 0, y: 0, width: 0.25, height: 0.2 };
      outCalendars = Array.from({ length: 12 }, (_, i) => {
        const col = i % 4;
        const row = Math.floor(i / 4);
        return {
          x: base.x + col * base.width,
          y: base.y + row * base.height,
          width: base.width,
          height: base.height,
          monthOffset: i,
        };
      });
    }
  } else {
    // Multi-surface: one calendar primitive shared across all 12 surfaces.
    outCalendars = [{ ...(draft.calendars[0] ?? { x: 0, y: 0, width: 1, height: 1 }) }];
  }

  const widthPx = Math.round((draft.canvasWidthMm * draft.dpi) / 25.4);
  const heightPx = Math.round((draft.canvasHeightMm * draft.dpi) / 25.4);

  const out: Record<string, unknown> = {
    name: draft.name,
    productType: draft.productType,
    canvas: {
      width: widthPx,
      height: heightPx,
      widthMm: draft.canvasWidthMm,
      heightMm: draft.canvasHeightMm,
      dpi: draft.dpi,
    },
    frames: draft.frames,
    calendars: outCalendars,
    calendar: draft.style,
    monthRange: { count, defaultYear: draft.defaultYear },
  };
  // Saving rebuilds the whole definition, so the tags must ride along or the
  // save would drop them. Only keys are sent; the server stores keys only.
  if (Array.isArray(draft.tagKeys)) out.tagKeys = draft.tagKeys;
  // Mask is layout-global per PRD §10.2.1 — only emit when ops set it,
  // so layouts without masks stay JSON-tidy.
  if (draft.maskUrl) {
    out.maskUrl = draft.maskUrl;
    out.maskOnExport = draft.maskOnExport ?? false;
  }
  // Per-month surfaceOverrides (P6.2). Only emit when at least one month
  // is customised — sparse map keeps the JSON minimal for the common case
  // of "all 12 months use the template".
  if (draft.surfaceOverrides && Object.keys(draft.surfaceOverrides).length > 0) {
    out.surfaceOverrides = draft.surfaceOverrides;
  }
  // Cover sheets: only emitted when added, so a layout without covers saves
  // byte-for-byte as before.
  if (draft.frontCover) out.frontCover = coverToJson(draft.frontCover);
  if (draft.backCover) out.backCover = coverToJson(draft.backCover);
  return out;
}

// ─── Client-side validation (mirrors api/validators.py) ─────────────────────

export function validateDraft(draft: CalendarLayoutDraft): string | null {
  if (!draft.name.trim()) return 'Layout name is required.';
  const coverError = validateCover('frontCover', draft.frontCover) ?? validateCover('backCover', draft.backCover);
  if (coverError) return coverError;
  if (!/^[a-z0-9_-]+$/i.test(draft.name)) {
    return 'Layout name may contain letters, digits, hyphen, underscore only.';
  }
  if (draft.canvasWidthMm <= 0 || draft.canvasHeightMm <= 0) {
    return 'Canvas dimensions must be positive.';
  }
  if (draft.dpi <= 0) return 'DPI must be positive.';
  if (draft.frames.length === 0) {
    return 'At least one photo frame is required.';
  }
  // Frame bounds (review L1) — mirrors the calendar-primitive checks below
  // so frames-past-edge get caught client-side too, not just at server save.
  for (let i = 0; i < draft.frames.length; i++) {
    const f = draft.frames[i];
    if (f.x < 0 || f.y < 0 || f.width <= 0 || f.height <= 0) {
      return `Frame ${i + 1} must have positive dimensions and non-negative origin.`;
    }
    if (f.x + f.width > 1 + 1e-6) {
      return `Frame ${i + 1} extends past the right canvas edge.`;
    }
    if (f.y + f.height > 1 + 1e-6) {
      return `Frame ${i + 1} extends past the bottom canvas edge.`;
    }
  }
  const { count, calendars } = modeToCounts(draft.mode);
  if (count * calendars !== 12) {
    return `Mode produces ${count * calendars} months — must be exactly 12.`;
  }
  for (const c of draft.calendars) {
    if (c.x < 0 || c.y < 0 || c.width <= 0 || c.height <= 0) {
      return 'Calendar position must have positive dimensions and non-negative origin.';
    }
    if (c.x + c.width > 1 + 1e-6) return 'Calendar extends past the right canvas edge.';
    if (c.y + c.height > 1 + 1e-6) return 'Calendar extends past the bottom canvas edge.';
  }
  if (!draft.style.themePreset) return 'Theme preset is required.';
  if (!draft.style.calendarType) return 'Calendar-type default is required.';
  if (!draft.style.weekStart) return 'Week start is required.';

  // Per-month override bounds (review fix C / L1). Mirror the template
  // bounds checks so an invalid override doesn't slip through to the
  // server. The server's `validate_calendar_layout` would also reject
  // these but client-side feedback is faster.
  if (draft.surfaceOverrides) {
    for (const [key, ovr] of Object.entries(draft.surfaceOverrides)) {
      if (ovr.frames) {
        // Frame COUNT is pinned to the template (mirrors the server rule):
        // the render payload slices photos per month with a uniform template
        // stride, so an override that adds/removes frames would desync photo
        // slicing and emit spurious extra pages into the customer's ZIP.
        if (ovr.frames.length !== draft.frames.length) {
          return `surfaceOverrides['${key}'] has ${ovr.frames.length} frame(s) but the template has ${draft.frames.length} — per-month overrides may reposition frames but not change their count.`;
        }
        for (let i = 0; i < ovr.frames.length; i++) {
          const f = ovr.frames[i];
          if (f.x < 0 || f.y < 0 || f.width <= 0 || f.height <= 0) {
            return `surfaceOverrides['${key}'].frames[${i}] must have positive dimensions and non-negative origin.`;
          }
          if (f.x + f.width > 1 + 1e-6) {
            return `surfaceOverrides['${key}'].frames[${i}] extends past the right canvas edge.`;
          }
          if (f.y + f.height > 1 + 1e-6) {
            return `surfaceOverrides['${key}'].frames[${i}] extends past the bottom canvas edge.`;
          }
        }
      }
      if (ovr.calendars) {
        for (let i = 0; i < ovr.calendars.length; i++) {
          const c = ovr.calendars[i];
          if (c.x < 0 || c.y < 0 || c.width <= 0 || c.height <= 0) {
            return `surfaceOverrides['${key}'].calendars[${i}] must have positive dimensions and non-negative origin.`;
          }
          if (c.x + c.width > 1 + 1e-6) {
            return `surfaceOverrides['${key}'].calendars[${i}] extends past the right canvas edge.`;
          }
          if (c.y + c.height > 1 + 1e-6) {
            return `surfaceOverrides['${key}'].calendars[${i}] extends past the bottom canvas edge.`;
          }
        }
      }
    }
  }
  return null;
}

// ─── Per-month surface list (P6.2) ──────────────────────────────────────────

/**
 * Compute the 12 month-tile entries for a given draft. Each entry is a
 * `(surfaceIndex, monthOffset, year, month, key, label)` tuple matching
 * what `services/calendar_layout.py::materialize_surfaces` would emit.
 *
 * Used by both the tile pane (for rendering MonthTileThumb previews) and
 * the per-month override modal (to know which (year, month) it's editing).
 *
 * Iteration order matches the Python materialize loop so tile indices are
 * stable across both sides.
 */
function surfaceMonthList(
  draft: CalendarLayoutDraft,
  now?: Date,
): Array<{
  surfaceIndex: number;
  cellIndex: number;
  year: number;
  month: number;
  key: string;
  label: string;
}> {
  const calendarType = draft.style.calendarType;
  const baseYear = resolveDefaultYear(draft.defaultYear, calendarType, now);
  const { count, calendars } = modeToCounts(draft.mode);

  const out: Array<{
    surfaceIndex: number;
    cellIndex: number;
    year: number;
    month: number;
    key: string;
    label: string;
  }> = [];
  let cellIndex = 0;
  for (let s = 0; s < count; s++) {
    for (let j = 0; j < calendars; j++) {
      const { year, month } = resolveSurfaceMonth(s, j, calendarType, baseYear);
      out.push({
        surfaceIndex: s,
        cellIndex: cellIndex++,
        year,
        month,
        key: `month_${String(month).padStart(2, '0')}`,
        label: displayLabelFor(year, month),
      });
    }
  }
  return out;
}

// The year range services/calendar_holidays.py accepts. A half-typed
// "Fixed year" (2, 20, 202) falls outside it and isn't worth a request.
const HOLIDAY_YEAR_MIN = 1900;
const HOLIDAY_YEAR_MAX = 2100;

/**
 * Holidays for the months the preview shows — the same months the print
 * carries. Years come from `tiles`, so a Financial range (Apr–Mar) loads
 * both of its years, and a changed year anchor / type / locale loads
 * whatever is missing. Loaded years are kept, so flipping back is free.
 * Which locale, if any, follows the print's own rule
 * (`printedHolidayLocale`): disabled or absent auto-load shows none, and a
 * missing locale means "generic".
 */
function usePreviewHolidays(
  loadHolidays: CalendarLayoutEditorProps['loadHolidays'],
  source: HolidaySource | undefined,
  tiles: ReadonlyArray<{ year: number; month: number }>,
): HolidayEntry[] {
  const locale = printedHolidayLocale({ holidaySource: source });
  const enabled = locale !== null;
  const [loaded, setLoaded] = useState<Record<string, HolidayEntry[]>>({});
  const requested = useRef(new Set<string>());
  const years = useMemo(() => Array.from(new Set(tiles.map((t) => t.year))), [tiles]);

  useEffect(() => {
    if (!loadHolidays || locale === null) return;
    for (const year of years) {
      const key = `${locale}/${year}`;
      if (year < HOLIDAY_YEAR_MIN || year > HOLIDAY_YEAR_MAX || requested.current.has(key)) continue;
      requested.current.add(key);
      loadHolidays(locale, year).then(
        (events) => setLoaded((prev) => ({ ...prev, [key]: events })),
        () => { requested.current.delete(key); },
      );
    }
  }, [loadHolidays, locale, years]);

  return useMemo(() => {
    if (!enabled) return [];
    const shown = new Set(tiles.map((t) => `${t.year}-${String(t.month).padStart(2, '0')}-`));
    return years
      .flatMap((y) => loaded[`${locale}/${y}`] ?? [])
      .filter((h) => shown.has(h.date.slice(0, 8)));
  }, [enabled, locale, years, tiles, loaded]);
}

// ─── Per-month override modal (P6.2) ────────────────────────────────────────

interface MonthOverrideModalProps {
  /** "month_01"..."month_12" */
  monthKey: string;
  /** Human label, e.g. "January 2026". */
  monthLabel: string;
  /** Resolved (year, month) for the live mini-preview. */
  previewYear: number;
  previewMonth: number;
  /** Multi-surface vs poster — drives which fields are editable (review fix A+B). */
  mode: CalendarMode;
  /** monthOffset of this tile (0 in multi-surface mode; 0..11 in poster). */
  monthOffset: number;
  /** Template values to start from + diff against. */
  templateFrames: Array<{ x: number; y: number; width: number; height: number }>;
  templateCalendars: LayoutCalendar[];
  /** Current override for this month, if any. */
  currentOverride?: SurfaceOverride;
  /** Theme colours + dot cycle for the in-modal live preview (review fix L5). */
  previewColors: import('@/lib/calendar').ResolvedThemeColors;
  previewDotCycle: readonly string[];
  previewHolidays?: HolidayEntry[];
  previewWeekStart: WeekStart;
  previewShowMonthName: boolean;
  /** Save action — pass null to clear (= "Reset to template"). */
  onSave: (override: SurfaceOverride | null) => void;
  onClose: () => void;
}

/**
 * Field-level diff for frame arrays. Replaces the original
 * `JSON.stringify` equality which was order-fragile (review fix L2).
 * Only compares the four numeric coords that matter for layout.
 */
function framesEqual(
  a: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  b: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].x !== b[i].x ||
      a[i].y !== b[i].y ||
      a[i].width !== b[i].width ||
      a[i].height !== b[i].height
    ) return false;
  }
  return true;
}

/**
 * Field-level diff for calendar primitive arrays. monthOffset defaults to
 * 0 when absent so multi-surface mode (no explicit offset) compares OK.
 */
function calendarsEqual(
  a: ReadonlyArray<LayoutCalendar>,
  b: ReadonlyArray<LayoutCalendar>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].x !== b[i].x ||
      a[i].y !== b[i].y ||
      a[i].width !== b[i].width ||
      a[i].height !== b[i].height ||
      (a[i].monthOffset ?? 0) !== (b[i].monthOffset ?? 0)
    ) return false;
  }
  return true;
}

function MonthOverrideModal({
  monthKey,
  monthLabel,
  previewYear,
  previewMonth,
  mode,
  monthOffset,
  templateFrames,
  templateCalendars,
  currentOverride,
  previewColors,
  previewDotCycle,
  previewHolidays,
  previewWeekStart,
  previewShowMonthName,
  onSave,
  onClose,
}: MonthOverrideModalProps) {
  // ── Poster-mode field gating (review fix A + B) ──────────────────────────
  // Poster mode: frames are physical-page-global, so per-month frames
  // override is conceptually meaningless. Hide the frames editor entirely.
  const showFramesEditor = mode === 'multi-surface';

  // Poster mode: filter the calendars list to just the ONE entry whose
  // monthOffset matches this tile (the others belong to other months).
  // Multi-surface: one calendar shared across all surfaces → show all of
  // them (typically just 1).
  const editableCalendarIndices = useMemo(
    () =>
      mode === 'multi-surface'
        ? templateCalendars.map((_, i) => i)
        : templateCalendars
            .map((c, i) => ((c.monthOffset ?? 0) === monthOffset ? i : -1))
            .filter((i) => i >= 0),
    [mode, templateCalendars, monthOffset],
  );

  // Local draft seeded from the current override or the template.
  const [frames, setFrames] = useState(() =>
    currentOverride?.frames ? [...currentOverride.frames] : [...templateFrames],
  );
  const [calendars, setCalendars] = useState(() =>
    currentOverride?.calendars ? [...currentOverride.calendars] : [...templateCalendars],
  );

  const patchFrame = (i: number, next: Partial<{ x: number; y: number; width: number; height: number }>) =>
    setFrames((arr) => arr.map((f, idx) => idx === i ? { ...f, ...next } : f));
  const patchCalendar = (i: number, next: Partial<LayoutCalendar>) =>
    setCalendars((arr) => arr.map((c, idx) => idx === i ? { ...c, ...next } : c));
  const addFrame = () =>
    setFrames((arr) => [...arr, { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }]);
  const removeFrame = (i: number) =>
    setFrames((arr) => arr.length <= 1 ? arr : arr.filter((_, idx) => idx !== i));

  const handleSave = () => {
    // Poster mode never emits a frames diff (the editor wasn't shown for it).
    const framesDiffer = showFramesEditor && !framesEqual(frames, templateFrames);
    const calendarsDiffer = !calendarsEqual(calendars, templateCalendars);
    if (!framesDiffer && !calendarsDiffer) {
      onSave(null);
      return;
    }
    const override: SurfaceOverride = {};
    if (framesDiffer) override.frames = frames;
    if (calendarsDiffer) {
      // Holistic-audit bug fix: in poster mode each surfaceOverrides[month_NN]
      // key represents exactly ONE calendar (the one with monthOffset matching
      // this tile). Emitting the full 12-element calendars array would make
      // materialize_surfaces deep-copy all 12 onto a single surface entry,
      // breaking the "one calendar per surface" contract the engine relies on.
      // In multi-surface mode there's typically one shared calendar, so all
      // editable indices stay (templateCalendars.length is 1 anyway).
      override.calendars = mode === 'poster'
        ? editableCalendarIndices.map((i) => calendars[i])
        : calendars;
    }
    onSave(override);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="month-override-title"
      data-testid="month-override-modal"
      className="fixed inset-0 z-50 grid place-items-center bg-zinc-900/40 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-2xl rounded-xl bg-white p-6 shadow-xl my-4">
        <header className="flex items-center justify-between mb-4">
          <h2 id="month-override-title" className="text-lg font-semibold text-zinc-900">
            Per-month override: <strong>{monthLabel}</strong>
            <span className="ml-2 text-xs text-zinc-500 font-mono">{monthKey}</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close month override modal"
            data-testid="month-override-close"
            className="text-zinc-500 hover:text-zinc-900 text-2xl leading-none"
          >
            ×
          </button>
        </header>

        {/* Active-override banner (review fix L3) — only shows when this
            month is already customised, so ops knows they're editing an
            existing override rather than the template. */}
        {currentOverride && (
          <div
            className="mb-3 px-3 py-2 rounded bg-purple-50 border border-purple-200 text-xs text-purple-900"
            data-testid="month-override-active-banner"
          >
            This month currently has a customisation
            {currentOverride.frames ? ' (frames)' : ''}
            {currentOverride.calendars ? ' (calendar position)' : ''}.
            Use <strong>Reset to template</strong> below to clear it.
          </div>
        )}

        <p className="text-xs text-zinc-500 mb-4">
          Changes here only affect <strong>{monthLabel}</strong>. Untouched
          fields stay inherited from the layout template.
          {mode === 'poster' && (
            <> In <strong>poster mode</strong>, frames are shared across the
            whole page so only the calendar position is editable per-month.</>
          )}
        </p>

        <div className="grid lg:grid-cols-[1fr_180px] gap-5">
          <div>
            {/* Frames override — hidden in poster mode (review fix A) */}
            {showFramesEditor ? (
              <section className="mb-5" data-testid="month-override-frames-section">
                <div className="flex items-baseline justify-between mb-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Frames (for this month only)
                  </h3>
                  <button
                    type="button"
                    onClick={addFrame}
                    data-testid="month-override-add-frame"
                    className="text-xs px-2 py-1 rounded border border-zinc-300 hover:border-zinc-900"
                  >
                    + Add
                  </button>
                </div>
                <div className="flex flex-col gap-2">
                  {frames.map((f, i) => (
                    <div
                      key={i}
                      className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] gap-2 items-end"
                      data-testid={`month-override-frame-${i}`}
                    >
                      <NumberField label={`#${i + 1} X`} value={f.x}
                        step={0.01} min={0} max={1}
                        onChange={(n) => patchFrame(i, { x: n })} />
                      <NumberField label="Y" value={f.y}
                        step={0.01} min={0} max={1}
                        onChange={(n) => patchFrame(i, { y: n })} />
                      <NumberField label="W" value={f.width}
                        step={0.01} min={0.01} max={1}
                        onChange={(n) => patchFrame(i, { width: n })} />
                      <NumberField label="H" value={f.height}
                        step={0.01} min={0.01} max={1}
                        onChange={(n) => patchFrame(i, { height: n })} />
                      <button
                        type="button"
                        onClick={() => removeFrame(i)}
                        disabled={frames.length <= 1}
                        aria-label={`Remove frame ${i + 1}`}
                        className="self-end mb-0.5 text-zinc-500 hover:text-red-600 text-lg disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ) : (
              <section
                className="mb-5 text-xs text-zinc-500 italic"
                data-testid="month-override-frames-section-hidden"
              >
                Frames editor is hidden in poster mode — frames are shared
                across the physical print page.
              </section>
            )}

            {/* Calendars override — in poster mode, filter to just the
                calendar whose monthOffset matches this tile (review fix B). */}
            <section className="mb-5" data-testid="month-override-calendars-section">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-2">
                Calendar position (for this month only)
              </h3>
              <div className="flex flex-col gap-2">
                {editableCalendarIndices.map((i) => {
                  const c = calendars[i];
                  return (
                    <div
                      key={i}
                      className="grid grid-cols-4 gap-2 items-end"
                      data-testid={`month-override-cal-${i}`}
                    >
                      <NumberField label={`Cal ${i + 1} X`} value={c.x}
                        step={0.01} min={0} max={1}
                        onChange={(n) => patchCalendar(i, { x: n })} />
                      <NumberField label="Y" value={c.y}
                        step={0.01} min={0} max={1}
                        onChange={(n) => patchCalendar(i, { y: n })} />
                      <NumberField label="W" value={c.width}
                        step={0.01} min={0.01} max={1}
                        onChange={(n) => patchCalendar(i, { width: n })} />
                      <NumberField label="H" value={c.height}
                        step={0.01} min={0.01} max={1}
                        onChange={(n) => patchCalendar(i, { height: n })} />
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Live preview (review fix L5) — uses the in-progress override
              values so ops can see the effect before saving. */}
          <aside className="flex flex-col gap-1" data-testid="month-override-live-preview">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Live preview
            </h3>
            <div className="aspect-square rounded border border-zinc-200 bg-white p-1">
              <MonthTileThumb
                year={previewYear}
                month={previewMonth}
                weekStart={previewWeekStart}
                cells={{}}
                holidays={previewHolidays}
                colors={previewColors}
                dotCycle={previewDotCycle}
                ariaLabel={`Preview of ${monthLabel} with override`}
                showMonthName={previewShowMonthName}
              />
            </div>
            <p className="text-[10px] text-zinc-500">
              Reflects the in-progress override colours + grid. Frame /
              calendar position effects are visualised at full render.
            </p>
          </aside>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-between pt-3 border-t border-zinc-200">
          <button
            type="button"
            onClick={() => onSave(null)}
            data-testid="month-override-reset"
            disabled={!currentOverride}
            className="text-xs text-zinc-600 hover:text-red-700 underline disabled:opacity-30 disabled:cursor-not-allowed disabled:no-underline"
          >
            Reset to template
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              data-testid="month-override-cancel"
              className="px-3 py-1.5 text-sm text-zinc-600 hover:text-zinc-900"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              data-testid="month-override-save"
              className="px-3 py-1.5 text-sm font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800"
            >
              Save customisation
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Step indicator ─────────────────────────────────────────────────────────

type WizardStep = 1 | 2 | 3 | 4;

/** Which layer the Layout step is editing: the canvas only lets that one move. */
type LayoutTab = 'frames' | 'calendar';

const STEP_LABELS: Record<WizardStep, string> = {
  1: 'Basics',
  2: 'Layout',
  3: 'Style',
  4: 'Review',
};

function StepIndicator({
  step,
  onStep,
}: {
  step: WizardStep;
  onStep: (s: WizardStep) => void;
}) {
  return (
    <nav
      className="flex items-center gap-1 mb-6"
      aria-label="Wizard steps"
      data-testid="step-indicator"
    >
      {([1, 2, 3, 4] as WizardStep[]).map((s) => {
        const active = s === step;
        const done   = s < step;
        return (
          <button
            key={s}
            type="button"
            onClick={() => onStep(s)}
            aria-current={active ? 'step' : undefined}
            data-testid={`step-${s}`}
            className={[
              'flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all',
              active
                ? 'bg-zinc-900 text-white shadow'
                : done
                  ? 'bg-zinc-200 text-zinc-600 hover:bg-zinc-300'
                  : 'bg-zinc-100 text-zinc-500 hover:bg-zinc-200',
            ].join(' ')}
          >
            <span
              className={[
                'w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold',
                active ? 'bg-white text-zinc-900' : 'bg-zinc-400 text-white',
              ].join(' ')}
            >
              {done ? '✓' : s}
            </span>
            {STEP_LABELS[s]}
          </button>
        );
      })}
    </nav>
  );
}

// ─── Component ──────────────────────────────────────────────────────────────

export function CalendarLayoutEditor({
  initial,
  newLayoutName = 'untitled_calendar',
  isExistingLayout = false,
  genzPalettes,
  loadHolidays,
  now,
  tagOptions,
  tagOptionsError,
  onSave,
  onCancel,
}: CalendarLayoutEditorProps) {
  const [draft, setDraft] = useState<CalendarLayoutDraft>(() => {
    const defaults = defaultCalendarLayout(newLayoutName);
    const style = { ...defaults.style, ...(initial?.style ?? {}) };
    // Nested block, so the shallow merge above can't fill it in. Built field
    // by field so a stored `showInCells` isn't carried into the save.
    const seeded = initial?.style?.holidaySource;
    style.holidaySource = isExistingLayout
      ? holidaySourceAsPrinted(initial?.style)
      : {
          enabled: seeded?.enabled ?? defaults.style.holidaySource.enabled,
          locale: seeded?.locale ?? defaults.style.holidaySource.locale,
        };
    return { ...defaults, ...initial, style };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<WizardStep>(1);
  const [layoutTab, setLayoutTab] = useState<LayoutTab>('frames');
  const [posterCustomLayout, setPosterCustomLayout] = useState(false);
  const [snapGrid, setSnapGrid] = useState(true);
  const [maskFile, setMaskFile] = useState<File | null>(null);
  const [coverMaskFiles, setCoverMaskFiles] = useState<Partial<Record<CoverKey, File>>>({});
  const [openMonthKey, setOpenMonthKey] = useState<string | null>(null);
  const [yearInputBuffer, setYearInputBuffer] = useState<string>(
    typeof draft.defaultYear === 'number' ? String(draft.defaultYear) : ''
  );

  const leaving = useAskBeforeLeaving({
    snapshot: snapshotOf([draft, posterCustomLayout, maskFile, coverMaskFiles]),
    saving: busy,
    onLeave: onCancel,
  });

  const patch = (next: Partial<CalendarLayoutDraft>) =>
    setDraft((d) => ({ ...d, ...next }));
  const patchStyle = (next: Partial<LayoutCalendarStyle>) =>
    setDraft((d) => ({ ...d, style: { ...d.style, ...next } }));
  const patchCalendar = (index: number, next: Partial<LayoutCalendar>) =>
    setDraft((d) => {
      const arr = [...d.calendars];
      arr[index] = { ...(arr[index] ?? { x: 0, y: 0, width: 1, height: 1 }), ...next };
      return { ...d, calendars: arr };
    });

  const addFrame = () =>
    setDraft((d) => {
      const offset = (d.frames.length * 0.04) % 0.5;
      return {
        ...d,
        frames: [...d.frames, { x: 0.1 + offset, y: 0.1 + offset, width: 0.3, height: 0.3 }],
      };
    });
  const removeFrame = (index: number) =>
    setDraft((d) =>
      d.frames.length <= 1 ? d : { ...d, frames: d.frames.filter((_, i) => i !== index) }
    );
  const patchFrame = (
    index: number,
    next: Partial<{ x: number; y: number; width: number; height: number }>,
  ) =>
    setDraft((d) => {
      const arr = [...d.frames];
      arr[index] = { ...arr[index], ...next };
      return { ...d, frames: arr };
    });

  const primaryCalendar: LayoutCalendar = draft.calendars[0]
    ?? { x: 0, y: 0, width: 1, height: 1 };

  const previewPalette = useMemo(
    () => draft.style.themePreset === 'modern-genz'
      ? genzPalettes.find((p) => p.name === draft.style.defaultGenzPalette) ?? genzPalettes[0]
      : undefined,
    [draft.style.themePreset, draft.style.defaultGenzPalette, genzPalettes],
  );
  const { colors: previewColors, dotCycle: previewDotCycle } = useMemo(
    () => resolveThemeColors(draft.style.themePreset, previewPalette),
    [draft.style.themePreset, previewPalette],
  );
  const showMonthName = monthHeadingEnabled(draft.style);

  const monthTiles = useMemo(
    () => surfaceMonthList(draft, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft.mode, draft.style.calendarType, draft.defaultYear, now],
  );

  const previewHolidays = usePreviewHolidays(loadHolidays, draft.style.holidaySource, monthTiles);

  // The January this layout actually prints — FY 2026–27 prints Jan 2027.
  const previewYear = yearOfMonth(
    1,
    draft.style.calendarType,
    resolveDefaultYear(draft.defaultYear, draft.style.calendarType, now),
  );

  const handleSave = async () => {
    setError(null);
    const validationError = validateDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(true);
    try {
      const stored = await onSave(draftToLayoutJson(draft, { posterCustomLayout }), draft.displayName ?? '', maskFile, coverMaskFiles);
      // The draft holds a chosen file's bare name until the upload; a later
      // save in this session must send the stored path, not that name.
      const maskPath = maskFile && stored && typeof stored.maskUrl === 'string' ? stored.maskUrl : null;
      const storedCovers = stored as { frontCover?: { maskUrl?: string }; backCover?: { maskUrl?: string } } | undefined;
      const withStoredMasks = (d: CalendarLayoutDraft): CalendarLayoutDraft => {
        const next = maskPath === null ? { ...d } : { ...d, maskUrl: maskPath };
        for (const key of ['frontCover', 'backCover'] as CoverKey[]) {
          const path = storedCovers?.[key]?.maskUrl;
          const current = next[key];
          if (coverMaskFiles[key] && current && typeof path === 'string') next[key] = { ...current, maskUrl: path };
        }
        return next;
      };
      setDraft(withStoredMasks);
      if (maskPath !== null) setMaskFile(null);
      setCoverMaskFiles({});
      leaving.markSaved(snapshotOf([withStoredMasks(draft), posterCustomLayout, maskPath === null ? maskFile : null, {}]));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  };

  // ── Poster custom-layout toggle handler (kept as a named fn for clarity) ──
  const handlePosterCustomToggle = (enable: boolean) => {
    setPosterCustomLayout(enable);
    if (enable && draft.calendars.length < 12) {
      const base = primaryCalendar;
      const maxCellW = Math.max(0.01, (1 - base.x) / 4);
      const maxCellH = Math.max(0.01, (1 - base.y) / 3);
      const cellW = Math.min(base.width, maxCellW);
      const cellH = Math.min(base.height, maxCellH);
      const seeded: LayoutCalendar[] = Array.from({ length: 12 }, (_, i) => ({
        x: base.x + (i % 4) * cellW,
        y: base.y + Math.floor(i / 4) * cellH,
        width: cellW,
        height: cellH,
        monthOffset: i,
      }));
      patch({ calendars: seeded });
    } else if (!enable) {
      patch({ calendars: [draft.calendars[0] ?? primaryCalendar] });
    }
  };

  // ── Step 1 aside: the calendar mode. The layout preview used to sit here,
  // picturing frame and calendar positions nobody has set yet (Step 2's job).
  // The mode decides whether Step 2 positions one block or twelve, so it
  // belongs beside the basics instead.
  const CalendarModeAside = (
        <aside className="sticky top-6 self-start" data-testid="mode-toggle">
            <h2 className="text-lg font-semibold text-zinc-900 mb-1">Calendar mode</h2>
            <p className="text-xs text-zinc-500 mb-3">Desk/wall calendars get one page per month. Posters print all 12 months on a single page.</p>
            <div className="flex flex-col gap-3">
              {(['multi-surface', 'poster'] as CalendarMode[]).map((m) => {
                const active = draft.mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => patch({ mode: m })}
                    aria-pressed={active}
                    className={[
                      'px-4 py-3 text-sm rounded-lg border text-left transition-all',
                      active
                        ? 'bg-zinc-900 text-white border-zinc-900 shadow'
                        : 'bg-white text-zinc-700 border-zinc-300 hover:border-zinc-500',
                    ].join(' ')}
                  >
                    <span className="font-semibold block">
                      {m === 'multi-surface' ? '12 pages' : '1 page (poster)'}
                    </span>
                    <span className="text-xs opacity-70">
                      {m === 'multi-surface' ? 'Desk / wall — one month per surface' : 'All 12 months on a single sheet'}
                    </span>
                  </button>
                );
              })}
            </div>
        </aside>
  );

  // ── Shared aside: canvas-accurate preview for steps 3 / 4 ──────────────
  // Renders the photo frame area (green) and the calendar block(s) at their
  // fraction offsets so the aside stays in sync with Step 2. A 12-page layout
  // shows one month; a poster shows all 12 on the single sheet, placed the
  // way the print and the Step 2 canvas place them.
  const isPoster = draft.mode === 'poster';
  const previewCells: Array<{ block: LayoutCalendar; year: number; month: number }> = isPoster
    ? (() => {
        const custom = posterCustomLayout && draft.calendars.length === 12;
        const base = primaryCalendar;
        const cellW = Math.min(base.width, Math.max(0.01, (1 - base.x) / 4));
        const cellH = Math.min(base.height, Math.max(0.01, (1 - base.y) / 3));
        return monthTiles.map((t, i) => ({
          year: t.year,
          month: t.month,
          block: custom
            ? draft.calendars[i]
            : {
                x: base.x + (i % 4) * cellW,
                y: base.y + Math.floor(i / 4) * cellH,
                width: cellW,
                height: cellH,
              },
        }));
      })()
    : [{ block: primaryCalendar, year: previewYear, month: 1 }];

  const MonthPreviewAside = (
    <aside
      className="sticky top-6 self-start flex flex-col gap-2"
      data-testid="live-preview"
    >
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
        {isPoster ? `Preview · Poster, all 12 months` : `Preview · January ${previewYear}`}
      </h3>
      {/* Outer wrapper matches canvas aspect ratio */}
      <div
        className="relative rounded border border-zinc-200 bg-white overflow-hidden"
        style={{ aspectRatio: `${draft.canvasWidthMm} / ${draft.canvasHeightMm}` }}
      >
        {/* Photo frame zone — just a tinted rect so context is visible */}
        {draft.frames.map((fr, i) => (
          <div
            key={i}
            className="absolute rounded-sm bg-emerald-50 border border-dashed border-emerald-400"
            style={{
              left:   `${fr.x * 100}%`,
              top:    `${fr.y * 100}%`,
              width:  `${fr.width * 100}%`,
              height: `${fr.height * 100}%`,
            }}
          />
        ))}
        {previewCells.map(({ block, year, month }) => (
          <div
            key={`${year}-${month}`}
            className="absolute overflow-hidden"
            style={{
              left:   `${block.x * 100}%`,
              top:    `${block.y * 100}%`,
              width:  `${block.width * 100}%`,
              height: `${block.height * 100}%`,
            }}
          >
            <MonthTileThumb
              year={year}
              month={month}
              weekStart={draft.style.weekStart}
              cells={{}}
              holidays={previewHolidays}
              colors={previewColors}
              dotCycle={previewDotCycle}
              ariaLabel={`Preview of ${MONTH_NAMES_EN[month - 1]} ${year}`}
              showMonthName={showMonthName}
              fill
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-zinc-500">
        Grid math matches the 300 DPI render.
        {previewHolidays.length > 0 && <> {previewHolidays.length} holidays shown.</>}
      </p>
    </aside>
  );

  // ── Unified step bar: ← Back | step pills | Next → (always visible) ─────
  const StepBar = (
    <div className="flex items-center justify-between py-3 border-b border-zinc-200 mb-6">
      <button
        type="button"
        onClick={() => setStep((s) => Math.max(1, s - 1) as WizardStep)}
        disabled={step === 1}
        className="px-3 py-1.5 text-sm text-zinc-600 hover:text-zinc-900 disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1"
      >
        ← Back
      </button>

      <StepIndicator step={step} onStep={setStep} />

      {step < 4 ? (
        <button
          type="button"
          onClick={() => setStep((s) => Math.min(4, s + 1) as WizardStep)}
          className="px-4 py-1.5 text-sm font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800"
        >
          Next →
        </button>
      ) : (
        <div className="flex items-center gap-2">
          {error && (
            <span className="text-xs text-red-600" data-testid="save-error">
              {error}
            </span>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={leaving.requestLeave}
              disabled={busy}
              className="px-3 py-1.5 text-sm text-zinc-600 hover:text-zinc-900"
              data-testid="cancel-btn"
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            data-testid="save-btn"
            className="px-4 py-1.5 text-sm font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy ? 'Saving…' : 'Save & Back'}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-5xl mx-auto px-6 pb-6" data-testid="calendar-layout-editor" inert={busy}>
      {/* ── Unified step bar — always visible at the top ─────────────────── */}
      {StepBar}

      <div className={step === 2 ? '' : 'grid gap-6 lg:grid-cols-[1fr_320px]'}>

      {/* ── Step 1: Basics ─────────────────────────────────────────────── */}
      {step === 1 && (
        <>
          <div className="flex flex-col gap-6">
            <section>
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Layout basics</h2>
              <p className="text-xs text-zinc-500 mb-3">Name this layout and choose what kind of calendar product it is.</p>
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Display name</span>
                  <input
                    type="text"
                    value={draft.displayName ?? ''}
                    onChange={(e) => patch({ displayName: e.target.value })}
                    placeholder="e.g. Modern Minimalist Calendar"
                    data-testid="layout-display-name"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm"
                  />
                </label>
                {tagOptions && (
                  <TagPicker
                    tags={tagOptions}
                    value={draft.tagKeys ?? []}
                    onChange={(tagKeys) => patch({ tagKeys })}
                    error={tagOptionsError}
                  />
                )}
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Layout name (identifier)</span>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => patch({ name: e.target.value })}
                    disabled={isExistingLayout}
                    data-testid="layout-name"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm font-mono disabled:bg-zinc-100 disabled:text-zinc-500"
                  />
                  {/* Immutable once created (2026-09-16) — a rename broke printo.in's
                      embed for real because their iframe URL hardcodes it. Edit
                      Display name above instead. */}
                  {isExistingLayout && (
                    <span className="text-[11px] text-zinc-500">Cannot be changed once created — edit Display name instead.</span>
                  )}
                </label>
                <div className="text-xs text-zinc-500">
                  Product type: <strong>Calendar</strong>. For non-calendar layouts use the{' '}
                  <a href="/editor/layouts" className="underline hover:text-zinc-900" data-testid="regular-editor-link">
                    regular layout editor →
                  </a>
                </div>
              </div>
            </section>

            <section>
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Canvas size</h2>
              <p className="text-xs text-zinc-500 mb-3">Physical dimensions of the print area. 300 DPI is standard for print.</p>
              <div className="grid grid-cols-3 gap-3">
                <NumberField label="Width (mm)" value={draft.canvasWidthMm} step={1} min={1} suffix="mm"
                  onChange={(n) => patch({ canvasWidthMm: n })} />
                <NumberField label="Height (mm)" value={draft.canvasHeightMm} step={1} min={1} suffix="mm"
                  onChange={(n) => patch({ canvasHeightMm: n })} />
                <NumberField label="DPI" value={draft.dpi} step={1} min={1}
                  onChange={(n) => patch({ dpi: n })} />
              </div>
              <p className="mt-2 text-xs text-zinc-500">
                Renders at{' '}
                <strong>
                  {Math.round((draft.canvasWidthMm * draft.dpi) / 25.4)} ×{' '}
                  {Math.round((draft.canvasHeightMm * draft.dpi) / 25.4)} px
                </strong>
              </p>
            </section>

            <section>
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Year anchor</h2>
              <p className="text-xs text-zinc-500 mb-3">Auto-roll updates automatically each year. Fixed year locks the calendar to a specific year.</p>
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" checked={draft.defaultYear === 'current'}
                    onChange={() => { patch({ defaultYear: 'current' }); setYearInputBuffer(''); }}
                    data-testid="year-current" />
                  <span>Auto-roll (current year at render time)</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" checked={draft.defaultYear !== 'current'}
                    onChange={() => {
                      // Pin the year Auto-roll shows right now (IST, FY-aware),
                      // so switching modes doesn't move the preview.
                      const y = resolveDefaultYear(draft.defaultYear, draft.style.calendarType, now);
                      patch({ defaultYear: y });
                      setYearInputBuffer(String(y));
                    }}
                    data-testid="year-fixed-radio" />
                  <span>Fixed year:</span>
                  <input
                    type="number"
                    value={draft.defaultYear === 'current' ? '' : yearInputBuffer}
                    disabled={draft.defaultYear === 'current'}
                    min={2000} max={2100}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setYearInputBuffer(raw);
                      const n = parseInt(raw, 10);
                      if (Number.isFinite(n)) patch({ defaultYear: n });
                    }}
                    data-testid="year-fixed-input"
                    className="w-24 rounded border border-zinc-300 px-2 py-1 text-sm disabled:bg-zinc-50 disabled:text-zinc-400"
                  />
                </label>
              </div>
            </section>

          </div>

          {CalendarModeAside}
        </>
      )}

      {/* ── Step 2: Layout (full-width with Fabric canvas) ─────────────── */}
      {step === 2 && (
        <div className="flex flex-col gap-4">

          <div className="grid gap-6 lg:grid-cols-[300px_1fr] items-start">
            {/* Left: controls, one layer at a time. The tab picks which layer
                the canvas lets you drag; the other is dimmed and locked. */}
            <div className="flex flex-col gap-5">
              <div
                role="tablist"
                aria-label="Layout layer"
                data-testid="layout-tabs"
                className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-1 text-xs font-medium"
              >
                {(['frames', 'calendar'] as LayoutTab[]).map((tab) => {
                  const active = layoutTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      id={`layout-tab-${tab}`}
                      aria-selected={active}
                      aria-controls={`layout-panel-${tab}`}
                      data-testid={`layout-tab-${tab}`}
                      onClick={() => setLayoutTab(tab)}
                      className={[
                        'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 transition-colors',
                        active ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-900',
                      ].join(' ')}
                    >
                      <span
                        className={`inline-block w-2.5 h-2.5 rounded-sm border ${
                          tab === 'frames' ? 'bg-emerald-200 border-emerald-500' : 'bg-sky-200 border-sky-400'
                        }`}
                      />
                      {tab === 'frames' ? 'Photo frames' : 'Calendar block'}
                    </button>
                  );
                })}
              </div>

              {layoutTab === 'frames' && (
                <section
                  role="tabpanel"
                  id="layout-panel-frames"
                  aria-labelledby="layout-tab-frames"
                  data-testid="frames-section"
                >
                  <div className="flex items-baseline justify-between mb-2">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-900">Photo frames</h2>
                      <p className="text-xs text-zinc-500">Drag the green frames on the canvas, or type exact millimetres.</p>
                    </div>
                    <button type="button" onClick={addFrame}
                      data-testid="add-frame-btn"
                      className="text-xs px-2 py-1 rounded border border-zinc-300 hover:border-zinc-900 shrink-0">
                      + Add
                    </button>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {draft.frames.map((frame, i) => (
                      <div key={i} className="px-2 py-1.5 rounded bg-emerald-50 border border-emerald-200 text-xs" data-testid={`frame-card-${i}`}>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="font-medium text-emerald-800">Frame {i + 1}</span>
                          <button type="button" onClick={() => removeFrame(i)}
                            disabled={draft.frames.length <= 1}
                            aria-label={`Remove frame ${i + 1}`}
                            data-testid={`remove-frame-${i}`}
                            className="text-zinc-500 hover:text-red-600 disabled:opacity-30 disabled:cursor-not-allowed text-base leading-none">
                            ×
                          </button>
                        </div>
                        <MmRectFields
                          rect={frame}
                          canvasW={draft.canvasWidthMm}
                          canvasH={draft.canvasHeightMm}
                          onPatch={(next) => patchFrame(i, next)}
                          testId={`frame-mm-${i}`}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {layoutTab === 'calendar' && (
                <section
                  role="tabpanel"
                  id="layout-panel-calendar"
                  aria-labelledby="layout-tab-calendar"
                  data-testid="calendar-section"
                >
                  <h2 className="text-sm font-semibold text-zinc-900">Calendar block</h2>
                  <p className="text-xs text-zinc-500 mb-2">
                    {draft.mode === 'multi-surface'
                      ? 'Drag the teal block on the canvas to position the month grid, or type exact millimetres.'
                      : posterCustomLayout
                        ? 'Poster: drag each month on the canvas, or type exact millimetres.'
                        : 'Poster: 12 mini-calendars in a 4×3 grid. Drag the grid on the canvas, or type where it starts and how big each month is.'}
                  </p>
                  {draft.mode === 'poster' && (
                    <label className="flex items-center gap-2 text-sm mb-3" data-testid="poster-custom-layout-section">
                      <input
                        type="checkbox"
                        checked={posterCustomLayout}
                        data-testid="poster-custom-toggle"
                        onChange={(e) => handlePosterCustomToggle(e.target.checked)}
                      />
                      <span>Custom layout (drag each month independently)</span>
                    </label>
                  )}
                  {posterCustomLayout && draft.mode === 'poster' ? (
                    <div className="flex flex-col gap-1.5">
                      {draft.calendars.slice(0, 12).map((cal, i) => (
                        <div key={i} className="px-2 py-1.5 rounded bg-sky-50 border border-sky-200 text-xs" data-testid={`poster-cal-row-${i}`}>
                          <span className="block font-medium text-sky-800 mb-1.5">{MONTH_NAMES_EN[i]}</span>
                          <MmRectFields
                            rect={cal}
                            canvasW={draft.canvasWidthMm}
                            canvasH={draft.canvasHeightMm}
                            onPatch={(next) => patchCalendar(i, next)}
                            testId={`poster-cal-mm-${i}`}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-2 py-1.5 rounded bg-sky-50 border border-sky-200 text-xs">
                      <span className="block font-medium text-sky-800 mb-1.5">
                        {draft.mode === 'poster' ? 'Grid start and month size' : 'Month grid'}
                      </span>
                      <MmRectFields
                        rect={primaryCalendar}
                        canvasW={draft.canvasWidthMm}
                        canvasH={draft.canvasHeightMm}
                        onPatch={(next) => patchCalendar(0, next)}
                        testId="calendar-mm-fields"
                      />
                    </div>
                  )}

                  {/* Precise values disclosure */}
                  <details className="mt-3 text-xs text-zinc-600">
                    <summary className="cursor-pointer font-medium text-zinc-700 hover:text-zinc-900 select-none">
                      Precise values (fractions 0..1)
                    </summary>
                    <div className="mt-3" data-testid="calendar-primitive-fields-wrapper">
                      <p className="font-medium text-zinc-700 mb-2">
                        Calendar {draft.mode === 'poster' ? '(seed position)' : '(position)'}
                      </p>
                      <div className="grid grid-cols-2 gap-2" data-testid="calendar-primitive-fields">
                        <NumberField label="X" value={primaryCalendar.x} step={0.01} min={0} max={1} onChange={(n) => patchCalendar(0, { x: n })} />
                        <NumberField label="Y" value={primaryCalendar.y} step={0.01} min={0} max={1} onChange={(n) => patchCalendar(0, { y: n })} />
                        <NumberField label="W" value={primaryCalendar.width} step={0.01} min={0.01} max={1} onChange={(n) => patchCalendar(0, { width: n })} />
                        <NumberField label="H" value={primaryCalendar.height} step={0.01} min={0.01} max={1} onChange={(n) => patchCalendar(0, { height: n })} />
                      </div>
                      <p className="mt-1 text-zinc-500" data-testid="calendar-primitive-readback">
                        {(primaryCalendar.width * draft.canvasWidthMm).toFixed(1)} ×{' '}
                        {(primaryCalendar.height * draft.canvasHeightMm).toFixed(1)} mm
                      </p>
                    </div>
                  </details>
                </section>
              )}

              {/* Paper mask */}
              <section data-testid="mask-section">
                <h2 className="text-sm font-semibold text-zinc-900 mb-1">
                  Paper mask <span className="text-zinc-500 font-normal">(optional)</span>
                </h2>
                <p className="text-xs text-zinc-500 mb-1.5">
                  A PNG or SVG the size of the canvas, transparent where the photo and calendar show. An SVG stays sharp at any print size. Every month uses the same mask.
                </p>
                {/* File picker row */}
                <div className="flex items-center gap-2 mb-1.5">
                  <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                    <span className="px-2 py-1 text-xs rounded border border-zinc-300 bg-zinc-50 hover:bg-zinc-100 text-zinc-700 shrink-0">
                      {draft.maskUrl ? 'Replace mask' : 'Upload PNG or SVG'}
                    </span>
                    <span className="text-xs text-zinc-500 truncate" data-testid="mask-current">
                      {maskFile
                        ? `${maskFile.name} — uploads when you save`
                        : draft.maskUrl
                          ? draft.maskUrl.split('/').pop()
                          : 'No mask'}
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/svg+xml,.svg"
                      className="sr-only"
                      data-testid="mask-file-input"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        setMaskFile(f);
                        if (f) patch({ maskUrl: f.name });
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {(maskFile || draft.maskUrl) && (
                    <button
                      type="button"
                      data-testid="mask-clear-btn"
                      onClick={() => { setMaskFile(null); patch({ maskUrl: null, maskOnExport: false }); }}
                      className="text-xs text-zinc-500 hover:text-red-500 shrink-0 px-1"
                      title="Remove mask"
                    >
                      ✕ Remove
                    </button>
                  )}
                </div>
                <label className="flex items-center gap-2 text-xs text-zinc-600">
                  <input type="checkbox" checked={!!draft.maskOnExport} disabled={!draft.maskUrl}
                    onChange={(e) => patch({ maskOnExport: e.target.checked })} data-testid="mask-on-export" />
                  Apply mask on export
                </label>
              </section>

              <CalendarCoversPanel
                covers={{ frontCover: draft.frontCover, backCover: draft.backCover }}
                onChange={(key, next) => patch({ [key]: next })}
                maskFiles={coverMaskFiles}
                onMaskFile={(key, file) => setCoverMaskFiles((prev) => {
                  const next = { ...prev };
                  if (file) next[key] = file; else delete next[key];
                  return next;
                })}
                base={{ canvasWidthMm: draft.canvasWidthMm, canvasHeightMm: draft.canvasHeightMm, dpi: draft.dpi }}
              />
            </div>

            {/* Right: Interactive Fabric canvas. Its height follows the viewport,
                not the left column, so switching tabs never rescales it. */}
            <div
              className="flex flex-col lg:sticky lg:top-6 h-[min(72vh,760px)] min-h-[500px]"
              data-testid="live-preview-canvas"
            >
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500" data-testid="canvas-heading">
                  {layoutTab === 'frames'
                    ? 'Canvas — drag the green frames'
                    : 'Canvas — drag the teal calendar block'}
                </h3>
                <div className="flex items-center gap-3 text-xs text-zinc-500">
                  <span>
                    <span className="inline-block w-3 h-3 rounded-sm bg-emerald-200 border border-emerald-500 mr-1" />Frame
                    <span className="inline-block w-3 h-3 rounded-sm bg-sky-200 border border-sky-400 ml-3 mr-1" />Calendar
                  </span>
                  <label className="flex items-center gap-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={snapGrid}
                      onChange={(e) => setSnapGrid(e.target.checked)}
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    Snap grid
                  </label>
                </div>
              </div>
              <div className="flex-1 min-h-0">
              <CalendarFabricPreview
                widthMm={draft.canvasWidthMm}
                heightMm={draft.canvasHeightMm}
                frames={draft.frames}
                calendars={draft.calendars}
                mode={draft.mode}
                posterCustomLayout={posterCustomLayout}
                activeLayer={layoutTab}
                onFramesChange={(f) => patch({ frames: f })}
                onCalendarsChange={(c) => patch({ calendars: c })}
                maskFile={maskFile}
                maskUrl={draft.maskUrl}
                snapGrid={snapGrid}
              />
              </div>
              <p className="mt-2 text-xs text-zinc-500">
                The {layoutTab === 'frames' ? 'calendar block is' : 'photo frames are'} locked while this tab is open.
                Switch tabs to move {layoutTab === 'frames' ? 'it' : 'them'}.
              </p>
            </div>
          </div>

        </div>
      )}

      {/* ── Step 3: Style ──────────────────────────────────────────────── */}
      {step === 3 && (
        <>
          <div className="flex flex-col gap-6">
            <section>
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Theme</h2>
              <p className="text-xs text-zinc-500 mb-3">Sets the default visual style. Customers can change it on their end.</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Theme preset</span>
                  <select
                    value={draft.style.themePreset}
                    onChange={(e) => patchStyle({ themePreset: e.target.value as CalendarTheme })}
                    data-testid="style-theme"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm"
                  >
                    <option value="modern-minimalist">Modern · Minimalist</option>
                    <option value="modern-genz">Modern · Gen-Z</option>
                    <option value="weekday-highlight">Weekday Highlight</option>
                  </select>
                </label>
                {draft.style.themePreset === 'modern-genz' && (
                  <label className="flex flex-col gap-1 text-xs">
                    <span className="font-medium text-zinc-700">Default Gen-Z palette</span>
                    <select
                      value={draft.style.defaultGenzPalette ?? genzPalettes[0]?.name ?? ''}
                      onChange={(e) => patchStyle({ defaultGenzPalette: e.target.value })}
                      data-testid="style-genz-palette"
                      className="rounded border border-zinc-300 px-2 py-1.5 text-sm"
                    >
                      {genzPalettes.map((p) => (
                        <option key={p.name} value={p.name}>{p.label}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Calendar type</span>
                  <select
                    value={draft.style.calendarType}
                    onChange={(e) => patchStyle({ calendarType: e.target.value as CalendarType })}
                    data-testid="style-calendar-type"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm"
                  >
                    <option value="english">English · Jan–Dec</option>
                    <option value="financial">Financial · Apr–Mar</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Week start</span>
                  <select
                    value={draft.style.weekStart}
                    onChange={(e) => patchStyle({ weekStart: e.target.value as WeekStart })}
                    data-testid="style-week-start"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm"
                  >
                    <option value="sunday">Sunday</option>
                    <option value="monday">Monday</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm self-end pb-1.5">
                  <input
                    type="checkbox"
                    checked={showMonthName}
                    onChange={(e) => patchStyle({ showMonthName: e.target.checked })}
                    data-testid="style-show-month-name"
                  />
                  <span>Print month name above the dates</span>
                </label>
              </div>
            </section>

            <section data-testid="holiday-source">
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Holidays</h2>
              <p className="text-xs text-zinc-500 mb-3">Auto-loaded from storage. Printed on matching dates as a pill with the holiday&apos;s name (a coloured dot in the small previews).</p>
              <div className="flex flex-wrap gap-4 items-center">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.style.holidaySource.enabled}
                    onChange={(e) => patchStyle({ holidaySource: { ...draft.style.holidaySource, enabled: e.target.checked } })}
                    data-testid="holiday-enabled" />
                  <span>Auto-load holidays</span>
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-zinc-700">Locale</span>
                  <select value={draft.style.holidaySource.locale}
                    onChange={(e) => patchStyle({ holidaySource: { ...draft.style.holidaySource, locale: e.target.value as HolidayLocale } })}
                    data-testid="holiday-locale"
                    className="rounded border border-zinc-300 px-2 py-1.5 text-sm">
                    <option value="en-IN">en-IN (India)</option>
                    <option value="generic">generic (universal)</option>
                  </select>
                </label>
                {/* New tab: this wizard's draft lives only in memory. */}
                <Link
                  href={`/editor/layouts/holidays?locale=${encodeURIComponent(draft.style.holidaySource.locale || 'generic')}`}
                  target="_blank"
                  rel="noopener"
                  data-testid="manage-holidays-link"
                  className="self-end pb-1.5 text-sm font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
                >
                  Manage holidays →
                </Link>
              </div>
            </section>

          </div>

          {MonthPreviewAside}
        </>
      )}

      {/* ── Step 4: Review & Save ──────────────────────────────────────── */}
      {step === 4 && (
        <>
          <div className="flex flex-col gap-6">
            <section data-testid="month-tile-pane">
              <h2 className="text-lg font-semibold text-zinc-900 mb-1">Per-month review</h2>
              <p className="text-xs text-zinc-500 mb-3">
                Click a month to override its frames or calendar position. Purple border = already customised.
              </p>
              <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                {monthTiles.map((tile) => {
                  const isOverridden = Boolean(draft.surfaceOverrides?.[tile.key]);
                  return (
                    <button
                      key={tile.key}
                      type="button"
                      onClick={() => setOpenMonthKey(tile.key)}
                      data-testid={`month-tile-${tile.key}`}
                      data-month-customized={isOverridden ? 'true' : 'false'}
                      className="relative flex flex-col gap-1.5 rounded-lg border bg-white p-2 text-left transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:ring-offset-1"
                      style={{ borderColor: isOverridden ? '#A855F7' : '#E5E7EB', borderWidth: isOverridden ? 2 : 1 }}
                    >
                      <div className="flex items-start justify-between gap-1 min-w-0">
                        <div className="min-w-0">
                          {/* Split into month + year so both stay on one line at
                              a fixed size regardless of month name length */}
                          <p className="text-[9px] font-bold uppercase tracking-wide text-zinc-600 whitespace-nowrap truncate leading-tight">
                            {tile.label.replace(/\s+\d{4}$/, '')}
                          </p>
                          <p className="text-[9px] font-medium text-zinc-500 leading-tight">
                            {tile.label.match(/\d{4}$/)?.[0] ?? ''}
                          </p>
                        </div>
                        {isOverridden && (
                          <span className="text-[8px] font-semibold uppercase rounded bg-purple-100 text-purple-700 px-1 py-0.5 shrink-0"
                            data-testid={`customized-badge-${tile.key}`}>
                            ✎
                          </span>
                        )}
                      </div>
                      {/* Canvas-accurate thumbnail: matches the frame/calendar
                          fractions configured in Step 2. Photo frame = green
                          tint; calendar grid rendered at primaryCalendar's
                          y-offset, not full-height. */}
                      <div
                        className="relative bg-white border border-zinc-100 rounded overflow-hidden w-full"
                        style={{ aspectRatio: `${draft.canvasWidthMm} / ${draft.canvasHeightMm}` }}
                      >
                        {draft.frames.map((fr, fi) => (
                          <div
                            key={fi}
                            className="absolute rounded-sm bg-emerald-50 border border-dashed border-emerald-300"
                            style={{
                              left:   `${fr.x * 100}%`,
                              top:    `${fr.y * 100}%`,
                              width:  `${fr.width * 100}%`,
                              height: `${fr.height * 100}%`,
                            }}
                          />
                        ))}
                        <div
                          className="absolute overflow-hidden"
                          style={{
                            left:   `${primaryCalendar.x * 100}%`,
                            top:    `${primaryCalendar.y * 100}%`,
                            width:  `${primaryCalendar.width * 100}%`,
                            height: `${primaryCalendar.height * 100}%`,
                          }}
                        >
                          <MonthTileThumb year={tile.year} month={tile.month} weekStart={draft.style.weekStart}
                            cells={{}} holidays={previewHolidays} colors={previewColors} dotCycle={previewDotCycle}
                            ariaLabel={`${tile.label} thumbnail`} showMonthName={showMonthName} fill />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

          </div>

          {MonthPreviewAside}
        </>
      )}

      </div>{/* end inner grid wrapper */}

      {/* Per-month override modal (P6.2). Mounted at the document level so
          it floats above the tile pane regardless of grid placement. */}
      {openMonthKey && (() => {
        const tile = monthTiles.find(t => t.key === openMonthKey);
        if (!tile) {
          setOpenMonthKey(null);
          return null;
        }
        const currentOverride = draft.surfaceOverrides?.[openMonthKey];
        // In poster mode the modal needs to know which calendar entry
        // corresponds to this tile's monthOffset (review fix B).
        const monthOffset =
          draft.mode === 'poster'
            ? tile.cellIndex   // poster: cellIndex 0..11 maps 1:1 to monthOffset
            : 0;
        return (
          <MonthOverrideModal
            monthKey={openMonthKey}
            monthLabel={tile.label}
            previewYear={tile.year}
            previewMonth={tile.month}
            mode={draft.mode}
            monthOffset={monthOffset}
            templateFrames={draft.frames}
            templateCalendars={draft.calendars}
            currentOverride={currentOverride}
            previewColors={previewColors}
            previewDotCycle={previewDotCycle}
            previewHolidays={previewHolidays.filter((h) =>
              h.date.startsWith(`${tile.year}-${String(tile.month).padStart(2, '0')}-`),
            )}
            previewWeekStart={draft.style.weekStart}
            previewShowMonthName={showMonthName}
            onSave={(override) => {
              setDraft((d) => {
                const next = { ...(d.surfaceOverrides ?? {}) };
                if (override === null) {
                  delete next[openMonthKey];
                } else {
                  next[openMonthKey] = override;
                }
                return {
                  ...d,
                  surfaceOverrides:
                    Object.keys(next).length === 0 ? undefined : next,
                };
              });
              setOpenMonthKey(null);
            }}
            onClose={() => setOpenMonthKey(null)}
          />
        );
      })()}
      {leaving.asking && <UnsavedSideDialog onStay={leaving.stay} onLeave={leaving.loseChanges} />}
    </div>
  );
}
