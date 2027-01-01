/**
 * The full-screen layout editor (under the app header): the form on the left,
 * the live preview on the right, Cancel and Save at the bottom.
 * Moved out of page.tsx unchanged (docs/LAYOUTS_PAGE_SPLIT_PLAN.md, step 6).
 */
import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  AlertCircle, AlignCenter, AlignJustify, Copy, Loader2, Maximize2,
  Plus, Save, Trash2, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import BlankZeroInput from '@/components/ui/BlankZeroInput';
import { Dropdown } from '@/components/ui/Dropdown';
import { TagPicker } from '@/components/ui/TagPicker';
import type { LayoutTagInfo } from '@/lib/layout-tags';
import { mmToUnit, unitToMm } from '@/lib/units';
import { useIsPhone } from '@/lib/use-is-phone';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { MaskSlotRow } from './MaskSlotRow';
import { EMPTY_SLOT, PRINT_DPI_CHOICES, WHOLE_CANVAS, dpiForSize, mmToPx, oversizeCornerAreas, round2, tooLargeFor300, type SurfaceEditorState } from './layout-form-utils';
import { ReplaceCornersDialog } from './dialogs/ReplaceCornersDialog';
import type { useLayoutForm } from './useLayoutForm';
import type { ImportGuide } from './useEditFromAddress';

// LayoutFabricPreview pulls in Fabric.js (~400 KB gz); loaded only when the
// editor opens. ssr:false because Fabric needs a browser.
const LayoutFabricPreview = dynamic(
  () => import('./LayoutFabricPreview').then(m => ({ default: m.LayoutFabricPreview })),
  {
    ssr: false,
    loading: () => <div className="absolute inset-0 bg-slate-100 animate-pulse rounded-md" />,
  },
);

