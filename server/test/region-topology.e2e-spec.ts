import { randomUUID } from 'crypto';
import { setTimeout as pause } from 'timers/promises';
import { DataSource } from 'typeorm';
import {
  DATA_REGIONS,
  HOME_DATA_REGION,
  REGIONS,
  type DataRegion
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { hashPassword } from '../src/common/utils/password-hash';
import {
  sourceLogin,
  sourceSchema,
  type SourceKind
} from '../src/database-roles';
import { SETTINGS_MIGRATIONS_TABLE } from '../src/migration-sets';
import { settingsMigrations } from '../src/postgres.config';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import { SETTINGS_POLL_INTERVAL_MS } from '../src/modules/core/settings-change-log/settings-change-log.service';
import { FLAGS_BROADCAST_COALESCE_MS } from '../src/modules/feature-flags/listeners/feature-flag-changed.listener';
import { FeatureFlagRuleUser } from '../src/modules/feature-flags/entities/feature-flag-rule-user.entity';
import { UserRole } from '../src/modules/users/entities/user-role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { type EventStream, openEventStream } from './event-stream';
import { waitUntil } from './eventually';
import { waitsOnLock } from './lock-wait';
import {
  poolAdminOptions,
  type RegionTopology,
  startRegionTopology,
  TOPOLOGY_SPA_ORIGIN,
  topologyAvailable,
  topologySettingsOptions,
  withOlderSettings
} from './region-topology';
import type { ServerProcess } from './server-process';

// The name puts the suite in the Redis-backed step of CI, which selects the
// suites by it: a production node refuses to start without Redis.
const runWithRedis = topologyAvailable() ? describe : describe.skip;

const PASSWORD = 'Lantern-Quartz-7319';

// A pool applies the change log of another pool on its poll, every 5 s.
const APPLY_WAIT = { timeoutMs: 30000, intervalMs: 500 };

interface Account {
  id: string;
  email: string;
}

interface ApiAnswer {
  status: number;
  body: unknown;
  headers: Headers;
}

interface ApiRequest {
  method?: string;
  token?: string;
  body?: unknown;
  origin?: string;
  cookie?: string;
  headers?: Record<string, string>;
}

const OWN_HOST_REGIONS = DATA_REGIONS.filter(
  (region) => REGIONS[region].apiSubdomain !== null
);

const OTHER_REGIONS = DATA_REGIONS.filter(
  (region) => region !== HOME_DATA_REGION
);

const OTHER_ORIGIN = 'https://other.app.example.com';

// Each request sends its own client address, so the throttle of one request
// does not reach the next one.
let clientAddress = 0;

function nextClientAddress(): string {
  clientAddress += 1;

  return `198.18.${clientAddress >> 8}.${clientAddress & 255}`;
}

runWithRedis('the regions topology (e2e)', () => {
  let topology: RegionTopology;
  const turns: Partial<Record<DataRegion, number>> = {};
  const streams: EventStream[] = [];

  beforeAll(async () => {
    topology = await startRegionTopology();
  }, 240000);

  afterAll(async () => {
    await topology?.stop();
  }, 60000);

  afterEach(() => {
    for (const stream of streams.splice(0)) stream.close();
  });

  /**
   * The node of the next request to the pool of `region`: each request goes
   * to another node than the one before it, the worst case of a round-robin
   * load balancer.
   */
  function nextNode(region: DataRegion): ServerProcess {
    const { nodes } = topology.pools[region];
    const turn = turns[region] ?? 0;

    turns[region] = turn + 1;

    return nodes[turn % nodes.length];
  }

  async function api(
    region: DataRegion,
    path: string,
    { method = 'GET', token, body, origin, cookie, headers }: ApiRequest = {}
  ): Promise<ApiAnswer> {
    const { port } = nextNode(region);
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        'x-forwarded-for': nextClientAddress(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(origin ? { origin } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();

    return {
      status: response.status,
      body: text ? JSON.parse(text) : null,
      headers: response.headers
    };
  }

  /** The CORS answer of a response, as the browser reads it. */
  function cors({ headers }: ApiAnswer): {
    origin: string | null;
    credentials: string | null;
  } {
    return {
      origin: headers.get('access-control-allow-origin'),
      credentials: headers.get('access-control-allow-credentials')
    };
  }

  /** The refresh cookie that a response sets, split into its attributes. */
  function refreshCookie({ headers }: ApiAnswer): string[] {
    const cookie = headers
      .getSetCookie()
      .find((line) => line.startsWith('__Host-refresh_token='));

    if (!cookie) {
      throw new Error(`no refresh cookie in ${headers.getSetCookie().join()}`);
    }

    return cookie.split(/;\s*/);
  }

  /**
   * Writes one account, with the same id and the membership rows of
   * `roleIds`, into the regional database of every region, so only the region
   * of a token or the apply of each pool can make the pools answer apart.
   */
  async function seedAccount(
    roleIds: readonly string[] = []
  ): Promise<Account> {
    const { hash, version } = await hashPassword(PASSWORD);
    const account = {
      id: randomUUID(),
      email: `topology-${randomUUID()}@example.com`
    };

    for (const pool of Object.values(topology.pools)) {
      const users = pool.admin.getRepository(User);

      await users.save(
        users.create({
          ...account,
          name: 'Topology Probe',
          password: hash,
          passwordHashVersion: version,
          isEmailVerified: true
        })
      );
      await pool.admin
        .getRepository(UserRole)
        .save(roleIds.map((roleId) => ({ userId: account.id, roleId })));
    }

    return account;
  }

  /**
   * The access token of `account` from the pool of `region`, with its session
   * row copied into every regional database: a pool also refuses a token
   * whose session it does not hold, and that check would hide the one under
   * test.
   */
  async function signIn(region: DataRegion, account: Account): Promise<string> {
    const refreshTokens =
      topology.pools[region].admin.getRepository(RefreshToken);
    const earlier = new Set(
      (await refreshTokens.findBy({ userId: account.id })).map(({ id }) => id)
    );
    const { status, body } = await api(region, '/auth/login', {
      method: 'POST',
      body: { email: account.email, password: PASSWORD }
    });
    const token = (body as { tokens?: { access_token?: string } }).tokens
      ?.access_token;

    if (status !== 200 || !token) {
      throw new Error(
        `sign-in on ${region} answered ${status}: ${JSON.stringify(body)}`
      );
    }

    const sessions = (
      await refreshTokens.findBy({ userId: account.id })
    ).filter(({ id }) => !earlier.has(id));

    expect(sessions).toHaveLength(1);

    for (const pool of Object.values(topology.pools)) {
      if (pool.region !== region) {
        await pool.admin.getRepository(RefreshToken).save(sessions);
      }
    }

    return token;
  }

  /** A token of the home pool for an account that holds the super role. */
  async function signInAdministrator(): Promise<string> {
    const [{ id }] = await topology.settings.query<Array<{ id: string }>>(
      'SELECT "id" FROM "roles" WHERE "is_super" LIMIT 1'
    );

    return signIn(HOME_DATA_REGION, await seedAccount([id]));
  }

  /** A new role on the home pool that holds the `read:Role` permission. */
  async function createReaderRole(
    adminToken: string
  ): Promise<{ roleId: string; permissionId: string }> {
    const permissions = await api(HOME_DATA_REGION, '/roles/permissions', {
      token: adminToken
    });
    const permission = (
      permissions.body as Array<{
        id: string;
        resource: { subject: string };
        action: { name: string };
      }>
    ).find(
      ({ resource, action }) =>
        resource.subject === 'Role' && action.name === 'read'
    );
    const created = await api(HOME_DATA_REGION, '/roles', {
      method: 'POST',
      token: adminToken,
      body: { name: `topology-${randomUUID()}` }
    });
    const { id: roleId } = created.body as { id: string };

    expect(permission).toBeDefined();
    expect(created.status).toBe(201);

    const granted = await api(
      HOME_DATA_REGION,
      `/roles/${roleId}/permissions`,
      {
        method: 'POST',
        token: adminToken,
        body: { permissionIds: [permission?.id] }
      }
    );

    expect(granted.status).toBe(201);

    return { roleId, permissionId: permission?.id ?? '' };
  }

  /** The audit rows of `action` on `targetId` in the database of each region. */
  async function auditRowsByRegion(
    action: AuditAction,
    targetId: string
  ): Promise<Record<string, number>> {
    const rows: Record<string, number> = {};

    for (const pool of Object.values(topology.pools)) {
      rows[pool.region] = await pool.admin
        .getRepository(AuditLog)
        .countBy({ action, targetId });
    }

    return rows;
  }

  function onlyHome(count: number): Record<string, number> {
    return Object.fromEntries(
      DATA_REGIONS.map((region) => [
        region,
        region === HOME_DATA_REGION ? count : 0
      ])
    );
  }

  /**
   * Every table of the schema of an administrator connection, split by
   * whether the role of the data source `kind` can read it.
   */
  async function tablesForRole(
    options: ReturnType<typeof topologySettingsOptions>,
    kind: SourceKind
  ): Promise<{ readable: string[]; refused: string[] }> {
    const admin = new DataSource({ ...options, entities: [] });
    const role = new DataSource({
      ...options,
      entities: [],
      ...sourceLogin(kind)
    });
    const readable: string[] = [];
    const refused: string[] = [];

    try {
      await admin.initialize();
      await role.initialize();

      const schema = sourceSchema(admin);
      const tables = await admin.query<Array<{ name: string }>>(
        'SELECT "tablename" AS "name" FROM "pg_tables" WHERE "schemaname" = $1',
        [schema]
      );

      for (const { name } of tables) {
        try {
          await role.query(`SELECT 1 FROM "${schema}"."${name}" LIMIT 0`);
          readable.push(name);
        } catch (error) {
          // Another failure (an absent table) is not a refusal.
          if (!/^permission denied/.test((error as Error).message)) throw error;

          refused.push(name);
        }
      }
    } finally {
      if (role.isInitialized) await role.destroy();

      if (admin.isInitialized) await admin.destroy();
    }

    return { readable, refused };
  }

  /** The version of the last settings change, or 0. */
  async function settingsVersion(): Promise<number> {
    const [{ version }] = await topology.settings.query<
      Array<{ version: string | null }>
    >('SELECT max("version") AS "version" FROM "settings_change_log"');

    return Number(version);
  }

  /** The settings version that the pool of `region` applied, or null. */
  async function appliedVersion(region: DataRegion): Promise<number | null> {
    const rows = await topology.pools[region].admin.query<
      Array<{ version: string }>
    >('SELECT "version" FROM "settings_change_applied"');

    return rows.length > 0 ? Number(rows[0].version) : null;
  }

  async function waitUntilApplied(version: number): Promise<void> {
    for (const region of DATA_REGIONS) {
      await waitUntil(
        `the pool of ${region} applies the settings version ${version}`,
        async () => ((await appliedVersion(region)) === version ? true : null),
        APPLY_WAIT
      );
    }
  }

  /**
   * Records each write of the applied version in the database of every
   * region while `run` runs, and returns the versions that it wrote.
   */
  async function recordAppliedVersions(
    run: () => Promise<void>
  ): Promise<Record<string, number[]>> {
    const recorded: Record<string, number[]> = {};

    for (const pool of Object.values(topology.pools)) {
      await pool.admin.query(`
        CREATE SCHEMA "apply_probe";
        CREATE TABLE "apply_probe"."writes" (
          "id" int GENERATED ALWAYS AS IDENTITY, "version" bigint NOT NULL
        );
        CREATE FUNCTION "apply_probe"."record"() RETURNS trigger
          LANGUAGE plpgsql SECURITY DEFINER AS $$
          BEGIN
            INSERT INTO "apply_probe"."writes" ("version") VALUES (NEW."version");
            RETURN NULL;
          END $$;
        CREATE TRIGGER "apply_probe" AFTER INSERT OR UPDATE
          ON "settings_change_applied"
          FOR EACH ROW EXECUTE FUNCTION "apply_probe"."record"();
      `);
    }

    try {
      await run();

      for (const pool of Object.values(topology.pools)) {
        const writes = await pool.admin.query<Array<{ version: string }>>(
          'SELECT "version" FROM "apply_probe"."writes" ORDER BY "id"'
        );

        recorded[pool.region] = writes.map(({ version }) => Number(version));
      }
    } finally {
      for (const pool of Object.values(topology.pools)) {
        await pool.admin.query('DROP SCHEMA "apply_probe" CASCADE');
      }
    }

    return recorded;
  }

  /**
   * Holds the applied version of every pool while `run` runs: an apply waits
   * at its first read, and each other apply that its pool lets start waits
   * there too.
   */
  async function whileAppliesWait(run: () => Promise<void>): Promise<void> {
    const runners = Object.values(topology.pools).map(({ admin }) =>
      admin.createQueryRunner()
    );

    try {
      for (const runner of runners) {
        await runner.startTransaction();
        await runner.query('LOCK TABLE "settings_change_applied"');
      }

      await run();
    } finally {
      for (const runner of runners) {
        if (runner.isTransactionActive) await runner.rollbackTransaction();

        await runner.release();
      }
    }
  }

  it('runs one pool of two nodes for each region of the code', () => {
    expect(Object.keys(topology.pools).toSorted()).toEqual(
      [...DATA_REGIONS].toSorted()
    );
    expect(DATA_REGIONS).toContain(HOME_DATA_REGION);

    for (const { nodes } of Object.values(topology.pools)) {
      expect(new Set(nodes.map(({ port }) => port)).size).toBe(2);
    }
  });

  it.each(DATA_REGIONS.map((region) => [region, region]))(
    'accepts a token of %s only on the pool of %s',
    async (region) => {
      const token = await signIn(region, await seedAccount());

      for (const other of DATA_REGIONS) {
        const { status } = await api(other, '/auth/profile', { token });

        expect({ pool: other, status }).toEqual({
          pool: other,
          status: other === region ? 200 : 401
        });
      }
    }
  );

  it.each([...DATA_REGIONS])(
    'lets the settings role read no table of the regional database of %s',
    async (region) => {
      const options = poolAdminOptions(region);
      const own = await tablesForRole(options, 'regional');

      // The role of the pool reads every table of it except the migrations.
      expect(own.readable).toContain('users');
      expect(own.refused).toEqual(['migrations']);

      const other = await tablesForRole(options, 'settings');

      expect(other.readable).toEqual([]);
      expect(other.refused).toContain('users');
    }
  );

  it('lets the regional role read no table of the settings database', async () => {
    const options = topologySettingsOptions();
    const own = await tablesForRole(options, 'settings');

    expect(own.readable).toContain('roles');
    expect(own.refused).toEqual([SETTINGS_MIGRATIONS_TABLE]);

    const other = await tablesForRole(options, 'regional');

    expect(other.readable).toEqual([]);
    expect(other.refused).toContain('roles');
  });

  it('refuses to boot the pool of another region on settings older than its build, until the home pool migrates them', async () => {
    const build = settingsMigrations().map(({ name }) => name);

    expect(OTHER_REGIONS.length).toBeGreaterThan(0);

    await withOlderSettings(async ({ missing, boot, applied }) => {
      for (const region of OTHER_REGIONS) {
        await expect(boot(region)).rejects.toThrow(
          `The settings schema is older than this build. Not applied: ${missing}.`
        );
      }

      // A refused pool runs no settings migration.
      await expect(applied()).resolves.toEqual(build.slice(0, -1));

      await boot(HOME_DATA_REGION);
      await expect(applied()).resolves.toEqual(build);

      for (const region of OTHER_REGIONS) await boot(region);
    });
  }, 120000);

  it('has a region whose API is on a host of its own', () => {
    expect(OWN_HOST_REGIONS.length).toBeGreaterThan(0);
  });

  it.each(OWN_HOST_REGIONS)(
    'keeps the session of the SPA on the API host of %s and refuses a request from another origin',
    async (region) => {
      const account = await seedAccount();
      const login = await api(region, '/auth/login', {
        method: 'POST',
        origin: TOPOLOGY_SPA_ORIGIN,
        body: { email: account.email, password: PASSWORD }
      });

      expect(login.status).toBe(200);
      expect(cors(login)).toEqual({
        origin: TOPOLOGY_SPA_ORIGIN,
        credentials: 'true'
      });

      // A host-only SameSite=Strict cookie: the browser sends it to the API
      // host from a page of the SPA, which is on the same site.
      const [pair, ...attributes] = refreshCookie(login);

      expect(attributes).toEqual(
        expect.arrayContaining(['Path=/', 'HttpOnly', 'Secure'])
      );
      expect(attributes).toContain('SameSite=Strict');
      expect(attributes.some((a) => /^domain=/i.test(a))).toBe(false);

      const preflight = (origin: string): Promise<ApiAnswer> =>
        api(region, '/auth/refresh-token', {
          method: 'OPTIONS',
          origin,
          headers: { 'access-control-request-method': 'POST' }
        });

      await expect(preflight(TOPOLOGY_SPA_ORIGIN).then(cors)).resolves.toEqual({
        origin: TOPOLOGY_SPA_ORIGIN,
        credentials: 'true'
      });
      await expect(
        preflight(OTHER_ORIGIN).then(({ headers }) =>
          headers.get('access-control-allow-origin')
        )
      ).resolves.toBeNull();

      const refused = await api(region, '/auth/refresh-token', {
        method: 'POST',
        origin: OTHER_ORIGIN,
        cookie: pair
      });

      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ message: 'Origin not allowed' });

      // The refused request did not reach the handler, so the cookie still
      // holds a session that the SPA can refresh.
      const refreshed = await api(region, '/auth/refresh-token', {
        method: 'POST',
        origin: TOPOLOGY_SPA_ORIGIN,
        cookie: pair
      });

      expect(refreshed.status).toBe(200);
      expect(cors(refreshed)).toEqual({
        origin: TOPOLOGY_SPA_ORIGIN,
        credentials: 'true'
      });
      expect(refreshCookie(refreshed)[0]).not.toBe(pair);
    },
    60000
  );

  it('refuses a grant that the home pool revoked on the pool of every region, and audits the revoke only at home', async () => {
    const adminToken = await signInAdministrator();
    const { roleId, permissionId } = await createReaderRole(adminToken);
    const holder = await seedAccount([roleId]);
    const tokens = {} as Record<DataRegion, string>;

    // The first read fills the permission cache of the holder in each pool,
    // so only the apply of the change log can make the pool refuse it.
    for (const region of DATA_REGIONS) {
      tokens[region] = await signIn(region, holder);

      await expect(
        api(region, '/roles', { token: tokens[region] })
      ).resolves.toMatchObject({ status: 200 });
    }

    const revoked = await api(
      HOME_DATA_REGION,
      `/roles/${roleId}/permissions/${permissionId}`,
      { method: 'DELETE', token: adminToken }
    );

    expect(revoked.status).toBe(200);

    for (const region of DATA_REGIONS) {
      await waitUntil(
        `the pool of ${region} refuses the revoked grant`,
        async () => {
          const { status } = await api(region, '/roles', {
            token: tokens[region]
          });

          return status === 403 ? status : null;
        },
        APPLY_WAIT
      );
    }

    await expect(
      auditRowsByRegion(AuditAction.PERMISSION_UNASSIGN, roleId)
    ).resolves.toEqual(onlyHome(1));
  }, 120000);

  it('deletes the membership rows of a role that the home pool deleted in the database of every region', async () => {
    const adminToken = await signInAdministrator();
    const { roleId } = await createReaderRole(adminToken);
    const holder = await seedAccount([roleId]);

    const deleted = await api(HOME_DATA_REGION, `/roles/${roleId}`, {
      method: 'DELETE',
      token: adminToken
    });

    expect(deleted.status).toBe(200);

    for (const pool of Object.values(topology.pools)) {
      await waitUntil(
        `the pool of ${pool.region} deletes the membership rows of the role`,
        async () => {
          const rows = await pool.admin
            .getRepository(UserRole)
            .countBy({ userId: holder.id, roleId });

          return rows === 0 ? rows : null;
        },
        APPLY_WAIT
      );
    }

    await expect(
      auditRowsByRegion(AuditAction.ROLE_DELETE, roleId)
    ).resolves.toEqual(onlyHome(1));
  }, 120000);

  it('deletes the members of the user rules of a flag that the home pool deleted in the database of every region', async () => {
    const adminToken = await signInAdministrator();
    const member = await seedAccount();
    const created = await api(HOME_DATA_REGION, '/admin/feature-flags', {
      method: 'POST',
      token: adminToken,
      body: {
        key: `topology-${randomUUID()}`,
        enabled: true,
        rules: [
          { effect: 'include', payload: { type: 'user', userIds: [member.id] } }
        ]
      }
    });
    const {
      id: flagId,
      rules: [{ id: ruleId }]
    } = created.body as { id: string; rules: Array<{ id: string }> };

    expect(created.status).toBe(201);

    // The home pool writes the member row of its own region. No route writes
    // the members through the pool of another region yet, so the test writes
    // them there.
    for (const pool of Object.values(topology.pools)) {
      if (pool.region !== HOME_DATA_REGION) {
        await pool.admin
          .getRepository(FeatureFlagRuleUser)
          .save({ ruleId, userId: member.id });
      }
    }

    const membersByRegion = async (): Promise<Record<string, number>> => {
      const rows: Record<string, number> = {};

      for (const pool of Object.values(topology.pools)) {
        rows[pool.region] = await pool.admin
          .getRepository(FeatureFlagRuleUser)
          .countBy({ ruleId });
      }

      return rows;
    };

    await expect(membersByRegion()).resolves.toEqual(
      Object.fromEntries(DATA_REGIONS.map((region) => [region, 1]))
    );

    const deleted = await api(
      HOME_DATA_REGION,
      `/admin/feature-flags/${flagId}`,
      {
        method: 'DELETE',
        token: adminToken
      }
    );

    expect(deleted.status).toBe(204);

    for (const pool of Object.values(topology.pools)) {
      await waitUntil(
        `the pool of ${pool.region} deletes the members of the rule`,
        async () => {
          const rows = await pool.admin
            .getRepository(FeatureFlagRuleUser)
            .countBy({ ruleId });

          return rows === 0 ? rows : null;
        },
        APPLY_WAIT
      );
    }

    await expect(
      auditRowsByRegion(AuditAction.FEATURE_FLAG_DELETE, flagId)
    ).resolves.toEqual(onlyHome(1));
  }, 120000);

  it('applies a flag change of the home pool once in each pool, with one frame on a stream of each node', async () => {
    const adminToken = await signInAdministrator();
    const reader = await seedAccount();
    const readers: Array<{ node: string; stream: EventStream }> = [];

    for (const region of DATA_REGIONS) {
      const token = await signIn(region, reader);

      for (const { port } of topology.pools[region].nodes) {
        const stream = await openEventStream(port, token);

        streams.push(stream);
        readers.push({ node: `${region} on port ${port}`, stream });
      }
    }

    const flagFrames = (): Record<string, number> =>
      Object.fromEntries(
        readers.map(({ node, stream }) => [
          node,
          stream.events().filter(({ type }) => type === 'feature_flags_updated')
            .length
        ])
      );

    await waitUntilApplied(await settingsVersion());

    let before: Record<string, number> = {};
    let created: Promise<ApiAnswer> | undefined;

    const writes = await recordAppliedVersions(async () => {
      await whileAppliesWait(async () => {
        // The poll of each node comes once in this time. In each pool one
        // holds the apply lock and waits for the table; the other one skips,
        // and without the lock it would wait beside it with the same version.
        await pause(SETTINGS_POLL_INTERVAL_MS);

        for (const { admin } of Object.values(topology.pools)) {
          await expect(
            waitsOnLock(admin, '%FROM "settings_change_applied"%')
          ).resolves.toBe(true);
        }

        // The broadcast of an earlier apply is out: its delay is shorter.
        before = flagFrames();

        const earlier = await settingsVersion();

        created = api(HOME_DATA_REGION, '/admin/feature-flags', {
          method: 'POST',
          token: adminToken,
          body: { key: `topology-${randomUUID()}`, enabled: true }
        });
        await waitUntil('the home pool commits the flag', async () =>
          (await settingsVersion()) > earlier ? true : null
        );
      });

      await expect(created).resolves.toMatchObject({ status: 201 });
      await waitUntilApplied(await settingsVersion());
      await waitUntil('each stream receives the flag change', () => {
        const now = flagFrames();

        return Promise.resolve(
          Object.keys(now).every((node) => now[node] > before[node]) || null
        );
      });
      // A node that applies the entry again does so at its next poll.
      await pause(SETTINGS_POLL_INTERVAL_MS + FLAGS_BROADCAST_COALESCE_MS);
    });
    const version = await settingsVersion();

    expect(writes).toEqual(
      Object.fromEntries(DATA_REGIONS.map((region) => [region, [version]]))
    );
    expect(flagFrames()).toEqual(
      Object.fromEntries(
        Object.entries(before).map(([node, frames]) => [node, frames + 1])
      )
    );
  }, 120000);
});
