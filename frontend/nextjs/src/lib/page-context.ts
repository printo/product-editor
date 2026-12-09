/**
 * One line about the page at the moment of an error, for the team's Chat card.
 *
 * Added after a React "insertBefore … is not a child of this node" crash on
 * production (2026-12-09, order 7008141): that error means something changed
 * the page behind React's back, and the report could not say what. The line
 * answers the three suspects:
 *
 *   translated  — the browser's translator rewrote the text (Chrome marks the
 *                 <html> element, Edge marks the text it replaced);
 *   extensions  — marks known extensions leave, extension files, and elements
 *                 or <html>/<body> attributes this app never makes;
 *   editor      — which of our dialogs was open and the last buttons pressed,
 *                 so a fault of our own can be traced to what React was doing.
 *
 * Read-only: nothing on the page is changed. No customer content: only the
 * names our code gives controls and dialogs (or a button's icon), file
 * names blanked, each cut short.
 */

const KNOWN_EXTENSION_MARKS: ReadonlyArray<[string, string]> = [
  ['grammarly', 'grammarly-desktop-integration, [data-gr-ext-installed], [data-new-gr-c-s-check-loaded]'],
  ['dark reader', '[data-darkreader-mode], [data-darkreader-scheme], style.darkreader'],
  ['languagetool', 'lt-toolbar, [data-lt-installed]'],
  ['lastpass', '[data-lastpass-root], [data-lastpass-icon-root]'],
  ['1password', 'com-1password-button, [data-1p-ignore-root]'],
  ['bitwarden', '[data-bwautofill]'],
];

// Attributes our own markup puts on <html> and <body>.
const OWN_ROOT_ATTRIBUTES = new Set(['lang', 'class', 'style', 'dir', 'data-scroll-behavior']);

const TRAIL_SIZE = 6;
const trail: string[] = [];

/** A name for one of our controls without customer content: the name our
 *  code gave it, else its icon's name, never its visible text (a Layers row
 *  or a text box shows the customer's own words). */
function labelOf(el: Element): string {
  const icon = el.querySelector('svg[class*="lucide-"]')?.getAttribute('class')?.match(/lucide-([a-z0-9-]+)/)?.[1];
  return clean(el.getAttribute('aria-label') || el.getAttribute('title') || (icon ? `icon ${icon}` : ''));
}

function clean(raw: string): string {
  return raw
    .replace(/\S+\.(jpe?g|png|heic|heif|webp|gif|pdf|svg)\b/gi, '…')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30);
}

/** Capture-phase click listener: remembers the last few buttons pressed. */
export function noteClick(event: Event): void {
  try {
    const target = event.target instanceof Element ? event.target.closest('button, [role="button"], a, [role="tab"], input[type="file"]') : null;
    if (!target) return;
    const label = labelOf(target) || target.tagName.toLowerCase();
    trail.push(label);
    if (trail.length > TRAIL_SIZE) trail.shift();
  } catch {
    // Never in the customer's way.
  }
}

function translated(doc: Document): string {
  const html = doc.documentElement;
  const marks: string[] = [];
  if (/\btranslated-(ltr|rtl)\b/.test(html.className)) marks.push('chrome');
  if (doc.querySelector('[_msttexthash]')) marks.push('edge');
  if (doc.querySelector('font[style*="vertical-align"]')) marks.push('text wrapped');
  const lang = html.getAttribute('lang') || '?';
  return marks.length ? `yes (${marks.join(', ')}; lang ${lang})` : `no (lang ${lang})`;
}

function extensions(doc: Document): string {
  const found: string[] = [];
  for (const [name, selector] of KNOWN_EXTENSION_MARKS) {
    try { if (doc.querySelector(selector)) found.push(name); } catch { /* a selector this browser cannot read */ }
  }
  if (doc.querySelector('[src^="chrome-extension:"], [href^="chrome-extension:"], [src^="moz-extension:"], [href^="moz-extension:"]')) {
    found.push('extension files');
  }
  const foreign = new Set<string>();
  for (const el of [doc.documentElement, doc.body]) {
    if (!el) continue;
    for (const attr of Array.from(el.attributes)) if (!OWN_ROOT_ATTRIBUTES.has(attr.name)) foreign.add(`@${attr.name}`);
    for (const child of Array.from(el.children)) if (child.tagName.includes('-')) foreign.add(child.tagName.toLowerCase());
  }
  if (foreign.size) found.push(`other: ${Array.from(foreign).slice(0, 6).join(' ').slice(0, 120)}`);
  return found.length ? found.join(', ') : 'none seen';
}

function editor(doc: Document): string {
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
    .map(d => {
      const by = d.getAttribute('aria-labelledby');
      const named = by ? doc.getElementById(by) : null;
      return clean(d.getAttribute('aria-label') || (named?.textContent ?? '')) || 'dialog';
    })
    .slice(0, 3);
  const open = dialogs.length ? `open: ${dialogs.join(' | ')}` : 'no dialog open';
  return `${open}; last pressed: ${trail.length ? trail.join(' > ') : 'nothing'}`;
}

/** The line sent with a report. Never throws. */
export function pageContext(doc: Document = document): string {
  const part = (name: string, read: () => string) => {
    try { return `${name}: ${read()}`; } catch { return `${name}: unreadable`; }
  };
  return [
    part('translated', () => translated(doc)),
    part('extensions', () => extensions(doc)),
    part('editor', () => editor(doc)),
  ].join(' · ').slice(0, 600);
}

/** Test hook. */
export function resetPageContext(): void {
  trail.length = 0;
}
