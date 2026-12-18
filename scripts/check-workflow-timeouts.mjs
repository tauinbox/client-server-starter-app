/**
 * Refuses a workflow job that runs on a runner with no `timeout-minutes`, and
 * an image build step that reads the GitHub Actions cache with no
 * `timeout-minutes` of its own.
 *
 * A job with no bound gets the GitHub default of six hours, so a hang uses the
 * runner that long, and a job of the `deploy-production` concurrency group
 * holds every later deploy for that time. The import of the cache manifest by
 * `docker/build-push-action` stalled for more than 14 minutes with no build
 * step, so a cache-reading build needs a bound below the job bound.
 *
 * A job that calls a reusable workflow (`uses:` on the job) has no runner and
 * cannot take the key, so it is skipped. The workflows are read with the YAML
 * parser of the server install, so a comment or a block scalar does not hide a
 * key. `--self-test` runs the detector on planted workflows and fails if it
 * gives a wrong answer.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = '.github/workflows';
const { parse } = createRequire(join(ROOT, 'server', 'package.json'))('yaml');

const readsGhaCache = (step) =>
  typeof step?.uses === 'string' &&
  step.uses.startsWith('docker/build-push-action@') &&
  /\btype=gha\b/.test(String(step.with?.['cache-from'] ?? ''));

/** The problems of one workflow text, each as `<job>: <reason>`. */
export function workflowProblems(text) {
  const jobs = parse(text)?.jobs ?? {};

  return Object.entries(jobs).flatMap(([name, job]) => {
    if (!job || job['runs-on'] === undefined) return [];

    const out =
      job['timeout-minutes'] === undefined
        ? [`${name}: no timeout-minutes`]
        : [];

    for (const step of job.steps ?? []) {
      if (readsGhaCache(step) && step['timeout-minutes'] === undefined)
        out.push(
          `${name}: the step "${step.name ?? step.uses}" reads the GHA cache with no timeout-minutes`
        );
    }

    return out;
  });
}

function selfTest() {
  const job = (body) =>
    `name: X\non:\n  push:\n    branches: [master]\njobs:\n  a:\n${body}`;
  const build = (bound, cacheFrom = 'cache-from: type=gha,scope=server') =>
    `      - name: Build image\n${bound ? '        timeout-minutes: 8\n' : ''}        uses: docker/build-push-action@v7\n        with:\n          context: .\n          ${cacheFrom}\n`;
  const bounded =
    '    runs-on: ubuntu-latest\n    timeout-minutes: 20\n    steps:\n';
  const cases = [
    [
      'a bounded job passes',
      job(
        '    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: echo ok\n'
      ),
      0
    ],
    [
      'a job with no bound fails',
      job('    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n'),
      1
    ],
    [
      'a reusable workflow call is skipped',
      job(
        '    uses: ./.github/workflows/deploy-pool.yml\n    secrets: inherit\n'
      ),
      0
    ],
    ['a bounded cache build passes', job(`${bounded}${build(true)}`), 0],
    [
      'a cache build with no step bound fails',
      job(`${bounded}${build(false)}`),
      1
    ],
    [
      'a block scalar cache-from with no step bound fails',
      job(
        `${bounded}${build(false, 'cache-from: |\n            type=gha,scope=server')}`
      ),
      1
    ],
    [
      'a build with no cache needs no step bound',
      job(
        `${bounded}      - uses: docker/build-push-action@v7\n        with:\n          no-cache: true\n`
      ),
      0
    ],
    [
      'the on: keys are not jobs',
      'on:\n  schedule:\n    - cron: "0 3 * * 1"\njobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n',
      0
    ],
    [
      'a second job with no bound fails',
      job(
        '    runs-on: ubuntu-latest\n    timeout-minutes: 5\n  b:\n    runs-on: ubuntu-latest\n'
      ),
      1
    ],
    [
      'a job key with a comment and no bound fails',
      job(
        '    runs-on: ubuntu-latest\n    timeout-minutes: 5\n  b: # second job\n    runs-on: ubuntu-latest\n'
      ),
      1
    ]
  ];
  const bad = cases
    .filter(([, text, want]) => workflowProblems(text).length !== want)
    .map(([name]) => name);

  if (bad.length) {
    console.error(
      `check-workflow-timeouts self-test FAILED: ${bad.join('; ')}`
    );
    process.exit(1);
  }

  console.log(`check-workflow-timeouts: self-test OK, ${cases.length} cases.`);
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();

    return;
  }

  const dir = join(ROOT, WORKFLOWS);
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const problems = files.flatMap((f) =>
    workflowProblems(readFileSync(join(dir, f), 'utf8')).map(
      (p) => `${WORKFLOWS}/${f}: ${p}`
    )
  );

  if (problems.length) {
    console.error(
      `check-workflow-timeouts: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`
    );
    process.exit(1);
  }

  console.log(`check-workflow-timeouts: OK, ${files.length} workflows.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
