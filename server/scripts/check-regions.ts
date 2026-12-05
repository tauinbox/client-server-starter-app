/**
 * Checks the region constants (`doc/architecture.md` 12.8, MR-12 and MR-23).
 *
 * 1. No production file outside `shared/src/constants/data-region.constants.ts`
 *    names a region literal: a string whose contextual type is `DataRegion`
 *    (an assignment, an argument, a return value, a comparison, a `case`). A
 *    new region is then an entry of the constants, and no other code assumes
 *    a count of regions. The check reads the type, not the text, because
 *    `'ru'` is also a language, a billing region and a legal jurisdiction.
 * 2. No country is listed by two regions in `REGIONS`.
 * 3. The CSP of `client/nginx.conf` allows in `connect-src` the API host of
 *    each region with an `apiSubdomain` (`https://<subdomain>.$host`), so the
 *    client can reach every host that the code routes to (pair I20).
 * 4. The deploy list `.github/deploy-pools.json` names regions of the code,
 *    each once, the home region first. A region of the code with no pool in
 *    the list is allowed: its pool is not open yet.
 * 5. Each SSH script of a workflow that runs `docker compose` on the host of a
 *    pool first loads the env files of that pool (`scripts/cell.sh env`).
 *    Without it, the script uses the env files of the home pool.
 *
 * The program resolves only the files of the repository, never
 * `node_modules`: the CI job installs only `server/`, and the type comes from
 * `shared/` alone. A literal whose context is an unresolved package type is
 * not a region literal. The keys of an object literal are not checked: a
 * `Record<DataRegion, T>` does not compile without an entry for each region.
 *
 * Usage (from server/): npm run check:regions
 *        npm run check:regions -- --self-test
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { DATA_REGIONS, HOME_DATA_REGION, REGIONS } from '@app/shared/constants';

const REPO = path.resolve(__dirname, '../..');
const CONSTANTS_FILE = path.join(
  REPO,
  'shared/src/constants/data-region.constants.ts'
);
const NGINX_CONF = path.join(REPO, 'client/nginx.conf');
const DEPLOY_LIST = path.join(REPO, '.github/deploy-pools.json');
const WORKFLOWS = path.join(REPO, '.github/workflows');
const ROOTS = ['server/src', 'mock-server/src', 'client/src', 'shared/src'];
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '__tests__',
  'testing',
  'test-utils'
]);
const REGION_TYPE = /\bDataRegion\b/;
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }

  return out;
}

function createProgram(files: string[], base: string): ts.Program {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    experimentalDecorators: true,
    baseUrl: base,
    paths: {
      '@app/shared/*': ['shared/src/*'],
      '@core/*': ['client/src/app/core/*'],
      '@features/*': ['client/src/app/features/*'],
      '@shared/*': ['client/src/app/shared/*'],
      '@environments/*': ['client/src/environments/*']
    }
  };
  const host = ts.createCompilerHost(options);

  host.resolveModuleNames = (names, containingFile) =>
    names.map((name) => {
      const { resolvedModule } = ts.resolveModuleName(
        name,
        containingFile,
        options,
        host
      );

      return resolvedModule?.isExternalLibraryImport
        ? undefined
        : resolvedModule;
    });

  return ts.createProgram(files, options, host);
}

// The type that a region literal must fit at this place, when it has one.
function expectedType(
  checker: ts.TypeChecker,
  node: ts.StringLiteralLike
): ts.Type | undefined {
  const contextual = checker.getContextualType(node);

  if (contextual) return contextual;

  const { parent } = node;

  if (ts.isBinaryExpression(parent) && EQUALITY.has(parent.operatorToken.kind))
    return checker.getTypeAtLocation(
      parent.left === node ? parent.right : parent.left
    );

  if (ts.isCaseClause(parent))
    return checker.getTypeAtLocation(parent.parent.parent.expression);

  return undefined;
}

function regionLiterals(options: {
  files: string[];
  base: string;
  exempt: string;
  regions: readonly string[];
}): string[] {
  const { files, base, exempt, regions } = options;
  const program = createProgram(files, base);
  const checker = program.getTypeChecker();
  const violations: string[] = [];

  for (const file of files) {
    if (path.resolve(file) === path.resolve(exempt)) continue;

    const source = program.getSourceFile(file);

    if (!source) continue;

    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) && regions.includes(node.text)) {
        const type = expectedType(checker, node);

        if (type && REGION_TYPE.test(checker.typeToString(type))) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source)
          );

          violations.push(
            `${path.relative(base, file).replaceAll('\\', '/')}:${line + 1} '${node.text}'`
          );
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(source);
  }

  return violations;
}

function duplicateCountries(
  regions: Readonly<Record<string, { countries: readonly string[] }>>
): string[] {
  const owner = new Map<string, string>();
  const violations: string[] = [];

  for (const [region, { countries }] of Object.entries(regions)) {
    for (const country of countries) {
      const first = owner.get(country);

      if (first) violations.push(`${country}: ${first} and ${region}`);
      else owner.set(country, region);
    }
  }

  return violations;
}

/** The API hosts of `subdomains` that a CSP of `conf` lacks in `connect-src`. */
function missingApiHosts(
  conf: string,
  subdomains: readonly string[]
): string[] {
  const policies = [
    ...conf.matchAll(/add_header\s+Content-Security-Policy\s+"([^"]*)"/g)
  ].map(([, policy]) => policy);

  if (policies.length === 0) return ['no Content-Security-Policy header'];

  return policies.flatMap((policy, index) => {
    const sources =
      policy
        .split(';')
        .map((directive) => directive.trim().split(/\s+/))
        .find(([name]) => name === 'connect-src')
        ?.slice(1) ?? [];

    return subdomains
      .map((subdomain) => `https://${subdomain}.$host`)
      .filter((source) => !sources.includes(source))
      .map((source) => `policy ${index + 1}: connect-src lacks ${source}`);
  });
}

