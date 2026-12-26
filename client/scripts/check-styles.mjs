/**
 * Lint check of the global styles in src/styles:
 *
 * 1. Each class that a global partial defines is used in src/app or
 *    src/index.html. A global class with no use is dead weight in the
 *    bundle of every page.
 * 2. Each such class starts with `app-`, unless it is a class of a third
 *    party (`mat-`, `mdc-`, `cdk-`, `material-icons`) or is in
 *    UNPREFIXED with a reason. One prefix makes a global class easy to tell
 *    from a component class.
 * 3. No SCSS file loads a partial of src/styles through a relative path:
 *    `@use 'abstracts/variables'` resolves through includePaths of
 *    angular.json, and a relative path breaks when the file moves.
 * 4. No component rule paints the ground of a card with no line of its own:
 *    a `<mat-card>` brings the ground, the line and the corners together.
 *
 * A class built by a parent selector (`&__name`, `&-name`) or by
 * interpolation (`#{$x}`) cannot be searched for, so it is refused.
 * The body of a @mixin is skipped: it is emitted in component styles.
 *
 * Exit code 1 if violations found. `--self-test` runs the cases below.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const THIRD_PARTY = /^(mat-|mdc-|cdk-|material-icons$)/;

// Unprefixed global classes that stay, with the reason.
const UNPREFIXED = new Map([
  ['spacer', 'the flex filler of Material toolbars and card headers'],
  ['skip-link', 'the skip link of index.html, named by its role'],
  ['form-error', 'the inline error of a dialog that saves by itself'],
  ['create-fab', 'a class of the create-button component that a card reads']
]);

const INTERPOLATION = '\u0000interpolation\u0000';

// stylelint `media-feature-range-notation` skips a query that holds a SCSS
// variable, so the old notation is refused here.
const MIN_MAX_WIDTH_QUERY = /@media[^{]*\((?:min|max)-width\s*:[^{]*/g;

// Read from the disk, so a renamed folder of src/styles stays covered.
const STYLE_DIRS = readdirSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles'),
  { withFileTypes: true }
)
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);

const RELATIVE_STYLES_USE = new RegExp(
  String.raw`@(?:use|forward)\s+'((?:\.\.?\/)+(?:[\w-]+\/)*(?:${STYLE_DIRS.join('|')})\/[^']*)'`,
  'g'
);

// A package (`@fontsource/...`) may be loaded only for the CSS it emits.
const USE_WITH_NAMESPACE = /@use\s+'([^'@][^']*)'\s+as\s+([\w-]+)\s*;/g;

// A rule and its own declarations, when they paint the ground of a card.
const CARD_GROUND_RULE =
  /([^{};]+)\{([^{}]*background(?:-color)?\s*:\s*var\(--app-card-background\)\s*[;}][^{}]*)/g;

function stripComments(css) {
  return css.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/[^\n]*/g, '');
}

function stripMixins(css) {
  let out = '';
  let i = 0;

  while (i < css.length) {
    const at = css.indexOf('@mixin', i);

    if (at === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, at);
    let j = css.indexOf('{', at);
    let depth = 1;

    j++;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    i = j;
  }

  return out;
}

function selectorsOf(css) {
  const body = stripMixins(stripComments(css)).replaceAll(
    /#\{[^}]*\}/g,
    INTERPOLATION
  );
  const selectors = [];

  for (const match of body.matchAll(/([^{};]+)\{/g)) {
    const text = match[1].trim();

    if (text.startsWith('@')) continue;
    // A declaration value that holds a block, for example a map, has a colon
    // before the brace; a selector with a pseudo-class keeps its colon after
    // a selector character, so only `name: {` is skipped.
    if (/^[\w-]+\s*:\s*$/.test(text)) continue;
    selectors.push(text);
  }

  return selectors;
}

export function definedClasses(css) {
  const classes = new Set();
  const unsupported = [];

  for (const selector of selectorsOf(css)) {
    if (
      /&[-_]/.test(selector) ||
      /\.[\w-]*\u0000interpolation\u0000/.test(selector)
    ) {
      unsupported.push(selector.replaceAll(INTERPOLATION, '#{...}'));
      continue;
    }
    // Drop the arguments of :has(), :not() and :where() that only read a
    // class, so a class that is only referenced there is not a definition.
    const own = selector.replaceAll(/:(?:has|not)\([^)]*\)/g, '');

    for (const [, name] of own.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)) {
      classes.add(name);
    }
  }

  return { classes, unsupported };
}

