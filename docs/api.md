# API Documentation

The Swagger documentation is at http://localhost:3000/swagger. It is available while the server runs
in the `local` or `development` environment. To enable it in another environment, set
`SWAGGER_ENABLED=true`.

The base URL of the API is `/api/v1`.

## Config (`/api/v1/config`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/region` | None | `{ region, publicRegions }`: `DATA_REGION` of this pool and the public regions of the settings registry (`core/region-registry/`, `RegionConfigController`) |

## Auth (`/api/v1/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/register` | None | Register a user and send a verification email. A taken address answers 409 and writes a `USER_REGISTER_CONFLICT` audit row. The existence of an account is intentionally discoverable here, thus the mitigation is detection. Refer to the "Account enumeration" row in the security section of the project spec |
| POST | `/login` | None | Log in. Sets the `refresh_token` HttpOnly cookie and returns an access token |
| POST | `/refresh-token` | None | Refresh the access token. Reads the `refresh_token` cookie and rotates it |
| POST | `/logout` | Bearer | Log out this device. It ends the session the `refresh_token` cookie belongs to, leaves the other devices signed in, and cancels a started OAuth link. It answers `Clear-Site-Data` |
| GET | `/sessions` | Bearer | List the signed-in devices of the caller: session id, `current`, the User-Agent sent at sign-in, the IP address of the latest sign-in or refresh with its country code and city (null without a GeoIP database), start time and last refresh |
| DELETE | `/sessions/:sessionId` | Bearer + step-up | End one other device. An unknown id and an id of another account both answer 404; the own session answers 403 |
| DELETE | `/sessions` | Bearer + step-up | End every device of the account except the caller |
| GET | `/profile` | Bearer | Get the profile of the current user |
| PATCH | `/profile` | Bearer | Update your own profile: the name and the password. A password change needs a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one (a code does not replace it, as ASVS 6.2.3 asks), a `code` for an account with OAuth only that carries an authenticator, and a `reauth_proof` cookie minted for `password_set` for an account with OAuth only and no authenticator. The change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio, thus a reset link or a confirmation link mailed before it is dead. With `removeLinkedProviders: true` (the page sends it checked), a password that replaces an existing one also removes every linked sign-in provider; the password-changed mail names the providers that still sign in |
| POST | `/profile/residence` | Bearer | Declare the country of residence of an account that has none (`residenceCountry: null` in the user). No grant is needed, so every account can answer. The region is checked first, as at registration (409 `residenceOtherRegion` or `residenceRegionNotServed`, nothing written); then the column is written only while it is empty: an account that has a country, or the second of two concurrent declarations, gets 409 `residenceAlreadyDeclared`. A first declaration grants nothing, so it needs no step-up. The client asks such an account on `/residence` before any other signed-in page; an account that can open the admin panel (staff) is not asked |
| PATCH | `/profile/residence` | Bearer | Change the declared country. Needs `update:Profile` and a step-up with the operation `residence_change` (the current password, a code from the authenticator, or a provider proof). The region is checked before the step-up, so a refused country spends no factor. The write is keyed on the country the step-up read: a concurrent change gets 409 `residenceConflict`. The same country changes nothing. A change writes a `USER_UPDATE` audit row and mails a notice with both countries to the owner. The profile page offers it on the "Country of residence" card |
| POST | `/profile/email/initiate` | Bearer | Step 1 of the self-service email change, with a limit of 3 calls each hour. It needs `update:Profile`, as `PATCH /profile` does, and skips the two-factor enrolment gate. It requires a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one, a `code` for an account that carries an authenticator, and a `reauth_proof` cookie from a provider round trip for an account that has neither. It stores `pendingEmail` and `pendingEmailToken` with an expiry of 1 h. It sends a confirmation link to the new address, and a masked alert with no link to the old address. The response is enumeration-safe |
| POST | `/profile/email/confirm` | None | Step 2. It confirms the new address with the token, applies the change atomically, revokes each refresh token, and notifies the old address |
| GET | `/permissions` | Bearer | Get the resolved permissions of the current user |
| POST | `/verify-email` | None | Verify an email address with a token. A completed verification writes an `EMAIL_VERIFIED` audit row |
| POST | `/resend-verification` | None | Send the verification email again, with a limit of 3 calls each minute. A deactivated account gets no token and no mail, and reads the same enumeration-safe answer. A CAPTCHA token is necessary near the rate limit |
| POST | `/forgot-password` | None | Request a password reset email, with a limit of 2 calls each 5 minutes. A CAPTCHA token is necessary near the rate limit |
| POST | `/reset-password` | None | Reset the password with a token. Ends every session and removes every linked sign-in provider, with one `OAUTH_UNLINK` audit row each (`source: 'password_reset'`) |
| GET | `/captcha-config` | None | The public CAPTCHA configuration: the provider, the site key and the enabled flag |

