# Testing

The client has two test suites: unit tests with Vitest and end-to-end tests with Playwright.

## Unit Tests (Vitest)

- Builder: `@angular/build:unit-test`
- Environment: jsdom
- Setup file: `client/src/test-setup.ts`, which holds the matchMedia polyfill
- Pattern: a `*.spec.ts` file stays beside its source file

**Runner configuration.** `client/vitest-base.config.mjs` holds the Vitest options that the builder does not
give. The `test` target refers to it through the `runnerConfig` option.

The file sets `testTimeout: 15000`. A TestBed spec pays the JIT compile cost of its component in its
first test. The slowest specs measure 2.9 s to 3.6 s on an idle machine. They measure 4.0 s to 6.2 s
when the workers compete for the CPU. Thus the Vitest default of 5000 ms failed each slow file that
lost the CPU race, and passed the same file on the next run. Vitest itself uses 15000 in browser
mode. `client/src/vitest-runner-config.spec.ts` asserts the increased value, thus the wiring cannot regress
silently.

**Test mocks.** A partial mock uses the type of the real object, or a scoped `// @ts-expect-error`. A
`no-restricted-syntax` ESLint rule bans an `as unknown as T` double cast. The selector is appended to
the array in `client/eslint.config.mjs`, because a flat configuration replaces the rule options and does not
merge them.

**Value of a test.** A defect of the product must make each test fail. The same ESLint rule refuses a
test that only asks if a component or a field exists, in each workspace. A test of what the page shows
or hides for a condition is correct.

```bash
npm test
```

## E2E Tests (Playwright)

- Browser: Chromium
- **API testing.** The tests use the in-memory Express mock-server with isolation for each worker.
  They do not intercept the routes.

A worker-scoped fixture starts Express on a dynamic port through `listenOnUnblockedPort()`
(`mock-server/src/utils/listen.ts`). A test-scoped fixture resets the state.

The helper binds again when the OS gives a port on the WHATWG bad-port list. That list holds 6665 to
6669, 6679, 6697, 10080 and other values. The `fetch` function of Node refuses such a port with the
message `bad port`. Chromium refuses it with `ERR_UNSAFE_PORT`. Thus a worker with such a port failed each
request with an error that named no port.

`page.route(/\/api\//)` intercepts an API call and rewrites the URL to the mock-server port of the
worker.

**E2E web server.** Each `test:e2e*` script builds the client first (a `pre` hook runs
`npm run build:e2e`). Then Playwright serves the built output with `serve -s dist/e2e/browser`, locally
and in CI. The server listens on port 14200, and `E2E_PORT` sets another port. The port and the folder
belong to the e2e only. Thus the suite can run beside `npm start` on port 4200 and beside
`npm run build`, which writes `dist/client`. The
`page.route` above makes Playwright intercept every request of the page, not only the API calls. Under
`ng serve`, one full page load is several hundred unbundled module requests, and in a full parallel run
some of them stall for 4 s to 5 s, so a lazy route renders nothing. Measured on one machine: one full
run on `ng serve` had 20 such stalls in 10.4 min; two full runs on the build had 0 stalls in 4.8 and
4.1 min. Set `E2E_DEV_SERVER=1` to run against `ng serve` for a debugging session. Only that mode reuses
a server that is already on the port.

The static server sends the `Content-Security-Policy` header of `client/nginx.conf`
(`client/e2e/production-csp.ts`), and each test fails on a policy violation of its pages
(`cspViolations` in `client/e2e/fixtures/base.fixture.ts`). Thus a change that needs `'unsafe-eval'`,
an inline script or a new origin fails the e2e and not production. The `ng serve` mode sends no policy.

Seed data: 5 well-known users and 65 users from faker, thus 70 users in total. The credentials are
`admin@example.com / Password1` for the administrator and `user@example.com / Password1` for the
user.

Each seed id is a UUID. This agrees with the `ParseUUIDPipe` that the server puts on each id path
parameter. To address a seed row, use `mockId('user-1')` (`client/e2e/fixtures/ids.ts`) and not a literal
id. The mock answers a malformed id with a 400, and the server does the same.

The fixtures in `client/e2e/fixtures/` are modular. The lint refuses an export of a fixture that no
e2e file imports (`import-x/no-unused-modules`):

- `base.fixture.ts` holds the `_mockServer` (MockServerApi) fixture and the `_workerMockServer`
  fixture. It also re-exports each other module.
