'use client';

import React, { useId } from 'react';
import { AlertTriangle, Minus, Plus, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { ColorPicker } from '@/components/ColorPicker';
import { Dropdown } from '@/components/ui/Dropdown';
import { MAX_LETTER_SPACING, MAX_RING_CHARS, MIN_LETTER_SPACING, type RingPatch } from '@/lib/arc-text-edit';
import { belowMinimum, type CurvePreset } from '@/lib/arc-text-fit';
import { fontOptionLabel, overlayFontFamily } from '@/lib/overlay-fonts';
import type { ArcTextOverlay } from './types';

const PRESETS: Array<{ key: CurvePreset; label: string }> = [
  { key: 'top', label: 'Top arc' },
  { key: 'bottom', label: 'Bottom arc' },
  { key: 'full', label: 'Full ring' },
];

const label = 'text-[11px] font-medium text-slate-500 uppercase';
const presetButton = 'flex-1 h-11 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-[11px] font-medium text-slate-700 shadow-sm hover:border-indigo-200 hover:text-indigo-600 transition-all motion-safe:active:scale-[0.98]';

/** The three presets, as the Curve section's way to start a ring. */
export function CurvePresets({ onPick, busy = false, refused = null }: { onPick: (preset: CurvePreset) => void; busy?: boolean; refused?: string | null }) {
  return (
    <div className="space-y-2">
      <div className={label}>Curve</div>
      <div className="flex gap-2">
        {PRESETS.map(p => (
          <button key={p.key} type="button" disabled={busy} onClick={() => onPick(p.key)} className={clsx(presetButton, busy && 'opacity-60')}>{p.label}</button>
        ))}
      </div>
      {refused && <p role="status" className="text-[11px] text-amber-700">{refused}</p>}
    </div>
  );
}

function SliderRow({ id, name, value, min, max, step, shown, onChange }: {
  id: string; name: string; value: number; min: number; max: number; step: number; shown: string; onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className={label}>{name}</label>
        <span className="text-[11px] font-mono font-medium text-slate-600">{shown}</span>
      </div>
      <div className="relative h-6 flex items-center">
        <div className="absolute inset-x-0 bg-slate-100 rounded-full h-1 my-auto" />
        <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={shown}
          onChange={e => onChange(Number(e.target.value))}
          className="w-full relative z-10 appearance-none bg-transparent cursor-pointer accent-indigo-500" />
      </div>
    </div>
  );
}

interface CurvePanelProps {
  overlay: ArcTextOverlay;
  /** 9 pt in print pixels for this layout. */
  minPx: number;
  /** What the last change was refused for, if it was. */
  refused: string | null;
  /** A font is loading: the controls wait. */
  busy?: boolean;
  onEdit: (patch: RingPatch) => void;
  onPreset: (preset: CurvePreset) => void;
  onDelete: () => void;
  fonts: string[];
  fontLanguages?: Record<string, string[]>;
  loadGoogleFont: (name: string) => void;
}

/** The settings of a selected ring (D6, R21): the same fields as a text, then the Curve section. */
export function CurvePanel({ overlay, minPx, refused, busy = false, onEdit, onPreset, onDelete, fonts, fontLanguages, loadGoogleFont }: CurvePanelProps) {
  const id = useId();
  const chosen = overlay.chosenFontSize ?? overlay.fontSize;
  const shrunk = overlay.fontSize < chosen;
  const small = belowMinimum(overlay.fontSize, minPx);
  const wrapped = ((overlay.centerAngle % 360) + 360) % 360;
  const shownAngle = wrapped > 180 ? wrapped - 360 : wrapped;        // -179..180, where the slider sits
  return (
    <fieldset disabled={busy} className="space-y-4 min-w-0 border-0 p-0 m-0" data-testid="curve-panel">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-slate-700 uppercase">Curved text</span>
        <button type="button" onClick={onDelete} title="Delete" aria-label="Delete curved text"
          className="w-9 h-9 flex items-center justify-center bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white rounded-lg transition-all motion-safe:active:scale-90">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-2">
        <label htmlFor={`${id}-text`} className={label}>Content</label>
        <input id={`${id}-text`} type="text" value={overlay.text} maxLength={MAX_RING_CHARS}
          onChange={e => onEdit({ text: e.target.value })}
          className="w-full h-11 px-4 bg-white border border-slate-200 rounded-lg text-base md:text-[11px] font-medium text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 shadow-sm" />
        {refused && <p role="status" className="text-[11px] text-amber-700">{refused}</p>}
      </div>

      <div className="space-y-2">
        <span id={`${id}-font`} className={label}>Font</span>
        <Dropdown
          labelledBy={`${id}-font`}
          value={overlayFontFamily(overlay.fontFamily)}
          onChange={f => { loadGoogleFont(f); onEdit({ fontFamily: f }); }}
          options={fonts.map(f => ({ value: f, label: fontOptionLabel(f, fontLanguages), labelStyle: { fontFamily: f } }))}
          panelClassName="w-full"
          triggerClassName="w-full h-11 bg-white border border-slate-200 rounded-lg text-[11px] font-medium text-slate-700 px-4 focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none hover:bg-slate-50 transition-all shadow-sm"
          optionClassName="text-[11px] font-medium"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor={`${id}-size`} className={label}>Size</label>
          <div className="flex items-center bg-white border border-slate-200 rounded-lg h-11 px-2 shadow-sm">
            <button type="button" aria-label="Smaller letters" onClick={() => onEdit({ chosenFontSize: Math.max(1, chosen - 2) })}
              className="p-2 md:p-1.5 text-slate-500 hover:text-indigo-600 rounded-lg"><Minus className="w-3.5 h-3.5" /></button>
            <input id={`${id}-size`} type="number" min={1} max={2000} value={chosen}
              onChange={e => { const v = Number(e.target.value); if (v >= 1) onEdit({ chosenFontSize: v }); }}
              className="flex-1 min-w-0 text-center text-base md:text-[11px] font-mono font-medium text-slate-700 bg-transparent border-none outline-none p-0" />
            <button type="button" aria-label="Larger letters" onClick={() => onEdit({ chosenFontSize: Math.min(2000, chosen + 2) })}
              className="p-2 md:p-1.5 text-slate-500 hover:text-indigo-600 rounded-lg"><Plus className="w-3.5 h-3.5" /></button>
          </div>
        </div>
        <div className="space-y-2">
          <span className={label}>Colour</span>
          <div className="bg-white border border-slate-200 rounded-lg h-11 flex items-center justify-center shadow-sm">
            <ColorPicker value={overlay.color || '#000000'} showHex={false} ariaLabel="Text colour" onChange={color => onEdit({ color })} />
          </div>
        </div>
      </div>
      {shrunk && <p className="text-[11px] text-slate-500">Letters were made smaller ({overlay.fontSize}) to fit the circle. They grow back, up to {chosen}, when you use fewer letters or a bigger ring.</p>}
      {small && (
        <p role="status" className="flex items-start gap-1.5 text-[11px] text-amber-700">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          These letters are under 9 pt and may not print clearly on a stamp.
        </p>
      )}

      <div className="pt-3 border-t border-slate-100 space-y-4">
        <CurvePresets onPick={onPreset} />
        <SliderRow id={`${id}-radius`} name="Radius" min={5} max={150} step={0.5} value={Math.min(150, Math.max(5, overlay.radius))}
          shown={`${overlay.radius}%`} onChange={radius => onEdit({ radius })} />
        <SliderRow id={`${id}-spacing`} name="Letter spacing" min={MIN_LETTER_SPACING} max={1} step={0.01} value={overlay.letterSpacing}
          shown={`${Math.round(overlay.letterSpacing * 100)}%`} onChange={letterSpacing => onEdit({ letterSpacing: Math.min(MAX_LETTER_SPACING, letterSpacing) })} />
        <SliderRow id={`${id}-angle`} name="Position on ring" min={-180} max={180} step={1} value={shownAngle}
          shown={`${shownAngle}°`} onChange={centerAngle => onEdit({ centerAngle })} />
      </div>
    </fieldset>
  );
}

