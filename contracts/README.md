# API route contracts

`routes.json` is a thin index holding the manifest `version` (kept in sync with
the server package version by the release process) and a description.

The actual route entries live in **per-feature files** under `routes/`, one file
per server module:

| File | Server module |
|------|---------------|
| `contracts/routes/health.json` | `server/src/modules/core/health` |
| `contracts/routes/config.json` | `server/src/modules/core/region-registry` (region config controller) |
| `contracts/routes/regions.json` | `server/src/modules/core/region-registry` (regions admin controller) |
| `contracts/routes/auth.json` | `auth` (auth controller + captcha) |
| `contracts/routes/oauth.json` | `auth` (oauth controller) |
| `contracts/routes/users.json` | `users` |
| `contracts/routes/roles.json` | `auth` (roles controller) |
| `contracts/routes/rbac.json` | `auth` (rbac controller) |
| `contracts/routes/notifications.json` | `notifications` |
| `contracts/routes/feature-flags.json` | `feature-flags` |
| `contracts/routes/error-tracking.json` | `error-tracking` (admin controller and browser reports) |
| `contracts/routes/billing.json` | `billing` (user + plans + webhooks) |
| `contracts/routes/billing-admin.json` | `billing` (admin controller) |

Each file is `{ "routes": [{ "method", "path", "expectedStatus", "policy" }, ...] }`.
An entry can also carry `"noSuccessScenario": "<reason>"` (see the request
scenarios below).

## One loader and one schema

`shared/src/utils/route-contracts.ts` is the one loader of `contracts/routes/*.json`
(`loadRouteContracts`, `loadRouteContractFiles`), and every consumer below uses
it. It checks each file before it returns, and throws with every problem:

- a key that the schema does not know, in a file, an entry or a `policy`;
- `method` outside `GET`, `POST`, `PUT`, `PATCH`, `DELETE`; a `path` that is not
  `/api/...`; an `expectedStatus` that is not an HTTP status;
- an `access` that is not a keyword or permissions joined by ` & `; a `writes`
  that is not one `action:Subject`; a `policy` flag that is not a boolean;
- the same `METHOD path` in two entries;
- a `writes` permission that the `access` of no route checks (a typo such as
  `update:Biling` would otherwise form its own group and pass rule 2).

The checks come from `shared/src/utils/contract-schema.ts`, which the request
scenarios use too: one check for each field of each contract type, so a new
field with no check does not compile. `npm run check:route-policy -- --self-test`
breaks one field of a valid file for each schema rule.

## Access policy (`policy`)

Each route states its access policy. The decorators of the handler and of its
class must equal it, and so must the gate of the mock-server route.

```json
"policy": {
  "access": "update:Profile",
  "writes": "update:Profile",
  "stepUp": false,
  "countFailuresOnlyWhenBody": true,
  "skipMfaEnrolmentGate": true,
  "throttle": ["login-long-window"]
}
```

- `access`: `public` (`@Public`), `optional` (`@OptionalAuth`), `signed-in`
  (no decorator: the global JWT guard), or `<action>:<Subject>` (`@Authorize`).
  The mock route has no guard, `authGuard`, or
  `permissionGuard('<action>', '<Subject>')`.
- `writes`: the `<action>:<Subject>` of the records that the route changes.
  `Profile` is the own account of the caller. It is `null` for a read, and for
  a route that changes only sign-in, sign-out, token or own-billing state.
  Routes with the same `writes` must have the same `access`. A route that has a
  reason to differ carries `"accessExempt": "<reason>"`.
- `stepUp`: the handler has `@StepUpRoute`. A handler whose body is
  `StepUpFactorsDto` or `MfaSetupDto` must have it.
- `countFailuresOnlyWhenBody`: `@CountFailuresOnlyWhenBody` or `@StepUpRoute`.
- `skipMfaEnrolmentGate`: `@SkipMfaEnrolmentGate`. The mock passes
  `{ skipMfaEnrolmentGate: true }` to `permissionGuard`.
- `throttle`: the sorted throttler names that `@Throttle` or `@StepUpRoute`
  set, `"skip"` for `@SkipThrottle`, or `null`.

## How it's consumed

The loader globs `contracts/routes/*.json` and flattens every `routes` array, so there is
no list of modules to maintain. **Adding a feature = drop a new `contracts/routes/<feature>.json`.**

- `server/scripts/check-routes.ts` (`npm run check:routes`) — verifies the manifest
  matches the routes extracted from server controllers, and that `version` matches
  `server/package.json`.
- `server/scripts/check-route-policy.ts` (`npm run check:route-policy`) — verifies
  each `policy` against the decorators and the mock-server gate, as described
  above. `--self-test` runs the four rules and the schema rules against planted
  fixtures.
- `server/test/check-auth-coverage.e2e-spec.ts` — asserts every `expectedStatus: 401`
  route actually returns 401 unauthenticated.
- `mock-server/src/__tests__/contract.spec.ts` — asserts the mock server returns each
  declared `expectedStatus`.