function deployListErrors(
  json: string,
  { regions, home }: { regions: readonly string[]; home: string }
): string[] {
  let list: unknown;

  try {
    list = JSON.parse(json);
  } catch {
    return ['not JSON'];
  }

  if (!Array.isArray(list)) return ['not an array'];

  const pools: unknown[] = list;
  const errors = pools.flatMap((pool) => poolErrors(pool, regions));
  const names = pools.map(poolRegion);

  if (new Set(names).size !== names.length) errors.push('a region twice');

  if (names[0] !== home) errors.push(`the first pool is not ${home}`);

  return errors;
}

function poolRegion(pool: unknown): unknown {
  return typeof pool === 'object' && pool !== null && 'region' in pool
    ? pool.region
    : undefined;
}

/** One pool: exactly `region` and `serverNodes`, the count a whole number >= 1. */
function poolErrors(pool: unknown, regions: readonly string[]): string[] {
  const text = JSON.stringify(pool);

  if (typeof pool !== 'object' || pool === null || Array.isArray(pool))
    return [`${text} is not an object`];

  const keys = Object.keys(pool).toSorted().join(',');

  if (keys !== 'region,serverNodes')
    return [`${text} needs the keys region and serverNodes only`];

  const { region, serverNodes } = pool as Record<string, unknown>;
  const errors: string[] = [];

  if (!regions.some((known) => known === region))
    errors.push(`${JSON.stringify(region)} is no region of DATA_REGIONS`);

  if (
    typeof serverNodes !== 'number' ||
    !Number.isInteger(serverNodes) ||
    serverNodes < 1
  )
    errors.push(`${text}: serverNodes must be a whole number of at least 1`);

  return errors;
}

/** The SSH scripts of a workflow that compose before they load the pool env. */
function scriptsWithoutPoolEnv(workflow: string): string[] {
  return workflow
    .split(/^ *script: \|\n/m)
    .slice(1)
    .flatMap((rest, index) => {
      const indent = /^ */.exec(rest)?.[0] ?? '';
      const lines = rest.split('\n');
      const end = lines.findIndex(
        (line) => line.trim() !== '' && !line.startsWith(indent)
      );
      const commands = lines
        .slice(0, end === -1 ? undefined : end)
        .filter((line) => !line.trim().startsWith('#'));
      const load = commands.findIndex((line) =>
        line.includes('scripts/cell.sh env "$POOL_REGION"')
      );
      const compose = commands.findIndex((line) =>
        line.includes('docker compose')
      );

      return compose !== -1 && (load === -1 || load > compose)
        ? [`script ${index + 1}`]
        : [];
    });
}

