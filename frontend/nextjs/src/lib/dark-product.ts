import { useEffect, useState } from 'react';

/** Below this relative luminance white stands out more than black (WCAG contrast). */
const DARK_BELOW = 0.179;
const SAMPLE_PX = 100;

type Box = { x: number; y: number; width: number; height: number };

const linear = (c: number) => (c <= 10 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);

/** Whether the picture under these boxes (fractions of it) is dark. See-through
 *  parts count as the white behind them. */
export function isDarkArea(pixels: Uint8ClampedArray, width: number, height: number, boxes: Box[]): boolean {
  let sum = 0;
  let count = 0;
  for (const box of boxes) {
    for (let y = Math.floor(box.y * height); y < Math.min(height, Math.ceil((box.y + box.height) * height)); y++) {
      for (let x = Math.floor(box.x * width); x < Math.min(width, Math.ceil((box.x + box.width) * width)); x++) {
        const i = (y * width + x) * 4;
        const alpha = pixels[i + 3] / 255;
        const [r, g, b] = [0, 1, 2].map(n => linear(pixels[i + n] * alpha + 255 * (1 - alpha)));
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        count++;
      }
    }
  }
  return count > 0 && sum / count < DARK_BELOW;
}

/** True where a product printed straight onto its material is dark where it
 *  prints, read from its frame picture. False until read, or if it cannot be. */
export function useDarkProduct(pictureUrl: string | null | undefined, layout: any): boolean {
  const [read, setRead] = useState<{ url: string; dark: boolean } | null>(null);
  const canvasW: number = layout?.canvas?.width || 1;
  const canvasH: number = layout?.canvas?.height || 1;
  const boxes = JSON.stringify((layout?.frames?.length ? layout.frames as Box[] : [{ x: 0, y: 0, width: 1, height: 1 }])
    .map(f => (f.width <= 1 && f.height <= 1 ? f
      : { x: f.x / canvasW, y: f.y / canvasH, width: f.width / canvasW, height: f.height / canvasH })));

  useEffect(() => {
    if (!pictureUrl) return;
    let cancelled = false;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SAMPLE_PX;
      const context = canvas.getContext('2d');
      if (cancelled || !context) return;
      context.drawImage(image, 0, 0, SAMPLE_PX, SAMPLE_PX);
      try {
        const { data } = context.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX);
        setRead({ url: pictureUrl, dark: isDarkArea(data, SAMPLE_PX, SAMPLE_PX, JSON.parse(boxes) as Box[]) });
      } catch (err) {
        console.error('[dark-product]', err);
      }
    };
    image.src = pictureUrl;
    return () => { cancelled = true; };
  }, [pictureUrl, boxes]);

  return read !== null && read.url === pictureUrl && read.dark;
}
