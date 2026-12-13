/**
 * patch-dockerfile.mjs [--channel stable|edge] <dockerfile> <pkg1> [<pkg2> ...]
 *
 * Adds or updates a CVE_PATCHES_START/END block in the runtime stage of a
 * Dockerfile (the stage `FROM ... AS runner`) to upgrade the given packages.
 *
 * The block uses `apk add --no-cache --upgrade`, which rewrites any
 * exact-version pin in /etc/apk/world, so a pinned package can move (a plain
 * `apk upgrade` keeps the pin and does nothing).
 *
 * When a block exists, the given packages are merged with the packages that it
 * lists (a sorted union), so a later CVE does not drop an earlier patch that is
 * still necessary. The quarterly edge-patch-cleanup workflow removes the whole
 * block and rebuilds, to find the fixes that the base image now has.
 *
 * Channels:
 *   stable (default): upgrade from the repositories of the image (security
 *                     fixes are normally backported to stable).
 *   edge:             also use the Alpine edge/main and edge/community
 *                     repositories, for a fix that is not in stable yet.
 *
 * The output has LF line endings on every platform. `--self-test` runs the
 * patch on planted Dockerfiles. Exit code 2 on a usage error or when the
 * Dockerfile has no insert point.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const START = '# CVE_PATCHES_START';
const END = '# CVE_PATCHES_END';
const CHANNELS = ['stable', 'edge'];

// The legacy EDGE_PATCHES markers match too, so an old block gets the new form.
const BLOCK_RE =
  /# (?:CVE|EDGE)_PATCHES_START\n[\s\S]*?# (?:CVE|EDGE)_PATCHES_END\n/;

const NON_PACKAGE_TOKENS = new Set([
  'RUN',
  'apk',
  'add',
  'upgrade',
  '--no-cache',
  '--upgrade',
  '\\'
]);

const EDGE_REPOS =
  '    --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main \\\n' +
  '    --repository=https://dl-cdn.alpinelinux.org/alpine/edge/community \\\n';

function buildBlock(packages, channel) {
  const repos = channel === 'edge' ? EDGE_REPOS : '';

  return `${START}\nRUN apk add --no-cache --upgrade \\\n${repos}    ${packages.join(' ')}\n${END}\n`;
}

/** The package names of an existing block, in the old and the new form. */
function existingPackages(blockText) {
  return blockText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .flatMap((line) => line.split(/\s+/))
    .filter(
      (token) =>
        !NON_PACKAGE_TOKENS.has(token) && !token.startsWith('--repository')
    );
}

/** The index of the line after the first `RUN apk` command of the runner stage. */
function insertIndex(lines) {
  let inRunner = false;
  let inRun = false;

  for (const [i, line] of lines.entries()) {
    const stripped = line.trim();

    if (/^FROM\s+\S+\s+AS\s+runner\b/i.test(stripped)) {
      inRunner = true;
      continue;
    }

    if (!inRunner) continue;

    if (/^FROM\s+/.test(stripped)) break;

    if (!inRun && /^RUN\s+apk\s+(?:upgrade|add)/.test(stripped)) inRun = true;

    if (inRun && !stripped.endsWith('\\')) return i + 1;
  }

  return null;
}

const sortedUnique = (names) =>
  [...new Set(names)].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * The Dockerfile text with the block added or updated. Throws when the text
 * has no block and no `RUN apk` command in a `runner` stage.
 */
export function patchDockerfile(text, { packages, channel = 'stable' }) {
  const content = text.replaceAll('\r\n', '\n');
  const match = BLOCK_RE.exec(content);

  if (match) {
    const merged = sortedUnique([...existingPackages(match[0]), ...packages]);

    return {
      action: 'Updated',
      packages: merged,
      text: content.replace(BLOCK_RE, () => buildBlock(merged, channel))
    };
  }

  const sorted = sortedUnique(packages);
  const lines = content.split(/(?<=\n)/);
  const index = insertIndex(lines);

  if (index === null) throw new Error('could not find insertion point');

  lines.splice(index, 0, buildBlock(sorted, channel));

  return { action: 'Added', packages: sorted, text: lines.join('') };
}

const USAGE =
  'usage: patch-dockerfile.mjs [--channel {stable,edge}] dockerfile packages [packages ...]';

function fail(message) {
  console.error(`${USAGE}\npatch-dockerfile.mjs: error: ${message}`);
  process.exit(2);
}

