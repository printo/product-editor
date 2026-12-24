'use client';

/**
 * Ops authoring UI for the book/booklet/photobook product type
 * (BOOK_LAYOUT_PRD.md §6 Phase 5).
 *
 * Controlled component — parent owns the layout JSON + handles HTTP, exactly
 * like CalendarLayoutEditor (this component does NOT call fetch()). Cloned
 * from that component's SHAPE (props contract, draft/serialize/validate
 * split, numeric-field + percent-positioned-div preview pattern) — not its
 * content. A book needs a much smaller surface: per D2a the ops author
 * authors exactly TWO templates (cover, innerPage) plus an optional
 * backCover, each with its own canvas (D7) — no wizard steps, no per-page
 * override UI (pageOverrides stays a JSON-only escape hatch for v1, same as
 * how the calendar's surfaceOverrides predates its own override UI).
 *
 * Validation mirrors `validate_book_layout()` in api/validators.py so ops
 * gets immediate feedback before Save. The server re-validates regardless.
 */

import { useEffect, useMemo, useState } from 'react';
import { spineWidthMm } from '@/lib/book-layout';
import { UnsavedSideDialog } from '@/app/editor/layout/[name]/dialogs/UnsavedSideDialog';
import { NumberField } from '@/components/ui/NumberField';
import { TagPicker } from '@/components/ui/TagPicker';
import type { LayoutTagInfo } from '@/lib/layout-tags';
import { snapshotOf, useAskBeforeLeaving } from '@/lib/use-ask-before-leaving';

// ─── Draft types ─────────────────────────────────────────────────────────────

