import { createServer } from 'node:net';
import * as pg from 'pg';
import {
  databaseTarget,
  HOST_RETRY_AFTER_MS,
  nextHost,
  parseHostList
} from './postgres-hosts';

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

describe('nextHost', () => {
  const now = 100_000;
  const recent = now - 1;
  const old = now - HOST_RETRY_AFTER_MS;
  const never = Number.NEGATIVE_INFINITY;

  it('takes the next host when it has not failed', () => {
    expect(nextHost([now, never, never], { from: 0, now })).toBe(1);
  });

  it('takes a host whose failure is older than the retry time', () => {
    expect(nextHost([now, old], { from: 0, now })).toBe(1);
  });

  it('skips a host that failed a moment ago', () => {
    expect(nextHost([now, recent, never], { from: 0, now })).toBe(2);
    expect(nextHost([never, recent, now], { from: 2, now })).toBe(0);
  });

  it('takes the host with the oldest failure when each host failed a moment ago', () => {
    expect(nextHost([now - 300, now], { from: 1, now })).toBe(0);
    expect(nextHost([now - 100, now - 300, now], { from: 2, now })).toBe(1);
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