// A text size comes from the type scale ($font-size-* or a --mat-sys-* size
// token). A literal rem size is the size of a glyph box: allowed in a rule
// whose selector names an icon or an avatar, or after a line comment
// `check-styles: display size <reason>`. Returns `line: selector` items.
export function literalTextSizes(css) {
  const found = [];
  const stack = [];
  const lines = css.split('\n');
  let pending = '';

  lines.forEach((line, index) => {
    const code = line.replace(/\/\/.*$/, '');

    if (
      /font-size\s*:\s*func\.rem\(/.test(code) &&
      !/icon|avatar/i.test(stack.at(-1) ?? '') &&
      !/check-styles: display size \S/.test(lines[index - 1] ?? '')
    ) {
      found.push(`${index + 1}: ${(stack.at(-1) ?? '').trim()}`);
    }
    for (const char of code) {
      if (char === '{') {
        stack.push(pending);
        pending = '';
      } else if (char === '}') {
        stack.pop();
        pending = '';
      } else if (char === ';') {
        pending = '';
      } else {
        pending += char;
      }
    }
    pending += ' ';
  });

  return found;
}

export function handmadeCards(css) {
  return [...stripComments(css).matchAll(CARD_GROUND_RULE)]
    .filter(
      ([, , declarations]) =>
        !/(?<![\w-])border\s*:(?!\s*(?:none|0)\s*(?:[;}]|$))/.test(declarations)
    )
    .map(([, selector]) => selector.trim());
}

export function isUsed(name, sources) {
  const token = new RegExp(
    `(?<![\\w-])${name.replaceAll('-', '\\-')}(?![\\w-])`
  );

  return sources.some((source) => token.test(source));
}

export function analyse({ styles, sources, scss }) {
  const unused = [];
  const unprefixed = [];
  const unsupported = [];
  const relativeUses = [];
  const widthQueries = [];
  const textSizes = [];
  const unusedUses = [];
  const cards = [];

  for (const [path, css] of Object.entries(styles)) {
    const result = definedClasses(css);

    for (const selector of result.unsupported) {
      unsupported.push(`${path}: ${selector}`);
    }
    for (const name of result.classes) {
      if (THIRD_PARTY.test(name)) continue;
      if (!name.startsWith('app-') && !UNPREFIXED.has(name)) {
        unprefixed.push(`${path}: .${name}`);
      }
      if (!isUsed(name, sources)) unused.push(`${path}: .${name}`);
    }
  }

  for (const [path, css] of Object.entries(scss)) {
    for (const [, target] of css.matchAll(RELATIVE_STYLES_USE)) {
      relativeUses.push(`${path}: '${target}'`);
    }
    for (const [query] of css.matchAll(MIN_MAX_WIDTH_QUERY)) {
      widthQueries.push(`${path}: ${query.trim()}`);
    }
    if (path.startsWith('app/')) {
      cards.push(...handmadeCards(css).map((rule) => `${path}: ${rule}`));
    }
    for (const found of literalTextSizes(css)) {
      textSizes.push(`${path}:${found}`);
    }
    for (const [, target, namespace] of css.matchAll(USE_WITH_NAMESPACE)) {
      if (!css.includes(`${namespace}.`)) {
        unusedUses.push(`${path}: '${target}' as ${namespace}`);
      }
    }
  }

  return {
    unused,
    unprefixed,
    unsupported,
    relativeUses,
    widthQueries,
    textSizes,
    unusedUses,
    cards
  };
}

