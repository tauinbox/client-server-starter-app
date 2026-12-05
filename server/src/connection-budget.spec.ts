import type { DataSource } from 'typeorm';
import {
  assertConnectionBudget,
  connectionDemand,
  CONNECTION_RESERVE,
  readCount
} from './connection-budget';

type BudgetSource = Pick<DataSource, 'query' | 'options'>;

function fakeServer(
  available: number,
  { host = 'db', port = 5432 }: { host?: string; port?: number } = {}
): BudgetSource & { query: jest.Mock } {
  return {
    options: { type: 'postgres', host, port },
    query: jest.fn().mockResolvedValue([{ available }])
  };
}

describe('connection budget', () => {
  describe('connectionDemand', () => {
    it('counts one node of a rolling deploy and the reserve on a shared server', () => {
      expect(
        connectionDemand({ nodes: 2, poolMax: 10, sharedServer: true })
      ).toEqual([
        {
          sources: ['regional', 'settings'],
          connections: 3 * 10 + CONNECTION_RESERVE
        }
      ]);
    });

    it('gives each server the share of its own pool when the servers differ', () => {
      expect(
        connectionDemand({ nodes: 1, poolMax: 10, sharedServer: false })
      ).toEqual([
        { sources: ['regional'], connections: 2 * 8 + CONNECTION_RESERVE },
        { sources: ['settings'], connections: 2 * 2 + CONNECTION_RESERVE }
      ]);
    });
  });

  describe('readCount', () => {
    const option = { key: 'SERVER_NODES', fallback: 1, min: 1 };

    it.each([
      [undefined, 1],
      ['', 1],
      ['3', 3]
    ])('reads %p as %p', (raw, expected) => {
      expect(readCount({ SERVER_NODES: raw }, option)).toBe(expected);
    });

    it.each(['0', '1.5', 'two'])('refuses %p', (raw) => {
      expect(() => readCount({ SERVER_NODES: raw }, option)).toThrow(
        'SERVER_NODES must be an integer of at least 1'
      );
    });
  });

  describe('assertConnectionBudget', () => {
    it('passes when the shared server holds every pool, a rolling node and the reserve', async () => {
      const server = fakeServer(25);

      await expect(
        assertConnectionBudget(
          { regional: server, settings: fakeServer(0) },
          { SERVER_NODES: '1', DB_POOL_MAX: '10' }
        )
      ).resolves.toBeUndefined();
      expect(server.query).toHaveBeenCalledTimes(1);
    });

    it('refuses the boot with the numbers when one connection is missing', async () => {
      await expect(
        assertConnectionBudget(
          { regional: fakeServer(24), settings: fakeServer(0) },
          { SERVER_NODES: '1', DB_POOL_MAX: '10' }
        )
      ).rejects.toThrow(
        'The database server of the regional and settings data source allows 24 connections, and the pool needs 25'
      );
    });

    it('checks each server when the settings have a server of their own', async () => {
      const regional = fakeServer(21);
      const settings = fakeServer(8, { host: 'settings-db' });

      await expect(
        assertConnectionBudget(
          { regional, settings },
          { SERVER_NODES: '1', DB_POOL_MAX: '10' }
        )
      ).rejects.toThrow(
        'The database server of the settings data source allows 8 connections, and the pool needs 9'
      );
      expect(regional.query).toHaveBeenCalledTimes(1);
    });

    it('uses the defaults when the settings are absent', async () => {
      await expect(
        assertConnectionBudget(
          { regional: fakeServer(24), settings: fakeServer(0) },
          {}
        )
      ).rejects.toThrow('SERVER_NODES=1 plus one node of a rolling deploy');
    });
  });
});
