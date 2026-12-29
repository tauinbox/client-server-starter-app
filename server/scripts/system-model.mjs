/**
 * The fact model of the whole system, for `architecture/system-model.json`:
 * the regions, the pool behind the balancer, the failover parts, the services,
 * the data sources and their replication, the entities and their links, the
 * queues, the route files, the server modules and the client features.
 * `dependency-graph.mjs` writes and checks the file with the other graphs.
 *
 * Every fact is read from a file of the repository. A fact that a script
 * cannot classify or name by itself has a row in a closed map below
 * (`SERVICES`, `SERVER_MODULES`, `CALL_LABELS`, `INTEGRATIONS`,
 * `ID_REFERENCES`), and a fact with no row fails the run, so a new service,
 * server module, call or id column gets its row in the change that adds it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';

import { entitySources } from './data-source-boundary.mjs';
import { productionLinks, sharedServiceConstants } from './docker-graph.mjs';
// A deep path: Node runs this file without the `@app/shared` alias.
import {
  DATA_REGIONS,
  REGIONS,
  writesSettings
} from '../../shared/src/constants/data-region.constants.ts';

export const SYSTEM_MODEL_FILE = 'architecture/system-model.json';

const PROD_COMPOSE = 'docker-compose.yml';
const POOL_CI_COMPOSE = 'deploy/ci/compose.yml';
const CELL_CADDY = 'deploy/caddy/cell.caddy';
const DEPLOY_POOLS = '.github/deploy-pools.json';

/** The class, the name for a reader and the role of each compose service. */
const SERVICES = {
  client: {
    class: 'app',
    title: 'Web client',
    role: 'Gives the browser the files of the Angular application'
  },
  db: {
    class: 'data',
    title: 'PostgreSQL',
    role: 'Holds the data of the region and the settings'
  },
  grafana: {
    class: 'observability',
    title: 'Grafana',
    role: 'Shows the metrics and the logs, and sends the alerts'
  },
  loki: {
    class: 'observability',
    title: 'Loki',
    role: 'Stores the logs of the API server'
  },
  'log-collector': {
    class: 'observability',
    title: 'Log collector',
    role: 'Receives the log lines and sends them to Loki'
  },
  mail: {
    class: 'mail',
    title: 'Mail relay',
    role: 'Delivers the mail of the application'
  },
  prometheus: {
    class: 'observability',
    title: 'Prometheus',
    role: 'Collects and stores the metrics'
  },
  redis: {
    class: 'data',
    title: 'Redis',
    role: 'Holds the cache, the rate limits, the locks and the job queues'
  },
  server: {
    class: 'app',
    title: 'API server',
    role: 'Runs the business logic and the API (NestJS)'
  }
};

/**
 * The role of each folder of `server/src/modules`. A module with `parts` also
 * has the role of each of its folders.
 */
const SERVER_MODULES = {
  audit: { role: 'Records who did what, and shows the audit log' },
  auth: {
    role: 'Signs the users in, holds their sessions and checks their permissions'
  },
  billing: {
    role: 'Sells the plans and the products, and counts the usage'
  },
  core: {
    role: 'Holds the infrastructure that the other modules share',
    parts: {
      filters: 'Gives each error the same response format',
      health: 'Tells if the server is alive and ready',
      interceptors: 'Removes the hidden fields from each response',
      metrics: 'Gives Prometheus the metrics of the server',
      middleware: 'Adds a request ID, logs each request and checks its origin',
      region: 'Knows the data region of the pool',
      'region-registry': 'Holds the public status of each region',
      'settings-change-log': 'Tells each pool which settings changed'
    }
  },
  entitlements: {
    role: 'Tells which features and limits a user has from the plan and the purchases'
  },
  'error-tracking': {
    role: 'Groups the errors of the server and of the web client into issues'
  },
  'feature-flags': {
    role: 'Turns a feature on or off for all users or for some of them'
  },
  mail: { role: 'Puts the mail of the application into a queue and sends it' },
  notifications: {
    role: 'Sends live events to the browser and keeps the notifications of each user'
  },
  users: { role: 'Manages the user accounts and their roles' }
};

/**
 * The name for a reader and the role of each outside service. The key is the
 * integration of a region, or the `*_URL` constant of a service that every
 * region uses.
 */
const INTEGRATIONS = {
  DEFAULT_PWNED_RANGE_URL: {
    title: 'Pwned Passwords',
    role: 'Tells if a new password is in a known data breach'
  },
  facebookOAuth: { title: 'Facebook', role: 'Sign-in with a Facebook account' },
  googleOAuth: { title: 'Google', role: 'Sign-in with a Google account' },
  paddle: { title: 'Paddle', role: 'Payments and subscriptions' },
  turnstile: {
    title: 'Cloudflare Turnstile',
    role: 'Captcha of the public forms'
  },
  vkOAuth: { title: 'VK', role: 'Sign-in with a VK account' },
  yookassa: { title: 'YooKassa', role: 'Payments and subscriptions' }
};

