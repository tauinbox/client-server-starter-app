/**
 * Refuses a check script that names a YAML file and does not load the `yaml`
 * parser. A read of YAML structure with regexes or line splits does not see
 * the flow form (`with: { file: x }`), a quoted value, a comment after a key
 * or a `|-` block scalar, so the check passes a file that it must refuse.
 *
 * The scripts are the code files under `scripts/` and `server/scripts/`. A
 * script names a YAML file when its code, with no comment, holds `.yml`,
 * `.yaml`, `.github/workflows` or `dependabot`, or names a constant that a
 * script exports with such a path as its value. It loads the parser when it
 * imports `yaml` or requires it (`createRequire(...)('yaml')`). A script that
 * reads YAML as text only (a search for a command, a write of a generated
 * file) goes into `KEPT` with its reason, and an entry that no script needs
 * fails too. This file holds the patterns as planted text, so it is skipped.
 *
 * `--self-test` runs the check on planted scripts and fails if it gives a
 * wrong answer. Exit code 1 if a script reads YAML without the parser.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['scripts', 'server/scripts'];
const CODE = /\.(?:[cm]?js|ts)$/;

export const KEPT = {
  'scripts/accepted-risks.mjs':
    'it writes .trivyignore.yaml from the registry and reads no YAML',
  'scripts/check-accepted-risks.mjs':
    'it compares the whole text of the generated .trivyignore.yaml with the expected text, no structure read',
  'scripts/check-server-roll.mjs':
    'it searches each line of the .github files for a refused command, a text search',
  'scripts/regenerate-staged.mjs':
    'it matches the names of staged files and reads no YAML'
};
const SELF = 'scripts/check-yaml-reads.mjs';

const NAMES_YAML = /\.ya?ml\b|\.github\/workflows|dependabot/;
const LOADS_PARSER = /\(\s*['"]yaml['"]\s*\)|\bfrom\s+['"]yaml['"]/;
const YAML_CONSTANT =
  /\bexport\s+const\s+(\w+)\s*=\s*['"`][^'"`]*(?:\.ya?ml|\.github\/workflows|dependabot)[^'"`]*['"`]/g;

// A comment starts a line or follows a space or a separator, so the `/*` of a
// glob string (`'deploy/*.yml'`) or the `//` of a URL does not open one.
const COMMENT_LEAD = String.raw`(^|[\s;,(){}[\]])`;
const BLOCK_COMMENT = new RegExp(
  String.raw`${COMMENT_LEAD}\/\*[\s\S]*?\*\/`,
  'gm'
);
const LINE_COMMENT = new RegExp(String.raw`${COMMENT_LEAD}\/\/.*$`, 'gm');

/** The code of a script with no block comment and no line comment. */
export function withoutComments(text) {
  return text.replaceAll(BLOCK_COMMENT, '$1').replaceAll(LINE_COMMENT, '$1');
}

/** The problems of the scripts, each a message. */
export function yamlReadErrors(scripts, kept) {
  const code = scripts.map(({ name, text }) => ({
    name,
    text: withoutComments(text)
  }));
  // A script that names a YAML path only through a constant that another
  // script exports (`TRIVYIGNORE_FILE`) reads that file too.
  const constants = code.flatMap(({ text }) =>
    [...text.matchAll(YAML_CONSTANT)].map(([, constant]) => constant)
  );
  const readers = code.filter(
    ({ text }) =>
      NAMES_YAML.test(text) ||
      constants.some((constant) =>
        new RegExp(String.raw`\b${constant}\b`).test(text)
      )
  );
  const errors = readers
    .filter(({ name, text }) => !LOADS_PARSER.test(text) && !(name in kept))
    .map(
      ({ name }) =>
        `${name} names a YAML file and does not load the yaml parser: read the structure with parse() of the yaml package of server/, or add the file to KEPT with its reason`
    );

  for (const name of Object.keys(kept)) {
    const reader = readers.find((script) => script.name === name);

    if (!reader) errors.push(`KEPT names ${name}, which names no YAML file`);
    else if (LOADS_PARSER.test(reader.text))
      errors.push(`KEPT names ${name}, which loads the yaml parser`);
  }

  return errors;
}

function repoScripts() {
  return DIRS.flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true })
      .filter((file) => CODE.test(file))
      .map((file) => `${dir}/${file.replaceAll('\\', '/')}`)
      .filter((name) => name !== SELF)
      .map((name) => ({ name, text: readFileSync(join(ROOT, name), 'utf8') }))
  );
}

