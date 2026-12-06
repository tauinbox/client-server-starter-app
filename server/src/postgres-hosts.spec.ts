import { createServer } from 'node:net';
import * as pg from 'pg';
import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import {
  createSharedLookup,
  databaseTarget,
  parseHostList
} from './postgres-hosts';

/** Runs a lookup function and resolves with what its callback received. */
function lookupWith(
  lookup: LookupFunction,
  { hostname, all }: { hostname: string; all: boolean }
): Promise<string | LookupAddress[]> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all }, (error, address) =>
      error ? reject(error) : resolve(address)
    );
  });
}

/** A resolver whose answers the test releases, with the count of its calls. */
function heldResolver() {
  const releases: Array<() => void> = [];
  const resolve = jest.fn(
    (hostname: string) =>
      new Promise<LookupAddress[]>((done, fail) => {
        releases.push(() =>
          hostname === 'gone'
            ? fail(Object.assign(new Error('gone'), { code: 'ENOTFOUND' }))
            : done([
                { address: '10.0.0.1', family: 4 },
                { address: '10.0.0.2', family: 4 }
              ])
        );
      })
  );

  return { resolve, release: () => releases.splice(0).forEach((r) => r()) };
}

/** A port that refuses connections: a server takes it, then closes. */
async function closedPort(): Promise<number> {
  const server = createServer();

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  await new Promise<void>((resolve) => server.close(() => resolve()));

  return port;
}

describe('parseHostList', () => {
  it.each([
    ['db', [{ host: 'db', port: 5432 }]],
    [
      'db-a, db-b:5433,',
      [
        { host: 'db-a', port: 5432 },
        { host: 'db-b', port: 5433 }
      ]
    ],
    [
      '[::1]:5434,[fd00::2]',
      [
        { host: '::1', port: 5434 },
        { host: 'fd00::2', port: 5432 }
      ]
    ],
    ['::1', [{ host: '::1', port: 5432 }]],
    ['', []]
  ])('splits %j', (value, hosts) => {
    expect(parseHostList(value, 5432)).toEqual(hosts);
  });
});

describe('createSharedLookup', () => {
  it('runs one lookup of a name for the callers that ask while it runs', async () => {
    const { resolve, release } = heldResolver();
    const lookup = createSharedLookup(resolve);

    const answers = Promise.all([
      lookupWith(lookup, { hostname: 'db', all: false }),
      lookupWith(lookup, { hostname: 'db', all: true }),
      lookupWith(lookup, { hostname: 'db', all: false })
    ]);

    release();

    expect(await answers).toEqual([
      '10.0.0.1',
      [
        { address: '10.0.0.1', family: 4 },
        { address: '10.0.0.2', family: 4 }
      ],
      '10.0.0.1'
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('looks the name up again after the lookup ended, and each name apart', async () => {
    const { resolve, release } = heldResolver();
    const lookup = createSharedLookup(resolve);

    const first = lookupWith(lookup, { hostname: 'db', all: false });
    const other = lookupWith(lookup, { hostname: 'db-replica', all: false });

    release();
    await Promise.all([first, other]);

    const again = lookupWith(lookup, { hostname: 'db', all: false });

    release();
    await again;

    expect(resolve.mock.calls.map(([hostname]) => hostname)).toEqual([
      'db',
      'db-replica',
      'db'
    ]);
  });

  it('gives the error of the lookup to each caller', async () => {
    const { resolve, release } = heldResolver();
    const lookup = createSharedLookup(resolve);

    const answers = Promise.allSettled([
      lookupWith(lookup, { hostname: 'gone', all: false }),
      lookupWith(lookup, { hostname: 'gone', all: false })
    ]);

    release();

    const codes = (await answers).map((answer) =>
      answer.status === 'rejected'
        ? (answer.reason as NodeJS.ErrnoException).code
        : 'resolved'
    );

    expect(codes).toEqual(['ENOTFOUND', 'ENOTFOUND']);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});

describe('databaseTarget', () => {
  it('keeps the pg module for one host', () => {
    expect(databaseTarget('db:6432', 5432)).toEqual({
      host: 'db',
      port: 6432,
      driver: undefined
    });
  });

  it('keeps an empty value, so pg takes its default host', () => {
    expect(databaseTarget('', 5432)).toEqual({
      host: '',
      port: 5432,
      driver: undefined
    });
  });

  it('gives a list its own pool and keeps the rest of the pg module', () => {
    const { host, driver } = databaseTarget('db-a,db-b', 5432);

    expect(host).toBe('db-a,db-b');
    expect(driver?.Pool).not.toBe(pg.Pool);
    expect(driver?.types).toBe(pg.types);
    expect(driver?.defaults).toBe(pg.defaults);
  });

  it('tries each host of the list once, then fails with the last refusal', async () => {
    const [first, second] = [await closedPort(), await closedPort()];
    const { driver } = databaseTarget(
      `127.0.0.1:${first},127.0.0.1:${second}`,
      5432
    );

    if (!driver) throw new Error('a list of two hosts has a driver');

    const pool = new driver.Pool({
      user: 'nobody',
      password: 'unused',
      connectionTimeoutMillis: 2000
    });

    try {
      await expect(pool.connect()).rejects.toMatchObject({
        code: 'ECONNREFUSED',
        port: second
      });
    } finally {
      await pool.end();
    }
  });
});
