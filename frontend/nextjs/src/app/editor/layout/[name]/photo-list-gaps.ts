/**
 * An empty slot in the page's photo list (`files`). On 2026-12-08 one reached
 * Add Photos on production (Chrome on an iPhone, a new 5x7 design, nothing
 * restored): building each photo's identity read the slot's name, threw, and
 * the pick was dropped with no message. Every writer read since keeps the list
 * whole, so the path that made it is not known. Add Photos now leaves such a
 * slot out, and the first one a page writes is reported once with the stack of
 * the write, which names the code that made it.
 */
import { reportClientError } from '@/lib/client-error-report';

let reported = false;

export function hasGap(files: ReadonlyArray<File | null | undefined>): boolean {
  // An index loop, not some(): some() skips the holes of a sparse array.
  for (let i = 0; i < files.length; i++) if (!files[i]) return true;
  return false;
}

export function withoutGaps(files: ReadonlyArray<File | null | undefined>): File[] {
  return Array.from(files).filter((f): f is File => !!f);
}

/** Once a page: where the slot was seen, which positions, and the stack. */
export function reportPhotoListGap(where: string, files: ReadonlyArray<File | null | undefined>, stack?: string): void {
  if (reported) return;
  reported = true;
  const empty: number[] = [];
  for (let i = 0; i < files.length && empty.length < 10; i++) if (!files[i]) empty.push(i);
  reportClientError({
    kind: 'photo-list-gap',
    level: 'warning',
    message: `Photo list had an empty slot (${where}): position ${empty.join(', ')} of ${files.length}`,
    stack,
  });
}

export function resetPhotoListGapReport(): void {
  reported = false;
}
