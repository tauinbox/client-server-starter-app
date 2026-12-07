import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { type LookupFunction, Socket } from 'node:net';
import * as pg from 'pg';

/** The DB_PORT of a server, a script or a migration run that does not set one. */
export const DEFAULT_DB_PORT = 5432;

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

/**
 * A `dns.lookup` that runs one lookup of a name at a time: each caller while
 * it runs gets its answer; `resolve` is `dns.promises.lookup`. Node runs
 * each lookup on one of the 4 threads of its pool. The name of a stopped Postgres container
 * answered `ENOTFOUND` after 3.8 s, so a lookup for each connection attempt
 * filled the threads; a lookup of the standby then waited 47 s in the queue,
 * each connection timed out, and the pools never reached the promoted
 * standby (CI drill of 2026-12-06).
 */
export function createSharedLookup(
  resolve: (
    hostname: string,
    options: LookupAllOptions
  ) => Promise<LookupAddress[]>
): LookupFunction {
  const lookups = new Map<string, Promise<LookupAddress[]>>();

  return (hostname, options, callback) => {
    const key = `${hostname}/${options.family ?? 0}/${options.hints ?? 0}`;
    let pending = lookups.get(key);

    if (!pending) {
      pending = resolve(hostname, { ...options, all: true }).finally(() =>
        lookups.delete(key)
      );
      lookups.set(key, pending);
    }

    pending.then(
      (addresses) => {
        if (options.all) {
          callback(null, addresses);

          return;
        }

        const [{ address, family }] = addresses;

        callback(null, address, family);
      },
      (error: NodeJS.ErrnoException) => callback(error, '')
    );
  };
}

/** The lookup of the host names of each host list pool of this process. */
export const sharedLookup = createSharedLookup(lookup);

/** A socket for pg that resolves the name of its host with `sharedLookup`. */
function sharedLookupSocket(): Socket {
  const socket = new Socket();
  const connect = socket.connect.bind(socket);

  // pg calls connect(port, host) on the socket of its connection.
  return Object.assign(socket, {
    connect: (port: number, host: string) =>
      connect({ port, host, lookup: sharedLookup })
  });
}

/**
 * A `pg` module whose pool connects to the first host of `hosts` that accepts
 * writes, as libpq does with `target_session_attrs=read-write`. pg has no host
 * list. A host that refuses the connection, or that is a standby, moves the
 * pool to the next host, and the pool tries again until each host had one
 * try. A wait for a free slot of the pool is not tried again. Promoting a
 * standby and stopping the old primary is the work of the failover manager:
 * a list with two primaries writes to the first one that answers.
 */
export function hostListDriver(hosts: readonly DatabaseHost[]): typeof pg {
  class HostListPool extends pg.Pool {
    readonly #state: { current: number; moves: number };

    constructor(config: pg.PoolConfig = {}) {
      const state = { current: 0, moves: 0 };
      const slots = new WeakMap<pg.ClientBase, number>();
      const leave = (slot: number) => {
        if (state.current !== slot) return;

        state.current = (slot + 1) % hosts.length;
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
            ...hosts[slot],
            stream: sharedLookupSocket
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
