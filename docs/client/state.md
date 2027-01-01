# State Management

The project uses the NgRx Signal Store (`@ngrx/signals`).

## AuthStore

`AuthStore` uses `providedIn: 'root'`. It is a pure state container and has no `HttpClient`
dependency.

State:

- `accessToken` is an in-memory signal. The app never persists it.
- `user` goes to `localStorage` with the key `auth_user`, for the detection of a page reload. The
  app reads the value back through the `isPersistedUser` guard in `client/src/app/features/auth/store/storage-guards.ts`. Thus
  the app ignores a stale or malformed entry. It then starts in the logged-out state. It does not
  show a partial user.
- `region` is the data region whose API holds the session. It goes to `localStorage` with the key
  `auth_region`, beside `auth_user`, and a missing or unknown value is the home region. The
  `regionInterceptor` sends each `/api/` call of a region with an `apiSubdomain` (the shared
  region constants) to `<apiSubdomain>.<SPA host>` with `withCredentials`, so the refresh after a
  reload reaches the host that holds the refresh cookie. A mailed link names the region of the
  pool that holds its token (`?token=...&region=...`). The verification, email-change and reset
  pages read it with `linkRegion`. No value is the home region. A value that is not a region of
  the code is refused. These pages send the call with `API_REGION_HTTP_CONTEXT_TOKEN`
  (`client/src/app/core/context-tokens/api-region.ts`). When that region is not the region of the session, the
  interceptor removes the bearer token. A registration goes the same way to the pool of the
  region of the declared country, but only while `publicRegions` of `GET /config/region` lists
  that region (`RegionConfigService.registrationRegion`); else, and when the read fails, it goes
  to the home pool, which refuses a country of another region with its own key. A provider round
  trip stores the region of its start in the OAuth intent (`oauth_intent` in `sessionStorage`,
  written by `AuthService.startOAuth`), and the callback page sets it with `setSignInRegion`
  (no effect while a session exists), so the exchange, the second factor, the country form and
  the new session use the host that holds the OAuth cookies. A failed callback sets the home region
  again. The country form of a provider sign-up reads the region of the country as the
  registration does; for another region than the round trip, the callback page sets that region
  and starts the round trip again on its host (`startOAuth` with the provider of the intent and
  the declared country, which the next form shows already).
  A flow with no session that names an account (the sign-in, the resend of the verification
  mail, the OAuth sign-in, the forgot-password request) takes its region from
  `nxs-sign-in-region` on `/login` and `/forgot-password` (`SignInRegionService`). It shows only
  while `publicRegions` lists more than one region; the registry is read from the home API
  (`RegionConfigService.publicRegions`). The preset is the region that this browser chose last
  (`sign_in_region` in `localStorage`, kept by the session teardown, and written after a
  registration with the region of the new account), else the region of the country of the browser
  languages, else the home region, each only while it is public. The service sets it with
  `setSignInRegion`, so the calls of the page go to its host. The submit and provider buttons
  stay disabled while the registry loads (`SignInRegionService.pending`), so no request goes home
  before the preset.
  `client/nginx.conf` allows each such host in `connect-src`, and `npm run check:regions` refuses a missing one. The e2e fixture
  `client/e2e/fixtures/regions.fixture.ts` runs the SPA on `nexus.localhost` and one mock instance for
  each such region on its host.
- `ability` is an `AppAbility` or `null`.
- `mfaMandatory` is the server policy from `GET /auth/permissions`. It is true when the account
  holds a super role and the deployment demands a second factor from such an account. The app never
  persists it: a stale copy would gate a session the server admits, or open one it refuses.

Computed signals: `isAuthenticated` (an access token is present), `user`, `roles`, and
`mustEnrolMfa` (`mfaMandatory` and a profile that carries no factor). Every permission guard reads
`mustEnrolMfa` and redirects to `/profile`, where the enrolment card is.

Methods: `hasPermissions(check)`, `setRules(rules)`, `setMfaMandatory(flag)`, `hasPersistedUser()`,
`saveAuthResponse()` and `clearSession()`.

`hasPermissions(check)` accepts one check or an array of checks. **An empty array denies access.**
Without this rule, `[].every()` gives access to all callers. The method reads the ability signal
before that exit, thus a caller that reacts to the signal keeps its subscription.

