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
 * cannot take the key, so it is skipped. `--self-test` runs the detector on
 * planted workflows and fails if it gives a wrong answer.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = '.github/workflows';

/** The problems of one workflow text, each as `<job>: <reason>`. */
export function workflowProblems(text) {
  const out = [];
  let inJobs = false;
  let job = null;
  let step = null;
  const closeStep = () => {
    if (step?.build && step.gha && !step.bound)
      out.push(
        `${job.name}: the step "${step.name}" reads the GHA cache with no timeout-minutes`
      );

    step = null;
  };
  const closeJob = () => {
    closeStep();

    if (job?.runner && !job.bound) out.push(`${job.name}: no timeout-minutes`);

    job = null;
  };

  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      closeJob();
      inJobs = /^jobs:\s*$/.test(line);
      continue;
    }

    if (!inJobs) continue;

    const jobKey = /^ {2}([\w-]+):\s*$/.exec(line);

    if (jobKey) {
      closeJob();
      job = { name: jobKey[1], runner: false, bound: false };
      continue;
    }

    if (!job) continue;

    if (/^ {4}runs-on:/.test(line)) job.runner = true;
    else if (/^ {4}timeout-minutes:/.test(line)) job.bound = true;
    else if (/^ {4}\S/.test(line)) closeStep();

    const stepStart = /^ {6}- (.*)$/.exec(line);

    if (stepStart) {
      closeStep();
      step = { name: stepStart[1], build: false, gha: false, bound: false };
    }

    if (!step) continue;

    if (/^ {6}(- | {2})name:\s*(.+)$/.test(line))
      step.name = /name:\s*(.+)$/.exec(line)[1].trim();

    if (/^ {6}(- | {2})uses:\s*docker\/build-push-action@/.test(line))
      step.build = true;

    if (/^ {8}timeout-minutes:/.test(line)) step.bound = true;

    if (/^ {10}cache-from:.*\btype=gha\b/.test(line)) step.gha = true;
  }

  closeJob();

  return out;
}

function selfTest() {
  const job = (body) =>
    `name: X\non:\n  push:\n    branches: [master]\njobs:\n  a:\n${body}`;
  const build = (bound) =>
    `      - name: Build image\n${bound ? '        timeout-minutes: 8\n' : ''}        uses: docker/build-push-action@v7\n        with:\n          context: .\n          cache-from: type=gha,scope=server\n`;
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
    [
      'a bounded cache build passes',
      job(
        `    runs-on: ubuntu-latest\n    timeout-minutes: 20\n    steps:\n${build(true)}`
      ),
      0
    ],
    [
      'a cache build with no step bound fails',
      job(
        `    runs-on: ubuntu-latest\n    timeout-minutes: 20\n    steps:\n${build(false)}`
      ),
      1
    ],
    [
      'a build with no cache needs no step bound',
      job(
        '    runs-on: ubuntu-latest\n    timeout-minutes: 20\n    steps:\n      - uses: docker/build-push-action@v7\n        with:\n          no-cache: true\n'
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
