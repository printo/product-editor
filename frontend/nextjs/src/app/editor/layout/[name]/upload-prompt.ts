import { Rect, Textbox, type FabricObject } from 'fabric';

export const UPLOAD_PROMPT_TEXT = 'Upload your image here';

/** What an empty print area shows in the canvas editor: a dashed panel with
 *  the prompt, both clickable and neither selectable. `scale` is the canvas's
 *  guide scale, so the outline is as heavy as the guides beside it. */
export function makeUploadPrompt(
  box: { x: number; y: number; width: number; height: number }, slot: number, scale: number,
): FabricObject[] {
  const common = {
    left: box.x + box.width / 2, top: box.y + box.height / 2, originX: 'center' as const, originY: 'center' as const,
    selectable: false, evented: true, hoverCursor: 'pointer',
  };
  const stroke = 4 * scale;
  const panel = new Rect({
    ...common, width: box.width - stroke, height: box.height - stroke,
    fill: 'rgba(255,255,255,0.85)', stroke: '#64318E', strokeWidth: stroke, strokeDashArray: [14 * scale, 10 * scale],
  });
  const text = new Textbox(UPLOAD_PROMPT_TEXT, {
    ...common, width: box.width * 0.86, textAlign: 'center', editable: false,
    fontSize: Math.min(box.width * 0.075, box.height * 0.12), fontFamily: 'Ubuntu, sans-serif', fontWeight: 700, fill: '#64318E',
  });
  for (const o of [panel, text]) o.__promptIdx = slot;
  return [panel, text];
}