function selfTest(): void {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'check-regions-'));
  const failures: string[] = [];

  try {
    const constants = path.join(base, 'shared/src/constants/regions.ts');
    const planted = path.join(base, 'server/src/planted.ts');

    fs.mkdirSync(path.dirname(constants), { recursive: true });
    fs.mkdirSync(path.dirname(planted), { recursive: true });
    fs.writeFileSync(
      constants,
      [
        "export type DataRegion = 'intl' | 'ru';",
        "export const HOME: DataRegion = 'intl';",
        'export type LegalJurisdiction = (typeof LEGAL)[number];',
        "export const LEGAL = ['ru', 'intl'] as const;",
        "export type Lang = 'en' | 'ru';",
        'export function take(region: DataRegion): void { void region; }'
      ].join('\n')
    );
    fs.writeFileSync(
      planted,
      [
        "import { type DataRegion, type LegalJurisdiction, type Lang, take } from '@app/shared/constants/regions';",
        "import { external } from 'not-installed';",
        'declare const region: DataRegion;',
        'declare const lang: Lang;',
        "export const r1: DataRegion = 'ru';",
        "export function r2(x: boolean): DataRegion { return x ? 'ru' : HOMELESS; }",
        "export const r3 = region === 'intl';",
        "take('ru');",
        "export const r5: DataRegion | undefined = 'intl';",
        "export const r6: { region: DataRegion } = { region: 'ru' };",
        "export function r7(r: DataRegion): number { switch (r) { case 'ru': return 1; default: return 0; } }",
        "export const n1: LegalJurisdiction = 'ru';",
        "export const n2 = lang === 'ru';",
        "external('ru');",
        'export const n4: Record<DataRegion, number> = { intl: 1, ru: 2 };',
        "export const n5 = 'ru';",
        'declare const HOMELESS: DataRegion;'
      ].join('\n')
    );

    const found = regionLiterals({
      files: [constants, planted],
      base,
      exempt: constants,
      regions: ['intl', 'ru']
    }).map((v) => v.replace(/^server\/src\/planted\.ts:/, ''));
    const expected = [
      "5 'ru'",
      "6 'ru'",
      "7 'intl'",
      "8 'ru'",
      "9 'intl'",
      "10 'ru'",
      "11 'ru'"
    ];

    if (found.join(',') !== expected.join(','))
      failures.push(
        `region literals: expected ${expected.join(', ')}, got ${found.join(', ') || 'none'}`
      );

    const dup = duplicateCountries({
      a: { countries: ['RU', 'KZ'] },
      b: { countries: ['KZ'] },
      c: { countries: [] }
    });

    if (dup.join(',') !== 'KZ: a and b')
      failures.push(`duplicate countries: got ${dup.join(', ') || 'none'}`);

    const csp = (connect: string) =>
      `add_header Content-Security-Policy "default-src 'self'; connect-src ${connect}; object-src 'none'" always;`;
    const cspCases: { conf: string; expected: string }[] = [
      {
        conf: csp("'self' https://ru-api.$host"),
        expected: ''
      },
      {
        conf: csp("'self' wss:"),
        expected: 'policy 1: connect-src lacks https://ru-api.$host'
      },
      {
        conf: csp("'self' https://ru-api.example.com"),
        expected: 'policy 1: connect-src lacks https://ru-api.$host'
      },
      { conf: 'server {}', expected: 'no Content-Security-Policy header' }
    ];

    for (const { conf, expected } of cspCases) {
      const got = missingApiHosts(conf, ['ru-api']).join(',');

      if (got !== expected)
        failures.push(
          `csp api hosts: expected "${expected}", got "${got}" for ${conf}`
        );
    }

    const pool = (region: string, serverNodes: unknown = 1) =>
      JSON.stringify({ region, serverNodes });
    const deployCases: { json: string; expected: string }[] = [
      { json: `[${pool('intl')}]`, expected: '' },
      { json: `[${pool('intl', 2)}, ${pool('ru')}]`, expected: '' },
      {
        json: `[${pool('ru')}, ${pool('intl')}]`,
        expected: 'the first pool is not intl'
      },
      { json: '[]', expected: 'the first pool is not intl' },
      {
        json: `[${pool('intl')}, ${pool('intl')}]`,
        expected: 'a region twice'
      },
      {
        json: `[${pool('intl')}, ${pool('eu')}]`,
        expected: '"eu" is no region of DATA_REGIONS'
      },
      {
        json: '["intl"]',
        expected: '"intl" is not an object,the first pool is not intl'
      },
      {
        json: '[{"region": "intl"}]',
        expected: '{"region":"intl"} needs the keys region and serverNodes only'
      },
      {
        json: '[{"region": "intl", "serverNodes": 1, "x": 1}]',
        expected:
          '{"region":"intl","serverNodes":1,"x":1} needs the keys region and serverNodes only'
      },
      ...[0, 1.5, '2', null].map((nodes) => ({
        json: `[${pool('intl', nodes)}]`,
        expected: `${pool('intl', nodes)}: serverNodes must be a whole number of at least 1`
      })),
      { json: '{"intl": 1}', expected: 'not an array' },
      { json: '[', expected: 'not JSON' }
    ];

    for (const { json, expected } of deployCases) {
      const got = deployListErrors(json, {
        regions: ['intl', 'ru'],
        home: 'intl'
      }).join(',');

      if (got !== expected)
        failures.push(
          `deploy list: expected "${expected}", got "${got}" for ${json}`
        );
    }

    const script = (...lines: string[]) =>
      [
        '          script: |',
        ...lines.map((line) => `            ${line}`),
        '        env:',
        '          X: docker compose'
      ].join('\n');
    const load = 'POOL_ENV=$(bash scripts/cell.sh env "$POOL_REGION")';
    const scriptCases: { workflow: string; expected: string }[] = [
      { workflow: script(load, 'docker compose pull'), expected: '' },
      { workflow: script('docker compose pull'), expected: 'script 1' },
      { workflow: script('docker compose pull', load), expected: 'script 1' },
      {
        workflow: script(`# ${load}`, 'docker compose pull'),
        expected: 'script 1'
      },
      {
        workflow: `${script(load, 'docker compose pull')}\n${script('docker compose pull')}`,
        expected: 'script 2'
      },
      { workflow: script('cat .deployed-sha'), expected: '' }
    ];

    for (const { workflow, expected } of scriptCases) {
      const got = scriptsWithoutPoolEnv(workflow).join(',');

      if (got !== expected)
        failures.push(
          `pool env: expected "${expected}", got "${got}" for\n${workflow}`
        );
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(
      `ERROR: check-regions self-test failed:\n  ${failures.join('\n  ')}`
    );
    process.exit(1);
  }

  console.log('check-regions: self-test OK.');
}

