/**
 * Refuses a deploy step that starts, recreates or restarts the server nodes
 * of a pool outside `scripts/pool.sh`.
 *
 * Compose outside Swarm has no rolling update: `docker compose up` stops each
 * changed server node, and the containers that depend on it, before it starts
 * the new one, so every node of the pool is down at once. `scripts/pool.sh up`
 * starts the other services with `--no-deps` and replaces the server nodes one
 * at a time behind the balancer (`roll`).
 *
 * Scans the workflows and local actions under `.github/` and the shell scripts
 * in `scripts/`. A `docker compose` command is refused when its subcommand is
 * `up` or `create`, or when it is `restart`, `start`, `stop`, `kill`, `rm`,
 * `pause` or `run` and names no service, the `server` service, or a service
 * held in a variable. `down` is allowed: it stops the whole pool on purpose. A
 * subcommand that is a variable (`docker compose "$@"` in `cell.sh`) is not a
 * deploy step and is skipped. Comment lines are skipped.
 *
 * `--self-test` runs the detector on planted lines and fails if it reports
 * another set. Exit code 1 if violations are found.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVICE = 'server';
const ALLOWED_FILE = 'scripts/pool.sh';

const ALWAYS_REFUSED = new Set(['up', 'create']);
const REFUSED_FOR_SERVER = new Set([
  'restart',
  'start',
  'stop',
  'kill',
  'rm',
  'pause',
  'run'
]);
// Global options of `docker compose` that take a value.
const GLOBAL_OPTIONS_WITH_VALUE = new Set([
  '-f',
  '--file',
  '-p',
  '--project-name',
  '--env-file',
  '--profile',
  '--project-directory',
  '--ansi',
  '--progress',
  '--parallel'
]);
// Options of the subcommands above that take a value.
const OPTIONS_WITH_VALUE = new Set(['-t', '--timeout', '-s', '--signal']);
const COMMAND_END = new Set([';', '&&', '||', '|', ')', '\\']);

function tokensAfterCompose(line) {
  const match = /\bdocker[ -]compose\b(.*)$/.exec(line);

  if (!match) return null;

  const tokens = [];

  for (const token of match[1].trim().split(/\s+/)) {
    if (token === '' || COMMAND_END.has(token)) break;

    const end = /(;|&&|\|\||\|)$/.exec(token);

    if (end) {
      if (token.length > end[1].length)
        tokens.push(token.slice(0, -end[1].length));

      break;
    }

    tokens.push(token);
  }

  return tokens;
}

function unquote(token) {
  return token.replaceAll(/^["']|["']$/g, '');
}

/** The reason a line is refused, or null. */
export function refusal(line) {
  if (/^\s*#/.test(line)) return null;

  const tokens = tokensAfterCompose(line);

  if (!tokens) return null;

  let index = 0;

  while (index < tokens.length && tokens[index].startsWith('-')) {
    index += GLOBAL_OPTIONS_WITH_VALUE.has(tokens[index]) ? 2 : 1;
  }

  const subcommand = unquote(tokens[index] ?? '');

  if (ALWAYS_REFUSED.has(subcommand)) {
    return `\`docker compose ${subcommand}\` recreates changed server nodes all at once; run \`bash scripts/pool.sh up\``;
  }

  if (!REFUSED_FOR_SERVER.has(subcommand)) return null;

  const services = [];

  for (let i = index + 1; i < tokens.length; i++) {
    if (tokens[i].startsWith('-')) {
      if (OPTIONS_WITH_VALUE.has(tokens[i])) i++;

      continue;
    }

    services.push(unquote(tokens[i]));

    // `run` takes one service, and the rest is its command.
    if (subcommand === 'run') break;
  }

  if (services.length === 0) {
    return `\`docker compose ${subcommand}\` with no service reaches the server nodes; name the services, or run \`bash scripts/pool.sh roll\``;
  }

  const hit = services.find((s) => s === SERVICE || s.includes('$'));

  return hit
    ? `\`docker compose ${subcommand} ${hit}\` reaches every server node at once; run \`bash scripts/pool.sh roll\``
    : null;
}

function filesUnder(dir, suffixes, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) filesUnder(full, suffixes, out);
    else if (suffixes.some((s) => entry.name.endsWith(s))) out.push(full);
  }

  return out;
}

function toRepoPath(file) {
  return relative(ROOT, file).split(sep).join('/');
}

function scan() {
  const files = [
    ...filesUnder(join(ROOT, '.github'), ['.yml', '.yaml']),
    ...readdirSync(join(ROOT, 'scripts'))
      .filter((name) => name.endsWith('.sh'))
      .map((name) => join(ROOT, 'scripts', name))
  ];
  const violations = [];

  for (const file of files) {
    const repoPath = toRepoPath(file);

    if (repoPath === ALLOWED_FILE) continue;

    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .forEach((line, index) => {
        const reason = refusal(line);

        if (reason) violations.push(`${repoPath}:${index + 1}: ${reason}`);
      });
  }

  return violations;
}

function selfTest() {
  const cases = [
    ['timeout 300 docker compose up -d --remove-orphans || echo late', true],
    ['docker compose up -d server', true],
    ['docker compose --env-file x.env up -d', true],
    ['docker-compose up -d', true],
    ['docker compose create server', true],
    ['docker compose restart', true],
    ['docker compose restart server', true],
    ['docker compose restart -t 5 server', true],
    ['docker compose stop "$service"', true],
    ['docker compose run --rm server node x.js', true],
    ['x && docker compose start; echo', true],
    ['# docker compose up -d', false],
    ['  # bare `docker compose up` stops every node', false],
    ['docker compose restart grafana', false],
    ['docker compose restart -t 5 grafana prometheus', false],
    ['docker compose run --rm db psql', false],
    ['docker compose down', false],
    ['docker compose pull', false],
    ['docker compose ps --format "{{.Health}}"', false],
    ['docker compose exec server wget -qO- http://127.0.0.1:3000/', false],
    ['env -u CELL docker compose "$@"', false],
    ['echo "no compose here"', false]
  ];
  const wrong = cases.filter(
    ([line, refused]) => Boolean(refusal(line)) !== refused
  );

  if (wrong.length > 0) {
    console.error(
      'ERROR: check-server-roll self-test failed on:\n' +
        wrong
          .map(
            ([line, refused]) => `  ${refused ? 'missed' : 'refused'}: ${line}`
          )
          .join('\n')
    );
    process.exit(1);
  }

  console.log(`check-server-roll: self-test OK (${cases.length} cases).`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const violations = scan();

  if (violations.length > 0) {
    console.error(
      'ERROR: a deploy step starts or restarts the server nodes outside scripts/pool.sh:\n' +
        violations.map((v) => `  ${v}`).join('\n')
    );
    process.exit(1);
  }

  console.log(
    'check-server-roll: every server start goes through scripts/pool.sh.'
  );
}
