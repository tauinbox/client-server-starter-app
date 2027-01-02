import { randomUUID } from 'crypto';
import { setTimeout as pause } from 'timers/promises';
import { inspect } from 'util';
import { DataSource, In } from 'typeorm';
import {
  DATA_REGIONS,
  ErrorKeys,
  HOME_DATA_REGION,
  isDataRegion,
  REGIONS,
  SYSTEM_ROLES,
  type DataRegion
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type { MailedLinkPath } from '@app/shared/utils/mailed-link';
import { hashPassword } from '../src/common/utils/password-hash';
import {
  SETTINGS_MIGRATIONS_TABLE,
  SETTINGS_SCHEMA,
  SOURCE_ROLES,
  sourceLogin,
  sourceSchema,
  type SourceKind
} from '../src/database-roles';
import { settingsMigrations } from '../src/postgres.config';
import {
  ensureSettingsReplica,
  PUBLISHED_TABLES,
  publishSettings,
  REPLICATION_ROLE,
  SETTINGS_PUBLICATION,
  settingsSubscription
} from '../src/settings-replication';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import {
  BILLING_CATALOG_CHANGE_METRIC_NAME,
  BILLING_CATALOG_WATCH_METRIC_NAME
} from '../src/modules/core/metrics/billing-catalog.gauges';
import { SETTINGS_HEARTBEAT_METRIC_NAME } from '../src/modules/core/metrics/settings-heartbeat.gauge';
import { SETTINGS_HEARTBEAT_INTERVAL_MS } from '../src/modules/core/settings-change-log/settings-heartbeat.service';
import { SETTINGS_POLL_INTERVAL_MS } from '../src/modules/core/settings-change-log/settings-change-log.service';
import { SETTINGS_TABLES } from '../src/modules/core/settings-change-log/settings-change.types';
import { FLAGS_BROADCAST_COALESCE_MS } from '../src/modules/feature-flags/listeners/feature-flag-changed.listener';
import { FeatureFlagRuleUser } from '../src/modules/feature-flags/entities/feature-flag-rule-user.entity';
import { UserRole } from '../src/modules/users/entities/user-role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { SettingsMigration } from '../src/settings-migration';
import { type EventStream, openEventStream } from './event-stream';
import { waitUntil } from './eventually';
import { waitsOnLock } from './lock-wait';
import { mailLink, waitForMailHtml } from './mailpit';
import {
  dumpSettings,
  poolAdminOptions,
  type RegionTopology,
  replicaOptions,
  restoreSettings,
  startRegionTopology,
  TOPOLOGY_SPA_ORIGIN,
  topologyAvailable,
  topologySettingsOptions,
  whileSettingsPrimaryIsDown,
  withNewReplicaDatabase,
  withNextBuild,
  withOlderSettings
} from './region-topology';
import { type ServerProcess, stopServer } from './server-process';
import { holdSharedContainerLock } from './shared-container-lock';

// The name puts the suite in the Redis-backed step of CI, which selects the
// suites by it: a production node refuses to start without Redis.
const runWithRedis = topologyAvailable() ? describe : describe.skip;

const PASSWORD = 'Lantern-Quartz-7319';
// No run of four hex digits: a group of the random UUID in the address could
// equal it, and a password that contains a word of the address is refused.
const NEW_PASSWORD = 'Meadow-Copper-Walrus';

// A pool applies the change log of another pool on its poll, every 5 s.
const APPLY_WAIT = { timeoutMs: 30000, intervalMs: 500 };

// Two missed heartbeats and a half: more than a healthy replica can show.
const STALE_HEARTBEAT_S = (SETTINGS_HEARTBEAT_INTERVAL_MS * 2.5) / 1000;
const HEARTBEAT_WAIT = { timeoutMs: 60000, intervalMs: 1000 };
// A pool compares its catalog every 10 s, after the replica has the change.
const CATALOG_WAIT = { timeoutMs: 60000, intervalMs: 500 };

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

/** The request of each page that opens a mailed token. */
const MAILED_PAGES: Record<
  MailedLinkPath,
  { route: string; body: object; refusal: string }
> = {
  'verify-email': {
    route: '/auth/verify-email',
    body: {},
    refusal: ErrorKeys.AUTH.INVALID_VERIFICATION_TOKEN
  },
  'reset-password': {
    route: '/auth/reset-password',
    body: { password: NEW_PASSWORD },
    refusal: ErrorKeys.AUTH.INVALID_RESET_TOKEN
  },
  'confirm-email-change': {
    route: '/auth/profile/email/confirm',
    body: {},
    refusal: ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED
  }
};

/** A column that a later build adds to a published table, fills and tightens. */
class AddProbeColumn1999999999990 extends SettingsMigration {
  readonly name = 'AddProbeColumn1999999999990';

  readonly expand = [
    `ALTER TABLE "region_registry" ADD "probe" character varying(64) DEFAULT 'old'`
  ];

  readonly rows = [
    `UPDATE "region_registry" SET "probe" = 'filled ' || "region"`
  ];

  readonly contract = [
    'ALTER TABLE "region_registry" ALTER COLUMN "probe" SET NOT NULL'
  ];

  async down(): Promise<void> {}
}

/** The removal of that column in the build after it. */
class DropProbeColumn1999999999991 extends SettingsMigration {
  readonly name = 'DropProbeColumn1999999999991';

  readonly expand = [
    'ALTER TABLE "region_registry" ALTER COLUMN "probe" DROP NOT NULL',
    'ALTER TABLE "region_registry" ALTER COLUMN "probe" DROP DEFAULT'
  ];

  readonly contract = ['ALTER TABLE "region_registry" DROP COLUMN "probe"'];

  async down(): Promise<void> {}
}

const PROBE_MIGRATIONS = [
  AddProbeColumn1999999999990,
  DropProbeColumn1999999999991
];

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

  let release: (() => Promise<void>) | undefined;

  // A second tree waits here for a whole run of about 5 min.
  beforeAll(async () => {
    release = await holdSharedContainerLock('settings-primary');
    topology = await startRegionTopology();
  }, 600000);

  afterAll(async () => {
    try {
      await topology?.stop();
    } finally {
      await release?.();
    }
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
    roleIds: readonly string[] = [],
    { isEmailVerified = true }: { isEmailVerified?: boolean } = {}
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
          isEmailVerified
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

  /**
   * Asks the pool of `region` for the mail of a page as a resident does, and
   * answers the address that it goes to.
   */
  async function requestMail(
    region: DataRegion,
    page: MailedLinkPath
  ): Promise<string> {
    const post = async (
      path: string,
      request: { body: object; token?: string }
    ): Promise<void> => {
      await expect(
        api(region, path, {
          method: 'POST',
          origin: TOPOLOGY_SPA_ORIGIN,
          ...request
        })
      ).resolves.toMatchObject({ status: 200 });
    };

    if (page === 'verify-email') {
      const { email } = await seedAccount([], { isEmailVerified: false });

      await post('/auth/resend-verification', { body: { email } });

      return email;
    }

    if (page === 'reset-password') {
      const { email } = await seedAccount();

      await post('/auth/forgot-password', { body: { email } });

      return email;
    }

    const [{ id }] = await topology.settings.query<Array<{ id: string }>>(
      'SELECT "id" FROM "roles" WHERE "name" = $1',
      [SYSTEM_ROLES.USER]
    );
    const newEmail = `topology-${randomUUID()}@example.com`;

    await post('/auth/profile/email/initiate', {
      token: await signIn(region, await seedAccount([id])),
      body: { newEmail, currentPassword: PASSWORD }
    });

    return newEmail;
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
    // A pool deletes a membership row whose role its replica does not hold.
    await waitUntilApplied(await settingsVersion());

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

  /** Runs `run` on an administrator connection to the settings replica of a pool. */
  async function withReplica<T>(
    region: DataRegion,
    run: (replica: DataSource) => Promise<T>
  ): Promise<T> {
    const replica = new DataSource(replicaOptions(region));

    await replica.initialize();

    try {
      return await run(replica);
    } finally {
      await replica.destroy();
    }
  }

  /**
   * Starts a resync whose swap meets a reader that takes the tables in the
   * opposite order: the reader is the one that the deadlock stops.
   */
  function resyncAgainstReader(
    region: DataRegion
  ): Promise<{ resync: Promise<void> }> {
    return withReplica(region, async (replica) => {
      const reader = replica.createQueryRunner();

      await reader.startTransaction();

      try {
        await reader.query('SELECT 1 FROM "settings_change_epoch" LIMIT 0');

        const resync = topology.resync(region);

        resync.catch(() => undefined);
        await waitUntil(
          `the resync of ${region} waits for the reader`,
          async () => {
            const waiting = await replica.query<unknown[]>(
              `SELECT 1 FROM "pg_stat_activity"
               WHERE "datname" = current_database()
                 AND "wait_event_type" = 'Lock' AND "query" LIKE 'TRUNCATE%'`
            );

            return waiting.length > 0 || null;
          },
          { timeoutMs: 30000, intervalMs: 20 }
        );
        await expect(
          reader.query('SELECT 1 FROM "roles" LIMIT 0')
        ).rejects.toThrow('deadlock detected');

        return { resync };
      } finally {
        await reader.rollbackTransaction();
        await reader.release();
      }
    });
  }

  /** The value of the gauge `name` that each node of a pool reports, or null with no series. */
  function gaugeValues(
    region: DataRegion,
    name: string
  ): Promise<Array<number | null>> {
    const series = new RegExp(`^${name} (\\S+)$`, 'm');

    return Promise.all(
      topology.pools[region].nodes.map(async ({ port }) => {
        const response = await fetch(`http://127.0.0.1:${port}/metrics`);

        expect(response.status).toBe(200);

        const [, value] =
          series.exec(await response.text()) ?? ([] as string[]);

        return value === undefined ? null : Number(value);
      })
    );
  }

  /** The age of the settings heartbeat that each node of a pool reports. */
  function heartbeatAges(region: DataRegion): Promise<Array<number | null>> {
    return gaugeValues(region, SETTINGS_HEARTBEAT_METRIC_NAME);
  }

  async function waitUntilHeartbeat(
    region: DataRegion,
    matches: (age: number) => boolean
  ): Promise<void> {
    await waitUntil(
      `the age of the heartbeat in the pool of ${region}`,
      async () =>
        (await heartbeatAges(region)).every(
          (age) => age !== null && matches(age)
        ) || null,
      HEARTBEAT_WAIT
    );
  }

  /** The probe column of a database of the settings, or null when it is absent. */
  async function probeColumn(
    source: DataSource
  ): Promise<{ nullable: boolean } | null> {
    const rows = await source.query<Array<{ nullable: boolean }>>(
      `SELECT "is_nullable" = 'YES' AS "nullable" FROM "information_schema"."columns"
       WHERE "table_schema" = $1 AND "table_name" = 'region_registry' AND "column_name" = 'probe'`,
      [SETTINGS_SCHEMA]
    );

    return rows.at(0) ?? null;
  }

  /** How many times the apply of the subscription of `region` failed. */
  function applyErrors(region: DataRegion): Promise<number> {
    return withReplica(region, async (replica) => {
      const [{ errors }] = await replica.query<Array<{ errors: string }>>(
        'SELECT "apply_error_count" AS "errors" FROM "pg_stat_subscription_stats" WHERE "subname" = $1',
        [settingsSubscription(region)]
      );

      return Number(errors);
    });
  }

  /** Writes a registry row on the primary, as a node of the home pool does. */
  async function writeProbeRow(region: string): Promise<void> {
    await topology.settings.query(
      'INSERT INTO "region_registry" ("region", "public") VALUES ($1, false)',
      [region]
    );
  }

  /** The registry rows of a replica by region. */
  function registryRows(
    region: DataRegion
  ): Promise<Array<Record<string, unknown>>> {
    return withReplica(region, (replica) =>
      replica.query('SELECT * FROM "region_registry" ORDER BY "region"')
    );
  }

  /** Waits until the replica of each other region holds a registry row. */
  async function waitUntilReplicated(row: string): Promise<void> {
    for (const region of OTHER_REGIONS) {
      await waitUntil(
        `the replica of ${region} gets the row ${row}`,
        async () =>
          (await registryRows(region)).some((r) => r['region'] === row) || null,
        APPLY_WAIT
      );
    }
  }

  /** Waits until each replica holds a migration name that the primary wrote. */
  async function waitUntilMigrated(name: string): Promise<void> {
    for (const region of OTHER_REGIONS) {
      await waitUntil(
        `the replica of ${region} gets the migration ${name}`,
        () =>
          withReplica(region, async (replica) => {
            const rows = await replica.query<unknown[]>(
              `SELECT 1 FROM "${SETTINGS_MIGRATIONS_TABLE}" WHERE "name" = $1`,
              [name]
            );

            return rows.length > 0 || null;
          }),
        APPLY_WAIT
      );
    }
  }

  /**
   * Removes what the probe migrations left. A failed test can leave a
   * subscription stopped, so each replica first takes every row of the probe.
   */
  async function removeProbeMigrations(): Promise<void> {
    const names = PROBE_MIGRATIONS.map(({ name }) => name);
    const dropColumn =
      'ALTER TABLE "region_registry" DROP COLUMN IF EXISTS "probe"';

    for (const region of OTHER_REGIONS) {
      await withReplica(region, async (replica) => {
        for (const statement of [
          'ALTER TABLE "region_registry" ADD COLUMN IF NOT EXISTS "probe" character varying(64)',
          'ALTER TABLE "region_registry" ALTER COLUMN "probe" DROP NOT NULL'
        ]) {
          await replica.query(statement);
        }

        await replica.query(
          'DELETE FROM "settings_replica_ddl" WHERE "name" = ANY ($1)',
          [names]
        );
      });
    }

    await topology.settings.query(dropColumn);
    await topology.settings.query(
      `DELETE FROM "${SETTINGS_MIGRATIONS_TABLE}" WHERE "name" = ANY ($1)`,
      [names]
    );
    await topology.settings.query(
      `DELETE FROM "region_registry" WHERE "region" LIKE 'probe%'`
    );

    for (const region of OTHER_REGIONS) {
      await waitUntil(
        `the replica of ${region} loses the rows of the probe`,
        async () => (await registryRows(region)).length === 0 || null,
        APPLY_WAIT
      );
      await withReplica(region, (replica) => replica.query(dropColumn));
    }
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

  it.each([...OTHER_REGIONS])(
    'lets the regional role read no table of the settings replica of %s',
    async (region) => {
      const options = replicaOptions(region);
      const own = await tablesForRole(options, 'settings');

      expect(own.readable).toContain('roles');
      expect(own.refused).toEqual([SETTINGS_MIGRATIONS_TABLE]);

      const other = await tablesForRole(options, 'regional');

      expect(other.readable).toEqual([]);
      expect(other.refused).toContain('roles');
    }
  );

  it('lets the regional role not log in on the server of the settings primary', async () => {
    const regional = new DataSource({
      ...topologySettingsOptions(),
      entities: [],
      ...sourceLogin('regional')
    });

    await expect(regional.initialize()).rejects.toThrow(
      `password authentication failed for user "${SOURCE_ROLES.regional.role}"`
    );
  });

  it('publishes each table of the settings schema, with a key, and the settings tables with both log triggers', async () => {
    const tables = await topology.settings.query<
      Array<{ name: string; hasKey: boolean; triggers: string[] }>
    >(
      `SELECT c."relname" AS "name",
              EXISTS (SELECT 1 FROM "pg_index" i
                      WHERE i."indrelid" = c."oid" AND i."indisprimary") AS "hasKey",
              ARRAY(SELECT t."tgname"::text FROM "pg_trigger" t
                    WHERE t."tgrelid" = c."oid" AND NOT t."tgisinternal"
                    ORDER BY t."tgname") AS "triggers"
       FROM "pg_publication_tables" p
       JOIN "pg_namespace" n ON n."nspname" = p."schemaname"
       JOIN "pg_class" c ON c."relnamespace" = n."oid" AND c."relname" = p."tablename"
       WHERE p."pubname" = $1 AND p."schemaname" = $2`,
      [SETTINGS_PUBLICATION, SETTINGS_SCHEMA]
    );
    const [{ published }] = await topology.settings.query<
      Array<{ published: number }>
    >(
      'SELECT count(*)::int AS "published" FROM "pg_publication_tables" WHERE "pubname" = $1',
      [SETTINGS_PUBLICATION]
    );
    const existing = await topology.settings.query<Array<{ name: string }>>(
      'SELECT "tablename" AS "name" FROM "pg_tables" WHERE "schemaname" = $1',
      [SETTINGS_SCHEMA]
    );

    expect(tables.map(({ name }) => name).toSorted()).toEqual(
      [...PUBLISHED_TABLES].toSorted()
    );
    expect(published).toBe(PUBLISHED_TABLES.length);
    expect(existing.map(({ name }) => name).toSorted()).toEqual(
      [...PUBLISHED_TABLES].toSorted()
    );
    expect(tables.filter(({ hasKey }) => !hasKey)).toEqual([]);

    for (const name of SETTINGS_TABLES) {
      expect(tables.find((table) => table.name === name)?.triggers).toEqual([
        `TRG_${name}_settings_change_row`,
        `TRG_${name}_settings_change_truncate`
      ]);
    }
  });

  it('lets the replication role only read the published tables, and publishes from no server that holds a regional database', async () => {
    const privileges = await topology.settings.query<
      Array<{ table: string; privilege: string }>
    >(
      `SELECT c."relname" AS "table", p."privilege"
       FROM "pg_class" c
       JOIN "pg_namespace" n ON n."oid" = c."relnamespace"
       CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p("privilege")
       WHERE c."relkind" = 'r' AND n."nspname" NOT IN ('pg_catalog', 'information_schema')
         AND has_table_privilege($1, c."oid", p."privilege")`,
      [REPLICATION_ROLE]
    );
    const [role] = await topology.settings.query<
      Array<{ superuser: boolean; bypass: boolean }>
    >(
      'SELECT "rolsuper" AS "superuser", "rolbypassrls" AS "bypass" FROM "pg_roles" WHERE "rolname" = $1',
      [REPLICATION_ROLE]
    );

    expect(
      privileges
        .map(({ table, privilege }) => `${privilege} ${table}`)
        .toSorted()
    ).toEqual(PUBLISHED_TABLES.map((table) => `SELECT ${table}`).toSorted());
    expect(role).toEqual({ superuser: false, bypass: false });

    // A role with REPLICATION reads the changes of every table of its server
    // through a slot with the test_decoding plugin.
    const home = topology.pools[HOME_DATA_REGION].admin;

    await expect(
      publishSettings(
        { regional: home, settings: home },
        { password: 'not-used' }
      )
    ).rejects.toThrow(
      'The settings can be published only from a Postgres server that holds no regional database'
    );
  });

  it('publishes from no server that keeps the WAL of a slot without a limit', async () => {
    // The server of the regional databases has the default, which is no limit.
    await expect(
      publishSettings(
        {
          regional: topology.settings,
          settings: topology.pools[HOME_DATA_REGION].admin
        },
        { password: 'not-used' }
      )
    ).rejects.toThrow(
      'The settings can be published only from a Postgres server with a limit in max_slot_wal_keep_size'
    );
  });

  it.each([...DATA_REGIONS])(
    'reports the age of the settings heartbeat on each node of the pool of %s',
    async (region) => {
      await waitUntilHeartbeat(region, (age) => age < STALE_HEARTBEAT_S);
    },
    70000
  );

  it.each([...OTHER_REGIONS])(
    'lets the settings role write no table of the settings replica of %s',
    async (region) => {
      const writable = await withReplica(region, (replica) =>
        replica.query<Array<{ name: string }>>(
          `SELECT "tablename" AS "name" FROM "pg_tables"
           WHERE "schemaname" = $1
             AND has_table_privilege($2, format('%I.%I', "schemaname", "tablename"), 'INSERT, UPDATE, DELETE, TRUNCATE')`,
          [SETTINGS_SCHEMA, SOURCE_ROLES.settings.role]
        )
      );

      expect(writable).toEqual([]);
    }
  );

  it.each([...OTHER_REGIONS])(
    'refuses to boot the pool of %s while its replica lacks a migration of its build',
    async (region) => {
      const last = settingsMigrations().at(-1)?.name ?? '';
      const applied = () =>
        withReplica(region, async (replica) => {
          const rows = await replica.query<unknown[]>(
            `SELECT 1 FROM "${SETTINGS_MIGRATIONS_TABLE}" WHERE "name" = $1`,
            [last]
          );

          return rows.length > 0;
        });
      const [row] = await topology.settings.query<
        Array<{ id: number; timestamp: string }>
      >(
        `SELECT "id", "timestamp" FROM "${SETTINGS_MIGRATIONS_TABLE}" WHERE "name" = $1`,
        [last]
      );

      await topology.settings.query(
        `DELETE FROM "${SETTINGS_MIGRATIONS_TABLE}" WHERE "name" = $1`,
        [last]
      );

      try {
        await waitUntil(
          'the replica loses the migration',
          async () => ((await applied()) ? null : true),
          APPLY_WAIT
        );
        await expect(topology.boot(region)).rejects.toThrow(
          `The settings schema is older than this build. Not applied: ${last}.`
        );
      } finally {
        await topology.settings.query(
          `INSERT INTO "${SETTINGS_MIGRATIONS_TABLE}" ("id", "timestamp", "name") VALUES ($1, $2, $3)`,
          [row.id, row.timestamp, last]
        );
      }

      await waitUntil(
        'the replica gets the migration',
        async () => ((await applied()) ? true : null),
        APPLY_WAIT
      );
      await expect(topology.boot(region)).resolves.toBeUndefined();
    },
    120000
  );

  it.each([...OTHER_REGIONS])(
    'refuses to boot the pool of %s on a primary that does not publish a table of its build, and copies that table after the home pool publishes it',
    async (region) => {
      const table = `"${SETTINGS_SCHEMA}"."region_registry"`;

      await topology.settings.query(
        `ALTER PUBLICATION "${SETTINGS_PUBLICATION}" DROP TABLE ${table}`
      );
      await withReplica(region, (replica) =>
        replica.query(
          `ALTER SUBSCRIPTION "${settingsSubscription(region)}" REFRESH PUBLICATION`
        )
      );
      await expect(topology.boot(region)).rejects.toThrow(
        'The settings primary does not publish: region_registry.'
      );

      await topology.boot(HOME_DATA_REGION);
      await topology.settings.query(
        `INSERT INTO ${table} ("region", "public") VALUES ('probe', false)`
      );

      try {
        await topology.boot(region);

        // The boot waits for the copy of the table.
        await expect(
          withReplica(region, (replica) =>
            replica.query(`SELECT "region", "public" FROM ${table}`)
          )
        ).resolves.toEqual([{ region: 'probe', public: false }]);
      } finally {
        await topology.settings.query(
          `DELETE FROM ${table} WHERE "region" = 'probe'`
        );
      }
    },
    120000
  );

  it.each([...OTHER_REGIONS])(
    'leaves an empty schema when the replica of %s cannot subscribe, and names no password',
    async (region) => {
      await withNewReplicaDatabase(region, async (settings) => {
        const failed = await ensureSettingsReplica(settings, {
          region,
          primaryUrl: 'postgresql://app_replication:wrong-secret@127.0.0.1:1/db'
        }).then(
          () => null,
          (error: unknown) => error
        );

        expect(failed).toBeInstanceOf(Error);
        expect((failed as Error).message).toContain(
          'Cannot subscribe to the settings primary'
        );
        expect(inspect(failed, { depth: null })).not.toContain('wrong-secret');
        await expect(
          settings.query(
            'SELECT "tablename" FROM "pg_tables" WHERE "schemaname" = $1',
            [SETTINGS_SCHEMA]
          )
        ).resolves.toEqual([]);
      });
    },
    60000
  );

  it.each([...OTHER_REGIONS])(
    'refuses to create a replica of %s in a schema that holds tables',
    async (region) => {
      const home = new DataSource(topologySettingsOptions());

      await home.initialize();

      try {
        const before = await home.query<unknown[]>('SELECT 1 FROM "roles"');

        // A pool of another region that points at the primary by mistake.
        await expect(
          ensureSettingsReplica(home, {
            region,
            primaryUrl: 'postgresql://unused'
          })
        ).rejects.toThrow(
          'a replica of the settings is created only in an empty schema'
        );
        expect(before.length).toBeGreaterThan(0);
        await expect(
          home.query<unknown[]>('SELECT 1 FROM "roles"')
        ).resolves.toHaveLength(before.length);
      } finally {
        await home.destroy();
      }
    }
  );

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

  it('migrates the settings with the subscriptions streaming: the replicas expand before the primary and contract after it', async () => {
    const errorsBefore = new Map<DataRegion, number>();

    for (const region of OTHER_REGIONS) {
      errorsBefore.set(region, await applyErrors(region));
    }

    try {
      await writeProbeRow('probe-old');
      await waitUntilReplicated('probe-old');

      await withNextBuild([AddProbeColumn1999999999990], async (next) => {
        for (const region of OTHER_REGIONS) {
          await expect(next.expand(region)).resolves.toEqual([
            AddProbeColumn1999999999990.name
          ]);
          await expect(next.expand(region)).resolves.toEqual([]);
          await expect(withReplica(region, probeColumn)).resolves.toEqual({
            nullable: true
          });
        }

        // The primary of the previous build still streams to the replicas.
        await writeProbeRow('probe-expanded');
        await waitUntilReplicated('probe-expanded');
        await expect(probeColumn(topology.settings)).resolves.toBeNull();

        for (const region of OTHER_REGIONS) {
          await expect(next.migrate(region)).rejects.toThrow(
            `Not applied: ${AddProbeColumn1999999999990.name}.`
          );
        }

        await next.migrate(HOME_DATA_REGION);
        await waitUntilMigrated(AddProbeColumn1999999999990.name);

        for (const region of OTHER_REGIONS) {
          // The subscription carried the rows that the migration wrote.
          expect(
            (await registryRows(region)).map(({ probe }) => probe)
          ).toEqual(['filled probe-expanded', 'filled probe-old']);
          await expect(withReplica(region, probeColumn)).resolves.toEqual({
            nullable: true
          });
          await next.migrate(region);
          await expect(withReplica(region, probeColumn)).resolves.toEqual({
            nullable: false
          });
        }
      });

      await withNextBuild(PROBE_MIGRATIONS, async (next) => {
        for (const region of OTHER_REGIONS) await next.expand(region);

        await next.migrate(HOME_DATA_REGION);
        await expect(probeColumn(topology.settings)).resolves.toBeNull();

        // The replica still has the column that the primary dropped.
        await writeProbeRow('probe-contracted');
        await waitUntilReplicated('probe-contracted');
        await waitUntilMigrated(DropProbeColumn1999999999991.name);

        for (const region of OTHER_REGIONS) {
          await expect(withReplica(region, probeColumn)).resolves.toEqual({
            nullable: true
          });
          await next.migrate(region);
          await expect(withReplica(region, probeColumn)).resolves.toBeNull();
          await expect(next.migrate(region)).resolves.toEqual({ applied: [] });
        }
      });

      await writeProbeRow('probe-last');
      await waitUntilReplicated('probe-last');

      for (const region of OTHER_REGIONS) {
        expect(await applyErrors(region)).toBe(errorsBefore.get(region));
      }
    } finally {
      await removeProbeMigrations();
    }
  }, 180000);

  it('stops the subscription of a replica when the primary migrates before it, until the boot of its pool expands the replica', async () => {
    const errorsBefore = new Map<DataRegion, number>();

    for (const region of OTHER_REGIONS) {
      errorsBefore.set(region, await applyErrors(region));
    }

    try {
      await withNextBuild([AddProbeColumn1999999999990], async (next) => {
        await next.migrate(HOME_DATA_REGION);
        await writeProbeRow('probe-stopped');

        for (const region of OTHER_REGIONS) {
          await waitUntil(
            `the apply of ${region} fails`,
            async () =>
              (await applyErrors(region)) > (errorsBefore.get(region) ?? 0) ||
              null,
            APPLY_WAIT
          );
          await expect(registryRows(region)).resolves.toEqual([]);
        }

        for (const region of OTHER_REGIONS) {
          await waitUntil(
            `the pool of ${region} migrates`,
            () =>
              next.migrate(region).then(
                () => true,
                (error: Error) => {
                  if (!error.message.includes('Not applied')) throw error;

                  return null;
                }
              ),
            APPLY_WAIT
          );
        }

        await waitUntilReplicated('probe-stopped');
      });
    } finally {
      await removeProbeMigrations();
    }
  }, 180000);

  it('finds nothing to expand on a pool of the current build', async () => {
    for (const region of DATA_REGIONS) {
      await expect(topology.expand(region)).resolves.toBeUndefined();
    }
  }, 60000);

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

  it.each(
    DATA_REGIONS.flatMap((region) =>
      (Object.keys(MAILED_PAGES) as MailedLinkPath[]).map(
        (page) => [region, page] as const
      )
    )
  )(
    'mails a link of %s to /%s that only the pool of its region accepts',
    async (region, page) => {
      const address = await requestMail(region, page);
      const link = mailLink(await waitForMailHtml(address));
      const { route, body, refusal } = MAILED_PAGES[page];
      const linkRegion = link.searchParams.get('region');

      expect(link.origin).toBe(TOPOLOGY_SPA_ORIGIN);
      // CLIENT_URL ends with a slash, which the SPA drops.
      expect(link.pathname.replace(/^\/+/, '')).toBe(page);

      if (!isDataRegion(linkRegion)) {
        throw new Error(`the link names no region: ${link.href}`);
      }

      // The page sends the token to the API host of the region of the link.
      const open = (target: DataRegion): Promise<ApiAnswer> =>
        api(target, route, {
          method: 'POST',
          origin: TOPOLOGY_SPA_ORIGIN,
          body: { ...body, token: link.searchParams.get('token') }
        });

      // Every region holds the account, so only the token keeps them apart.
      for (const other of DATA_REGIONS) {
        if (other === region) continue;

        await expect(open(other)).resolves.toMatchObject({
          status: 422,
          body: { errorKey: refusal }
        });
      }

      const opened = await open(linkRegion);
      const { errorKey } = opened.body as { errorKey?: string };

      // The key is in the comparison so that a failure names the refusal.
      expect({ status: opened.status, errorKey }).toEqual({ status: 200 });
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

  it('refuses each settings write on the pool of another region with no audit row, and takes it on the home pool', async () => {
    const [superRole] = await topology.settings.query<Array<{ id: string }>>(
      'SELECT "id" FROM "roles" WHERE "is_super" LIMIT 1'
    );
    const [resource] = await topology.settings.query<Array<{ id: string }>>(
      'SELECT "id" FROM "resources" ORDER BY "name" LIMIT 1'
    );
    const settingsActions = [
      AuditAction.ROLE_CREATE,
      AuditAction.RESOURCE_UPDATE,
      AuditAction.FEATURE_FLAG_CREATE,
      AuditAction.REGION_STATUS_UPDATE
    ];
    const writes = (region: DataRegion): Array<[string, ApiRequest]> => [
      [
        '/roles',
        { method: 'POST', body: { name: `topology-${randomUUID()}` } }
      ],
      [
        `/rbac/resources/${resource.id}`,
        { method: 'PATCH', body: { description: 'Topology probe' } }
      ],
      [
        '/admin/feature-flags',
        {
          method: 'POST',
          body: { key: `topology-${randomUUID()}`, enabled: false }
        }
      ],
      [`/admin/regions/${region}`, { method: 'PUT', body: { public: true } }]
    ];
    const settingsAuditRows = (region: DataRegion, actorId: string) =>
      topology.pools[region].admin
        .getRepository(AuditLog)
        .countBy({ actorId, action: In(settingsActions) });

    for (const region of OTHER_REGIONS) {
      const administrator = await seedAccount([superRole.id]);
      const token = await signIn(region, administrator);

      for (const [path, request] of writes(region)) {
        await expect(
          api(region, path, { ...request, token })
        ).resolves.toMatchObject({
          status: 409,
          body: { errorKey: ErrorKeys.REGIONS.SETTINGS_READ_ONLY }
        });
      }

      await expect(settingsAuditRows(region, administrator.id)).resolves.toBe(
        0
      );
    }

    const administrator = await seedAccount([superRole.id]);
    const [[path, request]] = writes(HOME_DATA_REGION);

    await expect(
      api(HOME_DATA_REGION, path, {
        ...request,
        token: await signIn(HOME_DATA_REGION, administrator)
      })
    ).resolves.toMatchObject({ status: 201 });
    await expect(
      settingsAuditRows(HOME_DATA_REGION, administrator.id)
    ).resolves.toBe(1);
  }, 120000);

  it('records a plan change that the settings side hid from the change log once in the database of every region', async () => {
    const [{ id }] = await topology.settings.query<Array<{ id: string }>>(
      `INSERT INTO "plans" ("key", "name", "billing_mode", "interval", "active", "prices")
       VALUES ($1, 'Topology Probe', 'fixed', 'month', false, '{}') RETURNING "id"`,
      [`topology-${randomUUID()}`]
    );
    const perRegion = (count: number): Record<string, number> =>
      Object.fromEntries(DATA_REGIONS.map((region) => [region, count]));
    const waitUntilRecorded = (count: number) =>
      waitUntil(
        `every pool records ${count} change(s) of the plan`,
        async () =>
          Object.values(
            await auditRowsByRegion(AuditAction.BILLING_CATALOG_CHANGE, id)
          ).every((rows) => rows >= count) || null,
        CATALOG_WAIT
      );

    try {
      await waitUntilRecorded(1);
      await topology.settings.transaction(async (manager) => {
        await manager.query(
          `UPDATE "plans" SET "prices" = '{"paddle": {"currency": "USD", "amountMinor": 1}}' WHERE "id" = $1`,
          [id]
        );
        await manager.query(
          `DELETE FROM "settings_change_log" WHERE "table_name" = 'plans' AND "keys" @> $1::jsonb`,
          [JSON.stringify([id])]
        );
      });
      await waitUntilRecorded(2);

      for (const region of DATA_REGIONS) {
        const ages = await gaugeValues(
          region,
          BILLING_CATALOG_CHANGE_METRIC_NAME
        );

        // The limit of the alert rule.
        expect(ages.every((age) => age !== null && age < 900)).toBe(true);

        const watched = await gaugeValues(
          region,
          BILLING_CATALOG_WATCH_METRIC_NAME
        );

        expect(watched.every((age) => age !== null && age < 60)).toBe(true);
      }
    } finally {
      await topology.settings.query('DELETE FROM "plans" WHERE "id" = $1', [
        id
      ]);
    }

    await waitUntilRecorded(3);
    await expect(
      auditRowsByRegion(AuditAction.BILLING_CATALOG_CHANGE, id)
    ).resolves.toEqual(perRegion(3));
  }, 240000);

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

  it('keeps the grants on a resource that the new build lacks in every pool until the last step of the deploy', async () => {
    const adminToken = await signInAdministrator();
    const { roleId } = await createReaderRole(adminToken);
    const probe = `topology-${randomUUID()}`;
    const subject = `Topology${randomUUID().replaceAll('-', '')}`;

    // The resource of a controller that only the previous build has.
    await topology.settings.transaction(async (manager) => {
      const [{ id }] = await manager.query<Array<{ id: string }>>(
        `INSERT INTO "resources" ("name", "subject", "display_name", "action_names")
         VALUES ($1, $2, 'Topology Probe', '{read}') RETURNING "id"`,
        [probe, subject]
      );

      await manager.query(
        `WITH "granted" AS (
           INSERT INTO "permissions" ("resource_id", "action_id")
           SELECT $1, "id" FROM "actions" WHERE "name" = 'read' RETURNING "id"
         )
         INSERT INTO "role_permissions" ("role_id", "permission_id")
         SELECT $2, "id" FROM "granted"`,
        [id, roleId]
      );
    });
    await waitUntilApplied(await settingsVersion());

    const holder = await seedAccount([roleId]);
    const tokens = {} as Record<DataRegion, string>;
    const holdsGrant = async (region: DataRegion): Promise<boolean> => {
      const { status, body } = await api(region, '/auth/permissions', {
        token: tokens[region]
      });

      expect(status).toBe(200);

      return JSON.stringify(body).includes(subject);
    };
    const isOrphaned = async (): Promise<boolean> => {
      const [row] = await topology.settings.query<Array<{ orphaned: boolean }>>(
        'SELECT "is_orphaned" AS "orphaned" FROM "resources" WHERE "name" = $1',
        [probe]
      );

      return row.orphaned;
    };

    try {
      for (const region of DATA_REGIONS) {
        tokens[region] = await signIn(region, holder);

        await expect(holdsGrant(region)).resolves.toBe(true);
      }

      await stopServer(await topology.startNode(HOME_DATA_REGION));
      await waitUntilApplied(await settingsVersion());

      await expect(isOrphaned()).resolves.toBe(false);

      for (const region of DATA_REGIONS) {
        await expect(holdsGrant(region)).resolves.toBe(true);
      }

      await topology.orphanResources();

      for (const region of DATA_REGIONS) {
        await waitUntil(
          `the pool of ${region} drops the grant on the orphaned resource`,
          async () => ((await holdsGrant(region)) ? null : true),
          APPLY_WAIT
        );
      }

      const orphaned = await topology.settings.query<Array<{ name: string }>>(
        'SELECT "name" FROM "resources" WHERE "is_orphaned"'
      );

      // The resources that the build declares stay.
      expect(orphaned).toEqual([{ name: probe }]);
    } finally {
      await topology.settings.query(
        `DELETE FROM "permissions" p USING "resources" r
         WHERE r."id" = p."resource_id" AND r."name" = $1`,
        [probe]
      );
      await topology.settings.query(
        'DELETE FROM "resources" WHERE "name" = $1',
        [probe]
      );
    }
  }, 180000);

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
    // A pool deletes a member row whose rule its replica does not hold.
    await waitUntilApplied(await settingsVersion());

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

  it('makes every pool take the settings of a restored primary, and shows no pool a part of them', async () => {
    const adminToken = await signInAdministrator();
    const kept = await createReaderRole(adminToken);

    await dumpSettings();

    const removed = await waitUntil(
      'the home pool writes the settings again',
      () => createReaderRole(adminToken).catch(() => null),
      APPLY_WAIT
    );
    const keptHolder = await seedAccount([kept.roleId]);
    const removedHolder = await seedAccount([removed.roleId]);
    const keptTokens = {} as Record<DataRegion, string>;
    const removedTokens = {} as Record<DataRegion, string>;

    for (const region of DATA_REGIONS) {
      keptTokens[region] = await signIn(region, keptHolder);
      removedTokens[region] = await signIn(region, removedHolder);

      await expect(
        api(region, '/roles', { token: keptTokens[region] })
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        api(region, '/roles', { token: removedTokens[region] })
      ).resolves.toMatchObject({ status: 200 });
    }

    const members = (region: DataRegion, roleId: string): Promise<number> =>
      topology.pools[region].admin.getRepository(UserRole).countBy({ roleId });
    const replicaHolds = (
      region: DataRegion,
      roleId: string
    ): Promise<boolean> =>
      withReplica(region, async (replica) => {
        const rows = await replica.query<unknown[]>(
          'SELECT 1 FROM "roles" WHERE "id" = $1',
          [roleId]
        );

        return rows.length > 0;
      });

    await restoreSettings();
    // The search path of a role is not in a restored database before the boot
    // steps, and a node keeps the connections that it opens until then.
    await waitUntilHeartbeat(
      HOME_DATA_REGION,
      (age) => age < STALE_HEARTBEAT_S
    );
    await waitUntil(
      'the home pool takes the restored settings',
      () =>
        topology.boot(HOME_DATA_REGION).then(
          () => true,
          () => null
        ),
      APPLY_WAIT
    );

    // The subscription of a replica has nothing to continue.
    await expect(
      topology.settings.query('SELECT 1 FROM "pg_replication_slots"')
    ).resolves.toEqual([]);

    for (const region of OTHER_REGIONS) {
      // A boot of the pool does not notice it.
      await topology.boot(region);
      await expect(replicaHolds(region, removed.roleId)).resolves.toBe(true);
      // Only the age of the heartbeat shows it, while the home pool writes it.
      await waitUntilHeartbeat(region, (age) => age > STALE_HEARTBEAT_S);
      await waitUntilHeartbeat(
        HOME_DATA_REGION,
        (age) => age < STALE_HEARTBEAT_S
      );

      // The copy of one table fails until its privilege returns. A lock would
      // hold the creation of the slot, before the replica is emptied.
      await topology.settings.query(
        `REVOKE SELECT ON "roles" FROM "${REPLICATION_ROLE}"`
      );

      const { resync } = await resyncAgainstReader(region);

      try {
        // The new epoch makes an apply check every membership row.
        await waitUntil(
          `the replica of ${region} copies the new epoch and no role`,
          () =>
            withReplica(region, async (replica) => {
              const [{ epochs, roles }] = await replica.query<
                Array<{ epochs: number; roles: number }>
              >(
                `SELECT (SELECT count(*)::int FROM "roles") AS "roles",
                        (SELECT count(*)::int FROM "settings_change_epoch") AS "epochs"`
              );

              return (epochs === 1 && roles === 0) || null;
            }),
          APPLY_WAIT
        );
        // The poll of each node comes in this time.
        await pause(SETTINGS_POLL_INTERVAL_MS * 2);
        expect(await members(region, kept.roleId)).toBe(1);
        // The settings role reads nothing: no series, and no scrape that fails.
        expect(await heartbeatAges(region)).toEqual(
          topology.pools[region].nodes.map(() => null)
        );

        const settingsRole = new DataSource({
          ...replicaOptions(region),
          entities: [],
          ...sourceLogin('settings')
        });

        await settingsRole.initialize();

        try {
          for (const table of SETTINGS_TABLES) {
            await expect(
              settingsRole.query(`SELECT 1 FROM "${table}" LIMIT 0`)
            ).rejects.toThrow(`permission denied for table ${table}`);
          }
        } finally {
          await settingsRole.destroy();
        }
      } finally {
        await topology.settings.query(
          `GRANT SELECT ON "roles" TO "${REPLICATION_ROLE}"`
        );
      }

      await resync;
      await waitUntilHeartbeat(region, (age) => age < STALE_HEARTBEAT_S);
    }

    for (const region of DATA_REGIONS) {
      await waitUntil(
        `the pool of ${region} refuses a role that the restore removed`,
        async () => {
          const { status } = await api(region, '/roles', {
            token: removedTokens[region]
          });

          return status === 403 ? status : null;
        },
        APPLY_WAIT
      );
      await waitUntil(
        `the pool of ${region} deletes the membership rows of that role`,
        async () => (await members(region, removed.roleId)) === 0 || null,
        APPLY_WAIT
      );

      expect(await members(region, kept.roleId)).toBe(1);
      await expect(
        api(region, '/roles', { token: keptTokens[region] })
      ).resolves.toMatchObject({ status: 200 });
    }

    // The replica follows the restored primary.
    const revoked = await api(
      HOME_DATA_REGION,
      `/roles/${kept.roleId}/permissions/${kept.permissionId}`,
      { method: 'DELETE', token: adminToken }
    );

    expect(revoked.status).toBe(200);

    for (const region of DATA_REGIONS) {
      await waitUntil(
        `the pool of ${region} refuses the revoked grant`,
        async () => {
          const { status } = await api(region, '/roles', {
            token: keptTokens[region]
          });

          return status === 403 ? status : null;
        },
        APPLY_WAIT
      );
    }
  }, 300000);

  it.each([...OTHER_REGIONS])(
    'refuses a resync of %s from a primary that still has its slot or does not publish a table, and keeps the replica',
    async (region) => {
      const table = `"${SETTINGS_SCHEMA}"."region_registry"`;
      const subscriptions = () =>
        withReplica(region, (replica) =>
          replica.query<Array<{ name: string; enabled: boolean }>>(
            `SELECT s."subname" AS "name", s."subenabled" AS "enabled"
             FROM "pg_subscription" s JOIN "pg_database" d ON d."oid" = s."subdbid"
             WHERE d."datname" = current_database()`
          )
        );
      const before = await subscriptions();
      const slot = settingsSubscription(region);

      expect(before).toEqual([{ name: slot, enabled: true }]);

      // A run that stopped before its swap left a subscription.
      await withReplica(region, (replica) =>
        replica.query(
          `CREATE SUBSCRIPTION "${slot}_next" CONNECTION 'dbname=unused' PUBLICATION "${SETTINGS_PUBLICATION}" WITH (connect = false, slot_name = NONE)`
        )
      );
      await expect(topology.resync(region)).rejects.toThrow(
        `replication slot "${slot}" already exists`
      );
      await expect(subscriptions()).resolves.toEqual(before);

      // Without its slot the primary is as a restored one.
      await withReplica(region, (replica) =>
        replica.query(`ALTER SUBSCRIPTION "${slot}" DISABLE`)
      );

      try {
        await waitUntil('the slot is free', async () => {
          const slots = await topology.settings.query<unknown[]>(
            'SELECT 1 FROM "pg_replication_slots" WHERE "slot_name" = $1 AND "active"',
            [slot]
          );

          return slots.length === 0 || null;
        });
        await topology.settings.query('SELECT pg_drop_replication_slot($1)', [
          slot
        ]);
        await topology.settings.query(
          `ALTER PUBLICATION "${SETTINGS_PUBLICATION}" DROP TABLE ${table}`
        );
        await expect(topology.resync(region)).rejects.toThrow(
          'The settings primary does not publish: region_registry.'
        );
        await expect(subscriptions()).resolves.toEqual([
          { name: slot, enabled: false }
        ]);
        await expect(
          withReplica(region, (replica) =>
            replica.query<unknown[]>('SELECT 1 FROM "roles" LIMIT 1')
          )
        ).resolves.toHaveLength(1);
      } finally {
        await topology.boot(HOME_DATA_REGION);
        await topology.resync(region);
      }

      await expect(subscriptions()).resolves.toEqual(before);
    },
    120000
  );

  it('refuses a resync of a pool that has no replica', async () => {
    await expect(topology.resync(HOME_DATA_REGION)).rejects.toThrow(
      'has no replica of the settings'
    );
  });

  it('keeps every other pool serving while the settings primary is down, starts a node there, and applies a later change when it returns', async () => {
    const adminToken = await signInAdministrator();
    const { roleId, permissionId } = await createReaderRole(adminToken);
    const holder = await seedAccount([roleId]);
    const tokens = {} as Record<DataRegion, string>;

    await whileSettingsPrimaryIsDown(async () => {
      // The outage is real: the home pool cannot read its settings.
      await expect(
        api(HOME_DATA_REGION, '/roles', { token: adminToken })
      ).resolves.toMatchObject({ status: 500 });

      for (const region of OTHER_REGIONS) {
        tokens[region] = await signIn(region, holder);

        for (const _node of topology.pools[region].nodes) {
          await expect(
            api(region, '/roles', { token: tokens[region] })
          ).resolves.toMatchObject({ status: 200 });
        }

        await topology.boot(region);

        const node = await topology.startNode(region);

        try {
          const { status } = await fetch(
            `http://127.0.0.1:${node.port}/api/v1/roles`,
            { headers: { authorization: `Bearer ${tokens[region]}` } }
          );

          expect(status).toBe(200);
        } finally {
          await stopServer(node);
        }

        await waitUntilHeartbeat(region, (age) => age > STALE_HEARTBEAT_S);
      }
    });

    const revoked = await waitUntil(
      'the home pool writes the settings again',
      async () => {
        const answer = await api(
          HOME_DATA_REGION,
          `/roles/${roleId}/permissions/${permissionId}`,
          { method: 'DELETE', token: adminToken }
        );

        return answer.status === 500 ? null : answer;
      },
      APPLY_WAIT
    );

    expect(revoked.status).toBe(200);

    for (const region of OTHER_REGIONS) {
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
      await waitUntilHeartbeat(region, (age) => age < STALE_HEARTBEAT_S);
    }
  }, 180000);
});