## OAuth (`/api/v1/auth/oauth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/:provider` | None | Start an OAuth login. The providers are google, facebook and vk |
| GET | `/:provider/callback` | None | The callback of the OAuth provider. It redirects to the client |
| POST | `/reauth-init` | Bearer | Start a step-up re-authentication for an account that holds no password. The body names the operation the proof is for. Sets a short-lived cookie tied to the authorization flow that starts next. The callback mints a `reauth_proof` cookie for that operation, and only when the provider identity already belongs to the caller |
| POST | `/link-init` | Bearer + step-up | Start an OAuth account link. The body carries the current password, or the account proves itself with a `reauth_proof` minted for the operation `oauth_link`. A linked provider signs the account in and outlives every session, thus a stolen session must not plant one. Sets a cookie with a short life, thus the OAuth flow that starts next attaches the provider to the current user. The flow that starts next claims it, and no other flow can use it. A logout cancels it |
| POST | `/exchange` | None | Exchange the OAuth-data cookie from the callback for the auth response: an access token and a refresh cookie. The session is issued here, not at the callback, after the session of the presented refresh cookie ends. An account that was deactivated or deleted since the callback gets the 401 of a bad cookie, and so does a cookie issued before the last session revocation of the account (a password change or reset, an email change, an administrator action, a role change). An account that carries a second factor gets the same challenge the login route gives, and no refresh cookie. The payload is spendable once, thus a replay inside its 60 seconds is refused |
| POST | `/signup` | None | Create the account of a provider identity that no account holds, after the user declares the country of residence; the credential is the `oauth_signup` cookie from the callback. A country of another region is refused as at registration and keeps the cookie. Then signs the new account in |
| GET | `/accounts` | Bearer | List the linked OAuth accounts |
| DELETE | `/accounts/:provider` | Bearer | Unlink an OAuth provider |

## Roles (`/api/v1/roles`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/` | `roles:create` | Create a role |
| GET | `/` | `roles:read` | List each role with its permissions |
| GET | `/:id` | `roles:read` | Get a role by ID |
| PATCH | `/:id` | `roles:update` | Update a role |
| DELETE | `/:id` | `roles:delete` | Delete a role |
| GET | `/permissions` | `roles:read` | List each available permission |
| GET | `/:id/permissions` | `roles:read` | Get the permissions of one role |
| PUT | `/:id/permissions` | `roles:update` | Replace the full permission set of a role |
| POST | `/:id/permissions` | `roles:update` | Assign permissions to a role |
| DELETE | `/:id/permissions/:permissionId` | `roles:update` | Remove a permission from a role. It answers 404 when the role does not hold the permission |
| POST | `/assign/:userId` | `roles:assign` | Assign a role to a user. It answers 404 when the user is unknown or soft-deleted |
| DELETE | `/assign/:userId/:roleId` | `roles:assign` | Remove a role from a user. It answers 404 when the user is unknown or soft-deleted, or does not hold the role |

