import type { Server } from 'http';
import {
  DATA_REGIONS,
  ErrorKeys,
  HOME_DATA_REGION,
  REGIONS,
  type DataRegion
} from '@app/shared/constants';
import { createApp } from '../app';
import { createMockInstance, runInInstance } from '../instance';
import { countSseConnections } from '../sse-hub';
import { findUserByEmail, getState } from '../state';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';

const USER_EMAIL = 'user@example.com';
const SEED_PASSWORD = 'Password1';
const [otherRegion] = DATA_REGIONS.filter((r) => r !== HOME_DATA_REGION);

type Running = {
  instance: ReturnType<typeof createMockInstance>;
  server: Server;
  baseUrl: string;
};

const SPA_ORIGIN = 'https://app.example.com';

async function start(region: DataRegion): Promise<Running> {
  const instance = createMockInstance(region);
  const server = await listenOnUnblockedPort(
    createApp({ instance, clientUrl: `${SPA_ORIGIN}/` })
  );

  return { instance, server, baseUrl: baseUrlOf(server) };
}

async function signIn(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: USER_EMAIL, password: SEED_PASSWORD })
  });

  expect(res.status).toBe(200);
  const { tokens } = (await res.json()) as {
    tokens: { access_token: string };
  };

  return tokens.access_token;
}

