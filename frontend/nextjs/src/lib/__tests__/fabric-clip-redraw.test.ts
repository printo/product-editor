import { Rect, type FabricObject } from 'fabric';
import { updateRelativeClipPath } from '../fabric-utils';

/**
 * A frame photo carries a clipPath in the photo's own coordinates, so Fabric
 * draws it from a cached bitmap and redraws that bitmap only when the photo is
 * marked dirty or the bitmap's size changes. Moving the photo re-anchors the
 * clip (its left/top), which Fabric does not count as a change to the photo:
 * the old cut-out was then drawn at the new place until something else forced
 * a redraw. updateRelativeClipPath has to say so itself.
 */

// The print area the photo shows through, in canvas px.
const WINDOW = { x: 100, y: 200, w: 300, h: 400 };

/** Stands in for the photo: the helper only needs a FabricObject with a clip. */
function photoInWindow(): FabricObject {
  const photo = new Rect({
    left: 250, top: 400, width: 900, height: 1200,
    originX: 'center', originY: 'center',
    clipPath: new Rect({ left: 0, top: 0, width: WINDOW.w, height: WINDOW.h, originX: 'center', originY: 'center' }),
  });
  place(photo);
  drawn(photo);
  return photo;
}

function place(photo: FabricObject) {
  updateRelativeClipPath(photo, WINDOW.x, WINDOW.y, WINDOW.w, WINDOW.h);
}

/** What Fabric does once it has drawn an object into its cache. */
function drawn(photo: FabricObject) {
  photo.dirty = false;
  if (photo.clipPath) photo.clipPath.dirty = false;
}

describe('updateRelativeClipPath asks for the photo to be redrawn', () => {
  it('when the photo is moved, which changes only where the clip sits', () => {
    const photo = photoInWindow();
    const clip = photo.clipPath!;
    const before = { width: clip.width, height: clip.height, angle: clip.angle };

    photo.set({ left: 190, top: 430 });
    place(photo);

    // The clip stays over the print area: its centre, measured from the photo's.
    expect(clip.left).toBe(WINDOW.x + WINDOW.w / 2 - 190);
    expect(clip.top).toBe(WINDOW.y + WINDOW.h / 2 - 430);
    // Nothing Fabric watches changed, so only our own mark gets it redrawn.
    expect({ width: clip.width, height: clip.height, angle: clip.angle }).toEqual(before);
    expect(photo.dirty).toBe(true);
  });

  it('when the photo is turned', () => {
    const photo = photoInWindow();
    photo.set({ angle: 30 });
    place(photo);
    expect(photo.clipPath!.angle).toBe(-30);
    expect(photo.dirty).toBe(true);
  });

  it('when the photo is made bigger or smaller', () => {
    const photo = photoInWindow();
    photo.set({ scaleX: 1.5, scaleY: 1.5 });
    place(photo);
    expect(photo.clipPath!.width).toBe(WINDOW.w / 1.5);
    expect(photo.dirty).toBe(true);
  });

  it('but not when nothing about the clip changed', () => {
    const photo = photoInWindow();
    place(photo);
    expect(photo.dirty).toBe(false);
  });

  it('and does nothing to an object without a clip', () => {
    const plain = new Rect({ left: 10, top: 10, width: 50, height: 50 });
    plain.dirty = false;
    updateRelativeClipPath(plain, WINDOW.x, WINDOW.y, WINDOW.w, WINDOW.h);
    expect(plain.dirty).toBe(false);
  });
});
