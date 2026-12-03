'use client';

import React from 'react';
import { mmToPx } from '@/lib/units';
import { resolveMaskSlots } from '@/lib/mask-slots';
import { printSheetAreaPx } from '@/lib/print-sheet';
import { frameCornerRadiiMm } from '@/lib/frame-corner';

interface LayoutSVGProps {
  layout: any;
  className?: string;
  surfaceKey?: string;
  /** Overrides the frame-picture slot (outside the bleed area). */
  maskUrl?: string;
}

// The rose the ops preview and the live editor use for their bleed guides.
const BLEED_STROKE = '#f43f5e';

export const LayoutSVG = ({ layout, className = "w-full h-full", surfaceKey, maskUrl: maskUrlProp }: LayoutSVGProps) => {
  if (!layout) return null;

  // Handle multi-surface vs single surface layouts
  const activeSurface = surfaceKey && layout.surfaces
    ? layout.surfaces.find((s: any) => s.key === surfaceKey)
    : layout;

  // Book layouts (productType === 'book') carry no root-level canvas/frames —
  // by design (BOOK_LAYOUT_PRD.md D7), each role authors its own canvas under
  // `book.cover` / `book.innerPage` / `book.backCover`. Without this, every
  // book fell through to the generic placeholder default below. The front
  // cover is the representative thumbnail — same as the editor's card grid,
  // which always shows the cover first.
  const bookCover = layout.productType === 'book' ? layout.book?.cover : undefined;

  const canvas = activeSurface?.canvas || layout.canvas || bookCover?.canvas
    || { width: 1200, height: 1800, widthMm: 101.6, heightMm: 152.4 };
  const frames = activeSurface?.frames || layout.frames || bookCover?.frames || [];

  // The block whose masks and print sheet this drawing shows: the surface,
  // the root, or the book's front cover.
  const block = activeSurface?.canvas ? activeSurface : (bookCover ?? layout);
  const slots = resolveMaskSlots(block);
  const frameMaskUrl = maskUrlProp || slots.frameMaskUrl;
  const artworkMaskUrl = slots.artworkMaskUrl;
  // Calendars and books always print whole; only a generic layout has a sheet.
  const sheet = layout.productType === 'calendar' || layout.productType === 'book'
    ? null
    : printSheetAreaPx(block?.printSheet, canvas, frames);

  const viewBox = `0 0 ${canvas.width} ${canvas.height}`;
  const dpi = canvas.dpi || 300;
  // Same scale the print uses for a corner: canvas pixels per canvas millimetre.
  const pxPerMm = canvas.widthMm ? canvas.width / canvas.widthMm : dpi / 25.4;

  return (
    <svg viewBox={viewBox} className={className} xmlns="http://www.w3.org/2000/svg">
      {/* Background */}
      <rect
        x="0" y="0"
        width={canvas.width} height={canvas.height}
        fill="white"
      />

      {/* Render Frames (Print Areas) */}
      {frames.map((frame: any, i: number) => {
        const x = frame.x * canvas.width;
        const y = frame.y * canvas.height;
        const w = frame.width * canvas.width;
        const h = frame.height * canvas.height;
        const bleedMm = Number(frame.bleedMm || 0);
        const bleedPx = mmToPx(bleedMm, dpi);
        // The print rounds the saved box (area plus bleed) with the frame's own corner, held to
        // half the box; the print area inside it takes what is left after the bleed. A corner
        // set on the layout itself was never printed, so none is drawn.
        const corners = frameCornerRadiiMm(
          Number(frame.borderRadiusMm || 0), bleedMm, (w - bleedPx * 2) / pxPerMm, (h - bleedPx * 2) / pxPerMm,
        );
        const outerPx = corners.outer * pxPerMm;
        const innerPx = corners.inner * pxPerMm;

        return (
          <g key={i}>
            {/* Bleed Area (Dashed Line) */}
            {bleedMm > 0 && (
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                fill="none"
                stroke="#6366f1"
                strokeWidth="1"
                strokeDasharray="4 2"
                opacity="0.3"
                rx={outerPx} ry={outerPx}
              />
            )}
            {/* Print Area */}
            <rect
              x={x + bleedPx}
              y={y + bleedPx}
              width={w - bleedPx * 2}
              height={h - bleedPx * 2}
              fill="#e2e8f0"
              stroke="#94a3b8"
              strokeWidth="2"
              rx={innerPx} ry={innerPx}
            />
          </g>
        );
      })}

      {/* Masks: the artwork (inside the bleed area, printed) under the frame
          picture (outside it, preview only) — the customer preview's order. */}
      {artworkMaskUrl && (
        <image
          data-mask="artwork"
          href={artworkMaskUrl}
          x="0"
          y="0"
          width={canvas.width}
          height={canvas.height}
          preserveAspectRatio="none"
          style={{ pointerEvents: 'none' }}
        />
      )}
      {frameMaskUrl && (
        <image
          data-mask="frame"
          href={frameMaskUrl}
          x="0"
          y="0"
          width={canvas.width}
          height={canvas.height}
          preserveAspectRatio="none"
          style={{ pointerEvents: 'none' }}
        />
      )}

      {/* The print sheet: what the print file is when the layout prints its
          bleed area rather than the whole canvas. */}
      {sheet && (
        <g data-print-sheet="bleed" style={{ pointerEvents: 'none' }}>
          <rect
            x={sheet.x} y={sheet.y}
            width={sheet.width} height={sheet.height}
            fill="none" stroke={BLEED_STROKE} strokeWidth="3" strokeDasharray="12 8" opacity="0.9"
          />
        </g>
      )}
    </svg>
  );
};
