/**
 * Lint check: a component stylesheet does not size an Angular Material
 * component.
 *
 * A Material component takes its size from its tokens and its density. A
 * component rule that sets `height`, `min-height`, `font-size`, `line-height`
 * or `padding` on its host bends the design, and a rule that the inner
 * elements of the component override has no effect at all: in 2026-12 a
 * `mat-chip { min-height }` rule changed nothing, and a `font-size` on a chip
 * host never reached the label.
 *
 * A rule is refused when the last compound of its selector names a `mat-*`
 * element, or a class that the template of the same component puts on a
 * `mat-*` element. Layout (margin, position, flex, grid) and colour stay
 * allowed. A size that the design needs goes through a `--mat-*` token.
 *
 * Usage: node check-material-overrides.mjs [--self-test]
 * Exit code 1 if violations found.
 */

import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import scss from 'postcss-scss';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(__dirname, '..', 'src');

const SIZE_PROPS = new Set([
  'height',
  'min-height',
  'max-height',
  'font-size',
  'line-height',
  'padding',
  'padding-top',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-block',
  'padding-inline',
  'border-radius'
]);

// Material 22 reads `--mat-*` tokens only; an `--mdc-*` property sets nothing.
const DEAD_TOKEN = /^--mdc-/;

const MATERIAL_TAG = /<(mat-[a-z-]+)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;

/** The classes that the template puts on `mat-*` elements. */
export function materialClasses(template) {
  const classes = new Set();

  for (const [, tag, attributes] of template.matchAll(MATERIAL_TAG)) {
    if (EXEMPT_TAGS.has(tag)) continue;

    for (const [, list] of attributes.matchAll(/\bclass="([^"]*)"/g)) {
      for (const name of list.split(/\s+/).filter(Boolean)) classes.add(name);
    }

    for (const [, name] of attributes.matchAll(/\[class\.([\w-]+)\]/g)) {
      classes.add(name);
    }
  }

  return classes;
}

function fullSelectors(rule) {
  const own = rule.selectors;
  const parent = rule.parent;

  if (!parent || parent.type !== 'rule') return own;

  return fullSelectors(parent).flatMap((outer) =>
    own.map((inner) =>
      inner.includes('&') ? inner.replaceAll('&', outer) : `${outer} ${inner}`
    )
  );
}

function lastCompound(selector) {
  const parts = selector.trim().split(/\s*[\s>+~]\s*/);

  return parts.at(-1) ?? '';
}

// The glyph box of an icon is sized in the component (UI rules): an icon has
// no size token.
const EXEMPT_TAGS = new Set(['mat-icon']);

function targetsMaterial(selector, classes) {
  const compound = lastCompound(selector).replaceAll(
    /::?[\w-]+(\([^)]*\))?/g,
    ''
  );
  const tag = /^(mat-[a-z-]+)/.exec(compound)?.[1];

  if (tag) return !EXEMPT_TAGS.has(tag);

  return [...compound.matchAll(/\.([\w-]+)/g)].some(([, name]) =>
    classes.has(name)
  );
}

/** The classes that the template puts on `<span>` elements. */
export function spanClasses(template) {
  const classes = new Set();

  for (const [, attributes, inner] of template.matchAll(
    /<span\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/span>/g
  )) {
    // A tile that holds only an icon is the glyph box of the icon.
    if (/^\s*<mat-icon\b[^>]*>[^<]*<\/mat-icon>\s*$/.test(inner)) continue;

    for (const [, list] of attributes.matchAll(/\bclass="([^"]*)"/g)) {
      for (const name of list.split(/\s+/).filter(Boolean)) classes.add(name);
    }
  }

  return classes;
}

const PILL_BACKGROUND = new Set(['background', 'background-color']);

/** Each violation is `{ line, selector, prop }`. */
export function checkStylesheet(source, classes, spans = new Set()) {
  const violations = [];
  const root = postcss().process(source, { syntax: scss }).root;

  // A pill drawn by hand: a span with a shape and a fill is a mat-chip.
  root.walkRules((rule) => {
    const decls = (rule.nodes ?? []).filter((n) => n.type === 'decl');
    const radius = decls.find((d) => d.prop === 'border-radius');

    if (!radius || !decls.some((d) => PILL_BACKGROUND.has(d.prop))) return;

    const pill = fullSelectors(rule).find((s) =>
      [...lastCompound(s).matchAll(/\.([\w-]+)/g)].some(([, name]) =>
        spans.has(name)
      )
    );

    if (pill) {
      violations.push({
        line: radius.source?.start?.line ?? 0,
        selector: pill,
        prop: 'pill'
      });
    }
  });

  root.walkDecls(DEAD_TOKEN, (decl) => {
    violations.push({
      line: decl.source?.start?.line ?? 0,
      selector: decl.parent?.selector ?? '',
      prop: decl.prop
    });
  });

  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'mixin') return;

    const selectors = fullSelectors(rule).filter((s) =>
      targetsMaterial(s, classes)
    );

    if (selectors.length === 0) return;

    for (const node of rule.nodes ?? []) {
      if (node.type === 'decl' && SIZE_PROPS.has(node.prop)) {
        violations.push({
          line: node.source?.start?.line ?? 0,
          selector: selectors[0],
          prop: node.prop
        });
      }
    }
  });

  return violations;
}

