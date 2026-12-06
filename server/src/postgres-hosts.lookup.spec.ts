import { Socket } from 'node:net';
import * as pg from 'pg';
import { databaseTarget } from './postgres-hosts';

describe('the sockets of a host list pool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('resolve the host name with a lookup of their own', async () => {
    const connect = jest.spyOn(Socket.prototype, 'connect');
    const { driver = pg } = databaseTarget('localhost:1,localhost:2', 5432);
    const pool = new driver.Pool({ connectionTimeoutMillis: 2000 });

    await expect(pool.connect()).rejects.toMatchObject({
      code: 'ECONNREFUSED'
    });
    await pool.end();

    const [[first]] = connect.mock.calls;

    expect(first).toMatchObject({ host: 'localhost', port: 1 });
    expect(typeof (first as { lookup?: unknown }).lookup).toBe('function');
  });
});
