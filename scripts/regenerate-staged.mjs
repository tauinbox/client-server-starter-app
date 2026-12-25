/**
 * Writes the committed generated files again when a commit changes their
 * inputs. The pre-commit hook runs it after lint-staged, and it stages the
 * files that a generator wrote.
 *
 * A generator reads the working tree, not the index. When one of its inputs or
 * outputs has a change that is not staged, or a new input is not tracked, the
 * result would not belong to the commit. The script then skips the generator
 * and prints its command. It does the same in a clone with no server install,
 * which each generator needs. CI finds a file that is out of date.
 *
 * `--self-test` runs the selection on planted file lists.
 * Exit code 1 if a generator fails.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const SERVER_MODULES = 'server/node_modules';

const GENERATORS = [
  {
    command: 'npm run graph',
    cwd: 'server',
    inputs: [
      /^(?:client\/(?:src|e2e)|(?:server|mock-server|shared)\/src)\/.+\.ts$/,
      /(?:^|\/)(?:docker-compose[\w.-]*\.yml|Dockerfile[\w.-]*|\.dockerignore|\.env\.example|docker-entrypoint\.sh)$/,
      /^client\/(?:nginx\.conf|proxy\.conf\.mjs|tsconfig\.json|scripts\/.+\.mjs)$/,
      /^(?:client|server|mock-server)\/package\.json$/,
      /^(?:monitoring|cells|deploy|contracts\/routes|\.github)\//,
      /^server\/scripts\/.+\.mjs$/
    ],
    outputs:
      /^architecture\/(?:README\.md|dependency-graph\.md|docker-graph\.md|system-model\.json|likec4\/system\.c4)$/
  },
  {
    command: 'npm run docs:api',
    cwd: 'server',
    inputs: [
      // The generator starts the app, so it loads each module of the server.
      /^(?:server|shared)\/src\/.+(?<!\.spec)\.ts$/,
      /^contracts\//,
      /^server\/scripts\/(?:generate-api-doc|lib\/.+)\.ts$/
    ],
    outputs: /^docs\/api\.md$/
  },
  {
    command: 'node scripts/check-doc-inventory.mjs --fix',
    cwd: '.',
    inputs: [/^\.lintstagedrc\.mjs$/],
    outputs: /^CONTRIBUTING\.md$/
  },
  {
    command: 'node scripts/check-doc-links.mjs --fix',
    cwd: '.',
    inputs: [/^docs\/.+\.md$/],
    outputs: /^docs\/.+\.md$/,
    // It also reads the API page, which another generator can write.
    isLast: true
  }
];

/**
 * The generators whose inputs are staged, as `run`, or as `skipped` with the
 * reason.
 */
function select({ staged, unstaged, isInstalled }) {
  const run = [];
  const skipped = [];

  for (const generator of GENERATORS) {
    const isInput = (file) => generator.inputs.some((re) => re.test(file));

    if (!staged.some(isInput)) continue;

    const open = unstaged.filter(
      (file) => isInput(file) || generator.outputs.test(file)
    );

    if (!isInstalled)
      skipped.push({ generator, reason: `${SERVER_MODULES} is not installed` });
    else if (open.length > 0)
      skipped.push({
        generator,
        reason: `${open[0]} has changes that are not staged`
      });
    else run.push(generator);
  }

  return { run, skipped };
}

