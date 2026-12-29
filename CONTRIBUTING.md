# Contributing

This file gives the code quality tools, the git hooks, the test suites, the CI jobs and the
versioning of the project. The start of a development setup is in [`README.md`](README.md), and
the command table of each workspace is in its own README.

## Code Quality

| Tool | Scope | Config |
|------|-------|--------|
| ESLint | Client (angular-eslint, unused-imports, import cycles) | `eslint.config.mjs` |
| ESLint | Server (@typescript-eslint, import cycles) | `eslint.config.ts` |
| ESLint | Mock server (@typescript-eslint, import cycles) | `eslint.config.ts` |
| - | ESLint does not run Prettier in any workspace. Each configuration includes `eslint-config-prettier`, which turns off the rules that conflict with Prettier, and `format:check` runs Prettier as a separate gate | - |
| - | The three configurations use ESLint 10 with `eslint-plugin-import-x`. They need `settings['import-x/parsers']` to map `.ts` to `@typescript-eslint/parser`, and `settings['import-x/resolver-next']` with the TypeScript and Node resolvers. Without the parser map, `import-x/no-cycle` passes on everything silently | - |
| ESLint | Shared rules for the workspaces. They include a `no-restricted-syntax` ban on an `as unknown as T` double cast, `prefer-destructuring` for declarations and `object-shorthand`. They refuse a test that only asks if an object exists. They also include two `@stylistic` blank-line rules: a blank line before `return`, after a `const`/`let` group and around `if`, loop, `try` and `switch` blocks, and between multi-line class members. Prettier keeps blank lines but never adds one. The server turns the two rules off for `server/src/migrations/`, which Prettier also skips. The client configuration adds two selectors: one bans the `'admin'` role literal, and one bans the rendering of a server `errorKey` outside `parseHttpErrorMessage`. The named export `errorKeyLiteralSyntax` bans an error key written as a string (`'errors.<group>.<key>'`); use `ErrorKeys.*`. The server and the mock-server apply it to all their code, the client to spec files and `e2e/` only | `eslint.base.config.mjs`, `client/eslint.config.mjs` |
| Prettier | All workspaces (single quotes, no trailing commas) | `.prettierrc` |
| Stylelint | Client SCSS (recess property order, no `px` unit outside a breakpoint, no `!important`, no `--mat-dialog-*` token outside `_dialogs.scss`, no colour literal outside `client/src/styles/theme/`, no literal duration in `transition` or `animation`, no literal border radius, font weight or app z-index). It also refuses a margin, a padding or a gap that repeats a size of the scale, and a raw Material surface as a background. `npm run check:styles` adds the checks of the global styles: no unused or unprefixed global class, no relative `@use` of `client/src/styles`, no `min-width`/`max-width` query, no literal text size, no `@use` whose namespace is never read. It also refuses a block that has the ground of a card and no border | `.stylelintrc.json`, `client/scripts/check-styles.mjs` |
| Husky + lint-staged | Pre-commit hook (auto-fix the staged files) | `.lintstagedrc.mjs` |
| Commitlint | Conventional Commits enforcement | `client/commitlint.config.mjs` |
| commit-and-tag-version | Automated versioning and CHANGELOG | `client/.versionrc.json` |
| check-imports | Repo-wide cycles and barrel rules (all four source roots) | `scripts/check-imports.mjs` |
| dependency-cruiser | `npm run graph` from `server/`. Draws the import graph of the workspaces and modules into `architecture/dependency-graph.md`; `--html` writes interactive pages into the gitignored `architecture/html/` (needs Graphviz). CI runs `graph:check` | `server/scripts/dependency-graph.mjs` |
| Docker graph | The same `npm run graph` also draws the Docker layout into `architecture/docker-graph.md`: the production connections, start order, volumes, services and cell names, the image build stages, the delivery workflow, and the development and CI containers. It reads the compose files, the Dockerfiles, the configs that name another container, the workflows and the egress lists of `shared/` | `server/scripts/docker-graph.mjs` |
| System model | The same `npm run graph` also writes `architecture/system-model.json`: the regions and their deployed pools, the balancer and the failover parts, the services, the data sources and the settings replication, the entities and their links, the queues, the route files, the server modules and the client features. Each fact is read from a file of the repository. The model also holds the calls between the services, and the outside services. The names, the roles and the call labels are in closed maps of the script: a new service or call needs a row there. A new server module or a new folder of `core` also needs a row, with its role | `server/scripts/system-model.mjs` |
| System overview | The same `npm run graph` also writes `architecture/README.md` from the system model: the topology of each region, the capability map and one entity view for each server module. A view over its readability budget (nodes, edges, label size) fails the run | `server/scripts/system-overview.mjs` |
| LikeC4 | The same `npm run graph` also writes the LikeC4 model `architecture/likec4/system.c4` from the system model. `npm run graph:site` builds an interactive site into the gitignored `architecture/site/`: the landscape, the containers, the server modules and their entities, all regions and each region with its pool. One more view shows the job queues. The server view shows which module uses which module. CI runs `graph:validate`, which fails on an error or a warning of `likec4 validate`. `pages.yml` deploys the site to <https://tauinbox.github.io/client-server-starter-app/architecture/>, a section of the documentation site, on each push to master that changes `docs/`, the model, a script of `server/package.json` or the version of `likec4` or `vitepress`. A change of `scripts/likec4-site-links.mjs` also deploys the site | `server/scripts/system-likec4.mjs` |
| check-doc-inventory | `npm run check:doc-inventory` from `server/`. Each doc block under a `<!-- doc-inventory: ... -->` marker equals its source: every entry of a tree exists and each `complete` directory lists every child, the environment table holds the variables of `server/.env.example` and the config schema, and a list names every child directory. A tree names each class that a `classes` directory of its marker exports. The job table holds the name of each job of `ci.yml`. The CI diagram of `docs/design/architecture.md` holds the same names. The table of the pre-commit hook holds each glob of `.lintstagedrc.mjs` and the tools that it runs, and no other tool. A required marker that a person deletes fails too. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-inventory.mjs` |
| check-doc-preservation | `npm run check:doc-preservation -- --base origin/master` from `server/`. Each sentence of five words or more in the public docs of the merge base (the tracked Markdown files except `CHANGELOG.md` and the generated docs) is in a public doc of the working tree; case, punctuation and line breaks do not count, so a move to another doc or a reflowed paragraph passes. A lost fence fails the check. It shows as a box-drawing line outside a code block, except a table row. It also shows as a bold lead (`**Text.**`) inside a code block. For a base doc with a lost fence, a sentence in a code block of the working tree is kept too. A rewritten sentence needs an entry in `scripts/doc-preservation-ledger.json` that gives the new text and the doc that holds it; an entry whose new text is not in that doc fails. An entry that the change adds and that covers no removed sentence fails too. An entry of the base ledger never fails, so a later rewrite of its new text passes. It still covers its sentence while its new text is in its doc. A change that edits the ledger removes the entries of the base: `node scripts/check-doc-preservation.mjs --prune` writes the file without them, and the check fails while one stays. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-preservation.mjs` |
| check-doc-style | `npm run check:doc-style -- --base origin/master` from `server/`. It reads each sentence of the public docs that the merge base does not hold. A code block of a base doc with a lost fence counts too. Such a sentence has at most 25 words, or 20 when it starts with a procedural verb. A code span counts as one word, and a link target counts as none. Thus a sentence that changes only the text of a code span is not new. The check also refuses a contraction and a word of its unapproved list, such as `via` or `e.g.`. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-style.mjs` |
| check-doc-counts | `npm run check:doc-counts` from `server/`. A public doc holds no hand-written count of jobs, tests, specs or suites, because the next change makes it wrong. Name the items or link to their source. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-counts.mjs` |
| check-design-docs | `npm run check:design-docs` from `server/`. A page of `docs/` names no backlog ID and no lookup tool. It also names no ID that only a private record defines, such as a task or a review check ID. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-design-docs.mjs` |
| check-doc-links | `npm run check:doc-links` from `server/`. Each numbered heading of `docs/` has an anchor line `<a id="section-N-N"></a>` above it. Each rule row of the multi-region tables has an anchor `<a id="mr-NN"></a>` in its ID cell. Each section number and rule ID in prose is a link to such an anchor. The link works on GitHub and on the docs site. A code block that names rule IDs has a legend line after it, `Rules in the block above:` with the same IDs as links. A doc that repeats a section number fails. `--fix` writes the anchors, the legends and the links. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-links.mjs` |
| check-mermaid | `npm run check:mermaid` from `server/`. Each `mermaid` block of the public docs must parse with the Mermaid version of the docs site. GitHub and the docs site show a syntax error in place of a broken diagram, and `docs:build` does not fail on it. The check loads Mermaid and jsdom from `server/node_modules`. A stadium node holds at most 60 characters, because its curved ends cut a longer text. A word of a node label has at most 34 characters, because the site breaks a longer word inside the word. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-mermaid.mjs` |
| check-code-width | `npm run check:code-width` from `server/`. No line of a code block of the public docs is wider than 80 characters. The docs site shows a wider line with a horizontal scroll, so the end of the line is out of view. A `mermaid` block is not text, so the check skips it. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-code-width.mjs` |
| check-doc-diagrams | `npm run check:doc-diagrams` from `server/`. A code block of the public docs holds no framed text diagram, because its right edge moves with each edit. This includes an ASCII frame (`+--+`, `.--.`, `|__|`) and an ASCII arrow (`--->`, a `v` alone on its line). Draw it as a Mermaid block or write a list. In a text tree, each vertical bar and branch connects to the line above and below. The `# comments` of one level of a tree stand in one column. A name that is too long for the column puts its comment after one space. `--fix` aligns the comments, and the pre-commit hook runs it on each staged doc. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-diagrams.mjs` |
| check-doc-paths | `npm run check:doc-paths` from `server/`. Each file path in an inline code span of the public docs starts at the repository root. A path from inside a workspace, such as src/main.ts, can name a client file or a server file. A span that is not a tracked path fails when a tracked file or folder ends in it. The error gives the full paths. `--fix` writes the path when only one candidate exists. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-paths.mjs` |
| API reference | `npm run docs:api` from `server/`. It starts the app in preview mode with no database and writes the endpoint tables of `docs/api.md` from the OpenAPI document. The text of a row is the `@ApiOperation` description of its route, or its summary when it has no description. The Auth column is the `policy` of `contracts/routes/`. CI runs it with `--self-test` and `--check` in `Repo - Checks` | `server/scripts/generate-api-doc.ts` |
| check-site-base | No separate command: the `transformHtml` hook of `docs/.vitepress/config.mjs` runs it on each page of the docs site. A link or an asset path that starts with `/` must start with the site base. VitePress adds no base to a link with a `target`, so on GitHub Pages such a link goes outside the site. Use a relative link. CI runs it with `--self-test`, then builds the site with `DOCS_BASE_CHECK=1`, in `Repo - Checks` | `scripts/check-site-base.mjs` |
| check-page-dividers | No separate command: the `transformHtml` hook of `docs/.vitepress/config.mjs` runs it on each page of the docs site. The site draws a line above each second-level heading. Thus such a heading must not come right after another heading or a horizontal rule. Write an introduction under the page title. Put no `---` above a section or at the end of a page. CI runs it with `--self-test`, then builds the site, in `Repo - Checks` | `scripts/check-page-dividers.mjs` |
| check-workspace-versions | `npm run check:versions` from any workspace. A package that two or more workspaces declare has the same range and the same locked version. A workspace that uses a package declares it, because the check does not see a transitive copy | `scripts/check-workspace-versions.mjs` |
| check-unused-deps | `npm run check:unused-deps` from any workspace. Each entry of `dependencies` in each workspace has a use: a tracked file imports it, a JSON config or an npm script names it, or another locked package lists it as a required peer. An optional peer is not a use. A package that must stay with no such use goes into `KEPT` with its reason. The check also fails when a tracked file imports a package that the `package.json` of its workspace does not declare | `scripts/check-unused-deps.mjs` |
| check-lint-staged | `node scripts/check-lint-staged.mjs`. Each tracked file that a `lint`, `lint:styles`, `lint:shared`, `lint:scripts` or `format:check` script reads has an entry in `.lintstagedrc.mjs` that runs the same tool, so the pre-commit hook finds what CI finds. `--eslint <workspace>` checks that ESLint gives each of these files the same rules from the repository root (the hook) as from the directory of its gate: a config block with a relative `files` or `ignores` pattern needs `basePath`. CI runs the default mode and `--self-test` in `Repo - Checks`, and `--eslint` in the job of each workspace | `scripts/check-lint-staged.mjs` |