For an actor without `manage all`, `setRules` adds one deny rule after the server rules: `update`
and `delete` on a `User` whose `roles` hold one with `isSuper`. It mirrors the server rule
`assertNotSuperTarget`. Thus the Edit, Delete and Restore controls of a super account are hidden or
disabled for such an actor, and `UserEditComponent` sends a direct visit back to the detail page with
a notice. A type-level check such as `{ action: 'update', subject: 'User' }` is not affected.

On the editor's own record, `UserEditComponent` hides the moderation controls, shows the email as
text instead of a field, hides the new-password field and links to `/profile`. The server refuses those fields
there (`errors.users.moderationSelf`, `errors.users.credentialSelf`).

Each RBAC check must use `hasPermissions`. Never compare a role name with the `'admin'` literal. For
a rare display-only label, use `SYSTEM_ROLES.ADMIN` from `@app/shared/constants`.

## CaptchaService

`CaptchaService` uses `providedIn: 'root'`. It reads `/api/v1/auth/captcha-config` one time for
each region and keeps the promise: `loadConfig(region)` asks the pool of that region, the region of
the session by default, because each pool checks the tokens of its own keys. The registration page
passes the region of the pool that asked for the captcha to `CaptchaWidgetComponent` (`region`
input), and drops the token when the next attempt goes to another region. It also injects the Cloudflare Turnstile script on demand
from `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit`. It supplies
`loadConfig()` and `loadScript()` to `CaptchaWidgetComponent`.

**Neither method keeps a failure in the cache.** A failed configuration read rejects and removes the
in-flight promise. Thus the next widget retries the read. A cached `enabled: false` fallback would
keep the captcha off for the full tab. The server would then continue to answer `CAPTCHA_REQUIRED`
to a widget that can no longer get a site key.

A failed script load also removes the cached promise. The dead `<script>` element goes out of the
DOM, because an element that gave one `error` event never gives a second event. Thus a retry must
append a new element. `CaptchaWidgetComponent` shows `status: 'loadFailed'` with a "Retry" button after
each of the two rejections. The button calls the two methods again.

## AuthService

`AuthService` uses `providedIn: 'root'`. It owns the HTTP operations: login, register, logout,
refresh, profile, the OAuth accounts and `fetchPermissions(): Promise<void>`.

`register(data, captchaToken?)` and `forgotPassword(email, captchaToken?)` accept an optional
Turnstile token. If the caller supplies the token, the method puts it in the body.

`login()` uses `switchMap` and waits for `fetchPermissions()` before it emits. Thus the permissions
are available before the route guards run.

`refreshTokens()` sends a POST with an empty body. The browser sends the `refresh_token` HttpOnly
cookie automatically. The app cannot abort this request, because the promise inside the Web Locks
callback owns it. Thus `TokenService.cancelRefresh()` increases a session epoch instead. A response
that arrives after a logout, a forced logout or a `session_invalidated` push resolves to `null`. Such
a response never writes the session back.

`logout()` does a refresh first when the in-memory access token has expired. A tab that slept through
the lifetime of its token wakes in that state. The refresh is necessary because `POST /auth/logout`
uses the JWT guard, and the interceptor does not apply its refresh-and-retry to that route. A POST
with a stale token answers 401. The refresh token then stays live on the server behind a logged-out
UI. If the refresh fails, the session is already invalid, and the code continues to the local
teardown.

A refresh can also be refused for the age of the session. The server caps the absolute lifetime of
one session at `SESSION_ABSOLUTE_MAX_MS`, which is 30 days by default, and a rotation does not extend
it. Past that bound `POST /auth/refresh-token` answers 401 `errors.auth.sessionExpired`. That route is
in `AUTH_EXCLUDED_URLS`, thus the interceptor does not retry it, and the failed refresh runs
`TokenService.forceLogout`. The person lands on the login page, and no client branch is specific to
this refusal. `session-absolute-lifetime.spec.ts` drives the flow against the mock through
`POST /__control/age-session`, because no test can wait 30 days out.

