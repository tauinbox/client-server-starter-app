/**
 * Sends a steady load of GET requests to one URL until the stop file exists,
 * then prints the count of each answer and exits 1 unless every request
 * answered 200. The CI job "Pool – two nodes" runs it against the balancer
 * while `scripts/pool.sh roll` replaces the server nodes: a node that stops
 * while it holds a request, or a balancer that sends a request to a node that
 * is gone, shows as a 5xx or a failed connection here. A file, not a signal,
 * ends the run, because a signal from a shell does not reach a Windows process.
 *
 *   node scripts/pool-load.mjs <url> <stop file> [--workers 4]
 *
 * Each request carries its own X-Forwarded-For address of the benchmark range
 * 198.18.0.0/15, so the rate limits of the server do not count the load as one
 * client. Only a balancer that trusts the runner (deploy/ci/Caddyfile) passes
 * the header on.
 */

import { existsSync } from 'node:fs';

const REQUEST_TIMEOUT_MS = 15_000;
const STOP_POLL_MS = 200;

function parseArgs(argv) {
  const [url, stopFile, ...rest] = argv;
  const workersAt = rest.indexOf('--workers');
  const workers = workersAt === -1 ? 4 : Number(rest[workersAt + 1]);

  if (!url || !stopFile || !Number.isInteger(workers) || workers < 1) {
    console.error(
      'usage: node scripts/pool-load.mjs <url> <stop file> [--workers <n>]'
    );
    process.exit(2);
  }

  return { url, stopFile, workers };
}

function clientAddress(n) {
  return `198.18.${(n >> 8) & 255}.${n & 255}`;
}

const { url, stopFile, workers } = parseArgs(process.argv.slice(2));
const counts = new Map();
const firstFailures = [];
let sent = 0;
let running = true;

function record(outcome, detail) {
  counts.set(outcome, (counts.get(outcome) ?? 0) + 1);

  if (outcome !== '200' && firstFailures.length < 10) {
    firstFailures.push(`${new Date().toISOString()} ${outcome} ${detail}`);
  }
}

async function worker() {
  while (running) {
    const n = sent++;

    try {
      const response = await fetch(url, {
        headers: { 'x-forwarded-for': clientAddress(n) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      const body = await response.text();

      record(String(response.status), body.slice(0, 200));
    } catch (error) {
      record(
        'error',
        error instanceof Error
          ? (error.cause ?? error).toString()
          : String(error)
      );
    }
  }
}

const started = Date.now();
const loops = Array.from({ length: workers }, () => worker());

const stopWatch = setInterval(() => {
  if (existsSync(stopFile)) finish();
}, STOP_POLL_MS);

function finish() {
  clearInterval(stopWatch);
  running = false;

  Promise.all(loops).then(() => {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const total = counts.values().reduce((sum, n) => sum + n, 0);
    const summary = [...counts.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');

    console.log(
      `pool-load: ${total} requests in ${seconds}s: ${summary || 'none'}`
    );

    for (const line of firstFailures) console.log(`  ${line}`);

    const ok = total > 0 && counts.get('200') === total;

    if (!ok)
      console.error('pool-load: FAILED - not every request answered 200');

    process.exit(ok ? 0 : 1);
  });
}
