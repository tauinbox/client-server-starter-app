/**
 * Unused production dependency check. Zero dependencies: it reads the
 * package.json and package-lock.json of each workspace and the files that git
 * tracks in the workspace and in `shared/src`.
 *
 * Each entry of `dependencies` in a workspace must have one of these uses:
 *   1. a tracked file imports it (`from`, `import`, `require`, a SCSS `@use`,
 *      `@forward` or `@import`), or a tracked JSON config names it
 *      (`angular.json`, a tsconfig);
 *   2. an npm script of the workspace names it;
 *   3. another locked package lists it as a peer that is not optional;
 *   4. an entry in `KEPT` gives the reason.
 * A package with no use is supply-chain surface and audit noise.
 *
 * `--self-test` runs the detector against synthetic workspaces and fails if
 * it stays silent.
 *
 * Exit code 1 if a dependency has no use, or if a `KEPT` entry is not needed.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACES = ['client', 'server', 'mock-server'];
const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]s|scss|css|html)$/;
const SKIPPED_JSON = /(?:^|\/)package(?:-lock)?\.json$/;

/** Dependencies with a use that the checks above cannot see, and the reason. */
const KEPT = {};

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|@use\s+|@forward\s+|@import\s+|\burl\(\s*)['"]([^'"]+)['"]/g;
const JSON_STRING = /"((?:[^"\\]|\\.)*)"/g;

function packageOf(specifier) {
  const bare = specifier.replace(/^~/, '');

  if (bare.startsWith('.') || bare.startsWith('/') || bare.includes(':')) {
    return undefined;
  }

  const parts = bare.split('/');

  return bare.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function importedPackages(files) {
  const found = new Set();

  for (const { path, text } of files) {
    const pattern = path.endsWith('.json') ? JSON_STRING : SPECIFIER;

    for (const [, specifier] of text.matchAll(pattern)) {
      const name = packageOf(specifier);

      if (name) found.add(name);
    }
  }

  return found;
}

function namedInScripts(dep, scripts) {
  const escaped = dep.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);
  const word = new RegExp(`(?:^|[\\s"'=])${escaped}(?:$|[\\s"'/])`);

  return Object.values(scripts).some((script) => word.test(script));
}

function requiredPeers(lock) {
  const peers = new Set();

  for (const entry of Object.values(lock.packages ?? {})) {
    for (const peer of Object.keys(entry.peerDependencies ?? {})) {
      if (!entry.peerDependenciesMeta?.[peer]?.optional) peers.add(peer);
    }
  }

  return peers;
}

/**
 * Returns the dependencies with no use and the `KEPT` entries that are not
 * needed, for one workspace.
 */
export function findUnused({ pkg, lock, files, kept = {} }) {
  const imported = importedPackages(files);
  const peers = requiredPeers(lock);
  const scripts = pkg.scripts ?? {};
  const unused = [];
  const staleKept = [];

  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    const used =
      imported.has(dep) || namedInScripts(dep, scripts) || peers.has(dep);

    if (used && dep in kept) staleKept.push(dep);

    if (!used && !(dep in kept)) unused.push(dep);
  }

  for (const dep of Object.keys(kept)) {
    if (!(dep in (pkg.dependencies ?? {}))) staleKept.push(dep);
  }

  return { unused, staleKept };
}

function trackedFiles(workspace) {
  const output = execFileSync(
    'git',
    ['ls-files', '-z', '--', workspace, 'shared/src'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );

  return output
    .split('\0')
    .filter(
      (path) =>
        SOURCE_EXTENSIONS.test(path) ||
        (path.endsWith('.json') && !SKIPPED_JSON.test(path))
    )
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), 'utf8') }));
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function check() {
  let failed = false;

  for (const workspace of WORKSPACES) {
    const dir = join(ROOT, workspace);
    const { unused, staleKept } = findUnused({
      pkg: readJson(join(dir, 'package.json')),
      lock: readJson(join(dir, 'package-lock.json')),
      files: trackedFiles(workspace),
      kept: KEPT[workspace]
    });

    for (const dep of unused) {
      failed = true;
      console.error(
        `ERROR: ${workspace}: the dependency ${dep} has no use. ` +
          `Run npm uninstall ${dep} in ${workspace}/, or add it to KEPT in ` +
          'scripts/check-unused-deps.mjs with the reason.'
      );
    }

    for (const dep of staleKept) {
      failed = true;
      console.error(
        `ERROR: ${workspace}: the KEPT entry ${dep} is not needed (the ` +
          'dependency has a use, or the workspace does not declare it). ' +
          'Remove it from KEPT in scripts/check-unused-deps.mjs.'
      );
    }
  }

  if (failed) process.exit(1);

  console.log('check-unused-deps: OK');
}

function fixture({ deps, files = [], scripts = {}, lock = {}, kept }) {
  return {
    pkg: {
      dependencies: Object.fromEntries(deps.map((d) => [d, '^1.0.0'])),
      scripts
    },
    lock: { packages: lock },
    files,
    kept
  };
}

function selfTest() {
  const cases = [
    {
      label: 'a dependency that no file imports',
      input: fixture({
        deps: ['a', 'b'],
        files: [{ path: 'src/x.ts', text: "import { y } from 'a';" }]
      }),
      expected: { unused: ['b'], staleKept: [] }
    },
    {
      label: 'an optional peer is not a use',
      input: fixture({
        deps: ['@scope/http'],
        lock: {
          'node_modules/health': {
            peerDependencies: { '@scope/http': '*' },
            peerDependenciesMeta: { '@scope/http': { optional: true } }
          }
        }
      }),
      expected: { unused: ['@scope/http'], staleKept: [] }
    },
    {
      label: 'imports, deep paths, SCSS, JSON configs, scripts and peers',
      input: fixture({
        deps: ['a', '@s/b', 'c', 'd', 'e', 'f', 'g', '@s/font'],
        files: [
          { path: 'src/x.ts', text: "const z = await import('a/deep');" },
          { path: 'src/y.ts', text: "export * from '@s/b/sub';" },
          { path: 'src/s.scss', text: "@use '~c/theme' as c;" },
          { path: 'src/f.scss', text: "src: url('@s/font/files/x.woff2');" },
          {
            path: 'angular.json',
            text: String.raw`{ "path": "a\"b", "polyfills": ["d"] }`
          },
          { path: 'src/r.cjs', text: "const f = require('f');" }
        ],
        scripts: { start: 'e --watch' },
        lock: { 'node_modules/h': { peerDependencies: { g: '*' } } }
      }),
      expected: { unused: [], staleKept: [] }
    },
    {
      label: 'a KEPT entry that has a use or no dependency',
      input: fixture({
        deps: ['a'],
        files: [{ path: 'src/x.ts', text: "import 'a';" }],
        kept: { a: 'reason', gone: 'reason' }
      }),
      expected: { unused: [], staleKept: ['a', 'gone'] }
    },
    {
      label: 'a relative path and a node: builtin are not packages',
      input: fixture({
        deps: ['fs'],
        files: [
          {
            path: 'src/x.ts',
            text: "import { a } from './fs'; import 'node:fs';"
          }
        ]
      }),
      expected: { unused: ['fs'], staleKept: [] }
    }
  ];
  const failed = cases.filter(({ input, expected }) => {
    const found = findUnused(input);

    return JSON.stringify(found) !== JSON.stringify(expected);
  });

  if (failed.length > 0) {
    console.error(
      'ERROR: check-unused-deps self-test failed for:\n' +
        failed.map(({ label }) => `  - ${label}`).join('\n')
    );
    process.exit(1);
  }

  console.log('check-unused-deps: self-test OK');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  check();
}
