/**
 * Writes the endpoint tables of `docs/api.md` from the OpenAPI document of the
 * server, so the API reference cannot drift from the controllers.
 *
 * The app starts in preview mode: Nest builds the module graph and calls no
 * constructor, so no database or Redis is needed. `ConfigModule.forRoot` still
 * validates the environment when the module is imported, so each required key
 * that is not set gets a placeholder (`PREVIEW_CONFIG`); no constructor reads
 * it, and the set of routes does not depend on it. Each OpenAPI
 * tag gets one table between `<!-- openapi:tag=<tag> -->` and
 * `<!-- /openapi -->`; the prose around the regions stays as it is written.
 *
 * A row shows the method, the path below `/api/v1`, the access of the route
 * and its text: the `description` of `@ApiOperation`, else its `summary`. The
 * access comes from the `policy` of `contracts/routes/*.json`, which
 * `check:route-policy` keeps equal to the decorators. A path outside `/api`
 * (`/metrics`) is not part of the API contract and gets no row.
 *
 * It fails on a tag with no region, a region with no operation, a region that
 * is not closed, a tag with two regions, and an operation with no contract.
 *
 * Usage (from server/): npm run docs:api
 *        npm run docs:api -- --check       (CI: fails when the file differs)
 *        npm run docs:api -- --self-test
 */

import * as fs from 'fs';
import * as path from 'path';
import type { OpenAPIObject } from '@nestjs/swagger';
import {
  HOME_DATA_REGION,
  MIN_JWT_EXPIRATION_SECONDS
} from '@app/shared/constants';
import {
  type LoadedRoute,
  loadRouteContracts,
  ROUTE_ACCESS_KEYWORDS
} from '@app/shared/utils/route-contracts';
import { configValidationSchema } from '../src/modules/core/config-validation.schema';

/** A value for each key that `configValidationSchema` requires. */
const PREVIEW_CONFIG: Record<string, string> = {
  DATA_REGION: HOME_DATA_REGION,
  DB_HOST: 'preview',
  DB_NAME: 'preview',
  DB_REGIONAL_PASSWORD: 'preview',
  DB_SETTINGS_PASSWORD: 'preview',
  JWT_SECRET: 'preview'.repeat(8),
  JWT_EXPIRATION: String(MIN_JWT_EXPIRATION_SECONDS),
  JWT_REFRESH_EXPIRATION: String(MIN_JWT_EXPIRATION_SECONDS)
};

const API_DOC = path.resolve(__dirname, '../../docs/api.md');
const API_PREFIX = '/api';
const VERSION_PREFIX = '/api/v1';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const REGION_OPEN = /^<!-- openapi:tag=(.+?) -->$/;
const REGION_CLOSE = '<!-- /openapi -->';

type AccessKeyword = (typeof ROUTE_ACCESS_KEYWORDS)[number];

const ACCESS_LABELS: Record<AccessKeyword, string> = {
  public: 'None',
  'signed-in': 'Bearer',
  optional: 'Optional'
};

export interface ApiRow {
  tag: string;
  method: string;
  path: string;
  auth: string;
  text: string;
}

interface OperationFields {
  tags?: string[];
  summary?: string;
  description?: string;
}

/** The part of an OpenAPI document that the tables read. */
export interface ApiPaths {
  paths: Record<
    string,
    Partial<Record<(typeof METHODS)[number], OperationFields>>
  >;
}

type Route = Pick<LoadedRoute, 'method' | 'path' | 'policy'>;

const segments = (p: string): string[] => p.split('/').filter(Boolean);

/** The literal segments of `pattern` that `samplePath` matches, or -1. */
function literalMatches(pattern: string, samplePath: string): number {
  const wanted = segments(pattern);
  const got = segments(samplePath);

  if (wanted.length !== got.length) return -1;

  let score = 0;

  for (const [i, part] of wanted.entries()) {
    if (part.startsWith('{')) continue;

    if (part !== got[i]) return -1;

    score++;
  }

  return score;
}

/**
 * The contract of each operation, keyed `<METHOD> <OpenAPI path>`. A contract
 * path holds a sample value for each parameter, so `{id}` matches any
 * segment; a contract goes to the path of its method with the most literal
 * matches (`/users/cursor` to `/users/cursor`, not to `/users/{id}`).
 */
export function assignContracts(
  operations: readonly { method: string; path: string }[],
  routes: readonly Route[]
): { contracts: Map<string, Route>; errors: string[] } {
  const contracts = new Map<string, Route>();
  const errors: string[] = [];

  for (const route of routes) {
    const scored = operations
      .filter((op) => op.method === route.method)
      .map((op) => ({ op, score: literalMatches(op.path, route.path) }))
      .filter(({ score }) => score >= 0);
    const top = Math.max(...scored.map(({ score }) => score));
    const best = scored.filter(({ score }) => score === top);

    if (best.length !== 1) {
      errors.push(
        `${route.method} ${route.path}: ${best.length} OpenAPI operations match the contract`
      );
      continue;
    }

    const key = `${route.method} ${best[0].op.path}`;

    if (contracts.has(key)) errors.push(`${key}: two contracts match`);

    contracts.set(key, route);
  }

  return { contracts, errors };
}