/**
 * What each call between two services carries. The calls come from the config
 * files, not from this map.
 */
const CALL_LABELS = {
  'balancer -> client': 'pages of the application',
  'balancer -> server': 'API requests',
  'client -> server': 'API requests that skip the balancer',
  'grafana -> loki': 'reads the logs',
  'grafana -> prometheus': 'reads the metrics',
  'log-collector -> loki': 'writes the logs',
  'prometheus -> server': 'reads the metrics',
  'server -> db': 'SQL',
  'server -> log-collector': 'log lines',
  'server -> mail': 'SMTP',
  'server -> redis': 'cache, locks, jobs'
};

/**
 * What each `*Id` or `*Key` property of an entity names: an entity,
 * `external:<object>` of a provider, `polymorphic` (the row names its target
 * kind), or `none` (a value that names no stored row).
 */
const ID_REFERENCES = {
  'AuditLog.actorId': 'User',
  'AuditLog.requestId': 'none',
  'AuditLog.targetId': 'polymorphic',
  'BillingConsent.userId': 'User',
  'CreditBalance.customerId': 'Customer',
  'CreditLedger.customerId': 'Customer',
  'CreditLedger.refInvoiceId': 'Invoice',
  'CreditLedger.refUsageRecordId': 'UsageRecord',
  'Customer.defaultPaymentMethodId': 'PaymentMethod',
  'Customer.providerCustomerId': 'external:payment-provider-customer',
  'Customer.userId': 'User',
  'CustomerGrant.customerId': 'Customer',
  'CustomerGrant.sourceInvoiceId': 'Invoice',
  'ErrorEvent.issueId': 'ErrorIssue',
  'ErrorEvent.requestId': 'none',
  'ErrorEvent.userId': 'User',
  'FeatureFlag.updatedByUserId': 'User',
  'FeatureFlagRule.flagId': 'FeatureFlag',
  'FeatureFlagRuleUser.ruleId': 'FeatureFlagRule',
  'FeatureFlagRuleUser.userId': 'User',
  'Invoice.customerId': 'Customer',
  'Invoice.productId': 'Product',
  'Invoice.providerEventId': 'external:payment-provider-event',
  'Invoice.subscriptionId': 'Subscription',
  'OAuthAccount.providerId': 'external:oauth-provider-account',
  'OAuthAccount.userId': 'User',
  'PaymentMethod.customerId': 'Customer',
  'Permission.actionId': 'Action',
  'Permission.resourceId': 'Resource',
  'RefreshToken.sessionId': 'none',
  'RefreshToken.userId': 'User',
  'RolePermission.permissionId': 'Permission',
  'RolePermission.roleId': 'Role',
  'Subscription.customerId': 'Customer',
  'Subscription.paymentMethodId': 'PaymentMethod',
  'Subscription.planKey': 'Plan',
  'Subscription.providerSubscriptionId':
    'external:payment-provider-subscription',
  'UsageRecord.customerId': 'Customer',
  'UsageRecord.idempotencyKey': 'none',
  'UsageRecord.meterKey': 'none',
  'UsageRecord.subscriptionId': 'Subscription',
  'UserNotification.userId': 'User',
  'UserRole.roleId': 'Role',
  'UserRole.userId': 'User',
  'WebhookEvent.providerEventId': 'external:payment-provider-event'
};

const RELATION_DECORATORS = new Set([
  'ManyToMany',
  'ManyToOne',
  'OneToMany',
  'OneToOne'
]);
const ID_PROPERTY = /^[a-z][A-Za-z]*(Id|_id|Key)$/;
const ENTITY_FILE = /^server\/src\/.*\.entity\.ts$/;
const MODULES = 'server/src/modules';
const MODULE_DIR = /^server\/src\/modules\/([^/]+)\/(?:([^/]+)\/)?/;
// It imports nearly every module, so its imports say nothing about `core`.
const COMPOSITION_ROOT = `${MODULES}/core/core.module.ts`;
const TEST_FOLDER = 'testing';
const QUEUE_CALL = /registerQueue(?:Async)?\(/g;
const QUEUE_NAME =
  /registerQueue(?:Async)?\(\{\s*name:\s*(?:([A-Z][A-Z_]*)\b|'([^']+)')/g;
const STRING_CONST = /export const ([A-Z][A-Z_]*) = '([^']+)'/g;

