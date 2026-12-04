/**
 * A Gaussian-like blur of RGBA pixels in plain JavaScript, for a browser whose
 * canvas has no `filter` (Safari, so every iPhone browser). Three box passes
 * in each direction come within a few percent of a true Gaussian of the same
 * strength. The colours are weighted by their alpha while they are blurred,
 * so a see-through neighbour does not darken the pixels beside it.
 *
 * Pure: no DOM, no canvas. The caller hands over the pixels of a picture
 * already shrunk until the blur is a few pixels wide (frame-fill.ts), which
 * keeps this quick on a phone.
 */

/**
 * The widths (odd, in pixels) of `passes` box blurs that together blur as
 * strongly as a Gaussian of `sigma`. Empty when there is nothing to blur.
 */
export function boxWidthsForSigma(sigma: number, passes = 3): number[] {
  if (!(sigma > 0) || passes < 1) return [];
  const ideal = Math.sqrt((12 * sigma * sigma) / passes + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower -= 1;
  lower = Math.max(1, lower);
  const upper = lower + 2;
  const withLower = Math.round(
    (12 * sigma * sigma - passes * lower * lower - 4 * passes * lower - 3 * passes) / (-4 * lower - 4),
  );
  const count = Math.max(0, Math.min(passes, withLower));
  return Array.from({ length: passes }, (_, i) => (i < count ? lower : upper));
}

/** One box pass along rows or columns, the edge pixel repeated past the edge. */
function boxPass(
  src: Float32Array, dst: Float32Array, width: number, height: number, radius: number, horizontal: boolean,
): void {
  const length = horizontal ? width : height;
  const lines = horizontal ? height : width;
  const stride = horizontal ? 1 : width;
  const norm = 1 / (2 * radius + 1);
  for (let line = 0; line < lines; line++) {
    const start = horizontal ? line * width : line;
    const first = src[start];
    const last = src[start + (length - 1) * stride];
    let sum = first * (radius + 1);
    for (let i = 1; i <= radius; i++) sum += src[start + Math.min(i, length - 1) * stride];
    for (let i = 0; i < length; i++) {
      dst[start + i * stride] = sum * norm;
      const entering = i + radius + 1;
      const leaving = i - radius;
      sum += (entering < length ? src[start + entering * stride] : last)
        - (leaving >= 0 ? src[start + leaving * stride] : first);
    }
  }
}

/** Blur `data` (RGBA, `width` x `height`, as `ImageData` holds it) in place by `sigma` pixels. */
export function blurRgba(data: Uint8ClampedArray, width: number, height: number, sigma: number): void {
  const widths = boxWidthsForSigma(sigma);
  const count = width * height;
  if (!widths.length || width <= 0 || height <= 0 || data.length < count * 4) return;

  // Colour planes weighted by alpha, and the alpha plane itself.
  const planes = [new Float32Array(count), new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  for (let i = 0; i < count; i++) {
    const alpha = data[i * 4 + 3];
    const weight = alpha / 255;
    planes[0][i] = data[i * 4] * weight;
    planes[1][i] = data[i * 4 + 1] * weight;
    planes[2][i] = data[i * 4 + 2] * weight;
    planes[3][i] = alpha;
  }

  const scratch = new Float32Array(count);
  for (const boxWidth of widths) {
    const radius = (boxWidth - 1) >> 1;
    if (radius < 1) continue;
    for (const plane of planes) {
      boxPass(plane, scratch, width, height, radius, true);
      boxPass(scratch, plane, width, height, radius, false);
    }
  }

  for (let i = 0; i < count; i++) {
    const alpha = planes[3][i];
    if (alpha > 0.5) {
      const back = 255 / alpha;
      data[i * 4] = planes[0][i] * back;
      data[i * 4 + 1] = planes[1][i] * back;
      data[i * 4 + 2] = planes[2][i] * back;
      data[i * 4 + 3] = alpha;
    } else {
      data[i * 4] = 0;
      data[i * 4 + 1] = 0;
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 0;
    }
  }
}
