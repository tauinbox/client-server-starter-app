import { randomUUID } from 'crypto';
import {
  DATA_REGIONS,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';
import { hashPassword } from '../src/common/utils/password-hash';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import { User } from '../src/modules/users/entities/user.entity';
import {
  type RegionTopology,
  startRegionTopology,
  topologyAvailable
} from './region-topology';

// The name puts the suite in the Redis-backed step of CI, which selects the
// suites by it: a production node refuses to start without Redis.
const runWithRedis = topologyAvailable() ? describe : describe.skip;

const PASSWORD = 'Topology-Probe-7319';

function poolUrl(topology: RegionTopology, region: DataRegion): string {
  return `http://127.0.0.1:${topology.pools[region].server.port}/api/v1`;
}

// Each test sends its own client address, so the login throttle of one test
// does not reach the next one.
let clientAddress = 10;

function nextClientAddress(): string {
  clientAddress += 1;

  return `198.51.100.${clientAddress}`;
}

runWithRedis('the regions topology (e2e)', () => {
  let topology: RegionTopology;

  beforeAll(async () => {
    topology = await startRegionTopology();
  }, 240000);

  afterAll(async () => {
    await topology?.stop();
  }, 60000);

  /**
   * The access token of an account from the pool of `region`. The same account,
   * with the same id, is in the regional database of every region, so only the
   * region of the token can make another pool refuse it.
   */
  async function signIn(region: DataRegion): Promise<string> {
    const email = `topology-${region}-${Date.now()}@example.com`;
    const { hash, version } = await hashPassword(PASSWORD);
    const account = {
      id: randomUUID(),
      email,
      name: 'Topology Probe',
      password: hash,
      passwordHashVersion: version,
      isEmailVerified: true
    };

    for (const pool of Object.values(topology.pools)) {
      const users = pool.admin.getRepository(User);

      await users.save(users.create(account));
    }

    const response = await fetch(`${poolUrl(topology, region)}/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextClientAddress()
      },
      body: JSON.stringify({ email, password: PASSWORD })
    });
    const body = (await response.json()) as {
      tokens?: { access_token?: string };
    };
    const token = body.tokens?.access_token;

    if (response.status !== 200 || !token) {
      throw new Error(
        `sign-in on ${region} answered ${response.status}: ${JSON.stringify(body)}`
      );
    }

    // The session row too: a pool also refuses a token whose session it does
    // not hold, and that check would hide a missing region check.
    const sessions = await topology.pools[region].admin
      .getRepository(RefreshToken)
      .findBy({ userId: account.id });

    expect(sessions).toHaveLength(1);

    for (const pool of Object.values(topology.pools)) {
      if (pool.region !== region) {
        await pool.admin.getRepository(RefreshToken).save(sessions);
      }
    }

    return token;
  }

  function profileStatus(region: DataRegion, token: string): Promise<number> {
    return fetch(`${poolUrl(topology, region)}/auth/profile`, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-forwarded-for': nextClientAddress()
      }
    }).then((response) => response.status);
  }

  it('runs one pool for each region of the code', () => {
    expect(Object.keys(topology.pools).toSorted()).toEqual(
      [...DATA_REGIONS].toSorted()
    );
    expect(DATA_REGIONS).toContain(HOME_DATA_REGION);
  });

  it.each(DATA_REGIONS.map((region) => [region, region]))(
    'accepts a token of %s only on the pool of %s',
    async (region) => {
      const token = await signIn(region);

      for (const other of DATA_REGIONS) {
        await expect(profileStatus(other, token)).resolves.toBe(
          other === region ? 200 : 401
        );
      }
    }
  );
});
