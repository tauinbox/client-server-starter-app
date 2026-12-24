import type { Server } from 'http';
import type { UserNotificationContent } from '@app/shared/types';
import { createApp } from '../app';
import { MOCK_TOTP_CODE } from '../constants';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import {
  addOAuthAccounts,
  findUserByEmail,
  getState,
  resetState
} from '../state';

let server: Server;
let baseUrl: string;

const USER_EMAIL = 'user@example.com';
const ADMIN_EMAIL = 'admin@example.com';
const SEED_PASSWORD = 'Password1';
const NEW_PASSWORD = 'Recovered-Kestrel-42';

let userId: string;

beforeAll(async () => {
  server = await listenOnUnblockedPort(createApp());
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
  userId = findUserByEmail(USER_EMAIL)!.id;
});

async function send(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  { body = {}, token }: { body?: object; token?: string } = {}
): Promise<unknown> {
  const res = await fetch(`${baseUrl}/api/v1/${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });

  expect(res.status).toBe(200);

  return res.json();
}

async function tokenOf(email: string): Promise<string> {
  const { tokens } = (await send('POST', 'auth/login', {
    body: { email, password: SEED_PASSWORD }
  })) as { tokens: { access_token: string } };

  return tokens.access_token;
}

function linkGoogle(): void {
  addOAuthAccounts(userId, [
    {
      provider: 'google',
      providerId: 'google-owner',
      createdAt: new Date().toISOString()
    }
  ]);
}

/** The stored content only, so an extra payload field fails the test. */
function notices(): UserNotificationContent[] {
  return [...getState().userNotifications.values()].map((notice) => {
    expect(notice.userId).toBe(userId);

    const { kind, payload } = notice;

    return { kind, payload } as UserNotificationContent;
  });
}

describe('a change of a credential or a sign-in method stores a notice', () => {
  it('password on the profile page', async () => {
    await send('PATCH', 'auth/profile', {
      token: await tokenOf(USER_EMAIL),
      body: { password: NEW_PASSWORD, currentPassword: SEED_PASSWORD }
    });

    expect(notices()).toEqual([
      { kind: 'password_changed', payload: { source: 'self' } }
    ]);
  });

  it('password reset, which also removes the linked provider', async () => {
    linkGoogle();
    await send('POST', 'auth/forgot-password', { body: { email: USER_EMAIL } });
    const [token] = [...getState().passwordResetTokens.keys()];

    await send('POST', 'auth/reset-password', {
      body: { token, password: NEW_PASSWORD }
    });

    expect(notices()).toEqual([
      { kind: 'password_changed', payload: { source: 'reset' } },
      {
        kind: 'provider_unlinked',
        payload: { provider: 'google', source: 'reset' }
      }
    ]);
  });

  it('email change that the owner confirms', async () => {
    await send('POST', 'auth/profile/email/initiate', {
      token: await tokenOf(USER_EMAIL),
      body: { newEmail: 'moved@example.com', currentPassword: SEED_PASSWORD }
    });
    expect(notices()).toEqual([]);
    const [token] = [...getState().pendingEmailTokens.keys()];

    await send('POST', 'auth/profile/email/confirm', { body: { token } });

    expect(notices()).toEqual([
      { kind: 'email_changed', payload: { source: 'self' } }
    ]);
  });

  it('password and email that an administrator sets', async () => {
    linkGoogle();
    await send('PATCH', `users/${userId}`, {
      token: await tokenOf(ADMIN_EMAIL),
      body: {
        password: NEW_PASSWORD,
        email: 'moved@example.com',
        currentPassword: SEED_PASSWORD
      }
    });

    expect(notices()).toEqual([
      { kind: 'password_changed', payload: { source: 'admin' } },
      { kind: 'email_changed', payload: { source: 'admin' } },
      {
        kind: 'provider_unlinked',
        payload: { provider: 'google', source: 'admin' }
      }
    ]);
  });

  it('provider that the owner removes', async () => {
    linkGoogle();
    await send('DELETE', 'auth/oauth/accounts/google', {
      token: await tokenOf(USER_EMAIL),
      body: { currentPassword: SEED_PASSWORD }
    });

    expect(notices()).toEqual([
      {
        kind: 'provider_unlinked',
        payload: { provider: 'google', source: 'self' }
      }
    ]);
  });

  it('two-factor on, new recovery codes, and off', async () => {
    const token = await tokenOf(USER_EMAIL);
    const body = { currentPassword: SEED_PASSWORD };

    await send('POST', 'auth/mfa/setup', { token, body });
    expect(notices()).toEqual([]);
    await send('POST', 'auth/mfa/enable', {
      token,
      body: { code: MOCK_TOTP_CODE }
    });
    await send('POST', 'auth/mfa/recovery-codes', { token, body });
    await send('POST', 'auth/mfa/disable', { token, body });

    expect(notices()).toEqual([
      { kind: 'mfa_enabled', payload: {} },
      { kind: 'mfa_recovery_codes_replaced', payload: {} },
      { kind: 'mfa_disabled', payload: { source: 'self' } }
    ]);
  });

  it('two-factor that an administrator resets', async () => {
    Object.assign(findUserByEmail(USER_EMAIL)!, {
      totpSecret: 'secret',
      totpEnabledAt: new Date().toISOString()
    });
    await send('POST', `users/${userId}/mfa/reset`, {
      token: await tokenOf(ADMIN_EMAIL),
      body: { currentPassword: SEED_PASSWORD }
    });

    expect(notices()).toEqual([
      { kind: 'mfa_disabled', payload: { source: 'admin' } }
    ]);
  });

  it('country of residence, and none for the same country', async () => {
    const token = await tokenOf(USER_EMAIL);
    const change = (residenceCountry: string) =>
      send('PATCH', 'auth/profile/residence', {
        token,
        body: { residenceCountry, currentPassword: SEED_PASSWORD }
      });

    await change(findUserByEmail(USER_EMAIL)!.residenceCountry!);
    expect(notices()).toEqual([]);

    await change('FR');
    expect(notices()).toEqual([{ kind: 'residence_changed', payload: {} }]);
  });
});