An open tab also ends its session after `SESSION_IDLE_TIMEOUT_MS` (30 minutes) without user input.
`IdleTimeoutService` listens for `pointerdown`, `keydown`, `wheel` and `touchstart` outside the
Angular zone. It writes the time of the last input to the `auth_last_activity` key in `localStorage`,
at most once in 30 s, thus input in one tab keeps all tabs alive. It compares that time with the
clock each 60 s and when the tab becomes visible, because a hidden tab runs about one timer each
minute and a frozen tab runs none. On a timeout it emits `timedOut$`, and `AuthService` calls
`logout()` with the `session_ended=idle` marker. The logout revokes the session on the server, and
the removal of `auth_user` signs out the other tabs. `completeAuthentication()` starts the service, and the session teardown stops it. A start counts as input. Thus a
browser that opens again inside the refresh window is not signed out at once: a closed browser is
bound by `JWT_REFRESH_EXPIRATION` only. `idle-timeout.spec.ts` drives the three cases with
`page.clock`.

The session teardown is one routine. `logout()` runs it on both branches.
`TokenService.forceLogout()` reaches it through the `sessionCleared$` subject, because `TokenService`
cannot import `AuthService`. Such an import closes a dependency cycle. Thus each exit path
disconnects the SSE stream. It also clears the session, the feature flags and the entitlements.

Four exit paths never reach `logout()`: `ensureAuthenticated` and `guestGuard` after a failed
refresh, the `catch` block in `restoreSession` (the bootstrap initializer), and `ProfileComponent` after a successful
password change. They run the same routine through the public `clearSession()` delegate. The
profile path cannot call `logout()`: the server already revoked every session, so
`POST /auth/logout` would get a 401. It opens `/login?password_changed=1` (or `=email-pending`
when the same submit started an email change), and the login page shows a banner that says why.
`ResetPasswordComponent` opens `/login?password_changed=1` after a successful reset for the same
reason. A call to `AuthStore.clearSession()` clears only the token and the
persisted user.

**The server sign-out is per device.** `POST /auth/logout` ends the session of the
access token, and the session of the `refresh_token` cookie when that is another session of the same
user. It leaves the other devices of the account signed in, so the
cross-tab teardown below is what covers the other tabs of **this** browser. It is a client-side
mechanism and does not depend on the server revoking anything.

**Signed-in devices.** `ActiveSessionsComponent` (`nxs-active-sessions`) on the profile page lists
the sessions from `GET /auth/sessions`, names each device with `describeUserAgent` (the major
browsers and systems, with the raw header as the fallback, rendered as text only), shows the IP
address of the latest sign-in or refresh with its location (`describeLocation`: the city from the
server and the country named in the UI language through `Intl.DisplayNames`), credits DB-IP when
any location is shown (its CC BY 4.0 license demands it), and ends one other device or all of them. It asks for the factor the account holds: the password, else a code
from the authenticator, else a provider round trip that the page starts and resumes through the
`pending_reauth` session-storage key (one record for every step-up round trip on the page). After a sign-in method changes on the page, the card
offers "Sign out all other devices"; it never signs anything out on its own.

**One step-up form.** Six prompts ask for the password or an authenticator code. They are in the
two-factor, signed-in devices, residence and linked providers cards, the MFA
reset dialog and the user edit page. The prompts build their fields with `createStepUpFactorForm` from
`client/src/app/features/auth/utils/step-up-factor-form.ts`. `stepUpFactorOf(user)` picks the factor: `password`,
else `code`, else `none`. The helper sends exactly one of `{ currentPassword }` or `{ code }`, and
its reset also clears the touched state, so a prompt that opens again shows no stale error. A prompt whose
only field is the factor (two-factor, devices, linked providers, MFA reset) confirms with
`submit(action)`, which submits the field of the current factor, so a second press while the request
runs sends nothing; its `submitting` signal drives the progress state of the confirm button. The
residence card and the user edit page submit their own form instead.

**Two cards read through `rxResource`.** `ActiveSessionsComponent` and `UserPermissionsComponent` keep no
request state of their own. To load the data again, they change a counter in `params`.
The change cancels a request that still runs, so an old answer cannot replace a new one. `reload()` does
not start a request while the first load runs. `ChangePlanDialogComponent` reads the price preview in the
same way. Its `params` also hold the selected plan, so it sends no request before the user selects a plan.

**One resume of a provider round trip.** The four cards of the profile page that resume a change call
`resumeOnce` (`client/src/app/features/auth/utils/resume-once.ts`). It sends the change one time, for the
first value of the input.