function getProfile(baseUrl: string, token: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/auth/profile`, {
    headers: { authorization: `Bearer ${token}` }
  });
}

let home: Running;
let other: Running;

beforeEach(async () => {
  home = await start(HOME_DATA_REGION);
  other = await start(otherRegion);
});

afterEach(async () => {
  await Promise.all(
    [home, other].map(
      ({ server }) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
});

describe('mock instances of two regions in one process', () => {
  it('reports the region of each instance', async () => {
    const regions = await Promise.all(
      [home, other].map(async ({ baseUrl }) => {
        const res = await fetch(`${baseUrl}/api/v1/config/region`);
        const { region } = (await res.json()) as { region: string };

        return region;
      })
    );

    expect(regions).toEqual([HOME_DATA_REGION, otherRegion]);
  });

  it('keeps the writes of a request in the store of its instance', async () => {
    await signIn(other.baseUrl);

    const sessionsOf = ({ instance }: Running) =>
      runInInstance(instance, () => getState().refreshSessions.size);

    expect(sessionsOf(other)).toBe(1);
    expect(sessionsOf(home)).toBe(0);
  });

  it('refuses a token of another region, keyless as Passport', async () => {
    const token = await signIn(other.baseUrl);

    expect((await getProfile(other.baseUrl, token)).status).toBe(200);

    const res = await getProfile(home.baseUrl, token);

    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, unknown>;

    expect(body['message']).toBe('Unauthorized');
    expect(body).not.toHaveProperty('errorKey');
  });

  it('registers a stream only in the hub of its instance', async () => {
    const token = await signIn(other.baseUrl);
    const controller = new AbortController();
    const res = await fetch(`${other.baseUrl}/api/v1/notifications/stream`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal
    });

    expect(res.status).toBe(200);

    const userId = runInInstance(
      other.instance,
      () => findUserByEmail(USER_EMAIL)!.id
    );

    expect(
      runInInstance(other.instance, () => countSseConnections(userId))
    ).toBe(1);
    expect(
      runInInstance(home.instance, () => countSseConnections(userId))
    ).toBe(0);
    controller.abort();
  });
});

describe('settings writes on the instance of another region', () => {
  const ADMIN_EMAIL = 'admin@example.com';
  const SETTINGS_ACTIONS = [
    'ROLE_CREATE',
    'RESOURCE_UPDATE',
    'FEATURE_FLAG_CREATE',
    'REGION_STATUS_UPDATE'
  ];

  async function signInAdmin(baseUrl: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: SEED_PASSWORD })
    });
    const { tokens } = (await res.json()) as {
      tokens: { access_token: string };
    };

    return tokens.access_token;
  }

  function writes(
    { instance }: Running,
    region: DataRegion
  ): Array<{ method: string; path: string; body: object }> {
    const [resourceId] = runInInstance(instance, () => [
      ...getState().resources.keys()
    ]);

    return [
      {
        method: 'POST',
        path: '/roles',
        body: { name: `instance-${Date.now()}` }
      },
      {
        method: 'PATCH',
        path: `/rbac/resources/${resourceId}`,
        body: { description: 'Instance probe' }
      },
      {
        method: 'POST',
        path: '/admin/feature-flags',
        body: { key: `instance-${Date.now()}`, enabled: false }
      },
      {
        method: 'PUT',
        path: `/admin/regions/${region}`,
        body: { public: true }
      }
    ];
  }

  function send(
    baseUrl: string,
    {
      token,
      method,
      path,
      body
    }: { token: string; method: string; path: string; body: object }
  ): Promise<Response> {
    return fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
  }

  const settingsAuditRows = ({ instance }: Running) =>
    runInInstance(
      instance,
      () =>
        getState().auditLogs.filter(({ action }) =>
          SETTINGS_ACTIONS.includes(action)
        ).length
    );

  it('refuses each settings write with the read-only key and writes no audit row', async () => {
    const token = await signInAdmin(other.baseUrl);

    for (const write of writes(other, otherRegion)) {
      const res = await send(other.baseUrl, { token, ...write });

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        errorKey: ErrorKeys.REGIONS.SETTINGS_READ_ONLY
      });
    }

    expect(settingsAuditRows(other)).toBe(0);
  });

  it('takes a settings write on the home instance', async () => {
    const token = await signInAdmin(home.baseUrl);
    const [create] = writes(home, otherRegion);
    const res = await send(home.baseUrl, { token, ...create });

    expect(res.status).toBe(201);
    expect(settingsAuditRows(home)).toBe(1);
  });
});

describe('the Origin guard of an instance with an API host of its own', () => {
  function login(baseUrl: string, origin?: string): Promise<Response> {
    return fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(origin && { origin })
      },
      body: JSON.stringify({ email: USER_EMAIL, password: SEED_PASSWORD })
    });
  }

  it('has a region with an API host of its own', () => {
    expect(REGIONS[otherRegion].apiSubdomain).not.toBeNull();
  });

  it.each(['https://other.app.example.com', 'null'])(
    'refuses a POST with the Origin %s, keyless as the server',
    async (origin) => {
      const res = await login(other.baseUrl, origin);

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        statusCode: 403,
        message: 'Origin not allowed'
      });
      expect(res.headers.get('access-control-allow-origin')).toBe(SPA_ORIGIN);
    }
  );

  it('passes a POST from the SPA origin and a POST with no Origin and no cookie', async () => {
    expect((await login(other.baseUrl, SPA_ORIGIN)).status).toBe(200);
    expect((await login(other.baseUrl)).status).toBe(200);
  });

  it('refuses a POST with a cookie and no Origin, as the server', async () => {
    const res = await fetch(`${other.baseUrl}/api/v1/auth/refresh-token`, {
      method: 'POST',
      headers: { cookie: 'refresh_token=any' }
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ message: 'Origin not allowed' });
  });

  it('passes a GET with another Origin', async () => {
    const res = await fetch(`${other.baseUrl}/api/v1/config/region`, {
      headers: { origin: 'https://other.app.example.com' }
    });

    expect(res.status).toBe(200);
  });

  it('keeps the home instance open to any Origin', async () => {
    const res = await login(home.baseUrl, 'https://other.app.example.com');

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'https://other.app.example.com'
    );
  });

  it('refuses to start an instance with an API host of its own without CLIENT_URL', () => {
    expect(() =>
      createApp({ instance: createMockInstance(otherRegion) })
    ).toThrow('CLIENT_URL');
  });
});
