# Billing System - Design

Status: **approved (design)**.
Last updated: 2026-06-03.

This document is the source of truth for the billing feature. A code comment or another doc refers to a section
number here. It does not repeat the detail.

<a id="section-1"></a>

## 1. Locked requirements

| # | Decision | Value |
|---|----------|-------|
| 1 | Tenancy | Per user: `User 1:1 Customer 1:1 Subscription`. There are no organizations and no seats. |
| 2 | World provider | Merchant of Record: **Paddle**. Lemon Squeezy is an alternative with the same interface. The provider calculates the taxes. |
| 3 | RU provider | **YooKassa**. The provider does the 54-FZ fiscalization. |
| 4 | Pricing modes | **Both** modes are in the first mature release: `fixed` (flat tiers) and pay as you go. Since 2026-11-13 pay as you go is prepaid: a positive credit balance, with no subscription, opens every capability, and each use takes credits ([section 22](#section-22)). |
| 5 | Rollout | The two markets start in parallel. |
| 6 | Entitlements | A dedicated `EntitlementService` owns them. Feature flags do NOT. A feature flag is a rollout tool and a kill switch only. |
| 7 | Plan change | The change is immediate and has proration. |
| 8 | Trial | Yes, through the `trialing` state. The card is necessary at the start of the trial, thus the conversion is deterministic. A customer gets one trial (decided 2026-10-11). |
| 9 | Admin and RBAC | The administrator can read, cancel and refund. The CASL subject `Billing` is new. Since 2026-10-04 each part is its own grantable action: `search` (the lists), `update` (cancel, webhook replay), `refund` and `create` (usage). No action takes a condition, because the routes touch different entities. |
| 10 | Flexibility | The user can change the tier, the mode (fixed or usage) and the payment instrument at any time. |
| 11 | Provider switch | Out of scope. The provider is a constant of the geography (`Customer.country`). |

The design review accepted these defaults. The Free tier is the default entitlement set. v1 has the
monthly interval only, but the `interval` field is ready for a year. Dunning makes 3 retries in 7
days, and the customer keeps the entitlements during the grace window. A cancellation applies at the
end of the period by default, and an administrator can also cancel immediately. A refund can be full
or partial. Metering uses an internal service call and an authenticated internal endpoint. There is
no public meter endpoint. Hybrid pricing (a fixed base with a usage overage) is out of v1.

<a id="section-2"></a>

## 2. Three orthogonal pluggability axes

```
Axis A - PaymentProvider : Paddle | YooKassa   (routed by Customer.country)
Axis B - Rating          : fixed  | usage      (Plan.billingMode, switchable)
Axis C - Lifecycle owner : provider-managed | self-managed  (derived from A)
```

`Subscription` is the single source of truth on the three axes. A change of the plan, of the mode or
of the instrument is a first-class flow. It is never a delete and a new record.

<a id="section-3"></a>

## 3. Domain model (server, TypeORM)

Each new table obeys the `feature_flags` convention. The migration uses a raw-SQL `CREATE TABLE`
with **snake_case columns**. The entity maps each field with `@Column({ name: '...' })`.

The database always keeps money in **minor units** as an integer. It never keeps money as a float.

A timestamp column that is available as a keyset `sortBy` uses the type `timestamptz(3)`. There are
three such columns: `subscriptions.created_at`, `subscriptions.current_period_end` and
`billing_invoices.created_at`. The cursor holds the sort value with millisecond precision. Thus a
wider column drops or repeats rows between two pages, and it does this silently.

- **Where the catalog is stored (2026-11-25):** `plans` and `billing_products` are settings tables, in the `settings` schema. The server reads them through the settings data source, on the login role `app_settings`; every other billing table is regional (`app_regional`), and no statement joins the two ([MR-D10](./architecture.md#mr-d10) of `architecture.md`).
- **Plan** (`plans`): `id, key (unique), name, description, billing_mode ('fixed'|'usage'), interval ('month'|'year'), entitlements (text[]), limits (jsonb, nullable), trial_days (int), active (bool), prices (jsonb), created_at, updated_at`. The keys of `limits` come from the closed `EntitlementLimitKey` union, which currently holds `{sessions}`. Refer to [section 6.2](#section-6-2). `prices` holds one entry for each provider: `{ currency, amountMinor, providerPriceId? }`. The column `meter_key` and the price fields `unitPriceMinor` and `includedUnits` were dropped on 2026-11-17 (`1794891256028-drop-plan-meter-key.ts`, [section 22.4](#section-22-4)): no code read them after the postpaid rating went. **Each tier has two prices: RUB through YooKassa and USD through Paddle. The two prices are in `prices` and are keyed by provider. They are not flat columns.** Thus the currency that the system charges and shows follows the resolved provider. Refer to [section 19](#section-19).
- **Customer** (`billing_customers`): `id, user_id (unique FK), provider, provider_override (nullable), provider_customer_id (nullable), country, currency, default_payment_method_id (nullable), trial_used_at (nullable, @Exclude), created_at, updated_at`. `trial_used_at` is the moment a subscription of the customer first went to `trialing`. Refer to [section 8](#section-8), item 4 of the YooKassa loop. `provider_override` is the manual region override of [section 19](#section-19). `country` and `currency` come from the declared residence of the user (`billingGeo`, [section 19](#section-19)), and `currency` is NOT a charging input: each charge and each invoice row takes the currency of the plan price (`RatedAmount.currency`, `ProrationQuote.currency`), because a customer can select a region whose prices are in a different currency.
- **PaymentMethod** (`billing_payment_methods`): `id, customer_id, provider, provider_method_ref, brand, last4, is_default, created_at, updated_at`. `@Exclude()` keeps `provider_method_ref` off the wire format.
- **Subscription** (`subscriptions`): `id, customer_id, plan_key, provider, billing_mode, status (enum), lifecycle_owner ('provider'|'self'), current_period_start, current_period_end, billing_anchor_at (nullable, @Exclude), cancel_at_period_end, trial_end (nullable), provider_subscription_id (nullable, @Exclude), payment_method_id (nullable), created_at, updated_at`. `billing_anchor_at` is the billing day. Each boundary returns to that day. Only a self-managed row has this value. The postpaid columns `metered_from` and `usage_sealed_until` were dropped on 2026-11-13 (`1794591921618-drop-postpaid-usage-columns.ts`, [section 22.4](#section-22-4)).
- **Invoice** (`billing_invoices`): `id, customer_id, subscription_id (nullable), provider, provider_event_id (unique, @Exclude), provider_invoice_ref, amount_minor, refunded_minor (default 0, @Exclude), currency, status ('pending'|'paid'|'failed'|'refunded'), billing_mode, period_start, period_end, paid_at (nullable), receipt_ref (nullable), created_at, updated_at`. `provider_event_id` gives idempotency. `refunded_minor` holds the cumulative refunded units for partial-refund accounting. The postpaid columns `credit_units_applied` and `credits_released_at` were dropped on 2026-11-13 ([section 22.4](#section-22-4)): no invoice holds credit units. `receipt_ref` holds the 54-FZ fiscal document.
- **UsageRecord** (`billing_usage_records`): `id, customer_id, subscription_id, meter_key, quantity, occurred_at, idempotency_key, recorded_at`. The `idempotency_key` is unique for each customer. A producer keeps its own sequence for each tenant. Thus a globally unique key discards the event of a second customer as a replay.
- **WebhookEvent** (`billing_webhook_events`): `id, provider, provider_event_id (unique), type, payload (jsonb, nullable), status, received_at, processed_at`. `payload` holds the verified `NormalizedEvent` and a `format` number (`BILLING_WEBHOOK_JOB_FORMAT`; a row with no number is format 1). The reconciliation sweep replays a stuck delivery from it and does not call the provider. A sweep on a node of an older build skips a row of a newer format and counts no failure, so a rolling deploy cannot move the row to `dead_letter` ([MR-27](./architecture.md#mr-27) of `architecture.md`). The reduce job carries the same number: a worker that does not know it moves the job back to delayed and spends no attempt. The system keeps no form of the raw delivery body. A digest of the body has nothing to compare against, because the body itself is never stored. Also, only one of the two providers signs the body. Thus `payload` is the single record of the data that the system acted on.

- **BillingConsent** (`billing_consents`): `id, user_id (FK RESTRICT), kind ('terms'), jurisdiction ('ru'|'intl'), document_version, accepted_at`, unique `(user_id, kind, jurisdiction, document_version)`. Append-only: one row for each accepted version of a user. Refer to [section 23](#section-23).

**FK delete semantics.** `billing_invoices.customer_id` and `billing_credit_ledger.customer_id` use
`ON DELETE RESTRICT`, and so does `billing_consents.user_id`. An invoice is a financial record, the
ledger is an append-only audit journal, and a consent row is the proof of a consent. Thus a hard delete of a customer must fail loudly and must go through an explicit archival
step.

The operational tables keep `ON DELETE CASCADE`. These are the subscriptions, the payment methods,
the usage records, the grants and the credit balances. While financial history exists, the RESTRICT
constraints block the full `users -> billing_customers -> ...` cascade chain.

Each new entity gets a `*.entity-contract.ts` file with `_AssertNever`. It also gets a response DTO
with the `WireType` and `StructuralDiff` checks, and shared wire types. This obeys the API-contract
mandate of the project. The global `ClassSerializerInterceptor` of `CoreModule` serializes each
response.

<a id="section-4"></a>

## 4. Provider abstraction (Axis A)

```
interface PaymentProvider {
  id: BillingProviderId
  // Paddle = true, YooKassa = false (MANAGES_LIFECYCLE)
  managesLifecycle: boolean
  // hosted checkout + save method
  startCheckout(customer, plan, { urls, trial }) -> { url, sessionRef }
  // self-managed renewals/usage; currency of the price
  chargeOffSession(
    customer,
    { amountMinor, currency, receiptItems, idempotencyKey? }
  ) -> charge
  // reconcile a prior attempt whose payment ref was never recorded
  findOffSessionCharge(chargeKey, createdAfter) -> charge | null
  // read back a charge we did record - one payment, no shop-wide scan
  getOffSessionCharge(invoiceRef, chargeKey) -> charge | null
  cancel(subRef, mode: 'period_end' | 'immediate')
  refund(invoiceRef, amountMinor)
  verifyAndParseWebhook(rawBody, headers) -> NormalizedEvent | 'ignored' | null
}
```

`NormalizedEvent` is the provider-agnostic shape. The core reduces it onto a `Subscription` or an
`Invoice`.

The two other results of this seam have different meanings. `null` means that the delivery is not
authentic. This occurs for a bad signature, for an absent signature, or for an object that the API
of the provider does not confirm. The receiver then answers 400.

`'ignored'` (`WEBHOOK_IGNORED`) means that the delivery is authentic but holds nothing to reduce.
Examples are a payment-method change with a zero amount, an event type outside the mapped set, and a
non-terminal payment status. The receiver acknowledges it with a 200 and writes no ledger row.

To add Lemon Squeezy later, write one new class. Each provider registers behind a
`BILLING_PROVIDERS` token. A geo-router selects a provider by `Customer.country`. Two feature flags
gate the providers: `billing-paddle` and `billing-yookassa`. These
flags are for the rollout and for a kill switch.
The geo-router evaluates each flag in full for the user of the customer
(`FeatureFlagResolverService.isEnabledForUserId`), as for the `oauth-*` flags: the environments and
the rules apply, and a missing flag is off. Each flag carries an `attribute / custom / eq true` rule
on `paddleConfigured` or `yookassaConfigured`; migration `1785600000000` adds it to the existing rows.
Until 2026-10-03 the router read only the `enabled` column, which ignored the environments and the
rules that the admin editor accepts for these flags.
The keys obey the one feature-flag key rule (`FEATURE_FLAG_KEY_PATTERN`), so the admin UI can edit
them. Until 2026-10-03 they were `billing.provider.<id>.enabled`; migration `1785500000000` renamed
the rows.

`MANAGES_LIFECYCLE` (in `payment-provider.interface.ts`) is the single record of the lifecycle owner
of each provider. Each provider class reads its `managesLifecycle` from it. The webhook reducer has
no provider instance, so it reads the map to set `Subscription.lifecycleOwner`.

`BillingService.getProviderById` returns the provider of an existing subscription or invoice. It does
not check the kill switch or the configuration. For an unregistered provider it answers 500
(`errors.general.internalServerError`): a stored row that names a provider this build does not
register is a server defect, not an outage (decided 2026-10-27). A refund or a cancel thus never skips the provider call and
still records the result locally.

Each provider behind that token has a deadline-bound delegate
(`BILLING_PROVIDER_TIMEOUT_MS`, default 20 s, maximum 120 s). The maximum exists because the lease
of a plan change is sized from it ([section 8](#section-8)). Neither SDK sets a transport timeout, and the renewal
scan is sequential. Thus one stalled socket delays the renewal of each other customer. The deadline
bounds the call of the core and not the request of the provider. The existing failure paths then
continue the work. A poll error skips the cycle. A charge error books the period unpaid and advances
dunning. The next attempt reconciles against the payment reference on that row.

<a id="section-5"></a>

## 5. Rating abstraction (Axis B)

One class rates a subscription period. `FixedRating.amountForPeriod` returns a `RatedAmount`
(`{ amountMinor, currency, receiptItems }`, in the currency of the price) from the `amountMinor` of
the plan price for the provider of the subscription. The renewal flow is its only caller.

The postpaid rating of a `usage` subscription was deleted on 2026-11-13 ([section 22.4](#section-22-4)):
`UsageRating`, `rateUsage`, the metered window (`metered_from`, `meteredWindowStart`), the ingest
seal (`usage_sealed_until`, `usageIngestStart`), the usage close of a mode switch and of a cancel,
`UsagePeriodClosedEvent`, `UsageInvoicingService`, the Paddle usage charge (`chargeUsage`,
`usageChargeKey`) and the credit holds of unpaid invoices (`credit_units_applied`,
`credits_released_at`, `availableUnitsForUpdate`, `releaseHolds`, `spendOnUsage`). The reasons for
those rules are in the history of 2026-09-28 to 2026-10-20; they no longer describe code.

**Ingest is prepaid (2026-11-13, [section 22.2](#section-22-2)).** `MeteringService.consume` is the one writer of
`UsageRecord`. It takes the units of each use from the credit balance at the moment of use, under
the balance row lock, and the record and the debit commit in one transaction. A use that the balance
does not cover is refused. The admin route `POST /admin/billing/usage` (`create:Billing`) calls it;
no feature meters itself yet. The answers:

- 422 `errors.billing.meterNotDeclared`: the meter is not in the meter catalog (`METERS` in
  `shared/src/constants/usage.constants.ts`). The closed `MeterKey` type makes a producer typo a
  compile error; the HTTP body is checked at run time.
- 422 `errors.billing.usageInFuture`: an `occurredAt` more than `USAGE_FUTURE_TOLERANCE_MS`
  (5 minutes) after the server clock. The tolerance absorbs clock skew of the producer.
- 409 `errors.billing.usageKeyReused`: a known idempotency key with another `meterKey`, `quantity`
  or `occurredAt` (the rule of 2026-11-12). A retry that omits `occurredAt` is not compared on time.
  The server and the mock both call `isSameUsage` (`shared/src/utils/billing-rules.ts`).
- 409 `errors.billing.insufficientCredits`: the balance is below the units of the use. A balance
  that a clawback made negative ([section 20.5](#section-20-5)) is the same case.
- 201 with `{ recordId, debited, replayed, balanceAfter }`: a debit; a replay of the same body
  (`replayed: true`, nothing debited again); or a free use of a subscriber whose plan has the
  capability of the meter (`debited: false`, a record with the subscription and no ledger row).

The postpaid ingest rules are gone with it: the window check (`errors.billing.usageBeforeOpenWindow`),
the `FOR SHARE` lock against the closes and its race spec, the `pricedByCurrentPlan` verdict on the
response and the `billing_usage_records_unrated_total` counter. A catalog meter now always has a
price (the credit packs), so an unrated record cannot exist. The error keys `creditsBlocked` and
`customerNoActiveSubscription` were removed: the first is the 0 case of `insufficientCredits`, and a
use paid from credits needs no subscription.

**A Paddle switch that the local write did not record (2026-09-29).** Paddle can apply the switch
while the local write misses its guard, for example when a cancellation from a second tab commits
during the Paddle call. The subscription snapshot of the reducer loads the plan when the snapshot
names a different `plan_key`, and writes `plan_key` and the `billing_mode` of that plan.

**No self-managed plan change after the renewal anchor (decided 2026-09-29).** When `now` is
at or after the anchor (`trial_end` for a trial, else `current_period_end`), the change and its
preview answer `409` until the renewal scan renews the period: a switch then races the renewal
charge of the same period. Provider-managed rows are not affected, because the provider owns their
period.

**A switch that starts before the anchor and ends after it holds a lease (2026-09-29).** The entry
guard reads the clock one time, so a switch can pass it, and the anchor can pass during a provider
call of the switch. The scan then renews the period under the old plan while the switch puts the
new plan on it.

Thus the claim of a change writes `subscriptions.plan_change_started_at`, and the change clears it
however it ends. The renewal scan skips a row with a live lease, both in `findDue` and in the
re-read of `processSubscription`. The scan renews that row after the change, under the plan the
change leaves. The claim also checks the anchor again at the claim time: a scan that is already
charging the period has passed the anchor, and the lease cannot stop that scan. The claim answers
`409` before any money moves.

The lease expires after `PLAN_CHANGE_LEASE_MS`: three provider deadlines at the maximum plus
5 minutes (11 minutes). A change makes two provider calls in sequence (the proration charge and the
refund), thus a live change always ends inside its lease. An older lease belongs to a change whose process died, and it must not
block the renewal for good. If a scan renews past an expired lease, the self-managed commit guard
also requires the `current_period_end` that the change read, thus the change answers `409`. Its
proration charge stays recorded and refundable, as for each guard miss.

**A change past its lease commits nothing and takes no refund leg (2026-11-15).** A scan past an
expired lease can charge the renewal and leave the period where it is: a renewal that waits for its
capture stays `pending`, its webhook marks it `paid`, and only the next scan advances the period.
The `current_period_end` guard then holds. Before this change the switch committed, the next period
started on the new plan at the price of the old one, and the refund leg took its money from the
renewal invoice. Thus the scan takes a row from an expired lease before it charges, with the
compare-and-swap that a change claims with (`RenewalService.takeFromStalledChange`):
`{ id, version = <read>, plan_key = <read>, plan_change_started_at <= now - PLAN_CHANGE_LEASE_MS }`
sets `version + 1`. The stalled change commits under the version it claimed, so its commit guard
misses and it answers `409`; its refund reservation reads the same `version` under a row lock and
reserves nothing ([section 17.4](#section-17-4)). When the change commits first, the `plan_key` term makes the take
miss, and the next scan renews the row under the new plan. The two writes meet on the same row, so
the database orders them: no clock or transaction duration decides the outcome. Rejected: a check of
the lease time on the change side, with or without a margin before the expiry. The scan reads the
lease with its own clock and takes no row lock, so a change whose commit stalled after its check
could still commit after a scan had read the old plan; the stalled commit was reproduced with a
scan that ran between the check and the `UPDATE`.

Rejected: a guard on `current_period_end` alone closes the plan write, but not the double charge,
which happens before either commit. A refusal margin before the anchor is not strict, because the
margin must be longer than a change.

Proration is not a concern of rating. The M3 implementation has two paths. **Paddle delegates** to
Paddle through `subscriptions.update` and `previewUpdate`. **The system computes the YooKassa
values** in the dedicated `ProrationCalculator` (`server/src/modules/billing/rating/proration-calculator.ts`), with whole-day
granularity as in [section 17.4](#section-17-4). Each leg (the charge and the refund) has its own 54-FZ receipt. The
amounts and the rounding come from `prorationAmounts` (`shared/src/utils/billing-rules.ts`); the
calculator adds the receipt items of the charge leg, and the provider builds the refund receipt from
the paid payment. The mock server calls the same function, so the two cannot
quote different amounts. The same file holds the other pure billing rules that the server and the
mock share: `billingGeo`, `geoFromLocale`, `geoDefault`, `overrideForRegion`, `regionForOverride` and
`renewalAnchor`. The client reads `renewalAnchor` too: each billing page that shows the day a
subscription renews or ends (settings, the checkout return, the Free card of the pricing page, the
charge row of the change-plan dialog and the admin console) shows the trial end for a trial, not
`currentPeriodEnd`. The client ESLint `no-restricted-syntax` refuses a read of `currentPeriodEnd` in
a component or a template, so a new page cannot show it. It refuses each read form: a member, optional,
keyed or destructured read in TypeScript, and a plain, safe or keyed read in a template. `CancelMode` is in `shared/src/types/billing.types.ts`, and its values are
`CANCEL_MODES`.

**Credits are spent only by `MeteringService.consume` ([section 22.2](#section-22-2)).** No invoice spends or holds
credit units: the hold rule of 2026-10-20 served the postpaid rating and went with it.

<a id="section-6"></a>

## 6. Entitlements (separate from feature flags)

`EntitlementService.capabilitiesFor(userId)` resolves the set:

- A subscription with the status active, trialing, or past_due in the grace window gives
  `plan.entitlements`.
- Each other condition gives the entitlements of the Free plan, which is the default tier.
- The `@RequireEntitlement('reports')` guard gates an endpoint. The result is cached under a key
  that carries a version of the user (a subscription-change event increments it). A read gets the
  version before its query, so a read that started before the change writes a key that no later
  read uses, and cannot put the old plan back into the cache. Each entry also stores the catalog
  version of the time of its read; a change of `plans` or `billing_products` (the seeder, or any
  SQL write) reaches the settings change log, whose apply increments that version
  (`EntitlementService.invalidateCatalog`, `CatalogChangedListener`), so a plan edit reaches every
  user within one poll of the log, 5 s (2026-11-24; before it, within the 60 s TTL). The version
  is in the entry and not in the key, so a failed increment of a user version still knows the key
  that it deletes. Without Redis, concurrent first reads of a version that is not set yet
  share one read and one initial value, so they use one key (`CacheVersionCounter`, 2026-10-30).

Rationale, under the reused-mechanism rule: feature flags already have consumers, that is a
resolver, a guard and listeners. An administrator toggles a flag as a rollout tool. If billing used
a flag as an entitlement, an administrator could give or remove paid access with a flag. Thus
billing owns its own capability axis.

<a id="section-6-1"></a>

### 6.1 Client projection (shipped 2026-08-12)

`GET /billing/entitlements` returns the full resolved set for the caller: `planKey`, `capabilities`
and `limits`. On the client, `EntitlementsStore` and the `*nxsHasEntitlement` directive mirror it.
The mirror is advisory only. `EntitlementGuard` stays the point of enforcement.

This is a separate read for three reasons.

First, `GET /billing/subscription` answers `null` in exactly the Free-plus-grant case, and that case
must stay representable.

Second, an entry on `/auth/me` needs an `AuthModule -> BillingModule` edge. The project closes such
a cycle with events and not with `forwardRef`.

Third, `/auth/me` must continue to work while the `billing` availability flag is off. Refer to
[section 18](#section-18).

**That cycle belongs to `BillingModule` and not to the entitlements.** Refer to [section 6.2](#section-6-2). The
resolver had no dependency on auth, thus the team extracted it and auth can now read it.

The plan catalog is NOT a substitute, and you must not use it as one. The catalog cannot express the
union with an active one-time grant. It cannot express the expiry of a grant, and the `report-pack`
of [section 20.3](#section-20-3) is a 30-day grant. It cannot express the Free fallback. It cannot express the full
entitlements that the customer keeps through the `past_due` grace window.

Invalidation: one listener binds to the billing events that change an entitlement. It invalidates
the cache of the user. Then it pushes `entitlements_updated` to that one user. The event carries
only its type, because it goes only to the user that it is about (since 2026-10-13; before, it also
carried `userId`). Thus the mirror does not stay stale for the 60 s TTL. The system does not reuse `permissions_updated`, because that event
starts a CASL refresh on a different axis. The server keeps no event history, thus a push sent while
the tab is not connected is lost. To cover that gap, the client reloads a loaded mirror when a
reopened stream sends its first frame, after a random wait of 0 to 5 s.

<a id="section-6-2"></a>

### 6.2 The numeric axis: `limits` (shipped 2026-08-13)

`ResolvedEntitlements` always had two halves. `capabilities` is boolean, and `EntitlementGuard`
enforces it. `limits` is numeric.

Before this change, **nothing enforced `limits`**. The seeder wrote differentiated values
(`{records: N}`). The API sent the values on the wire. The client mirrored them. No decision read
them anywhere. A paid difference between two tiers that no code reads is a promise that the product
does not keep. Thus the axis got a true consumer instead of a deletion.

**The key space is closed.** `EntitlementLimitKey` is a union in
`shared/src/types/billing.types.ts`. `EntitlementLimits = Partial<Record<EntitlementLimitKey,
number>>` types the column, the two response DTOs, the resolved type, the seeder row and the plan of
the mock.

State the value of this exactly, and do not over-credit it. An invented key or an incorrect key is
now a compile error. That failure made the unread `records` key. The union does **not** catch a key
that is declared and typed, and that simply stops being read. Only a test that asserts that the
value reaches its consumer covers that condition.

**The consumer is the concurrent-session allowance.** The one live per-user numeric limit was
`MAX_CONCURRENT_SESSIONS = 5`. It was hardcoded, because auth appeared unable to read a billing
value.

That appearance was a **file-layout artifact and not a dependency**. `EntitlementService` injects
four billing repositories, the cache and the metrics. It injects nothing from auth.

The service now lives in its own `EntitlementsModule` at `server/src/modules/entitlements/`. That module is a
peer of auth and of billing. Thus `AuthModule -> EntitlementsModule` and
`BillingModule -> EntitlementsModule` are both one-way, beside the existing
`BillingModule -> AuthModule`. There is no `forwardRef`. `BillingModule` re-exports the module, thus
no import path changed.

`EntitlementService.limitFor(userId, key)` reads the resolved `limits` from the same per-user cache.
It makes no additional query.

`SessionLimitService` resolves `limitFor(userId, 'sessions') ?? MAX_CONCURRENT_SESSIONS`. The result
reaches `RefreshTokenService.startSession` from **one** place: `SessionIssuerService.issueSession`. The two sign-in
paths delegate to that method.

That single call site is intentional. An allowance on the password path only is a defect. A Pro user
then keeps 10 devices on a password login, and a sign-in with Google trims them to 5. While the two
paths held their own copies of the sequence, only the memory of a reviewer prevented that defect.

The team verified four properties against a true Postgres and the seeded catalog:

- **Eviction, not rejection.** A login always succeeds. The system drops the oldest device by
  `created_at ASC`, never the device that signs in. The count and the trim run under the lock of the
  user row, thus concurrent sign-ins also stop at the limit. There is no 403 on this path, thus the text for the user reads "Devices at once:
  N". Since the access token carries the `sid` claim, the evicted device is refused on its next
  request instead of at the end of its token lifetime. Eviction and sign-out now share one
  mechanism, which is what makes the number the user sees true at the moment it changes.
- **Fail open.** A limit that the system cannot resolve degrades to the constant, and never to 0. **A
  billing outage must never become a login outage.**
- **An upgrade raises the ceiling** and does not disturb the existing sessions.
- **The dimension counts devices and never bounds the age of one.** A session also ends at
  `SESSION_ABSOLUTE_MAX_MS`, which is 30 days by default, whatever the plan pays for. That cap is a
  security control and not a plan dimension, thus it is deliberately not in `limits`: a tier that
  buys a longer session would sell a weaker session. A device at the cap leaves the count, and the
  next sign-in of that person takes the slot again.
- **A sign-out spends one device, not all of them.** `POST /auth/logout` ends the session of the
  device that asks, with or without its refresh cookie, and leaves the others alone. A global sign-out on that path would contradict the
  dimension: a customer who paid for 10 devices would lose 9 of them by closing one.
- **A downgrade revokes nothing at the time of the plan change.** The trim occurs at the next
  sign-in of that user. A bulk prune on a plan-change event or on a catalog edit logs out a full
  tier after a catalog edit. Such a design is safe against escalation but catastrophic for
  availability.

**A purchase still cannot raise a standing ceiling, and this is structural.** The model does sell
quantity, and a credit pack is exactly that. But a ceiling is a maximum that nothing consumes, and
credits are a stock that decreases. Thus credits cannot express a ceiling.

`CustomerGrant` carries no number. The resolver has no step that aggregates a limit. `limits` comes
only from `entitlementsOfPlan(plan)` (`shared/src/utils/billing-rules.ts`, which the server resolver and the mock both call).

An addition later is additive: `ProductGrant.limitKey` and `ProductGrant.limitDelta`, nullable grant
columns, and `activeGrantEntitlements` that returns the deltas. This stays out of scope until a
product requirement asks for it.

A counter registry or a `@RequireQuota` decorator also waits. With one consumer, a registry is
indirection with nothing to register.

**The seeded values are illustrative defaults.** They have the same status as the seeded prices of
[section 17.1](#section-17-1). Pro has `{sessions: 10}` and Business has `{sessions: 25}`. Free and usage have no
value, thus they fall back to the constant. A paid tier only raises the limit, thus no existing
account loses a session.

Note that the seeders create and do not update, by design. An environment that was seeded before
this change keeps its old `limits` row until an operator changes it.

<a id="section-7"></a>

## 7. Subscription lifecycle

```mermaid
stateDiagram-v2
  direction LR
  incomplete --> trialing : checkout ok
  incomplete --> canceled : checkout fails
  trialing --> active : renewal ok
  trialing --> active : trial converts
  active --> past_due : charge fails
  past_due --> active : retry ok
  past_due --> canceled : dunning exhausted / cancel
```

The customer keeps the full entitlements through the `past_due` grace window. The entitlements drop
to Free on `canceled`.

**Free is the absence of a subscription, not a plan to buy (2026-11-13).** The `free` plan row
(`FREE_PLAN_KEY` in `shared/src/constants/billing-plan.constants.ts`) only holds the default
entitlement set. Checkout, plan change and the plan-change preview refuse it with 422
`errors.billing.freePlanNotPurchasable`, on the server and on the mock. A subscriber returns to Free
through a cancel at the period end. Before, the change-plan dialog offered Free as a fixed target,
and a switch made a subscription to a plan of price 0 with proration and renewals.

**The user picks Free or a paid mode, and a paid mode is a subscription or pay as you go.** The
pricing page shows the Free card, then a "Paid plans" block with a "Subscription | Pay as you go"
toggle. The subscription shows the fixed tiers. Pay as you go shows the `usage` plan at its price for
one unit, beside a panel that says how it is billed. The toggle opens on the mode of the entitled
subscription. A Free user starts either mode with a checkout. For a subscriber, a paid card opens
the settings page ("Change plan"), and the Free card ("Switch to the free plan") opens the same cancel
confirmation as the settings page (`SubscriptionCancelService`). With a cancel already scheduled,
the Free card shows the day of the return in place of the action, because the server refuses a
second cancel.

**There are three status sets, and each has one definition.** The definitions are in
`shared/src/constants/subscription-status.constants.ts`. The server, the mock and the client read
the same file. The sets are typed against `SubscriptionStatus`, thus a status that leaves the union
fails the build.

| Set | Members | Means |
|------|------|------|
| `ENTITLED_SUBSCRIPTION_STATUSES` | `trialing`, `active`, `past_due` | The subscription gives entitlements. It is chargeable. It accrues metered usage |
| `OPEN_SUBSCRIPTION_STATUSES` | The set above, plus `incomplete` | The subscription is not canceled. This is the "current" subscription for a read, a cancel and the region. It holds each status on which a first payment can land |
| `CHANGEABLE_SUBSCRIPTION_STATUSES` | `trialing`, `active` | A plan change can start here. A `past_due` subscription settles its debt first. An `incomplete` subscription has nothing to prorate |

These are definitions and not a policy for each call site. Two equal sets are not a reason to merge
them. A call site with a different meaning keeps its own list and a comment that says why.

The "Current" plan badge on the pricing page follows the entitled set, through the store's
`hasActiveSubscription`. An `incomplete` subscription gives nothing, thus Free stays current and
the unpaid plan keeps its "Choose" button, so the user can start the checkout again.

The same set decides the action on the other plan cards. With an entitled subscription the server
refuses a new checkout (409 `errors.billing.alreadySubscribed`), so each card that is not current
shows "Change plan" (`billing.settings.changePlan`), and the click opens `/billing/settings`. The
plan change and the cancel are on that page. The pricing page sends no checkout request for a
subscriber. After a plan change, `BillingStore.changePlan` reads the usage summary, the credit
balance and the first page of invoices again: a switch from a usage plan bills the closing window
with credits, so the credits card must not keep the old balance.

The consolidation exists because divergence between two hand-maintained copies is a failure that
shipped here. The system once billed metered usage against a different subscription than the
subscription that gave the entitlements of the caller.

<a id="section-8"></a>

## 8. Lifecycle asymmetry (Axis C)

### Paddle (provider-managed)

The core reacts to the webhooks and reduces them onto our `Subscription` and `Invoice`. The mapped
events are `subscription.created`, `subscription.updated`, `subscription.canceled`,
`transaction.completed` and `transaction.payment_failed`. Paddle owns the renewals, the dunning, the
proration, the tax and the invoices.

**The plan comes from the price id, never from the custom data.** A checkout opened with Paddle.js
takes `items` and `customData` from the browser, and the HMAC proves only that Paddle sent the event.
Thus a buyer can pay the Pro price with `customData.planKey = 'business'`. The only field that
Paddle sets is the price that it charged. `PaddleProvider` sends `items[].price.id` as
`providerPriceIds`, and the reducer finds the plan whose `prices.paddle.providerPriceId` has one of
those ids. Inactive plans match too, because a retired plan keeps its subscribers. When no plan
matches, a new subscription is not created, an existing one keeps its plan, and the reducer logs an
`error`. This fails closed: an operator who forgets a `providerPriceId` sees an error, not a wrong
plan. The custom data carries only `customerId` and `userId`, for correlation. A buyer who sets the
id of a different customer pays for that customer and gets nothing.

**The browser pays with Paddle.js (shipped 2026-09-30).** The server creates each transaction, and
Paddle sends the buyer to the checkout URL of that transaction with `?_ptxn=<transaction id>`. For a
checkout and a one-time purchase that URL is `/billing/success`. For a payment-method change it is
the default payment link of the account, which must be `/billing/settings`. The page loads Paddle.js
from `cdn.paddle.com` and calls `Checkout.open({ transactionId })`. The client never sends `items`
or `customData`, thus the rule above is a defence against a hand-made checkout, not against our
client. The public values come from `GET /billing/paddle-config`: `PADDLE_CLIENT_TOKEN` and
`PADDLE_ENVIRONMENT`. The client does not use the `@paddle/paddle-js` wrapper, because its type
declarations do not compile under the strict TypeScript settings of the client (`TS2430` in
`checkout.d.ts` of 1.6.5).

Paddle bills no usage for us: pay as you go is a credit pack, which is a one-time transaction
([section 22.1](#section-22-1)).

### YooKassa (self-managed)

The core owns the loop.

1. **First payment.** The core creates a payment with `save_payment_method=true` and a confirmation
   redirect. The success webhook stores `payment_method_id` and sets the status to `active` or
   `trialing`. A first charge of 0 is a card binding and carries no fiscal receipt: a trial.
2. **Renewal.** A repeatable BullMQ job scans for `current_period_end <= now`. It charges
   off-session with the saved token. It attaches the 54-FZ receipt, which holds the items, the VAT
   and the customer email for the OFD. Then it advances the period. On a failure the subscription
   goes to `past_due`, dunning retries, and then the subscription goes to `canceled`.
3. **Usage.** The loop charges no usage. Pay as you go is a prepaid credit balance ([section 22](#section-22)).
4. **Trial.** The core captures the card at the start of the trial by default. Thus the conversion at
   `trial_end` is an ordinary off-session charge. A customer gets one trial. The reducer sets
   `billing_customers.trial_used_at` when a row goes to `trialing` (the self-managed first payment, or
   a provider snapshot), and it never moves the value. Checkout gives no trial when the value is set:
   the row gets no `trial_end`, and YooKassa charges the full price with a receipt. The rule cannot
   read the subscriptions, because a trial conversion clears `trial_end`. Paddle takes the trial from
   the Paddle price, thus a second Paddle trial is a question for the Paddle sandbox.

The charge key is stable for each pair of subscription and period. Its form is
`renewal:{subId}:{anchorMs}`.

A dunning retry first reconciles the previous attempt. A captured payment settles the period and
needs no second charge. A failed reconcile skips the cycle and does not change the dunning state.

**A charge that throws still books its period.** The deadline rejects the call of the core and does
not cancel the socket, thus a payment can exist that the core never saw. The failure path flips the
planted row to `failed` with an empty payment reference. **Every settle accepts `pending` or
`failed`**: the renewal settle, the plan-change settle and the YooKassa `payment.succeeded` settle.
Thus a confirming webhook that arrives after the throw settles the row to `paid`. A `renewal:` row that it settles needs no dunning retry,
because the next scan finds it `paid` and advances. The dunning retry then reads that one payment through
`getOffSessionCharge`. The shop-wide scan runs only when no webhook ever arrived.

**An uncaptured charge never gives the period.** `chargeOffSession` returns a `status` of `captured`
or `pending`. Only `succeeded` is `captured`.

A payment-after-receipt in the `pending` or `waiting_for_capture` state can still cancel at capture.
Thus the core records it as a **`pending` invoice and does not advance the period**.

**Every charge is recorded before the provider is asked (2026-10-20).** The renewal charge rates
the period and inserts its row as `pending`, then calls `chargeOffSession`. A dunning retry flips its
`failed` row back to `pending` with the new amount. A charge that answers `pending` writes the
payment reference onto that row; a throw flips it to `failed`. A scan that finds a `pending` row
polls it, so a row that a crashed scan planted is the ordinary pending case. A planted zero-amount
row never reaches the provider and settles at once.

A throw goes to the log by its status. A status below 500 is a refusal, for example a declined charge
or no saved payment method, and it is a warning. Any other throw is a fault of the provider or of the
server, and it is logged as an error. Both start the dunning.

The pending row resolves in one of two ways, and the first way to land wins. Both ways have a status
gate, thus the effect runs exactly one time.

- The confirming `payment.succeeded` webhook changes `pending` to `paid`. The reducer emits
  `InvoicePaidEvent`, and the next scan advances the period.
- A `payment.canceled` webhook, or the poll of the next scan, changes the row to `failed`. Dunning
  then starts.

That poll reads the one payment that the pending row recorded, through `getOffSessionCharge`. It
does not scan the shop. Thus it costs one request, and payment volume cannot defeat it. Only a row
with no recorded reference uses the scan.

Entitlement comes from the subscription status (`active`, `trialing` or `past_due`). Thus the delayed
advance costs the paying user nothing while the funds settle.

**A cancel that lands during a charge wins.** The period advance is a compare-and-swap on
`{ id, current_period_end, status IN (trialing, active, past_due) }`.

Each cancel writer sets `status = 'canceled'` and does not touch `current_period_end`. The three
writers are the self-service route, the administrator route and the user-deleted listener.

The status predicate stops an overwrite. Without it, a cancel that races an in-flight provider call
goes back to `active` with the period advanced. The row is then recharged at each subsequent
boundary.

`cancel_at_period_end` is intentionally NOT in the predicate. The period that the customer paid for
still opens, and the flag stops the next period.

The core keeps the paid invoice on the books, because the money moved. A refund is available through
`POST /admin/billing/invoices/:id/refund`. The core logs the non-advance at `warn` level, thus the
operator can see a charge that follows a cancel.

**A cancellation charges nothing.** Each subscription period is prepaid, thus a cancel, immediate
or at the boundary, closes the row and moves no money. When `cancel_at_period_end` reaches its
boundary, the scan cancels the row and does not advance the period. The closing charge of a
postpaid `usage` row (the `cancel:` keys) was deleted on 2026-11-13 ([section 22.4](#section-22-4)).

Account deletion is intentionally out of scope. `BillingUserDeletedListener` stays best-effort and
never moves money.

**One scan is bounded.** `findDue` takes a maximum of `RENEWAL_SCAN_MAX_PER_RUN` (200) rows, in the
order `current_period_end ASC`. Thus successive hourly scans work off a backlog. One unbounded
sequential pass makes one provider round trip for each row. The core logs the ceiling at `warn`
level.

A deferral of a subscription to a later scan is safe by construction. The worker reads the row again
and checks the due moment again. The charge key is stable for each pair of subscription and period.
The advance is a compare-and-swap. The oldest-due-first order drains the backlog in due order.

Above a few thousand subscriptions, the answer is a fan-out to one queue job for each due
subscription. The cap is the inexpensive bound until a scan does not drain inside its interval.

**The billing day survives a short month.** The new boundary is not `previous boundary + interval`.
That formula chains one February clamp onto the next. It then moves a customer of the 29th, 30th or
31st to the 28th permanently.

`nextPeriodEnd(anchor, from, interval)` advances one interval. Then it restores the day of the month
of `billing_anchor_at` under the same `constrain` overflow rule. Thus January 31 gives 02-28, then
03-31, then 04-30, then 05-31.

The core records the anchor at checkout. It anchors again to `trial_end` when a trial converts. For
a row that was written before the column existed, it falls back to `current_period_start`. A
provider-managed row keeps the anchor NULL and takes each boundary from the snapshot of the provider.

<a id="section-9"></a>

## 9. Webhooks

- The routes are `POST /api/v1/billing/webhooks/paddle` and `POST /api/v1/billing/webhooks/yookassa`.
  They are `@Public()`. The core verifies the signature or the authenticity. Paddle uses an HMAC.
  YooKassa uses an IP allowlist and authentication, which the spike confirms.
- The routes need the raw body. Thus `main.ts` adds `rawBody: true` to `NestFactory.create`, and the
  controller uses `RawBodyRequest`.
- **Idempotency.** `billing_webhook_events` has a unique constraint on
  `(provider, provider_event_id)`. The deduplication is **status-aware**. A delivery becomes a
  permanent no-op only when it reaches the `processed` status. A row that is still `received` means
  that the reduce did not finish, because it threw an error or the worker stopped. Thus the next
  redelivery processes the row again and does not drop the event. The reduce is idempotent, because
  the invoice insert uses `orIgnore` on `provider_event_id` and the subscription write is an upsert.
  Thus a second process applies the effect exactly one time. The key is only as strong as its
  source: a provider with no signature builds `provider_event_id` from the object that it read again,
  not from the notification body ([section 16.B](#section-16-b)).
- **Asynchronous work.** The receiver verifies and persists quickly. Then it puts the processing on
  BullMQ. Thus the acknowledgement stays inside the timeout of the provider. The core persists the
  verified event on the ledger row, thus it can replay the event without the provider.
  Proof: `server/test/billing-webhook-queue.e2e-spec.ts` runs the queued path on real Redis and
  PostgreSQL: a delivery reaches `processed` through the worker, a reduce that fails one time is
  retried, and the bootstrap creates the reconcile and retention schedulers. CI runs it in the
  `E2E – Redis-backed paths` step.
- **Recovery.** The queued path acknowledges the provider with a 200 before the reduce runs. Thus an
  exhausted BullMQ retry leaves the event stuck, and the provider sends nothing again. A periodic
  reconciliation sweep corrects this. `WebhookReconciliationService` is a repeatable job on the
  webhook queue. It replays each row that stays `received` past a threshold, from the persisted
  event. The sweep is provider-independent, thus a Paddle delivery also recovers.
- **Status writes carry their read (since 2026-11-11).** Each write that decides from the status
  or the attempts of a ledger row puts that value in its `where`. The admin replay updates only a
  row that is still `dead_letter`; of two concurrent replays, one gets 200 and the other gets 409
  `errors.billing.webhookEventNotReplayable`. A redelivery resets only a row that is not
  `processed`, and it dispatches the reduce only when the reset changed the row. A failed sweep
  replay adds its attempt in SQL (`attempts + 1`) on a row that is still `received`, and the same
  statement moves the row to `dead_letter` at `WEBHOOK_MAX_REPLAY_ATTEMPTS`. Thus two concurrent
  sweeps count two attempts, and a row that settled after the read stays as it is. Proof:
  `server/test/billing-webhook-status-race.e2e-spec.ts` holds each read at a gate on real
  PostgreSQL; four of its cases fail on the code before 2026-11-11.
- **Multi-instance safety.** The design uses an idempotency key, job deduplication and a DB
  transaction on the reduce. It uses monotonic guards, and it never uses a bare `Date.now()` for a
  version.

<a id="section-10"></a>

## 10. Domain events (EventEmitter2, no forwardRef)

The new events are `SubscriptionActivated`, `SubscriptionRenewed`, `SubscriptionPastDue`,
`SubscriptionCanceled`, `SubscriptionPlanChanged`, `InvoicePaid` and `PaymentFailed`. Since
2026-10-13 there is also `InvoiceRefunded`: a full refund that revoked a one-time grant emits it.
Refer to [section 20.5](#section-20-5). Each consumer
is a new listener. The listeners do entitlement-cache invalidation, mail receipts, dunning mail and
audit.

Billing also adds a new `@OnEvent(UserDeletedEvent.name)` listener. The listener cancels a
provider-managed subscription at the provider. A self-managed (YooKassa) subscription has no
subscription object at the provider, thus the listener cancels it locally. It sets
`status='canceled'`, clears the retry state and emits `SubscriptionCanceledEvent`. Thus the cached
entitlements drop. Without this listener, the renewal scheduler continues to charge the saved method
of the deleted user.

As defense in depth, `RenewalService.findDue` also joins `billing_customers` to `users` and skips a
soft-deleted user.

This listener is additive to the three existing consumers, that is notifications, auth and feature
flags. The side effect is desirable, and the three consumers do not change.

A shutdown waits, for at most 5 seconds, for each billing listener that already started. Thus a
deploy does not cut the cancel of a deleted user or the refund of an unclaimed first payment.

<a id="section-11"></a>

## 11. API surface

The user API is at `/api/v1/billing`. It uses JWT and the global `ClassSerializerInterceptor`. The routes are
`GET plans`, `GET subscription`, `GET invoices` (paginated), `GET usage`, `POST checkout`,
`POST subscription/change` (tier and mode, with proration), `POST subscription/cancel`,
`POST payment-method` and `DELETE payment-method` (the refusal of the saved card, [section 24](#section-24)).

The administrator API is at `/api/v1/admin/billing` and uses the CASL subject `Billing`. The routes
are `GET subscriptions`, `GET invoices` (both paginated), `POST subscriptions/:id/cancel`,
`POST invoices/:id/refund`, `POST webhook-events/:id/replay` and `POST usage`. All four mutations
are audited. Since 2026-09-02 these routes also carry the two-factor gate, because it travels with
`@Authorize`: while `MFA_REQUIRED_FOR_ADMINS` is on, an account with a super role and no enrolment
gets 403 `errors.auth.mfaEnrolmentRequired` here as everywhere else.

**A period-end cancel is one decision for each period (decided 2026-10-20).** The shared cancel
tail (`cancelOpenSubscription`) refuses a `period_end` cancel with 409 before the provider call.
When the row already has `cancel_at_period_end = true`, the key is
`errors.billing.cancellationAlreadyScheduled`. When the row is `incomplete` and so has no paid period
to end, the key is `errors.billing.noPaidPeriod` (2026-11-10): each cause has its own key, because the
text of the first key tells the user that a cancel exists when none does. Both routes run the tail, thus the self-service route refuses it too. The refusal rule is `cancelRefusal` in `shared/src/utils/billing-rules.ts`: it returns the key and the message, the server tail throws them as an `ApiError`, and the mock sends them with `sendError`. The write predicate of a
`period_end` cancel is `{ id, status IN (trialing, active, past_due), cancel_at_period_end = false }`,
thus a concurrent repeat loses the write; the loser re-reads the row and answers with the reason of
the writer that won. An immediate cancel needs an open row only, so an administrator can still end
an `incomplete` or a scheduled row now. Rejected: a 200 no-op, because `@LogAudit` still writes a
second audit row for it.

The controllers use `@RegisterResource` and `check:permissions`. Each route goes to
`contracts/routes.json` and `check:routes`. The audit uses new `AuditAction` enum values, which
need an `ALTER TYPE` migration and `check:enums`.

**Decision (2026-10-08): the four admin mutations keep a fire-and-forget audit row.** The row is
written after the write succeeds and is not awaited (`@LogAudit`, or `MeteringService.consume` for
a usage record). A cancel, a refund and a usage
record change the state at the payment provider, and a database transaction cannot roll that
back. Thus a row in the write transaction buys no atomicity, and a 500 after the provider call
would only hide a completed operation from the administrator. Every other administrator change
(users, roles, resources, feature flags) writes its row in the write transaction. The cancel, the
refund and the webhook replay are the only users of `@LogAudit`. A lost row is logged and
increments the counter `audit_write_failures_total{action}`, and the Grafana alert "Audit rows
lost" fires on it.

**An idempotent usage replay writes no audit row (decided 2026-11-11).** A replay of an idempotency
key changes nothing, so it writes no second `BILLING_USAGE_RECORD` row. `@LogAudit` writes after
each success and cannot tell a replay from a new record, so the usage route does not use it. The
controller builds the row and passes it to `MeteringService.consume(customerId, use, { audit })`
(since 2026-11-13; before, `UsageService.record`). The service writes it fire-and-forget, with the
id of the new record as `targetId`, for each new record. A replay and a refused use write no row.
An in-process producer passes no `audit` and writes no row. This replaces the 2026-09 decision that
a replay is audited too. Since 2026-11-16 a free use of a subscriber whose plan has the capability
of the meter stores a record ([section 22.2](#section-22-2)), so it writes a row too: before, it stored nothing and
wrote no row, and "changes nothing" was the only reason for that exception.

The three list endpoints are **cursor (keyset) paginated**, as each other list of the project. They
are the administrator `GET subscriptions`, the administrator `GET invoices` and the user
`GET invoices`.

They take `InvoiceCursorQueryDto` or `SubscriptionCursorQueryDto`
(`server/src/modules/billing/dtos/billing-cursor-query.dto.ts`). The two DTOs are built with the shared
`ListCursorQueryDto` from the list definitions `INVOICE_LIST_QUERY` and `SUBSCRIPTION_LIST_QUERY`
(`shared/src/constants/list-query.constants.ts`), the same pattern as every other list. The
definitions have no search field and no filter, so the DTOs hold only `cursor`, `limit` (with a
cap of `MAX_PAGE_SIZE`), `sortBy` and `sortOrder`, and a `q` is a 400. They answer with
`CursorPaginatedResponseDto`, that is `{ data, meta: { nextCursor, hasMore, limit } }`.

`sortBy` has a whitelist for each entity in `shared/src/constants/sort-columns.constants.ts`. The
two lists are `ALLOWED_INVOICE_SORT_COLUMNS` and `ALLOWED_SUBSCRIPTION_SORT_COLUMNS`, which are the
`sort` of the two definitions. A value maps to a column through `INVOICE_LIST_COLUMNS` and
`SUBSCRIPTION_LIST_COLUMNS` (`server/src/modules/billing/utils/list-order.util.ts`), which `applyList` reads. Thus no
column name from a client reaches the query. The client stores use `withList` with the URL keys
`invoices` and `subs`; the billing pages have no filter and no sort control, so they write no URL
param.

**The endpoints report no `total`.** A keyset query cannot produce a total without a second COUNT
over the full table, and that cost is the reason for a keyset query. An invoice is a financial record
and the system never removes it. Thus the read is what the design must bound.

**Each refusal of the user API carries an `errorKey` (decided 2026-09-30).** The keys are in
`ErrorKeys.BILLING` (`errors.billing.*`, `shared/src/constants/error-keys.ts`), with an EN and an RU
string in the root i18n files of the client. The scope is `BillingUserService`,
`PlanChangeService`, `BillingService.resolveProvider`, the shared cancel tail (`cancelOpenSubscription`, which the
administrator cancel also runs) and `EntitlementGuard`. A missing user answers
`ErrorKeys.USERS.NOT_FOUND`.

**The administrator service, the usage route and the providers carry a key too (decided
2026-10-09, replaces "an operator or a provider reads those answers").** An administrator reads the
refund and replay refusals on the Russian interface, and a provider 5xx reaches the user who starts a
checkout. The new keys: `webhookEventNotFound`, `webhookEventNotReplayable`, `subscriptionNotFound`,
`invoiceNotFound`, `invoiceNotRefundable`, `refundAmountOutOfRange` (administrator service);
`meterNotDeclared` and `usageInFuture` (the usage route; since 2026-11-13 `MeteringService` also
answers `insufficientCredits`, and `creditsBlocked`, `customerNoActiveSubscription` and
`usageBeforeOpenWindow` were removed with the postpaid ingest, [section 5](#section-5));
`providerCheckoutFailed`, `providerRefundFailed`, `providerStateUncertain`, `paymentMethodMissing`
(providers). Since 2026-10-21 a provider failure also has a key: a declined charge
(`ChargeDeclinedError`) answers 409 with `paymentDeclined`, and a call that outlives its deadline
(`ProviderTimeoutError`) answers 504 with `providerTimeout` instead of a keyless 500. Since
2026-10-27 `withProviderDeadline` wraps every other error of an SDK call in
`ProviderError`, a 502 with `providerError`. A provider also uses `providerNotConfigured` (501, no
client), `planNotConfigured` (500, no catalog price id for the plan) and `subscriptionNotLinked`
(409). Only the webhook
ingestion and the webhook IP allow-list stay keyless, because a provider is the caller. The 501
methods that a provider does not support stay keyless, because no request reaches them. The server
ESLint `no-restricted-syntax` refuses a new keyless exception; each kept one has an
`eslint-disable-next-line` with its reason.

- The English `message` stays in each answer and keeps its identifiers (the plan key, the provider
  id, the amount bounds). It is the fallback and the log text. The decline is the exception: its
  message is "The payment was declined" and names no customer, and the YooKassa provider logs the
  payment id and the customer id at `warn` where it throws.
- A translation takes no parameter, because the client funnel (`parseHttpErrorMessage`) translates
  a key without parameters. Thus a translated text names no plan key and no bound.
- One key is one reason, not one throw site. `providerUnavailable` covers "not enabled" (503);
  "not configured" is `providerNotConfigured` (501) and "not registered" is a 500 since 2026-10-27,
  because each reason has its own status. `productNotConfigured` covers the three catalog faults of a
  product. `noActiveSubscription` covers the cancel, the change and the payment-method routes.
- The three plan-change conflicts have different keys because the user must do different things.
  `planChangeAppliedAtProvider` tells the user not to try again: the local write of a
  provider-managed switch lost its guard after the provider applied the change (Paddle bills it with
  `prorated_immediately`), so the provider webhook updates the row and the page shows the new plan.
  Before 2026-11-10 this case was `planChangeConflict`, "try again", which invited a second switch
  after the provider billed the first one. `planChangePaymentConflict` does not invite a retry: the
  payment moved, and the text points to the invoices. `planChangeUnfinished` tells the user to switch
  again to the plan of the earlier switch that was charged.
- Without a key the client showed the generic fallback of the store ("Could not change the plan.
  Please try again."), which invites a second attempt after money moved.

**One failure shows one message, and the caller owns it (decided 2026-09-30).** Each request of
`BillingService` and `BillingAdminService` whose caller shows the failure sets `silentContext()`, so
the global error interceptor opens no snackbar. The store shows the message, because it knows the
flow and the `fallbackKey` for a failure with no server key. The change-plan dialog shows a refused
proration preview in the dialog with a "Retry" button, which asks for the preview of the same plan
again; a click on a plan whose preview is on screen does nothing. The plans are a `mat-radio-group`
(one tab stop, the arrow keys pick a plan) since 2026-12-09; a click on the checked radio emits no
change, so the retry is a button. `getEntitlements` is the exception: `EntitlementsStore` shows
nothing, so the interceptor snackbar stays its only error signal. A new billing request follows the
same rule: it is silent only when each of its callers shows the failure. Since 2026-10-30 the
interceptor also waits one macrotask and stays quiet when the caller reported the same
`HttpErrorResponse` through `NotifyService.error`, so a request that a store reports shows one
message even without the flag; the flag stays, because it also covers a caller that shows the
failure in another way.

The billing stores share one `working` signal feature, `withWorking`. It counts the running
actions, thus the buttons stay disabled until the last action ends.

**A refusal of the current state reads that state again (decided 2026-11-11).** A 404 or a 409
from a mutation tells the client that the data on screen is out of date, so the page must not
keep the action that the server refused. `isStaleStateRefusal` (`client/src/app/shared/utils/http-error.utils.ts`)
recognises these two statuses. After such a refusal of `checkout`, `changePlan`,
`startPaymentMethodUpdate` or `cancel`, `BillingStore` reads the subscription again; `setRegion` also
reads the region again; a refused plan switch with `planChangePaymentConflict` also reads the
invoice list again, because its message sends the caller to the invoices. A refused `purchase`
reads the products and the region again, because the catalog shows only the products that have a
price for the provider of the region. A plan or a product that is gone answers 422
(`planNotFound`, `productNotFound`: the body names the record, not the path), which
`isStaleStateRefusal` does not recognise, so `checkout` also reads the plans again on
`planNotFound`, and `purchase` reads the catalog again on `productNotFound` (2026-11-12). The RBAC
pickers apply the same rule to `unknownRole` and `unknownPermission` (`architecture.md`). The admin stores
reload their list after a refused refund or cancel. Each read again uses the normal load, so a
failure of that read shows its own load message. Other failures (a provider error, a throttle,
a network error) read nothing again: they do not show that the state changed.

**A billing action outlives its page (decided 2026-12-26).** The router destroys the billing stores
when the user leaves their route. A read ends with its store and reports nothing. Thus a refusal
that arrives after the user left starts no new read. An action (a plan change, a cancel, a refund)
can move money. Thus it runs to its end and shows its result on the open page. When the user opens
the page again before that end, the reads of the new store wait for the action
(`RunningWritesService`). Thus the page does not show the old plan or offer the action again.

<a id="section-12"></a>

## 12. Client (Angular, i18n EN and RU)

`client/src/app/features/billing/` holds the pricing page, the checkout return routes (success and cancel), and the
billing settings. The settings page shows the current plan, the change-plan dialog with a proration
preview, the cancel action, the payment method (with "Remove card" while a card is on file,
[section 24](#section-24)), the credits, the invoices and the usage meter.
Since 2026-11-13 the usage meter shows the credit units that metered uses took in the current
calendar month (`GET /billing/usage`, null with no billing customer); it shows when the caller has
credits or spent some this month ([section 22.5](#section-22-5)). The change-plan dialog offers subscription plans
only: Free is reached through a cancel, and pay as you go through a credit pack. The entry point
to the settings page is the "Manage billing" link in the header of the pricing page, which shows
for an authenticated user only. Since 2026-12-07 the sidenav "Billing" item is a branch with
"Plans" (`/billing/plans`, the pricing page) and "My subscription" (`/billing/settings`); `/billing`
redirects to `/billing/plans`, so an old link still opens the pricing page. The server builds only
`/billing/success`, `/billing/cancel` and `/billing/settings`, which did not change.

The administrator shell holds the billing subscriptions list, which is read-only, with a cancel
action and a refund action. The cancel menu of a row offers "Cancel at period end" only when the
server accepts it: the row is not `incomplete` and has no scheduled cancel. "Cancel immediately" stays
on each open row.

The invoices list offers "Refund" only on a `paid` invoice with an amount above 0 (decided
2026-11-10). A paid invoice of 0 (a trial binding, a zero renewal) has nothing to give back.
The server refuses a refund of a `paid` invoice with no remaining amount with
`errors.billing.invoiceNotRefundable`, the key of an unpaid invoice, before it checks the requested
amount. `errors.billing.refundAmountOutOfRange` is only for an amount outside the range of a remainder
above 0. `refunded_minor` is not on the wire, thus a `paid` invoice that a crash left fully reserved
([section 11](#section-11), the reconcile gap of `refundInvoice`) still shows the action and gets the same refusal.

Each string uses Transloco. The form-field rhythm rules apply. The wireframes and the design
direction are in [section 21](#section-21).

The name and the description of a plan or a product come from the database in one language. The
client translates them by catalog key (decision of 2026-09-28, no schema change). The keys are
`billing.catalog.plans.<key>.{name,description}` and `billing.catalog.products.<key>.{name,description}`
in `client/src/app/features/billing/i18n/{en,ru}.json`. They exist for the seeded catalog only ([section 17.1](#section-17-1)).
`catalogText` (`client/src/app/features/billing/utils/catalog-text.ts`) and the template form `CatalogTextPipe`
(`client/src/app/features/billing/pipes/`) return the translation when the key exists. Otherwise they return the
database text, so a plan or a product that an administrator adds shows its database text. The
translation wins over the database text, thus a change to the name of a seeded plan in the seeder
also needs a change to the two i18n files.

The navigation to a hosted checkout goes through `CheckoutRedirectService`
(`client/src/app/features/billing/services/`). The service follows a session URL from a provider only when the URL
parses and is https or same-origin. A relative URL is permitted. The service blocks each other form,
that is `javascript:`, `data:` and cross-origin http. It shows a translated error
(`billing.checkout.errorUnsafeRedirect`). No component writes `location.href` from response data directly.

`PaddleCheckoutService` (`client/src/app/features/billing/services/`) opens the Paddle overlay of a transaction id.
It loads the config and the CDN script on the first use only. It accepts only a `txn_` id. It
resolves `completed`, `closed` or `unavailable`. `/billing/success` then polls, goes to
`/billing/cancel`, or shows "Payment form unavailable". `/billing/settings` shows a snackbar.

<a id="section-13"></a>

## 13. Mock-server parity

The mock must mirror each route, each DTO validation, each response shape, each error key and the
state. The state holds the customers, the subscriptions, the invoices and the usage.

The mock simulates the provider webhooks and the lifecycle transitions through `/__control` for
E2E. It uses `toXxxResponse` serializer functions. The gate is `tsc --noEmit`.

The mock receivers have no provider secret and no provider API. Thus they run only the checks that
the server runs before it calls the provider, and answer 400 "Webhook verification failed" when a
check fails: a Paddle delivery needs a `paddle-signature` header, and a YooKassa notification needs
the event `payment.succeeded` or `payment.canceled` and an `object.id`. Each other non-empty
delivery gets 200 `{ received: true }`. Before 2026-10-30 the mock accepted each non-empty delivery.

The mock keeps a webhook ledger (`billingWebhookEvents`) for the administrator replay route only.
The mock receiver writes no row to it, thus a test adds the row. The replay route refuses a row
that is not `dead_letter` with 409 `errors.billing.webhookEventNotReplayable`, and resets a
`dead_letter` row to `received` with zero attempts, as `BillingAdminService.replayWebhookEvent`
does. The mock handler runs to its end with no await, thus it has no window between the check and
the write, and needs no status predicate. Before 2026-10-30 the mock route answered 404 for each id.

The mock also stands in for the hosted checkout page of the provider. `POST /checkout`,
`POST /purchase` and `POST /payment-method` return the relative URL
`/api/__mock-checkout/<sessionRef>` (`mock-server/src/routes/mock-checkout.ts`). The page shows the
plan or product, the amount, a "Pay" button and a "Cancel" link. Pay settles the session and
sends the browser to the return URL of the server: `/billing/success` for a plan or a purchase,
`/billing/settings` for a payment method. It uses a `meta refresh`, not a `303`: a relative
`Location` resolves against the URL of the request, and the E2E route sends that request to the
port of the mock. Cancel goes to `/billing/cancel`, or to
`/billing/settings` for a payment method. Thus a checkout can be completed by hand on `ng serve`
with the mock. Pay and the `/__control/billing/activate-subscription` and
`/__control/billing/complete-purchase` routes call the same helpers
(`mock-server/src/helpers/billing-settle.helpers.ts`), so a manual payment and an E2E payment
write the same rows. A plan payment settles on the provider of the checkout session, which a region
override can change.

**The billing lab page (2026-11-13).** The mock serves `/api/__mock-billing`
(`mock-server/src/routes/mock-billing-lab.ts`), a page for the manual check of each billing mode.
It puts a user in a preset state (`mock-server/src/helpers/billing-presets.helpers.ts`: Free, Pro, Business, pay as
you go with or without recorded units, a Pro trial, Pro past due, Pro with a cancel at the period
end) on YooKassa or Paddle, and sets the region override to match. It records usage, adds credits,
runs the renewal clock, sets the trial days of a paid plan, turns a provider on or off and resets
the state. Its forms post JSON, as every other mock route. The renewal clock, the usage record and
the provider switch are in `mock-server/src/helpers/billing-clock.helpers.ts`, which the `/__control/billing/*`
routes call too, so a manual check and an E2E test write the same rows. The server has no such
page. This is an allowed divergence: the server never serves this page, and the
response shape of the three routes is the same. A plan session records whether checkout gave the
trial. A YooKassa Pay activates the row to `trialing` while `trial_end` is in the future, writes a
zero invoice and sets `trial_used_at`, as the server reducer does. A payment that activates nothing
is refunded at the amount of its session: zero for a trial, the full price otherwise.

The mock rates no usage period (2026-11-13): the renewal simulation charges the plan price, and a
cancellation writes no invoice, as on the server. The mock debit is `consumeCredits` ([section 22.5](#section-22-5)).

The self-service and the administrator cancel routes call one mock function,
`cancelOpenSubscription` (`mock-server/src/middleware/billing.middleware.ts`), the mirror of the
server tail. It holds the refusals, the closing-period invoice of an immediate cancel, the write and
the `entitlements_updated` push of an immediate cancel. Thus the administrator route pushes to the
owner as the server does. Each mock push goes through the one `notifyEntitlementsChanged(customerId)`
in `mock-server/src/helpers/billing-settle.helpers.ts`.

The mock can differ only on a true provider call, on hashing and on fiscalization.

<a id="section-14"></a>

## 14. Config, infrastructure and security

- Each secret comes from an environment variable: `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
  `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY`, and the currency configuration. The variables go into
  `docker-compose.yml` with safe empty defaults. The true values come from the deploy secrets. Never
  commit a true value. `PADDLE_CLIENT_TOKEN` is public, but it travels by the same channel.
- The CSP in `client/nginx.conf` allows Paddle.js: `script-src https://cdn.paddle.com`, CSS and
  images from `cdn.paddle.com` and `sandbox-cdn.paddle.com`, and `frame-src https://buy.paddle.com
  https://sandbox-buy.paddle.com`. The hosts come from the environment tables of the Paddle.js v2
  script. The script also knows `api.paddle.com` (price previews) and `public.profitwell.com`
  (Retain). The app uses neither, thus the CSP does not allow them.
- Migrations add the new tables and the enum types. The columns are snake_case. A new audit action
  needs `ALTER TYPE ... ADD VALUE IF NOT EXISTS`.
- The renewal scheduler is a BullMQ queue with a repeatable job. It is gated on `REDIS_URL`, as the
  mail subsystem is. `enableShutdownHooks()` is already present.
- YooKassa counts as configured only when `REDIS_URL` is also set (2026-10-11). The server renews a
  YooKassa subscription itself, and nothing else runs the renewal scan. Without Redis a sold period
  never renews, and entitlement reads the status and not the period end, so the plan stays free for
  ever. Thus `BillingConfigService.isConfigured('yookassa')` is false and a new checkout gets the
  501 `providerNotConfigured`, the region control hides YooKassa and the `yookassaConfigured` attribute is false.
  `BillingConfigService` logs one warning at bootstrap when the keys are set without `REDIS_URL`.
  An existing subscription still cancels and refunds, because `getProviderById` and the SDK client
  read only the keys, and webhooks still reduce. Rejected: dropping entitlement after the period end,
  because the renewal backlog cap (`RENEWAL_SCAN_MAX_PER_RUN`) delays a due row on purpose and that
  rule would revoke paying customers. Paddle renews on its side and needs no Redis.
- Threat model for money and identity: webhook forgery (a signature, idempotency and replay
  protection), IDOR (scope to `req.user`, and CASL for an administrator), a fast entitlement
  downgrade on a cancel with a cache race, a double charge on a renewal (idempotency keys and job
  deduplication), refund validation and negative-amount validation, a block of an OAuth-only user, a
  locked user and a soft-deleted user at checkout, and the consent and storage of the PII in a
  receipt. 54-FZ requires the customer email.

<a id="section-15"></a>

## 15. Milestones

- **M0, Foundations.** Shared types and enums. Entities, contracts, DTOs and the migration. The
  module skeleton with the provider and rating interfaces and the geo-router. The entitlement service
  with the Free default. The webhook ingestion infrastructure, that is `rawBody`, idempotency, the
  signature seam and the queue. The configuration, the environment variables and the provider flags.
- **M0 spike, which gates M1 and later.** Verify the Paddle Billing API and the YooKassa API against
  their SDK sources and the provider documentation. The subjects are recurring payments, the save-method operation, the 54-FZ
  receipts and the webhook authentication. Confirm the remaining internal anchors, that is the CASL
  ability builder, the audit enum and decorator, the client shell and routes, and the Transloco
  scoping. The output is the appendix in this document.
- **M1, Fixed tiers on both providers.** The Paddle provider. The YooKassa provider. The YooKassa
  renewal scheduler with dunning. The plan catalog, the seed and `GET plans`. The user self-service
  API with entitlement enforcement. The administrator read, cancel and refund actions. The client UI.
  The mock parity. The E2E tests.
- **M2, Usage.** `UsageRecord`, the metering ingest and its idempotency. `UsageRating` and the
  aggregation. Usage invoicing on the two providers, with YooKassa usage receipts. The usage UI. The
  mock parity. The E2E tests. *Superseded 2026-11-13: the postpaid rating and invoicing were deleted
  ([section 22.4](#section-22-4)); `UsageRecord` and the ingest stay, as the prepaid debit.*
- **M3, Switching and proration.** The plan-change and mode-change flow with `ProrationCalculator`.
  The calculator computes the YooKassa values, and Paddle delegates. The payment-method update flow.
  The proration receipts and the UI. The mock parity. The E2E tests.
- **M4, One-time payments (SKU and a custom amount or donation).** The product schema and the
  grants. The one-time payment at each provider, that is Paddle Transactions and YooKassa
  `createPayment`, plus the webhook reduce. The purchase API, the union of the entitlement grants,
  and the administrator refund of a one-time payment. The client UI. **M4 depends on M1 only and is
  independent of usage**, because a donation and an SKU do not touch the usage subsystem.
- **M5, Credit packs.** The credit balance and ledger. The path from a purchase to a balance.
  Credits that a customer spends as usage. The clawback on a refund. The UI. **M5 depends on M2 and
  M4**, because a customer spends credits as usage.

  *M5 shipped in full.* The backend holds the schema, `CreditService`, the path from a purchase to a
  balance, the clawback, `GET /billing/credits` and the seeded packs. Until 2026-11-13 credits
  offset the billable units of a postpaid usage invoice; since then `MeteringService.consume` is
  the one consumer ([section 22.2](#section-22-2)). The UI holds the `CreditsCardComponent` wallet card in the billing settings, as in [section
  21.2](#section-21-2). It has a zero state, a positive state and an overdrawn state. The overdrawn state uses the
  error palette and shows a usage-paused hint. The card has a top-up action to the packs on the
  pricing page, in EN and RU. The mock parity is complete. It holds the catalog, the path from a
  purchase to a balance, the credits read, the credit spend at an advance renewal, the 409 answer on
  a usage ingest with a negative balance, and the full-refund clawback with the SKU grant revocation
  on the administrator refund route.

<a id="section-16"></a>

## 16. Provider and anchor verification (2026-06-03)

The installed SDK versions are **`@paddle/paddle-node-sdk@3.10.0`** and
**`@a2seven/yoo-checkout@1.1.4`**. The team selected `@a2seven/yoo-checkout` and not `yookassa@0.1.1`,
because the maintenance of the first package is better.

The Paddle SDK was at version 3.8.0 when a person wrote this section. It moved to 3.10.0 on
2026-08-24 with the rest of the minor train. The API surface below did not change.

`@a2seven/yoo-checkout` still publishes no version after 1.1.4. For that reason the project carries
the advisory of its transitive `uuid@8.3.2` as a documented dismissal and does not patch it. Refer to
the changelog entry of 2026-08-24.

<a id="section-16-a"></a>

### 16.A Paddle (verified against the `@paddle/paddle-node-sdk` sources)

- **Webhook verification.** Use `paddle.webhooks.unmarshal(rawBody, secretKey, signature)`. The
  header is `paddle-signature`. The call **requires the raw body**, which confirms the `rawBody`
  decision of [section 9](#section-9). `isSignatureValid()` verifies only.
- **Refusal or fault.** The provider calls `isSignatureValid()` first. A wrong signature is a refusal:
  one warning and a 400. An error after that is a fault of the server, because Paddle signed the body.
  The answer is then a 502 with an error in the log, and Paddle sends the event again.
- **Events that map to a `NormalizedEvent`.** These are
  `EventName.SubscriptionCreated`, `EventName.SubscriptionUpdated`, `EventName.SubscriptionCanceled`,
  `TransactionCompleted` and `TransactionPaymentFailed`.
- **Subscriptions.** The SDK gives `list`, `get`, `update`, `pause`, `resume`, `cancel`, `activate`,
  `createOneTimeCharge`, `previewOneTimeCharge` and `getPaymentMethodChangeTransaction`.
- **Cancel.** Use `cancel(id, { effectiveFrom: 'next_billing_period' | 'immediately' })`. The two
  values map to our `period_end` and `immediate`.
- **Proration, which we delegate.** Use
  `update(id, { items, prorationBillingMode: 'prorated_immediately' })`. `previewUpdate(...)` returns
  `immediateTransaction.details.totals.total`, and the M3 proration-preview UI uses that value.
- **Refunds, which Paddle calls adjustments.** Use
  `adjustments.create({ transactionId, action: 'refund', type: 'full' | 'partial', items: [{ itemId, amount }] })`.
  A credit-note PDF is available. This covers a full refund and a partial refund.

  **Idempotency.** The Paddle API has no idempotency key from the client. A person verified this on
  2026-07-10 at developer.paddle.com. SDK 3.8.0 exposed only `customHeaders` at construction time. A
  person checked the installed 3.10.0 again on 2026-08-24: `idempotenc` matches 0 files in the
  package, and `customHeaders` is still a construction-time option at
  `dist/types/internal/types/config.d.ts:5`. Thus the refund deduplication is at the application
  level. The caller puts its key in the adjustment `reason`. A retry first scans
  `adjustments.list({ transactionId, action: 'refund' })` for that key, and does nothing on a hit.
- **Trial.** The trial is native. `activate(id)` converts a `trialing` subscription.
- **Usage.** Paddle metering is not equal to Stripe metering. There is no meter API, no automatic
  aggregation and no invoice grace. **Decision:** we aggregate the usage ourselves with `UsageRating`
  ([section 5](#section-5)). Then we post the period total with `createOneTimeCharge`, that is the Charges API.
  Thus the Paddle path and the YooKassa path are symmetric: we aggregate, and we charge.
  *Superseded 2026-11-13: pay as you go is a prepaid credit pack, a one-time Paddle transaction
  ([section 22.1](#section-22-1)), and the usage charge was deleted.*

<a id="section-16-b"></a>

### 16.B YooKassa (verified at yookassa.ru/developers, SDK `@a2seven/yoo-checkout`)

- **Save the method.** Use `save_payment_method=true` during a payment, or use a **zero-amount
  binding**, which saves the method without a payment. **This resolves the trial.** Capture the card
  at the start of the trial with a zero-amount binding, and charge at `trial_end`. No verification
  charge is necessary.
- **Off-session payment (autopayment).** Create a payment with `payment_method_id`. The user
  confirms nothing.
- **54-FZ.** Put a `receipt` object on the payment and on the refund. In the payment-after-receipt
  scenario the payment can stay `pending` until the OFD makes the receipt. Handle `pending`
  explicitly. Refund receipts are available.
- **Webhook authentication, which has no signature.** Verify the object again with
  `GET /payments/{id}`. That answer is authoritative, and you must not trust the notification body.
  An optional source-IP allowlist is available. Thus `verifyAndParseWebhook` for YooKassa reads the
  object again by id. Every field that decides an effect comes from the object that the server read
  again, and the deduplication key is one of them: it is `payment.<status>:<id>` of the re-fetched
  payment, never the `event` of the body. Thus a forged `payment.canceled` for a paid payment gets
  the key of the real `payment.succeeded` delivery and is a no-op; it cannot record a second paid
  invoice or grant a credit pack again. When `event` and the re-fetched status disagree, the provider
  logs a warning that names the two values and the payment id. Proof:
  `server/test/billing-yookassa-event-key.e2e-spec.ts`. This is a rule for each provider that has no
  signature: its deduplication key comes only from the re-fetched object. A signed provider (Paddle)
  uses the event id that its HMAC signs.
- **Refusal or fault of the re-fetch.** An answer 400 or 404 of `GET /payments/{id}` means that the
  notification names no payment: one warning and a 400. Any other failure of the call is a fault: a
  502, or a 504 when the deadline of the call passes. The log then holds an error, and YooKassa sends
  the notification again.
- **Idempotence.** A POST or a DELETE requires the `Idempotence-Key` header, with a window of 24 h.
  Thus an off-session charge and a refund MUST send a stable idempotency key. This reinforces the
  double-charge prevention of [section 14](#section-14).

  The key store expires long before a retry can arrive. Thus the two paths also deduplicate at the
  application level. A charge scans the payment list for the `chargeKey` in the metadata, through
  `findOffSessionCharge`. A refund scans `getRefundList({ payment_id })` for the key in the refund
  `description`. That scan has the same shape as the Paddle adjustment-reason scan. The two scans are
  page-bounded and fail loudly when the result is not conclusive.

  **The charge scan is the fallback and not the normal path.** `getPaymentList` filters on
  `created_at`, `captured_at`, `payment_method` and `status` only. Nothing selects a customer, a
  payment id or a metadata key. This is a property of the API and not of the client package: the
  first-party YooMoney PHP SDK and an independent Go SDK enumerate the same set, each date field
  accepting the four operators `gte`, `gt`, `lte` and `lt`. A time range is not a key, thus it
  narrows the window and cannot select the payment.

  An upper bound on `created_at` is not safe here. The deadline rejects the call of the core without
  cancelling the socket, thus the provider can create the payment after the core recorded the
  failure. A window that ends at the failure can miss that payment and cause a second charge.

  Thus the window of the scan is the full payment volume of the shop since the period anchor. On a
  busy shop the scan exhausts, because the per-call provider deadline trips before the page cap.
  Thus an increase of that cap alone gives nothing.

  Each charge that the core records writes the payment id of the provider on its invoice row, and a
  charge that failed records the row for the confirming webhook to write that id onto. A lookup that
  has the id reads the payment directly, through `getOffSessionCharge`. Thus the scan remains for one
  case only: an attempt that threw an error whose payment also produced no webhook.

<a id="section-16-c"></a>

### 16.C Internal anchors (verified against the code)

- **CASL.** A new subject registers automatically from `@RegisterResource`. `CaslAbilityFactory`
  reads `ResourceService.getSubjectMaps()` (`casl-ability.factory.ts:47`), and a script
  generates `KnownSubjects`. `app-ability.ts` needs no edit. To add the `Billing` subject, decorate
  the administrator controller and run `check:permissions`.
- **Audit.** Add the `BILLING_*` values to `shared/src/enums/audit-action.enum.ts`. Add an
  `ALTER TYPE "audit_logs_action_enum" ADD VALUE IF NOT EXISTS` migration. Then run `check:enums`.
  The decorator is `@LogAudit({ action, targetType, targetIdParam?, details? })`
  (`server/src/modules/audit/decorators/log-audit.decorator.ts`). The usage route writes its row from
  `MeteringService.consume` instead (decided 2026-11-11, see above).
- **Client routing.** The user billing routes go at the top level of `app.routes.ts` with the
  `authGuard`. The administrator billing route is a child in `client/src/app/features/admin/admin.routes.ts`, with
  `path: 'billing'` and `canActivate: [permissionGuard('read','Billing')]`. Add the
  `AppRouteSegmentEnum` entries.
- **Transloco.** Use the scope `*transloco="let t; scope: 'billing'"` and the files
  `client/src/app/features/billing/i18n/{en,ru}.json`. The root loader is `TranslocoHttpLoader`, and the languages
  are `['en','ru']`.
- **Seeder.** A seeder extends `Seeder` from `@jorgebodega/typeorm-seeding`. It uses `repo.create()`
  and `repo.save()`. The pattern is in `server/src/seeders/feature-flags.seeder.ts`.

<a id="section-16-d"></a>

### 16.D Adjustments folded back

- **Webhook verification.** For YooKassa, `verifyAndParseWebhook` reads the object again by id and
  does not check a signature. For Paddle it uses `webhooks.unmarshal`.
  `webhooks.isSignatureValid` runs before that call and decides if the delivery is authentic.
- **YooKassa trial and idempotency.** The trial uses a zero-amount binding. Each charge and each refund sends an
  `Idempotence-Key`. The code handles the `pending` status of a payment after a receipt.
- **Paddle usage (superseded 2026-11-13 by [section 22](#section-22): no Paddle usage charge exists).** For Paddle usage, we aggregate the data and use `createOneTimeCharge`. We do not
  depend on Paddle metering.
- **Proration.** Paddle proration is delegated, with `update` and `previewUpdate` for the preview. The
  system computes the YooKassa proration itself.
- **Payment method change.** For a Paddle payment method, use `getPaymentMethodChangeTransaction`. For YooKassa, do
  a zero-amount re-bind and set the new default.
- **SDK dependencies.** Add the SDK dependencies `@paddle/paddle-node-sdk@3.8.0` and
  `@a2seven/yoo-checkout@1.1.4` to the server `package.json`.

<a id="section-17"></a>

## 17. Resolved product and policy decisions (2026-06-03)

This section closes the five items that stayed open at grooming. The full epic is now ready for
implementation from end to end.

<a id="section-17-1"></a>

### 17.1 Plan catalog: demo defaults, editable in the seeder

One tier carries two prices. YooKassa charges the RUB price, and Paddle charges the USD price. v1 has
the monthly interval only.

| Plan | key | billing_mode | RUB/mo | USD/mo | entitlements |
|------|-----|--------------|--------|--------|--------------|
| Free | `free` | fixed | 0 | 0 | `[]` |
| Pro | `pro` | fixed | 990 | 12 | `reports`, `api-access`, `data-export` |
| Business | `business` | fixed | 2900 | 29 | `reports`, `api-access`, `data-export`, `priority-support`, and higher limits |
| Usage | `usage` | usage | 2 RUB for each unit | 0.02 USD for each unit | `reports`, `api-access` (M2) |

The database keeps a price in minor units. The prices are in the `Plan.prices` jsonb column, keyed by
provider. `yookassa` holds RUB and `paddle` holds USD. An example is
`{ yookassa: { currency:'RUB', amountMinor:99000 }, paddle: { currency:'USD', amountMinor:1200 } }`.

The resolved provider of [section 19](#section-19) selects the price and the currency that the system charges and
shows. These values are illustrative starter defaults, and you can edit them in the seeder.

<a id="section-17-2"></a>

### 17.2 Entitlement capabilities

The capability keys are `reports`, `api-access`, `data-export` and `priority-support`. A numeric
limit dimension travels beside the key set. Examples of a limit are the number of records and the
number of seats.

Free is empty and gives base access only. The resolution and the gating are exactly as in [section 6](#section-6).
The worked example for the demo gating is the existing set of `feature/` module endpoints.

<a id="section-17-3"></a>

### 17.3 Paddle usage cadence (superseded 2026-11-13 by [section 22](#section-22))

The text below records the decision of that time. The code that it describes was deleted.

**The usage is postpaid at the close of the subscription period.** At the Paddle billing-cycle
boundary, the renewal webhook starts the work. `UsageRating` aggregates the usage of the period that
just ended. Then the core posts one `createOneTimeCharge`.

This agrees with the cycle of Paddle. Thus it is symmetric with the self-managed YooKassa scheduler.
There is no fixed calendar cadence.

<a id="section-17-4"></a>

### 17.4 YooKassa proration policy

**The switch is immediate. The method is refund and recharge, with day granularity.** On a change of
the plan or of the mode, the core does two steps:

1. It refunds the unused remainder of the old plan, with a 54-FZ **refund receipt**.
2. It charges the new plan, prorated to the end of the current period, with a 54-FZ **payment
   receipt**.

Thus a switch makes two fiscal documents. The core computes the remainder in whole days. The Paddle
path stays delegated, with `update` and `previewUpdate` of [section 16.A](#section-16-a). v1 has no balance that
carries a credit forward.

**The refund is capped, and the preview shows the capped value (2026-09-30).** The refund leg comes
from the latest `paid` `fixed` invoice of the subscription. It is capped at what is still
unrefunded on that invoice, so an admin refund of that invoice makes the leg smaller. With no such
invoice, the leg is zero. The switch is not refused for this reason. The preview
(`POST subscription/change/preview`) reads the same invoice with the same query and applies the
same cap, so the "Due now" that the user confirms is the amount charged. Before this change, the
preview showed the uncapped remainder: a user could confirm 1 273.33 RUB and pay 1 843.33 RUB.

**The refund leg comes only from the period that the quote priced (2026-11-15).** The reservation
of a new leg reads the subscription row again under `pessimistic_write`. It reserves nothing when
`version` differs from the one the change claimed (a renewal scan took the row, [section 5](#section-5)), or when
`current_period_end` differs from
the value that the change read. Before this change a renewal past an expired lease made its own
invoice the latest `paid` `fixed` invoice, and the refund leg of a switch that was then refused took
money from the period that had just started. The row lock matters: the renewal marks its invoice
`paid` and advances the period in one transaction, so without the lock it can commit between the
re-read and the source lookup. With the lock its `UPDATE` waits, and its uncommitted invoice is not
visible to the lookup. The take of the scan waits on the same lock. A retry that finds a `pending` leg still reconciles it against the source it
reserved, because the provider call of that leg may have moved the money. Rejected: a filter of the
source on `period_end`, because a YooKassa first payment has no period bounds and the webhook
writes the payment time into them.

**No switch of mode exists (2026-11-13).** A plan change never has the `usage` plan as its source
or its target ([section 22.4](#section-22-4)), thus proration moves only fixed prices. The metered-window rule of
2026-09-28 was deleted with the postpaid code.

**Rounding policy.** Each leg floors to whole minor units, through `Money.divFloor`. Thus the
merchant keeps the sub-minor-unit remainder of each leg.

This symmetry is intentional. A floor on the refund alone favors the merchant two times. A round up
on the refund lets a repeated cycle of an upgrade and a downgrade take one minor unit at each switch.
The worst case for the buyer is one minor unit for each leg.

The day count leans in the other direction. A started day counts as a remaining day (`ceil`), thus
the core refunds the day of the switch.

**Execution guarantees.** An optimistic `version` compare-and-swap on the subscription serializes the
change before any money moves. The same CAS takes the change lease `plan_change_started_at`
([section 5](#section-5)). A concurrent change that read the same version, or that starts while the lease is live,
loses the CAS and gets a 409. Thus the core never asks the provider for a second conflicting charge.
The code does not hold a row lock across the HTTP call to the provider.

The provider charge and the provider refund run outside the DB transaction, because an idempotency
key makes a replay reconcile. Then the invoice legs and the plan apply commit in a single
transaction. Thus there is no window in which the customer is charged and the plan is not applied.

The refund targets the invoice that paid for the current coverage of the **outgoing** plan. The
amount has a cap of the unrefunded remainder of that invoice, and the core records it on
`refunded_minor`. The lookup excludes the charge leg of the switch **by invoice id**.
`provider_event_id` is nullable, thus a `!=` on that key drops each row that has none. Thus a switch
can never refund the payment that it just took.

**A source invoice that the switch refunds in full flips to `refunded` (2026-09-30).** The closing
transaction of the switch sets the source invoice to `refunded` when the cumulative total of this
leg reaches `amount_minor`. The gate is the cumulative total of the leg, not the value on the row,
as in the admin refund: a concurrent leg that is still in flight must not flip the status for money
that can fail to move. A failed refund call releases the reservation and does not flip the status.
The source is always a subscription invoice, thus the flip has no grant or credit to revoke. Before
this change, a fully refunded source stayed `paid`: the admin console offered a Refund action on it,
and the server refused that action with a 400. `refunded_minor` stays off the wire. Thus the admin
refund dialog states "the remaining unrefunded amount" and shows the total of the invoice.

**The core records the charge leg before the money moves (2026-08-26).** A plan change is
user-driven and runs one time. Unlike a renewal, it has no later scan to reconcile it.

A charge before the record left a window: the 20 s provider deadline, a pool timeout, or a restart.
In that window a captured payment ended with no invoice, no ledger row and no log line. An
unrecorded charge is not even refundable through the administrator console, because that route takes
an invoice id.

Thus the core plants the charge leg as a `pending` invoice under
`change-charge:{sub}:{seq}:{plan}` *before* `chargeOffSession`. The row starts with an empty
`provider_invoice_ref`. The true reference of the provider overwrites it in its own committed write
the moment that the call returns. The renewal charge uses the same plant-before-charge
construction.

The row stays `pending` until the closing transaction settles it. Thus it stays out of the
refund-source lookup that runs between the two steps. The settle has a status guard. Thus this path
and the confirming webhook do the same flip, and exactly one of the two emits `InvoicePaidEvent`.

A charge that the provider **refuses directly** changes the planted row to `failed`. The row then
appears in the history of the customer, where nothing appeared before. This is intentional.

Each other rejection leaves the row `pending`. The deadline bounds our call and not the request of
the provider. Thus the result of the payment is still open. A write of `failed` contradicts a capture
that is already in flight, and it blocks the settle of the webhook. `ChargeDeclinedError` carries
that distinction. The provider throws it on a `canceled` payment. It extends
`ApiError` with `errors.billing.paymentDeclined`, a 409 since 2026-10-27: the provider refused the
payment method, which is a state of the customer and not an outage.

**Only then is a no-match loud.** The core always plants the row. Thus a confirming webhook whose
charge key matches no pending invoice is money that the core cannot account for.

The reducer reports that condition at `error` level. The counter behind it is
`billing_off_session_charges_unmatched_total{provider}`. The counter has no customer label, because
such a label makes the cardinality too large.

The condition stays a report and never a throw. A throw leaves the delivery in the `received` status,
and the reconciliation sweep then replays it forever.

Since 2026-10-20 the renewal charge and the closing-cancel charge (`renewal:` and `cancel:`) also
record before the provider is asked ([section 8](#section-8)), so they have the alarm too. A row that is already
settled with the same payment reference is a repeat delivery and stays silent. `isPlantedBeforeCharge`
(`server/src/modules/billing/utils/charge-keys.util.ts`) is the single place that says which flows have earned the
alarm.

**The keys of a switch include the count of committed switches (2026-10-11).** The keys were
`change-charge:{sub}:{plan}:{periodEnd}` and `change-refund:{sub}:{plan}:{periodEnd}`. A switch back to
a plan that was used earlier in the same period got the keys of the earlier switch. YooKassa keeps an
`Idempotence-Key` for about 24 hours and returns the first payment for it. Thus a Pro to Business to
Pro to Business sequence took no money for the third switch and still applied Business, and
`recordChargeRef` overwrote the reference of the first charge. The refund leg of the third switch
lost its `orIgnore` insert and had no row.

`subscriptions.plan_change_seq` counts the committed switches. The guarded write of
`commitPlanChange` increments it, thus only a committed switch moves the keys. A switch that failed
or crashed keeps its keys, and a retry reconciles onto the same rows. The keys are:

- `change-charge:{sub}:{seq}:{plan}`. The charge depends on the target plan. Thus a retry to another
  target gets a new key and is not settled by the payment for the first target. Such a retry is
  refused, see below.
- `change-refund:{sub}:{seq}`. The refund depends only on the outgoing plan and the remaining days.
  Thus a retry to any target finds the leg of the attempt that did not commit.

A retry finds a charge row that is already `paid` (the webhook settled it) and does not call the
provider again. The refund leg row is inserted as `pending` in the transaction that reserves the
amount on the source invoice. A retry finds that row, refunds the same amount from the same source
with the same key, and does not reserve again. A leg that is already `refunded` is not refunded
again. A failed refund call releases the reservation and deletes the `pending` row in one
transaction. The closing transaction changes the row from `pending` to `refunded`.

Rejected: a key on `version`, because `claimChange` increments it on each attempt and a retry after a
crash then charges again; a key on the id of the refund source, because a sequence through a free
plan reuses a source after a leg refunds it in full.

**A retry to another target is refused while a switch is unfinished (decided 2026-10-11).** A switch
to Business that crashed after its charge leaves the charge row of the current `seq`, and the webhook
changes it to `paid`. A retry to Max then charged again under its own key. Its refund took the newest
`paid` fixed invoice, which was the Business charge. A real-PostgreSQL probe showed 193 333 for
Business, 333 333 for Max and a refund of 66 000 from the Business payment. The Business money stayed
with the merchant.

Thus `assertNoUnfinishedSwitch` runs under the claim, before both legs. It looks for a charge row of
the current `seq` for another plan (`provider_event_id LIKE 'change-charge:{sub}:{seq}:%'`) in the
status `pending` or `paid`. When it finds one, the switch answers 409 `planChangeUnfinished`, and the
English message names the plan of that row. A `failed` row is a decline with no money and does not
block. A retry to the charged plan finds its `paid` row, does not charge again, and keeps that row out
of the refund source by id. The check runs for a switch with no charge leg too, because a downgrade
also takes its refund from the newest `paid` invoice. `previewChange` runs the same check, so the
preview of another target answers the same 409 and quotes no credit from the unfinished charge.

**The preview of a retry reads the rows of the earlier attempt (2026-10-12).** The preview of the
charged plan reads the charge row and the refund leg of the current `seq`, as the retry does. A
`paid` charge row gives `chargeMinor` 0, because the retry does not charge again. A `pending` leg
gives its `amountMinor` as the credit, and a leg in another status gives 0. With no leg, the credit
comes from the refund source, with the charge row excluded by id. `refundLegSource` is the one query
of the source for the preview and for `reserveProrationRefund`. Before this change, a
real-PostgreSQL probe showed a "Due now" of 127 333 for a retry that charged nothing and refunded
66 000.

Rejected: refund the unfinished charge and then accept the new target. It adds a third money leg to a
path that already has a crash window, and the design chose that the user finishes the charged switch.

**The apply is a guarded two-column write and never a whole-entity save.** The core reads the
subscription entity before the provider round trip. A commit of the whole entity writes back each
column as it was at that moment. Thus it reverts each write that landed during the call, such as a
cancellation, a dunning write or a period advance.

Thus the apply updates `plan_key` and `billing_mode` only. The guard is
`{ id, version = <claimed>, billing_mode = <claimed>, status IN (trialing, active), cancel_at_period_end = false }`,
plus `current_period_end = <read>` on a self-managed row.
The `billing_mode` term stays from the time of the postpaid mode switch; every subscription is now
`fixed`, thus it always holds. The `current_period_end` term makes a switch lose to a renewal that ran past an expired lease,
and the `version` term makes it lose to a renewal scan that took the row from that lease, even
when the renewal has not advanced the period yet ([section 5](#section-5)). Then the
code reads the row again for the response. A guard miss answers 409.

There is one asymmetry. On the self-managed path the invoice legs still commit when the guard misses,
because the money already left. The paid webhook only settles an invoice that this path planted.
Thus a rollback of the legs leaves a true payment with no record. The proration charge is then
recorded and refundable. A refund leg is reserved only while the change still owns the period it
priced ([section 17.4](#section-17-4)), so a refused switch never refunds from the invoice of a newer period.

The same reasoning applies to each cancel writer, that is the self-service route, the administrator
route and the user-deleted listener. Each writer asks the provider first. Thus each writer writes
only its own cancel columns, through the shared `cancelFields` helper.

**The rule now belongs to the module and not to the change path.** A write that reads a row, waits
for something, and then persists the row must name the columns that it owns and pass them to
`update`. A whole-entity `save` is only for an insert, and for a row that stays under
`pessimistic_write` for the full window. The refund reservation is such a row.

A person converted four paths on 2026-08-26:

- The subscription snapshot of the webhook reducer. It now writes `status`,
  `cancel_at_period_end`, `plan_key` with the `billing_mode` of that plan, the period bounds and
  `trial_end`. It
  never writes the local-only columns
  `dunning_attempts`, `next_renewal_attempt_at`, `version`, `billing_anchor_at`,
  `renewal_notice_for` and `payment_method_id`.
- The first-payment activation of the self-managed path.
- The payment-method re-bind.
- The billing-region change.

The two paths that move a pointer onto a live subscription are the activation and the re-bind. The
re-bind repeats `status IN (open)` on the write. The activation is narrower: its guard is
`{ id, status = 'incomplete', plan_key = <plan of the payment> }`, and it stores the card only after
that write affects a row. Thus a cancellation that commits during the window wins the row and is not
reverted. If the activation affects no row, it also withholds `SubscriptionActivatedEvent`, because
it activated nothing.

**A first payment that activates nothing is refunded in full (2026-10-11).** A YooKassa checkout
opens a new payment each time, with a random `Idempotence-Key`, and reuses the `incomplete` row.
Thus a buyer could pay two first payments for one period (two tabs), or pay the link of a cheaper
plan after a later checkout moved the row to a dearer plan, and get the dearer plan. The payment
metadata carries `planKey`, and the webhook passes it to the reducer. Postgres checks the guard again
after the row lock, thus of two concurrent first payments only one activates. When a self-managed
subscription payment with an amount above 0 activates nothing (the row is already active, carries
another plan, or was cancelled), the reducer emits `FirstPaymentUnclaimedEvent` after commit. A
trial binding moves no money and emits nothing. `FirstPaymentUnclaimedListener` calls
`BillingAdminService.refundInvoice` for the whole invoice, so the provider key is the admin key
`refund-{invoice}-{cumulative}` and a replay is safe. A failed refund is logged at `error`, and the
invoice stays `paid` for an administrator. This applies to YooKassa the decision recorded for
Paddle on 2026-09-30. Rejected: one pending payment per checkout through a stable
`Idempotence-Key`, because it covers neither two different plans nor a payment made after the
provider key store expired.

On the customer row, `PUT /billing/region` writes `provider_override` alone. Thus the
`default_payment_method_id` from a payment-method webhook is not lost. A loss of that value leaves
the customer with no autopay token, and dunning then cancels a paying customer.

<a id="section-17-5"></a>

### 17.5 YooKassa SDK coverage: confirmed, no gap

In `@a2seven/yoo-checkout@1.1.4`, `ICreatePayment` exposes `save_payment_method`,
`payment_method_id`, `receipt` (`IReceipt`), `confirmation`, `capture`, `metadata` and
`merchant_customer_id`. `createRefund` and `createReceipt` are present. `createPayment`,
`capturePayment` and `cancelPayment` support `Idempotence-Key`.

Thus the SDK covers the first payment, the zero-amount binding, the off-session autopayment, the
54-FZ receipts for a payment and a refund, and the idempotency. No direct-REST fallback is necessary.

<a id="section-18"></a>

## 18. Availability gating: hide billing when no provider is configured

**Requirement.** If the credentials of a billing provider are not configured, the feature is not
available in the UI.

**Mechanism: reuse the verified pattern of the OAuth provider flags.** That pattern holds
`shared/src/constants/oauth-provider-flags.constants.ts`, the server
`OAuthProviderFlagAttributesRegistrar`, the attribute rules in `server/src/seeders/feature-flags.seeder.ts`, the
client that hides the OAuth block when no flag resolves true, and the mock
`OAUTH_CONFIGURED_ATTRIBUTES`, which treats each provider as configured. Billing mirrors the pattern
exactly:

1. **Configured signals that come from the environment.** No secret leaks, because the signals are
   booleans. They are `paddleConfigured = !!(PADDLE_API_KEY && PADDLE_WEBHOOK_SECRET)` and
   `yookassaConfigured = !!(YOOKASSA_SHOP_ID && YOOKASSA_SECRET_KEY && REDIS_URL)`. YooKassa needs
   Redis because its renewals run on the BullMQ queue ([§14](#section-14)). A
   `BillingConfiguredAttributesRegistrar` registers them as custom attributes. It mirrors the OAuth
   registrar.
2. **A public feature flag `billing`** with `public: true`. The seeder gives it an attribute rule:
   include when the custom attribute `billingConfigured` is `eq` `true`, where
   `billingConfigured = paddleConfigured || yookassaConfigured`. If the flag is off, or if no
   provider is configured, the flag does not resolve and the UI stays hidden. The value of that rule
   must stay the boolean `true`. The evaluator compares with `===`, so the string `"true"` hides the
   whole billing UI, and the server accepts that string because it is legal for another rule. The
   admin rule editor keeps the type of the value for this reason. This is a rollout use
   and a kill-switch use, which [section 6](#section-6) permits for a flag. It is different from the per-provider
   flags `billing-paddle` and `billing-yookassa`, which are an
   administrator kill switch that the geo-router reads. It is also different from an entitlement.
3. **Client.** The billing navigation entry, the routes and the pages render only when the `billing`
   flag resolves true. They use `FeatureFlagsStore` and `*nxsHasFeature`, as the OAuth block does.
   This includes the anonymous pricing page.
4. **Server defense in depth.** A hidden UI is a UX measure and not the security boundary.
   `resolveProvider` answers 501 `providerNotConfigured` for an unconfigured provider and 503
   `providerUnavailable` for a provider that the flag turned off. The checkout
   endpoint and the change endpoint reject a request when no provider is configured for the geography
   of the customer. Thus a request that a person makes against a hidden endpoint still fails closed.
5. **Mock-server.** The mock treats the two providers as configured for development and for E2E. It
   mirrors `OAUTH_CONFIGURED_ATTRIBUTES`. Thus Playwright exercises the billing UI.

Granularity: one `billingConfigured` value, for any provider, controls whether billing appears at
all. `resolveProvider` shows a per-geography message at checkout. Thus a RU user sees billing when
Paddle is configured, but gets a clear error when YooKassa is not configured. A per-provider UI gate
is possible later and needs no schema change.

<a id="section-19"></a>

## 19. Billing region: automatic by default, with a manual override

**Requirement.** The system selects the billing system (RU or the rest of the world) automatically by
default. The user can also change it manually.

**How this agrees with decision 11 (no in-place cross-provider migration).** The manual override
selects the provider of the *next* checkout or new subscription. It does **not** add an in-place
migration of a *live* subscription between two providers, which stays out of scope. Thus this is
additive and consistent, and not a reversal.

- **Model.** `Customer.provider_override` is a nullable `BillingProviderId`. A `null` value means
  automatic.
- **Resolution** (`resolveProvider`, which supersedes the order of [section 4](#section-4) and of item 4 of [section 18](#section-18)):
  `effective = providerOverride ?? geoDefault(country)`. `effectiveProviderId` in
  `shared/src/utils/billing-rules.ts` is the one owner of this rule. `resolveProvider`, the region view and the product catalog
  call it directly, and the mock calls the same function. `geoDefault` gives `yookassa` for RU and
  `paddle` for each other country. Then the effective provider must be **enabled** by the
  administrator flag (its full evaluation for the user of the customer) and **configured** in the
  environment. A provider that is not configured answers 501, and one that the flag turned off
  answers 503.
- **Automatic detection of the geography (changed 2026-11-16).** `Customer.country`
  and `currency` come from `billingGeo` (`shared/src/utils/billing-rules.ts`) at the creation of the
  customer: the declared country of residence (`users.residence_country`), with RUB for RU and USD
  for every other country. Only an account with no declared country (an administrator created it,
  and it has not answered the prompt) falls back to the locale (`geoFromLocale`). The region view of
  a user with no customer uses the same rule. Thus the default provider follows the data region:
  every country that a cell accepts maps to the provider of that cell. The client keeps
  `geoFromLocale` only for an anonymous visitor (`resolveDisplayProvider`).
  Decisions (decided 2026-11-16): the stored `country` does not follow a later change of the
  residence, and no migration rewrites old rows. Production has no real user yet, and a change
  inside one cell does not change `geoDefault`. One residual case: a customer that an account with
  no country created keeps the locale geo after the declaration; the manual override corrects it.
  The legal jurisdiction ([section 23](#section-23)) still follows the effective provider, because a payment
  accepts the terms of its provider.
- **The manual switch endpoint.** `PUT /api/v1/billing/region` takes the body
  `{ region: 'auto' | 'ru' | 'world' }`. It sets `providerOverride` to `null`, `yookassa` or
  `paddle`. It is scoped to `req.user`. Add it to `routes.json` and run `check:routes`.
- **The availability guard.** The endpoint refuses a region whose effective provider is not
  available: not enabled by the administrator flag, not configured, or not registered
  (`BillingService.isProviderAvailable`, the same conditions that `resolveProvider` asserts at
  checkout). The answer is 403 with `errorKey` `errors.billing.regionUnavailable` (409 before
  2026-10-27), and the stored region does not change. Without this guard the region was accepted and
  every checkout then failed with a 5xx. The guard runs before the active-subscription guard, so a user is never told to cancel a
  subscription for a region that checkout would refuse. `auto` is checked against the geo default.
- **The active-subscription guard.** If the customer has a subscription that is not canceled, and the
  provider of that subscription is not the new effective provider, the endpoint **rejects** the
  request with 409 and `errorKey` `errors.billing.regionChangeBlocked`. The error message tells the
  customer to cancel the current subscription first, because
  there is no cross-provider migration. The override is freely settable when there is no active,
  trialing or past_due subscription. It then applies to the next checkout.
- **An unpaid self-managed checkout does not block (2026-10-21).** A YooKassa checkout that the
  user left unpaid keeps an `incomplete` row with `lifecycle_owner = 'self'`, and the settings page
  shows it as no subscription. A region change to another provider cancels that row, as checkout
  does: the write is guarded on `{ id, status = 'incomplete' }`. If the first payment activated the
  row first, the write affects no row and the answer is `regionChangeBlocked`. A first payment that
  arrives after the cancel activates nothing and is refunded ([section 17.4](#section-17-4)). A provider-owned
  `incomplete` row still blocks, because it has a subscription at the provider.
  Checkout applies the same rule (2026-11-10). It reuses or cancels only a self-managed `incomplete`
  row. Over a provider-owned `incomplete` row it answers 409 with `errors.billing.alreadySubscribed`,
  writes nothing and opens no provider checkout. Before this change checkout canceled that row
  locally, and the subscription stayed alive at the provider with no local row. The user cancels
  at the provider first.
- **UI.** A "Billing region" control is on the pricing page and in the settings. Its values are
  `Auto (detected: <X>)`, `Russia` and `International`, and the default is `Auto`. The control stays
  hidden when fewer than two providers are available, because there is no choice to offer. One
  exception: when the stored region resolves to a provider that is not available, the control shows
  with one available provider, so that the user can leave the region that checkout refuses.
  `GET` and `PUT /billing/region` return `availableProviders`, computed with
  `BillingService.isProviderAvailable`, and the client reads the rule from that list. The control
  obeys the availability rule of [section 18](#section-18). When `availableProviders` does not contain
  `effectiveProvider`, the pricing page shows a notice above the plans and disables "Choose",
  "Buy" and the donation form, because checkout and purchase would answer 501 or 503. With no region
  loaded (an anonymous visitor), the actions stay enabled. The same response carries
  `termsVersion`, the terms version that a payment on `effectiveProvider` must accept, or null while
  those terms are a draft ([section 23](#section-23)).
- **Defense in depth.** The server applies the resolution and the guard, and does not depend on the
  UI. The mock-server mirrors the endpoint and both guards, and the 503 of checkout and purchase for a disabled provider.
  The mock treats every provider as configured, so only the administrator flag makes a provider
  unavailable there; E2E sets that flag with `POST /__control/billing/provider-enabled`.
- **Future scope, not v1.** A guided flow can later cancel at the period end and subscribe again on
  the new provider. That flow permits a region change during a subscription. It is still not an
  in-place migration.

<a id="section-20"></a>

## 20. One-time payments (SKU, credit packs, custom amount)

**Requirement.** The system supports a standalone one-time payment, outside a subscription, in three
forms: (a) a fixed SKU or product, (b) a credit pack, and (c) an arbitrary amount.

The feature reuses the provider-agnostic core, the region gate of [section 19](#section-19) and the availability
gate of [section 18](#section-18). It needs no rework.

**Milestone split.** Form (a) and form (c) are **M4**, which depends on **M1 only** and is fully
**independent of usage**. A donation has `type 'custom'` and `grant null`, thus it never touches the
credits or the usage subsystem. Form (b) is **M5**, which depends on **M2**, because a customer
spends credits as usage. Thus a donation and an SKU can ship directly after M1, and they do not wait
for the usage subsystem.

**Provider support (verified).** YooKassa `createPayment` is a one-time payment by nature. It takes
an amount and a `receipt`, and it has no `save_payment_method`. Paddle uses
`transactions.create({ items, customerId, currencyCode, customData })`. A catalog SKU goes through
`priceId`, and an arbitrary amount goes through an inline price in `items`. Paddle.js completes the
payment in the browser with the returned transaction id. The `transaction.completed` webhook is
already in our event set of [section 10](#section-10). `getInvoicePDF` is available.

<a id="section-20-1"></a>

### 20.1 Model (new tables; M4 extends the M0 `Invoice` with an ALTER)

- **Product** (`billing_products`): `id, key (unique), name, description, type ('sku'|'credits'|'custom'), prices (jsonb), grant (jsonb nullable), active, created_at, updated_at`. `prices` holds one entry for each provider. An `sku` or a `credits` entry holds `{ currency, amountMinor, paddlePriceId? }`. A `custom` entry holds `{ currency, minAmountMinor, maxAmountMinor }`. `grant` holds `{ credits: N }` for credits, or `{ entitlement, durationDays? }` for an sku.
- **Invoice** (an ALTER on `billing_invoices`): add `product_id (nullable FK)` and `kind ('subscription'|'one_time')`. Changed on 2026-11-24 (migration `add-settings-audit-outcome`): `product_id` is a plain id with no foreign key, because the product is a settings row and the settings move to another database. No route deletes a product; a reader that finds no product row (the refund clawback, `purchasedProduct`) grants and takes back nothing, as for `product_id NULL`. A one-time invoice has `subscription_id NULL` and `kind 'one_time'`. M0 does not change. The M4 migration adds the columns with the default `'subscription'`.
- **CreditBalance** (`billing_credit_balances`): `customer_id (PK), balance_units (int), updated_at`.
- **CreditLedger** (`billing_credit_ledger`): `id, customer_id, delta, reason ('purchase'|'usage'|'refund'), ref_invoice_id (nullable, SET NULL), created_at`. A customer spends credits as usage: `MeteringService.consume` debits each use ([section 22.2](#section-22-2)). The column `ref_usage_record_id` (nullable, SET NULL) ties a debit to its record.

  *M5 implemented this with two changes against the sketch.* It dropped `ref_usage_id`, because the
  consumption is aggregated for each usage invoice and `ref_invoice_id` carries the link. It dropped
  `'adjust'` from the reason set, because only the values that the code writes exist. `CreditService`
  owns each change of the balance as an atomic SQL upsert with a ledger row, on the transaction of
  the caller. The exactly-once property comes from the winning unique `provider_event_id` invoice
  insert of the caller. The clawback rides on the one-way flip of the invoice from paid to refunded.
- **CustomerGrant** (`billing_customer_grants`): `id, customer_id, entitlement, source_invoice_id, expires_at (nullable), revoked_at (nullable), created_at`. This table serves form (a), that is an SKU that unlocks an entitlement. `EntitlementService.capabilitiesFor` gives the union of the subscription entitlements and the active grants. An active grant is not expired and not revoked.

<a id="section-20-2"></a>

### 20.2 Provider interface extension

The new method is
`createOneTimePayment(customer, { amountMinor, currency, description, receiptItems, productId, urls, paddlePriceId? }) -> { url?, sessionRef }`.

YooKassa returns a confirmation URL. Paddle returns the transaction id for Paddle.js, with the
collection mode set to automatic. Paddle also returns a `url` when it gives a hosted checkout. The
`{ url?, sessionRef }` shape is the same abstraction as `startCheckout`.

*The implementation made two practical additions to the parameters of the sketch.* `productId`
lets the paid webhook reduce onto the correct product. `urls` is necessary because the redirect
confirmation of YooKassa needs a `return_url`, and Paddle uses it as the return of the hosted
checkout.

The product must come from a field that only our server writes:

- **YooKassa.** The server creates the payment, thus the metadata carries `kind 'one_time'` and
  `productId`.
- **Paddle, `sku` and `credits`.** The transaction custom data carries only `kind 'one_time'`, and the
  reducer finds the product whose `prices.paddle.paddlePriceId` is the paid `items[].price.id`. A
  browser can write the transaction custom data ([section 8](#section-8)), thus a `productId` there could buy the
  5000-unit pack at the 500-unit price. A fixed-price product with no `paddlePriceId` has no catalog
  price to match, thus `POST /billing/purchase` refuses it on Paddle with 500 `productNotConfigured`. This is
  the same kind of answer that `startCheckout` gives for a plan with no Paddle price id (500
  `planNotConfigured`).
- **Paddle, `custom`.** The amount needs an inline price, which has no catalog id. The `productId`
  rides in the custom data of that inline price. Paddle.js cannot create an inline price, thus the
  browser cannot write it. The usage charge key uses the same channel.

A one-time payment that matches no product is recorded as a paid invoice with `product_id NULL`, and
it grants nothing. The refund clawback reads `product_id`, thus it takes back exactly what was
granted. A `product_id` whose product row is gone takes back nothing (no foreign key since
2026-11-24, see the Invoice entity above).

**The catalog is read before the transaction, not in it (2026-11-24).** The webhook reducer reads
the plans (subscription snapshot) and the products (one-time payment) before the transaction that
writes the subscription, the invoice, the grant or the credits. The refund reads the purchased
product between its pricing and its settling transaction. The plans and the products are settings
data, and the regional database split ([section 12](./architecture.md#section-12) of `architecture.md`) puts them in another database than those rows. No catalog
read took a lock, and the settling transaction still reads the invoice under its row lock, so the
order changes no result.

**The catalog has its own data source (2026-11-24).** `Plan` and `Product` are entities of the
`settings` TypeORM data source (`SETTINGS_DATA_SOURCE`, `server/src/data-sources.ts`), and every
billing and entitlement service injects their repositories from it. The regional (default) data
source does not register them, so a billing transaction cannot read a catalog row by mistake: its
manager fails with "No metadata". In production both sources use one database in two schemas
until the split; the CI server e2e runs with the settings in a database of their own
(`SETTINGS_DB_NAME`), so a billing statement that joins the catalog fails there.

**Each pool records a change of the catalog (2026-12-01).** Every 10 s one node of a pool compares
`plans` and `billing_products` with `billing_catalog_snapshot`, a one-row regional table, and writes
one audit row `BILLING_CATALOG_CHANGE` for each difference, in the transaction that stores the new
snapshot (`CatalogWatchService`, [MR-D17](./architecture.md#mr-d17) of `architecture.md`). It reads the rows and not the
settings change log, because the role that writes the catalog can also delete log entries. The
Grafana rule "Billing catalog changed" fires for 15 minutes after a change. "Billing catalog watch
stopped" fires when no run ended for 60 s. A seeder that adds a record and the SQL of the operator below fire it too: the operator expects that alert.

**The price ids are an operator step.** A Paddle price id belongs to one Paddle account, thus the
plan and product seeders do not write `providerPriceId` or `paddlePriceId`. No API edits `prices`,
and the seeders only create rows. Before Paddle is turned on, the operator writes the ids with SQL
(`docs/server/modules.md`, "Paddle needs catalog price ids"). Each active paid plan needs one, the usage
plan included, because the checkout and the change-plan dialog offer each of them as a target.
Paddle accepts a recurring price of 0 for the base of the usage plan. Free needs none: since
2026-11-13 checkout and plan change refuse it ([section 7](#section-7)). Until then, the Paddle checkout, the plan
change, its preview and the purchase of each `sku` or `credits` product answer 500
(`planNotConfigured`, `productNotConfigured`). This fails
closed. An admin editor for prices is not in scope. The mock seed carries placeholder
`providerPriceId` values on its plans and `paddlePriceId` values on its products, so that the mock
checkout, plan change and purchase flows run. The mock answers the same 500 when an id is missing.

The one-time marker also makes the providers drop a failed or canceled one-time webhook. Nothing is
pending locally, and there is no dunning signal. The marker also stops the YooKassa success webhook
from looking like a subscription first payment, thus there is no card save and no activation.

<a id="section-20-3"></a>

### 20.3 API (user)

- `GET /billing/products` returns the active products, priced for the resolved provider of the
  caller. Refer to [section 19](#section-19). The list holds the fixed-price `sku` and `credits` entries, and the
  `custom` entries whose price carries the amount bounds.

  *The first specification did not have `custom`.* A later change folded it back in. The donation form takes
  the bounds and the currency from the catalog, thus the client hardcodes no money fact.
- `POST /billing/purchase` takes `{ productKey }` for an sku or for credits. For a custom amount it
  takes `{ productKey, amountMinor }`, and the server validates the amount against the minimum and
  the maximum. **The server is the authority on the price of an sku and of credits.** Never trust an
  amount from a client. The route calls `resolveProvider`, then `createOneTimePayment`, and then the
  checkout. Since 2026-11-14 it also takes `acceptedTermsVersion`, as `POST /billing/checkout` does
  ([section 23](#section-23)).
- `GET /billing/credits` returns the current balance.
- `GET /billing/entitlements` returns the resolved entitlements of the caller. Refer to [section 6.1](#section-6-1).
- Add each route to `routes.json` and run `check:routes`.

*The implementation of the products and the purchase adds two notes.* The products read resolves the
provider WITHOUT the availability assertion, which mirrors `GET /billing/region`. Thus the catalog
stays readable while a provider is disabled. The purchase answers with the shared
`PurchaseSessionResponse { provider, url | null, sessionRef }`, because Paddle can complete the
payment in the browser. The optional note of the buyer on a custom purchase travels as `description`,
and the code sanitizes it into the receipt line. `GET /billing/credits` shipped in M5 and returns
null until the customer buys a pack. The demo seeder ships a `report-pack` sku, a bounded `donation`
custom product, and three `credits` packs of 500, 1000 and 5000 units.

<a id="section-20-4"></a>

### 20.4 Effects of a paid webhook

Each effect is idempotent. It applies one time for each paid Invoice, through `provider_event_id` and
the transition to paid.

- **credits.** Add `grant.credits` to `CreditBalance`. Write a `CreditLedger('purchase')` row. *M5
  applies this in the invoice transaction of the reducer, with the same idempotency as the sku
  grant.*
- **A metered use.** `MeteringService.consume` spends the units as a `CreditLedger('usage')` row
  with `ref_usage_record_id` ([section 22.2](#section-22-2)). No invoice spends units since 2026-11-13.
- **An sku entitlement.** Insert a `CustomerGrant` row. The expiry comes from `grant.durationDays`.
  Without that value the grant is permanent.
- **custom.** There is no grant. The system writes the paid Invoice and the receipt only. This is a
  donation or a payment by invoice.

<a id="section-20-5"></a>

### 20.5 54-FZ, refunds and security

- 54-FZ needs a `receipt` on each one-time payment and on each refund at YooKassa. Paddle is a
  Merchant of Record and supplies its own invoice, through `getInvoicePDF`. The subject and the
  settlement method of each line are in [section 22.6](#section-22-6): a credit pack is a prepayment.
- **Refund.** The administrator does the refund on the Invoice, and it reuses [section 11](#section-11).
  For credits, the system writes a `CreditLedger('refund')` row and deducts the units. The balance can
  become negative, and a metered use is then refused until the customer adds credits:
  `MeteringService.consume` answers 409 `errors.billing.insufficientCredits` while the balance is
  below the units of the use. A replay of a key that the system already recorded still answers. A
  clawback that takes the balance from above 0 to 0 or below emits `CreditBalanceCrossedEvent`, so
  the pay-as-you-go entitlements stop at once (2026-11-13). For an sku, the system revokes the
  `CustomerGrant`. For a custom amount, the system does a plain refund.

  *M5 runs the credits clawback and the sku revocation when the cumulative refunds reach the total of
  the invoice. Refer to the cumulative-tracking note below.*
- **Threat model.** The threats are: tampering with the amount (the server is the authority for an
  sku and for credits, and a custom amount has a bounded minimum and maximum), a duplicate grant (the
  grant applies one time for each paid Invoice), IDOR (each read is scoped to `req.user`), a clawback
  after the customer spends the credits (the balance can go negative and the system blocks usage), an
  unsafe custom `description` (the system sanitizes it), and a Paddle.js checkout whose custom data
  names a dearer product than the paid price (the product comes from the paid price id, refer to
  20.2).

*The implementation of the refund revocation adds one refinement.* The system revokes the grant only
when the invoice flips to `refunded`. The credits clawback stayed in M5.

*A change of 2026-10-13 changed how the client learns about the revocation.* Before, the refund
invalidated the cache with a direct call to `EntitlementService.invalidateUser` and sent no push, so
the client mirror kept the revoked capability until the next reload. Now, after the commit, the
refund emits `InvoiceRefundedEvent(userId, invoiceId)` when it revoked a grant. The event is in
`ENTITLEMENT_CHANGING_EVENTS`, thus the listener of [section 6.1](#section-6-1) invalidates the cache and then pushes
`entitlements_updated`. The refund does not reuse `InvoicePaidEvent`, because the semantics of that
event are wrong for a refund. A partial refund, a refund of a `custom` purchase and a refund of a
credit pack revoke no grant, thus they emit nothing. The mock does the same.

*Cumulative refund tracking came later.* The Invoice carries the integer `refunded_minor`, with a
default of 0 and `@Exclude` on the wire. The value accumulates across the partial legs. A refund that
pushes the cumulative refunds past `amount_minor` is rejected with a 422. The invoice flips to
`refunded` as soon as the cumulative refunds reach the total. That one-way flip from paid to refunded
runs the grant revocation and the credit clawback exactly one time.

This closes an earlier gap: two partial legs whose sum was the total left the invoice `paid` and kept
the grant and the credits. The idempotency key of the provider is keyed on the cumulative total after
the leg. Thus two sequential partial legs are distinct, and a replayed leg deduplicates.

<a id="section-20-6"></a>

### 20.6 Policies (defaults, which a flag can change)

- An sku grant is permanent unless `grant.durationDays` has a value.
- A custom amount requires a minimum and a maximum for each product. There is no unbounded charge.
- A refund of credits that the customer already spent makes the balance negative. The system then
  blocks usage until the customer adds credits. There is no automatic write-off of the debt.

<a id="section-21"></a>

## 21. UI wireframes and design direction

**Design direction.** This is a brownfield feature. It must honor the existing system and improve the
composition.

The billing screens are inside the current Angular Material app. Thus they reuse the existing theme
tokens, type scale, `func.rem()` spacing, form-field rhythm, light and dark themes, and EN and RU
translations. Add no new font and no palette that clashes.

The distinctiveness comes from the composition and the clarity, and not from a new visual language:

- **The featured plan gets the emphasis.** The recommended tier (Pro) has an outline in the
  primary color, a filled button and a "Most popular" chip. Thus the eye finds it first. The other tiers stay calm.
- **The money is always unambiguous.** The currency follows the resolved provider of [section 19](#section-19). An
  amount is right-aligned and uses monospaced tabular figures. The proration shows as an itemized
  mini-ledger, with a credit line and a charge line, and it ends in a bold "Due now".
- **A status is a semantic Material chip.** `active` is success. `trialing` is info. `past_due` is
  warn. `canceled` is neutral.
- **A zero state or an empty state is confident.** Examples are "No subscription yet - explore plans"
  and "0 credits - top up". Each state has one clear primary action.
- **The region and the availability stay quiet.** The region selector appears at the top right only
  when two or more providers are configured. Refer to [section 18](#section-18) and [section 19](#section-19). If not, it stays
  hidden.
- **The layout is responsive.** The plan cards go from 3 in a row to 1 in a row below a tablet in
  portrait orientation. The invoice table and the subscription table become stacked cards on a
  handset, which is the pattern of the users table. Obey the existing overflow checks.
- **Accessibility and motion.** A card is traversable with a keyboard. The active plan has
  `aria-current`. The focus-visible ring comes from the theme. The plan cards have one restrained
  staggered reveal at load. Add no other motion.

The wireframes below assume a desktop of approximately 1200 px. Each list gives the blocks of a
screen from top to bottom and the sample values. It shows the intent of the layout. It is not the
final styling.

<a id="section-21-1"></a>

### 21.1 Pricing page

- Header: the title "Plans" and the subtitle "Pick what fits - switch anytime". At the right, the
  region select "Region: Auto . Russia".
- Paid block header: "Paid plans" and the toggle "Subscription | Pay as you go".
- Plan cards, in one row from left to right:
  - FREE: 0 RUB, "+ base", the button "Current".
  - PRO, with the "popular" badge: 990 RUB / mo, "+ reports", "+ API access", "+ data export",
    the button "Choose". This card has an outline in the primary color.
  - BUSINESS: 2 900 / mo, "+ all Pro", "+ priority", "+ limits", the button "Choose".

The wireframe shows a Free user on the subscription tiers. With "Pay as you go" the paid block
shows the pay-as-you-go card and a "How pay as you go works" panel (2026-11-13, [section 22.5](#section-22-5)). The
card shows "from &lt;the lowest unit price of a credit pack&gt; / unit" (0.80 RUB, or $0.008, with the seeded packs; `formatUnitPrice` keeps up to two digits below the minor unit)
and the action "Top up credits", which scrolls to the credit packs of the one-time section. An
anonymous visitor has no product catalog, so the card shows no price, and the action goes to the
sign-in. The panel says: you pay first, each use takes units, all capabilities work while the
balance is above 0, and they stop at 0. The page opens on "Pay as you go" and marks its card
current while the balance is above 0 and no subscription is entitled. For a subscriber,
each paid card that is not current shows "Change plan", which opens the billing settings (see the
subscription status sets above), and the Free card shows "Switch to the free plan", which opens the cancel
confirmation ([section 7](#section-7)). Below a tablet in portrait orientation, the Free card, the paid header and
the paid cards stack.

Below the plans, "Purchase terms" links the terms, the refund policy and the contacts of the seller
behind the prices on show (2026-11-14): the `ru` documents for YooKassa and the `intl` documents for
Paddle, through `legalJurisdictionForProvider` on the display provider of this section and of
[section 19](#section-19). YooKassa asks for the offer, the delivery of a digital product and the seller details
on the site; Paddle asks for terms and a refund policy that the navigation reaches. `BillingStore`
reports each region that it loads or sets, so the app footer links the same jurisdiction. The links
show only for a published version (`LEGAL_DOCUMENTS`); a draft shows outside a
production build only. While the terms of the effective provider are published, a checkbox
"I accept the terms of service" with a link to the terms shows above the plans, and "Choose", "Buy"
and the donation form stay disabled until the buyer checks it ([section 23](#section-23)).

<a id="section-21-2"></a>

### 21.2 Billing settings (with credits)

- Title: "Billing".
- First row, two cards:
  - "Current plan": "PRO . 990 RUB/mo . renews 12 Jul 2026", the buttons "Change plan" and
    "Cancel".
  - "Credits": "1 240 units", the button "Buy credits".
- "Payment method" card: ".... 4242 . exp 04/27", the button "Update".
- "Invoices" list, one row for each invoice:
  - "12 Jun 2026 . Pro . 990 RUB . Paid", the link "PDF".
  - "03 May 2026 . Credits . 500 RUB . Paid", the link "receipt".

Pay as you go (2026-11-13, [section 22.5](#section-22-5)): the credits card states the pay-as-you-go status from the
balance: on (above 0, no entitled subscription), off (0 or below), or waiting (a subscriber's
credits take over when the plan ends). With pay as you go on and no subscription, the current-plan
card reads "Pay as you go" in place of the Free empty state. The usage meter shows the units that
metered uses took this calendar month; it shows when the caller has credits or spent some this
month.

A load that failed is not an empty state. If the plans or the subscription did not load, the current-plan
card and the pricing page say so and have a "Retry" button. They do the same if the balance did not load
and there is no entitled subscription, because pay as you go can be on. The invoices list, the
payment-method card, the credits card, the usage meter and the one-time section do the same for their
own data. If the plan is not known, the page shows no balance, because the text beside it could be false.

<a id="section-21-3"></a>

### 21.3 Change-plan dialog with a proration preview

- Dialog title: "Change plan".
- The switch: "PRO -> BUSINESS".
- "Billing" radio group: "Subscription" (selected) and "Pay as you go".
- "Proration (today)" block:
  - "Unused Pro credit": - 430 RUB.
  - "Business until 12 Jul": + 1 290 RUB.
  - "Due now": = 860 RUB, in bold.
- Actions: "Cancel" and "Confirm".

If the catalog has no other paid plan, the dialog shows only the reason and "Cancel".

The dialog shows no usage note since 2026-11-13: no subscription is on the `usage` plan, thus a
switch closes no metered window ([section 22.4](#section-22-4)). The cancel dialog shows one text for every plan.

<a id="section-21-4"></a>

### 21.4 One-time: a donation (custom) and credit packs

Two cards in one row:

- "Support us (donation)". The purchase is `custom`: `grant=null`, no usage.
  - Radio group: "300 RUB", "500 RUB" and "Custom" (selected).
  - "Amount": 1500 RUB, with the range 50 to 50 000 RUB.
  - "Note (optional)": a text field.
  - The button "Pay 1 500 RUB".
- "Buy credits". The purchase is `credits`: it adds to the balance, and usage spends it.
  - Radio group: "500" for 500 RUB, "1000" for 900 RUB with the "best" badge (selected), "5000"
    for 4 000 RUB.
  - The button "Buy 1000".

<a id="section-21-5"></a>

### 21.5 Administrator subscriptions

- Header: "Billing . Subscriptions", a search field and a status select.
- Table columns: user, plan, status, provider, next date, row menu. Sample rows:
  - user@x.com, Pro, active, Paddle, 12 Jul.
  - ivan@y.ru, Business, past_due, YooKassa, 05 Jul.
- Row menu: "View", "Cancel" and "Refund".

<a id="section-21-6"></a>

### 21.6 Checkout return

`/billing/success` shows a confirmation card. It says "You are on Pro", shows the next billing date,
and gives a link to the settings. `/billing/cancel` shows a neutral "Checkout canceled" message and a
link back to the plans. The two pages poll the subscription endpoint for the confirmation, because
the webhook is the source of truth.

With a Paddle transaction id, `/billing/success` first shows "Opening the payment form" while the
overlay is open. It shows "Payment form unavailable" and a link back to the plans when Paddle.js
cannot open.

These wireframes are the layout intent for the billing UI. The final styling comes from the live theme tokens. Verify each screen visually against
the form-field rules and the responsive rules before a UI PR merges.

<a id="section-22"></a>

## 22. Prepaid pay as you go (APPROVED, 2026-11-13)

Status: **approved on 2026-11-13. The wallet (22.1 to 22.3 and 22.5) shipped on
2026-11-13.** [Section 1](#section-1) (row 4), [section 5](#section-5) (the ingest) and [section 8](#section-8) (the YooKassa loop, "a
cancellation charges nothing") now point here. The postpaid code that the wallet left unreachable
(22.4) was deleted on 2026-11-13 in a second change.

**Direction (2026-11-13).** Pay as you go works on prepayment. It opens every capability.
Each use is counted and paid from the prepaid funds. The paid capabilities switch off when the funds
end.

<a id="section-22-1"></a>

### 22.1 Wallet model: pay as you go is a balance, not a subscription

- Pay as you go is a positive credit balance (`billing_credit_balances`, [section 20.1](#section-20-1)). The buyer
  tops it up with the existing credit packs (`POST /billing/purchase`, type `credits`). There is no
  pay-as-you-go subscription row, no card binding, no renewal and no off-session usage charge.
- The `usage` plan row stays in the catalog as the definition of the pay-as-you-go tier: its
  `entitlements` and its `limits`. It is not purchasable, as Free is not
  ([section 7](#section-7)). Checkout, plan change and the preview refuse it with 422 and a new billing error key
  `payAsYouGoIsPrepaid`. Its `entitlements` become the full set: `reports`,
  `api-access`, `data-export`, `priority-support`.
- The price of a unit comes from the credit packs (500 RUB for 500 units, 900 for 1000, 4000 for
  5000). The `usage` plan prices are 0 and carry no unit price. The pricing
  card shows "from &lt;the lowest unit price of a pack&gt; per unit".
- Reason for this model: the credit balance, its row lock, its ledger, the purchase on both
  providers and the clawback exist and are proven ([section 20](#section-20)). A prepaid subscription row keeps
  the renewal, the metered window, the seal, the lease and the Paddle usage charge, which only
  postpaid billing needs. Paddle then needs no subscription for pay as you go, because a credit pack
  is a one-time transaction.
- Rejected: keep the `usage` subscription and charge a top-up at each boundary. That keeps every
  postpaid mechanism and adds a second balance rule.

<a id="section-22-2"></a>

### 22.2 Metering: `MeteringService.consume`

One server service debits units at the moment of use:

```
consume(
  customerId,
  { meterKey, units, idempotencyKey, occurredAt? },
  { audit? }
) -> { recordId, debited, replayed, balanceAfter }
```

- It runs in one transaction. As shipped (2026-11-13):
- Step 0, before the transaction: the meter catalog and the clock skew check ([section 5](#section-5)).
- Step 1: read the balance row `FOR UPDATE` (`CreditService.lockedBalance`; 22.4: no usage invoice
  holds units any more). The lock exists only when the balance row exists. Two debits of one
  customer serialize on it. A covered use (step 3) of a customer with no balance row takes no
  lock, so two requests with one key can both pass step 2: the unique index refuses the second
  insert, and the catch outside the transaction answers it as a replay.
- Step 2: a record with the same `(customer_id, idempotency_key)` is a replay: the same body answers
  the first record with `replayed: true` and debits nothing; another body gets 409
  `errors.billing.usageKeyReused`.
- Step 3: the free use of a subscriber (below): the record is inserted with the subscription, and
  steps 4 and 5 do not run.
- Step 4: fewer units than `units` refuses with 409 and the billing error key
  `insufficientCredits`, before anything is written.
- Step 5: insert the `UsageRecord` (no subscription), then `CreditService.spendOnMetering` writes
  the delta and a `CreditLedger('usage')` row with the nullable `ref_usage_record_id`. The reason
  column is `varchar(16)` (`server/src/migrations/regional/1795600000000-regional-baseline.ts`), thus the reason set needs no
  enum migration.
- `balanceAfter` is the balance after the call: after the debit, or the current balance for a
  replay and a free use.
- **Deviations from the proposal (2026-11-13).** The lock is taken before the insert, not after: the
  proposal inserted first and caught the unique violation as a replay, but in PostgreSQL that
  violation aborts the transaction of the caller. The unique violation is still caught outside the
  transaction: it answers the second of two covered uses with one key when no balance row exists
  (step 1), and a writer that skips `consume`. Rejected: lock the customer row in `consume`. The
  unique index already gives one record for each key, and the lock adds a wait to every use. The
  `manager` option is not built: no feature has
  its own transaction yet, and the crossing event must follow the commit of that transaction. It
  comes with the first metered feature, as `@MeteredRoute` does.
- **The meter catalog (2026-11-13).** `METERS` in `shared/src/constants` maps each meter key to
  the capability that it meters (`api_calls` -> `api-access`). It replaced the `meter_key` of the
  plans as the list of declared meters, and that column was dropped on 2026-11-17: `errors.billing.meterNotDeclared` answers a key outside
  the catalog. The closed type of the keys makes a producer typo a compile error.
- A customer whose entitled subscription plan has the capability of the meter is not debited: a
  fixed plan buys unlimited use for its period. `consume` then stores the use under its key with
  the `subscription_id` of the entitled subscription (`EntitlementService.entitledSubscription`),
  writes no ledger row and answers `debited: false`. A replay of that key answers
  `debited: false` too (`debited` is `subscription_id IS NULL`). A Free customer, and a fixed
  customer whose plan lacks the capability, are debited.
- **A covered use is recorded (2026-11-16).** Before, `consume` recorded nothing for a covered use,
  so no row held its key: a retry of the key after the plan ended reached the debit and took
  credits for a use that the plan had included. The reason not to debit was never a reason not to
  record; one key is one use, whatever the plan does later. A covered record keeps its
  subscription, so `subscription_id` tells it from a wallet use (null). `spentOnMetering` sums the
  ledger, so a covered use is not counted as spent. No subscription row is deleted by the code, so
  the `CASCADE` of `subscription_id` removes a covered record only with its customer.
- `billing_usage_records.subscription_id` is nullable (`server/src/migrations/regional/1795600000000-regional-baseline.ts`;
  it was `NOT NULL` until `1794575232003-prepaid-pay-as-you-go`): a wallet use has no subscription.
- The admin ingest route `POST /admin/billing/usage` calls `consume`. It is the only writer until a
  feature meters itself.
- A decorator (`@MeteredRoute`) waits for the first metered feature route, as `@RequireQuota`
  waits in [section 6.2](#section-6-2). The demo route `premium-content` stays gated by `reports` and is not
  metered: no meter measures `reports`.
- The catalog row of the `usage` plan exists in every seeded database, and the seeder does not
  update a row. A migration sets its `entitlements` to the full set.

**Threat model of the debit.**

| Threat | Defence |
|------|------|
| Double debit on a retry | The unique `(customer_id, idempotency_key)`; the record and the debit commit in one transaction |
| Two concurrent uses at a balance of 1 | The balance row `FOR UPDATE` serializes them; the second sees 0 and gets the 409 |
| A replay with a larger quantity | The same key with another body: 409 `usageKeyReused` |
| A debit below 0 | The check and the write are under the same lock; only a clawback (refund) makes the balance negative |
| A use after the balance reached 0, with a stale cache | `consume` reads the balance row, not the cache; the cache only drives the UI |
| Fan-out at scale | A depletion event goes to one user only; no bulk prune |

Proof: `server/test/billing-metering-race.e2e-spec.ts` holds the first debit inside its transaction
with the row lock taken. It shows that the second debit at a balance of 1 waits on the lock and then
gets the 409, that the same key sent twice at once debits once, and that the crossing event fires
once per crossing. A fourth case sends one key twice for a covered use with no balance row: both
calls pass the replay check, the unique index refuses the second insert, and the catch answers it
as a replay (one record, one audit row). Without the catch that case fails with the unique
violation. Without `FOR UPDATE` the two race cases fail ("No second debit waited on the
balance row lock").

<a id="section-22-3"></a>

### 22.3 Entitlements

`EntitlementService.resolve` gets one step between the subscription and Free:

1. An entitled subscription ([section 6](#section-6)) gives its plan.
2. Else a positive credit balance gives the `usage` plan (the full set).
3. Else Free.

Grants are added on top, as today. A balance of 0 or below gives Free.

The cache follows the crossings of 0. `CreditService` returns the balance before and after each
delta. A delta that crosses from `<= 0` to `> 0`, or back, emits
`CreditBalanceCrossedEvent(userId, balanceAfter)` after the commit; `balanceAfter` gives a listener
the direction ([section 25](#section-25) stores a notice only at 0 or below). The event goes into `ENTITLEMENT_CHANGING_EVENTS`, thus the listener of [section
6.1](#section-6-1) invalidates the cache and pushes `entitlements_updated`. A debit that does not cross 0 emits
nothing. As shipped, the metering debit and the refund clawback emit it
(`crossesZero` in `shared/src/utils/billing-rules.ts`, which the mock calls too). A credit-pack purchase does not: every paid invoice already
emits `InvoicePaidEvent`, which is in the same list, so a second event would only invalidate the
cache twice. The client mirror (`BillingStore.payAsYouGoActive`) applies the same rule to the
balance and the subscription that it loads.

<a id="section-22-4"></a>

### 22.4 Plan change, cancel, renewal and refund

- **Free to pay as you go:** buy a credit pack. **Pay as you go to a fixed plan:** an ordinary
  checkout, because no subscription exists. The unspent credits stay.
- **Fixed plan to pay as you go:** cancel at the period end ([section 7](#section-7)) and buy credits. At the end
  of the period the balance takes over the entitlements with no gap and no proration.
- Pay as you go has no renewal, no dunning and no proration.
- **No legacy rows (decided 2026-11-13).** The system has no customers yet, thus no postpaid `usage`
  subscription needs a move. The postpaid code was deleted on 2026-11-13: the
  metered window and `metered_from`, the seal `usage_sealed_until`, the usage close of the mode
  switch, `UsageRating`, the usage branch of the renewal and of the cancel, `UsagePeriodClosedEvent`,
  `UsageInvoicingService` and the Paddle usage charge. The holds of unpaid usage invoices went with
  them (`credit_units_applied`, `credits_released_at`), thus `consume` reads the balance row
  `FOR UPDATE` and needs no hold sum. Migration `1794591921618-drop-postpaid-usage-columns.ts`
  drops the four columns. The `usage` plan row, `billing_mode` and the nullable
  `billing_usage_records.subscription_id` stay. The leftovers with no reader went on 2026-11-17:
  the `BillingPeriod` type, the `unitPriceMinor` and `includedUnits` price fields, and
  `Plan.meterKey` with its column (`1794891256028-drop-plan-meter-key.ts`).
- **Unspent credits (decided 2026-11-13):** no automatic refund. An administrator can fully refund
  an unused pack invoice through the existing route, and the clawback takes the units back
  ([section 20.5](#section-20-5)).
- **Expiry (decided 2026-11-13):** credits never expire.
- **A fixed subscriber with credits (decided 2026-11-13):** no debit. The credits wait, and they take
  over the entitlements when the subscription ends.

<a id="section-22-5"></a>

### 22.5 Client and mock

- Pricing page, "Pay as you go" mode: the card shows the unit price of the cheapest pack and the
  action "Top up credits" (the credit packs). The "How pay as you go works" panel says: you pay
  first, each use takes units, all capabilities work while the balance is above 0, and they stop at
  0.
- Settings: the credits card shows the balance as the pay-as-you-go status. The usage meter shows
  the units spent in the current month from the ledger, not a postpaid amount due.
- Mock: `resolveEntitlements` in `billing.middleware.ts` gets the same balance step. The usage
  ingest gets the same debit, the same 409 keys and the same nullable subscription. The billing lab
  gets a "pay as you go, balance 0" preset and a "pay as you go, balance N" preset.
- As shipped (2026-11-13): the pay-as-you-go card shows "from &lt;price&gt; / unit" from
  `lowestUnitPrice` over the credit packs, and its action scrolls to the one-time section. The
  change-plan dialog lost its mode toggle and never offers the `usage` plan. The mock debit lives
  in `consumeCredits` (`mock-server/src/helpers/billing-metering.helpers.ts`), which the usage route,
  the billing lab ("Use units") and the e2e control route `/__control/billing/consume-credits` share.
  The mock usage summary sums the records with no subscription, one per debit; the server sums the
  ledger. The lab presets are `payg-empty` (balance 0) and `payg-funded` (balance 500); the
  postpaid `usage` and `usage-with-units` presets were removed.

<a id="section-22-6"></a>

### 22.6 54-FZ receipt values (decided 2026-11-13, shipped)

Each receipt line states `payment_subject` and `payment_mode`. Before this rule no line stated
them, and YooKassa applied its own defaults. The design chose common values now, with a review by an
accountant later. This part does not wait for 22.1 to 22.5, and it shipped first.

`ReceiptItem.paymentMode` is a required field of the closed type `ReceiptPaymentMode`, thus each
caller that builds a line states it. `buildReceipt` writes `payment_subject = service` on each line.
Each YooKassa payment with a receipt keeps the method in its metadata (`receiptPaymentMode`), and
the refund receipt states the method of the original payment. A payment with no such key (created
before 2026-11-13) is refunded as `full_payment`.

| Receipt | `payment_subject` | `payment_mode` |
|------|------|------|
| Subscription period, SKU, donation | `service` | `full_payment` |
| Credit pack | `service` | `full_prepayment` |

No offset receipt is issued when credits are spent. That is the open point for the accountant.

<a id="section-23"></a>

## 23. Consent to the terms at checkout and purchase (shipped 2026-11-14)

**Why.** The offer of the seller states that a subscription period and a credit pack are paid in
full and fiscalized with one "full settlement" receipt. 54-FZ allows that one receipt with the
consent of the buyer (FNS letter ZG-3-20/13522@ of 19.10.2023). Paddle also asks for terms that
the buyer can reach. Thus a payment records which version of the terms the buyer accepted.

**Rule.** The jurisdiction of a request is `legalJurisdictionForProvider(<resolved provider>)`:
`ru` for YooKassa, `intl` for Paddle. `BillingConsentService.requiredTermsVersion(provider)` is the
`version` of `LEGAL_DOCUMENTS[jurisdiction].terms` while its status is `published`, and null while
it is a `draft`. `POST /billing/checkout` and `POST /billing/purchase` take an optional
`acceptedTermsVersion` (a string of at most 32 characters). While a version is required, a missing
or different value is refused with 422 `errors.billing.termsNotAccepted`. While the terms are a
draft, the field is ignored and nothing is recorded: no buyer can consent to a draft.

**Order.** The check runs right after `resolveProvider`, before any write of the payment (the
subscription row, the consent row, the provider call). The customer row is created before it,
because `resolveProvider` needs the customer; a refused request can thus leave a new customer row,
as every other refusal after `getOrCreateCustomer` does. The record runs just
before the provider call, after every other refusal of the route. Thus a refused request leaves no
consent row and no `incomplete` subscription. A provider call that fails after the record leaves
the row: the buyer did accept that version.

**Record.** `BillingConsentService.record` inserts the row with `ON CONFLICT DO NOTHING` on the
unique key and writes the audit row `BILLING_TERMS_ACCEPT` (target `BillingConsent`, details
`{ jurisdiction, version }`, the IP and the request id) in the same transaction, only when the row
is new. A second acceptance of the same version, also a concurrent one, writes nothing (proven by
`server/test/billing-terms-consent.e2e-spec.ts`). The row never goes on the wire, so it has no
entity contract and no response DTO, as the credit ledger and the webhook ledger have none.

**Client.** `GET /billing/region` returns `termsVersion`. The pricing page shows the checkbox while
it is not null and sends the version with each checkout and purchase. A new version unchecks the
box. A `termsNotAccepted` refusal (the terms changed while the page was open) re-reads the region,
so the box asks for the new version.

**Tests and mock.** The server reads the versions through the `LEGAL_DOCUMENT_VERSIONS` token, so a
test can publish a version. The scenario state `published-terms` publishes `2030-01-01` for both
jurisdictions on the server and the mock. The mock has the same field, refusal, row and audit row,
and `POST /__control/billing/terms` publishes a version for a client e2e test.

**Not in scope.** The plan change (`POST /billing/subscription/change`) and the payment-method
update ask for no consent: the buyer accepted the terms at the first payment of the subscription.
A new version of the terms asks for a new consent only at the next checkout or purchase.

<a id="section-24"></a>

## 24. Refusal of the saved card (shipped 2026-11-14)

**Why.** Consumer law, Article 16.1 p. 4.2 (Federal Law 376-FZ, in force from 1 March 2026): a
seller of a subscription service may not use the card of the consumer for periodic payments after
the consumer refused it, and must accept the refusal in electronic form.

**Route.** `DELETE /billing/payment-method` answers the open subscription after the refusal, or
null. The refusal means that no automatic payment follows, whatever the provider.
`BillingUserService.removePaymentMethod`:
1. A provider-managed (Paddle) subscription in an entitled status, with no cancel scheduled, is
   canceled at the period end through the provider first (`cancelOpenSubscription`, as
   `POST subscription/cancel` does). Paddle holds that card. When the provider call fails, nothing
   is removed and the user can retry.
2. Then one transaction locks the customer row (`FOR NO KEY UPDATE`, `lockCustomerForCard`) and
   deletes every local `PaymentMethod` row of the customer. The foreign keys
   `default_payment_method_id` and `subscriptions.payment_method_id` are `ON DELETE SET NULL`. A
   local card can sit beside a Paddle subscription: the card of an earlier YooKassa subscription
   stays after a move to the international region.
3. When a card was deleted, it stamps `billing_customers.payment_method_removed_at` and sets
   `cancel_at_period_end` on the self-managed subscription in an entitled status, with that status
   and `cancel_at_period_end = false` in the predicate. A period with no card must not renew.
4. It writes the audit row `BILLING_PAYMENT_METHOD_REMOVE` (target `BillingCustomer`, details
   `{ removedMethods, cancelScheduled }`) in the same transaction.

A request that deletes no card and schedules no cancel changes nothing and writes no audit row. The
client shows the action only when a card is on file; a Paddle subscriber with no local card uses
the cancel action.

**Charges in flight.** A charge that read the card before the commit completes. Every later
off-session charge fails before the provider call: `resolveSavedMethodRef` reads the method row
again and throws `errors.billing.paymentMethodMissing`. That covers the renewal scan, which loads
the customer before it charges.

**Cards in flight.** A first payment or a re-bind that was created before the removal can succeed
after it. `NormalizedSavedPaymentMethod.consentedAt` carries the YooKassa `created_at` of the
payment. Both card writers of the reducer (`activateSelfManaged`, `reducePaymentMethodUpdated`)
take the same customer lock first and skip the card when `payment_method_removed_at` is the same
or later (`isCardRefused`), or when the creation time is missing. The first payment still
activates the period, because it is paid, and sets `cancel_at_period_end`. A re-bind created after
the removal saves its card. The lock order is customer, then subscription, in the route and in the
activation. `FOR NO KEY UPDATE` does not wait for the key-share lock that the invoice insert takes
on the customer row. The comparison uses the clock of YooKassa against the clock of the server; a
skew of seconds is accepted.

**Proof.** `server/test/billing-payment-method-removal.e2e-spec.ts` (real PostgreSQL): the removal
writes one audit row and a repeat writes none; a charge with a stale customer fails with
`paymentMethodMissing` and does not reach the client; a late first payment activates with no card
and with the cancel scheduled; a late re-bind saves nothing, a later one saves its card; a re-bind
that runs while the removal holds the lock waits for it and then saves nothing (it fails without
the lock).

**Mock.** The mock route follows the same order and writes the same audit row. The mock settlement
saves a local card for a Paddle subscription too, which the server does not do; the route handles
that case as the server handles a card left from YooKassa. The mock saves a card only when a
payment settles, so it needs no removal time.

<a id="section-25"></a>

## 25. Billing notices (stored notices shipped 2026-11-14, renewal notice 2026-11-15)

**Why.** An decision of 2026-11-13; the law text of [section 24](#section-24) does not require them. The
in-app push of [section 6.1](#section-6-1) reaches only the users that have a stream open, and the server keeps no
event history, so a push alone is not a notice.

**A notice is a row.** `user_notifications` (`id`, `user_id`, `kind` varchar(48), `payload` jsonb,
`created_at` and `read_at` as `timestamptz(3)`), `ON DELETE CASCADE` on the user, because a
notice has no value without its user. Indexes: `(user_id, created_at, id)` for the keyset list and a
partial `(user_id) WHERE read_at IS NULL` for the count. `UserNotificationsService.notify` stores
the row, pushes `{ type: 'notification_created' }` (no content on the stream) and sends the mail
through `MailService.sendUserNotice` in `users.locale`, with a link to `/billing/settings`. A
soft-deleted user gets nothing. The mail is best effort: `MailService` logs a failure and does not
throw it. Production mail is down, so the row is the channel that reaches the user today.

**Kinds.** `UserNotificationPayloads` (`shared/src/types/user-notification.types.ts`) is the closed
list; `kind` and `payload` are written together. It joins two lists: `BillingNoticePayloads`, the
table below, and `SecurityNoticePayloads`, the changes of a credential or a sign-in method.
`notify` and the mail builders take a billing kind only. A security change has a mail of its own, so
its notice goes through `UserNotificationsService.store`, which sends no mail. A payload holds only data of its user: no card
data. It keeps the plan name of that moment, not a key, because a notice records one moment.

| Kind | Event | Payload |
|---|---|---|
| `invoice_paid` | `InvoicePaidEvent`; nothing for a zero invoice (a free plan, a trial binding) | invoice id, amount, currency |
| `payment_failed` | `PaymentFailedEvent`, read after the dunning write | subscription, plan name, `subscriptionStatus`, `nextAttemptAt` |
| `subscription_cancel_scheduled` | `SubscriptionCancelScheduledEvent` | subscription, plan name, `accessEndsAt` (`renewalAnchor`: the trial end for a trial) |
| `subscription_canceled` | `SubscriptionCanceledEvent` with `endedAccess` (the row was entitled before the write): nothing for an unpaid `incomplete` row, nor for the provider echo of a cancel this server already wrote | subscription, plan name |
| `refund_issued` | `RefundIssuedEvent` | invoice id, amount of the leg, currency |
| `credit_balance_depleted` | `CreditBalanceCrossedEvent` with `balanceAfter <= 0` | none |
| `renewal_upcoming` | `RenewalUpcomingEvent` from the renewal notice scan; nothing when the row got a cancel schedule or ended after the claim | subscription, plan name, `renewsAt` (`renewalAnchor`), amount and currency of the coming charge |

`payment_failed` states the dunning state: `past_due` with a date when this server charges, `past_due`
with no date when the provider runs the retries (Paddle), `canceled` when the attempts are
finished. A row with any other status (a failed first payment) asks the user to check the card.

**The cancel schedule has one event.** `SubscriptionCancelScheduledEvent` is emitted after the commit
by every writer that sets `cancel_at_period_end` on an entitled row: `cancelOpenSubscription` in
`period_end` mode (the self-service and the admin cancel, and the Paddle branch of the card
removal), the self-managed branch of the card removal, `activateSelfManaged` when it refuses the
card, and the Paddle snapshot in `reduceSubscription`. The snapshot first runs a guarded flip
(`cancel_at_period_end: false` in the predicate): only a schedule made at the provider changes the
row there, because a cancel that this server asked for already set the column. The listener reads
the row again and stores nothing when the schedule was taken back or the row already ended.

**Refund legs.** `RefundIssuedEvent` is emitted once the provider accepted a leg, before the status
flip, which can fail on its own: the admin refund (also used by the unclaimed first payment of
[section 20](#section-20)) and the plan-change proration refund. `InvoiceRefundedEvent` stays the narrower event of
a full refund that revokes a grant.

**Routes.** `GET /notifications` (cursor list, `USER_NOTIFICATION_LIST_QUERY`, sort `createdAt`),
`GET /notifications/unread-count` (a count that the bell needs; the list has no total) and
`POST /notifications/:id/read` (204; a second read keeps the first `read_at`). Every query filters on
the user of the token; a notice of another user answers `errors.notifications.notFound`, as a missing
id does. Marking a notice read is a state of the own user interface, so it writes no audit row.

**Failure.** `BillingNoticesListener` runs after the commit of the money operation and only logs a
failure: a notice never blocks or reverts a charge, a refund or a cancel.

**Client.** The notices are a feature of their own (`client/src/app/features/notifications/`), not a
part of the billing pages. `UnreadNoticesService` holds the count of the header bell. The bell shows
for each signed-in user, and the `billing` flag has no effect on it. The count reloads on
`notification_created` and on `reconnected$`. The page `/notifications` is a list page
(`UserNotificationsStore`, `withList`, URL key `notices`).

**Mock.** The same three routes, and `mock-server/src/helpers/billing-notices.helpers.ts` stores the same notices at
the matching points of the mock flows: the settlement of a checkout or a purchase, the renewal
clock (a paid period, a failed one, the end of a cancel), both cancel routes, the card removal, the
admin refund, the plan-change proration and the credit debit or clawback. The mock sends no mail.
The row itself comes from `storeUserNotification` in `mock-server/src/helpers/user-notices.helpers.ts`,
which the security changes also use.

**The renewal notice (shipped 2026-11-15).** `RenewalNoticeService.sendRenewalNotices` runs on
each tick of the renewal queue, after `runDueRenewals`, so a notice never names a boundary that
the same tick charged. It tells the user `RENEWAL_NOTICE_LEAD_MS` (3 days, a product decision that
a later release can change) before the charge, so the notice arrives up to one scan interval (1 hour)
after the lead starts.
- **Which rows.** Self-managed rows in `active` or `trialing` whose boundary (`renewalAnchor`:
  `trial_end` for a trial, else `current_period_end`) is after now and inside the lead, with
  `cancel_at_period_end = false`, of a user that is not soft-deleted. A `past_due` row gets the
  dunning notices instead. Paddle rows get nothing: Paddle sends its own renewal mail as Merchant
  of Record.
- **Once for each period.** `subscriptions.renewal_notice_for` holds the boundary that the last
  notice was for. The scan claims the rows with one `UPDATE ... SET renewal_notice_for = <boundary>
  ... RETURNING id`; the condition is in the outer statement as well as in the `LIMIT` subselect,
  because PostgreSQL checks the outer condition again on the locked row. Thus a scan that waited on
  the row of a parallel scan sees the marker and skips it, and a repeated scan claims nothing. A
  new period (a renewal, a converted trial) has a new boundary and gets its own notice. The claim
  commits before the event, so a crash between the two loses that notice: at most one, never two.
  `billing-renewal-notice.e2e-spec.ts` forces two scans onto one row lock on a real PostgreSQL.
- **Amount.** `FixedRating.amountForPeriod`, the price that the renewal charge uses. A free period
  is claimed with no notice. A plan change after the notice does not send a second notice for the
  same boundary; the user made that change and saw its price.
- **Cap.** At most `RENEWAL_SCAN_MAX_PER_RUN` rows for each scan, earliest boundary first.

The mock has no clock that runs by itself: `POST /__control/billing/renewal-notice` runs one pass
of the same rules on one subscription, as if its boundary were inside the lead.
