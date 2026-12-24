/**
 * While a saved layout is open in the editor, the address names it
 * (`/editor/layouts?edit=<layout>`), so the link can be copied or bookmarked
 * and a reload reopens the same layout (useEditFromAddress reads it back).
 * Closing, cancelling or saving takes it off again. A new layout or a copy
 * has no name yet and leaves the address alone. While an old design is being
 * imported onto the layout `&import=1` rides along, so a reload carries the
 * import on instead of dropping it.
 *
 * `replaceState`, never `pushState`: the open editor's own history step is
 * made by lib/use-back-closes.ts, and this names the layout on it. That step is
 * made afresh when Back asks about unsaved changes (`asking`), so it is named again.
 */
import { useEffect, useRef } from 'react';

export function useEditInAddress(isModalOpen: boolean, isEditMode: boolean, layoutId: string, importing: boolean, asking: boolean) {
  // Only take `?edit=` off an address this hook put it on: on the first
  // render the editor is still closed while useEditFromAddress waits for the
  // session to read an `?edit=` the page was opened with.
  const shown = useRef(false);
  useEffect(() => {
    const name = isModalOpen && isEditMode ? layoutId : null;
    if (!name && !shown.current) return;
    shown.current = name !== null;
    const url = new URL(window.location.href);
    const before = url.search;
    if (name) url.searchParams.set('edit', name);
    else url.searchParams.delete('edit');
    if (name && importing) url.searchParams.set('import', '1');
    else url.searchParams.delete('import');
    if (url.search === before) return;
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, [isModalOpen, isEditMode, layoutId, importing, asking]);
}