- `jwt.utils.ts` holds `createValidJwt`, which makes a JWT that does not expire.
- `mock-data.ts` holds the `MockUser` type, `defaultUser`, and the re-exported factories
  `createMockUser` and `createOAuthAccount`.
- `helpers.ts` holds `loginViaApi()`, `loginViaUiKeepSse()`, `openedDialog()` and `routeApiToMockServer()`.
  `expectNoSidewaysScroll()` checks 375 px, 768 px and 1366 px in the two themes. The page scrolls in the
  sidenav container, so the lint refuses a check of the root element. The function also measures an open
  dialog and the block around each table.
  `loginViaApi()` signs in with `POST /auth/login` from the request context of the page, writes the
  persisted user (`auth_user`) and opens `/profile` once. It waits until the profile heading is
  visible and the `/auth/sessions` and `/auth/oauth/accounts` responses arrive. A list request that
  arrives after a test ends the access tokens starts a refresh, and the next navigation drops its
  response: the session ends. Thus a test that holds or aborts one of these two requests adds its
  route after `loginViaApi()`. It does not fill the login form: one app bootstrap instead of two or three keeps a test
  inside its budget on a loaded machine. A test of the login form fills the form itself.
  `loginViaUiKeepSse()` fills the login form, stays on the landing page and waits for the
  `/auth/permissions` response.
  Use it when a test keeps a true SSE stream open. No test waits for `networkidle`: an open request
  can keep that wait from settling, and ESLint refuses it in `client/e2e/`. Wait for page content with a web
  assertion.
  `base.fixture` applies the `/api` redirect and the SSE stub to the fixture page. A Playwright route
  applies to one page, thus a test that opens a second tab must apply `routeApiToMockServer()` to
  that tab.
- `pending-requests.ts` records each `/api` request when the page sends it, and marks it when the
  route handler of `routeApiToMockServer()` runs. When a test fails, `base.fixture` attaches
  `pending-api-requests.json`: each `/api` request that got no response, with `routeHandlerRan`,
  `routeDelayMs`, `reachedMockServer` and `documentStartedAfterRequest`. `routeHandlerRan: false`
  means that the driver did not give the request to the route handler, or that a route of the test
  took it and did not answer. A request with `documentStartedAfterRequest: true` is a request of an
  older document that a navigation cancelled. Playwright sends no `requestfailed` event for it,
  thus it shows status `-1` in the trace and is not a stall.

**Wait for a dialog with `openedDialog(page)` before each keyboard operation.** Do not use
`expect(getByRole('dialog')).toBeVisible()`. A dialog becomes visible approximately 150 ms before it
is safe to type into it. `MatDialog` starts its focus trap at the end of the open animation, and then
focuses the first tabbable element. The Playwright `fill()` method is two round trips: an in-page
`select()` and `focus()`, and then a separate `Input.insertText` to the element that holds the focus.
If the trap starts between the two trips, the text goes to the first field. The intended field then
stays empty and shows a required error. Measurement on the Add Action dialog: 3 of 98 fills were
incorrect without the wait, and 0 of 98 were incorrect with it.

Test structure: the tests are in one directory for each module, that is `client/e2e/auth/`, `client/e2e/users/` and
`client/e2e/admin/`.

**Accessibility.** `client/e2e/a11y.spec.ts` runs `@axe-core/playwright` (WCAG 2.1 AA) against each major
route. `client/e2e/keyboard-nav.spec.ts` verifies the keyboard-only flows: login, sidenav, user edit and the
focus trap of a dialog. The a11y file sets its own `timeout: 60_000` through
`test.describe.configure`. An axe scan is CPU-bound and competes with the other three workers. The
same scan takes approximately 9 s with one worker, and 21 s to 30 s in a full parallel run. The users
list is the heaviest page, and it repeatedly came near to the default limit of 30 s.

A scan sees a loading spinner only when it runs before the data arrives, so the a11y suite cannot
guard spinners reliably. `check:spinner-labels` (`client/scripts/check-spinner-labels.mjs`, part of
`npm run lint`) fails when a `<mat-spinner>` or `<mat-progress-spinner>` opening tag has no
`aria-label`, `[attr.aria-label]` or `aria-hidden`. The spinner renders `role="progressbar"`, and
axe rule `aria-progressbar-name` requires a name for it. Use `[attr.aria-label]="t('common.loading')"`.