## RBAC (`/api/v1/rbac`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/resources` | `permissions:read` | List each resource, ordered by name. The user permissions page reads the display names from it |
| PATCH | `/resources/:id` | `permissions:update` | Update the display data and the offered actions of a resource. An action that the code does not check answers 422 `errors.resources.actionNotDeclared` |
| POST | `/resources/:id/restore` | `permissions:update` | Restore an orphaned resource. It answers 409 `errors.resources.cannotRestore` when no `@RegisterResource` controller exists |

## Notifications (`/api/v1/notifications`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/` | Bearer | The caller's stored billing notices, newest first (`USER_NOTIFICATION_LIST_QUERY`, cursor paginated) |
| GET | `/unread-count` | Bearer | `{ unread }`, the number of the caller's unread notices |
| POST | `/:id/read` | Bearer | Mark one notice of the caller as read (204); a notice of another user answers 404 `errors.notifications.notFound` |
| GET | `/stream` | Bearer | The SSE stream. It pushes `session_invalidated`, `permissions_updated`, `user_crud_events`, `user_list_stale`, `feature_flags_updated` and `notification_created`. `user_crud_events` goes only to a client whose `users:search` covers the changed user; `user_list_stale` (a role rename or delete) goes to each client that may search users. One user can hold at most 10 open streams; the next one gets 429 |

## Audit log (`/api/v1/admin/audit-logs`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/` | `audit:search` | The audit log of the region of the pool, newest first, cursor paginated (`AUDIT_LOG_LIST_QUERY`). Filters: `q` (actor email, target ID, IP or request ID), `action` (one value of `AuditAction`; any other value is a 400). No role has the grant by default, so only a super role sees it. `settingsOutcome` is not sent |

## Regions (`/api/v1/admin/regions`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| PUT | `/:region` | `regions:update` | Open or close a region for new accounts (`{ public }`). No role has the grant by default, so only a super administrator can call it. The home region answers 403 `errors.regions.cannotCloseHome`; a pool of another region answers 409 `errors.regions.settingsReadOnly`, as every settings write there; a repeat of the current status writes nothing |

## Feature Flags (`/api/v1`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/feature-flags` | Optional | The evaluated flags of the caller. An authenticated caller gets each flag that resolves `true` plus each `public` flag, and the server omits a disabled non-public flag. An anonymous caller gets the flags with `public: true`. It returns `{ flags: Record<string, boolean>, evaluatedAt: string }`. An anonymous call sets the `nxs_anon_id` cookie only when a live public flag has a percentage rule and the caller holds no valid one. A signed-in call sets it only when a live flag has a percentage rule with `bucketBy: 'device'` and the caller holds no valid one |
| GET | `/admin/feature-flags/cursor` | `feature-flags:search` | List the flags with their rules, cursor paginated. Filters: `q` (key or description), `enabled`, `public`, `environment` (one of `APP_ENVIRONMENTS`; a flag with no environments applies in every one) |
| GET | `/admin/feature-flags/:id` | `feature-flags:read` | Get a flag by ID |
| GET | `/admin/feature-flags/attribute-keys` | `feature-flags:search` | List the `custom` attribute keys that a rule payload can reference. A reference load, not a list |
| POST | `/admin/feature-flags` | `feature-flags:create` | Create a flag. An optional `rules` array is written in the same transaction. The audit action is `FEATURE_FLAG_CREATE` |
| PATCH | `/admin/feature-flags/:id` | `feature-flags:update` | Update a flag. The key is immutable: a body with `key` gives HTTP 422. An optional `rules` array replaces the full rule set in the same transaction as the flag fields, with one version increase; without `rules` the stored rules stay. It **requires the `If-Match: "<version>"` header** (RFC 9110 grammar: `*`, a list, weak tags; GET, POST and PATCH send the `ETag`). A mismatch gives HTTP 412 with `errorKey: errors.featureFlags.versionConflict` and writes no rule. A missing header gives HTTP 428 with `errors.featureFlags.ifMatchRequired`. A value outside the grammar (for example a bare `1` or `1abc`) gives HTTP 400 `errors.featureFlags.ifMatchInvalid` |
| DELETE | `/admin/feature-flags/:id` | `feature-flags:delete` | Delete a flag with a cascade. The audit action is `FEATURE_FLAG_DELETE` |
| POST | `/admin/feature-flags/:id/preview` | `feature-flags:read` | Evaluate the flag against a synthetic context and write nothing. The body can carry an unsaved `rules`, `enabled` and `environments` set, which the server evaluates in place of the stored flag. A supplied rule set goes through the validator of the `rules` field of a save, thus it gets the same 422. The `reason` field is one of `disabled`, `env-mismatch`, `excluded`, `included-by-rule`, `no-rules-default-on` and `not-included`. `excluded` says that an exclude rule matched. `not-included` says that include rules exist and that no rule matched |