let ROOT = '';

function read(file) {
  return readFileSync(join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
}

function tracked(...patterns) {
  return execFileSync('git', ['ls-files', '--', ...patterns], {
    cwd: ROOT,
    encoding: 'utf8'
  })
    .split('\n')
    .filter(Boolean);
}

function byName(a, b) {
  return a.localeCompare(b);
}

// --- regions and the pool ---------------------------------------------------

/** One row for each region; `pools` is the list of the deploy pools. */
export function regionFacts(pools) {
  const unknown = pools.filter(({ region }) => !DATA_REGIONS.includes(region));

  if (unknown.length > 0) {
    throw new Error(
      `${DEPLOY_POOLS} names a region that REGIONS does not hold: ${unknown.map(({ region }) => region).join(', ')}`
    );
  }

  return DATA_REGIONS.map((region) => {
    const { apiSubdomain, integrations, smtpProviderRegions } = REGIONS[region];
    const pool = pools.find((row) => row.region === region);

    return {
      name: region,
      home: writesSettings(region),
      apiSubdomain,
      integrations: [...integrations],
      smtpProviderRegions: [...smtpProviderRegions],
      deployedNodes: pool ? pool.serverNodes : null
    };
  });
}

function captured(pattern, text, what) {
  const match = pattern.exec(text);

  if (!match) throw new Error(`${what} not found`);

  return match;
}

/** The balancer, the node count and the failover parts of one pool. */
function poolFacts(prod) {
  const caddy = read(CELL_CADDY);
  const [, policy] = captured(
    /lb_policy\s+(\S+)/,
    caddy,
    `lb_policy in ${CELL_CADDY}`
  );
  const [, upstream, port] = captured(
    /dynamic a (\S+) (\d+)/,
    caddy,
    `the dynamic upstream in ${CELL_CADDY}`
  );
  const replicas = prod.services.server?.deploy?.replicas;

  if (replicas === undefined) {
    throw new Error(`deploy.replicas of server in ${PROD_COMPOSE} not found`);
  }

  // `!override` is a compose merge tag: the list under it stays a list.
  const ci = parseYaml(read(POOL_CI_COMPOSE), {
    customTags: [
      { tag: '!override', collection: 'seq', resolve: (list) => list }
    ]
  });
  const environment = ci.services?.server?.environment ?? {};
  const databaseHosts = String(environment.DB_HOST ?? '').split(',');
  const sentinel = /^redis-sentinel:\/\/([^?]+)\?name=(.+)$/.exec(
    String(environment.REDIS_URL ?? '')
  );

  if (databaseHosts.length < 2 || !sentinel) {
    throw new Error(
      `${POOL_CI_COMPOSE}: the server needs a DB_HOST list and a redis-sentinel:// REDIS_URL`
    );
  }

  return {
    balancer: {
      file: CELL_CADDY,
      policy,
      upstream,
      port: Number(port)
    },
    nodes: { file: PROD_COMPOSE, replicas: String(replicas) },
    failover: {
      file: POOL_CI_COMPOSE,
      databaseHosts,
      redisSentinel: { host: sentinel[1], master: sentinel[2] }
    }
  };
}

// --- services ---------------------------------------------------------------

/** `names` and the keys of the closed map `rows` must be the same set. */
function requireRows(names, rows, { map, what }) {
  const missing = names.filter((name) => !Object.hasOwn(rows, name));
  const stale = Object.keys(rows).filter((name) => !names.includes(name));
  const failures = [
    ...missing.map((name) => `no row for the ${what} ${name}`),
    ...stale.map((name) => `the row ${name} names no ${what}`)
  ];

  if (failures.length > 0) {
    throw new Error(
      `${map} of scripts/system-model.mjs: ${failures.join('; ')}`
    );
  }
}

/** Each compose service with its row; a service with no row throws. */
export function serviceFacts(services, rows = SERVICES) {
  const names = Object.keys(services).toSorted(byName);

  requireRows(names, rows, { map: 'SERVICES', what: 'service' });

  return names.map((name) => {
    // depends_on is a list of names or a map of name to condition.
    const { depends_on: dependsOn = [] } = services[name];

    return {
      name,
      ...rows[name],
      dependsOn: (Array.isArray(dependsOn)
        ? dependsOn
        : Object.keys(dependsOn)
      ).toSorted(byName)
    };
  });
}

/**
 * Each outside service with its row: the integrations of the regions, then
 * the `shared` services, which no region names because each one uses them.
 */
export function integrationFacts(
  regions,
  { shared = [], rows = INTEGRATIONS } = {}
) {
  const names = [
    ...new Set([...regions.flatMap((row) => row.integrations), ...shared])
  ];

  requireRows(names, rows, { map: 'INTEGRATIONS', what: 'integration' });

  return names.map((name) => ({ name, ...rows[name] }));
}

/** The services that the routes of the balancer reach. */
export function balancerLinks(caddy, serviceNames) {
  return serviceNames
    .filter((name) =>
      new RegExp(String.raw`\bnexus-\{args\[0\]\}-${name}[ :]\d+`).test(caddy)
    )
    .map((to) => ({ from: 'balancer', to }));
}

/**
 * A service that starts after another one also calls it. A pair with no link
 * names a config file that no reader of `docker-graph.mjs` understands.
 */
export function requireDependencyLinks(services, links) {
  const unread = services.flatMap(({ name, dependsOn }) =>
    dependsOn
      .filter((to) => !links.some((row) => row.from === name && row.to === to))
      .map((to) => `${name} -> ${to}`)
  );

  if (unread.length > 0) {
    throw new Error(
      `${PROD_COMPOSE}: depends_on names ${unread.join(', ')}, and scripts/docker-graph.mjs finds no such connection in a config file`
    );
  }
}

/** One call for each pair of `links`, with its label. */
export function callFacts(links, labels = CALL_LABELS) {
  const pairs = new Map(
    links.map(({ from, to }) => [`${from} -> ${to}`, { from, to }])
  );
  const keys = [...pairs.keys()].toSorted(byName);

  requireRows(keys, labels, { map: 'CALL_LABELS', what: 'call' });

  return keys.map((key) => ({ ...pairs.get(key), label: labels[key] }));
}

// --- entities ---------------------------------------------------------------

function decoratorsOf(node) {
  return (ts.getDecorators(node) ?? []).flatMap(({ expression }) =>
    ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)
      ? [{ name: expression.expression.text, args: expression.arguments }]
      : []
  );
}

