/**
 * This app's own role for a signed-in person, from the backend's UserRole table
 * (keyed by PIA's user id). PIA still signs people in and says whether they are
 * active; its is_staff / is_ops_team ticks are no longer read. The backend asks
 * PIA's token-verify, so a switched-off person is refused here too.
 */
export type AppRole = 'admin' | 'ops' | 'editor';

export interface AppRoleResult {
  role: AppRole;
  piaUserId: string | null;
  /** False when PIA refused the token or the account is switched off. */
  active: boolean;
  /** True when the backend or PIA could not be asked; role is then 'editor'. */
  unavailable: boolean;
}

const ROLE_TTL_MS = 60_000;
const UNAVAILABLE_TTL_MS = 10_000;
const MAX_CACHED = 500;

const cache = new Map<string, { until: number; value: Promise<AppRoleResult> }>();

const UNAVAILABLE: AppRoleResult = { role: 'editor', piaUserId: null, active: true, unavailable: true };

/** The two flags lib/roles.ts reads. Admin implies ops there, so admin gets both. */
export function roleFlags(role: AppRole): { is_staff: boolean; is_ops_team: boolean } {
  return { is_staff: role === 'admin', is_ops_team: role === 'ops' || role === 'admin' };
}

function backendUrl(): string {
  return process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_BASE_URL || 'http://backend:8000/api';
}

async function ask(accessToken: string): Promise<AppRoleResult> {
  try {
    const res = await fetch(`${backendUrl()}/ops/user-roles/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INTERNAL_API_KEY ?? ''}`,
      },
      body: JSON.stringify({ token: accessToken }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      console.error('[app-role] backend answered', res.status);
      return UNAVAILABLE;
    }
    const data = await res.json();
    const role: AppRole = data.role === 'admin' || data.role === 'ops' ? data.role : 'editor';
    return {
      role: data.active === false ? 'editor' : role,
      piaUserId: data.pia_user_id ? String(data.pia_user_id) : null,
      active: data.active !== false,
      unavailable: false,
    };
  } catch (e) {
    console.error('[app-role] lookup failed', e instanceof Error ? e.name : e);
    return UNAVAILABLE;
  }
}

/** Cached for a minute, so a removed role takes effect within a minute without
 *  one backend call per request. Parallel requests share the one call in flight.
 *  Failures are cached only briefly. */
export function resolveAppRole(accessToken: string): Promise<AppRoleResult> {
  const hit = cache.get(accessToken);
  if (hit && Date.now() < hit.until) return hit.value;
  const entry = { until: Infinity, value: ask(accessToken) };
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value as string);
  cache.set(accessToken, entry);
  void entry.value.then((v) => {
    entry.until = Date.now() + (v.unavailable ? UNAVAILABLE_TTL_MS : ROLE_TTL_MS);
  });
  return entry.value;
}

export function clearAppRoleCache(): void {
  cache.clear();
}
