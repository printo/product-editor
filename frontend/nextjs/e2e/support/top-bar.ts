/**
 * The staff top bar (Header.tsx) at one window width: what is wrong with it,
 * in words; empty when it fits.
 */
import { expect, type Page } from '@playwright/test';

/** A search box narrower than this cannot show what was typed into it. The
 *  narrowest the bar makes it is 116px, on the layouts page at 1280. */
const MIN_SEARCH_WIDTH = 100;

/**
 * Looks at every link, button and input in the top bar that is showing, and at
 * its page title, description and the signed-in person's name:
 *  - a control past the window's edge (the bar is fixed, so it cannot be scrolled to);
 *  - a control whose middle is covered by something else, so a click misses it;
 *  - two controls on top of each other;
 *  - a tab's label running to the edge of its tab, or the highlight off its tab;
 *  - text with a control drawn over it, and named text missing or cut short;
 *  - a search box squeezed too narrow to use;
 *  - the page scrolling sideways.
 */
export function topBarFaults(page: Page, whole: string[] = []): Promise<string[]> {
  return page.evaluate(({ minSearch, whole }) => {
    const header = document.querySelector('header');
    if (!header) return ['there is no top bar on this page'];
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const nameOf = (el: Element) =>
      (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent?.trim().replace(/\s+/g, ' ')
        || el.getAttribute('title') || el.tagName.toLowerCase()).slice(0, 40);
    const within = (hit: Element | null, el: Element) => !!hit && (hit === el || el.contains(hit) || hit.contains(el));

    const controls = [...header.querySelectorAll('a, button, input')].filter(shown)
      .map((el) => ({ el, name: nameOf(el), r: el.getBoundingClientRect() }));
    const faults: string[] = [];
    const width = document.documentElement.clientWidth;

    for (const { el, name, r } of controls) {
      if (r.left < -0.5 || r.right > width + 0.5) {
        faults.push(`"${name}" is cut by the window's edge (${Math.round(r.left)} to ${Math.round(r.right)} of ${width})`);
        continue;
      }
      if (!within(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), el)) {
        faults.push(`"${name}" is covered, a click on its middle misses it`);
      }
      // A padded control that is only its label (a tab): the label stays inside it.
      const style = getComputedStyle(el);
      if (el.children.length === 0 && el.textContent?.trim() && parseFloat(style.paddingLeft) > 0 && parseFloat(style.paddingRight) > 0) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const ink = range.getBoundingClientRect();
        if (ink.left < r.left + 3 || ink.right > r.right - 3) {
          faults.push(`the label of "${name}" runs to the edge of its button (${Math.round(ink.left - r.left)}px left, ${Math.round(r.right - ink.right)}px right)`);
        }
      }
    }
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i], b = controls[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const across = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const down = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (across > 1 && down > 1) faults.push(`"${a.name}" and "${b.name}" overlap by ${Math.round(across)}px`);
      }
    }
    // The bar's own text (title, description, the person's name and badge):
    // every element that holds only text and is not part of a control. Found
    // by what it is, not by a class, so a renamed class cannot hide it.
    const texts = [...header.querySelectorAll('span, p, h1, h2')]
      .filter((el) => el.children.length === 0 && !!el.textContent?.trim() && !el.closest('a, button'));
    // Text the caller names must be there, showing, and whole. Squeezed to
    // nothing is the worst case, and it is not "shown", so look for it by name.
    for (const wanted of whole) {
      const found = texts.filter((el) => el.textContent?.trim() === wanted && shown(el));
      if (!found.length) faults.push(`the text "${wanted}" is not showing`);
      for (const el of found) {
        if (el.scrollWidth > el.clientWidth + 1) {
          faults.push(`the text "${wanted}" is cut short (${el.clientWidth} of ${el.scrollWidth}px)`);
        }
      }
    }
    // Other text may be cut with an ellipsis when short of room; that is fine,
    // a button drawn over it is not.
    for (const text of texts.filter(shown)) {
      const r = text.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(text);
      const ink = range.getBoundingClientRect();
      const left = Math.max(r.left, ink.left), right = Math.min(r.right, ink.right);
      if (right - left < 2) continue;
      const y = r.top + r.height / 2;
      const covered = [left + 1, (left + right) / 2, right - 1].some((x) => !within(document.elementFromPoint(x, y), text));
      if (covered) faults.push(`the text "${nameOf(text)}" has something drawn over it`);
    }
    // The sliding highlight sits exactly on the tab of the page being shown.
    for (const nav of [...header.querySelectorAll('nav')].filter(shown)) {
      const active = nav.querySelector('a[aria-current="page"]');
      if (!active) continue;
      const pill = [...nav.querySelectorAll('div')].find((el) => getComputedStyle(el).position === 'absolute');
      if (!pill) {
        faults.push(`the tab "${nameOf(active)}" has no highlight`);
        continue;
      }
      const a = active.getBoundingClientRect(), p = pill.getBoundingClientRect();
      if (Math.abs(a.left - p.left) > 2 || Math.abs(a.right - p.right) > 2) {
        faults.push(`the highlight is off its tab "${nameOf(active)}" (${Math.round(p.left - a.left)}px left, ${Math.round(p.right - a.right)}px right)`);
      }
    }
    const search = controls.find(({ el }) => el.tagName === 'INPUT');
    if (search && search.r.width < minSearch) {
      faults.push(`the search box is only ${Math.round(search.r.width)}px wide`);
    }
    const sideways = document.documentElement.scrollWidth - width;
    if (sideways > 1) faults.push(`the page scrolls sideways by ${sideways}px`);
    return faults;
  }, { minSearch: MIN_SEARCH_WIDTH, whole });
}

/** An iPad upright (768, 820, 834) and on its side (1024, 1180), the widths
 *  between, and a laptop. */
export const TOP_BAR_WIDTHS = [768, 800, 820, 834, 900, 960, 1000, 1024, 1100, 1180, 1280, 1366];

/**
 * The top bar fits at every width in the list. `whole` names text that must
 * be shown in full, not cut with an ellipsis (a short page title).
 */
export async function expectTopBarFits(page: Page, opts: { whole?: string[]; widths?: number[] } = {}) {
  const height = page.viewportSize()?.height ?? 900;
  for (const width of opts.widths ?? TOP_BAR_WIDTHS) {
    await page.setViewportSize({ width, height });
    // The tabs' highlight slides and some buttons ease into a new size.
    await page.waitForTimeout(350);
    expect(await topBarFaults(page, opts.whole), `the top bar at ${width}px wide`).toEqual([]);
  }
}
