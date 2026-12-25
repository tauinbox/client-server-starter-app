/**
 * Build check: the browser bundle holds no CommonJS module.
 *
 * Reads the esbuild metafile that the production build writes
 * (`statsJson` in angular.json) and fails on each input that esbuild read as
 * CommonJS. A CommonJS module stops the optimizer (tree shaking, scope
 * hoisting) for its code. Choose an ESM package instead; the reasons are in
 * docs/client/build-size.md.
 *
 * Runs as `postbuild` and `postbuild:e2e`. The argument is the output folder of
 * the build, `dist/client` by default. `--self-test` runs the cases.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [folder = 'dist/client'] = process.argv
  .slice(2)
  .filter((arg) => !arg.startsWith('--'));
const STATS = resolve(CLIENT, folder, 'browser-stats.json');

/**
 * Returns the problems of a build: a missing metafile, or each input that
 * esbuild read as CommonJS. `meta` is null when the metafile is absent.
 */
function problemsOf(meta) {
  if (meta === null) {
    return [
      `no metafile at ${STATS}: the production build must write it (statsJson, outputPath)`
    ];
  }
  return Object.entries(meta.inputs ?? {})
    .filter(([, input]) => input.format === 'cjs')
    .map(([path]) => `CommonJS module: ${path}`);
}

if (process.argv.includes('--self-test')) {
  const cases = [
    [{ inputs: { 'a.ts': { format: 'esm' }, 'b.css': {} } }, 0],
    [{ inputs: { 'node_modules/x/index.js': { format: 'cjs' } } }, 1],
    [
      {
        inputs: {
          'node_modules/x/index.js': { format: 'cjs' },
          'node_modules/y/y.js': { format: 'cjs' },
          'src/main.ts': { format: 'esm' }
        }
      },
      2
    ],
    [{}, 0],
    [null, 1]
  ];
  let failed = 0;
  for (const [meta, expected] of cases) {
    const got = problemsOf(meta).length;
    if (got !== expected) {
      failed++;
      console.error(`FAIL ${JSON.stringify(meta)}: ${got} != ${expected}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`check-esm-bundle --self-test: OK (${cases.length} cases)`);
  process.exit(0);
}

const angularJson = JSON.parse(
  readFileSync(resolve(CLIENT, 'angular.json'), 'utf-8')
);
const production =
  angularJson.projects.client.architect.build.configurations.production;

if (production.statsJson !== true) {
  console.error(
    'ERROR: the production configuration of angular.json must set "statsJson": true.'
  );
  process.exit(1);
}

// `build` and `build:e2e` are always the production build (`watch` is another
// script), so a missing metafile is a lost check, not a development build.
const problems = problemsOf(
  existsSync(STATS) ? JSON.parse(readFileSync(STATS, 'utf-8')) : null
);

if (problems.length > 0) {
  console.error(
    'ERROR: the browser bundle check failed. Use ESM packages only:\n'
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log('check-esm-bundle: OK - no CommonJS module in the browser bundle.');