A wrong password or code shows below its field, not in a snackbar or in the general line of the form.
The error callback of each prompt first calls `hold(err)` of the helper. This function returns true
when the error names the factor that the prompt sent. The error stays until the user changes the
value. If the user changed the value during the request, `hold` returns false and the prompt reports
the error itself. The profile form has its own two fields for the factor and obeys the same rule.

A logout in one tab also ends the session in the other tabs. The constructor listens for the
`storage` event. That event fires in each other tab of the same origin, and never in the tab that
made the change. When `auth_user` goes away, the listener calls
`TokenService.forceLogout(router.url)`. This does a full teardown and makes no HTTP call, because the
other tab already revoked the session on the server. The tab then goes to `/login?returnUrl=`.
Without this listener, the access token of each other tab kept that tab operational, because the
token lives in the memory of the tab.

The listener is intentionally narrow. It reacts only when that one key in `localStorage` becomes
`null`. Thus a login or a profile save in another tab does not disturb this tab, because both
operations *write* the key. A change to another persisted key also does not disturb it. A tab with no
session stays where it is and does not go to `/login`.

The bootstrap initializer (`client/src/app/features/auth/utils/restore-session.ts`) runs only for a page reload,
because the access token lives in memory and a bootstrap never holds one. If `hasPersistedUser()` is
true, it does a cookie refresh and then awaits `completeAuthentication()`. That is the one
session-start routine: every sign-in (password, second factor, provider) and the restore run it. It
awaits the feature flags and `fetchPermissions()` together, so a caller that navigates next lands
on a fully evaluated page.

A failed `fetchPermissions()` resolves and does not reject, because the sign-in awaits it. The
failure is not silent. The app reports it through
`NotifyService.error(err, 'errors.general.permissionsUnavailable')`. This report is necessary because
the ability stays `null`. Each `permissionGuard` then goes to `/forbidden`, which looks the same as a
true denial.

The fallback key is a root key and not a key of the `client/src/app/features/auth` scope. `fetchPermissions()` also
runs from the app initializer and from `client/src/app/features/admin`, where that scope is not loaded. In the app
initializer the root translation is not loaded either; `NotifyService` waits for it before it opens
the message (see NotifyService). The failure path does not wait, so a failed translation load cannot
reach `restoreSession` and end the session.

A session start loads no resource catalog. The one screen that needs it, the user permissions page
(`/admin/users/:id/permissions`), reads `GET /rbac/resources` through
`RbacAdminService.getResources()` when it opens, and shows the display name of each resource. The
route needs `read:User` only, and the server gates the catalog with `read:Permission`. Thus the page
makes no request for a viewer without `read:Permission`, and the groups show the resource names. A
failed request is silent, and the groups also show the resource names.

## UsersStore

`UsersStore` is a route-level store at `/users`. It composes
`withList({ spec: USER_LIST_QUERY, urlKey: 'users' })`, which holds the entities and `filters`.
An empty filter shows all users. A filled filter starts a search through
`GET /users/search/cursor`.

The store has one `load()` and `loadMore()` pair with **infinite scroll**. The page size is 20.
`upsertEntities` appends each page. The `hasMore` computed signal controls the sentinel. The
`isLoadingMore` signal shows the spinner.

A live event never reloads the list, because a reload drops the pages that the admin scrolled
through. `applyUserEvent` reads an updated or restored row with `GET /users/:id` and replaces it,
and removes a deleted row. A row that is not loaded is left alone. A created user, a
`user_list_stale` event, a reopened stream (`reconnected$`, because an event sent while the stream
was down is lost), and a read that fails with a status other than 404 call `markStale()`,
and the page then shows the banner "The user list has changed." with a Refresh action. The next
first-page load clears the mark.

The router destroys the injector of a route when the user leaves the route
(`withAutoCleanupInjectors()` in `client/src/app/app.config.ts`). A route-level store ends with it:
its reads stop, a late failure shows no message, and a return to the page starts with no rows. The
stores of the admin panel are in the `providers` of its parent route. Thus they live until the user
leaves the panel, not a section of it. A list store in the `providers` of a
component (`UserNotificationsStore`) cancels its requests when the component is destroyed.

