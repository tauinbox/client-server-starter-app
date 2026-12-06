import * as pg from 'pg';

export interface DatabaseHost {
  host: string;
  port: number;
}

export interface DatabaseTarget extends DatabaseHost {
  /** The `pg` module of a host list; undefined keeps the module that TypeORM loads. */
  driver: typeof pg | undefined;
}

type ConnectCallback = (err: Error | null, client?: pg.Client) => void;

type PoolConnectCallback = (
  err: Error | undefined,
  client: pg.PoolClient | undefined,
  done: (release?: boolean | Error) => void
) => void;

const ENTRY =
  /^\[(?<bracketed>[^\]]+)\](?::(?<bracketedPort>\d+))?$|^(?<name>[^:]+)(?::(?<port>\d+))?$/;

/**
 * Splits a host value such as `db-a,db-b:5433,[::1]:5434` into its hosts. An
 * entry with no port takes `defaultPort`; a bare IPv6 address is one host.
 */
export function parseHostList(
  value: string,
  defaultPort: number
): DatabaseHost[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const groups = ENTRY.exec(entry)?.groups;
      const port = groups?.['bracketedPort'] ?? groups?.['port'];

      return {
        host: groups?.['bracketed'] ?? groups?.['name'] ?? entry,
        port: port ? Number(port) : defaultPort
      };
    });
}

/** A host that failed less than this long ago is skipped while another host has not. */
export const HOST_RETRY_AFTER_MS = 10_000;

/**
 * The host that a pool takes after host `from` failed: the next host in list
 * order that has not failed for `HOST_RETRY_AFTER_MS`, else the host whose
 * last failure is the oldest. `failedAt` holds the time of the last failure
 * of each host on a monotonic clock. The oldest failure, and not the next
 * index, decides when every host failed: while the name of a stopped host
 * resolves slowly, the lookups of the connections to it fill the thread pool
 * of Node, and a connection to the next host times out in that queue. A
 * rotation by index went back to the stopped host each time and never left
 * the loop (CI drill of 2026-12-06).
 */
export function nextHost(
  failedAt: readonly number[],
  { from, now }: { from: number; now: number }
): number {
  for (let step = 1; step < failedAt.length; step += 1) {
    const host = (from + step) % failedAt.length;

    if (now - failedAt[host] >= HOST_RETRY_AFTER_MS) return host;
  }

  return failedAt.indexOf(Math.min(...failedAt));
}

/**
 * A `pg` module whose pool connects to the first host of `hosts` that accepts
 * writes, as libpq does with `target_session_attrs=read-write`. pg has no host
 * list. A host that refuses the connection, or that is a standby, moves the
 * pool to another host (`nextHost`), and the pool tries again until each host
 * had one try. A wait for a free slot of the pool is not tried again.
 * Promoting a standby and stopping the old primary is the work of the
 * failover manager: a list with two primaries writes to the first one that
 * answers.
 */
export function hostListDriver(hosts: readonly DatabaseHost[]): typeof pg {
  class HostListPool extends pg.Pool {
    readonly #state: { current: number; moves: number };

    constructor(config: pg.PoolConfig = {}) {
      const state = { current: 0, moves: 0 };
      const failedAt = hosts.map(() => Number.NEGATIVE_INFINITY);
      const slots = new WeakMap<pg.ClientBase, number>();
      const leave = (slot: number) => {
        const now = performance.now();

        failedAt[slot] = now;

        if (state.current !== slot) return;

        const next = nextHost(failedAt, { from: slot, now });

        if (next === slot) return;

        state.current = next;
        state.moves += 1;
      };

      class HostClient extends pg.Client {
        readonly #slot: number;

        constructor(clientConfig: pg.ClientConfig = {}) {
          const slot = state.current;

          // pg-pool keeps the password as a property that a spread does not copy.
          super({
            ...clientConfig,
            password: clientConfig.password,
            ...hosts[slot]
          });
          this.#slot = slot;
          slots.set(this, slot);
        }

        override connect(): Promise<pg.Client>;
        override connect(callback: ConnectCallback): void;
        override connect(
          callback?: ConnectCallback
        ): Promise<pg.Client> | void {
          const connecting = super.connect().catch((error: unknown) => {
            leave(this.#slot);
            throw error;
          });

          if (!callback) return connecting;

          connecting.then(
            (client) => callback(null, client),
            (error: Error) => callback(error)
          );
        }
      }

      super({
        ...config,
        password: config.password,
        Client: HostClient,
        // eslint-disable-next-line @typescript-eslint/no-misused-promises -- pg-pool awaits the promise of onConnect and refuses the client when it rejects; @types/pg declares a void return.
        onConnect: async (client) => {
          const [{ transaction_read_only: readOnly }] = (
            await client.query<{ transaction_read_only: string }>(
              'SHOW transaction_read_only'
            )
          ).rows;

          if (readOnly === 'on') {
            const slot = slots.get(client) ?? state.current;
            const { host, port } = hosts[slot];

            leave(slot);
            throw new Error(
              `The database host ${host}:${port} accepts no writes`
            );
          }
        }
      });
      this.#state = state;
    }

    override connect(): Promise<pg.PoolClient>;
    override connect(callback: PoolConnectCallback): void;
    override connect(
      callback?: PoolConnectCallback
    ): Promise<pg.PoolClient> | void {
      const connecting = this.#connectAny();

      if (!callback) return connecting;

      connecting.then(
        (client) =>
          callback(undefined, client, (release) => client.release(release)),
        (error: Error) => callback(error, undefined, () => undefined)
      );
    }

    async #connectAny(): Promise<pg.PoolClient> {
      for (let left = hosts.length; ; left -= 1) {
        const before = this.#state.moves;

        try {
          return await super.connect();
        } catch (error) {
          if (this.#state.moves === before || left <= 1) throw error;
        }
      }
    }
  }

  return { ...pg, Pool: HostListPool };
}

/**
 * The connection keys of a host value: one host keeps the `pg` module that
 * TypeORM loads, and a list of two or more hosts gets `hostListDriver`. `host`
 * keeps the whole value, so two data sources on the same list compare equal.
 */
export function databaseTarget(
  value: string,
  defaultPort: number
): DatabaseTarget {
  const hosts = parseHostList(value, defaultPort);

  if (hosts.length < 2) {
    const [single] = hosts;

    return {
      host: single?.host ?? value,
      port: single?.port ?? defaultPort,
      driver: undefined
    };
  }

  return { host: value, port: defaultPort, driver: hostListDriver(hosts) };
}
