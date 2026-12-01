import React, { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MaskSlotRow } from '../MaskSlotRow';

const HEART = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 266.4 266.4"><path d="M0 0h10v10z"/></svg>';

function renderRow(canvas?: { widthMm: number; heightMm: number; unit: 'mm' | 'in' }) {
  const file = new File([HEART], 'Circle .svg', { type: 'image/svg+xml' });
  return render(
    <MaskSlotRow
      title="Frame picture"
      hint="hint"
      slot={{ url: null, file }}
      inputRef={createRef<HTMLInputElement>()}
      canvas={canvas}
      onPick={() => {}}
      onRemove={() => {}}
    />,
  );
}

/** happy-dom loads no pictures, so give the thumbnail its pixel size and fire its load. */
async function loadThumbnail(w: number, h: number) {
  const img = await screen.findByAltText('Frame picture mask');
  Object.defineProperty(img, 'naturalWidth', { value: w });
  Object.defineProperty(img, 'naturalHeight', { value: h });
  fireEvent.load(img);
}

describe('MaskSlotRow shape warning', () => {
  it('warns when a square picture is on a 4 x 6 in canvas', async () => {
    renderRow({ widthMm: 101.6, heightMm: 152.4, unit: 'in' });
    await loadThumbnail(266, 266);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      'This picture is square but the canvas is 4 × 6 in, so customers will see it stretched.',
    ));
  });

  it('says nothing when the picture is the canvas shape', async () => {
    renderRow({ widthMm: 95, heightMm: 95, unit: 'in' });
    await loadThumbnail(266, 266);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says nothing without a canvas', async () => {
    renderRow();
    await loadThumbnail(266, 266);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
