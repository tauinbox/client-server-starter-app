import type { DataSource } from 'typeorm';
import { splitPoolMax } from './data-sources';
import {
  DEFAULT_DB_POOL_MAX,
  DEFAULT_SERVER_NODES,
  MIN_DB_POOL_MAX
} from './pool-settings';

/**
 * Connections kept free beyond the pools of the nodes: the boot steps of one
 * starting node (the pool lock and the migrations) and one administrator
 * session (a backup, a psql shell).
 */
export const CONNECTION_RESERVE = 5;

type SourceName = 'regional' | 'settings';

export interface ServerDemand {
  sources: SourceName[];
  connections: number;
}

/**
 * The connections that each database server must allow. A rolling deploy
 * starts one node more than SERVER_NODES before it stops an old node, so the
 * demand counts that node too. When both data sources use one server, one
 * entry holds the two pools of each node.
 */
export function connectionDemand({
  nodes,
  poolMax,
  sharedServer
}: {
  nodes: number;
  poolMax: number;
  sharedServer: boolean;
}): ServerDemand[] {
  const running = nodes + 1;

  if (sharedServer) {
    return [
      {
        sources: ['regional', 'settings'],
        connections: running * poolMax + CONNECTION_RESERVE
      }
    ];
  }

  const pools = splitPoolMax(poolMax);

  return (['regional', 'settings'] as const).map((source) => ({
    sources: [source],
    connections: running * pools[source] + CONNECTION_RESERVE
  }));
}

/** Reads a positive integer setting; an absent or empty value takes the default. */
export function readCount(
  env: Readonly<Record<string, string | undefined>>,
  { key, fallback, min }: { key: string; fallback: number; min: number }
): number {
  const raw = env[key];

  if (raw === undefined || raw.trim() === '') return fallback;

  const value = Number(raw);

  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${key} must be an integer of at least ${min}: ${raw}`);
  }

  return value;
}

/** The connections that a client other than a superuser can open. */
async function availableConnections(
  source: Pick<DataSource, 'query'>
): Promise<number> {
  const [row] = await source.query<{ available: number }[]>(
    `SELECT current_setting('max_connections')::int
          - current_setting('superuser_reserved_connections')::int
          - COALESCE(current_setting('reserved_connections', true), '0')::int
            AS available`
  );

  return Number(row.available);
}

function serverKey(source: Pick<DataSource, 'options'>): string {
  const { options } = source;

  return 'host' in options ? `${options.host}:${options.port}` : '';
}

/**
 * Refuses the boot when the database servers cannot hold the pools of every
 * node of the pool, one node of a rolling deploy and the reserve. A pool past
 * max_connections fails requests at random under load; this check fails one
 * deploy with the numbers instead.
 */
export async function assertConnectionBudget(
  sources: Record<SourceName, Pick<DataSource, 'query' | 'options'>>,
  env: Readonly<Record<string, string | undefined>>
): Promise<void> {
  const nodes = readCount(env, {
    key: 'SERVER_NODES',
    fallback: DEFAULT_SERVER_NODES,
    min: 1
  });
  const poolMax = readCount(env, {
    key: 'DB_POOL_MAX',
    fallback: DEFAULT_DB_POOL_MAX,
    min: MIN_DB_POOL_MAX
  });
  const demand = connectionDemand({
    nodes,
    poolMax,
    sharedServer: serverKey(sources.regional) === serverKey(sources.settings)
  });

  for (const { sources: names, connections } of demand) {
    const available = await availableConnections(sources[names[0]]);

    if (connections > available) {
      throw new Error(
        `The database server of the ${names.join(' and ')} data source allows ` +
          `${available} connections, and the pool needs ${connections}: ` +
          `SERVER_NODES=${nodes} plus one node of a rolling deploy, ` +
          `DB_POOL_MAX=${poolMax}, reserve ${CONNECTION_RESERVE}. Raise ` +
          'max_connections, or lower DB_POOL_MAX or SERVER_NODES.'
      );
    }
  }
}