### Import hygiene and barrels

`npm run check:imports` is available from each of the three workspaces. It walks the whole repository,
thus one run covers everything. It enforces four rules:

1. **A dependency cycle is an error.** A TypeORM entity file is exempt. A bidirectional relation needs
   the related class as a value inside an arrow function that runs later. Thus `import type` is not
   available, and the cycle belongs to the ORM. A cycle in which each edge is an `import type` is also
   exempt, because the compiler erases those edges.
2. **A file must not import through a barrel in its own directory.** Import the sibling module
   directly. This one pattern is what changes a barrel from a facade into a cycle.
3. **A new barrel is an error.** Four barrels are grandfathered in `ALLOWED_BARRELS`:
   `shared/src/types` and `shared/src/constants`, which are the cross-workspace public API of a
   package that the three workspaces consume, plus `server/src/common/dtos` and
   `server/src/modules/core/filters`.
4. **A directory that has a barrel is entered through it.** Use no deep path from outside. Write
   `from '@app/shared/types'`, and never `from '@app/shared/types/role.types'`.

   Rule 2 and rule 4 are one principle from two sides. A barrel is the outside face of a directory,
   and never its inside face.

   **A file inside `shared/src/` is exempt and must keep its deep paths.** A path through the barrels
   closes a cycle: `shared/src/types/index.ts` re-exports `feature-flag.types`, which imports
   `../constants/feature-flag.constants`. At the same time, `shared/src/constants/index.ts` re-exports
   `billing-flags.constants`, which imports `../types/billing.types`. `PACKAGE_API_ROOTS` in the script
   holds that exemption.

