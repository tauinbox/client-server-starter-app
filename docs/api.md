# API Documentation

The Swagger documentation is at http://localhost:3000/swagger. It is available while the server runs
in the `local` or `development` environment. To enable it in another environment, set
`SWAGGER_ENABLED=true`.

The base URL of the API is `/api/v1`.

## Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/auth/register` | None | Register a new user |
| POST | `/auth/login` | None | Log in. Sets the `refresh_token` HttpOnly cookie and returns an access token |
| POST | `/auth/refresh-token` | None | Refresh the access token. Reads the `refresh_token` cookie and rotates it |
| POST | `/auth/logout` | Bearer | Log out this device. It ends the session the `refresh_token` cookie belongs to, leaves the other devices signed in, and cancels a started OAuth link. It answers `Clear-Site-Data` |
| GET | `/auth/sessions` | Bearer | List the signed-in devices of the caller: session id, `current`, the User-Agent sent at sign-in, the IP address of the latest sign-in or refresh with its country code and city (null without a GeoIP database), start time and last refresh |
| DELETE | `/auth/sessions/:sessionId` | Bearer + step-up | End one other device. An unknown id and an id of another account both answer 404; the own session answers 403 |
| DELETE | `/auth/sessions` | Bearer + step-up | End every device of the account except the caller |
| GET | `/auth/profile` | Bearer | Get the profile of the current user |
| PATCH | `/auth/profile` | Bearer | Update your own profile: the name and the password. A password change needs a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one (a code does not replace it), a `code` for a user with OAuth only that carries an authenticator, and a `reauth_proof` cookie minted for `password_set` for a user with OAuth only and no authenticator. The change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio, thus a reset link or a confirmation link mailed before it is dead. With `removeLinkedProviders: true` (the page sends it checked), a password that replaces an existing one also removes every linked sign-in provider; the password-changed mail names the providers that still sign in |
| POST | `/auth/profile/residence` | Bearer | Declare the country of residence of an account that has none (`residenceCountry: null` in the user). No grant is needed, so every account can answer. The region is checked first, as at registration (409 `residenceOtherRegion` or `residenceRegionNotServed`, nothing written); then the column is written only while it is empty: an account that has a country, or the second of two concurrent declarations, gets 409 `residenceAlreadyDeclared`. A first declaration grants nothing, so it needs no step-up. The client asks such an account on `/residence` before any other signed-in page; an account that can open the admin panel (staff) is not asked |
| PATCH | `/auth/profile/residence` | Bearer | Change the declared country. Needs `update:Profile` and a step-up with the operation `residence_change` (the current password, a code from the authenticator, or a provider proof). The region is checked before the step-up, so a refused country spends no factor. The write is keyed on the country the step-up read: a concurrent change gets 409 `residenceConflict`. The same country changes nothing. A change writes a `USER_UPDATE` audit row and mails a notice with both countries to the owner. The profile page offers it on the "Country of residence" card |
| POST | `/auth/profile/email/initiate` | Bearer | Start a self-service email change. Needs `update:Profile`, as `PATCH /auth/profile` does. Throttled to 3 calls each hour. Requires a step-up: the current password, a code from the authenticator, or a provider proof |
| POST | `/auth/profile/email/confirm` | None | Confirm an email change with the token from the new address. Applies the change in a transaction and revokes each session |
| GET | `/auth/oauth/:provider` | None | Start an OAuth login. The providers are google, facebook and vk |
| GET | `/auth/oauth/:provider/callback` | None | Callback of the OAuth provider |
| POST | `/auth/verify-email` | None | Verify an email address with a token |
| POST | `/auth/resend-verification` | None | Send the verification email again. A deactivated account gets no token and no mail. A CAPTCHA token is necessary near the rate limit |
| POST | `/auth/forgot-password` | None | Request a password reset email. A CAPTCHA token is necessary near the rate limit |
| GET | `/auth/captcha-config` | None | Public CAPTCHA configuration: the site key and the enabled flag |
| GET | `/config/region` | None | The data region of this deployment and the regions that take new accounts (`publicRegions`) |
| POST | `/auth/reset-password` | None | Reset the password with a token. Ends every session and removes every linked sign-in provider, with one `OAUTH_UNLINK` audit row each (`source: 'password_reset'`) |
| POST | `/auth/oauth/reauth-init` | Bearer | Start a step-up re-authentication for an account that holds no password. The body names the operation the proof is for. Sets a short-lived cookie tied to the authorization flow that starts next. The callback mints a `reauth_proof` cookie for that operation, and only when the provider identity already belongs to the caller |
| POST | `/auth/oauth/link-init` | Bearer + step-up | Start an OAuth account link. The body carries the current password, or the account proves itself with a `reauth_proof` minted for the operation `oauth_link`. A linked provider signs the account in and outlives every session, thus a stolen session must not plant one. Sets a cookie with a short life, thus the OAuth flow that starts next attaches the provider to the current user. The flow that starts next claims it, and no other flow can use it. A logout cancels it |
| POST | `/auth/oauth/exchange` | None | Exchange the OAuth-data cookie from the callback for the auth response: an access token and a refresh cookie. The session is issued here, not at the callback, after the session of the presented refresh cookie ends. An account that was deactivated or deleted since the callback gets the 401 of a bad cookie, and so does a cookie issued before the last session revocation of the account (a password change or reset, an email change, an administrator action, a role change). An account that carries a second factor gets the same challenge the login route gives, and no refresh cookie. The payload is spendable once, thus a replay inside its 60 seconds is refused |
| POST | `/auth/oauth/signup` | None | Create the account of a provider identity that no account holds, after the user declares the country of residence; the credential is the `oauth_signup` cookie from the callback. A country of another region is refused as at registration and keeps the cookie. Then signs the new account in |
| GET | `/auth/oauth/accounts` | Bearer | List the linked OAuth accounts |
| DELETE | `/auth/oauth/accounts/:provider` | Bearer | Unlink an OAuth provider |
| GET | `/auth/permissions` | Bearer | Get the resolved permissions of the current user |
| GET | `/users/cursor` | `users:search` | List the users with cursor (keyset) pagination. `includeDeleted=true` adds the soft-deleted rows |
| GET | `/users/search/cursor` | `users:search` | Search the users with cursor pagination. The filters are `q` (a substring across the id, email and name), `email`, `name`, `role` (an exact role name), `ids` (a comma-separated list of at most 100 user ids), `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword` and `isLocked` (`lockedUntil` later than now). `includeDeleted=true` adds the soft-deleted rows. A string filter has a cap of 255 characters. A boolean filter accepts `true` or `false` only, and each other value is a 400 |
| GET | `/users/:id` | `users:read` | Get a user by ID |
| GET | `/users/:id/permissions` | `users:read` | Get the effective permissions: the roles, the resolved permissions and the packed CASL rules |
| POST | `/users` | `users:create` | Create a user |
| PATCH | `/users/:id` | `users:update` | Update a user: the email, the name, the password, `isActive` to deactivate or reactivate, and `unlockAccount`. A password change, an email change or a deactivation revokes the sessions of the target. A password change or an email change also removes every linked sign-in provider of the target, with one `OAUTH_UNLINK` audit row each (`source: 'admin'`). An email change also audits both addresses under `USER_EMAIL_CHANGE_COMPLETE` with `source: 'admin'`. A password change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio on the target, and an email change or a deactivation clears the same five fields. A password change or a change to a different email of another account needs a step-up of the CALLER in the same body: `currentPassword`, or `code` from the authenticator of the caller, and an email change mails the old address with the new one masked. On the caller's own record both are refused with 403 `errors.users.credentialSelf`: the profile changes them |
| DELETE | `/users/:id` | `users:delete` | Soft-delete a user. Sets `deleted_at` and revokes the sessions |
| POST | `/users/:id/restore` | `users:delete` | Restore a soft-deleted user. Clears `deleted_at` and does not change `isActive` |
| POST | `/users/:id/mfa/reset` | `users:update` | Reset the two-factor enrolment of another user who lost the authenticator and the recovery codes. Needs a step-up of the CALLER (`currentPassword` or `code`). Refused for the caller's own account and for an account with no factor. Ends every session of the target, audits `MFA_RESET_BY_ADMIN` and mails the owner |
| POST | `/users/:id/sessions/revoke` | `users:update` | End every session of another user on every device. No step-up and no body. Refused for the caller's own account, who uses `DELETE /auth/sessions`. Audits `SESSION_REVOKE` with `details: { scope: 'all', source: 'admin' }` |
| POST | `/roles` | `roles:create` | Create a role |
| GET | `/roles` | `roles:read` | List the roles with their permissions |
| GET | `/roles/:id` | `roles:read` | Get a role by ID |
| PATCH | `/roles/:id` | `roles:update` | Update a role |
| DELETE | `/roles/:id` | `roles:delete` | Delete a role |
| GET | `/roles/permissions` | `roles:read` | List each available permission |
| GET | `/roles/:id/permissions` | `roles:read` | Get the permissions of one role |
| PUT | `/roles/:id/permissions` | `roles:update` | Replace the full permission set of a role |
| POST | `/roles/:id/permissions` | `roles:update` | Assign permissions to a role |
| DELETE | `/roles/:id/permissions/:permId` | `roles:update` | Remove a permission from a role. Answers 404 when the role does not hold the permission |
| POST | `/roles/assign/:userId` | `roles:assign` | Assign a role to a user. Answers 404 when the user is unknown or soft-deleted |
| DELETE | `/roles/assign/:userId/:roleId` | `roles:assign` | Remove a role from a user. Answers 404 when the user is unknown or soft-deleted, or does not hold the role |
| GET | `/notifications/stream` | Bearer | The SSE stream. It pushes `session_invalidated`, `permissions_updated`, `user_crud_events`, `user_list_stale` and `notification_created`. `user_crud_events` goes only to a client whose `users:search` covers the changed user; `user_list_stale` goes to each client that may search users. One user can hold at most 10 open streams; the next one gets 429 |
| GET | `/notifications` | Bearer | The caller's stored billing notices, newest first, cursor paginated |
| GET | `/notifications/unread-count` | Bearer | `{ unread }`, the number of the caller's unread notices |
| POST | `/notifications/:id/read` | Bearer | Mark one notice of the caller as read (204). A notice of another user answers 404 `errors.notifications.notFound` |
| GET | `/rbac/resources` | `permissions:read` | List each resource, ordered by name. The user permissions page reads the display names from it |
| PATCH | `/rbac/resources/:id` | `permissions:update` | Update the display data and the offered actions of a resource. Answers 422 for an action that the code does not check |
| POST | `/rbac/resources/:id/restore` | `permissions:update` | Restore an orphaned resource. Answers 409 when no controller registers it |
| GET | `/admin/audit-logs` | `audit:search` | List the audit log of the region of the pool, newest first, cursor paginated. Filters: `q` (actor email, target ID, IP or request ID), `action` (one `AuditAction`). No role has the grant by default, so only a super role sees it |
| PUT | `/admin/regions/:region` | `regions:update` | Open or close a region for new accounts (`{ public }`). No role has the grant by default, so only a super administrator can call it. The home region answers 403 `errors.regions.cannotCloseHome`; a pool of another region answers 409 `errors.regions.settingsReadOnly`, as every settings write there; a repeat of the current status writes nothing |
| GET | `/feature-flags` | None (optional) | Evaluate the flag set for the caller. An authenticated caller gets the flags that resolve true plus the `public` flags. An anonymous caller gets the `public: true` flags only |
| GET | `/admin/feature-flags/cursor` | `feature-flags:search` | List the feature flags, cursor paginated. Filters: `q` (key or description), `enabled`, `public`, `environment` (a flag with no environments applies in every one) |
| GET | `/admin/feature-flags/:id` | `feature-flags:read` | Get a feature flag by ID |
| GET | `/admin/feature-flags/attribute-keys` | `feature-flags:search` | List the `custom` attribute keys that a rule payload can reference. A reference load, not a list |
| POST | `/admin/feature-flags` | `feature-flags:create` | Create a feature flag, optionally with its targeting rules in the same write |
| PATCH | `/admin/feature-flags/:id` | `feature-flags:update` | Update a feature flag. The key is immutable after create. An optional `rules` array replaces the targeting rules in the same write. Uses optimistic locking through `If-Match: "<version>"`; a stale version answers 412 |
| DELETE | `/admin/feature-flags/:id` | `feature-flags:delete` | Delete a feature flag |
| POST | `/admin/feature-flags/:id/preview` | `feature-flags:read` | Show how a flag evaluates for given attributes, and save nothing. The body can carry an unsaved `rules`, `enabled` and `environments` set, which the server evaluates in place of the stored flag |
