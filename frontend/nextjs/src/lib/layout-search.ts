/** Spaces, `_` and `-` count as one space, so what is typed matches the name on the card or the id. */
const plain = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, ' ').trim();

export function matchesLayoutSearch(query: string, texts: (string | undefined)[]): boolean {
  const q = plain(query);
  return texts.some(text => plain(text ?? '').includes(q));
}