const SELF_TEST_CASES = [
  {
    name: 'a mat-chip element rule that sets a size fails',
    template: '<mat-chip>Active</mat-chip>',
    scss: ':host { mat-chip { min-height: 1.5rem; } }',
    props: ['min-height']
  },
  {
    name: 'a class on a mat-chip that sets a size fails',
    template: '<mat-chip class="condition-chip">1</mat-chip>',
    scss: '.row { .condition-chip { height: 1.25rem; font-size: 0.7rem; } }',
    props: ['height', 'font-size']
  },
  {
    name: 'a token and a layout property pass',
    template: '<mat-chip class="badge" highlighted>This device</mat-chip>',
    scss: '.badge { --mat-chip-container-height: 1.5rem; margin-inline-start: 0.5rem; }',
    props: []
  },
  {
    name: 'a class on a plain element passes',
    template: '<span class="status">x</span><mat-chip>y</mat-chip>',
    scss: '.status { padding: 0.25rem; }',
    props: []
  },
  {
    name: 'a descendant of a Material class is not the Material element',
    template: '<mat-card class="plan-card"><p class="note">x</p></mat-card>',
    scss: '.plan-card .note { font-size: 1rem; }',
    props: []
  },
  {
    name: 'a span drawn as a pill fails',
    template: '<span class="status-chip">Active</span>',
    scss: '.status-chip { padding: 0.1rem; background: red; border-radius: 1rem; }',
    props: ['pill']
  },
  {
    name: 'a tile that holds only an icon passes',
    template: '<span class="tile"><mat-icon>toll</mat-icon></span>',
    scss: '.tile { background: red; border-radius: 1rem; }',
    props: []
  },
  {
    name: 'a span with a fill and no shape passes',
    template: '<span class="ip">1.2.3.4</span>',
    scss: '.ip { background: red; }',
    props: []
  },
  {
    name: 'an mdc token fails anywhere',
    template: '',
    scss: '.remove-btn { --mdc-icon-button-state-layer-size: 1.75rem; }',
    props: ['--mdc-icon-button-state-layer-size']
  },
  {
    name: 'a radius on a mat-card fails',
    template: '<mat-card class="plan-card"></mat-card>',
    scss: '.plan-card { border-radius: 1rem; }',
    props: ['border-radius']
  },
  {
    name: 'the glyph box of an icon passes',
    template: '<mat-icon class="big">info</mat-icon>',
    scss: '.big { height: 3rem; font-size: 3rem; } .card mat-icon { height: 1rem; }',
    props: []
  },
  {
    name: 'a bound class on a Material element counts',
    template: '<mat-expansion-panel [class.open]="x()"></mat-expansion-panel>',
    scss: '.open { padding: 0; }',
    props: ['padding']
  }
];

function selfTest() {
  let failed = 0;

  for (const { name, template, scss: source, props } of SELF_TEST_CASES) {
    const got = checkStylesheet(
      source,
      materialClasses(template),
      spanClasses(template)
    )
      .map((v) => v.prop)
      .toSorted();
    const want = props.toSorted();

    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failed++;
      console.error(
        `self-test FAIL: ${name}\n  want ${JSON.stringify(want)}\n  got  ${JSON.stringify(got)}`
      );
    }
  }

  if (failed > 0) process.exit(1);

  console.log(
    `check-material-overrides self-test: ${SELF_TEST_CASES.length} cases OK`
  );
}

if (process.argv.includes('--self-test')) {
  selfTest();
  process.exit(0);
}

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', 'app/*.scss'],
  { cwd: srcDir, encoding: 'utf-8' }
)
  .split('\n')
  .filter(Boolean)
  .map((f) => resolve(srcDir, f));

const violations = [];

for (const file of files) {
  const templateFile = file.replace(/\.scss$/, '.html');
  const template = existsSync(templateFile)
    ? readFileSync(templateFile, 'utf-8')
    : '';
  const found = checkStylesheet(
    readFileSync(file, 'utf-8'),
    materialClasses(template),
    spanClasses(template)
  );

  for (const { line, selector, prop } of found) {
    violations.push(
      `  ${relative(srcDir, file)}:${line}  ${selector} { ${prop} }`
    );
  }
}

if (violations.length > 0) {
  console.error(
    'ERROR: a component stylesheet sizes an Angular Material component.\n' +
      'Delete the rule and keep the Material size, or set a --mat-* token.\n'
  );
  console.error('Violations:');

  for (const v of violations) console.error(v);

  process.exit(1);
}

console.log('check-material-overrides: OK - no violations found.');
