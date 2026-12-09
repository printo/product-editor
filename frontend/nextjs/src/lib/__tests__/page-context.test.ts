import { noteClick, pageContext, resetPageContext } from '@/lib/page-context';

/** A page as a browser might leave it, built in a detached document. */
function page(html: string, htmlAttrs: Record<string, string> = { lang: 'en' }): Document {
  const doc = document.implementation.createHTMLDocument('t');
  for (const [k, v] of Object.entries(htmlAttrs)) doc.documentElement.setAttribute(k, v);
  doc.body.innerHTML = html;
  return doc;
}

function click(el: Element) {
  noteClick({ target: el } as unknown as Event);
}

describe('the page context sent with an error report', () => {
  beforeEach(() => resetPageContext());

  it('says nothing changed on a plain page', () => {
    expect(pageContext(page('<div><button aria-label="Add photos">+</button></div>'))).toBe(
      'translated: no (lang en) · extensions: none seen · editor: no dialog open; last pressed: nothing',
    );
  });

  it('sees Chrome and Edge translation', () => {
    const chrome = page('<p><font style="vertical-align: inherit;">नमस्ते</font></p>', { lang: 'hi', class: 'translated-ltr' });
    expect(pageContext(chrome)).toContain('translated: yes (chrome, text wrapped; lang hi)');
    const edge = page('<p _msttexthash="123">x</p>');
    expect(pageContext(edge)).toContain('translated: yes (edge; lang en)');
  });

  it('names known extensions, extension files and elements this app never makes', () => {
    const doc = page('<grammarly-desktop-integration></grammarly-desktop-integration><img src="chrome-extension://abc/i.png">');
    doc.documentElement.setAttribute('data-darkreader-mode', 'dynamic');
    doc.body.setAttribute('cz-shortcut-listen', 'true');
    const line = pageContext(doc);
    expect(line).toContain('grammarly');
    expect(line).toContain('dark reader');
    expect(line).toContain('extension files');
    expect(line).toContain('@cz-shortcut-listen');
    expect(line).toContain('grammarly-desktop-integration');
  });

  it("tells our own dialogs and the last buttons pressed, never the customer's words", () => {
    const doc = page(`
      <div role="dialog" aria-labelledby="t"><h2 id="t">Replace photo IMG_2041.jpg</h2><p>Happy birthday Ravi</p></div>
      <button aria-label="Swap photo">x</button>
      <button><svg class="lucide lucide-trash-2"></svg></button>
      <button>Happy birthday Ravi</button>`);
    const [swap, trash, words] = Array.from(doc.querySelectorAll('button'));
    click(swap); click(trash); click(words);
    const line = pageContext(doc);
    expect(line).toContain('open: Replace photo …');
    expect(line).toContain('last pressed: Swap photo > icon trash-2 > button');
    expect(line).not.toContain('Ravi');
    expect(line).not.toContain('IMG_2041');
  });

  it('keeps only the last six presses', () => {
    const doc = page('<button aria-label="b">x</button>');
    for (let i = 0; i < 9; i++) click(doc.querySelector('button')!);
    expect(pageContext(doc)).toContain('last pressed: b > b > b > b > b > b;'.replace(/;$/, ''));
    expect(pageContext(doc).match(/\bb\b/g)).toHaveLength(6);
  });
});