// `() => Role` gives `Role`.
function arrowTarget(arg) {
  return arg && ts.isArrowFunction(arg) && ts.isIdentifier(arg.body)
    ? arg.body.text
    : null;
}

function tableName([arg]) {
  if (!arg) return null;

  if (ts.isStringLiteral(arg)) return arg.text;

  if (ts.isObjectLiteralExpression(arg)) {
    const name = arg.properties.find(
      (p) => ts.isPropertyAssignment(p) && p.name.getText() === 'name'
    );

    return name && ts.isStringLiteral(name.initializer)
      ? name.initializer.text
      : null;
  }

  return null;
}

/** The entity class that `text` declares: its table, relations and ids. */
export function parseEntity(text) {
  const source = ts.createSourceFile(
    'entity.ts',
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const found = [];

  for (const node of source.statements) {
    if (!ts.isClassDeclaration(node) || !node.name) continue;

    const entity = decoratorsOf(node).find(({ name }) => name === 'Entity');

    if (!entity) continue;

    const relations = [];
    const ids = [];

    for (const member of node.members) {
      if (!ts.isPropertyDeclaration(member)) continue;

      const property = member.name.getText();
      const decorators = decoratorsOf(member);

      for (const { name, args } of decorators) {
        if (RELATION_DECORATORS.has(name)) {
          relations.push({
            property,
            kind: name,
            target: arrowTarget(args[0])
          });
        }
      }

      if (ID_PROPERTY.test(property)) {
        const foreignKey = decorators.find(({ name }) => name === 'ForeignKey');

        ids.push({
          property,
          foreignKey: foreignKey ? arrowTarget(foreignKey.args[0]) : null
        });
      }
    }

    found.push({
      name: node.name.text,
      table: tableName(entity.args),
      relations,
      ids
    });
  }

  return found;
}

function linkKind(property, foreignKey) {
  if (foreignKey) return 'foreignKey';

  return property.endsWith('Key') ? 'key' : 'id';
}

/**
 * The links of each entity: the relation decorators, and each `*Id` or `*Key`
 * property through `references`. Throws for a property with no row, a row
 * with no property, a target that is no entity, and a foreign key or a
 * relation to another target.
 */
export function entityLinks(entities, references = ID_REFERENCES) {
  const names = new Set(entities.map(({ name }) => name));
  const sourceOf = new Map(entities.map(({ name, source }) => [name, source]));
  const failures = [];
  const seen = new Set();

  const result = entities.map((entity) => {
    const links = entity.relations
      .filter(({ kind }) => kind === 'ManyToOne' || kind === 'OneToOne')
      .map(({ property, kind, target }) => ({ property, via: kind, target }));
    // The join column of a relation `user` is `userId`: one link, not two.
    const joinColumns = new Map(
      links.map(({ property, target }) => [`${property}Id`, target])
    );

    for (const { property, foreignKey } of entity.ids) {
      const key = `${entity.name}.${property}`;
      const target = references[key];

      seen.add(key);

      if (target === undefined) {
        failures.push(`${key} has no row in ID_REFERENCES`);
        continue;
      }

      if (foreignKey && foreignKey !== target) {
        failures.push(
          `${key}: ID_REFERENCES says ${target}, @ForeignKey says ${foreignKey}`
        );
      }

      if (
        target.startsWith('external:') ||
        target === 'none' ||
        target === 'polymorphic'
      ) {
        links.push({ property, via: linkKind(property, foreignKey), target });
      } else if (!names.has(target)) {
        failures.push(
          `${key}: ID_REFERENCES names ${target}, which is no entity`
        );
      } else if (joinColumns.has(property)) {
        if (joinColumns.get(property) !== target) {
          failures.push(
            `${key}: ID_REFERENCES says ${target}, its relation says ${joinColumns.get(property)}`
          );
        }
      } else {
        links.push({ property, via: linkKind(property, foreignKey), target });
      }
    }

    return {
      ...entity,
      links: links
        .map((link) => ({
          ...link,
          crossesSources:
            sourceOf.has(link.target) &&
            sourceOf.get(link.target) !== entity.source
        }))
        .toSorted((a, b) => byName(a.property, b.property))
    };
  });

  for (const key of Object.keys(references)) {
    if (!seen.has(key))
      failures.push(`${key} in ID_REFERENCES names no property`);
  }

  if (failures.length > 0) {
    throw new Error(
      `the id links of the entities fail (scripts/system-model.mjs):\n  ${failures.join('\n  ')}`
    );
  }

  return result;
}

function entityFacts() {
  const files = tracked('server/src').filter((file) => ENTITY_FILE.test(file));
  const sources = entitySources(ROOT, files);
  const entities = files.flatMap((file) =>
    parseEntity(read(file)).map((entity) => ({
      ...entity,
      source: sources.get(file),
      module: MODULE_DIR.exec(file)?.[1] ?? null,
      file
    }))
  );

  return entityLinks(entities)
    .map(({ name, table, source, module, file, links }) => ({
      name,
      table,
      source,
      module,
      file,
      links
    }))
    .toSorted((a, b) => byName(a.name, b.name));
}

// --- queues, routes, modules, features --------------------------------------

/**
 * The queue names that `text` registers. Throws for a call whose name is not
 * a string literal or a string constant of `constants`.
 */
export function queueNames(text, constants) {
  const calls = text.match(QUEUE_CALL)?.length ?? 0;
  const names = [...text.matchAll(QUEUE_NAME)].map(([, constant, literal]) => {
    if (literal) return literal;

    if (!constants.has(constant)) {
      throw new Error(`the queue name ${constant} is no string constant`);
    }

    return constants.get(constant);
  });

  if (names.length !== calls) {
    throw new Error(
      `${calls - names.length} registerQueue call(s) with a name that scripts/system-model.mjs cannot read`
    );
  }

  return names;
}

function queueFacts() {
  const texts = tracked('server/src')
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .map((file) => ({ file, text: read(file) }));
  const constants = new Map(
    texts.flatMap(({ text }) =>
      [...text.matchAll(STRING_CONST)].map(([, name, value]) => [name, value])
    )
  );
  const queues = texts.flatMap(({ file, text }) =>
    queueNames(text, constants).map((name) => ({
      name,
      module: MODULE_DIR.exec(file)?.[1] ?? null
    }))
  );

  if (queues.length === 0) throw new Error('no registerQueue call found');

  return queues.toSorted((a, b) => byName(a.name, b.name));
}

// The route loader and `PUBLISHED_TABLES` are TypeScript with path aliases and
// extensionless imports, which Node does not load: ts-node of server/ does.
function runtimeFacts() {
  const code = [
    "const { loadRouteContractFiles } = require('@app/shared/utils/route-contracts');",
    "const { PUBLISHED_TABLES } = require('./src/settings-replication');",
    'process.stdout.write(JSON.stringify({',
    '  routes: loadRouteContractFiles().map(({ file, routes }) => [file, routes.length]),',
    '  publishedTables: PUBLISHED_TABLES',
    '}));'
  ].join('\n');
  const out = execFileSync(
    process.execPath,
    [
      join(ROOT, 'server/node_modules/ts-node/dist/bin.js'),
      '-r',
      'tsconfig-paths/register',
      '-T',
      '-e',
      code
    ],
    { cwd: join(ROOT, 'server'), encoding: 'utf8' }
  );

  return JSON.parse(out);
}

function folders(prefix) {
  const pattern = new RegExp(`^${prefix}/([^/]+)/`);

  return [
    ...new Set(tracked(prefix).flatMap((file) => pattern.exec(file)?.[1] ?? []))
  ].toSorted(byName);
}

/** The module of `file`, or `module/part` for a file of one of its parts. */
function moduleOrPart(file, rows) {
  const [, module, folder] = MODULE_DIR.exec(file) ?? [];

  return folder && Object.hasOwn(rows[module]?.parts ?? {}, folder)
    ? `${module}/${folder}`
    : module;
}

/** LikeC4 refuses a relation between an element and its own child. */
function isOwnPart(a, b) {
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * The other modules and parts that each server module, and each part of one,
 * imports as a value. `files` are the modules of dependency-cruiser, one for
 * each source file. An import between a module and its own part does not count.
 */
export function moduleImports(files, rows = SERVER_MODULES) {
  const imports = new Map();

  for (const { source, dependencies } of files) {
    const from = moduleOrPart(source, rows);

    if (
      !from ||
      source === COMPOSITION_ROOT ||
      source.includes(`/${TEST_FOLDER}/`)
    ) {
      continue;
    }

    const targets = imports.get(from) ?? new Set();

    for (const { resolved, dependencyTypes } of dependencies) {
      const to = moduleOrPart(resolved, rows);

      if (
        to &&
        to !== from &&
        !isOwnPart(to, from) &&
        !dependencyTypes.includes('type-only')
      ) {
        targets.add(to);
      }
    }

    imports.set(from, targets);
  }

  return imports;
}

/** Each server module with its row; a module or a part with no row throws. */
export function serverModuleFacts(modules, rows = SERVER_MODULES) {
  requireRows(
    modules.map(({ name }) => name),
    rows,
    { map: 'SERVER_MODULES', what: 'server module' }
  );

  return modules.map(({ name, dependsOn, folders: found }) => {
    const { role, parts } = rows[name];

    if (parts) {
      requireRows(
        found.map((folder) => folder.name),
        parts,
        { map: `SERVER_MODULES.${name}.parts`, what: 'folder' }
      );
    }

    return {
      name,
      role,
      dependsOn,
      parts: parts
        ? found.map((part) => ({
            name: part.name,
            role: parts[part.name],
            dependsOn: part.dependsOn
          }))
        : []
    };
  });
}

function serverModules(files) {
  const imports = moduleImports(files);
  const dependsOn = (key) => [...(imports.get(key) ?? [])].toSorted(byName);

  return serverModuleFacts(
    folders(MODULES).map((name) => ({
      name,
      dependsOn: dependsOn(name),
      folders: folders(`${MODULES}/${name}`)
        .filter((folder) => folder !== TEST_FOLDER)
        .map((folder) => ({
          name: folder,
          dependsOn: dependsOn(`${name}/${folder}`)
        }))
    }))
  );
}

// --- the model --------------------------------------------------------------

/**
 * The fact model of the tree at `root`. `files` are the modules of
 * dependency-cruiser, one for each source file.
 */
export function systemModel(root, files) {
  ROOT = root;

  const prod = parseYaml(read(PROD_COMPOSE));
  const pools = JSON.parse(read(DEPLOY_POOLS));
  const regions = regionFacts(pools);
  const entities = entityFacts();
  const { routes, publishedTables } = runtimeFacts();
  const home = regions.find(({ home: isHome }) => isHome).name;
  const services = serviceFacts(prod.services);
  const links = productionLinks(root);

  requireDependencyLinks(services, links);

  return {
    regions,
    pool: poolFacts(prod),
    services,
    calls: callFacts([
      ...balancerLinks(read(CELL_CADDY), Object.keys(prod.services)),
      ...links
    ]),
    integrations: integrationFacts(regions, {
      shared: sharedServiceConstants(root)
    }),
    dataSources: Object.fromEntries(
      ['settings', 'regional'].map((set) => [
        set,
        entities.filter(({ source }) => source === set).map(({ name }) => name)
      ])
    ),
    replication: {
      from: home,
      to: regions.filter(({ name }) => name !== home).map(({ name }) => name),
      tables: [...publishedTables]
    },
    entities,
    queues: queueFacts(),
    routeFiles: Object.fromEntries(
      routes.map(([file, count]) => [file.replace(/\.json$/, ''), count])
    ),
    serverModules: serverModules(files),
    clientFeatures: folders('client/src/app/features')
  };
}

/** The file content of `model`: sorted JSON with LF line ends. */
export function systemModelJson(model) {
  return `${JSON.stringify(model, null, 2)}\n`;
}

// --- self-test --------------------------------------------------------------

function refusal(run) {
  try {
    run();
  } catch (error) {
    return error.message;
  }

  return null;
}

export function systemModelSelfTest() {
  const failures = [];
  const expect = (input, ok, detail) => {
    if (!ok) failures.push({ input, detail });
  };

  try {
    selfTestCases(expect);
  } catch (error) {
    failures.push({ input: 'a case threw', detail: error.message });
  }

  return failures;
}

function selfTestCases(expect) {
  const userRole = parseEntity(
    [
      "@Entity({ name: 'user_roles' })",
      'export class UserRole {',
      '  @Column() userId: string;',
      '  @Column() roleId: string;',
      '  @ManyToOne(() => User) user: User;',
      '}'
    ].join('\n')
  );
  const role = parseEntity(
    "@Entity({ name: 'roles', schema: SETTINGS_SCHEMA })\nexport class Role {\n  @Column() name: string;\n}"
  );
  const user = parseEntity("@Entity('users')\nexport class User {}");

  expect(
    'table names',
    userRole[0]?.table === 'user_roles' && user[0]?.table === 'users',
    [userRole[0]?.table, user[0]?.table]
  );

  const entities = [
    { ...userRole[0], source: 'regional' },
    { ...role[0], source: 'settings' },
    { ...user[0], source: 'regional' }
  ];
  const references = { 'UserRole.userId': 'User', 'UserRole.roleId': 'Role' };
  const [{ links }] = entityLinks(entities, references);
  const roleLink = links.find(({ property }) => property === 'roleId');

  expect(
    'the cross-set link UserRole.roleId',
    roleLink?.target === 'Role' && roleLink.crossesSources === true,
    links
  );
  expect(
    'a relation and its id column give one link',
    links.filter(({ target }) => target === 'User').length === 1,
    links
  );

  const audited = parseEntity(
    [
      "@Entity('items')",
      'export class Item {',
      '  @Column() userId: string;',
      '  @Column() updatedByUserId: string;',
      '  @Column() planKey: string;',
      '  @ManyToOne(() => User) user: User;',
      '}'
    ].join('\n')
  );
  const [{ links: itemLinks }] = entityLinks(
    [{ ...audited[0], source: 'regional' }, ...entities.slice(1)],
    {
      'Item.userId': 'User',
      'Item.updatedByUserId': 'User',
      'Item.planKey': 'Role'
    }
  );

  expect(
    'a second id column to the same target keeps its link',
    itemLinks.some(
      ({ property, via }) => property === 'updatedByUserId' && via === 'id'
    ) && itemLinks.some(({ property }) => property === 'user'),
    itemLinks
  );
  expect(
    'a key column is a cross-set link',
    itemLinks.some(
      ({ property, via, crossesSources }) =>
        property === 'planKey' && via === 'key' && crossesSources
    ),
    itemLinks
  );

  const constants = new Map([['MAIL_QUEUE', 'mail']]);
  const named = queueNames(
    [
      'BullModule.registerQueue({ name: MAIL_QUEUE })',
      "BullModule.registerQueue({ name: 'reports' })",
      'BullModule.registerQueueAsync({ name: MAIL_QUEUE, useFactory })'
    ].join('\n'),
    constants
  );

  expect(
    'queue names from a constant, a literal and the async form',
    named.join() === 'mail,reports,mail',
    named
  );

  const unread = refusal(() =>
    queueNames('BullModule.registerQueue({ name: queueName })', constants)
  );

  expect(
    'a queue name that is no constant',
    unread?.includes('1 registerQueue'),
    unread
  );

  const missing = refusal(() =>
    entityLinks(entities, { 'UserRole.userId': 'User' })
  );

  expect(
    'an id property with no row',
    missing?.includes('UserRole.roleId has no row'),
    missing
  );

  const stale = refusal(() =>
    entityLinks(entities, { ...references, 'UserRole.fooId': 'User' })
  );

  expect('a row with no property', stale?.includes('names no property'), stale);

  const foreign = parseEntity(
    "@Entity('ledger')\nexport class Ledger {\n  @ForeignKey<Invoice>(() => Invoice) refId: string;\n}"
  );
  const wrongKey = refusal(() =>
    entityLinks(
      [
        { ...foreign[0], source: 'regional' },
        {
          name: 'Invoice',
          table: 'i',
          relations: [],
          ids: [],
          source: 'regional'
        }
      ],
      {
        'Ledger.refId': 'User'
      }
    )
  );

  expect(
    'a foreign key to another target',
    wrongKey?.includes('@ForeignKey says Invoice'),
    wrongKey
  );

  const service = refusal(() =>
    serviceFacts({ server: {}, cache: {} }, { server: { class: 'app' } })
  );

  expect(
    'a service with no row',
    service?.includes('no row for the service cache'),
    service
  );

  const gone = refusal(() => serviceFacts({}, { server: { class: 'app' } }));

  expect(
    'a service row with no service',
    gone?.includes('server names no service'),
    gone
  );

  const outside = refusal(() =>
    integrationFacts([{ integrations: ['pay'] }], {
      shared: ['BREACH_URL'],
      rows: { captcha: {} }
    })
  );

  expect(
    'an integration with no row, of a region or of every region',
    outside?.includes('no row for the integration pay') &&
      outside.includes('no row for the integration BREACH_URL'),
    outside
  );
  expect(
    'an integration row with no integration',
    outside?.includes('captcha names no integration'),
    outside
  );

  const caddy =
    'dynamic a nexus-{args[0]}-server 3000 {\nreverse_proxy nexus-{args[0]}-client:8080';
  const reached = balancerLinks(caddy, ['client', 'db', 'server']);

  expect(
    'the balancer reaches each upstream of its file',
    reached.map(({ to }) => to).join() === 'client,server',
    reached
  );

  const link = { from: 'a', to: 'b', note: 'x' };
  const calls = callFacts([link, link], { 'a -> b': 'reads' });

  expect(
    'two links of one pair give one call',
    calls.length === 1 && calls[0].label === 'reads',
    calls
  );

  const unlabelled = refusal(() => callFacts([link], {}));

  expect('a call with no label', unlabelled?.includes('a -> b'), unlabelled);

  const unused = refusal(() => callFacts([], { 'a -> b': 'reads' }));

  expect('a label with no call', unused?.includes('names no call'), unused);

  const unlinked = refusal(() =>
    requireDependencyLinks([{ name: 'a', dependsOn: ['b', 'c'] }], [link])
  );

  expect(
    'a dependency with no connection',
    unlinked?.includes('names a -> c,'),
    unlinked
  );

  const file = (source, ...targets) => ({
    source: `${MODULES}/${source}`,
    dependencies: targets.map(([target, ...types]) => ({
      resolved: `${MODULES}/${target}`,
      dependencyTypes: ['local', ...types, 'import']
    }))
  });
  const imports = moduleImports(
    [
      file(
        'a/a.service.ts',
        ['a/a.types.ts'],
        ['b/b.service.ts'],
        ['c/c.types.ts', 'type-only'],
        ['core/x/x.service.ts'],
        ['core/util.ts']
      ),
      file('a/dto/a.dto.ts', ['b/dto/b.dto.ts']),
      file('a/testing/a.factory.ts', ['d/d.service.ts']),
      file('core/core.module.ts', ['a/a.module.ts']),
      file('core/util.ts', ['core/x/x.service.ts'], ['b/b.service.ts']),
      file(
        'core/x/x.service.ts',
        ['core/x/x.types.ts'],
        ['core/util.ts'],
        ['core/y/y.service.ts'],
        ['b/b.service.ts']
      )
    ],
    { a: {}, b: {}, c: {}, core: { parts: { x: 'r', y: 'r' } }, d: {} }
  );
  const importList = [...imports]
    .map(([from, to]) => `${from}: ${[...to].join(' ')}`)
    .join('; ');

  expect(
    'the value imports between modules and parts, with no test file, no composition root and no line between a module and its own part',
    importList === 'a: b core/x core; core: b; core/x: core/y b',
    importList
  );

  const folder = (name) => ({ name, dependsOn: [] });
  const found = [
    { name: 'a', dependsOn: [], folders: [folder('x'), folder('y')] }
  ];
  const undescribed = refusal(() => serverModuleFacts(found, {}));

  expect(
    'a server module with no description',
    undescribed?.includes('no row for the server module a'),
    undescribed
  );

  const part = refusal(() =>
    serverModuleFacts(found, { a: { role: 'r', parts: { x: 'r', z: 'r' } } })
  );

  expect(
    'a part with no description, and a part row with no folder',
    part?.includes('no row for the folder y') &&
      part.includes('the row z names no folder'),
    part
  );

  const pool = refusal(() => regionFacts([{ region: 'mars', serverNodes: 1 }]));

  expect('a pool row of an unknown region', pool?.includes('mars'), pool);

  const [first] = DATA_REGIONS;
  const rows = regionFacts([{ region: first, serverNodes: 3 }]);

  expect(
    'a region with no pool row',
    rows.find(({ name }) => name === first)?.deployedNodes === 3 &&
      rows
        .filter(({ name }) => name !== first)
        .every(({ deployedNodes }) => deployedNodes === null),
    rows
  );
}
