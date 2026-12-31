/**
 * The few settings the backend publishes for the browser (`GET /api/config`),
 * fetched once per page load and shared by every caller. Switching one needs a
 * backend restart, not a frontend rebuild.
 */
export interface RuntimeConfig {
  autoOrientationMode: string;
  /** `webkit` | `all` | `off`: which pages keep a server copy of each photo
   *  (lib/server-copy.ts). Absent on a backend that predates it. */
  serverPhotoCopies?: string;
  /** `off` | `vector` | `all`: who may add curved text (lib/curved-text.ts). Absent on a backend that predates it. */
  curvedText?: string;
  /** The largest canvas a layout may be saved with, in millions of pixels; 0 = no limit. */
  maxLayoutMegapixels?: number;
}

let runtimeConfigPromise: Promise<RuntimeConfig | null> | null = null;

/**
 * One-shot fetch of `/api/config` shared across all callers. The orientation
 * code uses it to skip the detect endpoint when the mode is off; the photo
 * copies read their on/off switch from it.
 */
export function getRuntimeConfig(
  apiBase: string,
  fetchHeaders?: HeadersInit,
): Promise<RuntimeConfig | null> {
  if (runtimeConfigPromise) return runtimeConfigPromise;
  runtimeConfigPromise = (async () => {
    try {
      const res = await fetch(`${apiBase}/config`, {
        headers: fetchHeaders,
        cache: 'no-store',
      });
      if (!res.ok) return null;
      return (await res.json()) as RuntimeConfig;
    } catch {
      return null;
    }
  })();
  return runtimeConfigPromise;
}
