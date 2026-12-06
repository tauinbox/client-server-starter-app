import {
  parseRedisConnection,
  parseRedisSentinelUrl
} from './parse-redis-connection';

describe('parseRedisSentinelUrl', () => {
  it('returns null for a plain Redis URL', () => {
    expect(parseRedisSentinelUrl('redis://localhost:6379')).toBeNull();
    expect(parseRedisSentinelUrl('rediss://cache.internal')).toBeNull();
  });

  it('reads the sentinels, the master group, the database and the credentials', () => {
    expect(
      parseRedisSentinelUrl(
        'redis-sentinel://user:p%40ss@sentinel-a,sentinel-b:26380,[::1]:26381/3?name=nexus'
      )
    ).toEqual({
      sentinels: [
        { host: 'sentinel-a', port: 26379 },
        { host: 'sentinel-b', port: 26380 },
        { host: '::1', port: 26381 }
      ],
      name: 'nexus',
      db: 3,
      username: 'user',
      password: 'p@ss'
    });
  });

  it('takes a password with no user name', () => {
    expect(
      parseRedisSentinelUrl('redis-sentinel://:secret@sentinel?name=nexus')
    ).toEqual({
      sentinels: [{ host: 'sentinel', port: 26379 }],
      name: 'nexus',
      password: 'secret'
    });
  });

  it.each([
    'redis-sentinel://sentinel-a:26379',
    'redis-sentinel://sentinel-a?name=',
    'redis-sentinel://?name=nexus'
  ])('refuses %s, which has no master group or no sentinel', (url) => {
    expect(() => parseRedisSentinelUrl(url)).toThrow(
      'a redis-sentinel URL needs at least one sentinel and ?name=<master group>'
    );
  });
});

describe('parseRedisConnection', () => {
  it('splits host and port', () => {
    expect(parseRedisConnection('redis://localhost:6379')).toEqual({
      host: 'localhost',
      port: 6379
    });
  });

  it('defaults the port when the URL omits it', () => {
    expect(parseRedisConnection('redis://cache.internal')).toEqual({
      host: 'cache.internal',
      port: 6379
    });
  });

  it('decodes credentials', () => {
    expect(
      parseRedisConnection('rediss://user:p%40ss@cache.internal:6380')
    ).toEqual({
      host: 'cache.internal',
      port: 6380,
      username: 'user',
      password: 'p@ss'
    });
  });

  it('carries the logical database from the URL path', () => {
    expect(parseRedisConnection('redis://localhost:6379/15')).toEqual({
      host: 'localhost',
      port: 6379,
      db: 15
    });
  });

  it('gives the sentinel options for a redis-sentinel URL', () => {
    expect(
      parseRedisConnection('redis-sentinel://:secret@s1,s2/1?name=nexus')
    ).toEqual({
      sentinels: [
        { host: 's1', port: 26379 },
        { host: 's2', port: 26379 }
      ],
      name: 'nexus',
      db: 1,
      password: 'secret'
    });
  });

  it('omits the database when the path is empty or not an index', () => {
    expect(parseRedisConnection('redis://localhost:6379')).not.toHaveProperty(
      'db'
    );
    expect(parseRedisConnection('redis://localhost:6379/')).not.toHaveProperty(
      'db'
    );
    expect(
      parseRedisConnection('redis://localhost:6379/queue')
    ).not.toHaveProperty('db');
  });
});
