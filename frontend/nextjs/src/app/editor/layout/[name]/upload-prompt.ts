import { Path, Rect, Textbox, type FabricObject } from 'fabric';

const TURN_WHEN_TALLER_THAN = 2;
// An arrow rising out of a tray, drawn in an 18 x 18 box.
const ICON_PATH = 'M12 15V3 M7 8l5-5 5 5 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4';
const ICON_BOX = 18;
// Sizes as multiples of the font size.
const ICON_SIZE = 1.4;
const ICON_GAP = 0.5;
const LINE_HEIGHT = 1.13;
const COLOUR = '#9E7BBF';

export const uploadPromptText = () =>
  `${window.matchMedia?.('(pointer: coarse)').matches ? 'Tap' : 'Click'} to upload image or design`;

/** What an empty print area shows in the canvas editor: an upload icon over the
 *  prompt, with the whole area clickable and none of it selectable. */
export function makeUploadPrompt(
  box: { x: number; y: number; width: number; height: number }, slot: number,
): FabricObject[] {
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // A tall, narrow area (a tumbler's strip) is read along its height: flat, the words would be a speck.
  const turned = box.height > box.width * TURN_WHEN_TALLER_THAN;
  const fontSize = turned
    ? Math.min(box.height * 0.055, box.width * 0.28)
    : Math.min(box.width * 0.055, box.height * 0.1);
  const iconSize = fontSize * ICON_SIZE;
  const stack = iconSize + fontSize * (ICON_GAP + LINE_HEIGHT);
  /** `down` is measured the way the words are read, which is sideways on a turned prompt. */
  const at = (down: number) => ({
    left: centre.x + (turned ? down : 0), top: centre.y + (turned ? 0 : down),
    originX: 'center' as const, originY: 'center' as const, angle: turned ? -90 : 0,
    selectable: false, evented: true, hoverCursor: 'pointer',
  });
  const target = new Rect({ ...at(0), angle: 0, width: box.width, height: box.height, fill: 'transparent', strokeWidth: 0 });
  // A white edge behind the icon and letters keeps them readable on a dark or purple design.
  const icon = ([['#ffffff', 4], [COLOUR, 2]] as const).map(([stroke, strokeWidth]) => new Path(ICON_PATH, {
    ...at((iconSize - stack) / 2), scaleX: iconSize / ICON_BOX, scaleY: iconSize / ICON_BOX,
    fill: '', stroke, strokeWidth, strokeLineCap: 'round', strokeLineJoin: 'round',
  }));
  const text = new Textbox(uploadPromptText(), {
    ...at((stack - fontSize * LINE_HEIGHT) / 2), width: (turned ? box.height : box.width) * 0.86,
    textAlign: 'center', editable: false,
    fontSize, fontFamily: 'Ubuntu, sans-serif', fontWeight: 400, fill: COLOUR,
    stroke: '#ffffff', strokeWidth: fontSize * 0.14, strokeLineJoin: 'round', paintFirst: 'stroke',
  });
  const parts = [target, ...icon, text];
  for (const o of parts) o.__promptIdx = slot;
  return parts;
}
