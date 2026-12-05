import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import { DataSource, In } from 'typeorm';
import { settingsDataSourceOf } from './settings-data-source';
import {
  ErrorKeys,
  REAUTH_PROOF_MAX_AGE_SECONDS,
  STEP_UP_OPERATION,
  SYSTEM_ROLES,
  TOKEN_PURPOSE
} from '@app/shared/constants';
import { CoreModule } from '../src/modules/core/core.module';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { PurposeTokenService } from '../src/modules/auth/services/purpose-token.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { Permission } from '../src/modules/auth/entities/permission.entity';
import { Role } from '../src/modules/auth/entities/role.entity';
import { REAUTH_PROOF_COOKIE } from '../src/modules/auth/constants/oauth.constants';
import { UsersService } from '../src/modules/users/services/users.service';
import { User } from '../src/modules/users/entities/user.entity';
import { cookieName } from '../src/common/utils/host-cookie';
import { type EventStream, openEventStream } from './event-stream';
import { waitUntil } from './eventually';
import {
  type ServerProcess,
  startListeningServer,
  stopServer
} from './server-process';

const {
  REDIS_URL,
  POOL_BALANCER_URL,
  POOL_NODE_URLS,
  POOL_REDIS_URL,
  POOL_LOKI_URL
} = process.env;

// Two processes of the built server by default. With POOL_BALANCER_URL (the CI
// job "Pool – two nodes") every request goes through deploy/caddy/cell.caddy,
// the node counters tell which node answered, and a case repeats until its
// requests reached both nodes.
const runWithRedis =
  REDIS_URL && process.env['DB_HOST'] ? describe : describe.skip;

const CROSS_TIMEOUT_MS = 30_000;

function startNode(name: string): Promise<ServerProcess> {
  // Each test sends its own client address, so its rate limits are its own.
  return startListeningServer(`node ${name}`, { TRUSTED_PROXIES: 'loopback' });
}

/** The samples of a metric in a Prometheus text body, summed. */
function metricSum(body: string, name: string): number {
  return body
    .split('\n')
    .filter(
      (line) => line.startsWith(`${name}{`) || line.startsWith(`${name} `)
    )
    .reduce(
      (sum, line) => sum + Number(line.slice(line.lastIndexOf(' ') + 1)),
      0
    );
}

const RUN = (Date.now() % 0x10000).toString(16);

interface LokiStreams {
  data: { result: { stream: Record<string, string> }[] };
}

/**
 * The node (container name) of the stored line that holds `requestId`, or
 * null while the log store of the pool has no such line.
 */
async function loggedNodeOf(
  loki: string,
  requestId: string
): Promise<string | null> {
  const url = new URL('/loki/api/v1/query_range', loki);

  url.searchParams.set('query', `{service="server"} |= "${requestId}"`);
  url.searchParams.set('start', String((Date.now() - 3_600_000) * 1_000_000));

  const response = await fetch(url);

  if (!response.ok) return null;

  const {
    data: { result }
  } = (await response.json()) as LokiStreams;

  return result.find(({ stream }) => stream['node'])?.stream['node'] ?? null;
}

/**
 * A client address of the documentation range, one for each case, round and
 * run: the rate limits live in Redis, which outlives one run.
 */
function clientAddress(testCase: number, round: number): string {
  return `2001:db8:${RUN}:${testCase}::${round.toString(16)}`;
}

interface Answer {
  status: number;
  body: unknown;
  /** The index of the node that answered. */
  node: number;
}

interface Call {
  method: string;
  headers?: Record<string, string>;
  body?: unknown;
}