export function LayoutEditorModal({
  form, headerHeight, isSaving, handleCreateLayout, onClose, setConfirmMaskRemove,
  selectedFrameId, setSelectedFrameId, importing, importGuide, tagList, tagListError,
}: {
  form: ReturnType<typeof useLayoutForm>;
  headerHeight: number;
  isSaving: boolean;
  handleCreateLayout: (e: React.FormEvent) => void;
  onClose: () => void;
  setConfirmMaskRemove: (open: boolean) => void;
  selectedFrameId: string | null;
  setSelectedFrameId: (id: string | null) => void;
  importing: boolean;
  importGuide: ImportGuide | null;
  tagList: LayoutTagInfo[];
  tagListError: string | null;
}) {
  const {
    activeDpi,
    activeFrameMask,
    activeFrames,
    activeHeightMm,
    activePrintSheet,
    activePrintSheetJson,
    activeSurfaceIdx,
    activeWidthMm,
    centerFrame,
    checkMaskTransparency,
    cols,
    dpi,
    frameMask,
    frameMaskInputRef,
    frames,
    canvasCornerMm,
    setCanvasCornerMm,
    handleGenerateGrid,
    heightMm,
    isEditMode,
    layoutId,
    layoutName,
    layoutType,
    lengthStep,
    maskWarning,
    orientationRotatable,
    vectorOutput,
    vectorInk,
    singleDesign,
    padding,
    printSheet,
    readLength,
    rows,
    setActiveFrameMask,
    setActiveFrames,
    setActivePrintSheet,
    setActiveSurfaceIdx,
    setCols,
    setDpi,
    setFrameMask,
    setFrames,
    setHeightMm,
    changeLayoutId,
    changeLayoutName,
    setLayoutType,
    setOrientationRotatable,
    setVectorOutput,
    setVectorInk,
    setSingleDesign,
    setPadding,
    setPrintSheet,
    setRows,
    setShowGridGen,
    setSnapGrid,
    setSurfaces,
    setTagKeys,
    setUnit,
    setWidthMm,
    setZoom,
    showGridGen,
    showLength,
    snapGrid,
    surfaces,
    tagKeys,
    unit,
    updateFrame,
    validationError,
    widthMm,
    zoom,
  } = form;

  // One photo across the panels; the server makes it one design per order and never turns it.
  const split = layoutType !== 'product' && !!activePrintSheet.split;
  const everyArea = layoutType === 'product' ? surfaces.flatMap(sf => sf.frames) : frames;
  const cornersDiffer = new Set(everyArea.map(f => Number(f.borderRadiusMm || 0))).size > 1;
  const oversize = oversizeCornerAreas(everyArea);
  const smallestFitMm = oversize.length ? Math.min(...oversize.map(o => o.maxMm)) : 0;
  // A first digit typed over print areas that each have their own corner waits for a yes.
  const [pendingCorner, setPendingCorner] = useState<number | null>(null);
  const isPhone = useIsPhone();
  const [maxMegapixels, setMaxMegapixels] = useState(0);
  useEffect(() => {
    void getRuntimeConfig('/api/internal/proxy').then(cfg => setMaxMegapixels(cfg?.maxLayoutMegapixels ?? 0));
  }, []);
  // A size too large to print at 300 takes the DPI to 150 by itself.
  const setSizeMm = (key: 'widthMm' | 'heightMm', mm: number) => {
    const before = { widthMm: activeWidthMm, heightMm: activeHeightMm };
    const after = { ...before, [key]: mm };
    const nextDpi = dpiForSize(before, after, activeDpi, maxMegapixels);
    if (layoutType === 'product') {
      setSurfaces(prev => prev.map((s, i) => i === activeSurfaceIdx ? { ...s, ...after, dpi: nextDpi } : s));
    } else {
      (key === 'widthMm' ? setWidthMm : setHeightMm)(mm);
      setDpi(nextDpi);
    }
  };
  const changeCorner = (mm: number) => {
    if (canvasCornerMm === 0 && mm > 0 && cornersDiffer) setPendingCorner(mm);
    else setCanvasCornerMm(mm);
  };
  const differentCorners = [...new Set(everyArea.map(f => Number(f.borderRadiusMm || 0)))]
    .sort((a, b) => a - b).slice(0, 4).map(v => round2(mmToUnit(v, unit))).join(', ');

  return (
    <div style={{ top: headerHeight }} className="fixed inset-x-0 bottom-0 z-[1000] flex flex-col bg-white overflow-hidden overscroll-y-contain">
      <div className="flex-1 flex flex-col min-h-0">
        {/* Redundant local header removed — Titles now in global header */}

        <div className="flex-1 min-h-0 bg-slate-50/50">
          {/* Below lg this collapses to one column, i.e. two stacked rows in a
              fixed-height grid. Without explicit row sizing the tall form row
              eats the height and the preview row shrinks to nothing — its
              header/footer are shrink-0 so they stayed visible while the
              canvas between them collapsed to 0px. */}
          <form id="layout-form" onSubmit={handleCreateLayout} className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] lg:grid-rows-1 lg:grid-cols-12 h-full overflow-hidden">

            {/* Left Column: Form Controls (Scrollable) */}
            <div className="lg:col-span-7 min-h-0 lg:h-full overflow-y-auto px-6 py-6 space-y-6 custom-scrollbar">

              {importing && (
                <div role="status" className="bg-indigo-50 border border-indigo-200 text-indigo-900 text-sm px-4 py-3 rounded-lg leading-relaxed">
                  <span className="font-bold">Imported design.</span> The print areas were made from the old design&rsquo;s photo
                  spaces, with no bleed{importGuide ? ', and its pictures are shown behind them' : ''}. Set the size and the print
                  areas, then press Update Layout: the artwork is cut to them and the template editor opens next.
                </div>
              )}

              {/* Basic Info & Canvas */}
              <div className="bg-white p-5 rounded-lg border border-slate-200 shadow-sm space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Display Name</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Classic Print 4x6"
                      value={layoutName}
                      onChange={(e) => changeLayoutName(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-medium text-slate-900"
                    />
                  </div>
                  <div>
                    <TagPicker tags={tagList} value={tagKeys} onChange={setTagKeys} error={tagListError} />
                  </div>
                </div>

                {/* Layout name (identifier) — filled in from Display Name
                    while creating, until edited by hand (like a tag's key). Becomes part of the embed iframe URL and
                    the API path, so letters/digits/hyphen/underscore only
                    — validated on submit in handleCreateLayout. Immutable
                    once created, so it's frozen (disabled) in edit mode;
                    edit Display Name instead. */}
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                    Layout Name (Identifier)
                  </label>
                  <input
                    type="text"
                    required
                    disabled={isEditMode}
                    value={layoutId}
                    onChange={(e) => changeLayoutId(e.target.value)}
                    placeholder="e.g. classic_print_4x6"
                    className="w-full px-3 py-2.5 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-mono text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                  />
                  <p className="text-[11px] text-slate-400 mt-1.5">
                    {isEditMode
                      ? 'Cannot be changed once created — edit Display Name instead.'
                      : 'Filled in from the Display Name — edit it if you need to. Letters, digits, hyphen, underscore only (used in URLs). Cannot be changed once saved.'}
                  </p>
                </div>

                {/* Whole-product rule, so it sits with the name and not under a side's settings.
                    A multi-surface product always takes one design: shown ticked and locked, never saved. */}
                <label className={`flex items-start gap-2 ${layoutType === 'product' || split ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed"
                    checked={layoutType === 'product' || split || !!singleDesign}
                    disabled={layoutType === 'product' || split}
                    onChange={e => setSingleDesign(e.target.checked)}
                  />
                  <span>
                    <span className="block text-xs font-bold text-slate-700">One design per order</span>
                    <span className="block text-[10px] text-slate-500">
                      {split
                        ? 'Always on for a split canvas: one photo goes across all the panels, whatever quantity is ordered.'
                        : layoutType === 'product'
                        ? 'Always on for multi-surface products: customers add one design, with its own photo on each surface, whatever quantity they order.'
                        : 'For badges, letterheads, packaging and other products printed with the same design on every piece. The product opens straight in the canvas editor and customers add one design, whatever quantity they order. Leave it off for photo products, where each piece can have its own photo.'}
                    </span>
                  </span>
                </label>

                {/* Layout Type Toggle */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider">Layout Type</label>
                    <div className="flex items-center gap-2" title="Unit for every size on this page. Layouts are always saved in millimetres.">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Units</span>
                      <div role="radiogroup" aria-label="Measurement unit" className="flex rounded-lg border border-slate-200 overflow-hidden">
                        {(['mm', 'in'] as const).map(u => (
                          <button
                            key={u}
                            type="button"
                            role="radio"
                            aria-checked={unit === u}
                            onClick={() => setUnit(u)}
                            className={`px-3 py-1 text-[10px] font-black uppercase transition-all ${unit === u ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                          >
                            {u}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex rounded-lg border border-slate-200 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => {
                        if (layoutType === 'product' && surfaces.length > 0) {
                          // Copy first surface to flat state
                          const s = surfaces[0];
                          setWidthMm(s.widthMm); setHeightMm(s.heightMm); setDpi(s.dpi);
                          setFrames(s.frames); setFrameMask(s.frameMask); setPrintSheet(s.printSheet);
                        }
                        setLayoutType('single');
                      }}
                      className={`flex-1 px-4 py-2 text-xs font-bold transition-all ${layoutType === 'single' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                    >
                      Single Canvas
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (layoutType === 'single') {
                          // Init surfaces from current flat state
                          setSurfaces([{
                            key: 'front', label: 'Front',
                            widthMm, heightMm, dpi, frames,
                            frameMask, printSheet,
                          }]);
                          setActiveSurfaceIdx(0);
                        }
                        setLayoutType('product');
                      }}
                      className={`flex-1 px-4 py-2 text-xs font-bold transition-all ${layoutType === 'product' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                    >
                      Multi-Surface Product
                    </button>
                  </div>
                </div>

                {/* Surface Tab Bar (multi-surface only) */}
                {layoutType === 'product' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Surfaces</label>
                    <div className="flex flex-wrap items-center gap-2">
                      {surfaces.map((s, i) => (
                        <div key={i} className="flex items-center">
                          <button
                            type="button"
                            onClick={() => setActiveSurfaceIdx(i)}
                            className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${activeSurfaceIdx === i ? 'bg-indigo-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                          >
                            {s.label || s.key}
                          </button>
                          <button
                            type="button"
                            title="Duplicate this surface (dimensions + print areas)"
                            onClick={() => {
                              setSurfaces(prev => {
                                const src = prev[i];
                                const existing = new Set(prev.map(s2 => s2.key));
                                const base = `${src.key}-copy`;
                                let key = base, n = 2;
                                while (existing.has(key)) key = `${base}-${n++}`;
                                const clone: SurfaceEditorState = {
                                  ...src,
                                  key,
                                  label: `${src.label} copy`,
                                  // Fresh frame ids so edits/selection don't bleed across surfaces.
                                  frames: src.frames.map(f => ({ ...f, id: Math.random().toString(36).slice(2, 11) })),
                                };
                                return [...prev.slice(0, i + 1), clone, ...prev.slice(i + 1)];
                              });
                              setActiveSurfaceIdx(i + 1);
                            }}
                            className="ml-0.5 p-0.5 text-slate-300 hover:text-indigo-500 transition-colors"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                          {surfaces.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSurfaces(prev => prev.filter((_, j) => j !== i));
                                setActiveSurfaceIdx(prev => Math.min(prev, surfaces.length - 2));
                              }}
                              className="ml-0.5 p-0.5 text-slate-300 hover:text-rose-500 transition-colors"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          const n = surfaces.length + 1;
                          setSurfaces(prev => [...prev, {
                            key: `surface-${n}`, label: `Surface ${n}`,
                            widthMm: 101.6, heightMm: 152.4, dpi: 300,
                            frames: [], frameMask: EMPTY_SLOT, printSheet: WHOLE_CANVAS,
                          }]);
                          setActiveSurfaceIdx(surfaces.length);
                        }}
                        className="px-3 py-1.5 text-xs font-bold bg-slate-50 border border-dashed border-slate-300 text-slate-500 rounded-lg hover:border-indigo-400 hover:text-indigo-600 transition-all flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> Add
                      </button>
                    </div>
                    {surfaces.length < 2 && (
                      <p className="text-[11px] font-semibold text-amber-700 mt-2">
                        Add at least one more surface to save. For a product with one side, choose Single Canvas.
                      </p>
                    )}
                  </div>
                )}

                {/* Surface Label & auto-derived Key (multi-surface only) */}
                {layoutType === 'product' && surfaces[activeSurfaceIdx] && (
                  <div className="grid grid-cols-2 gap-3 p-3 bg-indigo-50/50 rounded-lg border border-indigo-100">
                    <div>
                      <label className="block text-[10px] font-bold text-indigo-600 uppercase mb-1">Display Label</label>
                      <input
                        type="text"
                        value={surfaces[activeSurfaceIdx].label}
                        onChange={(e) => {
                          const label = e.target.value;
                          const key = label.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
                          setSurfaces(prev => prev.map((s, i) => i === activeSurfaceIdx ? { ...s, label, key: key || s.key } : s));
                        }}
                        className="w-full px-2 py-1.5 text-xs rounded border border-indigo-200"
                        placeholder="e.g. Front"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Surface Key</label>
                      <input
                        type="text"
                        value={surfaces[activeSurfaceIdx].key}
                        readOnly
                        className="w-full px-2 py-1.5 text-xs rounded border border-slate-200 font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                      />
                    </div>
                  </div>
                )}

              <div className="bg-white p-5 rounded-lg border border-slate-200 shadow-sm space-y-4">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-[10px] font-black text-indigo-600 uppercase tracking-widest">Canvas Dimensions</h4>
                  <div className="text-[10px] text-indigo-600 bg-indigo-50/50 px-2 py-1 rounded-md font-black uppercase tracking-tight inline-block border border-indigo-100/50">
                    Final Pixels: {Math.round(mmToPx(activeWidthMm, activeDpi))} x {Math.round(mmToPx(activeHeightMm, activeDpi))} px
                  </div>
                  <label className="flex items-center text-xs font-medium text-slate-600 gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={snapGrid} onChange={(e) => setSnapGrid(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
                    Snap to Grid
                  </label>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">Width ({unit})</label>
                    <div className="flex items-center gap-2 sm:gap-3 p-2 sm:p-3 bg-slate-50 rounded-lg border border-slate-100 focus-within:border-indigo-300 transition-colors">
                      <BlankZeroInput
                        type="number" step={lengthStep} min="0" placeholder="Required" aria-label="Width"
                        value={mmToUnit(activeWidthMm, unit)}
                        onChange={(e) => setSizeMm('widthMm', unitToMm(Number(e.target.value), unit))}
                        className="bg-transparent text-base sm:text-[11px] font-black text-slate-800 outline-none w-full min-w-0"
                      />
                      <span className="text-[9px] font-black text-slate-300 uppercase">{unit}</span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">Height ({unit})</label>
                    <div className="flex items-center gap-2 sm:gap-3 p-2 sm:p-3 bg-slate-50 rounded-lg border border-slate-100 focus-within:border-indigo-300 transition-colors">
                      <BlankZeroInput
                        type="number" step={lengthStep} min="0" placeholder="Required" aria-label="Height"
                        value={mmToUnit(activeHeightMm, unit)}
                        onChange={(e) => setSizeMm('heightMm', unitToMm(Number(e.target.value), unit))}
                        className="bg-transparent text-base sm:text-[11px] font-black text-slate-800 outline-none w-full min-w-0"
                      />
                      <span className="text-[9px] font-black text-slate-300 uppercase">{unit}</span>
                    </div>
                  </div>
                  <div>
                    <label id="layout-dpi-label" className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">DPI</label>
                    <Dropdown
                      labelledBy="layout-dpi-label"
                      value={String(activeDpi)}
                      // A layout saved at another DPI keeps it until ops pick one.
                      options={[...new Set([...PRINT_DPI_CHOICES, activeDpi])].map(v => ({ value: String(v), label: `${v} dpi` }))}
                      onChange={(value) => {
                        const v = Number(value);
                        if (layoutType === 'product') {
                          setSurfaces(prev => prev.map((s, i) => i === activeSurfaceIdx ? { ...s, dpi: v } : s));
                        } else {
                          setDpi(v);
                        }
                      }}
                      triggerClassName="w-full p-2 sm:p-3 bg-slate-50 rounded-lg border border-slate-100 text-base sm:text-[11px] font-black text-slate-800"
                      optionClassName="text-base sm:text-[11px] font-black"
                      panelClassName="right-0"
                    />
                    {activeDpi !== 300 && (
                      <p className="mt-1 ml-1 text-[10px] leading-snug text-amber-700">
                        {tooLargeFor300({ widthMm: activeWidthMm, heightMm: activeHeightMm }, maxMegapixels)
                          ? 'This size is too large to print at 300 dpi.'
                          : 'For very large prints.'} Changing this on a layout already in use can move saved designs.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1" title="Rounds the corners of every print area, on all sides. The canvas itself stays square. With a bleed, the bleed edge sits one bleed outside each corner. Clear this to edit print areas one by one (they keep the current corner).">All areas corner ({unit})</label>
                    <div className="flex items-center gap-2 sm:gap-3 p-2 sm:p-3 bg-slate-50 rounded-lg border border-slate-100 focus-within:border-indigo-300 transition-colors">
                      <BlankZeroInput
                        type="number" min="0" step={lengthStep} aria-label="All areas corner"
                        value={mmToUnit(canvasCornerMm, unit)}
                        onChange={(e) => changeCorner(Math.max(0, unitToMm(Number(e.target.value) || 0, unit)))}
                        className="bg-transparent text-base sm:text-[11px] font-black text-slate-800 outline-none w-full min-w-0"
                      />
                      <span className="text-[9px] font-black text-slate-300 uppercase">{unit}</span>
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 leading-snug">
                  {canvasCornerMm > 0
                    ? 'Rounds every print area, existing and new, on all sides. The canvas itself stays square. With a bleed, the bleed edge sits one bleed outside each corner, so a corner of half the print area makes a circle.'
                    : cornersDiffer
                      ? 'Print areas currently have different corners. Entering a value here sets them all.'
                      : 'Optional. Enter a value to give every print area, existing and new, the same rounded corner. The canvas itself stays square.'}
                </p>
                {oversize.length > 0 && (
                  <p role="status" className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 leading-snug">
                    {oversize.length === 1 ? 'One print area is' : `${oversize.length} print areas are`} too small for this corner. {oversize.length === 1 ? 'It prints' : 'They print'} with the largest corner that fits, {round2(mmToUnit(smallestFitMm, unit))} {unit}{oversize.length > 1 ? ' for the smallest' : ''}.
                  </p>
                )}
                {pendingCorner !== null && (
                  <ReplaceCornersDialog
                    current={differentCorners}
                    next={String(round2(mmToUnit(pendingCorner, unit)))}
                    unit={unit}
                    onCancel={() => setPendingCorner(null)}
                    onConfirm={() => { setCanvasCornerMm(pendingCorner); setPendingCorner(null); }}
                  />
                )}
              </div>
              </div>

              {/* Masks and the print sheet */}
              <div className="bg-white p-5 rounded-lg border border-slate-200 shadow-sm space-y-5">
                <div>
                  <label className="block text-xs font-bold text-indigo-600 uppercase tracking-wider">Masks (Optional)</label>
                  <p className="text-[10px] text-slate-500 mt-1">
                    PNG or SVG with transparent holes where the photos show. A mask shows in every preview and never prints. Make it the same shape as the canvas: it is stretched to fill the canvas. Artwork that prints belongs on a template, on the Templates page.
                  </p>
                </div>
                <MaskSlotRow
                  title="Frame picture"
                  hint="Outside the print areas — shown in every preview and the mock, never printed"
                  slot={activeFrameMask}
                  inputRef={frameMaskInputRef}
                  warning={activePrintSheet.transparent ? undefined : maskWarning}
                  canvas={{ widthMm: activeWidthMm, heightMm: activeHeightMm, unit }}
                  onPick={(file) => { setActiveFrameMask({ url: activeFrameMask.url, file }); checkMaskTransparency(file); }}
                  onRemove={() => setConfirmMaskRemove(true)}
                />

              </div>

              {/* Print Areas Management */}
              <div className="bg-white p-5 rounded-lg border border-slate-200 shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-indigo-600 uppercase tracking-wider focus:outline-none">Print Areas Management ({unit})</label>
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-indigo-600 font-semibold cursor-pointer transition-colors" title="Allow the embedding site to ask for the other orientation (portrait or landscape). The layout is turned a quarter turn; photos are re-fitted into the turned areas. Off keeps it as authored.">
                      <input type="checkbox" checked={orientationRotatable && !split} disabled={split} onChange={(e) => setOrientationRotatable(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500 disabled:opacity-50" />
                      Can rotate
                    </label>
                    <button type="button" onClick={() => setShowGridGen(!showGridGen)} className="text-xs text-slate-500 hover:text-indigo-600 font-semibold transition-colors">Grid Gen</button>
                    <button type="button" onClick={() => setActiveFrames(prev => [...prev, { id: Math.random().toString(36).slice(2, 11), xMm: 0, yMm: 0, widthMm: 50, heightMm: 50, bleedMm: 0, x: 0, y: 0, width: 0, height: 0 }])} className="text-xs bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg font-semibold transition-colors flex items-center gap-1"><Plus className="w-3 h-3" /> Add Area</button>
                  </div>
                </div>

                {validationError && (
                  <div className="px-3 py-2 bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-bold rounded-lg flex items-center gap-2">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {validationError}
                  </div>
                )}

                {showGridGen && (
                  <div className="p-4 bg-slate-50 rounded-lg border border-slate-100 flex items-end gap-3">
                    <div><label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Rows</label><BlankZeroInput type="number" min="1" placeholder="Required" aria-label="Rows" value={rows} onChange={e => setRows(Number(e.target.value))} className="w-16 px-2 py-1.5 text-sm rounded border border-slate-200" /></div>
                    <div><label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Cols</label><BlankZeroInput type="number" min="1" placeholder="Required" aria-label="Cols" value={cols} onChange={e => setCols(Number(e.target.value))} className="w-16 px-2 py-1.5 text-sm rounded border border-slate-200" /></div>
                    <div><label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Pad ({unit})</label><BlankZeroInput type="number" min="0" step={lengthStep} value={mmToUnit(padding, unit)} onChange={e => setPadding(round2(unitToMm(Number(e.target.value), unit)))} className="w-20 px-2 py-1.5 text-sm rounded border border-slate-200" /></div>
                    <button type="button" onClick={handleGenerateGrid} className="px-4 py-1.5 bg-slate-800 text-white rounded text-xs font-bold hover:bg-slate-700">Replace & Generate</button>
                  </div>
                )}

                {canvasCornerMm > 0 && (
                  <p className="text-[11px] text-teal-700 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2">Corner column is locked: it is set by the All areas corner in Canvas Dimensions above. Clear that box to set areas one by one.</p>
                )}

                <div className="overflow-x-auto">
                <div style={isPhone ? { minWidth: '40rem' } : undefined}>
                <div className="flex items-center gap-2 px-2 pb-1 border-b border-slate-100 pr-24">
                  <span className="w-6 shrink-0"></span>
                  <div className="flex-1 min-w-0"><label className="text-[10px] font-bold text-slate-400 uppercase">X</label></div>
                  <div className="flex-1 min-w-0"><label className="text-[10px] font-bold text-slate-400 uppercase">Y</label></div>
                  <div className="flex-1 min-w-0"><label className="text-[10px] font-bold text-slate-400 uppercase">W</label></div>
                  <div className="flex-1 min-w-0"><label className="text-[10px] font-bold text-slate-400 uppercase">H</label></div>
                  <div className="w-16 shrink-0"><label className="text-[10px] font-bold text-slate-500 uppercase text-center block" title="The strip beyond the print area that is hidden under the frame or trimmed after printing. A 'Bleed area' print file includes it.">Bleed</label></div>
                  <div className="w-16 shrink-0"><label className="text-[10px] font-bold text-teal-500 uppercase text-center block">Corner</label></div>
                </div>

                <div className="space-y-2 max-h-48 overflow-y-auto pr-2 custom-scrollbar">
                  {activeFrames.length === 0 ? (
                    <div className="text-center py-6 text-sm text-slate-400 bg-slate-50 rounded-lg border border-dashed border-slate-200">No print areas added yet. Use Grid Gen or Add Area.</div>
                  ) : activeFrames.map((f, i) => (
                    <div key={f.id} className="bg-slate-50 p-2 rounded-lg border border-slate-100 group space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="w-6 shrink-0 text-center text-xs font-bold text-slate-400">#{i + 1}</span>
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.xMm)} onChange={e => updateFrame(f.id!, 'xMm', readLength(e.target.value))} className="flex-1 min-w-0 px-2 py-1.5 text-base sm:text-xs rounded border border-slate-200" title={`X (${unit})`} aria-label={`X (${unit}), area ${i + 1}`} />
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.yMm)} onChange={e => updateFrame(f.id!, 'yMm', readLength(e.target.value))} className="flex-1 min-w-0 px-2 py-1.5 text-base sm:text-xs rounded border border-slate-200" title={`Y (${unit})`} aria-label={`Y (${unit}), area ${i + 1}`} />
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.widthMm)} onChange={e => updateFrame(f.id!, 'widthMm', readLength(e.target.value))} className="flex-1 min-w-0 px-2 py-1.5 text-base sm:text-xs rounded border border-slate-200" title={`W (${unit})`} aria-label={`W (${unit}), area ${i + 1}`} />
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.heightMm)} onChange={e => updateFrame(f.id!, 'heightMm', readLength(e.target.value))} className="flex-1 min-w-0 px-2 py-1.5 text-base sm:text-xs rounded border border-slate-200" title={`H (${unit})`} aria-label={`H (${unit}), area ${i + 1}`} />
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.bleedMm)} aria-label={`Bleed (${unit}), area ${i + 1}`} onChange={e => updateFrame(f.id!, 'bleedMm', readLength(e.target.value))} className="w-16 shrink-0 px-2 py-1.5 text-base sm:text-xs rounded border border-slate-200 bg-slate-100 text-slate-600 font-bold" title={`Bleed (${unit}) — the strip beyond the print area, hidden under the frame or trimmed; a 'Bleed area' print file includes it`} />
                        <BlankZeroInput type="number" min="0" step={lengthStep} value={showLength(f.borderRadiusMm)} aria-label={`Corner radius (${unit}), area ${i + 1}`} onChange={e => updateFrame(f.id!, 'borderRadiusMm', readLength(e.target.value))} disabled={canvasCornerMm > 0} className="w-16 shrink-0 px-2 py-1.5 text-base sm:text-xs rounded border border-teal-100 bg-teal-50 text-teal-600 font-bold disabled:cursor-not-allowed disabled:opacity-70" title={canvasCornerMm > 0 ? 'Set by the canvas Corner above. Clear that to set this area on its own.' : `Corner Radius (${unit})`} />
                        <div className="flex items-center gap-1 shrink-0 md:opacity-0 group-hover:opacity-100 transition-all">
                          <button type="button" onClick={() => centerFrame(f.id!, 'h')} className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded" title="Center Horizontally"><AlignCenter className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => centerFrame(f.id!, 'v')} className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded" title="Center Vertically"><AlignJustify className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => setActiveFrames(prev => prev.filter(fr => fr.id !== f.id))} className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded" title="Delete Area"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                </div>
                </div>
              </div>

              {/* Print file: what the print file is. A per-layout output setting,
                  separate from the print areas, which only place the photos. */}
              <div className="bg-white p-5 rounded-lg border border-slate-200 shadow-sm space-y-3">
                <label className="block text-xs font-bold text-indigo-600 uppercase tracking-wider">Print file</label>
                <div className="flex rounded-lg border border-slate-200 overflow-hidden" role="radiogroup" aria-label="Print file">
                  {([['canvas', 'Whole canvas'], ['bleed', 'Bleed area']] as const).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={activePrintSheet.mode === mode}
                      onClick={() => setActivePrintSheet(p => ({ ...p, mode }))}
                      className={`flex-1 px-4 py-2 text-xs font-bold transition-all ${activePrintSheet.mode === mode ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-slate-500">
                  {activePrintSheet.mode === 'bleed'
                    ? 'The file is cut to the bleed area: the box around the print areas plus their Bleed, the rose dashed line in the preview. It moves with them.'
                    : 'The file is the whole canvas, edge to edge: the rose dashed line around the preview.'}
                </p>
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    checked={!!activePrintSheet.transparent}
                    onChange={e => setActivePrintSheet(p => ({
                      ...p, transparent: e.target.checked, blurBleed: e.target.checked ? false : p.blurBleed,
                      marks: e.target.checked ? false : p.marks, split: e.target.checked ? false : p.split,
                    }))}
                  />
                  <span>
                    <span className="block text-xs font-bold text-slate-700">Transparent background</span>
                    <span className="block text-[10px] text-slate-500">
                      For products printed straight onto the material (bags, shirts, most gifts). The PNG is
                      see-through wherever the customer placed nothing, and the frame picture shows there in every
                      preview, so it needs no hole. Customers get no background colour, and PDF is not offered.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    checked={!!activePrintSheet.blurBleed}
                    onChange={e => setActivePrintSheet(p => ({
                      ...p, blurBleed: e.target.checked, transparent: e.target.checked ? false : p.transparent,
                    }))}
                  />
                  <span>
                    <span className="block text-xs font-bold text-slate-700">Blurred bleed (canvas wrap)</span>
                    <span className="block text-[10px] text-slate-500">
                      For a print that wraps round a bar, like a gallery wrap canvas. The customer&apos;s photo fills the
                      print area only (the front), and its Bleed (the part that goes round the side) is filled with a
                      soft, blurred mirror of the photo&apos;s edge, so nothing sharp goes round the side. Set each print
                      area&apos;s Bleed to how far the canvas wraps on ONE side, not the two sides added together.
                    </span>
                    {activePrintSheet.blurBleed && !frames.some(f => Number(f.bleedMm) > 0) && (
                      <span className="block text-[10px] font-semibold text-amber-700">
                        No print area on this side has a Bleed yet, so there is nothing to blur.
                      </span>
                    )}
                  </span>
                </label>
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    checked={!vectorOutput && !!activePrintSheet.marks}
                    disabled={!!vectorOutput}
                    onChange={e => setActivePrintSheet(p => ({
                      ...p, marks: e.target.checked, transparent: e.target.checked ? false : p.transparent,
                    }))}
                  />
                  <span>
                    <span className="block text-xs font-bold text-slate-700">Production marks (canvas)</span>
                    <span className="block text-[10px] text-slate-500">
                      Adds a half-inch white strip round the print file with fold marks at the edges of the print
                      area, a TOP arrow, and the order number, size and panel. Customers never see it.
                      {vectorOutput ? ' Not drawn on a vector file.' : ''}
                    </span>
                  </span>
                </label>
                {layoutType !== 'product' && (
                  <label className="flex items-start gap-2 pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      checked={split}
                      disabled={!!vectorOutput && !split}
                      onChange={e => setActivePrintSheet(p => ({
                        ...p, split: e.target.checked, transparent: e.target.checked ? false : p.transparent,
                      }))}
                    />
                    <span>
                      <span className="block text-xs font-bold text-slate-700">Split canvas</span>
                      <span className="block text-[10px] text-slate-500">
                        One photo across several panels. Draw one print area for each panel, touching each other, all
                        with the same Bleed. Production gets one print file per panel, and the customer sees the panels
                        pushed apart, as they will hang. Whole canvas or Bleed area above makes no difference here.
                      </span>
                      {split && frames.length < 2 && (
                        <span className="block text-[10px] font-semibold text-amber-700">
                          Add a print area for each panel: a split canvas needs at least two.
                        </span>
                      )}
                    </span>
                  </label>
                )}
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    checked={!!vectorOutput}
                    onChange={e => {
                      setVectorOutput(e.target.checked);
                      if (e.target.checked && !vectorInk) setVectorInk('black');
                    }}
                  />
                  <span>
                    <span className="block text-xs font-bold text-slate-700">Vector file (PDF)</span>
                    <span className="block text-[10px] text-slate-500">
                      The print file is a PDF of outlines in the colours the customer sees. The background colour does not
                      print. Customers start on a blank design and need no photo. Applies to every side.
                    </span>
                  </span>
                </label>
                {vectorOutput && (
                  <fieldset className="pl-6 space-y-1">
                    <legend className="text-xs font-bold text-slate-700">Prints in</legend>
                    <div className="flex gap-4">
                      {([['black', 'Black'], ['colour', 'Colour']] as const).map(([value, name]) => (
                        <label key={value} className="flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                          <input
                            type="radio" name="vector-ink" value={value} checked={vectorInk === value} onChange={() => setVectorInk(value)}
                            className="border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          {name}
                        </label>
                      ))}
                    </div>
                    <span className="block text-[10px] text-slate-500">
                      {vectorInk === 'colour' && 'The number of colours is asked when the layout opens from the dashboard. An embedding site sends it with the order; without it the design prints in one colour. '}
                      {vectorInk === 'black' && 'Everything prints in one colour: black, or where the background is transparent any one colour the customer picks. '}
                      {vectorInk
                        ? 'Logos and icons are redrawn as solid shapes and matched to the colours allowed. A photo becomes line art; a shaded logo too where it cannot be drawn in flat colours.'
                        : 'Not chosen yet: every colour prints as it is, as before. Once you choose, it cannot be unset.'}
                    </span>
                  </fieldset>
                )}
              </div>

            </div>

            {/* Right Column: Live Preview (Fixed Viewport) */}
            <div className="lg:col-span-5 h-[50vh] lg:h-full bg-slate-50 border-t lg:border-t-0 lg:border-l border-slate-200">
              <div className="h-full flex flex-col overflow-hidden">
                <div className="p-3 border-b border-slate-100 bg-white shrink-0 flex items-center justify-between">
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Live Preview (To Scale)</label>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => setZoom(z => Math.max(0.1, z - 0.1))} aria-label="Zoom out" className="p-1 text-slate-400 hover:bg-slate-100 rounded"><ZoomOut className="w-3.5 h-3.5" /></button>
                    <span className="text-[10px] font-bold text-slate-500 w-10 text-center">{Math.round(zoom * 100)}%</span>
                    <button type="button" onClick={() => setZoom(z => Math.min(3, z + 0.1))} aria-label="Zoom in" className="p-1 text-slate-400 hover:bg-slate-100 rounded"><ZoomIn className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => setZoom(1)} aria-label="Reset zoom" className="p-1 text-slate-400 hover:bg-slate-100 rounded"><Maximize2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
                <div className="flex-1 relative flex items-center justify-center overflow-hidden">
                  <div className="absolute inset-0 flex items-center justify-center">
                    <LayoutFabricPreview
                      widthMm={activeWidthMm}
                      heightMm={activeHeightMm}
                      dpi={activeDpi}
                      frames={activeFrames}
                      frameMask={activeFrameMask}
                      printSheet={activePrintSheetJson}
                      guide={importing ? importGuide : null}
                      snapGrid={snapGrid}
                      onFramesChange={setActiveFrames}
                      onFrameSelect={setSelectedFrameId}
                      selectedFrameId={selectedFrameId}
                      zoom={zoom}
                    />
                  </div>
                </div>
                <div className="p-3 border-t border-slate-100 bg-white shrink-0 text-center">
                  <p className="text-[10px] text-slate-500 font-bold uppercase tracking-tight">Areas: {activeFrames.length} &middot; {activeDpi} DPI</p>
                  <div className="flex justify-center gap-4 mt-1.5 font-bold uppercase tracking-[0.05em]">
                    <span className="flex items-center text-[8px] text-emerald-600 gap-1"><div className="w-1.5 h-1.5 rounded-sm border border-emerald-400 border-dashed"></div> Print area</span>
                    <span className="flex items-center text-[8px] text-rose-400 gap-1"><div className="w-1.5 h-1.5 rounded-sm border border-rose-300 border-dotted"></div> Bleed</span>
                    <span className="flex items-center text-[8px] text-rose-600 gap-1"><div className="w-1.5 h-1.5 rounded-sm border-2 border-rose-500 border-dashed"></div> Print file</span>
                  </div>
                </div>
              </div>
            </div>

          </form>
        </div>

        <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/30 flex justify-end gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-[11px] font-bold uppercase tracking-tight text-slate-500 hover:bg-slate-100 hover:text-slate-700 rounded-lg transition-all"
            disabled={isSaving}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="layout-form"
            disabled={isSaving || !layoutName}
            className="px-5 py-1.5 bg-indigo-600 text-white text-[11px] font-bold uppercase tracking-tight rounded-lg hover:bg-indigo-700 shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 active:scale-95"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {isEditMode ? 'Update Layout' : 'Create Layout'}
          </button>
        </div>
      </div>
    </div>
  );
}
