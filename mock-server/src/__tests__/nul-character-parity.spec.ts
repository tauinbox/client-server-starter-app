// Parity with server/test/nul-character.e2e-spec.ts.

import type { Server } from 'http';
import { CLIENT_ERROR_REPORT_PATH, ErrorKeys } from '@app/shared/constants';
import { createApp } from '../app';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import { resetState } from '../state';

const text = 'a\u0000b';
const password = 'Lantern-Orchard-47';
const account = {
  email: 'nul-character@example.com',
  password,
  name: 'Nul Character',
  residenceCountry: 'DE'
};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = await listenOnUnblockedPort(createApp());
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
});

function post(path: string, body: object, token?: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` })
    },
    body: JSON.stringify(body)
  });
}

async function adminToken(): Promise<string> {
  const res = await post('/api/v1/auth/login', {
    email: 'admin@example.com',
    password: 'Password1'
  });
  const { tokens } = (await res.json()) as {
    tokens: { access_token: string };
  };

  return tokens.access_token;
}

async function expectRefused(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({
    message: 'Invalid input format',
    errorKey: ErrorKeys.DB.INVALID_INPUT
  });
}

describe('a NUL character in a request (server parity)', () => {
  it.each(['q', 'requestId'])(
    'refuses it in the list param %s',
    async (name) => {
      const res = await fetch(
        `${baseUrl}/api/v1/admin/error-tracking/issues?${name}=a%00b`,
        { headers: { authorization: `Bearer ${await adminToken()}` } }
      );

      await expectRefused(res);
    }
  );

  it('refuses it in the name of a registration', async () => {
    await expectRefused(
      await post('/api/v1/auth/register', { ...account, name: text })
    );
  });

  it('refuses it in the email of a login', async () => {
    await expectRefused(
      await post('/api/v1/auth/login', {
        email: `${text}@example.com`,
        password
      })
    );
  });

  it('refuses it in the payload of a feature flag rule', async () => {
    await expectRefused(
      await post(
        '/api/v1/admin/feature-flags',
        {
          key: 'nul-character',
          rules: [
            {
              effect: 'include',
              payload: {
                type: 'attribute',
                field: 'email',
                op: 'eq',
                value: text
              }
            }
          ]
        },
        await adminToken()
      )
    );
  });

  it('accepts it in a password, which is stored as a hash', async () => {
    const res = await post('/api/v1/auth/register', {
      ...account,
      password: `${password}${text}`
    });

    expect(res.status).toBe(201);
  });

  it('accepts it in an error report', async () => {
    const res = await post(CLIENT_ERROR_REPORT_PATH, {
      reports: [
        {
          type: 'TypeError',
          message: text,
          frames: [],
          breadcrumbs: [],
          page: '/',
          release: 'nul-character',
          occurredAt: '2026-12-16T10:00:00.000Z',
          windowWidth: 1440,
          windowHeight: 900,
          language: text,
          online: true
        }
      ]
    });

    expect(res.status).toBe(204);
  });
});
