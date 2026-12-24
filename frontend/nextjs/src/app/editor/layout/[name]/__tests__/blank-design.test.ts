import { emptyCard, isUntouchedCard, withoutUntouchedCards } from '../blank-design';
import type { LayoutTemplate } from '../layout-template';
import type { CanvasItem, SurfaceState } from '../types';

const DEF = { key: 'default', label: '', canvas: { width: 100, height: 100 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] } as unknown as SurfaceState['def'];
const RED = { id: 't', displayName: 'Red', decoration: { surfaces: { default: { bgColor: '#ff0000', overlays: [{ id: 'o', type: 'text', text: 'Sale', x: 1, y: 1 }] } } } } as unknown as LayoutTemplate;
const own = [{ id: 'mine', type: 'text', text: 'Hi' }] as unknown as CanvasItem['overlays'];

it('a card with only its template on it is untouched; a photo, text or colour of the customer is work', () => {
  const card = emptyCard(DEF, RED);
  expect(card.bgColor).toBe('#ff0000');
  expect(isUntouchedCard(card, RED, 'default')).toBe(true);
  expect(isUntouchedCard({ ...card, bgColor: '#00ff00' }, RED, 'default')).toBe(false);
  expect(isUntouchedCard({ ...card, overlays: [...card.overlays, ...own] }, RED, 'default')).toBe(false);
  expect(isUntouchedCard({ ...card, frames: [{ ...card.frames[0], fileName: 'lost.jpg' }] }, RED, 'default')).toBe(false);
});

it('starts with the Fit or Cover and blur the page has', () => {
  expect(emptyCard(DEF, null, { fitMode: 'cover', blur: true }).frames[0]).toMatchObject({ fitMode: 'cover', fillStyle: 'blur' });
});

it('leaves untouched cards out of a saved design and keeps the rest', () => {
  const blank = emptyCard(DEF, null);
  const written = { ...blank, overlays: own };
  expect(withoutUntouchedCards({ surfaces: [{ key: 'default', canvases: [blank, written] }, { key: 'back' }] }).surfaces.map(s => s.canvases))
    .toEqual([[written], []]);
});
