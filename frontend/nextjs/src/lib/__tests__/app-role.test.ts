import { clearAppRoleCache, resolveAppRole, roleFlags } from '../app-role';

const reply = (status: number, body: unknown = {}) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

describe('app-role', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    clearAppRoleCache();
  });

  it('maps roles to the two flags lib/roles.ts reads, admin implying ops', () => {
    expect(roleFlags('admin')).toEqual({ is_staff: true, is_ops_team: true });
    expect(roleFlags('ops')).toEqual({ is_staff: false, is_ops_team: true });
    expect(roleFlags('editor')).toEqual({ is_staff: false, is_ops_team: false });
  });

  it('returns the backend role and PIA id, and asks once a minute', async () => {
    const f = jest.fn(() => reply(200, { active: true, pia_user_id: '7', role: 'admin' }));
    global.fetch = f as unknown as typeof fetch;
    const a = await resolveAppRole('tok');
    await resolveAppRole('tok');
    expect(a).toMatchObject({ role: 'admin', piaUserId: '7', active: true, unavailable: false });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('shares one call between requests that arrive together', async () => {
    const f = jest.fn(() => reply(200, { active: true, pia_user_id: '7', role: 'ops' }));
    global.fetch = f as unknown as typeof fetch;
    const all = await Promise.all([resolveAppRole('tok'), resolveAppRole('tok'), resolveAppRole('tok')]);
    expect(all.map((r) => r.role)).toEqual(['ops', 'ops', 'ops']);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('reports a refused account as inactive editor', async () => {
    global.fetch = jest.fn(() => reply(200, { active: false, pia_user_id: null, role: 'editor' })) as unknown as typeof fetch;
    expect(await resolveAppRole('tok')).toMatchObject({ active: false, role: 'editor' });
  });

  it('fails to the lowest role, not locked out, when it cannot be asked', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = jest.fn(() => reply(503)) as unknown as typeof fetch;
    expect(await resolveAppRole('tok')).toMatchObject({ role: 'editor', active: true, unavailable: true });
    global.fetch = jest.fn(() => Promise.reject(new Error('down'))) as unknown as typeof fetch;
    clearAppRoleCache();
    expect(await resolveAppRole('tok2')).toMatchObject({ role: 'editor', unavailable: true });
  });
});
