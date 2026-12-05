import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { HeaderProvider, useHeader } from '@/context/HeaderContext';
import { EditorToolbar, everySideSeeThrough, useDashboardHeader } from '../EditorToolbar';
import type { SurfaceState } from '../types';

type Props = ComponentProps<typeof EditorToolbar>;
const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });

function setup(overrides: Partial<Props> = {}) {
  const input = document.createElement('input');
  const props: Props = {
    setToolbarSentinel: jest.fn(), isToolbarStuck: false, toolbarHeight: 64, setToolbarEl: jest.fn(), headerHeight: 80,
    embedToken: null, orderId: 'ORDER-1', parentOrigin: 'https://printo.in',
    layout: { name: 'classic_prints_-_4x6_in', displayName: 'Classic Prints' }, layoutName: 'classic_prints_-_4x6_in',
    files: [photo('a.jpg'), photo('b.jpg')], surfaceStates: [] as SurfaceState[], qtyUnder: null, qtyNeeded: 0,
    totalUploadedCount: 2, uploadInputRef: { current: input },
    globalFitMode: 'contain', setGlobalFitMode: jest.fn(), fitModeUserToggledRef: { current: false },
    globalBlurFill: true, setGlobalBlurFill: jest.fn(), blurFillUserToggledRef: { current: false },
    isProcessing: false, isDownloading: false, setDisclaimerChecked: jest.fn(), setShowEmbedDisclaimer: jest.fn(), setShowDownloadModal: jest.fn(),
    ...overrides,
  };
  const click = jest.spyOn(input, 'click').mockImplementation(() => {});
  return { ...render(<EditorToolbar {...props} />), props, click };
}

