import {
  editRing, newRing, positionOf, positionPatch, ringFootprint, sideHasRoom, LATIN_ONLY, MAX_RING_CHARS, MAX_RING_LETTERS_PER_SIDE, NO_MORE_LETTERS, SIDE_FULL, type EditEnv,
} from '../arc-text-edit';
import type { ArcTextOverlay } from '@/app/editor/layout/[name]/types';

// 10 px per letter at a size of 1 px: a 12-letter text is 120 px long per px of size.
const env: EditEnv = {
  canvas: { width: 1000, height: 1000, widthMm: 84.67 },        // 300 DPI: 9 pt = 37.5 px
  minPx: 37.5,
  unitLength: o => [...o.text.trim()].length * 0.55 * (1 + o.letterSpacing),
};

const ring = (over: Partial<ArcTextOverlay> = {}): ArcTextOverlay => ({
  id: 'r', text: 'HELLO', x: 50, y: 50, radius: 30, centerAngle: 0, reading: 'cw', letterSpacing: 0,
  fontSize: 60, chosenFontSize: 60, fontFamily: 'Inter', color: '#000000', ...over,
});

describe('editing a ring', () => {
  it('keeps the chosen size while the text fits', () => {
    const r = editRing(ring(), { text: 'HI' }, env);
    expect(r.accepted).toBe(true);
    expect(r.overlay).toMatchObject({ text: 'HI', fontSize: 60, chosenFontSize: 60 });
  });

  it('shrinks a long text to a whole size that fits, and grows back when letters are deleted (D14)', () => {
    const long = editRing(ring(), { text: 'A'.repeat(70) }, env);          // 70 x 0.55 = 38.5 per px; circle 1885 px: 48 fits
    expect(long.accepted).toBe(true);
    expect(long.overlay.fontSize).toBeLessThan(60);
    expect(Number.isInteger(long.overlay.fontSize)).toBe(true);
    expect(long.overlay.fontSize * 38.5).toBeLessThan(2 * Math.PI * 300);
    expect(long.overlay.chosenFontSize).toBe(60);                          // the choice is remembered
    const back = editRing(long.overlay, { text: 'HELLO' }, env);
    expect(back.overlay.fontSize).toBe(60);                                // and grows back, no further
  });

  it('takes no more letters once the text would be under 9 pt', () => {
    const tight = ring({ radius: 10, text: 'A'.repeat(25), fontSize: 38, chosenFontSize: 38 });
    const r = editRing(tight, { text: 'A'.repeat(40) }, env);
    expect(r.accepted).toBe(false);
    expect(r.reason).toBe(NO_MORE_LETTERS);
    expect(r.overlay).toBe(tight);                                          // unchanged
  });

  it('stops the radius slider where the text still fits at the floor size', () => {
    const r = editRing(ring({ text: 'A'.repeat(30) }), { radius: 2 }, env);
    expect(r.accepted).toBe(true);
    expect(r.overlay.radius).toBeGreaterThan(2);
    expect(r.overlay.fontSize).toBeGreaterThanOrEqual(38);
  });

  it('never saves a radius under its letter size (the print refuses that)', () => {
    const r = editRing(ring({ text: 'HI' }), { radius: 1 }, env);
    expect((r.overlay.radius / 100) * env.canvas.width).toBeGreaterThanOrEqual(r.overlay.fontSize);
  });

  it('holds the limits: one line, at most 100 letters, spacing in range', () => {
    const text = editRing(ring({ radius: 300, fontSize: 40, chosenFontSize: 40 }), { text: `a\nb${'c'.repeat(200)}` }, env).overlay.text;
    expect(text.includes('\n')).toBe(false);
    expect(text.length).toBeLessThanOrEqual(MAX_RING_CHARS);
    expect(editRing(ring({ text: 'HI' }), { letterSpacing: 99 }, env).overlay.letterSpacing).toBe(2);
    expect(editRing(ring({ text: 'HI' }), { letterSpacing: -5 }, env).overlay.letterSpacing).toBe(-0.1);
  });

  it('keeps a letter to half the sheet\'s long side, as the print does', () => {
    const r = editRing(ring({ text: 'A', radius: 300 }), { chosenFontSize: 5000 }, env);
    expect(r.overlay.chosenFontSize).toBe(500);
  });

  it('leaves out letters the print refuses in a ring (Latin only), and says so', () => {
    const r = editRing(ring(), { text: 'ACME \u0928\u092E\u0938\u094D\u0924\u0947 \u4E2D\u6587 STAMP \u00E9 \u00A9 2026' }, env);
    expect(r.accepted).toBe(true);
    expect(r.overlay.text).toBe('ACME   STAMP \u00E9 \u00A9 2026');     // accents, symbols and digits stay
    expect(r.notice).toBe(LATIN_ONLY);
    expect(editRing(ring(), { text: 'plain' }, env).notice).toBeUndefined();
  });

  it('also leaves out the marks Unicode files as Common but the print counts as a shaped script', () => {
    // The danda, an Arabic comma and the Thai baht sign: refused by the print in a font that has them.
    const r = editRing(ring(), { text: 'A\u0964B\u060CC\u0E3FD' }, env);
    expect(r.overlay.text).toBe('ABCD');
    expect(r.notice).toBe(LATIN_ONLY);
  });

  it('holds the per-side cap: all rings of a side together, as the print counts them', () => {
    const full = { ...env, lettersElsewhere: MAX_RING_LETTERS_PER_SIDE - 3 };
    expect(editRing(ring({ text: 'ABC' }), { text: 'ABC' }, full).accepted).toBe(true);
    const over = editRing(ring({ text: 'ABC' }), { text: 'ABCD' }, full);
    expect(over).toMatchObject({ accepted: false, reason: SIDE_FULL });
    expect(sideHasRoom(MAX_RING_LETTERS_PER_SIDE - 11)).toBe(true);     // room for a default "CURVED TEXT"
    expect(sideHasRoom(MAX_RING_LETTERS_PER_SIDE - 10)).toBe(false);
  });

  it('wraps an angle round into -179..180 and keeps the centre within what the print takes', () => {
    expect(editRing(ring(), { centerAngle: 270 }, env).overlay.centerAngle).toBe(-90);
    expect(editRing(ring(), { centerAngle: -180 }, env).overlay.centerAngle).toBe(180);
    expect(editRing(ring(), { centerAngle: 4000 }, env).overlay.centerAngle).toBeGreaterThan(-180);
    expect(editRing(ring(), { x: 5000, y: -5000 }, env).overlay).toMatchObject({ x: 1000, y: -1000 });
  });

  it('never goes under a 1 px letter, even on a tiny sheet', () => {
    const tiny = { ...env, canvas: { width: 1, height: 1 } };
    expect(editRing(ring({ text: 'A' }), { chosenFontSize: 0 }, tiny).overlay.chosenFontSize).toBeGreaterThanOrEqual(1);
  });

  it('lets the customer choose a size under 9 pt', () => {
    expect(editRing(ring(), { chosenFontSize: 30 }, env).overlay).toMatchObject({ fontSize: 30, chosenFontSize: 30 });
  });
});

