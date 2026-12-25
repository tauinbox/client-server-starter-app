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
      /^client\/(?:nginx\.conf|proxy\.conf\.mjs)$/,
      /^(?:monitoring|cells|deploy|contracts\/routes|\.github)\//,
      /^server\/scripts\/(?:dependency-graph|docker-graph|data-source-boundary|system-[\w-]+)\.mjs$/
    ],
    outputs: [
      'architecture/README.md',
      'architecture/dependency-graph.md',
      'architecture/docker-graph.md',
      'architecture/system-model.json',
      'architecture/likec4/system.c4'
    ]
  },
  {
    command: 'npm run docs:api',
    cwd: 'server',
    inputs: [
      /^server\/src\/.+\.(?:controller|module)\.ts$/,
      /^contracts\/routes\//,
      /^server\/scripts\/generate-api-doc\.ts$/
    ],
    outputs: ['docs/api.md']
  },
  {
    command: 'node scripts/check-doc-inventory.mjs --fix',
    cwd: '.',
    inputs: [/^\.lintstagedrc\.mjs$/],
    outputs: ['CONTRIBUTING.md']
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
      (file) => isInput(file) || generator.outputs.includes(file)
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

  const results = await Promise.all(
    run.map(async (generator) => ({ generator, ...(await start(generator)) }))
  );
  const failed = results.filter(({ code }) => code !== 0);

  for (const { generator, output } of failed)
    console.error(`regenerate-staged: ${generator.command} FAILED\n${output}`);

  if (failed.length > 0) process.exit(1);

  const written = new Set(gitFiles('diff', '--name-only'));
  const toStage = run
    .flatMap(({ outputs }) => outputs)
    .filter((file) => written.has(file));

  if (toStage.length === 0) return;

  execFileSync('git', ['add', '--', ...toStage], { cwd: ROOT });
  console.log(`regenerate-staged: staged ${toStage.join(', ')}.`);
}

function selfTest() {
  const names = (staged, unstaged = [], isInstalled = true) => {
    const { run, skipped } = select({ staged, unstaged, isInstalled });
    const list = (generators) =>
      generators.map(({ command }) => command.split(/[ :/]/).at(-1)).join();

    return `${list(run)}|${list(skipped.map(({ generator }) => generator))}`;
  };
  const cases = [
    ['a doc needs no generator', names(['docs/index.md']), '|'],
    ['a service needs the graph', names(['server/src/a.service.ts']), 'graph|'],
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
    ['the hook config needs its table', names(['.lintstagedrc.mjs']), '--fix|'],
    [
      'an input that is not staged skips the generator',
      names(['client/src/a.ts'], ['client/src/b.ts']),
      '|graph'
    ],
    [
      'an output that is not staged skips the generator',
      names(['.lintstagedrc.mjs'], ['CONTRIBUTING.md']),
      '|--fix'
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
