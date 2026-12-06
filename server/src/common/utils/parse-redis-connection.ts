import type { RedisOptions } from 'bullmq';
import Redis from 'ioredis';
import { type DatabaseHost, parseHostList } from '../../postgres-hosts';

const SENTINEL_SCHEME = 'redis-sentinel://';
const DEFAULT_SENTINEL_PORT = 26379;

export interface RedisSentinelTarget {
  sentinels: DatabaseHost[];
  /** The master group name that the sentinels monitor. */
  name: string;
  db?: number;
  username?: string;
  password?: string;
}

/**
 * Reads a URL of the form
 * `redis-sentinel://[[user]:password@]host[:port][,host[:port]]...[/db]?name=<master>`,
 * or returns null for any other URL. The credentials and the database are
 * those of the Redis nodes; the sentinels take no credentials. A sentinel
 * with no port takes 26379.
 */
export function parseRedisSentinelUrl(url: string): RedisSentinelTarget | null {
  if (!url.toLowerCase().startsWith(SENTINEL_SCHEME)) return null;

  const rest = url.slice(SENTINEL_SCHEME.length);
  const queryAt = rest.indexOf('?');
  const query = new URLSearchParams(queryAt === -1 ? '' : rest.slice(queryAt));
  const authority = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const at = authority.lastIndexOf('@');
  const userinfo = at === -1 ? '' : authority.slice(0, at);
  const [hosts = '', database = ''] = authority.slice(at + 1).split('/');
  const name = query.get('name');
  const sentinels = parseHostList(hosts, DEFAULT_SENTINEL_PORT);

  if (!name || sentinels.length === 0) {
    throw new Error(
      'REDIS_URL: a redis-sentinel URL needs at least one sentinel and ?name=<master group>'
    );
  }

  const colon = userinfo.indexOf(':');
  const username = decodeURIComponent(
    colon === -1 ? userinfo : userinfo.slice(0, colon)
  );
  const password =
    colon === -1 ? '' : decodeURIComponent(userinfo.slice(colon + 1));

  return {
    sentinels,
    name,
    ...databaseIndex(database),
    ...(username ? { username } : {}),
    ...(password ? { password } : {})
  };
}

/**
 * Splits a REDIS_URL into the connection options of ioredis, the client of
 * BullMQ. A `redis-sentinel://` URL gives the sentinel options, so the client
 * asks the sentinels for the master and follows a failover.
 */
export function parseRedisConnection(url: string): RedisOptions {
  const sentinel = parseRedisSentinelUrl(url);

  if (sentinel) return { ...sentinel };

  const parsed = new URL(url);

  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    // A logical database in the URL path has to reach the queues too, otherwise
    // they stay on database 0 while the cache and throttler follow the URL.
    ...databaseIndex(parsed.pathname.replace(/^\/+/, '')),
    ...(parsed.username
      ? { username: decodeURIComponent(parsed.username) }
      : {}),
    ...(parsed.password
      ? { password: decodeURIComponent(parsed.password) }
      : {})
  };
}

/**
 * An ioredis client for REDIS_URL. A plain URL keeps the parser of ioredis
 * (TLS for `rediss://`, the query options); a `redis-sentinel://` URL gives
 * the sentinel options.
 */
export function createIoredis(url: string, options: RedisOptions): Redis {
  const sentinel = parseRedisSentinelUrl(url);

  return sentinel
    ? new Redis({ ...sentinel, ...options })
    : new Redis(url, options);
}

function databaseIndex(value: string): { db?: number } {
  const db = value === '' ? NaN : Number(value);

  return Number.isInteger(db) && db >= 0 ? { db } : {};
}