The same check holds the loading state of a button. A button shows a request in progress with the
Material progress indicator: `[showProgress]` on the button and a `<mat-spinner progressIndicator
aria-hidden="true">` child, with `[attr.aria-busy]` and an `[attr.aria-label]` that names the state.
The busy value appears in `[disabled]` only as `!value`, so the busy button keeps its focus. A second
press does nothing because the form refuses it: the form uses `submission: { action }` of signal
forms, the button submits it (`[formRoot]`, or `submit()` from a handler), and the button reads
`form().submitting()`. `submitRequest()` (`client/src/app/shared/utils/submit-request.utils.ts`) runs an
`Observable` request as that action. Its `refusal` option names a field and the error keys that refuse
the value of that field, for example a taken email address. The error shows below that field, the field
gets the focus, and an edit of the field removes the error. Any other refusal goes to the `error`
callback and shows in the general line of the form. A refusal also goes there when the user changed
the field during the request, because it is not about the new value. Some refusals depend on more than
one field: the server refuses a password that contains the name. `HeldRefusal`
(`client/src/app/shared/forms/held-refusal.ts`) keeps such an error only until one of these fields
changes. A change during the request sends the refusal to the general line here too. A button with no
form keeps a check of its busy signal in the
handler. The check fails on a spinner placed by hand in a button, on a `[showProgress]` button with
no indicator or no `aria-busy`, and on a `[disabled]` that the busy value turns on.

**Live RBAC and authentication regression net.** The suite holds these specs:

- refresh-token reuse detection, and a lost rotation response that signs out only its own device (`refresh-token-reuse.spec.ts`)
- a role assignment signs the user out with the return URL (`role-change-sign-out.spec.ts`)
- an administrator on `/admin` goes to `/forbidden` (`client/e2e/admin/admin-panel-permission-loss.spec.ts`)
- a reactive 401 causes a refresh and a retry (`reactive-token-refresh.spec.ts`)
- logout and then the browser Back button (`logout-back-button.spec.ts`)
- a sign-out on one device leaves a second device signed in (`per-device-logout.spec.ts`)
- a device ended from the sessions card is signed out on its next load, and the card offers to end
  the other devices after two-factor is turned on (`active-sessions.spec.ts`)
- a logout in one tab ends the session in a second tab of the same context
  (`cross-tab-logout.spec.ts`). The observing tab stays on `/profile`. A list page continues to send
  cursor requests, and the jwt interceptor sends the first 401 to `/login` with or without the
  listener.
- OAuth safety for the last provider (`oauth-unlink-last-provider.spec.ts`). The unlink demands a
  step-up, so the account reaches that refusal on the load that follows a provider round trip
- the step-up on a provider link (`oauth-link-step-up.spec.ts`) and on a provider unlink
  (`oauth-unlink-step-up.spec.ts`): the password prompt, a refused password, the round trip an
  account with no password takes, and the operation the proof is bound to
- a wire-contract assertion that `auth_user.roles` is a `RoleResponse[]`
  (`post-login-admin-badge.spec.ts`)
- an OAuth sign-in completes the session, thus a guarded return URL activates and does not go to
  `/forbidden` (`oauth-callback-session.spec.ts`)
- a feature-flag toggle propagates through SSE (`client/e2e/admin/feature-flags.spec.ts`)
- a conditional `update:User` grant decides on the loaded record, not on the id in the URL
  (`client/e2e/users/users-edit.spec.ts`). An ownership grant admits the owner of the record on
  `/users/<own-id>/edit`. The seeded `user` role, which cannot read another record, goes to
  `/forbidden` (`client/e2e/auth/guarded-routes.spec.ts`). A `fieldMatch` grant on `name` opens the form of the John Smith record and sends
  the Jane Doe record back to its detail page with the notice "You cannot edit this user"
- an administrator resets the two-factor enrolment of an enrolled user from the edit page, with
  the administrator's own password in the dialog. That user then signs in with the password
  alone. A wrong password leaves the factor on (`client/e2e/users/users-mfa-reset.spec.ts`)

**Design-token regression net.** `client/e2e/visual/m3-colors.spec.ts` asserts that each destructive utility
resolves to `--mat-sys-error`. `client/e2e/visual/sidenav-width.spec.ts` asserts that the drawer, the rail
and the content offset resolve to the `--nav-width-*` custom properties. An undeclared token collapses
the layout silently. `client/e2e/visual/form-layout.spec.ts` compares each form with the
[UI standard](./ui-standard.md), and `client/e2e/visual/long-text.spec.ts` does this for long values.
`client/e2e/visual/screen-states.spec.ts` checks the states that a plain visit does not show.

