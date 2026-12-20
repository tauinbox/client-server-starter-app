/**
 * Refuses a client build of the server image that can give other files than
 * the client image.
 *
 * The server image builds the client a second time to keep its hidden source
 * maps (the stage `client-builder` of `server/Dockerfile`). A map names the
 * file that it maps by the content hash of the file, so the error log maps a
 * frame only when both builds give the same files. Three rules:
 *
 * 1. The stage `client-builder` of `server/Dockerfile` has the instructions of
 *    the stage `builder` of `client/Dockerfile` (comments and the stage name
 *    excluded).
 * 2. A workflow under `.github/workflows` that builds both images gives each
 *    build of the two Dockerfiles the same `build-args`, and they set
 *    `BUILD_DATE`: the client build writes the time into its main chunk, so a
 *    build with no fixed time gives another main chunk.
 * 3. A docker entry of `.github/dependabot.yml` that lists one of the two
 *    Dockerfile directories lists both and groups by `dependency-name`:
 *    otherwise each directory gets its own pull request, and each one breaks
 *    rule 1.
 *
 * `--self-test` runs the rules on planted files and fails if they report
 * another set. Exit code 1 if violations are found.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { parse: parseYaml } = createRequire(
  join(ROOT, 'server', 'package.json')
)('yaml');
const CLIENT = { file: 'client/Dockerfile', stage: 'builder' };
const SERVER = { file: 'server/Dockerfile', stage: 'client-builder' };
const IMAGE_FILES = [CLIENT.file, SERVER.file];

/** The instructions of each stage, by stage name, with no comment. */
export function stagesOf(dockerfile) {
  const instructions = dockerfile
    .replaceAll('\r\n', '\n')
    .replaceAll(/\\\n\s*/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  const stages = new Map();
  let current = null;

  for (const line of instructions) {
    const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);

    if (from) {
      current = [`FROM ${from[1]}`];
      stages.set(from[2] ?? `#${stages.size}`, current);
    } else {
      current?.push(line);
    }
  }

  return stages;
}

/** The difference of the two client stages, as messages. */
export function stageErrors(clientDockerfile, serverDockerfile) {
  const client = stagesOf(clientDockerfile).get(CLIENT.stage);
  const server = stagesOf(serverDockerfile).get(SERVER.stage);

  if (!client) return [`${CLIENT.file}: no stage "${CLIENT.stage}"`];

  if (!server) return [`${SERVER.file}: no stage "${SERVER.stage}"`];

  const errors = [];
  const length = Math.max(client.length, server.length);

  for (let i = 0; i < length; i++) {
    if (client[i] !== server[i]) {
      errors.push(
        `${SERVER.file} stage "${SERVER.stage}" instruction ${i + 1} differs from ${CLIENT.file} stage "${CLIENT.stage}":\n` +
          `  client: ${client[i] ?? '(none)'}\n  server: ${server[i] ?? '(none)'}`
      );
    }
  }

  return errors;
}

/** The value of `key:` in a step, a block scalar joined by new lines. */
function stepValue(lines, key) {
  const index = lines.findIndex((line) =>
    new RegExp(`^\\s*${key}:`).test(line)
  );

  if (index === -1) return null;

  const [, indent, value] = new RegExp(`^(\\s*)${key}:\\s*(.*)$`).exec(
    lines[index]
  );

  if (!/^[|>]/.test(value)) return value.trim();

  const block = [];

  for (const line of lines.slice(index + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent.length) break;

    if (line.trim() !== '') block.push(line.trim());
  }

  return block.join('\n');
}

/** The `build-args` of each image build of a workflow, by Dockerfile. */
export function imageBuilds(workflow) {
  const steps = workflow
    .replaceAll('\r\n', '\n')
    .split(/\n(?=\s*- (?:name|uses|run|id):)/);
  const builds = [];

  for (const step of steps) {
    const lines = step.split('\n');
    const file = stepValue(lines, 'file');

    if (IMAGE_FILES.includes(file)) {
      builds.push({ file, args: stepValue(lines, 'build-args') ?? '' });
    }
  }

  return builds;
}

/** The workflow builds of both images with other or no fixed build args. */
export function workflowErrors(name, workflow) {
  const builds = imageBuilds(workflow);

  if (!IMAGE_FILES.every((file) => builds.some((b) => b.file === file))) {
    return [];
  }

  const errors = [];
  const [first] = builds;

  for (const build of builds) {
    if (build.args !== first.args) {
      errors.push(
        `${name}: the build of ${build.file} has other build-args than the build of ${first.file}:\n` +
          `  ${first.file}: ${JSON.stringify(first.args)}\n  ${build.file}: ${JSON.stringify(build.args)}`
      );
    }

    if (!/^BUILD_DATE=\S/m.test(build.args)) {
      errors.push(`${name}: the build of ${build.file} sets no BUILD_DATE`);
    }
  }

  return errors;
}

const IMAGE_DIRS = IMAGE_FILES.map((file) => `/${dirname(file)}`);

/** A group that takes every dependency of its entry by dependency name. */
const groupsAll = (group) =>
  group?.['group-by'] === 'dependency-name' &&
  !group['exclude-patterns']?.length &&
  (!group.patterns || group.patterns.includes('*'));