**Caching.** `featureflags:all:v<n>` holds the full set of flags and rules, with a TTL of 300 s.
`<n>` is a version counter (`CacheVersionCounter`, Redis `INCR`), and an invalidation increments
it. When Redis refuses the `INCR` (full under `noeviction`), the invalidation deletes the entry of
the current version instead. A reload reads the version before the database, so a load that an invalidation overlaps, in
this instance or in another one, writes under the old version, which no reader reads again. A
reload is single-flight per version: two concurrent misses share one load from the database.

The system does not cache an evaluated result. Each check evaluates the cached flag list against the
user as the database holds it now. Thus a change of email or roles applies on the next check. An
evaluation costs less than two Redis round trips (0.05 ms for 10 flags, 0.7 ms for 200).

**Real-time updates.** `FeatureFlagChangedListener` broadcasts `{ type: 'feature_flags_updated' }`
over SSE at each change of a flag. It also sends the event to one user when the roles of that user
change.

The system invalidates the cache at each change. It coalesces the broadcast in a window of 500 ms.
Thus a burst of changes causes one refetch on the client, and not one refetch for each change.
Several saves in quick succession are such a burst; one save emits one event. Each client waits a
random 0 to 5 s before it refetches, thus the refetches of all clients do not arrive at the same time.

The server keeps no per-user cache, so a user event invalidates nothing. A role change of a user
sends no flag event, because it ends the sessions of that user.

Role rules store role names. `RoleService` emits `RoleRenamedEvent` and `RoleDeletedEvent` inside the
transaction that renames or deletes the role. `RoleRulesListener` rewrites the rules in that
transaction, so a failed rewrite rolls the role write back and fails the request. Each changed flag
gets a new version; the rewritten rows reach the flag cache through the settings change log after
the commit. The
cross-module communication uses `EventEmitter2` and never `forwardRef`. A `no-restricted-syntax`
ESLint rule rejects a `forwardRef()` call in `src/`.

**Anonymous bucketing.** `FeatureFlagResolverService.evaluateAnonymous` issues a new
`nxs_anon_id` only when the caller holds no valid one and a public flag that is enabled in the
current environment has a percentage rule (`anonymousEvaluationNeedsAnonId` in
`shared/src/utils/feature-flag-evaluator.ts`). The controller then writes the cookie. No other
route sets it, because no other route reads it. `evaluateSignedIn` does the same for a signed-in
caller when a live flag, public or not, has a percentage rule with `bucketBy: 'device'`
(`signedInEvaluationNeedsAnonId`). That map depends on the browser, so it does not use the per-user
cache. The cookie uses `SameSite=Lax`, `Secure` in each
environment other than `local`, a `maxAge` of 1 year, and `httpOnly: true`. A value that is not a
UUID is treated as absent. The server does not clear a cookie that it no longer needs: a clear
would re-bucket a rollout each time its flag goes off and on again, and the cookie expires within
one year.

The value of the cookie seeds the hash of the percentage bucket. Thus a 10 % rollout of a public flag
converges on the same 10 % of anonymous browsers across reloads.

