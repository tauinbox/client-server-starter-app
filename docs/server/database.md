# Database

TypeORM migrations manage the core tables.

Each timestamp column that a keyset `sortBy` value can name is a `timestamptz(3)` column. The cursor
encodes the sort value with millisecond precision. Thus a column with more precision names a point
before the row that gave it, and pages then drop or repeat rows silently.
`server/test/instants-timestamptz.e2e-spec.ts` enforces this rule.

| Table | Description |
|-------|-------------|
| `users` | UUID PK. `email` is unique. The functional unique index `UQ_users_email_lower` on `lower(email)` stops two accounts that differ only by case. The row holds the name and the bcrypt password, which is nullable for a user with OAuth only. It holds `isActive`, `isEmailVerified` and `locale`, the email language, with the default `en`. It holds `failedLoginAttempts` and `lockedUntil`. It holds the verification and reset token fields. `deleted_at TIMESTAMPTZ NULL` is the soft delete. The roles of the row are the `user_roles` rows (`UserRole`), read in a second query, not through a relation |
| `oauth_accounts` | UUID PK. `provider` and `provider_id` are unique together, and so are `user_id` and `provider`. The FK to `users` uses CASCADE and has an index |
| `refresh_tokens` | UUID PK. `token` is a unique SHA-256 hash, and `@Exclude` keeps it off the wire. The FK to `users` uses CASCADE. The row also holds `expires_at` and `revoked` |
| `roles` | UUID PK, unique `name`, description, `isSystem` flag, `isSuper` flag |
| `resources` | UUID PK, unique `name`, unique `subject`, `displayName`, description, `isSystem` flag. CASL cannot resolve an ambiguous subject, and `check:permissions` enforces both uniqueness rules in CI. The `is_orphaned` boolean becomes true in the last step of the deploy that removes the controller. The permissions of such a resource then give nothing, and a deny rule continues to apply until a person restores it. `action_names text[]` and `conditional_action_names text[]` hold what `@RegisterResource` declares, and the startup sync rewrites them. `allowed_action_names text[]` is the admin narrowing of `action_names`, and `null` offers every declared action |
| `actions` | UUID PK, unique `name`. The startup sync creates a row for each declared action |
| `permissions` | UUID PK. `resource_id` and `action_id` are unique together, and the two are FKs to `resources` and `actions` |
| `role_permissions` | FK to `roles` and FK to `permissions`, plus an optional jsonb `conditions` column |
| `user_roles` | Join table of `user_id` and `role_id`, with a composite PK |
| `audit_logs` | UUID PK, `action` (enum), nullable `actorId`, nullable `actorEmail`, nullable `targetId`, nullable `targetType`, jsonb `details`, `ipAddress`, `requestId`, `createdAt` (`timestamptz(3)`) |

The billing tables are below. They are the foundation of the subscriptions, and the database always
keeps money in minor units.

The money and quantity columns that can overflow are `bigint` columns. They are
`billing_invoices.amount_minor`, `billing_invoices.refunded_minor`,
`billing_credit_balances.balance_units`, `billing_credit_ledger.delta` and
`billing_usage_records.quantity`.

`moneyColumnTransformer` (`server/src/common/utils/money-column.transformer.ts`) decodes such a column into a
`Money` BigInt value object. `@MoneyToNumber()` serializes it to a `number` on the wire. A pure
counter stays an `integer` column.

Each billing calculation goes through `Money`. There is no floating-point arithmetic. A conversion
between minor units and the decimal string of a provider takes its scale from the currency, through
`minorUnitScale()` (`shared/src/utils/money.ts`). It never uses a hardcoded 2. Thus the code handles
a currency with zero decimals and a currency with three decimals correctly.