/** The docker entries of a Dependabot config that split the two Dockerfiles. */
export function dependabotErrors(name, config) {
  const updates = parseYaml(config)?.updates ?? [];
  const errors = [];

  for (const entry of updates.filter(
    (u) => u?.['package-ecosystem'] === 'docker'
  )) {
    const dirs = [entry.directory, ...(entry.directories ?? [])].filter(
      Boolean
    );

    if (!IMAGE_DIRS.some((dir) => dirs.includes(dir))) continue;

    const missing = IMAGE_DIRS.filter((dir) => !dirs.includes(dir));

    if (missing.length > 0) {
      errors.push(
        `${name}: a docker entry lists ${dirs.join(', ')} but not ${missing.join(', ')}; one entry must list ${IMAGE_DIRS.join(' and ')}`
      );
    } else if (!Object.values(entry.groups ?? {}).some(groupsAll)) {
      errors.push(
        `${name}: the docker entry of ${IMAGE_DIRS.join(' and ')} has no group with "group-by: dependency-name" that takes every image`
      );
    }
  }

  return errors;
}

function check() {
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');
  const errors = stageErrors(read(CLIENT.file), read(SERVER.file));
  const dependabot = '.github/dependabot.yml';

  errors.push(...dependabotErrors(dependabot, read(dependabot)));
  const dir = '.github/workflows';

  for (const name of readdirSync(join(ROOT, dir)).filter((file) =>
    /\.ya?ml$/.test(file)
  )) {
    errors.push(...workflowErrors(`${dir}/${name}`, read(`${dir}/${name}`)));
  }

  return errors;
}

const STAGE = `FROM node:24 AS builder
WORKDIR /app
# a comment
RUN npm ci && \\
    npm run build
`;

const BUILD = (file, args) => `      - name: Build
        uses: docker/build-push-action@v7
        with:
          file: ${file}
${args}`;

const DEPENDABOT = (body) =>
  `version: 2\nupdates:\n  - package-ecosystem: docker\n${body}    schedule:\n      interval: weekly\n`;

const GROUPED =
  '    directories:\n      - /server\n      - /client\n    groups:\n      base-images:\n        group-by: dependency-name\n';

function selfTest() {
  const cases = [
    [
      'equal stages',
      stageErrors(STAGE, STAGE.replace('builder', 'client-builder')),
      0
    ],
    [
      'a changed instruction',
      stageErrors(
        STAGE,
        STAGE.replace('builder', 'client-builder').replace('npm ci', 'npm i')
      ),
      1
    ],
    [
      'an added instruction',
      stageErrors(
        STAGE,
        `${STAGE.replace('builder', 'client-builder')}RUN x\n`
      ),
      1
    ],
    ['no server stage', stageErrors(STAGE, STAGE), 1],
    [
      'equal block args',
      workflowErrors(
        'w',
        BUILD(
          'server/Dockerfile',
          '          build-args: |\n            COMMIT_HASH=1\n            BUILD_DATE=2\n'
        ) +
          BUILD(
            'client/Dockerfile',
            '          build-args: |\n            COMMIT_HASH=1\n            BUILD_DATE=2\n'
          )
      ),
      0
    ],
    [
      'no args on the server build',
      workflowErrors(
        'w',
        BUILD('server/Dockerfile', '          no-cache: true\n') +
          BUILD(
            'client/Dockerfile',
            '          build-args: |\n            BUILD_DATE=2\n'
          )
      ),
      2
    ],
    [
      'no BUILD_DATE on both builds',
      workflowErrors(
        'w',
        BUILD('server/Dockerfile', '          build-args: COMMIT_HASH=1\n') +
          BUILD('client/Dockerfile', '          build-args: COMMIT_HASH=1\n')
      ),
      2
    ],
    ['one image only', workflowErrors('w', BUILD('server/Dockerfile', '')), 0],
    [
      'one grouped docker entry for both directories',
      dependabotErrors('d', DEPENDABOT(GROUPED)),
      0
    ],
    [
      'one docker entry for each directory',
      dependabotErrors(
        'd',
        DEPENDABOT('    directory: /server\n') +
          DEPENDABOT('    directory: /client\n').replace(
            'version: 2\nupdates:\n',
            ''
          )
      ),
      2
    ],
    [
      'both directories with no group',
      dependabotErrors(
        'd',
        DEPENDABOT('    directories:\n      - /server\n      - /client\n')
      ),
      1
    ],
    [
      'a docker entry of another directory',
      dependabotErrors('d', DEPENDABOT('    directory: /mock-server\n')),
      0
    ],
    [
      'split entries in the flow form, a comment and another key order',
      dependabotErrors(
        'd',
        'updates:\n  - directories: ["/server"]\n    package-ecosystem: docker # images\n' +
          '  - { package-ecosystem: "docker", directory: "/client" }\n'
      ),
      2
    ],
    [
      'a group that takes only nginx',
      dependabotErrors(
        'd',
        DEPENDABOT(`${GROUPED}        patterns: ["nginx"]\n`)
      ),
      1
    ],
    [
      'a group that excludes node',
      dependabotErrors(
        'd',
        DEPENDABOT(`${GROUPED}        exclude-patterns: ["node"]\n`)
      ),
      1
    ]
  ];
  const failed = cases.filter(([, errors, count]) => errors.length !== count);

  for (const [name, errors, count] of failed) {
    console.error(
      `self-test: "${name}" gave ${errors.length} errors, expected ${count}:\n${errors.join('\n')}`
    );
  }

  if (failed.length > 0) process.exit(1);

  console.log(`check-client-build-stage: self-test OK (${cases.length} cases)`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const errors = check();

  for (const error of errors) console.error(error);

  if (errors.length > 0) process.exit(1);

  console.log(
    'check-client-build-stage: OK - the two client builds give the same files'
  );
}