describe('EditorToolbar', () => {
  it('dashboard: Download resets the disclaimer and opens the download options', () => {
    const { props } = setup();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save and continue' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(props.setDisclaimerChecked).toHaveBeenCalledWith(false);
    expect(props.setShowDownloadModal).toHaveBeenCalledWith(true);
  });

  it('embed: Back tells the parent page, and Save & Continue opens the disclaimer', () => {
    const post = jest.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const { props } = setup({ embedToken: 'tok' });
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(post).toHaveBeenCalledWith({ type: 'pe:back', orderID: 'ORDER-1' }, 'https://printo.in');
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(props.setDisclaimerChecked).toHaveBeenCalledWith(false);
    expect(props.setShowEmbedDisclaimer).toHaveBeenCalledWith(true);
    post.mockRestore();
  });

  it('holds Download and Save & Continue until there is a photo, and Save & Continue while saving', () => {
    const { unmount } = setup({ files: [], totalUploadedCount: 0 });
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    unmount();
    setup({ embedToken: 'tok', isDownloading: true });
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeDisabled();
  });

  it('names the product by its display name, else by its formatted identifier', () => {
    const { unmount } = setup();
    expect(screen.getByRole('heading')).toHaveTextContent('Classic Prints');
    unmount();
    setup({ layout: { name: 'retro_polaroid' } });
    expect(screen.getByRole('heading').textContent).not.toBe('retro_polaroid');
    expect(screen.getByRole('heading').textContent).toMatch(/retro polaroid/i);
  });

  it('Add Photos: hidden before the first photo, opens the picker by click or Enter, counts against the order', () => {
    const { unmount } = setup({ files: [], totalUploadedCount: 0 });
    expect(screen.queryByText(/Add Photos/)).toBeNull();
    unmount();
    const { click } = setup({ qtyNeeded: 5 });
    expect(screen.getByText('Add Photos | Currently uploaded (2 of 5)')).toBeInTheDocument();
    const box = screen.getByText('Add Photos | Currently uploaded (2 of 5)').closest('[role="button"]')!;
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('Add Photos: plain information once the order is full, and hidden while the shortfall banner shows', () => {
    const { unmount } = setup({ qtyNeeded: 2 });
    expect(screen.getByText('2 of 2 images uploaded').closest('[role="button"]')).toBeNull();
    unmount();
    setup({ qtyNeeded: 5, qtyUnder: { uploaded: 2, needed: 5 } });
    expect(screen.queryByText(/images uploaded|Add Photos/)).toBeNull();
  });

  it('Fit/Cover marks a real change as the user’s own, and ignores a click on the current mode', () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(props.setGlobalFitMode).not.toHaveBeenCalled();
    expect(props.fitModeUserToggledRef.current).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cover' }));
    expect(props.setGlobalFitMode).toHaveBeenCalledWith('cover');
    expect(props.fitModeUserToggledRef.current).toBe(true);
  });

  it('Blur Effect toggles and is marked as the user’s own', () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle blur effect' }));
    expect(props.blurFillUserToggledRef.current).toBe(true);
    const toggle = (props.setGlobalBlurFill as jest.Mock).mock.calls[0][0] as (v: boolean) => boolean;
    expect(toggle(true)).toBe(false);
  });

  it('Fit/Cover and Blur Effect wait while photos are still being processed', () => {
    const { props } = setup({ isProcessing: true });
    for (const name of ['Fit', 'Cover', 'Toggle blur effect']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(props.setGlobalFitMode).not.toHaveBeenCalled();
    expect(props.setGlobalBlurFill).not.toHaveBeenCalled();
    expect(props.blurFillUserToggledRef.current).toBe(false);
  });

  it('hands the sentinel and toolbar to the sticky hook, and pins under the top bar when stuck', () => {
    const { props, container, unmount } = setup();
    const toolbar = screen.getByRole('button', { name: 'Toggle blur effect' }).closest('.backdrop-blur-3xl') as HTMLElement;
    expect(props.setToolbarEl).toHaveBeenCalledWith(toolbar);
    expect(props.setToolbarSentinel).toHaveBeenCalledWith(toolbar.parentElement!.firstElementChild);
    expect(toolbar.style.position).toBe('');
    expect(container.querySelectorAll('[aria-hidden="true"]').length).toBe(1);
    unmount();
    setup({ isToolbarStuck: true });
    const stuck = screen.getByRole('button', { name: 'Toggle blur effect' }).closest('.backdrop-blur-3xl') as HTMLElement;
    expect(stuck.style.position).toBe('fixed');
    expect(stuck.style.top).toBe('80px');
    // A spacer of the toolbar's height holds its place in the page.
    expect((stuck.previousElementSibling as HTMLElement).style.height).toBe('64px');
  });
});

// From md up the toolbar is one row and nothing in it may overlap. Jest lays
// nothing out, so these pin the pieces the layout rests on; the widths
// themselves are checked in a real browser (e2e `expectToolbarFits`).
describe('EditorToolbar — who gives up width in the one-row toolbar', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'globals.css'), 'utf8');

  it('the Add Photos box is never allowed a width of zero', () => {
    setup({ qtyNeeded: 5 });
    const slot = screen.getByText('Add Photos | Currently uploaded (2 of 5)').closest('[role="button"]')!.parentElement!;
    // It had a zero basis and no minimum: beside a long product name it was
    // given no width, and its padding and plus button, which cannot shrink,
    // sat on top of the Fit button (2026-12-05).
    expect(slot).toHaveClass('toolbar-add-slot', 'md:basis-44', 'md:min-w-12', 'md:max-w-md');
    // Spelt in pieces: Tailwind reads class names out of every file in src/,
    // tests included, and would add these three to the stylesheet.
    const zeroWidth = ['min-w-0', 'flex-1', 'basis-0'].map((name) => `md:${name}`);
    for (const name of zeroWidth) expect(slot).not.toHaveClass(name);
  });

  it('the product name shrinks first, and Back, the logo and the buttons never do', () => {
    setup({ embedToken: 'tok' });
    expect(screen.getByRole('heading').closest('.toolbar-title-slot')).toHaveClass('min-w-0', 'md:shrink-[1000]');
    expect(screen.getByRole('button', { name: 'Back' }).parentElement).toHaveClass('shrink-0');
    expect(screen.getByAltText('Printo').parentElement).toBe(screen.getByRole('button', { name: 'Back' }).parentElement);
    expect(screen.getByRole('button', { name: 'Save and continue' }).parentElement).toHaveClass('md:shrink-0', 'md:ml-auto');
  });

  it.each([
    ['the picker', {}, 'Add Files (2)', 'Add Photos | Currently uploaded (2)'],
    ['a met order quantity', { qtyNeeded: 2 }, 'Uploaded (2/2)', '2 of 2 images uploaded'],
    ['a product with every side filled', { allSidesFull: true }, 'All cards filled', 'Every card has a photo'],
  ] as const)('%s carries a short and a long label for the box to choose between', (_name, overrides, short, long) => {
    setup(overrides);
    expect(screen.getByText(short)).toHaveClass('toolbar-add-short');
    expect(screen.getByText(long)).toHaveClass('toolbar-add-long');
    const label = screen.getByText(long).parentElement!;
    expect(label).toHaveClass('toolbar-add-label');
    expect(label.parentElement).toHaveClass('toolbar-add-box');
    expect(label.parentElement!.parentElement).toHaveClass('toolbar-add-slot');
  });

  it('the stylesheet sizes the box by its own width, and every such rule outranks Tailwind’s md: utilities', () => {
    expect(css).toMatch(/\.toolbar-add-slot\s*\{\s*container:\s*toolbar-add\s*\/\s*inline-size;/);
    const blocks = css.split('@container toolbar-add').slice(1).map((b) => b.slice(0, b.indexOf('\n}\n')));
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      // Tailwind writes md:px-4 and md:inline after this file's own rules, so
      // a rule with one class would lose to them and the box would not change.
      const selectors = [...block.matchAll(/^\s*(\.[^{]+)\{/gm)].map((m) => m[1].trim());
      expect(selectors.length).toBeGreaterThan(0);
      for (const selector of selectors) expect(selector).toMatch(/^\.toolbar-add-slot \.toolbar-add-/);
    }
  });

  it('the stylesheet hides the product name by how it fits, never by the width of its slot alone', () => {
    // From md up the slot is only as wide as the name, so a rule that hid any
    // slot under 6rem (`max-width: calc((100% - 6rem) * 9999)`) hid "Mug" on
    // every screen. The name now wraps out of a one-line, clipped slot when it
    // has less than min(6rem, its own width). The widths are checked in a
    // real browser (e2e: "a short product name is shown whole…").
    const desktop = css.slice(css.indexOf('@media (min-width: 768px)'));
    const rule = (selector: string) => {
      const from = desktop.indexOf(`\n  ${selector} {`);
      expect(from).toBeGreaterThan(-1);
      return desktop.slice(from, desktop.indexOf('}', from));
    };
    expect(rule('.toolbar-title-slot')).toMatch(/flex-wrap:\s*wrap;[\s\S]*height:\s*2\.5rem;[\s\S]*overflow:\s*hidden;/);
    expect(rule('.toolbar-title-slot::before')).toMatch(/width:\s*0;[\s\S]*height:\s*100%;/);
    expect(rule('.toolbar-title')).toMatch(/flex:\s*1 1 6rem;[\s\S]*max-width:\s*max-content;/);
    expect(rule('.toolbar-title')).not.toMatch(/calc\(/);
  });
});

describe('useDashboardHeader', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <HeaderProvider>{children}</HeaderProvider>;

  it('dashboard: titles the page and puts Back to Layouts in the top bar', () => {
    const router = { push: jest.fn() };
    const { result } = renderHook(() => { useDashboardHeader(null, router); return useHeader(); }, { wrapper });
    expect(result.current.title).toBe('Preview Canvas');
    render(<>{result.current.rightActions}</>);
    fireEvent.click(screen.getByRole('button', { name: 'Back to layouts' }));
    expect(router.push).toHaveBeenCalledWith('/dashboard');
  });

  it('embed: leaves the top bar alone', () => {
    const router = { push: jest.fn() };
    const { result } = renderHook(() => { useDashboardHeader('tok', router); return useHeader(); }, { wrapper });
    expect(result.current.title).toBe('');
    expect(result.current.rightActions).toBeNull();
  });
});

