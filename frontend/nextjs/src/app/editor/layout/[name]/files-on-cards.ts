/** Photo lists the cards were built for already, so the page must not build
 *  them again.
 *
 *  Setting the page's `files` normally makes `useCanvasGeneration` rebuild the
 *  cards from it, one card per photo. A restore sets `files` too, from cards
 *  it has just put on screen, some of which still wait for their photo: the
 *  list holds the photos that are there, so a rebuild from it drops the cards
 *  that are not. `skipNextGenerateRef` cannot be trusted to stop that: it is
 *  one flag, two updates made before the first has been handled share it, and
 *  the second is rebuilt (a card was lost that way on production, 2026-12-05).
 *  A list marked here is skipped whatever else has happened, and only that
 *  list: the next one the page sets is built as usual. */
const onCards = new WeakSet<File[]>();

/** Marks `files` as already on the cards and hands it back. */
export function markFilesOnCards(files: File[]): File[] {
  onCards.add(files);
  return files;
}

export function filesAreOnCards(files: File[]): boolean {
  return onCards.has(files);
}