function gitFiles(...args) {
  return execFileSync('git', [...args, '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split('\0')
    .filter(Boolean);
}

function start({ command, cwd }) {
  return new Promise((done) => {
    // npm is a .cmd file on Windows, so the command needs a shell.
    const child = spawn(command, { cwd: join(ROOT, cwd), shell: true });
    let output = '';

    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => (output += data));

    child.on('error', (error) => done({ code: 1, output: error.message }));
    child.on('close', (code) => done({ code, output }));
  });
}

async function main() {
  const { run, skipped } = select({
    staged: gitFiles('diff', '--cached', '--name-only', '--no-renames'),
    unstaged: [
      ...gitFiles('diff', '--name-only'),
      ...gitFiles('ls-files', '--others', '--exclude-standard')
    ],
    isInstalled: existsSync(join(ROOT, SERVER_MODULES))
  });

  for (const { generator, reason } of skipped)
    console.log(
      `regenerate-staged: skipped \`${generator.command}\` (${generator.cwd}/): ${reason}. Run the command before the push.`
    );

  const startAll = (generators) =>
    Promise.all(
      generators.map(async (generator) => ({
        generator,
        ...(await start(generator))
      }))
    );
  const results = [
    ...(await startAll(run.filter(({ isLast }) => !isLast))),
    ...(await startAll(run.filter(({ isLast }) => isLast)))
  ];
  const failed = results.filter(({ code }) => code !== 0);

  for (const { generator, output } of failed)
    console.error(`regenerate-staged: ${generator.command} FAILED\n${output}`);

  if (failed.length > 0) process.exit(1);

  const toStage = gitFiles('diff', '--name-only').filter((file) =>
    run.some(({ outputs }) => outputs.test(file))
  );

  if (toStage.length === 0) return;

  execFileSync('git', ['add', '--', ...toStage], { cwd: ROOT });
  console.log(`regenerate-staged: staged ${toStage.join(', ')}.`);
}

function selfTest() {
  const names = (staged, unstaged = [], isInstalled = true) => {
    const { run, skipped } = select({ staged, unstaged, isInstalled });
    const list = (generators) =>
      generators
        .map(({ command }) => command.replace(/^npm run (?:docs:)?/, ''))
        .join();

    return `${list(run)}|${list(skipped.map(({ generator }) => generator))}`;
  };
  const TABLE = 'node scripts/check-doc-inventory.mjs --fix';
  const LINKS = 'node scripts/check-doc-links.mjs --fix';
  const cases = [
    ['a README needs no generator', names(['README.md']), '|'],
    [
      'a doc of the site needs its links',
      names(['docs/index.md']),
      LINKS + '|'
    ],
    [
      'a doc that is not staged skips the links',
      names(['docs/index.md'], ['docs/api.md']),
      '|' + LINKS
    ],
    [
      'a server spec needs the graph only',
      names(['server/src/a.service.spec.ts']),
      'graph|'
    ],
    ...[
      'server/src/openapi.ts',
      'shared/src/utils/route-contracts.ts',
      'server/src/a.service.ts'
    ].map((file) => [`${file} needs both`, names([file]), 'graph,api|']),
    ...[
      'server/scripts/lib/mermaid.mjs',
      'client/scripts/nginx-conf.mjs',
      'client/tsconfig.json'
    ].map((file) => [`${file} needs the graph`, names([file]), 'graph|']),
    [
      'a controller needs the graph and the API page',
      names(['server/src/a/a.controller.ts']),
      'graph,api|'
    ],
    [
      'a route contract needs both',
      names(['contracts/routes/a.json']),
      'graph,api|'
    ],
    ['a compose file needs the graph', names(['docker-compose.yml']), 'graph|'],
    [
      'the hook config needs its table',
      names(['.lintstagedrc.mjs']),
      TABLE + '|'
    ],
    [
      'an input that is not staged skips the generator',
      names(['client/src/a.ts'], ['client/src/b.ts']),
      '|graph'
    ],
    [
      'an output that is not staged skips the generator',
      names(['.lintstagedrc.mjs'], ['CONTRIBUTING.md']),
      '|' + TABLE
    ],
    [
      'another file that is not staged does not skip it',
      names(['client/src/a.ts'], ['README.md']),
      'graph|'
    ],
    [
      'a clone with no server install skips the generator',
      names(['client/src/a.ts'], [], false),
      '|graph'
    ]
  ];
  const failed = cases.filter(([, got, want]) => got !== want);

  for (const [name, got] of failed)
    console.error(`regenerate-staged self-test FAILED: ${name} (got ${got})`);

  if (failed.length > 0) process.exit(1);

  console.log(`regenerate-staged: self-test OK - ${cases.length} cases.`);
}

if (process.argv.includes('--self-test')) selfTest();
else await main();