function run(argv) {
  let parsed;

  try {
    parsed = parseArgs({
      args: argv,
      options: { channel: { type: 'string', default: 'stable' } },
      allowPositionals: true
    });
  } catch (error) {
    fail(error.message);
  }

  const {
    values: { channel },
    positionals: [dockerfile, ...packages]
  } = parsed;

  if (!CHANNELS.includes(channel))
    fail(`argument --channel: invalid choice: '${channel}'`);

  if (!dockerfile || packages.length === 0)
    fail('the following arguments are required: dockerfile, packages');

  let result;

  try {
    result = patchDockerfile(readFileSync(dockerfile, 'utf8'), {
      packages,
      channel
    });
  } catch (error) {
    fail(`${error.message} in ${dockerfile}`);
  }

  writeFileSync(dockerfile, result.text);
  console.log(
    `${result.action} CVE_PATCHES block in ${dockerfile} [${channel}]: ${result.packages.join(' ')}`
  );
}

function selfTest() {
  const runner = [
    'FROM node:24-alpine AS builder',
    'RUN apk upgrade --no-cache && apk add --no-cache python3',
    '',
    'FROM nginx:1-alpine AS runner',
    'RUN apk upgrade --no-cache && \\',
    '    mkdir -p /tmp/nginx',
    'COPY a b',
    ''
  ].join('\n');
  const withBlock = (body) =>
    runner.replace(
      'COPY a b',
      `# CVE_PATCHES_START\nRUN apk add --no-cache --upgrade \\\n${body}# CVE_PATCHES_END\nCOPY a b`
    );
  const stableBlock = (names) =>
    `# CVE_PATCHES_START\nRUN apk add --no-cache --upgrade \\\n    ${names}\n# CVE_PATCHES_END\n`;
  const patch = (text, options) => {
    try {
      return patchDockerfile(text, options);
    } catch (error) {
      return { error: error.message };
    }
  };
  const cases = [
    [
      'a new block goes after the RUN apk command of the runner stage',
      patch(runner, { packages: ['zlib', 'libssl3'] }).text,
      runner.replace('COPY a b', `${stableBlock('libssl3 zlib')}COPY a b`)
    ],
    [
      'an existing block is merged, sorted and de-duplicated',
      patch(withBlock('    brotli-libs zlib\n'), {
        packages: ['zlib', 'libcrypto3']
      }).text,
      runner.replace(
        'COPY a b',
        `${stableBlock('brotli-libs libcrypto3 zlib')}COPY a b`
      )
    ],
    [
      'the edge channel adds the two edge repositories',
      patch(runner, { packages: ['curl'], channel: 'edge' }).text,
      runner.replace(
        'COPY a b',
        `# CVE_PATCHES_START\nRUN apk add --no-cache --upgrade \\\n${EDGE_REPOS}    curl\n# CVE_PATCHES_END\nCOPY a b`
      )
    ],
    [
      'a stable run over an edge block keeps its packages and drops the repositories',
      patch(withBlock(`${EDGE_REPOS}    curl\n`), { packages: ['zlib'] }).text,
      runner.replace('COPY a b', `${stableBlock('curl zlib')}COPY a b`)
    ],
    [
      'a legacy EDGE_PATCHES block gets the CVE_PATCHES markers',
      patch(
        runner.replace(
          'COPY a b',
          '# EDGE_PATCHES_START\nRUN apk upgrade --no-cache \\\n    musl\n# EDGE_PATCHES_END\nCOPY a b'
        ),
        { packages: ['zlib'] }
      ).text,
      runner.replace('COPY a b', `${stableBlock('musl zlib')}COPY a b`)
    ],
    [
      'CRLF input gives LF output',
      patch(runner.replaceAll('\n', '\r\n'), { packages: ['zlib'] }).text,
      runner.replace('COPY a b', `${stableBlock('zlib')}COPY a b`)
    ],
    [
      'a Dockerfile with no runner stage is refused',
      patch(runner.replace('AS runner', 'AS final'), { packages: ['zlib'] })
        .error,
      'could not find insertion point'
    ],
    [
      'the action of a new block is Added',
      patch(runner, { packages: ['zlib'] }).action,
      'Added'
    ],
    [
      'the action of an existing block is Updated',
      patch(withBlock('    zlib\n'), { packages: ['zlib'] }).action,
      'Updated'
    ],
    [
      'the auto-patcher of the rebuild calls this script',
      readFileSync(
        fileURLToPath(new URL('auto-patch-cves.sh', import.meta.url)),
        'utf8'
      ).includes('node scripts/patch-dockerfile.mjs --channel'),
      true
    ]
  ];
  const failed = cases.filter(([, got, want]) => got !== want);

  for (const [name] of failed)
    console.error(`patch-dockerfile self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`patch-dockerfile: self-test OK - ${cases.length} cases.`);
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run(process.argv.slice(2));