**Coverage.** The Playwright tests cover auth, users, admin, billing, notifications, a11y,
keyboard and visual. The Vitest unit tests cover login, register and profile.
The profile tests include the self-service email change, which shares one submit with the name edit
and the password edit. An account created through a provider holds no password. When it carries an
authenticator, the profile form, the providers card and the sessions card ask for a code instead, and
nothing leaves the app; a new password and a new email in one submit are refused, because one code
opens one request. Without an authenticator the profile page shows a notice naming that provider in
place of the current-password field, and the email change, the first password, the two-factor
enrolment and a new provider link all leave for the provider and resume when the callback returns
with `?reauth=ok`.
The email change carries its pending address across the round trip; the first password carries only a
marker, because a credential must not sit in web storage, so the page asks for the password again on
return. The enrolment carries a marker too, and the card asks for its secret on the return load. A link
carries the name of the provider the user asked for, and the page starts the link trip on the return
load. Each path names its own step-up operation, so a trip taken for one authorizes nothing else.
Seventeen Playwright tests cover the four paths, with the proof seeded through
`POST /__control/reauth-proof`, because both provider halves of the mock stay 501 stubs. One of them
covers the refusal: a step-up that ends at the provider returns to `/profile?oauth_error=reauth_failed`,
and the page reports that nothing was changed.
An account that holds a password answers a prompt on the "Connect" control instead of leaving.
The session tests carry a control route of their own. `POST /__control/age-session` moves the start
of each live session of a user back, thus the next refresh of that session reads as past the absolute
cap. It stands in for a 30-day wait, the same way `POST /__control/expire-token` stands in for the
deadline of a mailed token.
The region tests open a region with `PUT /api/v1/admin/regions/:region` on each mock instance that
the client reads, because each instance keeps a registry of its own. `setPublic` of
`client/e2e/fixtures/regions.fixture.ts` sends these calls.
The two-factor tests carry one more control route. A code is single use on the server and on the
mock, and the mock answers one fixed code, so a test that must present that code a second time
calls `POST /__control/totp-ledger` to clear the recorded step. It stands in for the wait a real
authenticator imposes, without a 30-second sleep in the run. The card also replaces the recovery
set on request: it asks for the same step-up the disable path asks for, then shows the new codes in
the panel the enrolment ends on. The mock answers that route with a second fixed set, so one test
can watch a code of the first set stop working and a code of the second set sign the account in. One
more test drives the per-account brake on the code step: it presents five wrong codes, reads the
locked message off the screen, which also proves the server key resolves to text and not to a raw dot
path, and then signs in with a recovery code, because that route stays open while the brake holds. The
step-up code carries its own brake on the server, under a separate namespace and a separate key,
`errors.auth.mfaStepUpLocked`. The card needs no branch for it: the panel reports the 423 through
`NotifyService.error`, which is the shared `parseHttpErrorMessage` funnel every server error takes,
and both language files carry the key. The step-up password carries a third brake, under the key
`errors.auth.stepUpLocked`, and it reaches the screen the same way: every screen that asks for
`currentPassword` already sends the whole `HttpErrorResponse` through that funnel, so the new 423
needs no client branch and only the two translations.
The unit tests also cover session restore, cross-tab logout, lockout, email
verification, and password reset with a password confirmation. They cover the users list, detail, edit
and search. This includes the email-change confirmation dialog of the administrator and the
soft-delete and restore flow. They also cover the administration of roles, resources and feature
flags, the effective-permissions preview, and the automatic redirect of the admin panel when the
session loses its permissions. The a11y audit and the keyboard navigation have tests. The error
translation tests verify the `errorKey` to Transloco sequence for login, for register and for the
snackbar of the global interceptor.

- Workers: 4. They run fully in parallel, and each worker has its own mock-server instance on a
  dynamic port.
- Web server: Playwright serves the built `client/dist/e2e/browser/`, which starts in seconds. `webServer.timeout` is
  180 s for the `E2E_DEV_SERVER=1` mode. A first `ng serve` with an empty `client/.angular/cache`
  can take more than the Playwright default of 60 s on a slow or loaded machine.

```bash
npm run test:e2e           # Build, then headless
npm run test:e2e:ui        # Build, then interactive UI
```
