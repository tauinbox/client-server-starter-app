# Reverse proxy and rate limiting

The rate limits count the requests of each client IP address. Thus the server must know the true
address of the client behind a reverse proxy.

## Deployment behind a reverse proxy

The app can run behind nginx, Caddy, a Kubernetes ingress or Cloudflare. The TCP peer of each request
is then the proxy, and not the true client.

With no configuration, `req.ip` is the IP of the proxy for each request. That silently breaks three
things:

- `@nestjs/throttler`. Each request counts under one IP. Thus either each request uses the same
  quota, which is a global lockout, or the quota does nothing.
- The `login-long-window` throttler. That throttler protects against a brute-force account lockout.
- The IP record of `AuditService`. An audit log then shows the IP of the proxy and not the IP of the
  true client.

Set `TRUSTED_PROXIES`. Then Express trusts the `X-Forwarded-For` header from your proxy, and only
from your proxy. Examples:

| Deployment | Recommended value |
|------------|-------------------|
| nginx or Caddy on the same host | `loopback` |
| Caddy in a container on the proxy network of the cell (the `docker-compose.yml` of the repository) | Leave it unset: the compose default is `loopback` and the subnets of the proxy network (`PROXY_SUBNET`, which `scripts/pool.sh` reads from the network) |
| A sidecar proxy in Kubernetes | `loopback,uniquelocal` |
| Two hops, for example a CDN, then nginx, then the app | `2` |
| Cloudflare with no private-range proxy in front of it | The published CIDR list of Cloudflare, separated by commas |

Do **not** set `TRUSTED_PROXIES=true` unless you are sure that nothing untrusted can reach the app
directly. That value makes Express trust `X-Forwarded-For` from each source. A client can then spoof
its IP.