export function authLabel({ policy }: Pick<LoadedRoute, 'policy'>): string {
  const keyword = ROUTE_ACCESS_KEYWORDS.find((k) => k === policy.access);
  const access = keyword
    ? ACCESS_LABELS[keyword]
    : policy.access
        .split(' & ')
        .map((p) => `\`${p}\``)
        .join(' & ');

  return policy.stepUp ? `${access} + step-up` : access;
}

const displayPath = (p: string): string =>
  (p.startsWith(`${VERSION_PREFIX}/`)
    ? p.slice(VERSION_PREFIX.length)
    : p.slice(API_PREFIX.length)
  ).replaceAll(/\{(\w+)\}/g, ':$1');

export function collectRows(
  document: ApiPaths,
  routes: readonly Route[]
): { rows: ApiRow[]; errors: string[] } {
  const operations = Object.entries(document.paths)
    .filter(([p]) => p.startsWith(`${API_PREFIX}/`))
    .flatMap(([p, item]) =>
      METHODS.flatMap((verb) => {
        const fields = item[verb];

        return fields ? [{ method: verb.toUpperCase(), path: p, fields }] : [];
      })
    );
  const { contracts, errors } = assignContracts(operations, routes);
  const rows: ApiRow[] = [];

  for (const { method, path: openApiPath, fields } of operations) {
    const contract = contracts.get(`${method} ${openApiPath}`);

    if (!contract) {
      errors.push(`${method} ${openApiPath}: no entry in contracts/routes`);
      continue;
    }

    const text = fields.description ?? fields.summary ?? '';

    if (text === '') errors.push(`${method} ${openApiPath}: no summary`);

    for (const tag of fields.tags ?? ['(no tag)']) {
      rows.push({
        tag,
        method,
        path: displayPath(openApiPath),
        auth: authLabel(contract),
        text
      });
    }
  }

  return { rows, errors };
}

const cell = (text: string): string =>
  text
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replaceAll('|', String.raw`\|`);

export function renderTable(rows: readonly ApiRow[]): string {
  return [
    '| Method | Path | Auth | Description |',
    '|--------|------|------|-------------|',
    ...rows.map(
      (r) => `| ${r.method} | \`${r.path}\` | ${r.auth} | ${cell(r.text)} |`
    )
  ].join('\n');
}

/** The markdown with each region replaced by the table of its tag. */
export function fillRegions(
  markdown: string,
  rows: readonly ApiRow[]
): { text: string; errors: string[] } {
  const errors: string[] = [];
  const byTag = Map.groupBy(rows, (r) => r.tag);
  const seen = new Set<string>();
  const out: string[] = [];
  const lines = markdown.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const tag = REGION_OPEN.exec(lines[i].trimEnd())?.[1];

    out.push(lines[i]);

    if (tag === undefined) continue;

    const close = lines.findIndex(
      (l, j) => j > i && l.trimEnd() === REGION_CLOSE
    );

    if (close === -1) {
      errors.push(`region "${tag}" has no ${REGION_CLOSE}`);
      continue;
    }

    if (seen.has(tag)) errors.push(`tag "${tag}" has two regions`);

    seen.add(tag);

    const tagRows = byTag.get(tag);

    if (tagRows) {
      out.push('', renderTable(tagRows), '');
    } else {
      errors.push(`region "${tag}" names no tag of the OpenAPI document`);
    }

    out.push(lines[close]);
    i = close;
  }

  for (const tag of byTag.keys()) {
    if (!seen.has(tag)) {
      errors.push(
        `tag "${tag}" has no region; add <!-- openapi:tag=${tag} --> and ${REGION_CLOSE} to docs/api.md`
      );
    }
  }

  return { text: out.join('\n'), errors };
}

async function openApiDocument(): Promise<OpenAPIObject> {
  for (const [key, value] of Object.entries(PREVIEW_CONFIG)) {
    process.env[key] ??= value;
  }

  // Loaded here, so the self-test does not import the whole app.
  const { NestFactory } = await import('@nestjs/core');
  const { CoreModule } = await import('../src/modules/core/core.module');
  const { buildOpenApiDocument, configureRouting } =
    await import('../src/openapi');
  const app = await NestFactory.create(CoreModule.forRoot(), {
    preview: true,
    logger: ['error']
  });

  configureRouting(app);

  const document = buildOpenApiDocument(app);

  await app.close();

  return document;
}

function fail(errors: readonly string[]): never {
  for (const e of errors) console.error(`✗ ${e}`);

  process.exit(1);
}