function main(): void {
  const files = ROOTS.flatMap((root) => walk(path.join(REPO, root)));
  const literals = regionLiterals({
    files,
    base: REPO,
    exempt: CONSTANTS_FILE,
    regions: DATA_REGIONS
  });
  const duplicates = duplicateCountries(REGIONS);
  const cspGaps = missingApiHosts(
    fs.readFileSync(NGINX_CONF, 'utf8'),
    DATA_REGIONS.flatMap((region) => REGIONS[region].apiSubdomain ?? [])
  );
  const deployList = deployListErrors(fs.readFileSync(DEPLOY_LIST, 'utf8'), {
    regions: DATA_REGIONS,
    home: HOME_DATA_REGION
  });
  const poolEnvGaps = fs
    .readdirSync(WORKFLOWS)
    .flatMap((file) =>
      scriptsWithoutPoolEnv(
        fs.readFileSync(path.join(WORKFLOWS, file), 'utf8').replaceAll('\r', '')
      ).map((gap) => `${file}: ${gap}`)
    );
  const errors: string[] = [];

  if (literals.length > 0)
    errors.push(
      'a region literal outside shared/src/constants/data-region.constants.ts. Read the region from the constants (HOME_DATA_REGION, REGIONS, regionForCountry) or from the config of the pool:\n' +
        literals.map((v) => `  ${v}`).join('\n')
    );

  if (duplicates.length > 0)
    errors.push(
      'a country listed by two regions in REGIONS:\n' +
        duplicates.map((v) => `  ${v}`).join('\n')
    );

  if (cspGaps.length > 0)
    errors.push(
      'client/nginx.conf does not allow the API host of a region (apiSubdomain of REGIONS) in its CSP connect-src:\n' +
        cspGaps.map((v) => `  ${v}`).join('\n')
    );

  if (deployList.length > 0)
    errors.push(
      '.github/deploy-pools.json does not match the regions of the code (the home region first, each region once):\n' +
        deployList.map((v) => `  ${v}`).join('\n')
    );

  if (poolEnvGaps.length > 0)
    errors.push(
      'an SSH script of .github/workflows runs docker compose before it loads the env files of its pool (scripts/cell.sh env "$POOL_REGION"):\n' +
        poolEnvGaps.map((v) => `  ${v}`).join('\n')
    );

  if (errors.length > 0) {
    console.error(`ERROR: ${errors.join('\nERROR: ')}`);
    process.exit(1);
  }

  console.log(
    `check-regions: ${files.length} files, no region literal outside the constants; each country has at most one region; the CSP allows the API host of each region; the deploy list names regions of the code; each SSH script loads the env files of its pool.`
  );
}

if (process.argv.includes('--self-test')) selfTest();
else main();