Refer to the Express [trust proxy docs](https://expressjs.com/en/guide/behind-proxies.html) for the
full syntax.

## Rate limiting

`CoreModule` configures the rate limiting through `@nestjs/throttler`. Two throttlers run in
parallel:

| Throttler | Window | Limit | Notes |
|-----------|--------|-------|-------|
| `default` (unnamed) | 60 s | 120 requests for each IP | A soft ceiling for the whole SPA. A `@Throttle({ default: { ttl, limit } })` decorator on a route replaces it on a sensitive endpoint |
| `login-long-window` | 15 min (`LOCKOUT_DURATION_MS`) | 4 999 (`MAX_FAILED_ATTEMPTS * 1000`) | It does nothing at the global level. `/auth/login`, the two two-factor challenge routes, the seven step-up routes that take `CHALLENGE_THROTTLE` and `POST /auth/mfa/enable`, the password branch of `PATCH /auth/profile` the credential branch of `PATCH /users/:id` and `POST /users/:id/mfa/reset` tighten it to `MAX_FAILED_ATTEMPTS - 1`. Thus one IP cannot collect enough failed attempts to trip the account-lockout protection. It counts a **failed** attempt only: `LoginThrottlerGuard` refunds the increment when the response finishes below 400. Thus a shared NAT egress cannot lock out its own users with a successful login |

A route that verifies a secret beside fields that verify none marks the secret with
`@CountFailuresOnlyWhenBody('<field>')` (`server/src/modules/core/failure-counter.decorator.ts`). A request
without that field then skips the `login-long-window` counter and keeps every other limit.
`PATCH /auth/profile` needs this: it answers a password change and a display-name change through one
handler, and a name change must never spend the budget that guards the password.

A step-up route (a `StepUpFactorsDto` or `MfaSetupDto` body) uses `@StepUpRoute(dto, throttle?)`
(`server/src/modules/auth/decorators/step-up-route.decorator.ts`). It applies the throttle (`CHALLENGE_THROTTLE`
by default), `@CountFailuresOnlyWhenBody` with the secret fields of the DTO, and an optional
`@ApiBody`, so the throttle cannot come without the body rule. `npm run check:route-policy` refuses
a handler with such a body and no `@StepUpRoute`.

`buildThrottlerOptions(REDIS_URL)` (`server/src/modules/core/throttler-options.ts`) builds the two throttlers.
With `REDIS_URL` set, the throttler uses `RedisThrottlerStorage`, thus each instance shares the
counters. Without it, the throttler uses `MemoryThrottlerStorage`, which serves one instance only.

`MemoryThrottlerStorage` exists because the refund above needs a `decrement` method.
`@nestjs/throttler` does not put that method on its `ThrottlerStorage` contract, and its own
`ThrottlerStorageService` implements `increment` and nothing else. The project storage does not
extend that class: since 6.6 the class keeps the hits in a private list and computes the counter
from it on each `increment`, so a refund made outside the class is lost. `MemoryThrottlerStorage`
uses the sliding window of `RedisThrottlerStorage` instead: one timestamp for each hit, and
`decrement` removes the newest one. A timer removes idle keys once a minute.

A call inside a block records no hit, and each key keeps only the newest `limit + 1` hits, which is
all the limit decision reads. Without this, a blocked caller added one hit per request for the whole
window, so one address could fill Redis. This is also the rule of the storage of the library. In
Redis one Lua script reads the block, records the hit, trims the set and sets the block. The script
has a `#!lua` shebang, so Redis above `maxmemory` refuses the whole script: without it, a first write
that frees memory (`ZREMRANGEBYSCORE`) lets the later writes through. A refused script falls back to
the memory storage as above. A caller who keeps sending requests through a block now gets a fresh
window when the block ends, because the block length equals the window (`blockDuration` defaults to
`ttl`) and no hit of the block period is kept.

The two project storages implement `DecrementableThrottlerStorage`. `LoginThrottlerGuard` is typed
against that interface. Thus a storage with no refund is a compile error, and not a refund that
nobody applies.

Both storages return `timeToExpire` and `timeToBlockExpire` in seconds (`msToSeconds`).
`ThrottlerGuard` writes them unchanged into `X-RateLimit-Reset` and `Retry-After`, and the client
shows the `Retry-After` value as seconds in the 429 message.

The billing webhook receivers, that is `POST /billing/webhooks/paddle` and
`POST /billing/webhooks/yookassa`, carry `@SkipThrottle()`.

A payment provider delivers from a small set of egress IPs. Thus each webhook of a provider shares one
bucket for that IP, and a legitimate batch of renewals gets a 429.

The signature verification of Paddle and the API re-fetch of YooKassa enforce the authenticity. The
ingestion is idempotent. Thus the throttle adds no protection on these routes. With the throttle off,
the source-IP allowlist below bounds the unauthenticated traffic to them.

### Billing webhook source-IP allowlist

`WebhookIpAllowlistGuard` rejects a request to `/billing/webhooks/*` with a `403` unless the client IP
matches `BILLING_WEBHOOK_IP_ALLOWLIST`. That variable holds IPs and CIDRs, separated by commas, and
it supports IPv6.

The check runs before any webhook processing. In particular it runs before the outbound payment
re-fetch of YooKassa. Without the check, an arbitrary host on the internet can start that re-fetch at
will. A YooKassa notification has no signature by design. For Paddle, which has an HMAC, the
allowlist is defense in depth.

- An empty or unset value disables the check. Thus local development and the e2e suites run open.
- `docker-compose.yml` sets the production default to the egress ranges of the providers. Those
  ranges are at
  [Paddle: respond to webhooks](https://developer.paddle.com/webhooks/about/respond-to-webhooks/) for
  live and sandbox, and at [YooKassa: webhooks](https://yookassa.ru/developers/using-api/webhooks). A
  person verified the two pages on 2026-07-05. The two providers recommend an allowlist.
- **Update procedure.** If a provider starts to get a rejection, read the two pages again and update
  the default in `docker-compose.yml`. The guard logs each rejection as a warning with the source IP.
  To disable the check for a short time with no edit of the file, export
  `BILLING_WEBHOOK_IP_ALLOWLIST` as empty.
- A malformed entry stops the startup, and this is intentional. A deploy that cannot enforce the list
  must fail loudly. It must not fall open or drop a webhook silently.
- The guard reads `req.ip`. Thus behind a reverse proxy you must configure `TRUSTED_PROXIES`. Refer to
  [Deployment behind a reverse proxy](#deployment-behind-a-reverse-proxy). The guard ignores a
  spoofed `X-Forwarded-For` header from an untrusted peer.

These routes currently replace the default limit:

| Endpoint | Window | Limit | Why |
|----------|--------|-------|-----|
| `POST /auth/register` | 1 h | 5 | To control a flood of new accounts. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/login` | 1 min | 3 (default) plus `login-long-window` | To protect against a brute force of the credentials, and to protect the lockout |
| `POST /auth/refresh-token` | 1 min | 5 | It is bound to a true session, thus abuse means a stolen cookie |
| `POST /auth/profile/email/initiate` | 1 h | 3 | The cost of a confirmation email, and enumeration mitigation |
| `POST /auth/profile/email/confirm` | 1 min | 10 | Defense in depth against a token brute force. The token entropy already makes that infeasible |
| `POST /auth/verify-email` | 1 min | 10 | The same |
| `POST /auth/resend-verification` | 1 min | 3 | The cost of an email, and the stored token is replaced on each accepted call. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/forgot-password` | 5 min | 2 | The cost of an email, and enumeration mitigation. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/reset-password` | 1 min | 10 | Defense in depth against a token brute force |
| `POST /auth/oauth/exchange` | 1 min | 10 | It is bound to a state token, and the payload id it carries is spendable once. The limit bounds the attempts around both |
| `POST /auth/oauth/signup` | 1 min | 10 | The same handoff family: the `oauth_signup` cookie is spendable once. The limit bounds the country attempts of one cookie |
| `POST /auth/mfa/verify` | 1 min | 5 plus `login-long-window` | Six digits is a million guesses, and an unthrottled route walks that in minutes. Both keys are per address, so this route also carries a per-account counter of refused codes |
| `POST /auth/mfa/recovery` | 1 min | 5 plus `login-long-window` | The same, against the recovery codes |
| `POST /auth/mfa/setup` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` | It verifies the step-up secret of an authenticated caller. A stolen access token must not buy unlimited guesses |
| `POST /auth/mfa/enable` | 1 min | 5 plus `login-long-window` | It verifies a code from the pending secret |
| `POST /auth/mfa/disable` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies a password or a code, and it turns the second factor off |
| `POST /auth/mfa/recovery-codes` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies a password or a code, and it replaces the recovery set |
| `POST /auth/oauth/link-init` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies the step-up secret before it mints the link intent. An account with neither a password nor an authenticator takes a provider round trip instead, and spends none of that budget |
| `PATCH /auth/profile` | 15 min | `login-long-window` only, on a body that carries `password` | The step-up on the password branch verifies a secret. A name or locale edit keeps the application-wide ceiling |
| `PATCH /users/:id` | 15 min | `login-long-window` only, on a body that carries `currentPassword` or `code` | A password or email change verifies a step-up secret of the caller. An edit that presents no secret keeps the application-wide ceiling, so an administrator is not limited to five edits a minute |
| `POST /users/:id/mfa/reset` | 15 min | `login-long-window` only, on a body that carries `currentPassword` or `code` | A request with a step-up secret of the caller counts when it is refused. A caller with no password sends a `reauth_proof` cookie and no secret, and that request does not count. The route clears the two-factor enrolment of another user and ends the sessions of that user |

A rejected request gets the standard `429` answer with
`{ statusCode, message, error, timestamp, path }`.