export interface BookFrameDraft {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BookRoleDraft {
  canvasWidthMm: number;
  canvasHeightMm: number;
  dpi: number;
  frames: BookFrameDraft[];
  /** Stored mask for this role (`/api/layouts/masks/<file>`), or a newly
   *  chosen file's name until the save uploads it and the server sets it. */
  maskUrl?: string | null;
  maskOnExport?: boolean;
}

export type BookMaskRole = 'cover' | 'innerPage' | 'backCover';
export type BookMaskFiles = Partial<Record<BookMaskRole, File>>;

export interface BookLayoutDraft {
  name: string;
  /**
   * Ops-editable customer-facing name (2026-09-16) — independent of `name`,
   * which is immutable once the layout exists. Optional: an empty value
   * makes the server auto-derive one from `name` (default_display_name_for).
   */
  displayName?: string;
  /** Tag keys from the ops tag list (several allowed). */
  tagKeys?: string[];
  productType: 'book';
  bleedMm: number;
  gutterMm: number;
  paperThicknessMm: number;
  coverThicknessMm: number;
  pageCountMin: number;
  pageCountMax: number;
  pageCountStep: number;
  pageCountDefault: number;
  cover: BookRoleDraft;
  innerPage: BookRoleDraft;
  /** Back cover is optional (D4) — when off, it inherits the cover's canvas
   *  and prints blank (services/book_layout.py's documented fallback). */
  hasBackCover: boolean;
  backCover: BookRoleDraft;
}

export interface BookLayoutEditorProps {
  /** Initial draft to seed the editor — pass undefined for a brand-new layout. */
  initial?: Partial<BookLayoutDraft>;
  /** Override the new-layout name (defaults to "untitled_book"). */
  newLayoutName?: string;
  /**
   * True when editing a layout that already exists in LayoutCatalogue —
   * locks the "Layout name" input, since `name` is immutable once created
   * (2026-09-16). False (default) for a brand-new layout, where it's still
   * freely editable up to the first save.
   */
  isExistingLayout?: boolean;
  /**
   * The layout as stored, for an existing layout. Saving merges the editor's
   * fields into it, so anything this editor has no control for (pageOverrides,
   * overlays, frame ids, …) survives a save instead of being dropped.
   */
  baseLayout?: Record<string, unknown>;
  /** The ops tag list (`useLayoutTags`). Omit it and the Tags field is hidden;
   *  the layout's tags are still saved as loaded. */
  tagOptions?: LayoutTagInfo[];
  tagOptionsError?: string | null;
  /** Called when ops clicks Save. Parent serialises + POSTs `layoutJson` as
   *  `layout_data` and `displayName` as the separate `display_name` field.
   *  `maskFiles` holds newly chosen mask PNGs per role, for upload. Resolve
   *  with the layout as stored so the editor adopts the stored mask paths. */
  onSave: (
    layoutJson: Record<string, unknown>,
    displayName: string,
    maskFiles: BookMaskFiles,
  ) => void | Record<string, unknown> | Promise<void | Record<string, unknown>>;
  /** Leaves the editor, once unsaved changes were asked about. `lost`: some were
   *  given up, so replace the address instead of adding one (`useAskBeforeLeaving`). */
  onCancel?: (lost: boolean) => void;
}

function defaultRole(widthMm: number, heightMm: number): BookRoleDraft {
  return {
    canvasWidthMm: widthMm,
    canvasHeightMm: heightMm,
    dpi: 300,
    frames: [{ x: 0.05, y: 0.05, width: 0.9, height: 0.9 }],
  };
}

function defaultBookLayout(name: string): BookLayoutDraft {
  return {
    name,
    displayName: '',
    tagKeys: [],
    productType: 'book',
    bleedMm: 3,
    gutterMm: 10,
    paperThicknessMm: 0.12,
    coverThicknessMm: 0,
    pageCountMin: 20,
    pageCountMax: 60,
    pageCountStep: 4,
    pageCountDefault: 24,
    cover: defaultRole(303, 216),
    innerPage: defaultRole(297, 210),
    hasBackCover: false,
    backCover: defaultRole(303, 216),
  };
}

// ─── Layout-JSON serializer ─────────────────────────────────────────────────

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

function roleToJson(role: BookRoleDraft, base: Json = {}): Json {
  const width = Math.round((role.canvasWidthMm * role.dpi) / 25.4);
  const height = Math.round((role.canvasHeightMm * role.dpi) / 25.4);
  const baseFrames = Array.isArray(base.frames) ? (base.frames as unknown[]) : [];
  const { maskUrl: _maskUrl, maskOnExport: _maskOnExport, ...rest } = base;
  const out: Json = {
    ...rest,
    canvas: {
      ...asObject(base.canvas),
      width, height,
      widthMm: role.canvasWidthMm,
      heightMm: role.canvasHeightMm,
      dpi: role.dpi,
    },
    // Keep each frame's other keys (ids, captions) — only the box is edited here.
    frames: role.frames.map(({ x, y, width: w, height: h }, i) => ({ ...asObject(baseFrames[i]), x, y, width: w, height: h })),
  };
  if (role.maskUrl) {
    out.maskUrl = role.maskUrl;
    out.maskOnExport = role.maskOnExport ?? false;
  }
  return out;
}

/**
 * Flatten the editor draft into the canonical layout JSON shape consumed by
 * api/validators.py::validate_book_layout + services/book_layout.py.
 */
export function draftToLayoutJson(draft: BookLayoutDraft, baseLayout: Json = {}): Json {
  const baseBook = asObject(baseLayout.book);
  const { backCover: _baseBackCover, ...bookRest } = baseBook;
  const book: Json = {
    ...bookRest,
    bleedMm: draft.bleedMm,
    gutterMm: draft.gutterMm,
    paperThicknessMm: draft.paperThicknessMm,
    coverThicknessMm: draft.coverThicknessMm,
    pageCount: {
      min: draft.pageCountMin,
      max: draft.pageCountMax,
      step: draft.pageCountStep,
      default: draft.pageCountDefault,
    },
    cover: roleToJson(draft.cover, asObject(baseBook.cover)),
    innerPage: roleToJson(draft.innerPage, asObject(baseBook.innerPage)),
  };
  if (draft.hasBackCover) {
    book.backCover = roleToJson(draft.backCover, asObject(baseBook.backCover));
  }
  // displayName comes back on GET but is its own column, saved separately;
  // `tags` (names) is filled in on every read and never stored.
  const { displayName: _displayName, tags: _tagNames, ...rest } = baseLayout;
  return {
    ...rest,
    name: draft.name,
    productType: draft.productType,
    ...(Array.isArray(draft.tagKeys) ? { tagKeys: draft.tagKeys } : {}),
    book,
  };
}

// ─── Client-side validation (mirrors api/validators.py::validate_book_layout) ─

function validateRole(role: BookRoleDraft, label: string): string | null {
  if (role.canvasWidthMm <= 0 || role.canvasHeightMm <= 0) {
    return `${label} canvas dimensions must be positive.`;
  }
  if (role.dpi <= 0) return `${label} DPI must be positive.`;
  for (let i = 0; i < role.frames.length; i++) {
    const f = role.frames[i];
    if (f.x < 0 || f.y < 0 || f.width <= 0 || f.height <= 0) {
      return `${label} frame ${i + 1} must have positive dimensions and non-negative origin.`;
    }
    if (f.x + f.width > 1 + 1e-6) return `${label} frame ${i + 1} extends past the right canvas edge.`;
    if (f.y + f.height > 1 + 1e-6) return `${label} frame ${i + 1} extends past the bottom canvas edge.`;
  }
  return null;
}

export function validateDraft(draft: BookLayoutDraft): string | null {
  if (!draft.name.trim()) return 'Layout name is required.';
  if (!/^[a-z0-9_-]+$/i.test(draft.name)) {
    return 'Layout name may contain letters, digits, hyphen, underscore only.';
  }
  const { pageCountMin: lo, pageCountMax: hi, pageCountStep: step, pageCountDefault: def } = draft;
  if (!Number.isInteger(lo) || lo < 1) return 'Page count min must be a positive integer.';
  if (!Number.isInteger(hi) || hi < 1) return 'Page count max must be a positive integer.';
  if (!Number.isInteger(step) || step < 1) return 'Page count step must be a positive integer.';
  if (hi < lo) return 'Page count max must be ≥ min.';
  if ((hi - lo) % step !== 0) {
    return `Page count max (${hi}) must be reachable from min (${lo}) in steps of ${step} — books step in multiples of the signature size.`;
  }
  if (!Number.isInteger(def) || def < lo || def > hi || (def - lo) % step !== 0) {
    return `Page count default (${def}) must be within [${lo}, ${hi}] and on the step-${step} grid.`;
  }
  for (const field of ['bleedMm', 'gutterMm', 'paperThicknessMm', 'coverThicknessMm'] as const) {
    if (draft[field] < 0) return `${field} must be a non-negative number.`;
  }
  const coverErr = validateRole(draft.cover, 'Cover');
  if (coverErr) return coverErr;
  const innerErr = validateRole(draft.innerPage, 'Inner page');
  if (innerErr) return innerErr;
  if (draft.hasBackCover) {
    const backErr = validateRole(draft.backCover, 'Back cover');
    if (backErr) return backErr;
  }
  return null;
}

// ─── One role's canvas + frames + preview (cover / innerPage / backCover) ────

function RoleEditor({
  title, role, onChange, testIdPrefix, maskFile, onMaskFile,
}: {
  title: string;
  role: BookRoleDraft;
  onChange: (next: BookRoleDraft) => void;
  testIdPrefix: string;
  maskFile: File | null;
  onMaskFile: (file: File | null) => void;
}) {
  const maskPreview = useMemo(() => (maskFile ? URL.createObjectURL(maskFile) : null), [maskFile]);
  useEffect(() => () => { if (maskPreview) URL.revokeObjectURL(maskPreview); }, [maskPreview]);
  const maskSrc = maskFile ? maskPreview : role.maskUrl || null;

  const patchFrame = (i: number, next: Partial<BookFrameDraft>) => {
    const frames = [...role.frames];
    frames[i] = { ...frames[i], ...next };
    onChange({ ...role, frames });
  };
  const addFrame = () => {
    const offset = (role.frames.length * 0.04) % 0.5;
    onChange({
      ...role,
      frames: [...role.frames, { x: 0.1 + offset, y: 0.1 + offset, width: 0.3, height: 0.3 }],
    });
  };
  const removeFrame = (i: number) => {
    if (role.frames.length <= 1) return;
    onChange({ ...role, frames: role.frames.filter((_, idx) => idx !== i) });
  };

  return (
    <section
      className="rounded-lg border border-zinc-200 p-4"
      data-testid={`role-section-${testIdPrefix}`}
    >
      <h3 className="text-sm font-semibold text-zinc-900 mb-3">{title}</h3>
      <div className="grid lg:grid-cols-[1fr_200px] gap-5">
        <div>
          <div className="flex flex-wrap gap-3 mb-4">
            <NumberField
              label="Width" value={role.canvasWidthMm} step={0.1} min={0.1} suffix="mm"
              onChange={(n) => onChange({ ...role, canvasWidthMm: n })}
            />
            <NumberField
              label="Height" value={role.canvasHeightMm} step={0.1} min={0.1} suffix="mm"
              onChange={(n) => onChange({ ...role, canvasHeightMm: n })}
            />
            <NumberField
              label="DPI" value={role.dpi} step={1} min={1}
              onChange={(n) => onChange({ ...role, dpi: n })}
            />
          </div>

          <div className="flex items-baseline justify-between mb-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Frames (print areas)
            </h4>
            <button
              type="button"
              onClick={addFrame}
              data-testid={`${testIdPrefix}-add-frame`}
              className="text-xs px-2 py-1 rounded border border-zinc-300 hover:border-zinc-900"
            >
              + Add
            </button>
          </div>
          <div className="flex flex-col gap-2 mb-4">
            {role.frames.map((f, i) => (
              <div
                key={i}
                className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] gap-2 items-end"
                data-testid={`${testIdPrefix}-frame-${i}`}
              >
                <NumberField label={`#${i + 1} X`} value={f.x} step={0.01} min={0} max={1}
                  onChange={(n) => patchFrame(i, { x: n })} />
                <NumberField label="Y" value={f.y} step={0.01} min={0} max={1}
                  onChange={(n) => patchFrame(i, { y: n })} />
                <NumberField label="W" value={f.width} step={0.01} min={0.01} max={1}
                  onChange={(n) => patchFrame(i, { width: n })} />
                <NumberField label="H" value={f.height} step={0.01} min={0.01} max={1}
                  onChange={(n) => patchFrame(i, { height: n })} />
                <button
                  type="button"
                  onClick={() => removeFrame(i)}
                  disabled={role.frames.length <= 1}
                  aria-label={`Remove frame ${i + 1}`}
                  className="self-end mb-0.5 text-zinc-400 hover:text-red-600 text-lg disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <div data-testid={`${testIdPrefix}-mask`}>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-1">
              Mask <span className="normal-case font-normal text-zinc-400">(optional)</span>
            </h4>
            <p className="text-[11px] text-zinc-500 mb-1.5">
              A PNG the size of this canvas, transparent where photos show.
            </p>
            <div className="flex items-center gap-2 mb-1.5">
              <label className="flex items-center gap-2 cursor-pointer min-w-0">
                <span className="px-2 py-1 text-xs rounded border border-zinc-300 bg-zinc-50 hover:bg-zinc-100 text-zinc-700 shrink-0">
                  {role.maskUrl ? 'Replace mask' : 'Upload PNG or SVG'}
                </span>
                <span className="text-xs text-zinc-500 truncate" data-testid={`${testIdPrefix}-mask-current`}>
                  {maskFile
                    ? `${maskFile.name} — uploads when you save`
                    : role.maskUrl
                      ? role.maskUrl.split('/').pop()
                      : 'No mask'}
                </span>
                <input
                  type="file"
                  accept="image/png,image/svg+xml,.svg"
                  className="sr-only"
                  data-testid={`${testIdPrefix}-mask-input`}
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    onMaskFile(f);
                    if (f) onChange({ ...role, maskUrl: f.name });
                    e.target.value = '';
                  }}
                />
              </label>
              {(maskFile || role.maskUrl) && (
                <button
                  type="button"
                  onClick={() => { onMaskFile(null); onChange({ ...role, maskUrl: null, maskOnExport: false }); }}
                  data-testid={`${testIdPrefix}-mask-remove`}
                  className="text-xs text-zinc-400 hover:text-red-600 px-1"
                >
                  ✕ Remove
                </button>
              )}
            </div>
            <label className="flex items-center gap-2 text-xs text-zinc-600">
              <input
                type="checkbox"
                checked={!!role.maskOnExport}
                disabled={!role.maskUrl}
                onChange={(e) => onChange({ ...role, maskOnExport: e.target.checked })}
                data-testid={`${testIdPrefix}-mask-on-export`}
              />
              Apply mask on export
            </label>
          </div>
        </div>

        <aside className="flex flex-col gap-2" data-testid={`${testIdPrefix}-preview`}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
            Preview
          </h4>
          <div
            className="relative rounded border border-zinc-200 bg-white overflow-hidden"
            style={{ aspectRatio: `${role.canvasWidthMm} / ${role.canvasHeightMm}` }}
          >
            {role.frames.map((f, i) => (
              <div
                key={i}
                className="absolute rounded-sm bg-emerald-50 border border-dashed border-emerald-400"
                style={{
                  left: `${f.x * 100}%`,
                  top: `${f.y * 100}%`,
                  width: `${f.width * 100}%`,
                  height: `${f.height * 100}%`,
                }}
              />
            ))}
            {maskSrc && (
              <img
                src={maskSrc}
                alt=""
                className="absolute inset-0 w-full h-full pointer-events-none"
                data-testid={`${testIdPrefix}-mask-preview`}
              />
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────

export function BookLayoutEditor({
  initial,
  newLayoutName = 'untitled_book',
  isExistingLayout = false,
  baseLayout,
  tagOptions,
  tagOptionsError,
  onSave,
  onCancel,
}: BookLayoutEditorProps) {
  const [draft, setDraft] = useState<BookLayoutDraft>(() => ({
    ...defaultBookLayout(newLayoutName),
    ...initial,
    cover: { ...defaultBookLayout(newLayoutName).cover, ...(initial?.cover ?? {}) },
    innerPage: { ...defaultBookLayout(newLayoutName).innerPage, ...(initial?.innerPage ?? {}) },
    backCover: { ...defaultBookLayout(newLayoutName).backCover, ...(initial?.backCover ?? {}) },
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [maskFiles, setMaskFiles] = useState<BookMaskFiles>({});

  const leaving = useAskBeforeLeaving({ snapshot: snapshotOf([draft, maskFiles]), saving: busy, onLeave: onCancel });

  const patch = (next: Partial<BookLayoutDraft>) => {
    setSaved(false);
    setDraft((d) => ({ ...d, ...next }));
  };
  const setMaskFile = (role: BookMaskRole) => (file: File | null) => {
    setSaved(false);
    setMaskFiles((m) => {
      const next = { ...m };
      if (file) next[role] = file; else delete next[role];
      return next;
    });
  };

  const handleSave = async () => {
    setError(null);
    const validationError = validateDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(true);
    try {
      const uploads: BookMaskFiles = { ...maskFiles };
      if (!draft.hasBackCover) delete uploads.backCover;
      const stored = await onSave(draftToLayoutJson(draft, baseLayout), draft.displayName ?? '', uploads);
      // Each uploaded role's draft still holds the file's bare name; adopt the
      // path the server stored, or a later save would send the bare name back.
      const storedBook = asObject(asObject(stored).book);
      const roles = Object.keys(uploads) as BookMaskRole[];
      const withStoredMasks = (d: BookLayoutDraft): BookLayoutDraft => {
        const next = { ...d };
        for (const role of roles) {
          const url = asObject(storedBook[role]).maskUrl;
          if (typeof url === 'string') next[role] = { ...d[role], maskUrl: url };
        }
        return next;
      };
      setDraft(withStoredMasks);
      setMaskFiles({});
      leaving.markSaved(snapshotOf([withStoredMasks(draft), {}]));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6" data-testid="book-layout-editor" inert={busy}>
      <div className="mb-6 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs max-w-xs">
          <span className="font-medium text-zinc-700">Display name</span>
          <input
            type="text"
            value={draft.displayName ?? ''}
            onChange={(e) => patch({ displayName: e.target.value })}
            placeholder="e.g. Classic Photobook"
            data-testid="book-display-name-input"
            className="rounded border border-zinc-300 px-2 py-1.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-zinc-900"
          />
        </label>
        {tagOptions && (
          <div className="max-w-md">
            <TagPicker
              tags={tagOptions}
              value={draft.tagKeys ?? []}
              onChange={(tagKeys) => patch({ tagKeys })}
              error={tagOptionsError}
            />
          </div>
        )}
        <label className="flex flex-col gap-1 text-xs max-w-xs">
          <span className="font-medium text-zinc-700">Layout name (identifier)</span>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
            disabled={isExistingLayout}
            data-testid="book-name-input"
            className="rounded border border-zinc-300 px-2 py-1.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-zinc-900
                       disabled:bg-zinc-100 disabled:text-zinc-500"
          />
          {/* Immutable once created (2026-09-16) — a rename broke printo.in's
              embed for real because their iframe URL hardcodes it. Edit
              Display name above instead. */}
          {isExistingLayout && (
            <span className="text-[11px] text-zinc-400">Cannot be changed once created — edit Display name instead.</span>
          )}
        </label>
      </div>

      <section className="rounded-lg border border-zinc-200 p-4 mb-5">
        <h3 className="text-sm font-semibold text-zinc-900 mb-3">Book settings</h3>
        <div className="flex flex-wrap gap-4">
          <NumberField label="Bleed" value={draft.bleedMm} step={0.5} min={0} suffix="mm"
            onChange={(n) => patch({ bleedMm: n })} />
          <NumberField label="Gutter" value={draft.gutterMm} step={0.5} min={0} suffix="mm"
            onChange={(n) => patch({ gutterMm: n })} />
          <NumberField label="Paper thickness per sheet" value={draft.paperThicknessMm} step={0.01} min={0} suffix="mm (1 sheet = 2 pages)"
            onChange={(n) => patch({ paperThicknessMm: n })} />
          <NumberField label="Cover thickness" value={draft.coverThicknessMm} step={0.01} min={0} suffix="mm (each cover)"
            onChange={(n) => patch({ coverThicknessMm: n })} />
        </div>
        <div className="flex flex-wrap gap-4 mt-4">
          <NumberField label="Min pages" value={draft.pageCountMin} step={1} min={1}
            onChange={(n) => patch({ pageCountMin: n })} />
          <NumberField label="Max pages" value={draft.pageCountMax} step={1} min={1}
            onChange={(n) => patch({ pageCountMax: n })} />
          <NumberField label="Step" value={draft.pageCountStep} step={1} min={1}
            onChange={(n) => patch({ pageCountStep: n })} />
          <NumberField label="Default pages" value={draft.pageCountDefault} step={1} min={1}
            onChange={(n) => patch({ pageCountDefault: n })} />
        </div>

        {/* R2 — a wrong spine formula prints an unusable cover, and there was
            no way for ops to see the resolved number before publishing a
            template. Recomputes live as the fields above change. */}
        <div className="mt-4 pt-4 border-t border-zinc-200">
          <p className="text-xs font-semibold text-zinc-700" data-testid="resolved-spine">
            Resolved spine (at default page count):{' '}
            <span className="font-mono">
              {spineWidthMm(draft.pageCountDefault, draft.paperThicknessMm, draft.coverThicknessMm).toFixed(2)} mm
            </span>
          </p>
          <p className="text-[11px] text-zinc-600 mt-1 font-mono" data-testid="resolved-spine-working">
            {Math.max(0, draft.pageCountDefault) / 2} sheets × {draft.paperThicknessMm} mm + 2 covers × {draft.coverThicknessMm} mm
          </p>
          <p className="text-[11px] text-zinc-500 mt-1">
            Enter the thickness of <strong>one sheet</strong> (two pages), not of one page.
            A 24-page book is 12 sheets thick. Measure a single loose sheet with a
            caliper if you are unsure.
          </p>
        </div>
      </section>

      <div className="flex flex-col gap-5">
        <RoleEditor
          title="Front cover"
          role={draft.cover}
          onChange={(cover) => patch({ cover })}
          testIdPrefix="cover"
          maskFile={maskFiles.cover ?? null}
          onMaskFile={setMaskFile('cover')}
        />
        <RoleEditor
          title="Inner page"
          role={draft.innerPage}
          onChange={(innerPage) => patch({ innerPage })}
          testIdPrefix="inner-page"
          maskFile={maskFiles.innerPage ?? null}
          onMaskFile={setMaskFile('innerPage')}
        />

        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input
            type="checkbox"
            checked={draft.hasBackCover}
            onChange={(e) => patch({ hasBackCover: e.target.checked })}
            data-testid="has-back-cover-checkbox"
          />
          Author a distinct back cover
        </label>
        {!draft.hasBackCover && (
          <p className="text-xs text-zinc-500 -mt-3">
            Without one, the back cover prints blank at the front cover&apos;s size —
            a legitimate, common choice, not an error.
          </p>
        )}
        {draft.hasBackCover && (
          <RoleEditor
            title="Back cover"
            role={draft.backCover}
            onChange={(backCover) => patch({ backCover })}
            testIdPrefix="back-cover"
            maskFile={maskFiles.backCover ?? null}
            onMaskFile={setMaskFile('backCover')}
          />
        )}
      </div>

      <div className="flex items-center justify-end gap-2 mt-6 pt-4 border-t border-zinc-200">
        {error && (
          <span className="text-xs text-red-600 mr-auto" data-testid="save-error">
            {error}
          </span>
        )}
        {saved && !error && (
          <span className="text-xs text-emerald-700 mr-auto" role="status" data-testid="save-success">
            ✓ Saved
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
          className="px-4 py-1.5 text-sm font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      {leaving.asking && <UnsavedSideDialog onStay={leaving.stay} onLeave={leaving.loseChanges} />}
    </div>
  );
}
