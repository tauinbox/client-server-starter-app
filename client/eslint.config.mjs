// @ts-check
import path from 'node:path';
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import angular from 'angular-eslint';
import prettier from 'eslint-config-prettier';
import stylistic from '@stylistic/eslint-plugin';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import unicorn from 'eslint-plugin-unicorn';
import unusedImportsPlugin from 'eslint-plugin-unused-imports';
import baseRules, { errorKeyLiteralSyntax } from '../eslint.base.config.mjs';

// The server renews or ends a trial at trialEnd, not at currentPeriodEnd.
// Each read form is a separate AST node: member, keyed and destructured
// reads in TypeScript, and plain, safe and keyed reads in the template AST
// of angular-eslint.
const periodEndSyntax = [
  "MemberExpression[property.name='currentPeriodEnd']",
  "MemberExpression[property.value='currentPeriodEnd']",
  "ObjectPattern > Property[key.name='currentPeriodEnd']",
  "PropertyRead[name='currentPeriodEnd']",
  "SafePropertyRead[name='currentPeriodEnd']",
  "KeyedRead[key.value='currentPeriodEnd']",
  "SafeKeyedRead[key.value='currentPeriodEnd']"
].map((selector) => ({
  selector,
  message:
    'Show the renewal day or the end of access with renewalAnchor from @app/shared/utils/billing-rules; a trial ends at trialEnd.'
}));

const restrictedSyntax = [
  // Never compare a role.name against the raw 'admin' literal:
  // always go through SYSTEM_ROLES.ADMIN from @app/shared/constants so the
  // system role can be renamed without breaking client RBAC checks.
  {
    selector: "BinaryExpression[operator='==='] > Literal[value='admin']",
    message:
      "Use SYSTEM_ROLES.ADMIN from '@app/shared/constants' instead of the 'admin' literal."
  },
  {
    selector: "BinaryExpression[operator='!=='] > Literal[value='admin']",
    message:
      "Use SYSTEM_ROLES.ADMIN from '@app/shared/constants' instead of the 'admin' literal."
  },
  {
    selector:
      "CallExpression[callee.property.name='includes'] > Literal[value='admin']",
    message:
      "Use SYSTEM_ROLES.ADMIN from '@app/shared/constants' instead of the 'admin' literal."
  },
  // Flat config replaces this rule's options, so the base selectors are
  // re-added here.
  ...baseRules['no-restricted-syntax'].slice(1),
  // RegExp modifiers are ES2025 syntax that Safari before 26 cannot
  // parse, and no other gate sees them: TypeScript accepts them at any
  // target, and the build copies the literal as it is.
  ...[
    'Literal[regex.pattern=/(?<!\\\\)\\(\\?(?:[ims]+-?[ims]*|-[ims]+):/]',
    "NewExpression[callee.name='RegExp'] > Literal.arguments[value=/(?<!\\\\)\\(\\?(?:[ims]+-?[ims]*|-[ims]+):/]",
    "CallExpression[callee.name='RegExp'] > Literal.arguments[value=/(?<!\\\\)\\(\\?(?:[ims]+-?[ims]*|-[ims]+):/]"
  ].map((selector) => ({
    selector,
    message:
      'Do not use RegExp modifiers such as (?i:...). Safari before 26 throws a SyntaxError on them, and client/.browserslistrc supports Safari 18.4. Use a flag on the whole pattern or a character class.'
  })),
  {
    // A server errorKey is only a translation key when a translation for
    // it exists; rendering it directly puts a raw dot-path on screen the
    // first time the server ships a key ahead of the client i18n file.
    selector:
      "CallExpression[callee.property.name='translate'] MemberExpression[property.name='errorKey']",
    message:
      'Do not translate a server errorKey directly. Route the whole HttpErrorResponse through parseHttpErrorMessage (or NotifyService.error), which falls back to the server message when the key has no translation.'
  },
  {
    selector:
      "CallExpression[callee.property.name='translate'] Identifier[name='errorKey']",
    message:
      'Do not translate a server errorKey directly. Route the whole HttpErrorResponse through parseHttpErrorMessage (or NotifyService.error), which falls back to the server message when the key has no translation.'
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(success|info|warn|error)$/][arguments.0.name='errorKey']",
    message:
      'Do not pass a server errorKey as a NotifyService message key. Pass the HttpErrorResponse itself and a client-owned fallback key.'
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(success|info|warn|error)$/][arguments.0.property.name='errorKey']",
    message:
      'Do not pass a server errorKey as a NotifyService message key. Pass the HttpErrorResponse itself and a client-owned fallback key.'
  },
  {
    // An optional chain wraps the member read in a ChainExpression.
    selector:
      "CallExpression[callee.property.name=/^(success|info|warn|error)$/][arguments.0.expression.property.name='errorKey']",
    message:
      'Do not pass a server errorKey as a NotifyService message key. Pass the HttpErrorResponse itself and a client-owned fallback key.'
  },
  {
    // The client is zoneless. NgZone is a no-op there, and
    // provideZoneChangeDetection needs zone.js, which the build does not load.
    selector:
      "ImportDeclaration[source.value='@angular/core'] > ImportSpecifier[imported.name=/^(NgZone|provideZoneChangeDetection)$/]",
    message:
      'The client is zoneless. Do not use NgZone or provideZoneChangeDetection: write a signal, or call markForCheck, to show a change.'
  },
  {
    selector: 'ImportDeclaration[source.value=/^zone\\.js/]',
    message:
      'The client is zoneless. Do not import zone.js: write a signal, or call markForCheck, to show a change.'
  },
  {
    selector: "MemberExpression[property.name='langChanges$']",
    message:
      'Read the language from the activeLang signal of TranslocoService, not from langChanges$.'
  },
  {
    selector: "Decorator Property[key.name='standalone'][value.value=true]",
    message: 'Remove standalone: true. It is the default.'
  },
  {
    // The name also covers an import alias such as readonlyField.
    selector:
      'CallExpression[callee.name=/^(readonly|hidden|disabled)/] > :function.arguments',
    message:
      'Give the condition of a signal form rule as { when: () => ... }. A function argument is deprecated.'
  },
  {
    // form() runs the schema once, before the class fields below it exist.
    selector:
      'CallExpression[callee.name=/^(form|schema)$/] > :function.arguments > BlockStatement > IfStatement',
    message:
      'Do not put an if around the rules of a form schema: it runs once, when the form is created. Use { when } or applyWhen.'
  },
  ...periodEndSyntax,
  {
    // Playwright discourages networkidle: an open request can hang the
    // wait for the whole test timeout.
    selector:
      "CallExpression[callee.property.name='waitForLoadState'] > Literal[value='networkidle']",
    message:
      "Do not wait for 'networkidle'. Wait for the page content with a web assertion, for example expect(locator).toBeVisible()."
  },
  {
    selector: "Property[key.name='waitUntil'] > Literal[value='networkidle']",
    message:
      "Do not wait for 'networkidle'. Wait for the page content with a web assertion, for example expect(locator).toBeVisible()."
  },
  {
    // The page scrolls inside the sidenav container, so this never overflows.
    selector:
      ":matches(MemberExpression[property.name='scrollWidth'][object.property.name='documentElement'], VariableDeclarator[init.property.name='documentElement'] > ObjectPattern > Property[key.name='scrollWidth'])",
    message:
      'The root element never shows a sideways scroll of the page. Use expectNoSidewaysScroll or sidewaysOverflow of e2e/fixtures/base.fixture.'
  }
];

