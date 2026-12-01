import { readFileSync } from 'fs';
import path from 'path';
import { maskShapeWarning, maskStretch, shapeLabel } from '../mask-shape';

describe('maskShapeWarning', () => {
  it('warns about a square picture on a 4 x 6 in canvas', () => {
    expect(maskShapeWarning(266, 266, 101.6, 152.4, 'in')).toBe(
      'This picture is square but the canvas is 4 × 6 in, so customers will see it stretched. '
      + 'Upload a picture the same shape as the canvas, or change the canvas size.',
    );
  });

  it('gives the canvas in the unit the editor shows', () => {
    expect(maskShapeWarning(266, 266, 101.6, 152.4, 'mm')).toContain('101.6 × 152.4 mm');
  });

  it('says nothing when the shapes match, within 2%', () => {
    expect(maskShapeWarning(266, 266, 95, 95, 'in')).toBeNull();
    expect(maskShapeWarning(1200, 1800, 101.6, 152.4, 'in')).toBeNull();
    expect(maskShapeWarning(1200, 1820, 101.6, 152.4, 'in')).toBeNull();
    expect(maskShapeWarning(1200, 1900, 101.6, 152.4, 'in')).not.toBeNull();
  });

  it('says nothing while a size is unknown', () => {
    expect(maskShapeWarning(0, 0, 101.6, 152.4, 'in')).toBeNull();
    expect(maskShapeWarning(266, 266, 0, 152.4, 'in')).toBeNull();
  });
});

describe('shapeLabel', () => {
  it('names square, tall and wide pictures', () => {
    expect(shapeLabel(100, 100)).toBe('square');
    expect(shapeLabel(100, 150)).toBe('1 : 1.5 (tall)');
    expect(shapeLabel(300, 100)).toBe('3 : 1 (wide)');
  });
});

describe('maskStretch', () => {
  it('stretches a square mask over a 4 x 6 canvas, each side on its own', () => {
    const { scaleX, scaleY } = maskStretch(266, 266, 400, 600);
    expect(266 * scaleX).toBeCloseTo(400);
    expect(266 * scaleY).toBeCloseTo(600);
    expect(scaleX).not.toBeCloseTo(scaleY);
  });

  it('does not divide by zero for an image with no size', () => {
    expect(maskStretch(0, 0, 400, 600)).toEqual({ scaleX: 400, scaleY: 600 });
  });

  // The ops previews fitted the mask by its own shape until 2026-12-01, so a
  // square heart spilled off a 4 x 6 canvas there while customers saw it
  // stretched. Pin that they use the shared stretch.
  it.each([
    'src/app/editor/layouts/LayoutFabricPreview.tsx',
    'src/components/CalendarFabricPreview.tsx',
  ])('%s stretches the mask rather than fitting it by shape', (file) => {
    const source = readFileSync(path.join(process.cwd(), file), 'utf8');
    expect(source).toContain('maskStretch(');
    expect(source).not.toMatch(/scaleTo(Width|Height)\(/);
  });
});