An action of `BillingStore`, `BillingSubscriptionsStore` or `BillingInvoicesStore`, such as a
refund, does not stop with the store. The status change of `ErrorIssueStore` does not either. It
runs to its end, and its result shows on the page that is open by then. `RunningWritesService`
(`client/src/app/shared/services/running-writes.service.ts`) counts these actions. Each read
of these stores and of `ErrorIssuesStore` that such an action can change waits until none runs. Thus
a page that the user opens again shows the result.
The other actions, such as the delete of a user or a role, belong to the component of the page.
Their requests end with that component, and no result shows.

The filters and the sort live in the URL (`users.q`, `users.sortBy`, ...). The component calls
`bindListToUrl(store)`: the filter bar and the table sort write the URL, and the binding calls
`setFilters()`, `setSorting()` and `load()` once for each URL change. A search waits for a
navigation in progress, so it does not cancel a link that the user presses right after typing.

The list renders its filters with `<nxs-list-filters>`: the search, the selects Role, Status,
Email, Two-factor, Lock and Sign-in, and the Include deleted checkbox. Each change applies at once
(the search after 350 ms of idle time); there is no Search button. The Reset button in the
card header (`<nxs-reset-filters-button>`) clears all filters. The search field has a limit of 255 characters (`MAX_LIST_FILTER_LENGTH`). The search endpoint answers a longer filter with
a 400, thus the bar does not send it and the field shows the error.

A `text` control is a field beside the search, with the same idle time and the same limit. The issue
list of the error tracking uses it for the request id. The page names its key in the `typed` option
of `bindListToUrl`, so the URL treats the filter like the search.

A select option can name a `group`: adjacent options of one group show under one `mat-optgroup`
heading. A select with `fitOptions` sizes its panel by the longest option, not by the field, and
takes two grid tracks, as the search does. A literal option can break after each `_` (`<wbr>`).
Each `mat-select` panel stops 16px before the right edge of the viewport (the overlay pane that
holds a `.mat-mdc-select-panel`, in `client/src/styles/material/_select.scss`). The action filter of the audit log uses both: `auditActionOptions` (`audit-action-groups.ts`) puts each
`AuditAction` in a group through a `Record`, so a new action does not compile until it has one.

## Other services

- **ThemeService** has the `theme` signal with the value `'light'` or `'dark'`. It detects the
  system preference and writes the value to `localStorage`. If the persisted value is not one of the
  two modes, the service ignores it and does not apply it to `data-theme`.
- **LocalStorageService** and **SessionStorageService** are thin wrappers on the shared
  `web-storage.ts` helper. The helper owns the parse and serialize rules. It writes a string without
  quotation marks, thus a plain value stays readable outside Angular. For example, `main.ts` reads
  the language preference before the bootstrap. `getItem` accepts an optional type guard. If a value
  fails the guard, the method returns `null` and does not cast the value.
- **LanguageService** has the `language` signal with the value `'en'` or `'ru'`. It reads
  `localStorage` first, then `navigator.language`, and then uses `'en'` as the fallback.
  `setLanguage()` changes the active Transloco language, registers the Angular locale data, and sets
  `document.documentElement.lang`. The app does not provide `LOCALE_ID`, thus Angular's `DatePipe`
  always formats in `en-US`. Dates use `LocalizedDatePipe` (`client/src/app/shared/pipes/`), which reads this
  signal and formats with `Intl`, so no locale data must be registered first.
- **DisplayPreferencesService** has the `density` signal with a level of `0` to `5`. The default
  level is `0`. The service writes the level to `localStorage` with the key `display-density`. An
  `effect` applies it as the `data-ui-density` attribute on `<html>`. `provideAppInitializer` makes
  the service at bootstrap, thus the saved value applies before the first paint. The Profile page
  shows this preference as the "Interface density" slider. This preference controls the compactness
  of the layout only. The browser zoom controls the full size.

## NotificationsService

`NotificationsService` uses `providedIn: 'root'`. It is the SSE client. It uses `HttpClient` with
`observe: 'events'`, thus the JWT interceptor attaches the `Authorization: Bearer` header
automatically. The service parses `HttpDownloadProgressEvent.partialText` and keeps the offset.

The service supplies three streams:

- `sessionInvalidated$`: `AuthService` calls `tokenService.forceLogout(router.url)`, so the login
  page gets the current page as `returnUrl`.
- `permissionsUpdated$` starts `authService.fetchPermissions()`.
- `userCrudEvents$` refreshes the user list. The server sends these events only to a client whose
  ability permits `users:search` on the changed user.

`connect()` runs after a login and after a session restore, before the flags and the permissions
load, thus a change pushed during those loads is not lost. `disconnect()` runs on each session
teardown. This includes an explicit logout and a forced logout.

When the stream ends or fails, the service connects again while the user stays authenticated. One
loop does this. The delay starts at 3 s, doubles on each failure and has a limit of 60 s. A random
factor from 0.5 to 1 multiplies it, thus the clients that a deploy disconnects do not reconnect at
the same time. The first frame of a stream resets the delay. The server sends an empty `data:`
frame when the stream opens, and then a heartbeat every 30 s. The heartbeat prevents an idle
timeout in a proxy. It also checks the session: when the session has ended, the server sends
`session_invalidated` and ends the stream. If that frame is lost, the reconnect gets 401, its
refresh gets 401, and the tab signs out.

The server keeps no event history, thus an event sent while the tab was not connected is lost.
`reconnected$` emits when a reopened stream sends its first frame (not for the first stream after
`connect()`). On it, `AuthService` waits a random 0 to 5 s and then reloads the feature flags, the
permissions and, when they are loaded, the entitlements. The user list marks itself stale and
shows its banner. `UnreadNoticesService` and the notices page read the stored notices again, on
`reconnected$` and on `notificationCreated$`.

The service recycles the connection each 4 h to 8 h. The interval has jitter for each client, thus
the clients do not reconnect at the same time. The recycle closes the stream and opens a new one,
which discards the buffers. This is necessary because an Angular HTTP backend keeps the
full response body for the full life of a request. The body includes each raw chunk and the
cumulative `partialText`. Thus a stream with no end increases the memory without a limit. The service
does not recycle while it is disconnected or while the user is not authenticated.

## NotifyService

`NotifyService` uses `providedIn: 'root'`. It is the central helper for `MatSnackBar`.

Methods: `success(messageKey, params?)`, `info(messageKey, params?)`, `warn(messageKey, params?)`,
`error(messageKey, params?)`, `error(httpError, fallbackKey?)`, `reportLater(httpError, show)` and
`markReported(httpError)`.

**One refused request shows one message.** `error(httpError)` records the error object in a
`WeakSet`. The error interceptor does not open its snackbar at once: it calls `reportLater`, which
waits one macrotask and then shows the message only when no caller recorded the same object. A
caller that reports through `error(httpError, fallbackKey)` thus replaces the interceptor message,
with no flag at the call site. A macrotask is necessary, because the `catch` of an
`await firstValueFrom(...)` caller runs in a later microtask. A caller that shows the refusal in
another way (a fixed text, an inline message) calls `markReported(httpError)`, or sends the request
with `silentContext()`. `client/src/app/core/interceptors/error-report-once.spec.ts` holds this behaviour
with the real interceptor and the real service.

The service translates the message with `TranslocoService`. It uses the translated `common.close`
action. It takes the duration and the position from `MAT_SNACK_BAR_DEFAULT_OPTIONS`. Thus a call site
does not repeat the configuration.

**A message opens after its translations load.** The root file and a feature translation file
are fetched lazily, so a call from an app initializer or from `ngOnInit` can run before the file
lands, and `translate()` then answers with the key. The service therefore loads the active language
and, when the first segment of the key is a scope (`TRANSLATION_SCOPES` of `transloco-loader.ts`),
that scope, and opens the snackbar after both. For `error(httpError, fallbackKey)` the scope comes
from the fallback key; a server `errorKey` is a root key. A loaded file emits from the Transloco cache
at once, so the wait costs nothing on the ordinary load. A failed load still opens the message. A
sequence counter keeps the order of the calls: an earlier message that waits for its scope does not
cover a later one. A call site does not wait for a translation itself.
`client/e2e/auth/profile-init-toast-i18n.spec.ts` and `client/e2e/auth/permissions-unavailable-message.spec.ts`
delay a translation file and assert that the key never reaches the screen.