export default tseslint.config(
  {
    // `basePath`: the pre-commit run starts in the repository root.
    basePath: import.meta.dirname,
    ignores: ['src/index.html']
  },
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'coverage/**',
      '.angular/**',
      '.idea/**',
      '.run/**'
    ],
    files: ['**/*.ts'],
    extends: [
      eslint.configs.recommended,
      ...tseslint.configs.recommended,
      ...tseslint.configs.stylistic,
      ...angular.configs.tsRecommended,
      prettier
    ],
    plugins: {
      '@stylistic': stylistic,
      'import-x': importX,
      unicorn,
      'unused-imports': unusedImportsPlugin
    },
    processor: angular.processInlineTemplates,
    rules: {
      ...baseRules,
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'warn',
        {
          vars: 'all',
          varsIgnorePattern: '^_',
          args: 'after-used',
          argsIgnorePattern: '^_'
        }
      ],
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports'
        }
      ],
      '@angular-eslint/directive-selector': [
        'error',
        {
          type: 'attribute',
          prefix: 'nxs',
          style: 'camelCase'
        }
      ],
      '@angular-eslint/component-selector': [
        'error',
        {
          type: 'element',
          prefix: 'nxs',
          style: 'kebab-case'
        }
      ],
      'import-x/no-cycle': 'error',
      'no-restricted-syntax': ['error', ...restrictedSyntax],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@angular/material/tabs',
              importNames: ['MatTabGroup', 'MatTab', 'MatTabsModule'],
              message:
                'A tab of a page is a child route: use MatTabNav and MatTabLink with routerLink, so a URL opens the tab (see core/services/nav-tree.ts).'
            }
          ]
        }
      ]
    }
  },
  {
    // Production literals are resolved by `npm run check:i18n-keys`.
    // `basePath` keeps `e2e/**` relative to this workspace when the
    // pre-commit hook runs ESLint from the repository root.
    basePath: import.meta.dirname,
    files: ['**/*.spec.ts', 'e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...restrictedSyntax,
        errorKeyLiteralSyntax
      ]
    }
  },
  {
    // The specs import the fixtures; no other tool sees an export that
    // no spec imports.
    basePath: import.meta.dirname,
    files: ['e2e/fixtures/**/*.ts'],
    rules: {
      'import-x/no-unused-modules': [
        'error',
        {
          unusedExports: true,
          src: [path.join(import.meta.dirname, 'e2e')]
        }
      ]
    }
  },
  {
    settings: {
      // Without this the plugin cannot parse an imported .ts file under flat
      // config, builds an empty graph, and `import-x/no-cycle` silently passes
      // on everything. `npm run check:imports` is the workspace-independent
      // backstop for exactly that failure mode.
      'import-x/parsers': {
        '@typescript-eslint/parser': ['.ts']
      },
      'import-x/resolver-next': [
        createTypeScriptImportResolver(),
        createNodeResolver()
      ]
    }
  },
  {
    files: ['**/*.html'],
    extends: [
      ...angular.configs.templateRecommended,
      ...angular.configs.templateAccessibility,
      prettier
    ],
    rules: {
      'no-restricted-syntax': ['error', ...periodEndSyntax],
      // Text with a letter outside an interpolation is text that no
      // translation covers; `{{ t('key') }}` has no static letter.
      '@angular-eslint/template/i18n': [
        'error',
        {
          checkId: false,
          checkAttributes: false,
          checkText: true,
          // A ligature names the glyph of an icon, not a text.
          ignoreTags: ['mat-icon']
        }
      ]
    }
  },
  {
    // The inline template of a spec is a test fixture, not a screen.
    files: ['**/*.spec.ts/**/*.html'],
    rules: { '@angular-eslint/template/i18n': 'off' }
  }
);
