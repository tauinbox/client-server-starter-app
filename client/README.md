# Client

Angular 22 SPA. It uses standalone components, an Angular Material M3 UI, JWT authentication, and a
light theme and a dark theme.

## Getting Started

```bash
npm install
npm start             # Dev server at http://localhost:4200
                      # (proxies /api to backend)
```

The dev proxy (`proxy.conf.mjs`) sends `/api` requests to `BACKEND_URL`. The default value
of `BACKEND_URL` is `http://localhost:3000`.

## Commands

| Task | Command |
|------|---------|
| Dev server | `npm start` |
| Build | `npm run build` |
| Typecheck | `npm run typecheck` runs `tsc --noEmit` on the `app` project and the `spec` project. Do not point it at the base `tsconfig.json`. That file is a shared base and not a compilable program. The `app` project needs `types: []`, the specs need `lib: esnext.disposable`, and e2e needs `types: ["node"]` |
| Typecheck e2e | `npm run typecheck:e2e` uses `tsconfig.e2e.json`, which covers `client/e2e/**` and `playwright.config.ts`. This gate is separate because the fixtures import mock-server sources. Thus the gate needs `mock-server/` installed. `ng build` covers the `app` project only, and Playwright transpiles the tests without a typecheck. Thus no other gate typechecks `e2e/` |
| Lint (TS + SCSS + checks) | `npm run lint` (`ng lint` examines `src/` and `e2e/`) |
| Lint fix (TS + SCSS) | `npm run lint:fix` |
| Lint SCSS only | `npm run lint:styles` |
| Format check | `npm run format:check` examines `src/` (`.ts`, `.html` and `.scss`), `e2e/`, `scripts/` and the root-level configuration files. ESLint does not run Prettier: Prettier is a separate gate, as in the other workspaces |
| Format | `npm run format` uses the same scope and writes the corrections |
| Unit tests | `npm test` (Vitest) |
| E2E tests | `npm run test:e2e` (builds, then Playwright against `dist/e2e/`) |
| E2E tests (UI) | `npm run test:e2e:ui` (builds, then interactive UI) |
| Audit dependencies | `npm run audit:ci` runs `npm audit --json --omit=dev` through `scripts/audit-ci.mjs` and fails on a high or critical advisory that no entry of `security/accepted-risks.json` accepts. This is the same gate that CI applies. The script retries a failed registry endpoint, with each attempt bounded by `--fetch-timeout=30000`, but it never retries a true finding |
| Release | `npm run release` increases the versions, makes `CHANGELOG.md`, and makes a git tag |

## Feature map

The app has three top-level parts in `client/src/app/`. `core/` holds the app shell and the services of the
whole app. `features/` holds one directory for each feature. `shared/` holds the components, forms,
directives, pipes, stores and utilities that two or more features use.

<!-- doc-inventory: list dir=client/src/app/features -->
- `admin/`: the admin panel with roles, resources, users, feature flags, billing, the audit log and error tracking.
- `auth/`: sign-in, registration, profile, OAuth, two-factor, CASL permissions, guards and the auth store.
- `billing/`: pricing, checkout return, billing settings and the entitlements store.
- `feature-flags/`: the store, guard, directive and pipe that read the evaluated flags.
- `legal/`: the legal documents of each jurisdiction and the links to them.
- `notifications/`: the notices page and the unread count of the header bell.
- `users/`: the user list, detail, edit and the effective permissions.

## Documentation

The detail of the client is on the pages of the documentation site:

| Subject | Page |
|---------|------|
| The component tree, the routes and the path aliases | [Client structure](../docs/client/structure.md) |
| The signal stores, the services and the HTTP interceptors | [State Management](../docs/client/state.md) |
| The use of the feature flags in the client | [Feature flags](../docs/client/feature-flags.md) |
| The grounds, the spacing, the buttons and the left edge of a form | [UI standard](../docs/client/ui-standard.md) |
| The SCSS layer, the theme, the Stylelint rules and the i18n key checks | [Styling](../docs/client/styling.md) |
| The Vitest unit tests and the Playwright e2e tests | [Testing](../docs/client/testing.md) |
| The size of the build and the reason of each budget limit | [Build size and budgets](../docs/client/build-size.md) |
| The Docker image and the nginx configuration | [Client container](../docs/operations/client-container.md) |
| The version string and the release | [Contributing, "Versioning"](../CONTRIBUTING.md#versioning) |

## Tech Stack

| Technology | Version |
|------------|---------|
| Angular | 22.3.4 |
| Angular Material | 22.3.4 |
| TypeScript | 6.0.3 |
| @ngrx/signals | 22.0.1 |
| @jsverse/transloco | 8.4.1 |
| RxJS | 7.8.2 |
| Vitest | 5.1.2 |
| Playwright | 1.66.1 |
| ESLint | 10.17.0 |
| Prettier | 3.10.3 |
| Stylelint | 18.2.0 |
| commitlint | 21.3.0 |
| commit-and-tag-version | 13.6.2 |

**Supported browsers** (`.browserslistrc`): Chrome and Edge 136, Firefox 134, Safari and iOS Safari
18.4, and later versions. These are the first versions that implement ES2025 in full. The TypeScript
`lib` is ES2025, and Angular adds no polyfill for library APIs, so older browsers are not supported.
