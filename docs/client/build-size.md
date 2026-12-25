# Build size and budgets

The production build of the client (`npm run build`) checks two budgets in `client/angular.json`.
This page gives the measured size of the build and the reason of each limit. Change a limit only
with a new measurement, and update this page in the same change.

## How to measure

- Run `npm run build` from `client/`. The production configuration sets `statsJson`, so the build
  writes `dist/client/browser-stats.json`, an esbuild metafile. Open it in the esbuild bundle
  analyzer (https://esbuild.github.io/analyze/) to see the modules of each chunk. The Docker image
  copies only `dist/client/browser`, so the server does not serve this file.
- The budget compares the raw size of the files, not the transfer size. The build table shows both
  values. The budget units are decimal: `1kb` is 1000 bytes.
- The initial files are the files that the browser loads before the first route renders: `main`,
  the chunks that `main` imports statically, and `styles`.

## Measured size

Measured on 2026-12-18 with Angular 22.2 and Angular Material 22.2.1:

| Value | Raw | Transfer |
|-------|-----|----------|
| Initial total | 876.01 kB | 216.22 kB |
| `main` | 234.04 kB | 52.32 kB |
| `styles` | 43.92 kB | 5.14 kB |
| Largest lazy chunk (`feature-flag-list-component`) | 171.03 kB | 33.84 kB |
| Largest component style (`pricing-page.component.scss`) | 3.51 kB | - |

The share of each package group in the initial JavaScript, from the metafile:

| Group | Share |
|-------|-------|
| Angular Material and CDK | 38.9% |
| Angular framework (core, router, common, platform-browser) | 35.6% |
| App code (`client/src/app`, `shared/src`) | 12.0% |
| Transloco and `intl-messageformat` | 6.2% |
| RxJS and tslib | 3.6% |
| CASL | 2.2% |
| Other (`@ngrx/signals`, `error-stack-parser-es`, `jwt-decode`) | 1.4% |

The Material modules in the initial files are the modules of the app shell. They are the sidenav,
the toolbar, the button, the icon, the menu, the tooltip and the badge. The dialog of the keyboard
shortcuts and the snack bar of `NotifyService` are initial too. No form-field, select or `@angular/forms` code is
initial: the lazy chunks of the pages load it.

## Initial files: keep a lazy package out

An import in `app.config.ts`, `app.component.ts` or the shell components makes its whole module
initial, even when the import is only an injection token. An import of
`MAT_FORM_FIELD_DEFAULT_OPTIONS` from `@angular/material/form-field` adds about 140 kB raw: the
form-field component, the option module and all of `@angular/forms`. For this reason:

- The app provides no `MAT_FORM_FIELD_DEFAULT_OPTIONS`. Each `<mat-form-field>` sets
  `appearance="fill"`. `npm run check:form-fields` refuses a tag without it.
- The app provides no `MAT_SELECT_CONFIG`. The global style in
  `client/src/styles/material/_select.scss` selects the overlay pane that holds a
  `.mat-mdc-select-panel`.

## No CommonJS module in the browser bundle

A CommonJS module stops the optimizer of esbuild for its code: no tree shaking and no scope
hoisting. The bundle uses ESM packages only. When a dependency has an ESM release or an ESM port,
use it. For example, the error reporter parses the stack with `error-stack-parser-es`, the ESM port
of `error-stack-parser`, which gives the same frames.

`npm run build` runs `client/scripts/check-esm-bundle.mjs` after the build (`postbuild`). The build of
the e2e tests (`npm run build:e2e`) runs it too. The check
reads the metafile and fails on each input that esbuild read as CommonJS. The app has no
`allowedCommonJsDependencies` entry, so the build also prints a warning for such a module.

## The limits

| Budget | Warning | Error | Reason |
|--------|---------|-------|--------|
| `initial` | 950 kB | 1 MB | The measured total plus a margin of about 70 kB for normal growth. The error limit fails the build when a lazy package of the size of the form-field module goes into the initial files. |
| `anyComponentStyle` | 4 kB | 8 kB | The largest component style is 3.51 kB. A style above 4 kB is a sign that global rules or a large mixin went into one component. |

The build has no `bundle` budget for a lazy chunk. The largest lazy chunk is the feature flag
list. About three quarters of it is the Angular Material datepicker and autocomplete modules, which
this page imports first. The rest is the code of the page, and it holds no foreign package.

When a change goes over the warning limit, measure the composition first. A static import of a
lazy feature is a defect: fix the import. Raise a limit only for a growth that the first page load
needs, and record the new measurement on this page.