**To import from `shared/`, always use the barrel.** Write `from '@app/shared/constants'`, and never
`from '@app/shared/constants/auth.constants'`.

The two styles were both in use. The barrel won for two reasons. It makes `constants` consistent with
`types`. Also, the counter-argument was empty: the client bundle measures 846.90 kB raw with the deep
imports and 846.83 kB with the barrel, thus tree-shaking loses nothing.

A symbol that you can reach only by a deep path is a barrel that needs the export. It is not a deep
import to write.

This was a convention only, until rule 4 was added. By that time, 25 sites had moved away from it.
`shared/src/utils/` and `shared/src/enums/` have no barrel, and a full path still imports from them.
Rule 4 says nothing about a directory with no barrel.

The check is written in Node with no dependency, and it is not an ESLint rule. ESLint ignores a file
outside the directory it runs in, so the import rule of a workspace never sees `shared/`, and that
is exactly where the two largest barrels are. `npm run lint:shared` lints `shared/src` from the
repository root, but only with the base rules of `eslint.base.config.mjs`, which have no import rule.

The script carries a `--self-test` option. That option builds synthetic fixtures and fails if a
detector stops working. CI runs the self-test before the check itself.

`import-x/no-cycle` also runs in the three workspaces. Thus a cycle appears in the editor while a person
writes it, and not later in CI. That rule is the fast feedback loop. `check-imports.mjs` is the
enforcement, and it is the only one of the two that sees `shared/`. `server/` and `mock-server/`
exempt `**/*.entity.ts` for the TypeORM reason above, thus they agree with the script.