describe('EditorToolbar — a product printed on a transparent background', () => {
  const CLEAR = { mode: 'bleed', background: 'transparent' };
  const side = (key: string, printSheet?: unknown) => ({ key, def: { printSheet } }) as unknown as SurfaceState;

  it('has no Blur Effect button: nothing is filled in behind a photo there', () => {
    setup({ layout: { name: 'tote', displayName: 'Tote', printSheet: CLEAR } });
    expect(screen.queryByRole('button', { name: 'Toggle blur effect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('keeps the button on every other layout', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Toggle blur effect' })).toBeInTheDocument();
  });

  it('a front/back product keeps it while any side still prints on white', () => {
    const layout = { name: 'tee', displayName: 'Tee', printSheet: CLEAR };
    const { unmount } = setup({ layout, surfaceStates: [side('front', CLEAR), side('back', { mode: 'canvas' })] });
    expect(screen.getByRole('button', { name: 'Toggle blur effect' })).toBeInTheDocument();
    unmount();
    setup({ layout, surfaceStates: [side('front', CLEAR), side('back', CLEAR)] });
    expect(screen.queryByRole('button', { name: 'Toggle blur effect' })).toBeNull();
  });

  it('everySideSeeThrough reads the sides when there are any, else the layout', () => {
    expect(everySideSeeThrough({ printSheet: CLEAR }, [])).toBe(true);
    expect(everySideSeeThrough({}, [])).toBe(false);
    expect(everySideSeeThrough(null, [])).toBe(false);
    expect(everySideSeeThrough({}, [side('front', CLEAR), side('back', CLEAR)])).toBe(true);
    expect(everySideSeeThrough({ printSheet: CLEAR }, [side('front'), side('back', CLEAR)])).toBe(false);
  });
});
