/**
 * Refuses a bind mount of a repository path in `docker-compose.yml` that the
 * deploy does not apply. `docker compose up -d` does not recreate a container
 * when only the content of a mounted file changes, and a service such as
 * Prometheus or Grafana reads its config at startup only. A mount of one file
 * is worse: git writes a changed file as a new inode, the container keeps the
 * old one, and a reload reads the old content too.
 *
 * So each mount `./<path>` of a service needs a block in the SSH script of
 * `.github/workflows/deploy-pool.yml` of this form, where `<dir>` is the path
 * or a folder that holds it:
 *
 *   if [ ... ] || ! git diff --quiet "$PREV_SHA" "$DEPLOY_SHA" -- <dir>; then
 *     docker compose restart <service>
 *   fi
 *
 * `--self-test` runs the detector on planted files and fails if it gives a
 * wrong answer. Exit code 1 if a mount is not applied.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { parse } = createRequire(join(ROOT, 'server', 'package.json'))('yaml');
const COMPOSE = 'docker-compose.yml';
const WORKFLOW = '.github/workflows/deploy-pool.yml';

/** The repository path of a short (`./a:/b`) or long (`source:`) volume. */
const mountSource = (volume) =>
  typeof volume === 'string' ? volume.split(':')[0] : volume?.source;

function repoMounts(compose) {
  // Compose applies `<<: *anchor` merge keys, which YAML 1.2 leaves as a key.
  const services = Object.entries(
    parse(compose, { merge: true })?.services ?? {}
  );

  return services.flatMap(([service, spec]) =>
    (spec?.volumes ?? [])
      .map(mountSource)
      .filter((source) => typeof source === 'string' && source.startsWith('./'))
      .map((source) => ({
        service,
        path: source.slice(2).replace(/\/+$/, '')
      }))
  );
}

/** Each shell text of a workflow: the string values of `run` and `script`. */
function shellScripts(node) {
  if (Array.isArray(node)) return node.flatMap(shellScripts);

  if (typeof node !== 'object' || node === null) return [];

  return Object.entries(node).flatMap(([key, value]) =>
    ['run', 'script'].includes(key) && typeof value === 'string'
      ? [value]
      : shellScripts(value)
  );
}

function restartBlocks(workflow) {
  return shellScripts(parse(workflow)).flatMap(scriptBlocks);
}

function scriptBlocks(script) {
  const blocks = [];
  const lines = script.split(/\r?\n/);

  lines.forEach((line, index) => {
    const diff =
      /^(\s*)if .*git diff --quiet "\$PREV_SHA" "\$DEPLOY_SHA" -- ([^;]+);\s*then/.exec(
        line
      );

    if (!diff) return;

    const [, indent, paths] = diff;
    const services = [];

    for (const next of lines.slice(index + 1)) {
      if (next === `${indent}fi`) break;

      const restart = /docker compose restart ([\w-]+)/.exec(next);

      if (restart) services.push(restart[1]);
    }

    blocks.push({
      paths: paths
        .trim()
        .split(/\s+/)
        .map((p) => p.replace(/\/+$/, '')),
      services
    });
  });

  return blocks;
}

function unappliedMounts({ compose, workflow }) {
  const blocks = restartBlocks(workflow);

  return repoMounts(compose).filter(
    ({ service, path }) =>
      !blocks.some(
        (block) =>
          block.services.includes(service) &&
          block.paths.some((p) => path === p || path.startsWith(`${p}/`))
      )
  );
}