runWithRedis('two nodes of one pool (e2e)', () => {
  const tag = `two-node-${Date.now()}`;
  const emails = {
    viewer: `${tag}-viewer@example.com`,
    prover: `${tag}-prover@example.com`
  };
  const roleName = `${tag}-viewer`;
  const balancer = POOL_BALANCER_URL ? new URL(POOL_BALANCER_URL) : null;

  let context: INestApplication;
  let redis: Redis;
  let processes: ServerProcess[] = [];
  let nodeUrls: URL[] = [];
  let logStore = '';
  let viewer: User;
  let prover: User;
  const streams: EventStream[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    context = moduleRef.createNestApplication();
    await context.init();
    // The e2e setup moves REDIS_URL of this process to its own database; the
    // nodes of a pool keep the database of their compose file.
    redis = new Redis((balancer ? POOL_REDIS_URL : REDIS_URL) ?? '');

    const dataSource = context.get(DataSource);
    const users = dataSource.getRepository(User);
    const saveUser = (email: string) =>
      users.save(
        users.create({
          email,
          name: 'Two Node',
          isEmailVerified: true,
          password: null
        })
      );

    viewer = await saveUser(emails.viewer);
    prover = await saveUser(emails.prover);

    const roleService = context.get(RoleService);
    const userRole = await settingsDataSourceOf(context)
      .getRepository(Role)
      .findOneByOrFail({ name: SYSTEM_ROLES.USER });
    const searchUser = await settingsDataSourceOf(context)
      .getRepository(Permission)
      .findOne({
        where: { action: { name: 'search' }, resource: { subject: 'User' } },
        relations: { action: true, resource: true }
      });

    if (!searchUser) throw new Error('Permission search:User missing');

    const viewerRole = await roleService.create(
      { name: roleName },
      { ability: SYSTEM_ABILITY }
    );

    await roleService.setPermissionsForRole(
      viewerRole.id,
      [{ permissionId: searchUser.id }],
      { ability: SYSTEM_ABILITY }
    );

    for (const roleId of [userRole.id, viewerRole.id]) {
      await roleService.assignRoleToUser(viewer.id, roleId, {
        ability: SYSTEM_ABILITY
      });
    }

    await roleService.assignRoleToUser(prover.id, userRole.id, {
      ability: SYSTEM_ABILITY
    });

    if (balancer) {
      nodeUrls = (POOL_NODE_URLS ?? '').split(',').map((url) => new URL(url));

      if (nodeUrls.length !== 2) {
        throw new Error(
          `POOL_NODE_URLS must name 2 nodes: '${POOL_NODE_URLS}'`
        );
      }

      if (!POOL_LOKI_URL) {
        throw new Error('POOL_LOKI_URL must name the log store of the pool');
      }

      logStore = POOL_LOKI_URL;
    } else {
      processes = await Promise.all([startNode('A'), startNode('B')]);
      nodeUrls = processes.map(
        ({ port }) => new URL(`http://127.0.0.1:${port}`)
      );
    }
  }, 120000);

  afterAll(async () => {
    for (const stream of streams) stream.close();

    await Promise.all(processes.map((node) => stopServer(node)));

    if (context) {
      const dataSource = context.get(DataSource);

      // Users first, as in sse-cross-instance.e2e-spec.ts: a pool apply of
      // the role delete then finds no membership rows to delete.
      await dataSource
        .getRepository(User)
        .delete({ email: In(Object.values(emails)) });
      await settingsDataSourceOf(context)
        .getRepository(Role)
        .delete({ name: roleName });
    }

    await context?.close();
    await redis?.quit();
  });

  async function accessTokenOf(user: User): Promise<string> {
    const { tokens } = await context
      .get(AuthService)
      .login(await context.get(UsersService).findOne(user.id, SYSTEM_ABILITY), {
        userAgent: 'two-node-e2e',
        ipAddress: '203.0.113.40'
      });

    return tokens.access_token;
  }

  function nodeMetric(name: string): Promise<number[]> {
    return Promise.all(
      nodeUrls.map(async (url) =>
        metricSum(await (await fetch(new URL('/metrics', url))).text(), name)
      )
    );
  }

  /** The node whose metric grew since `before`. */
  function nodeThatGrew(name: string, before: number[]): Promise<number> {
    return waitUntil(`a node counts ${name}`, async () => {
      const index = (await nodeMetric(name)).findIndex(
        (value, i) => value > before[i]
      );

      return index === -1 ? null : index;
    });
  }

  /**
   * Sends a request to node `node`, or through the balancer, which picks the
   * node itself; the answer names the node that answered.
   */
  async function send(
    node: number,
    path: string,
    { method, headers = {}, body }: Call
  ): Promise<Answer> {
    const before = balancer ? await nodeMetric('http_requests_total') : [];
    const response = await fetch(
      new URL(`/api/v1${path}`, balancer ?? nodeUrls[node]),
      {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
      }
    );
    const text = await response.text();

    return {
      status: response.status,
      body: text ? (JSON.parse(text) as unknown) : null,
      node: balancer ? await nodeThatGrew('http_requests_total', before) : node
    };
  }

  /** Runs rounds until one round reports that its requests crossed nodes. */
  async function untilCrossed(
    link: string,
    round: (n: number) => Promise<boolean>
  ): Promise<void> {
    let n = 0;

    await waitUntil(link, async () => ((await round(n++)) ? true : null), {
      timeoutMs: CROSS_TIMEOUT_MS
    });
  }

  it('refuses on one node a step-up proof that the other node spent', async () => {
    const accessToken = await accessTokenOf(prover);

    await untilCrossed('the proof reaches both nodes', async (round) => {
      const proof = context.get(PurposeTokenService).sign(
        {
          sub: prover.id,
          operation: STEP_UP_OPERATION.SESSION_REVOKE,
          jti: randomUUID()
        },
        {
          purpose: TOKEN_PURPOSE.REAUTH_PROOF,
          expiresIn: REAUTH_PROOF_MAX_AGE_SECONDS
        }
      );
      const revokeOthers = (node: number) =>
        send(node, '/auth/sessions', {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${accessToken}`,
            cookie: `${cookieName(REAUTH_PROOF_COOKIE, true)}=${proof}`,
            'x-forwarded-for': clientAddress(1, round)
          },
          body: {}
        });

      const first = await revokeOthers(0);

      expect(first.status).toBe(200);

      const second = await revokeOthers(1);

      expect(second.status).toBe(403);
      expect(second.body).toEqual(
        expect.objectContaining({ errorKey: ErrorKeys.AUTH.REAUTH_REQUIRED })
      );

      return first.node !== second.node;
    });
  });

  it('counts the sign-in attempts of both nodes against one limit', async () => {
    // The login route allows 3 attempts a minute from one address. A node that
    // saw fewer than 3 of the attempts refuses the fourth only by a shared count.
    await untilCrossed('the attempts reach both nodes', async (round) => {
      const answers: Answer[] = [];

      for (const node of [0, 1, 0, 1]) {
        answers.push(
          await send(node, '/auth/login', {
            method: 'POST',
            headers: { 'x-forwarded-for': clientAddress(2, round) },
            body: {
              email: `${tag}-nobody-${round}@example.com`,
              password: 'Wrong-pass-42'
            }
          })
        );
      }

      expect(answers.map(({ status }) => status)).toEqual([401, 401, 401, 429]);

      const [, , , { node: last }] = answers;

      return answers.slice(0, 3).some(({ node }) => node !== last);
    });
  });

  // Only the pool of the CI job runs a log store. The case is not registered
  // without it, because the Redis-backed step reads a skipped test as a run
  // that did not see Redis.
  if (balancer) {
    it('finds the request of each node in the log store of the pool by its X-Request-Id', async () => {
      const served = new Map<number, string>();
      let n = 0;

      await waitUntil(
        'requests reach both nodes',
        async () => {
          const requestId = `two-node-log-${RUN}-${n++}`;
          const answer = await send(0, '/config/region', {
            method: 'GET',
            headers: { 'x-request-id': requestId }
          });

          expect(answer.status).toBe(200);
          served.set(answer.node, requestId);

          return served.size === 2 || null;
        },
        { timeoutMs: CROSS_TIMEOUT_MS }
      );

      const loggedNodes = await Promise.all(
        [...served.values()].map((requestId) =>
          waitUntil(
            `the log store holds ${requestId}`,
            () => loggedNodeOf(logStore, requestId),
            { timeoutMs: CROSS_TIMEOUT_MS, intervalMs: 500 }
          )
        )
      );

      expect(new Set(loggedNodes).size).toBe(2);
    }, 90_000);
  }

  it('delivers to a stream on one node the push that a request on the other node raises', async () => {
    const accessToken = await accessTokenOf(viewer);
    const streamsBefore = balancer
      ? await nodeMetric('sse_connections_active')
      : [];
    const stream = await openEventStream(balancer ?? nodeUrls[1], accessToken);

    streams.push(stream);

    const streamNode = balancer
      ? await nodeThatGrew('sse_connections_active', streamsBefore)
      : 1;
    const pushes = () =>
      stream
        .events()
        .filter(
          (event) =>
            event.type === 'user_crud_events' && event.userId === viewer.id
        ).length;

    // A node finds the recipients in the shared registry, so the stream must
    // be in it before another node raises the push.
    await waitUntil('the registry holds the stream', async () => {
      const members = await redis.zrange('nexus:sse:users', 0, -1);

      return members.some((member) => member.endsWith(viewer.id)) || null;
    });

    await untilCrossed(
      'a push of the other node reaches the stream',
      async (round) => {
        const seen = pushes();
        const renamed = await send(1 - streamNode, '/auth/profile', {
          method: 'PATCH',
          headers: { authorization: `Bearer ${accessToken}` },
          body: { name: `Two Node Renamed ${round}` }
        });

        expect(renamed.status).toBe(200);

        await waitUntil('the stream receives the push', () =>
          Promise.resolve(pushes() > seen ? true : null)
        );

        return renamed.node !== streamNode;
      }
    );
  });
});