function selfTest() {
  const cases = [
    [
      'an unused global class is reported',
      analyse({
        styles: { a: '.app-x { color: red; }' },
        sources: [''],
        scss: {}
      }).unused,
      ['a: .app-x']
    ],
    [
      'a used global class passes',
      analyse({
        styles: { a: '.app-x { color: red; }' },
        sources: ['<div class="app-x">'],
        scss: {}
      }).unused,
      []
    ],
    [
      'a longer class name does not count as a use',
      analyse({
        styles: { a: '.app-x { color: red; }' },
        sources: ['<div class="app-x-wide">'],
        scss: {}
      }).unused,
      ['a: .app-x']
    ],
    [
      'a class in a mixin body is not global',
      analyse({
        styles: { a: '@mixin m { .inner { color: red; } }' },
        sources: [''],
        scss: {}
      }).unused,
      []
    ],
    [
      'a Material class is skipped',
      analyse({
        styles: { a: '.mat-mdc-card .mdc-button { color: red; }' },
        sources: [''],
        scss: {}
      }).unused,
      []
    ],
    [
      'a class read inside :has() is not a definition',
      analyse({
        styles: { a: '.mat-mdc-card:has(.create-fab) { padding: 0; }' },
        sources: [''],
        scss: {}
      }).unused,
      []
    ],
    [
      'an unprefixed class is reported',
      analyse({
        styles: { a: '.d-flex { display: flex; }' },
        sources: ['d-flex'],
        scss: {}
      }).unprefixed,
      ['a: .d-flex']
    ],
    [
      'an allowed unprefixed class passes',
      analyse({
        styles: { a: '.spacer { flex: 1; }' },
        sources: ['spacer'],
        scss: {}
      }).unprefixed,
      []
    ],
    [
      'a class built by a parent selector is refused',
      analyse({
        styles: { a: '.app-x { &__y { color: red; } }' },
        sources: ['app-x'],
        scss: {}
      }).unsupported,
      ['a: &__y']
    ],
    [
      'a class built by interpolation is refused',
      analyse({
        styles: { a: '.m-#{$size} { margin: 0; }' },
        sources: [''],
        scss: {}
      }).unsupported,
      ['a: .m-#{...}']
    ],
    [
      'an attribute built by interpolation passes',
      analyse({
        styles: { a: "[data-x='#{$level}'] { margin: 0; }" },
        sources: [''],
        scss: {}
      }).unsupported,
      []
    ],
    [
      'a relative @use of a styles partial is refused',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use '../../../styles/abstracts/variables' as vars;" }
      }).relativeUses,
      ["a: '../../../styles/abstracts/variables'"]
    ],
    [
      'a relative @use inside src/styles is refused',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use '../abstracts/functions' as func;" }
      }).relativeUses,
      ["a: '../abstracts/functions'"]
    ],
    [
      'an includePaths @use passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use 'abstracts/variables' as vars;" }
      }).relativeUses,
      []
    ],
    [
      'a min-width media query is refused',
      analyse({
        styles: {},
        sources: [],
        scss: { a: '@media (min-width: vars.$width-small) {\n}' }
      }).widthQueries,
      ['a: @media (min-width: vars.$width-small)']
    ],
    [
      'a range media query passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: '@media (width < vars.$width-small) {\n}' }
      }).widthQueries,
      []
    ],
    [
      'a literal text size is refused',
      analyse({
        styles: {},
        sources: [],
        scss: { a: '.hint {\n  font-size: func.rem(13);\n}' }
      }).textSizes,
      ['a:2: .hint']
    ],
    [
      'a literal size of a nested icon passes',
      analyse({
        styles: {},
        sources: [],
        scss: {
          a: '.card {\n  mat-icon {\n    font-size: func.rem(20);\n  }\n}'
        }
      }).textSizes,
      []
    ],
    [
      'a literal size of the parent of an icon is refused',
      analyse({
        styles: {},
        sources: [],
        scss: {
          a: '.card {\n  mat-icon {\n    width: 1px;\n  }\n  font-size: func.rem(20);\n}'
        }
      }).textSizes,
      ['a:5: .card']
    ],
    [
      'a marked display size passes',
      analyse({
        styles: {},
        sources: [],
        scss: {
          a: 'h1 {\n  // check-styles: display size of the 404 code\n  font-size: func.rem(72);\n}'
        }
      }).textSizes,
      []
    ],
    [
      'a size token passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: '.hint {\n  font-size: vars.$font-size-xs;\n}' }
      }).textSizes,
      []
    ],
    [
      'a @use whose namespace is never read is refused',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use 'abstracts/mixins' as mix;\n.x { color: red; }" }
      }).unusedUses,
      ["a: 'abstracts/mixins' as mix"]
    ],
    [
      'a @use whose namespace is read passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use 'abstracts/mixins' as mix;\n.x { @include mix.m; }" }
      }).unusedUses,
      []
    ],
    [
      'a package @use loaded for its CSS passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use '@fontsource/roboto/400' as roboto-400;" }
      }).unusedUses,
      []
    ],
    [
      'a sibling @use of a component partial passes',
      analyse({
        styles: {},
        sources: [],
        scss: { a: "@use './panel' as panel;" }
      }).relativeUses,
      []
    ],
    [
      'a block with the ground of a card and no line is refused',
      analyse({
        styles: {},
        sources: [],
        scss: {
          'app/a':
            '.x {\n  .y {\n    background: var(--app-card-background);\n    border-radius: vars.$border-radius-md;\n\n    h3 { margin: 0; }\n  }\n}'
        }
      }).cards,
      ['app/a: .y']
    ],
    [
      'a block with the ground and a line of its own passes',
      analyse({
        styles: {},
        sources: [],
        scss: {
          'app/a':
            '.x {\n  background: var(--app-card-background);\n  border: func.rem(1) solid red;\n}'
        }
      }).cards,
      []
    ],
    [
      'a border that draws no line does not count as a line',
      analyse({
        styles: {},
        sources: [],
        scss: {
          'app/a':
            '.x {\n  background: var(--app-card-background);\n  border: none;\n}\n.y {\n  border: 0;\n  background: var(--app-card-background);\n}'
        }
      }).cards,
      ['app/a: .x', 'app/a: .y']
    ],
    [
      'the colour of a card inside a mix or a gradient passes',
      analyse({
        styles: {},
        sources: [],
        scss: {
          'app/a':
            '.x {\n  background: color-mix(in srgb, red 8%, var(--app-card-background));\n}\n.y {\n  background: linear-gradient(red, var(--app-card-background));\n}'
        }
      }).cards,
      []
    ],
    [
      'a global Material override passes',
      analyse({
        styles: {},
        sources: [],
        scss: {
          'styles/a': '.x {\n  background: var(--app-card-background);\n}'
        }
      }).cards,
      []
    ]
  ];

  let failed = 0;

  for (const [name, actual, expected] of cases) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);

    if (!ok) {
      failed++;
      console.error(
        `FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  }

  if (failed > 0) {
    console.error(
      `check-styles self-test: ${failed} of ${cases.length} failed.`
    );
    process.exit(1);
  }
  console.log(`check-styles self-test: ${cases.length} cases passed.`);
}

function listFiles(srcDir, pattern) {
  return execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', pattern],
    { cwd: srcDir, encoding: 'utf-8' }
  )
    .split('\n')
    .filter(Boolean);
}

function main() {
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const read = (file) => readFileSync(resolve(srcDir, file), 'utf-8');
  const scssFiles = listFiles(srcDir, '*.scss');
  const styles = Object.fromEntries(
    scssFiles.filter((f) => f.startsWith('styles/')).map((f) => [f, read(f)])
  );
  const scss = Object.fromEntries(scssFiles.map((f) => [f, read(f)]));
  const sources = [...listFiles(srcDir, '*.html'), ...listFiles(srcDir, '*.ts')]
    .filter((f) => f === 'index.html' || f.startsWith('app/'))
    .filter((f) => !f.endsWith('.spec.ts'))
    .map(read);

  const {
    unused,
    unprefixed,
    unsupported,
    relativeUses,
    widthQueries,
    textSizes,
    unusedUses,
    cards
  } = analyse({ styles, sources, scss });
  const groups = [
    [
      unsupported,
      'A global class is built by a parent selector or by interpolation, so no search can find its uses. Write the full class name.'
    ],
    [
      unused,
      'A global class has no use in src/app or src/index.html. Delete it.'
    ],
    [
      unprefixed,
      "A global class does not start with 'app-'. Rename it, or add it to UNPREFIXED in client/scripts/check-styles.mjs with the reason."
    ],
    [
      relativeUses,
      "A file loads a partial of src/styles through a relative path. Use the includePaths form, for example @use 'abstracts/variables' as vars."
    ],
    [
      widthQueries,
      'A media query uses min-width or max-width. Use the range form with a $width-* variable: (width < vars.$width-small) or (width >= vars.$width-small).'
    ],
    [
      unusedUses,
      'A file loads a module with @use and never reads its namespace. Delete the @use.'
    ],
    [
      cards,
      'A component rule paints the ground of a card with no line of its own. Use <mat-card appearance="outlined">, or give the rule a `border`.'
    ],
    [
      textSizes,
      "A text size is a literal. Use a $font-size-* variable or a --mat-sys-*-size token. A glyph box of an icon or an avatar may keep func.rem(); a display size needs the line comment '// check-styles: display size <reason>' above it."
    ]
  ];

  let failed = false;

  for (const [list, message] of groups) {
    if (list.length === 0) continue;
    failed = true;
    console.error(`ERROR: ${message}`);
    for (const item of list) console.error(`  ${item}`);
  }

  if (failed) process.exit(1);
  console.log('check-styles: OK - no violations found.');
}

if (process.argv.includes('--self-test')) selfTest();
else main();