> **Do you change one of the two cycle rules?** Prove that it still detects a cycle. Write a
> throwaway two-file cycle in the `src/` directory of that workspace. Confirm that ESLint reports it.
> Then delete the two files. A green lint run is not evidence. The failure mode of this rule is
> silence, and for that reason the rule was inactive in the client for a long time.

### Git Hooks

A pre-commit hook, through [husky](https://typicode.github.io/husky/), runs **lint-staged** at each
commit. It applies auto-fix linting to the staged files only:

<!-- doc-inventory: table source=lint-staged -->

| Glob | Linter |
|------|--------|
| `client/{src,e2e}/**/*.ts` | ESLint (angular-eslint), then Prettier |
| `client/src/**/*.html` | ESLint (angular-eslint templates), then Prettier |
| `client/src/**/*.scss` | Stylelint, then Prettier |
| `{server/{src,test}/**/*.ts,server/scripts/**/*.{ts,mjs}}` | ESLint (@typescript-eslint), then Prettier |
| `scripts/*.mjs` | ESLint (the server config, as `npm run lint:scripts`), then Prettier |
| `mock-server/src/**/*.ts` | ESLint (@typescript-eslint), then Prettier |
| `client/{*.{ts,mjs},scripts/*.mjs}` | Prettier |
| `server/*.ts` | Prettier |
| `mock-server/*.ts` | Prettier |
| `shared/src/**/*.ts` | ESLint (`server/eslint.shared.config.ts`), then Prettier |
| `{.lintstagedrc.mjs,eslint.base.config.mjs,eslint.base.config.d.mts}` | Prettier |
| `**/*.md` | `scripts/check-doc-diagrams.mjs --fix`, then `scripts/check-doc-paths.mjs --fix` |

The Markdown entry aligns the comments of the text trees and writes the full file paths. A problem that these scripts cannot fix in a public doc stops the commit.

After lint-staged, `scripts/regenerate-staged.mjs` writes the generated files again and stages them. It
runs a generator only when an input of that generator is staged:

- `npm run graph`, for the source files, the Docker files and the workflows
- `npm run docs:api`, for the source files of the server, the shared source files and the route
  contracts
- `check-doc-inventory.mjs --fix`, for `.lintstagedrc.mjs`. It writes the table above. It does
  not change a wrong row that holds a note, and the commit stops
- `check-doc-links.mjs --fix`, for the docs of `docs/`. It writes the section links in all of them

When an input also has changes that are not staged, the script skips that generator and prints its
command. It does the same when `server/node_modules` is not installed. CI finds a file that is out of date.

`scripts/check-lint-staged.mjs` (CI) fails when a file that a lint or format gate reads matches no
glob of this table with the same tool, when an entry runs a linter fix after Prettier (the fix
would stay unformatted), or when ESLint gives it other rules from the repository root
(where the hook runs) than from its workspace. A config block with a relative `files` or `ignores`
pattern therefore has `basePath`.

A commit-msg hook (`client/.husky/commit-msg`) also runs **commitlint**. It enforces the
[Conventional Commits](https://www.conventionalcommits.org/) format. It also rejects a bare `@name`
mention in the subject or in the body. Refer to [Versioning](#versioning). Before the check, the hook
wraps each body line of more than 100 characters (`client/scripts/wrap-commit-body.mjs`). It does not
change the subject.

husky, lint-staged and commitlint are in the `client/` sub-package. An `npm install` inside `client/`
activates the git hooks through the `prepare` script.

## Testing

| Type | Tool | Scope |
|------|------|-------|
| Server unit tests | Jest | A `*.spec.ts` file beside its source file |
| Server E2E tests | Jest | A separate configuration in `test/`. The suites and their CI runs are in [Server tests](docs/server/testing.md) |
| Client unit tests | Vitest | A `*.spec.ts` file beside its source file. The runner options are in `client/vitest-base.config.mjs` |
| Client E2E tests | Playwright | The `e2e/` directory. It uses the mock-server with 4 parallel workers |
| Mock server | Express | The `mock-server/` directory. It gives a full API simulation with RBAC support. The parity specs in `mock-server/src/__tests__/` assert that its answers agree with the server |

The test output gives the current number of tests of each suite, so this file does not repeat it.

**Server E2E tests.** The settings, the skips and the CI runs of the suites are in
[Server tests](docs/server/testing.md).

## CI/CD

GitHub Actions runs on each push to `master` and on each pull request into `master`. The jobs of
`.github/workflows/ci.yml` are:

<!-- doc-inventory: table source=ci-jobs -->
| Job | Depends on | Steps | Artifacts | Timeout (min) |
|-----|-----------|-------|-----------|---------------|
| **Repo - Checks** | - | audit (high), lint, format:check, typecheck and the checks of the repository. The `run:` steps of `ci.yml` list each check | - | 10 |
| **Server - Tests & Build** | repo-checks | test:cov, build, migrations:run, E2E | Coverage report | 20 |
| **Server - Region topology** | repo-checks | build, migrations:run, then the region topology e2e suite with Redis and a second Postgres | - | 20 |
| **Pool - two nodes** | repo-checks | Build the server image, start a pool of two nodes behind the balancer, then the e2e suite through the balancer. Then a roll of both nodes, a Postgres failover and a Redis failover under load | - | 30 |
| **Mock Server** | - | audit (high), lint, format:check, typecheck, test | - | 10 |
| **Client** | - | audit (high), lint, format:check, typecheck, test:cov, build | Coverage report | 15 |
| **Client E2E** | mock-server | typecheck:e2e (after the mock-server install), ng build, then serve the static output, then Playwright Chromium with one retry. A test that passes only on its retry fails the job | HTML report, test results | 20 |
| **Docker Images** | - | Build the server image and the client image as the Deploy workflow does, with no push | - | 20 |

The `Docker Images` job exists because the Dockerfiles copy only some directories. A build input
outside them is present in the other jobs and absent in the image, so only an image build finds it.

Each job that starts a Docker Hub image pulls it with `scripts/pull-images.sh` before the step that
starts it. The script makes 3 attempts for each image. Thus one connection
reset of the registry does not fail the job.

In the `Repo - Checks` job, `check:i18n` validates that each `ErrorKeys` value exists in each client
i18n JSON file. `check:imports` runs repo-wide, after its own `--self-test`. `graph:check` fails when
`architecture/dependency-graph.md` differs from the import graph of the tree, or
`architecture/docker-graph.md` differs from the Docker files, or `architecture/system-model.json`
differs from the facts of the tree or holds a service, an id or key property or a queue name with
no class, or `architecture/README.md` or `architecture/likec4/system.c4` differs from the system
model, or the overview has a view over its readability budget: run
`npm run graph` from `server/` and
commit the files. Both commands also fail when an entity of the settings data source and an entity
of the regional data source import each other as a value (`import type` is allowed). They fail too
when a call between two services or an outside service has no row in its closed map. A server module
or a folder of `core` with no role in `SERVER_MODULES` of `server/scripts/system-model.mjs` fails
them as well. A role that names no folder also fails them. A `depends_on`
pair with no connection in a config file fails them as well. In that case, add a reader of the
config file to `server/scripts/docker-graph.mjs`.

Concurrency groups cancel a stale run when the pushes are rapid. The unit tests need no database and no
`.env` file, because each unit test runs against a mock. For the server e2e suites, CI starts Postgres,
Mailpit and Redis in containers (`.github/actions/start-server-e2e-services`).

Each job sets an explicit `timeout-minutes` value, which the table gives.

Without such a value a job takes the default of six hours. A hung step then uses six hours of runner
time before it fails. Each bound is several times the normal duration of its job, thus only a hang
reaches it.

Two steps in `Client E2E` carry their own smaller bounds. A job-level bound turns a stalled step into
a red check after 20 minutes with no test signal. The two steps are the Playwright browser install (5
minutes) and `playwright install-deps` (4 minutes). The second step also uses `continue-on-error`. It
adds font packages only, and their absence changes no assertion. Its duration depends on the Ubuntu
mirror and not on this repository.

Each image build that reads the GitHub Actions cache has a bound of 8 minutes, in `Docker Images` and
in the Deploy workflow. The import of the cache manifest can stall with no build step.
`npm run check:workflow-timeouts` (from `server/`) fails on a job or such a step with no bound.

A check script in `scripts/` or `server/scripts/` that reads a YAML file reads it with the `yaml`
package of `server/`. A read with regular expressions or split lines does not see a flow form, a
quoted value or a block scalar. `node scripts/check-yaml-reads.mjs` fails on a script that names a
YAML file and does not load the parser. A script names the file through a path in its code or
through a path constant that another script exports. A script that only searches the text has an entry in `KEPT`
with its reason.

The `audit (high)` step in `Repo - Checks`, `Mock Server` and `Client` runs `npm run audit:ci`. That script runs
`npm audit --json --omit=dev` in `scripts/audit-ci.mjs` and fails on a high or critical advisory.
An advisory with no fixed release can pass only through an entry of `security/accepted-risks.json`:
one advisory, its exact set of affected packages, a guard test and at most 30 days. A new or changed
entry needs the `accepted-risk` label on its pull request, which only a maintainer can set. The Trivy
scans read `.trivyignore.yaml`, which is generated from the same file, and a daily workflow
(`security-watch.yml`) opens an issue when a gate fails on `master`. When `npm audit` gives no usable
output, the watch reports "could not read `npm audit`" for the dev tree. `docs/design/architecture.md` describes
the rules.

The wrapper exists because `npm audit` sends a POST to the advisory endpoint of the registry, and the
fetch layer below it never retries a POST. Thus one 5xx answer from the registry makes the job red
with no source change.

The wrapper retries a maximum of 3 times, 15 s apart. It retries **only** when the output holds
`audit endpoint returned an error`. A true high-severity finding still fails on the first attempt.

Each attempt carries `--fetch-timeout=30000`. The default is 300 s, and `npm audit` asks two
endpoints, thus one degraded endpoint held a single attempt for 7 minutes on 2026-09-04 and the
ladder outlived the 10 minute budget of the job. A healthy call answers in about a second. The gate
stays fail closed: an endpoint the wrapper cannot reach after 3 attempts makes the build red, and
never a silent pass.

Every `npm ci` in the workflow carries `--no-audit`. The audit that npm runs at the end of an
install only prints its findings: in the same run it reported 3 high and the step exited 0. The
repository holds no `.npmrc`, thus no `audit-level` is set anywhere that could make it fail. It was
a second request to the registry for a verdict that gates nothing.

## Versioning

- The three workspaces share one version. Refer to `package.json`.
- `client/scripts/version.mjs` makes `client/src/environments/version.ts` automatically before each build,
  start and test.
- `npm run release`, from `client/`, increases the version in each `package.json` file. It makes
  `CHANGELOG.md` and a git tag.
- commitlint and the husky `commit-msg` hook enforce Conventional Commits.
- A bare `@name` in a commit subject becomes a GitHub user mention in `CHANGELOG.md` and on the
  release page. It gives credit to an unrelated account. Write a code identifier in backticks, for
  example `` `@Authorize` ``. commitlint rejects the bare form.
  `client/scripts/at-mentions.mjs` escapes a name that gets past the hook. It does this at the
  changelog generation (`postchangelog`) and again before the release body is published.

In `client/`, `client/scripts/version.mjs` makes the version string at build time, at start time and at test time. The
script does three steps:

1. It reads `version` from `client/package.json`.
2. It gets the short git hash with `git rev-parse --short HEAD`.
3. It writes `client/src/environments/version.ts`, which is in `.gitignore`:

```typescript
export const APP_VERSION = '0.1.0';
export const BUILD_HASH = 'abc1234';
```

`HeaderComponent` imports these values. It shows them as a `MatTooltip` on the application name in
the toolbar. The name comes from `environment.appName`.

To make a new release, run these commands in `client/`:

```bash
npm run release    # bumps client + server + mock-server package.json, writes
                   # repo CHANGELOG.md, tags commit
git push --follow-tags
```