describe('a new ring', () => {
  it('starts along the top, centred and inside the sheet', () => {
    const r = newRing('Inter', 1, env);
    expect(r).toMatchObject({ x: 50, y: 50, reading: 'cw', centerAngle: 0 });
    expect((r.radius / 100) * 1000 + 0.73 * r.fontSize).toBeLessThan(500);
  });
  it('its footprint is measured on the same circle', () => {
    const r = newRing('Inter', 1, env);
    const f = ringFootprint(r, env);
    expect(f.radiusPx).toBeCloseTo((r.radius / 100) * 1000, 6);
    expect(f.length).toBeCloseTo(env.unitLength(r) * r.fontSize, 6);
  });
});

describe('Position and Shape', () => {
  // The browser's real model: the letters' widths plus one gap between each pair (lib/arc-text.ts ringLength).
  const env: EditEnv = {
    canvas: { width: 1000, height: 1000, widthMm: 84.67 }, minPx: 37.5,
    unitLength: o => { const n = [...o.text.trim()].length; return n * 0.55 + Math.max(0, n - 1) * o.letterSpacing; },
  };
  const base = () => newRing('Inter', 1, env);
  it('reads a ring from its direction when it carries no position', () => {
    expect(positionOf({ reading: 'cw' })).toBe('outside');
    expect(positionOf({ reading: 'ccw' })).toBe('inside');
    expect(positionOf({ reading: 'cw', position: 'middle' })).toBe('middle');
  });
  it('Inside faces the centre and moves to the bottom; the line stays where it was', () => {
    const r = base();
    const patch = positionPatch('inside', r, env.canvas);
    expect(patch).toMatchObject({ reading: 'ccw', centerAngle: 180, position: 'inside', radius: r.radius });
  });
  it('Middle moves the letters in by half their height, and Outside puts them back', () => {
    const r = base();
    const middle = positionPatch('middle', r, env.canvas);
    expect(middle.reading).toBe('cw');
    expect(middle.centerAngle).toBeUndefined();
    expect((r.radius - middle.radius!) / 100 * env.canvas.width).toBeCloseTo(0.73 * r.fontSize / 2, 0);
    const back = positionPatch('outside', { ...r, ...middle } as typeof r, env.canvas);
    expect(back.radius).toBeCloseTo(r.radius, 1);
  });
  it('Inside then Outside returns to the top', () => {
    const r = base();
    const inside = { ...r, ...positionPatch('inside', r, env.canvas) } as typeof r;
    expect(positionPatch('outside', inside, env.canvas)).toMatchObject({ reading: 'cw', centerAngle: 0 });
  });
  it('Full circle spreads the letters to fill the circle without passing it', () => {
    const r = editRing(base(), { shape: 'full' }, env).overlay;
    const length = env.unitLength(r) * r.fontSize;
    const circle = 2 * Math.PI * (r.radius / 100) * env.canvas.width;
    expect(r.letterSpacing).toBeGreaterThan(0);
    expect(length).toBeLessThanOrEqual(circle * 0.999);
    expect(length + r.letterSpacing * r.fontSize).toBeGreaterThan(circle * 0.97);
  });
  it('keeps the circle filled when the text changes, and lets the spacing slider take over', () => {
    const full = editRing(base(), { shape: 'full' }, env).overlay;
    const longer = editRing(full, { text: 'A LONGER LINE' }, env).overlay;
    expect(longer.shape).toBe('full');
    expect(env.unitLength(longer) * longer.fontSize).toBeLessThanOrEqual(2 * Math.PI * (longer.radius / 100) * env.canvas.width * 0.999);
    expect(editRing(full, { letterSpacing: 0.1 }, env).overlay).toMatchObject({ shape: 'arc', letterSpacing: 0.1 });
  });
});
