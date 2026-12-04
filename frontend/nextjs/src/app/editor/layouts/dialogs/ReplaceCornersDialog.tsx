'use client';

import React from 'react';
import { AlertTriangle } from 'lucide-react';

/** Asks before one corner typed on the canvas replaces print areas that each have their own. */
export function ReplaceCornersDialog({ current, next, unit, onCancel, onConfirm }: {
  current: string;
  next: string;
  unit: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[2001] flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-label="Replace print area corners">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative bg-white rounded-xl shadow-xl ring-1 ring-slate-900/5 w-full max-w-sm p-6">
        <div className="flex flex-col items-center text-center">
          <div className="w-12 h-12 bg-amber-50 text-amber-500 rounded-full flex items-center justify-center mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-bold text-slate-900 mb-1">Replace the corners?</h3>
          <p className="text-sm text-slate-500 mb-6 leading-relaxed">
            Your print areas have different corners ({current} {unit}). Typing here gives every print area the same corner, starting with {next} {unit}.
            To get the old ones back, close the editor without saving.
          </p>
          <div className="flex w-full gap-2">
            <button
              type="button"
              autoFocus
              onClick={onCancel}
              className="flex-1 px-4 py-2 text-sm bg-slate-100 text-slate-600 font-bold rounded-lg hover:bg-slate-200 transition-all active:scale-95"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="flex-1 px-4 py-2 text-sm bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700 shadow-lg shadow-indigo-200 transition-all active:scale-95"
            >
              Replace
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
