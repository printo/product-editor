'use client';

import React, { useId, useState } from 'react';
import { AlertTriangle, Minus, Plus, MoveHorizontal, Radius, RotateCw, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { ColorPicker } from '@/components/ColorPicker';
import { Dropdown } from '@/components/ui/Dropdown';
import { MAX_LETTER_SPACING, MAX_RING_CHARS, MIN_LETTER_SPACING, positionOf, type RingPatch, type RingPosition, type RingShape } from '@/lib/arc-text-edit';
import { belowMinimum } from '@/lib/arc-text-fit';
import { fontOptionLabel, overlayFontFamily } from '@/lib/overlay-fonts';
import { ArcIcon, FullCircleIcon, PositionIcon } from './CurveIcons';
import type { ArcTextOverlay } from './types';

const label = 'text-[11px] font-medium text-slate-500 uppercase';
const choiceButton = 'flex-1 h-10 flex items-center justify-center rounded-lg border shadow-sm transition-all motion-safe:active:scale-[0.98]';

const SHAPES: Array<{ value: RingShape; label: string; icon: React.ReactNode }> = [
  { value: 'arc', label: 'Arc', icon: <ArcIcon /> },
  { value: 'full', label: 'Full circle', icon: <FullCircleIcon /> },
];
const POSITIONS: Array<{ value: RingPosition; label: string; hint: string; icon: React.ReactNode }> = [
  { value: 'outside', label: 'Outside', hint: 'Outside the circle line, letters facing out', icon: <PositionIcon where="outside" /> },
  { value: 'middle', label: 'Middle', hint: 'The circle line through the middle of the letters', icon: <PositionIcon where="middle" /> },
  { value: 'inside', label: 'Inside', hint: 'Inside the circle line, letters facing the centre (upright at the bottom)', icon: <PositionIcon where="inside" /> },
];

/** One choice out of a few, as a row of icon buttons (the name is the button's label and its tooltip). */
function IconChoice<T extends string>({ name, value, options, onChange }: {
  name: string; value: T; options: Array<{ value: T; label: string; hint?: string; icon: React.ReactNode }>; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={name} className="flex gap-1.5">
      {options.map(o => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" aria-pressed={on} aria-label={o.label} title={o.hint ?? o.label} onClick={() => onChange(o.value)}
            className={clsx(choiceButton, on ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:text-indigo-600')}>
            {o.icon}
          </button>
        );
      })}
    </div>
  );
}

/** A small number field with an icon and a unit, as a design tool shows one. (Not `components/ui/NumberField`: that one
 *  stacks a label over the box and turns an empty box into 0, which would set the radius to 0.) While it is being typed in, what
 *  was typed is shown even if the ring refuses it for the moment (a radius of 3 on the way to 36). */
function NumberChip({ name, icon, value, unit, min, max, step, onChange }: {
  name: string; icon: React.ReactNode; value: number; unit: string; min: number; max: number; step: number; onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label title={name} className="flex items-center gap-1.5 h-10 px-2 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-500 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/10">
      <span className="shrink-0" aria-hidden="true">{icon}</span>
      <input type="number" aria-label={name} min={min} max={max} step={step} value={draft ?? String(value)}
        onChange={e => { setDraft(e.target.value); const v = Number(e.target.value); if (e.target.value !== '' && Number.isFinite(v)) onChange(v); }}
        onBlur={() => setDraft(null)}
        onWheel={e => e.currentTarget.blur()}
        className="flex-1 min-w-0 w-full text-base md:text-[11px] font-mono font-medium text-slate-700 bg-transparent border-none outline-none p-0 text-center" />
      <span className="shrink-0 text-[11px] text-slate-400" aria-hidden="true">{unit}</span>
    </label>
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
  /** Only black prints, so there is no colour to choose. */
  blackOnly?: boolean;
}

/** The settings of a selected ring (D6, R21): the same fields as a text, then the Curve section. */
export function CurvePanel({ overlay, minPx, refused, busy = false, onEdit, onPosition, onShape, onDelete, fonts, fontLanguages, loadGoogleFont, blackOnly = false }: CurvePanelProps) {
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
        {!(blackOnly && (overlay.color || '#000000') === '#000000') && <div className="space-y-2">
          <span className={label}>Colour</span>
          <div className="bg-white border border-slate-200 rounded-lg h-11 flex items-center justify-center shadow-sm">
            <ColorPicker value={overlay.color || '#000000'} showHex={false} ariaLabel="Text colour" onChange={color => onEdit({ color })} />
          </div>
        </div>}
      </div>
      {shrunk && <p className="text-[11px] text-slate-500">Letters were made smaller ({overlay.fontSize}) to fit the circle. They grow back, up to {chosen}, when you use fewer letters or a bigger ring.</p>}
      {small && (
        <p role="status" className="flex items-start gap-1.5 text-[11px] text-amber-700">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          These letters are under 9 pt and may not print clearly on a stamp.
        </p>
      )}

      <div className="pt-3 border-t border-slate-100 space-y-3">
        <div className="grid grid-cols-[2fr_3fr] gap-3">
          <div className="space-y-1.5">
            <span className={label}>Shape</span>
            <IconChoice name="Shape" value={overlay.shape ?? 'arc'} options={SHAPES} onChange={onShape} />
          </div>
          <div className="space-y-1.5">
            <span className={label}>Position</span>
            <IconChoice name="Position" value={positionOf(overlay)} options={POSITIONS} onChange={onPosition} />
          </div>
        </div>
        <p className="text-[11px] text-slate-500">Inside faces the letters to the centre, so text at the bottom reads upright.</p>
        <div className="grid grid-cols-3 gap-2">
          <NumberChip name="Radius" icon={<Radius className="w-4 h-4" />} value={overlay.radius} unit="%" min={1} max={300} step={0.5}
            onChange={radius => onEdit({ radius })} />
          <NumberChip name="Letter spacing" icon={<MoveHorizontal className="w-4 h-4" />} value={Math.round(overlay.letterSpacing * 100)} unit="%"
            min={MIN_LETTER_SPACING * 100} max={MAX_LETTER_SPACING * 100} step={1}
            onChange={percent => onEdit({ letterSpacing: percent / 100 })} />
          <NumberChip name="Position on ring" icon={<RotateCw className="w-4 h-4" />} value={shownAngle} unit="°" min={-180} max={180} step={1}
            onChange={centerAngle => onEdit({ centerAngle })} />
        </div>
      </div>
    </fieldset>
  );
}

