import { Rect, Textbox, type FabricObject } from 'fabric';

export const UPLOAD_PROMPT_TEXT = 'Upload your image here';

/** What an empty print area shows in the canvas editor: the prompt, with the
 *  whole area clickable and neither object selectable. */
export function makeUploadPrompt(
  box: { x: number; y: number; width: number; height: number }, slot: number,
): FabricObject[] {
  const common = {
    left: box.x + box.width / 2, top: box.y + box.height / 2, originX: 'center' as const, originY: 'center' as const,
    selectable: false, evented: true, hoverCursor: 'pointer',
  };
  const target = new Rect({ ...common, width: box.width, height: box.height, fill: 'transparent', strokeWidth: 0 });
  const fontSize = Math.min(box.width * 0.065, box.height * 0.1);
  const text = new Textbox(UPLOAD_PROMPT_TEXT, {
    ...common, width: box.width * 0.86, textAlign: 'center', editable: false,
    fontSize, fontFamily: 'Ubuntu, sans-serif', fontWeight: 400, fill: '#9E7BBF',
    // A white edge behind the letters keeps them readable on a dark or purple design.
    stroke: '#ffffff', strokeWidth: fontSize * 0.14, strokeLineJoin: 'round', paintFirst: 'stroke',
  });
  for (const o of [target, text]) o.__promptIdx = slot;
  return [target, text];
}
