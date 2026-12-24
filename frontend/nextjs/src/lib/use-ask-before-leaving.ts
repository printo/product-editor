/**
 * For an editor that is a page of its own (calendar and book layouts): while it
 * holds unsaved changes, Back and Cancel ask before leaving.
 *
 * The step in the browser's history exists only while there is something to lose
 * (`use-back-closes.ts`), so Back from an unchanged or saved form is the
 * browser's own. It is dropped while a save runs too: a new layout's save
 * replaces the address, and must replace the form's, not the step's.
 */
import { useEffect, useState } from 'react';
import { useBackCloses } from './use-back-closes';

/** A form's contents as text, to compare. A chosen file counts by its name and size. */
export const snapshotOf = (form: unknown): string =>
  JSON.stringify(form, (_key, value) => (value instanceof File ? `${value.name}:${value.size}` : value));

export function useAskBeforeLeaving({ snapshot, saving, onLeave }: {
  snapshot: string;
  saving: boolean;
  /** `lost`: with unsaved changes given up, so the history step is still there to be replaced. */
  onLeave?: (lost: boolean) => void;
}) {
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const [asking, setAsking] = useState(false);
  const changed = snapshot !== savedSnapshot;
  const holdsStep = changed && !saving;

  const { enter, leave } = useBackCloses(() => {
    setAsking(true);
    return false;
  });
  useEffect(() => {
    if (!holdsStep) {
      leave();
      return;
    }
    // Back lands on the form's own entry, which must not scroll the form away
    // from what the person was editing. The page opened next keeps the usual way.
    window.history.scrollRestoration = 'manual';
    enter();
    window.history.scrollRestoration = 'auto';
  }, [holdsStep, enter, leave]);

  const goAway = (lost: boolean) => {
    window.history.scrollRestoration = 'auto';
    onLeave?.(lost);
  };

  return {
    asking,
    requestLeave: () => { if (changed) setAsking(true); else goAway(false); },
    stay: () => setAsking(false),
    loseChanges: () => goAway(true),
    markSaved: setSavedSnapshot,
  };
}