function selfTest(): void {
  const policy = (access: string, stepUp = false): LoadedRoute['policy'] => ({
    access,
    writes: null,
    stepUp,
    countFailuresOnlyWhenBody: false,
    skipMfaEnrolmentGate: false,
    throttle: null
  });
  const routes = [
    {
      method: 'GET',
      path: '/api/v1/users/cursor',
      policy: policy('signed-in')
    },
    { method: 'GET', path: '/api/v1/users/1', policy: policy('read:User') },
    { method: 'POST', path: '/api/v1/auth/login', policy: policy('public') },
    {
      method: 'DELETE',
      path: '/api/v1/auth/sessions',
      policy: policy('signed-in', true)
    }
  ] as const;
  const document: ApiPaths = {
    paths: {
      '/api/v1/users/cursor': { get: { tags: ['Users'], summary: 'List' } },
      '/api/v1/users/{id}': {
        get: { tags: ['Users'], summary: 'Get', description: 'Get a | b' }
      },
      '/api/v1/auth/login': { post: { tags: ['Auth'], summary: 'Log in' } },
      '/api/v1/auth/sessions': {
        delete: { tags: ['Auth'], summary: 'End all' }
      },
      '/metrics': { get: { tags: ['Metrics'], summary: 'Scrape' } }
    }
  };
  const failures: string[] = [];
  const expect = (name: string, ok: boolean): void => {
    if (!ok) failures.push(name);
  };

  const { rows, errors } = collectRows(document, routes);

  expect('all rows match a contract', errors.length === 0);
  expect('a path outside /api gets no row', rows.length === 4);
  expect(
    'a literal segment wins over a parameter',
    rows[0].auth === 'Bearer' && rows[1].auth === '`read:User`'
  );
  expect('a step-up route says so', rows[3].auth === 'Bearer + step-up');
  expect('the description wins over the summary', rows[1].text === 'Get a | b');
  expect('a parameter shows as :name', rows[1].path === '/users/:id');

  const missing = collectRows(
    { paths: { '/api/v1/x': { get: { summary: 'X' } } } },
    routes
  );

  expect(
    'an operation with no contract fails',
    missing.errors.some((e) => e.includes('no entry'))
  );
  expect(
    'a contract that matches no operation fails',
    missing.errors.some((e) => e.includes('0 OpenAPI operations'))
  );

  const doc = [
    'Intro.',
    '<!-- openapi:tag=Users -->',
    'old table',
    '<!-- /openapi -->',
    'Prose.',
    '<!-- openapi:tag=Auth -->',
    '<!-- /openapi -->'
  ].join('\n');
  const filled = fillRegions(doc, rows);

  expect('two filled regions give no error', filled.errors.length === 0);
  expect('the old table goes', !filled.text.includes('old table'));
  expect('the prose stays', filled.text.includes('Prose.'));
  expect(
    'a pipe in a cell is escaped',
    filled.text.includes(String.raw`a \| b`)
  );
  expect(
    'a filled file is stable',
    fillRegions(filled.text, rows).text === filled.text
  );
  expect(
    'a tag with no region fails',
    fillRegions(doc.split('Prose.')[0], rows).errors.some((e) =>
      e.includes('"Auth" has no region')
    )
  );
  expect(
    'a region of an unknown tag fails',
    fillRegions(
      `${doc}\n<!-- openapi:tag=Gone -->\n<!-- /openapi -->`,
      rows
    ).errors.some((e) => e.includes('"Gone" names no tag'))
  );
  expect(
    'an unclosed region fails',
    fillRegions('<!-- openapi:tag=Users -->\ntext', rows).errors.some((e) =>
      e.includes('has no')
    )
  );
  expect(
    'a tag with two regions fails',
    fillRegions(
      `${doc}\n<!-- openapi:tag=Users -->\n<!-- /openapi -->`,
      rows
    ).errors.some((e) => e.includes('two regions'))
  );

  for (const environment of ['local', 'production']) {
    const { error } = configValidationSchema.validate(
      { ...PREVIEW_CONFIG, ENVIRONMENT: environment },
      { allowUnknown: true, abortEarly: false }
    );

    expect(
      `PREVIEW_CONFIG passes the config schema in ${environment}${error ? `: ${error.message}` : ''}`,
      error === undefined
    );
  }

  if (failures.length > 0) {
    fail(failures.map((f) => `generate-api-doc self-test: ${f}`));
  }

  console.log('generate-api-doc: self-test OK.');
}

async function main(): Promise<void> {
  const { rows, errors } = collectRows(
    await openApiDocument(),
    loadRouteContracts()
  );
  const current = fs.readFileSync(API_DOC, 'utf8');
  const filled = fillRegions(current, rows);
  const all = [...errors, ...filled.errors];

  if (all.length > 0) fail(all);

  if (process.argv.includes('--check')) {
    if (filled.text !== current) {
      fail([
        'docs/api.md differs from the OpenAPI document; run `npm run docs:api` in server/ and commit the file'
      ]);
    }

    console.log(
      `✓ docs/api.md matches the OpenAPI document (${rows.length} rows)`
    );

    return;
  }

  fs.writeFileSync(API_DOC, filled.text);
  console.log(`✓ docs/api.md written (${rows.length} rows)`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
