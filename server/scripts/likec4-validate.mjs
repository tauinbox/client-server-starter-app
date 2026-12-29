/**
 * `npm run graph:validate`: validates the LikeC4 model of `architecture/likec4/`.
 * It fails when `likec4 validate` exits with an error and also when it logs a
 * warning (`WRN` with no colors): a view rule that LikeC4 does not support only prints a WARN, has
 * no effect, and keeps the exit code at 0, even with `--max-warnings 0`.
 *
 * `--self-test` validates the output of the writer for a fixture model, and
 * two mutations of it that must fail: a relation to a missing element and a
 * tag style rule in a deployment view.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { likeC4FixtureModel, systemLikeC4 } from './system-likec4.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL_DIR = join(ROOT, 'architecture/likec4');
const require = createRequire(import.meta.url);
const CLI = join(
  dirname(require.resolve('likec4/package.json')),
  'bin/likec4.mjs'
);

/** The failures of `likec4 validate` on `dir`; empty when it is clean. */
function validate(dir) {
  const run = spawnSync(
    process.execPath,
    [CLI, 'validate', '--max-warnings', '0', dir],
    {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
    }
  );
  const output = `${run.stdout}${run.stderr}`;
  const failures = output
    .split('\n')
    .filter((line) => /^\S+\s+(WRN|WARN|ERR|ERROR)\b/.test(line))
    .map((line) => line.trim());

  if (run.status !== 0 && failures.length === 0) {
    failures.push(`likec4 validate exited with ${run.status}:\n${output}`);
  }

  return failures;
}

function validateText(text) {
  const dir = mkdtempSync(join(tmpdir(), 'likec4-'));

  try {
    writeFileSync(join(dir, 'system.c4'), text);

    return validate(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function selfTest() {
  const clean = systemLikeC4(likeC4FixtureModel());
  const cases = [
    { name: 'the fixture model', text: clean, fails: false },
    {
      name: 'a relation to a missing element',
      text: clean.replace(
        /^ {2}app\.server -> pay$/m,
        '  app.server -> missing'
      ),
      fails: true
    },
    {
      name: 'a tag style rule in a deployment view',
      text: clean
        .replace('specification {', 'specification {\n  tag capability')
        .replace(
          /^ {2}deployment view regions \{\n(?: {4}(?:title|description) .*\n)+/m,
          (head) =>
            `${head}    style element.tag = #capability { color muted }\n`
        ),
      fails: true
    }
  ];
  const wrong = cases.filter(({ name, text, fails }) => {
    if (text === clean && fails) {
      console.error(`graph:validate: the mutation "${name}" changed nothing.`);

      return true;
    }

    const failures = validateText(text);

    if (failures.length > 0 !== fails) {
      console.error(
        `graph:validate: ${name}: ${failures.join('; ') || 'no failure'}`
      );

      return true;
    }

    return false;
  });

  if (wrong.length > 0) process.exit(1);

  console.log(`graph:validate: self-test passed (${cases.length} cases).`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const failures = validate(MODEL_DIR);

  if (failures.length > 0) {
    console.error(
      `graph:validate: architecture/likec4 is not clean. Fix scripts/system-likec4.mjs and run \`npm run graph\`:\n  ${failures.join('\n  ')}`
    );
    process.exit(1);
  }

  console.log('graph:validate: architecture/likec4 is valid, with no warning.');
}