The `HttpErrorResponse` overload goes through `parseHttpErrorMessage`. It uses the translated
`errorKey` first. A 429 then gets `errors.general.tooManyRequests`, because the throttle sends no key
and the fallback of a form would not tell the user to slow down. A validation list gets the generic translated
text. Then come the translated `fallbackKey`, the single-string server `message`, and the status code.

A fallback text says what failed and names no cause, because it shows when the cause is not known. An
example is the 502 answer of a proxy. `npm run check:i18n-keys` refuses an `error<X>Failed` text that
blames a wrong code or an expired token.

**The app never shows a server `errorKey` outside this funnel.** An `errorKey` is a translation key
only when a translation for it exists. A direct translation puts a raw dot-path on the screen the
first time the server sends a key before the client i18n file has it. This occurred three times in
`client/src/app/features/auth`.

A `no-restricted-syntax` selector in `client/eslint.config.mjs` bans each form of `translate(errorKey)`. It
also bans an `errorKey` as a `NotifyService` message key, also in its optional-chain form
(`notify.error(err.error?.errorKey)`). `http-error.utils.ts` holds the single
`eslint-disable-next-line` for the funnel itself. This is permitted, because the funnel compares the
result with the key and continues when no translation was found.

A spec file or a `client/e2e/` file writes a server error key as `ErrorKeys.*`, never as a string. The
selector `errorKeyLiteralSyntax` of `eslint.base.config.mjs` refuses the string form there, because
a test with a wrong key passes on the fallback message. Production files are not in its scope:
`npm run check:i18n-keys` already resolves each key literal in them. A test that needs a key that
`ErrorKeys` does not hold (a client key in the `errors` group, or a key the client does not know
yet) keeps the string with an `eslint-disable-next-line` and the reason.

A client-owned fallback key has the name `fallbackKey` and never the name `errorKey`. Thus the word
has exactly one meaning.

## HTTP Interceptors

`errorReportingInterceptor` (`client/src/app/core/error-reporting/`) runs before the interceptors
of the list below. It sees each answer after their retries and records it as a breadcrumb of the
error reports, with the status and the `X-Request-Id`. It reports a call that got no answer
(status 0), and it does not report a 5xx, which the server captured.

1. **errorInterceptor** catches the errors and shows a snackbar through
   `NotifyService.reportLater`, one macrotask later, unless the caller reported the same error
   first (see NotifyService). It ignores a 401. `NotifyService` does the parse
   sequence of `errorKey`, then `message`, then the status. On the first 403 with `errors.general.insufficientPermissions`, the
   interceptor reads `GET /auth/permissions` silently. Any other 403 (a step-up refusal, a
   self-target, a system role) goes to the caller at once, because new permissions cannot change it. Then it calls `AuthStore.setRules()`, which starts
   `RequirePermissionsDirective` through `effect()`, and `AuthStore.setMfaMandatory()` with the
   policy the same answer carries. Then it retries the original request one time.
   The `RBAC_RETRY_CONTEXT` token prevents a retry loop. The interceptor handles a failed permissions
   read and a failed retry separately, and shows the applicable error.
2. **jwtInterceptor** attaches the `Authorization: Bearer` header to a same-origin request only. A
   relative URL resolves against the origin of the app. An absolute cross-origin URL never gets the
   token, and its 401 does not start the refresh path. The interceptor handles a 401 with a token
   refresh and a retry of the request. It uses `shareReplay(1)`, thus two refreshes cannot run
   together. `TOKEN_REFRESH_EXCLUDED_URLS` holds two session-guarded routes whose 401 must not end
   the session in the client. `POST /auth/logout` answers 401 for a session that already ended.
   `GET /notifications/unread-count` is a hint for the bell. A push can start it after a password
   change ended the session. A forced sign-out there would replace the message of the sign-in page.
   Each of the two routes needs the `Authorization` header, thus it cannot move to `AUTH_EXCLUDED_URLS`,
   which also removes that header. A wrong two-factor enrolment code answers 422, not 401, so
   `POST /auth/mfa/enable` needs no entry. `AUTH_EXCLUDED_URLS` also holds `POST /auth/oauth/exchange`
   and `POST /auth/oauth/signup`: their credential is a handoff cookie, and a missing or spent cookie
   answers 401.
