import type { Server } from 'http';
import { ErrorKeys } from '@app/shared/constants';
import type { RegionConfigResponse } from '@app/shared/types';
import { createApp } from '../app';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import { resetState } from '../state';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();

  server = await listenOnUnblockedPort(app);
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
});

async function regionConfig(): Promise<RegionConfigResponse> {
  const res = await fetch(`${baseUrl}/api/v1/config/region`);

  expect(res.status).toBe(200);

  return (await res.json()) as RegionConfigResponse;
}

async function setRuPublic(isPublic: boolean): Promise<void> {
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'admin@example.com',
      password: 'Password1'
    })
  });
  const {
    tokens: { access_token: token }
  } = (await login.json()) as { tokens: { access_token: string } };
  const res = await fetch(`${baseUrl}/api/v1/admin/regions/ru`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ public: isPublic })
  });

  expect(res.status).toBe(200);
}

// Mirrors the region config route of the server.
describe('GET /api/v1/config/region', () => {
  it('answers the intl instance with only the home region public, as production', async () => {
    await expect(regionConfig()).resolves.toEqual({
      region: 'intl',
      publicRegions: ['intl']
    });
  });

  // Mirrors RegionRegistryService of the server.
  it('lists a region that an administrator opens, until it is closed', async () => {
    await setRuPublic(true);
    expect((await regionConfig()).publicRegions).toEqual(['intl', 'ru']);

    await setRuPublic(false);
    expect((await regionConfig()).publicRegions).toEqual(['intl']);
  });
});

describe('the residence refusal follows the registry', () => {
  async function registerRussianResident(): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'resident@example.com',
        password: 'Sunrise-Kettle-19',
        name: 'Region Probe',
        residenceCountry: 'RU'
      })
    });

    expect(res.status).toBe(409);

    return ((await res.json()) as { errorKey: string }).errorKey;
  }

  it('says a region that is not public is not served', async () => {
    await expect(registerRussianResident()).resolves.toBe(
      ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED
    );
  });

  it('names another region once that region is public', async () => {
    await setRuPublic(true);

    await expect(registerRussianResident()).resolves.toBe(
      ErrorKeys.AUTH.RESIDENCE_OTHER_REGION
    );
  });
});
