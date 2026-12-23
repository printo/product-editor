'use client';

import React, { useId } from 'react';
import { AlertTriangle, Minus, Plus, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { ColorPicker } from '@/components/ColorPicker';
import { Dropdown } from '@/components/ui/Dropdown';
import { MAX_LETTER_SPACING, MAX_RING_CHARS, MIN_LETTER_SPACING, positionOf, type RingPatch, type RingPosition, type RingShape } from '@/lib/arc-text-edit';
import { belowMinimum } from '@/lib/arc-text-fit';
import { fontOptionLabel, overlayFontFamily } from '@/lib/overlay-fonts';
import type { ArcTextOverlay } from './types';

const label = 'text-[11px] font-medium text-slate-500 uppercase';
const choiceButton = 'flex-1 h-11 flex items-center justify-center rounded-lg border text-[11px] font-medium shadow-sm transition-all motion-safe:active:scale-[0.98]';

const SHAPES: Array<{ value: RingShape; label: string }> = [
  { value: 'arc', label: 'Arc' },
  { value: 'full', label: 'Full circle' },
];
const POSITIONS: Array<{ value: RingPosition; label: string }> = [
  { value: 'outside', label: 'Outside' },
  { value: 'middle', label: 'Middle' },
  { value: 'inside', label: 'Inside' },
];

/** One choice out of a few, as a row of buttons. */
function Choice<T extends string>({ name, value, options, onChange }: {
  name: string; value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={name} className="flex gap-2">
      {options.map(o => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(o.value)}
            className={clsx(choiceButton, on ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-200 hover:text-indigo-600')}>
            {o.label}
          </button>
        );
      })}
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
  onPosition: (position: RingPosition) => void;
  onShape: (shape: RingShape) => void;
  onDelete: () => void;
  fonts: string[];
  fontLanguages?: Record<string, string[]>;
  loadGoogleFont: (name: string) => void;
}

/** The settings of a selected ring (D6, R21): the same fields as a text, then the Curve section. */
export function CurvePanel({ overlay, minPx, refused, busy = false, onEdit, onPosition, onShape, onDelete, fonts, fontLanguages, loadGoogleFont }: CurvePanelProps) {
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
        <div className="space-y-2">
          <span className={label}>Shape</span>
          <Choice name="Shape" value={overlay.shape ?? 'arc'} options={SHAPES} onChange={onShape} />
        </div>
        <div className="space-y-2">
          <span className={label}>Position</span>
          <Choice name="Position" value={positionOf(overlay)} options={POSITIONS} onChange={onPosition} />
          <p className="text-[11px] text-slate-500">Inside turns the letters to face the centre, so text at the bottom reads upright.</p>
        </div>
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

