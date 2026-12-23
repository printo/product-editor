import React from 'react';
import type { RingPosition } from '@/lib/arc-text-edit';

const CENTRE_X = 12;
const CENTRE_Y = 17;
const HALF_SPAN = 55; // degrees either side of the top
const LINE_RADIUS = 8;
const BAND_WIDTH = 3;

/** An arc round the icon's centre, `HALF_SPAN` degrees either side of the top. */
function arc(radius: number): string {
  const a = (HALF_SPAN * Math.PI) / 180;
  const dx = radius * Math.sin(a);
  const dy = radius * Math.cos(a);
  return `M ${CENTRE_X - dx} ${CENTRE_Y - dy} A ${radius} ${radius} 0 0 1 ${CENTRE_X + dx} ${CENTRE_Y - dy}`;
}

const base = { fill: 'none', 'aria-hidden': true, focusable: false } as const;
const squareProps = { ...base, viewBox: '0 0 24 24', width: 20, height: 20 } as const;
/** The arcs only fill the top of the icon's box, so their box is cut to them and drawn larger. */
const arcProps = { ...base, viewBox: '1 3 22 12', width: 30, height: 16 } as const;

/** Letters along part of the circle. */
export function ArcIcon() {
  return <svg {...arcProps}><path d={arc(9)} stroke="currentColor" strokeWidth={BAND_WIDTH} strokeLinecap="butt" /></svg>;
}

/** Letters all the way round. */
export function FullCircleIcon() {
  return <svg {...squareProps}><circle cx={12} cy={12} r={8.5} stroke="currentColor" strokeWidth={BAND_WIDTH} strokeDasharray="4.2 2.4" /></svg>;
}

/** The letters' band against the circle line (the thin dashed arc): outside it, through it, or inside it. */
export function PositionIcon({ where }: { where: RingPosition }) {
  const bandRadius = where === 'outside' ? LINE_RADIUS + BAND_WIDTH * 0.6 : where === 'inside' ? LINE_RADIUS - BAND_WIDTH * 0.6 : LINE_RADIUS;
  return (
    <svg {...arcProps}>
      <path d={arc(LINE_RADIUS)} stroke="currentColor" strokeWidth={1} strokeDasharray="2 2" opacity={0.6} />
      <path d={arc(bandRadius)} stroke="currentColor" strokeWidth={BAND_WIDTH} strokeLinecap="butt" opacity={0.85} />
    </svg>
  );
}
