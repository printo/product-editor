/**
 * A full-screen editor that is page state, not a page of its own, gets a step
 * in the browser's history: `enter()` when it opens, `leave()` when a button
 * closes it. Back (the button, a key or a trackpad swipe) then calls `onBack`
 * instead of leaving the page. `onBack` answers false to stay open, to ask
 * about unsaved changes first.
 *
 * Never use it inside the storefront's iframe: the frame shares the tab's
 * history, so `leave()` could step the page around it.
 *
 * `enter()` is called where the editor is opened, not in an effect: the browser
 * notes the page's scroll position at that moment, before the page is clipped.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

export function useBackCloses(onBack: () => boolean) {
  const entered = useRef(false);
  // A save or a load can finish after the page was left: it must not move the page the person is on now.
  const mounted = useRef(false);
  const latest = useRef(onBack);
  useEffect(() => { latest.current = onBack; });

  const enter = useCallback(() => {
    if (entered.current || !mounted.current) return;
    entered.current = true;
    window.history.pushState(null, '', window.location.href);
  }, []);

  const leave = useCallback(() => {
    if (!entered.current) return;
    entered.current = false;
    window.history.back();
  }, []);

  useEffect(() => {
    mounted.current = true;
    const onPopState = () => {
      if (!entered.current) return;
      entered.current = false;
      if (!latest.current()) enter();
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      mounted.current = false;
      entered.current = false;
      window.removeEventListener('popstate', onPopState);
    };
  }, [enter]);

  return useMemo(() => ({ enter, leave }), [enter, leave]);
}