function selfTest() {
  const compose = [
    'name: nexus${CELL:+-${CELL}}',
    'services:',
    '  prometheus:',
    '    image: prom/prometheus',
    '    volumes:',
    '      - ./monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro',
    '      - prometheus_data:/prometheus',
    '  grafana:',
    '    volumes:',
    '      - type: bind',
    '        source: ./monitoring/grafana/provisioning',
    '        target: /etc/grafana/provisioning',
    '  caddy: # a comment and the flow form hide a line-based read',
    "    volumes: ['./deploy/caddy/cell.caddy:/etc/caddy/cell.caddy']",
    'networks:',
    '  mail:',
    '    volumes:',
    '      - ./not/a/service:/x'
  ].join('\n');

  const block = (paths, service) =>
    [
      `            if [ -z "$PREV_SHA" ] || ! git diff --quiet "$PREV_SHA" "$DEPLOY_SHA" -- ${paths}; then`,
      '              echo "changed"',
      `              docker compose restart ${service}`,
      '            fi'
    ].join('\n');

  const ssh = (script) =>
    `jobs:\n  deploy:\n    steps:\n      - uses: appleboy/ssh-action@v1\n        with:\n          script: |\n${script}`;
  const allBlocks = [
    block('monitoring/grafana/provisioning', 'grafana'),
    block('monitoring/prometheus.yml', 'prometheus'),
    block('deploy/caddy/', 'caddy')
  ].join('\n');

  const cases = [
    {
      name: 'no block applies any mount',
      workflow: ssh('            echo deploy'),
      expected: [
        'prometheus monitoring/prometheus.yml',
        'grafana monitoring/grafana/provisioning',
        'caddy deploy/caddy/cell.caddy'
      ]
    },
    {
      name: 'a folder block covers a mount below it',
      workflow: ssh(allBlocks),
      expected: []
    },
    {
      name: 'blocks in a quoted script of the flow form count',
      workflow: `jobs:\n  deploy:\n    steps:\n      - with: { script: ${JSON.stringify(allBlocks.replaceAll(/^ {12}/gm, ''))} }\n`,
      expected: []
    },
    {
      name: 'a mount of a merge key needs a block',
      compose: `x-config: &config\n  volumes: ['./monitoring/loki.yml:/etc/loki.yml']\n${compose.replace(
        'networks:',
        '  loki:\n    <<: *config\nnetworks:'
      )}`,
      workflow: ssh(allBlocks),
      expected: ['loki monitoring/loki.yml']
    },
    {
      name: 'a block that restarts another service does not count',
      workflow: ssh(
        [block('monitoring', 'grafana'), block('deploy/caddy', 'caddy')].join(
          '\n'
        )
      ),
      expected: ['prometheus monitoring/prometheus.yml']
    },
    {
      name: 'a restart after the fi of the block does not count',
      workflow: ssh(
        [
          block('monitoring', 'grafana'),
          block('deploy/caddy', 'caddy'),
          '            docker compose restart prometheus'
        ].join('\n')
      ),
      expected: ['prometheus monitoring/prometheus.yml']
    },
    {
      name: 'a path prefix that is not a folder does not count',
      workflow: ssh(
        [
          block('monitoring/prom', 'prometheus'),
          block('monitoring/grafana', 'grafana'),
          block('deploy/caddy', 'caddy')
        ].join('\n')
      ),
      expected: ['prometheus monitoring/prometheus.yml']
    }
  ];

  const failures = [];

  for (const { name, workflow, expected, ...rest } of cases) {
    const found = unappliedMounts({
      compose: rest.compose ?? compose,
      workflow
    }).map(({ service, path }) => `${service} ${path}`);

    if (found.join(',') !== expected.join(',')) {
      failures.push(
        `${name}: expected [${expected.join(', ')}], got [${found.join(', ')}]`
      );
    }
  }

  if (failures.length > 0) {
    console.error(
      `ERROR: check-deploy-mounts self-test failed:\n  ${failures.join('\n  ')}`
    );
    process.exit(1);
  }

  console.log('check-deploy-mounts: self-test OK.');
}

function main() {
  const compose = readFileSync(join(ROOT, COMPOSE), 'utf8');
  const workflow = readFileSync(join(ROOT, WORKFLOW), 'utf8');

  if (repoMounts(compose).length === 0) {
    console.error(
      `ERROR: check-deploy-mounts found no bind mount of a repository path in ${COMPOSE}. The parser no longer reads the file.`
    );
    process.exit(1);
  }

  const missing = unappliedMounts({ compose, workflow });

  if (missing.length > 0) {
    console.error(
      `ERROR: ${WORKFLOW} does not restart a service when its bind-mounted repository path changes. Add an "if ... git diff --quiet \\"$PREV_SHA\\" \\"$DEPLOY_SHA\\" -- <path>; then docker compose restart <service>; fi" block:\n` +
        missing.map(({ service, path }) => `  ${service}: ./${path}`).join('\n')
    );
    process.exit(1);
  }

  console.log(
    'check-deploy-mounts: the deploy restarts each service when its bind-mounted repository path changes.'
  );
}

if (process.argv.includes('--self-test')) selfTest();
else main();