> **An anonymous percentage rollout is deterministic but the client can control it. It is not a
> security boundary.** The bucket key of an anonymous caller is the `nxs_anon_id` cookie. It is
> `httpOnly`, but the user controls the browser, so a client can delete the cookie until it lands in
> a targeted bucket.
>
> This is acceptable by design. An anonymous caller sees only a flag with `public: true`. A sensitive
> feature must require authentication and a percentage rule with `bucketBy: 'user'` (the default).
> The bucketing then keys on the `userId` value, which is immutable and which the client cannot
> control.
>
> A rule with `bucketBy: 'device'` keys on the cookie for a signed-in caller too. It keeps the bucket
> of a guest across sign-in, and the user can change the bucket: clear the cookie, or sign out, until
> the bucket fits. Two browsers of one user can have two different buckets. For this reason the
> `@RequireFeature` guard evaluates without the cookie, and a `device` rule never opens a
> server-gated route. The server stores no link between the cookie and the `userId`.
>
> Never use an anonymous or a `device` percentage rollout for access control or for data isolation.
> Use it as a mechanism for gradual exposure only. If a future flag needs an anonymous rollout that resists this
> attack, sign the `nxs_anon_id` value with an HMAC and a server secret. A client can then not forge a
> bucket.

**The `@RequireFeature('key')` decorator** is a convenience:
```ts
@Get('/beta')
@RequireFeature('new-dashboard')
@Authorize(['read', 'Dashboard'])  // RBAC remains the real gate
getBetaDashboard() { ... }
```
`FeatureFlagGuard` returns HTTP 404 against enumeration when the flag is disabled for the caller.
**Never use it as the only authorization gate.**

**To extend the attribute registry** for a target that is not bound to a user, such as a tenant, an
organization, a region or a subscription tier:
```ts
@Injectable()
export class TenantModule implements OnModuleInit {
  constructor(
    private readonly registry: AttributeRegistryService,
    private readonly tenants: TenantLookupService
  ) {}
  onModuleInit() {
    this.registry.registerAttribute('tenantId', (user) =>
      user ? this.tenants.tenantIdForUser(user.userId) : null
    );
  }
}
```
An administrator UI can then write a rule such as
`{ field: 'custom', customKey: 'tenantId', op: 'in', value: ['acme', 'globex'] }`. The validator at
write time rejects a `customKey` value that nobody registered.
`GET /admin/feature-flags/attribute-keys` reports the registered set, thus the new key appears in the
rule editor of the client with no change there. That route reports the keys only. It never reports a
resolved value, because a resolver can carry personal data.

> **A resolver runs on every evaluation.** Keep it cheap and synchronous. A service that checks a flag
> outside an HTTP request (`isEnabledForUserId`) passes `req` as null. Thus a rule on a value that
> comes from the request never matches there, and a server gate and the flag list can disagree for
> one user.

**Audit trail.** Each mutating administrator endpoint writes to `audit_logs` under one of the
`FEATURE_FLAG_*` enum values. Those are `FEATURE_FLAG_CREATE`, `FEATURE_FLAG_UPDATE`,
and `FEATURE_FLAG_DELETE`. A create or an update that carries `rules` adds
`ruleCount` to its details. `FEATURE_FLAG_TOGGLE` and `FEATURE_FLAG_RULES_REPLACE` stay in the enum for the historical rows of
the removed `POST /:id/toggle` and `PUT /:id/rules` routes.

The `details` JSONB column holds `key`, `changedFields`, `ruleCount` or `enabled`, and the action
decides which one. `changedFields` names only the fields whose stored value changed, so a resubmit
of the edit form writes an empty list. It never holds the raw rule payload. Thus the segmentation strategy, which is
administrator-only data, never reaches the audit log.

