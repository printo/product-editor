import { makeUploadPrompt, uploadPromptText } from '../upload-prompt';

// There is no canvas to measure letters with here; only the options handed to Fabric matter.
jest.mock('fabric', () => {
  class Shape { constructor(...args: unknown[]) { Object.assign(this, args[args.length - 1]); } }
  return { Path: class { constructor(_d: string, o: object) { Object.assign(this, o); } }, Rect: Shape, Textbox: Shape };
});

const textOf = (width: number, height: number) => makeUploadPrompt({ x: 0, y: 0, width, height }, 0).at(-1)!;

describe('the upload prompt on an empty print area', () => {
  it('runs along the height of a tall, narrow area', () => {
    const text = textOf(300, 1500);
    expect(text.angle).toBe(-90);
    expect(text.width).toBeCloseTo(1290);
  });

  it('stays flat on an ordinary portrait area', () => {
    const text = textOf(1200, 1800);
    expect(text.angle).toBe(0);
    expect(text.width).toBeCloseTo(1032);
  });

  it('puts the icon above the words, to their left once turned', () => {
    const at = (width: number, height: number) => makeUploadPrompt({ x: 0, y: 0, width, height }, 0);
    const [, , flatIcon, flatText] = at(1200, 1800);
    expect(flatIcon.top).toBeLessThan(flatText.top);
    const [, , icon, text] = at(300, 1500);
    expect(icon.left).toBeLessThan(text.left);
    expect(icon.top).toBe(text.top);
  });

  it('says tap on a touch screen and click otherwise', () => {
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
    expect(uploadPromptText()).toBe('Tap to upload image or design');
    window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
    expect(uploadPromptText()).toBe('Click to upload image or design');
  });
});