## Request scenarios (`scenarios/`)

`contracts/scenarios/<feature>.json` holds request scenarios for the routes of
`contracts/routes/<feature>.json`. A scenario is one request (or the same request sent
`repeat` times), the account that sends it and the state before it, and the
expected status, `errorKey` and audit actions:

```json
{ "scenarios": [{
  "name": "the current password ends the other sessions",
  "route": "DELETE /api/v1/auth/sessions",
  "actor": "user", "auth": "bearer", "state": ["second-session"],
  "body": { "currentPassword": "$password" },
  "expect": { "status": 200, "errorKey": null, "audit": ["SESSION_REVOKE"] }
}] }
```

- `route` is one entry of `contracts/routes/<feature>.json`. `path` replaces its path
  when the entry holds a sample id (`/api/v1/auth/sessions/$otherSessionId`).
- `actor`, `target` and `state` name fixtures from closed lists, and a string
  that is exactly a placeholder (`$email`, `$password`, `$code` ...) gets its
  value at run time. The lists, their meaning and the loader are in
  `shared/src/utils/request-scenarios.ts`.
- `headers` holds request headers, for example `{ "If-Match": "\"1\"" }`. A
  header value that is exactly a placeholder gets its value too.
- `audit` is the full list of the rows that the requests write and that name
  an account of the scenario. An empty list is a statement: no row. The runners
  compare the list in any order. An entry is an action (`"SESSION_REVOKE"`) or
  a row `{ "action": ..., "reason": ..., "target": "actor" | "none" }`, which
  also compares `details.reason` (or `null`) and whether the target of the row
  is the actor. All entries of one scenario have the same form.
- Each runner also checks the origin of each audit row of the scenario
  (`auditRowOriginProblems`). The `requestId` of the row must be the
  `X-Request-Id` of one answer, and the row must have an `ipAddress`.
- The sign-in state matrix: each route of `SIGN_IN_ROUTES` (password, refresh,
  provider exchange, code and recovery code) has a scenario for each account
  state of `ACCOUNT_STATES` (deactivated, soft-deleted, revoked, locked, not
  verified, no password). An account state is a `state` fixture, and it goes
  after the fixtures that sign the actor in, for example
  `["mfa-challenge", "revoked-actor"]`. A scenario on a sign-in route with a
  status of 400 or more states its rows as `{ action, reason, target }`, and
  each reason is a value of `SIGN_IN_REFUSAL_REASONS`
  (`shared/src/constants/auth.constants.ts`). The provider callback, link and
  step-up cannot run on the mock, so `server/test/sign-in-state-matrix.e2e-spec.ts`
  runs them against the same states and the same vocabulary.
- `expect.earlier` is the answer of each request before the last, when it is
  not the same as the last one.
- The loader checks each scenario against one schema (`scenarioErrors` in
  `shared/src/utils/request-scenarios.ts`) before a runner starts, and
  `npm run check:scenarios` runs the same check. A key that the schema does
  not know fails. A value from a closed list must be in its list: `actor`,
  `target`, `state`, `auth`, each placeholder, `errorKey` (a key of
  `ERROR_STATUS`), each audit action (`AuditAction`) and each audit `target`.
  An answer with an `errorKey` has the status of that key in `ERROR_STATUS`,
  in `expect` and in `expect.earlier`. A new field of the scenario types needs
  its check in the schema, or `shared/` does not compile.

Consumers:

- `server/test/scenarios.e2e-spec.ts` runs every scenario against the real
  server and the real database.
- `mock-server/src/__tests__/scenarios.spec.ts` runs the same files against the
  mock server. A difference between the two servers fails one of the two runs.
- `server/scripts/check-scenarios.ts` (`npm run check:scenarios`) fails when a
  POST, PUT, PATCH or DELETE route of a route file has no scenario with a status
  below 400, unless the route entry carries `"noSuccessScenario": "<reason>"`,
  and when a scenario names a route that its route file does not hold. The
  routes in its `PENDING_ROUTES` list have no scenario yet. Since 2026-10-30 the
  list is empty: each such route has a success scenario. A listed route that
  has a scenario or that no route file holds fails the check, and so does a new
  route that is not listed. CI runs the check as
  `npm run check:scenarios -- --base origin/master`: a listed route also fails
  when it is not a route with no success scenario on `master`, so a change
  cannot add a route to the list and the list can only get shorter. The check
  also fails on a pair of the sign-in state matrix with no scenario, on a
  refused sign-in whose rows are actions only, and on a reason that is not in
  `SIGN_IN_REFUSAL_REASONS`. CI runs
  `npm run check:scenarios -- --self-test` before the check.

Rate limiting is an allowed difference between the server and the mock, so a
scenario does not depend on a 429. Each server scenario starts with a full rate
limit budget.

When adding or removing a server endpoint, update the matching `contracts/routes/<feature>.json`
with `expectedStatus: 401` for an authenticated endpoint (`npm run check:routes` checks it). The new route
must also exist in `mock-server/` and return its declared status in the same change.