| Table | Description |
|-------|-------------|
| `plans` | UUID PK, unique `key`, `name`, `billing_mode` (`fixed` or `usage`), `interval`, `entitlements text[]` with a GIN index, `limits jsonb`, `trial_days`, `active`, `prices jsonb`. The `limits` column has the type of the closed `EntitlementLimits` map, and its keys come from the shared `EntitlementLimitKey` union, which currently holds `sessions`. The seeder writes Pro 10 and Business 25, and it leaves the value null on Free and on usage. The `prices` column holds `{ currency, amountMinor, providerPriceId? }` for each provider. Paddle needs `providerPriceId`, and the seeder does not write it (refer to "Paddle needs catalog price ids" in [Server modules](./modules.md#billing)) |
| `billing_customers` | UUID PK, `user_id` (unique FK to `users`, CASCADE), `provider`, `provider_override` (the manual region override), `provider_customer_id`, `country`, `currency`, `default_payment_method_id` (FK to `billing_payment_methods`, SET NULL), `trial_used_at` (nullable, the first move of a subscription to `trialing`; one trial for each customer) |
| `billing_payment_methods` | UUID PK, `customer_id` (FK, CASCADE), `provider`, `provider_method_ref`, `brand`, `last4`, `is_default`. A partial unique index on `customer_id WHERE is_default` permits a maximum of one default for each customer |
| `subscriptions` | UUID PK, `customer_id` (FK, CASCADE), `plan_key`, `provider`, `billing_mode`, `status`. Also `lifecycle_owner` (`provider` or `self`), the bounds of the current period, `billing_anchor_at`, `cancel_at_period_end`, `trial_end`, `provider_subscription_id` and `payment_method_id` (FK, SET NULL). `billing_anchor_at` is nullable. It is the billing day that each self-managed boundary returns to, thus a February clamp cannot move a month-end customer backwards. A provider-managed row keeps it NULL |
| `billing_invoices` | UUID PK, `customer_id` (FK, RESTRICT), `subscription_id` (FK, SET NULL), `provider`. The FK to the customer uses RESTRICT, because a financial record must survive the deletion of a customer. Also `provider_event_id` (unique, for the webhook idempotency), `provider_invoice_ref`, `amount_minor`, `refunded_minor`, `currency`, `status` and `billing_mode`. Also `kind` (`subscription` or `one_time`) and `product_id` (FK to `billing_products`, SET NULL), which a one-time purchase uses. Also the period bounds, `paid_at` and `receipt_ref` (54-FZ). `refunded_minor` holds the cumulative refunded units. A refund is full when `refunded_minor` is equal to `amount_minor`, and partial when it is less. `@Exclude` keeps it off the wire |
| `billing_products` | UUID PK, unique `key`, `name`, description, `type` (`sku`, `credits` or `custom`), `prices jsonb`, `grant jsonb`, `active`. A fixed price holds `{ currency, amountMinor?, paddlePriceId? }` for each provider. A custom price holds `{ currency, minAmountMinor, maxAmountMinor }`. The grant holds `{ credits }` or `{ entitlement, durationDays? }`, and it is null for a custom product |
| `billing_customer_grants` | UUID PK, `customer_id` (FK, CASCADE, indexed), `entitlement`, `source_invoice_id` (FK to `billing_invoices`, CASCADE, for the idempotency and the refund revocation), `expires_at`, `revoked_at` |
| `billing_credit_balances` | `customer_id` PK (FK, CASCADE), `balance_units`, `updated_at`. The balance can become negative after a refund clawback, which blocks usage until the customer adds credits |
| `billing_credit_ledger` | UUID PK, `customer_id` (FK, RESTRICT, indexed), `delta`, `reason` (`purchase`, `usage` or `refund`), `ref_invoice_id` (FK to `billing_invoices`, SET NULL). The FK to the customer uses RESTRICT, because an audit journal must survive the deletion of a customer. The table is an append-only journal of each change of the balance |
| `billing_consents` | UUID PK, `user_id` (FK to `users`, RESTRICT), `kind` (`terms`), `jurisdiction` (`ru` or `intl`), `document_version`, `accepted_at`. The tuple `(user_id, kind, jurisdiction, document_version)` is unique, thus a version that a user accepts again adds no row. The FK uses RESTRICT, because the row is the proof of the consent. The table is append-only |
| `billing_usage_records` | UUID PK, `customer_id` (FK, CASCADE), `subscription_id` (FK, CASCADE, indexed), `meter_key`, `quantity`, `occurred_at`, `idempotency_key`, `recorded_at`. The pair `(customer_id, idempotency_key)` is unique, and its index also serves the cascade lookup on `customer_id` |
| `billing_webhook_events` | UUID PK, `provider`, `provider_event_id`, `type`, nullable jsonb `payload`, `status` (`received`, `processed` or `dead_letter`, indexed with `received_at` for the reconciliation sweep), `attempts`, `last_error`, `received_at`, `processed_at`. The `payload` column holds the verified `NormalizedEvent` object, which the reconciliation sweep replays. The system keeps no form of the raw delivery body. The unique pair `(provider, provider_event_id)` makes a replay of a `processed` row a no-op, while the sweep reprocesses a stuck `received` row. A delivery that fails the sweep `WEBHOOK_MAX_REPLAY_ATTEMPTS` times becomes `dead_letter`. Such a row stops the churn and alerts one time. A person can still replay it with `POST /admin/billing/webhook-events/:id/replay`, or with a redelivery from the provider. The daily retention sweep bounds a settled row: it drops the payload, and then it deletes the row. A `received` row and a `dead_letter` row are exempt |

Each migration command and each seed command operates on the compiled JS in `dist/`. Always run
`npm run build` first.

Each seeder in `server/src/seeders/` is idempotent. The seeders cover RBAC, the feature flags, and the
billing plans and products. Each one finds a row by its natural key, that is `name` or `key`, and
inserts only what is missing. Thus `npm run seed:run` is safe against a database that already has the
data.

A seeder does not touch a row that an administrator edited. A seeder writes the rules of a feature
flag only beside a flag that it just made. Thus it does not restore a rule that a person deleted.

The RBAC seeder gives the `admin` role every permission, and it gives the `user` role two grants:
`update` on `profile`, plus `update` on `users` under `{ ownership: { userField: 'id' } }`. That
last row is the only conditional grant the product seeds, and `mock-server/src/seed.ts` mirrors it,
so an end-to-end test can reach an ownership-scoped rule. These two grants are also the ceiling of
the `user` role (`USER_ROLE_PERMISSION_CEILING`): the role routes refuse another allow for it with
`errors.roles.grantOutsideUserRole`, and the ability ignores one that the database holds.
