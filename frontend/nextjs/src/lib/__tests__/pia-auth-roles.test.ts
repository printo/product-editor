/**
 * The role half of pia-auth: what the jwt callback does with the app's answer.
 * next-auth is replaced so the real config can be captured and called.
 */
import NextAuth from 'next-auth';
import type { JWT } from 'next-auth/jwt';

import { resolveAppRole } from '@/lib/app-role';
import '@/pia-auth';

type JwtCallback = (args: { token: JWT }) => Promise<JWT>;
jest.mock('next-auth', () => ({
  __esModule: true,
  default: jest.fn(() => ({ handlers: {} })),
  CredentialsSignin: class extends Error {},
}));
jest.mock('next-auth/providers/credentials', () => ({ __esModule: true, default: (c: unknown) => c }));
jest.mock('jose', () => ({ decodeJwt: jest.fn() }));
jest.mock('@/lib/app-role', () => ({
  ...jest.requireActual('@/lib/app-role'),
  resolveAppRole: jest.fn(),
}));

const config = jest.mocked(NextAuth).mock.calls[0][0] as unknown as { callbacks: { jwt: JwtCallback } };
const jwt = config.callbacks.jwt;

const session = (): JWT => ({
  id: '7',
  accessToken: 'tok',
  accessTokenExpires: Date.now() + 3_600_000,
  is_staff: true,
  is_ops_team: true,
});

const answers = (value: Partial<Awaited<ReturnType<typeof resolveAppRole>>>) =>
  jest.mocked(resolveAppRole).mockResolvedValue({
    role: 'editor',
    piaUserId: '7',
    active: true,
    unavailable: false,
    ...value,
  });

describe('pia-auth role re-check', () => {
  it('takes a removed role away from a session that is already signed in', async () => {
    answers({ role: 'editor' });
    expect(await jwt({ token: session() })).toMatchObject({ is_staff: false, is_ops_team: false });
  });

  it('ends the session of an account PIA switched off', async () => {
    answers({ active: false });
    expect(await jwt({ token: session() })).toMatchObject({ error: 'RefreshAccessTokenError' });
  });

  it('keeps the role already held when nothing can be asked', async () => {
    answers({ unavailable: true });
    expect(await jwt({ token: session() })).toMatchObject({ is_staff: true, is_ops_team: true });
  });
});