**To add a new flag from a feature module.** The flag site needs no code above
`@RequireFeature('key')` on the handler. The configuration is entirely at run time. Make the flag
through the administrator UI or API. Attach the rules if you want a partial rollout. Then verify the
result with `GET /api/v1/feature-flags` as the target caller.

The `key` of a flag is a string of lowercase letters, digits and hyphens that starts and ends with a
letter or a digit (`FEATURE_FLAG_KEY_PATTERN`). Every flag uses this rule. Give it the same
name as the gate. Thus a later reader can go from the code to the configuration with a grep.

## Users (`/api/v1/users`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/` | `users:create` | Create a user |
| GET | `/cursor` | `users:search` | List the users with cursor (keyset) pagination. `includeDeleted=true` adds the soft-deleted rows |
| GET | `/search/cursor` | `users:search` | Search the users with cursor pagination. The filters are `q` (a substring across the id, email and name), `email`, `name`, `role` (an exact role name), `ids` (a comma-separated list of at most 100 user ids), `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword` and `isLocked` (`lockedUntil` later than now). `includeDeleted=true` adds the soft-deleted rows. A string filter has a cap of 255 characters. The boolean filters accept `true` or `false` only, and each other value is a 400 |
| GET | `/:id` | `users:read` | Get a user by ID |
| GET | `/:id/permissions` | `users:read` | Get the effective permissions of a user: the roles, the resolved permissions and the packed CASL rules |
| PATCH | `/:id` | `users:update` | Update a user: the email, the name, the password, `isActive` to deactivate or reactivate, and `unlockAccount`. `isActive` and `unlockAccount` on the caller's own record answer 403 `errors.users.moderationSelf`, before the step-up. `password` and a changed `email` on the caller's own record answer 403 `errors.users.credentialSelf`, before the step-up; the profile flows change them. A password change, a real email move and a deactivation each revoke each session of the target. A real email move also writes a second audit row, `USER_EMAIL_CHANGE_COMPLETE` with `details: { oldEmail, newEmail, source: 'admin' }`, because the `USER_UPDATE` row records field names only. The server mails the previous address that the account moved, with the new address masked, because this path recovers an account whose old address an attacker can hold. A password change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio on the target, and a real email move or a deactivation clears the same five fields. A password change or an email change also removes every linked sign-in provider of the target, with one `OAUTH_UNLINK` audit row each (`source: 'admin'`). A password change or a change to a different email of another account needs a step-up of the CALLER in the same body: `currentPassword`, or `code` from the authenticator of the caller, and an email change mails the old address with the new one masked |
| DELETE | `/:id` | `users:delete` | Soft-delete a user. It sets `deleted_at` and revokes each active session |
| POST | `/:id/restore` | `users:delete` | Restore a soft-deleted user. Clears `deleted_at` and does not change `isActive` |
| POST | `/:id/mfa/reset` | `users:update` | Reset the two-factor enrolment of another user who lost the authenticator and the recovery codes. Needs a step-up of the CALLER (`currentPassword` or `code`). Refused for the caller's own account and for an account with no factor. Ends every session of the target, audits `MFA_RESET_BY_ADMIN` and mails the owner |
| POST | `/:id/sessions/revoke` | `users:update` | End every session of another user on every device. No step-up and no body. Refused for the caller's own account, who uses `DELETE /auth/sessions`. Audits `SESSION_REVOKE` with `details: { scope: 'all', source: 'admin' }` |

**Cursor pagination query parameters** for `/cursor` and `/search/cursor`:
- `cursor` is the opaque token from the previous response. Omit it for the first page.
- `limit` has the default 20 and the maximum 100.
- `sortBy` has the default `createdAt`.
- `sortOrder` has the default `desc`.

**The response format of a cursor-paginated endpoint:**
```json
{
  "data": [UserResponseDto, ...],
  "meta": {
    "nextCursor": "eyJzb3J0VmFsdW...",
    "hasMore": true,
    "limit": 20
  }
}
```

Each list endpoint of this API uses cursor pagination. Offset pagination does not exist in this
repository.