function selfTest() {
  const script = (name, text) => ({ name, text });
  const lineRead =
    "const lines = readFileSync('.github/workflows/ci.yml', 'utf8').split('\\n');";
  const cases = [
    {
      name: 'a line-based read of a workflow fails',
      scripts: [script('a.mjs', lineRead)],
      kept: {},
      expect: ['a.mjs']
    },
    {
      name: 'a read through createRequire passes',
      scripts: [
        script(
          'a.mjs',
          `const { parse } = createRequire(PKG)('yaml');\n${lineRead}`
        )
      ],
      kept: {},
      expect: []
    },
    {
      name: 'an import of the parser passes',
      scripts: [
        script(
          'a.ts',
          "import { parse } from 'yaml';\nconst F = 'docker-compose.yml';"
        )
      ],
      kept: {},
      expect: []
    },
    {
      name: 'a glob string does not open a comment that hides a line read',
      scripts: [
        script(
          'a.mjs',
          "const files = globSync('deploy/*.yml');\nconst lines = readFileSync(files[0], 'utf8').split('\\n');\n/** The end. */\nexport const x = 1;\n"
        )
      ],
      kept: {},
      expect: ['a.mjs']
    },
    {
      name: 'a YAML path through an exported constant of another script fails',
      scripts: [
        script('paths.mjs', "export const RULES_FILE = 'rules.yaml';"),
        script(
          'a.mjs',
          "import { RULES_FILE } from './paths.mjs';\nconst lines = readFileSync(RULES_FILE, 'utf8').split('\\n');"
        )
      ],
      kept: { 'paths.mjs': 'it only names the path' },
      expect: ['a.mjs']
    },
    {
      name: 'a parser load in a comment only fails',
      scripts: [
        script('a.mjs', `// import { parse } from 'yaml';\n${lineRead}`)
      ],
      kept: {},
      expect: ['a.mjs']
    },
    {
      name: 'a Dependabot path without the parser fails',
      scripts: [script('a.mjs', "const F = '.github/dependabot.yml';")],
      kept: {},
      expect: ['a.mjs']
    },
    {
      name: 'a name in a comment only passes',
      scripts: [
        script(
          'a.mjs',
          "/** Run by .github/workflows/x.yml. */\nconst url = 'https://x.y'; // deploy.yml\n"
        )
      ],
      kept: {},
      expect: []
    },
    {
      name: 'a kept text search passes',
      scripts: [script('a.mjs', lineRead)],
      kept: { 'a.mjs': 'a text search' },
      expect: []
    },
    {
      name: 'a kept entry that names no YAML file fails',
      scripts: [script('a.mjs', 'const x = 1;')],
      kept: { 'a.mjs': 'a text search', 'gone.mjs': 'deleted' },
      expect: ['KEPT names a.mjs', 'KEPT names gone.mjs']
    },
    {
      name: 'a kept entry that loads the parser fails',
      scripts: [script('a.mjs', `import { parse } from 'yaml';\n${lineRead}`)],
      kept: { 'a.mjs': 'a text search' },
      expect: ['KEPT names a.mjs']
    }
  ];
  const failures = [];

  for (const { name, scripts, kept, expect } of cases) {
    const errors = yamlReadErrors(scripts, kept);
    const matched =
      errors.length === expect.length &&
      expect.every((start, i) => errors[i].startsWith(start));

    if (!matched)
      failures.push(
        `${name}: expected [${expect.join(', ')}], got [${errors.join(', ')}]`
      );
  }

  if (failures.length > 0) {
    console.error(
      `ERROR: check-yaml-reads self-test failed:\n  ${failures.join('\n  ')}`
    );
    process.exit(1);
  }

  console.log(`check-yaml-reads: self-test OK (${cases.length} cases).`);
}

function main() {
  const scripts = repoScripts();
  const errors = yamlReadErrors(scripts, KEPT);

  if (errors.length > 0) {
    console.error(`ERROR: ${errors.join('\nERROR: ')}`);
    process.exit(1);
  }

  console.log(
    `check-yaml-reads: ${scripts.length} scripts, each one that names a YAML file loads the yaml parser or is in KEPT.`
  );
}

if (process.argv.includes('--self-test')) selfTest();
else main();
