# Billing

A customer selects a plan, pays for it and manages the subscription without help. An administrator
manages the subscriptions and the invoices in the admin panel.

## Self-service

- **Pricing page** (`/billing/plans`; `/billing` redirects to it). The plan tiers are cards. The
  recommended tier has an outline in the primary color and a "Most popular" chip. The currency follows the resolved
  provider. The page is public, and "Choose" sends an anonymous visitor to the login page.
- **Checkout.** "Choose" starts a hosted-checkout session on the resolved provider and redirects the
  browser. The return route `/billing/success` polls the subscription until it is active. The return
  route `/billing/cancel` shows the other outcome. The provider webhook is the source of truth.

  Paddle sends the browser to `/billing/success?_ptxn=<transaction id>`. That page loads Paddle.js
  from `cdn.paddle.com` and opens the Paddle checkout of the transaction in an overlay. When the
  payment completes, the page polls as above. When the buyer closes the overlay, the page goes to
  `/billing/cancel`. Without `PADDLE_CLIENT_TOKEN` the page says that the payment form is not
  available. The Paddle payment-method change opens in the same way on `/billing/settings`.
- **Billing settings** (`/billing/settings`). An authenticated user opens it from "My
  subscription" in the sidenav, or from the "Manage billing" link in the header of the pricing page. The page shows the current plan with a semantic status
  chip, the change-plan dialog, and the cancel action. The cancel action opens a confirmation dialog.
  On a metered plan that dialog says that the system charges the usage of the period at the close of
  the period.

  The page also shows a prepaid-credits wallet card, the saved payment method with an update action,
  and the invoice history. The invoice history is cursor-paginated. It is a table on a desktop and
  stacked cards on a handset, and the two layouts have an infinite scroll.
- **Free, subscription or pay as you go.** The pricing page shows the Free card and a "Paid plans"
  block with a "Subscription | Pay as you go" toggle: the subscription shows the fixed tiers, pay as
  you go shows the pay-as-you-go card. Pay as you go is prepaid: a credit balance above 0, with no
  subscription, opens every capability, each use takes credits, and the capabilities stop at 0. The
  card shows "from `<price>` / unit", the lowest unit price of the credit packs, and its "Top up
  credits" action scrolls to the credit packs. The toggle opens on the mode of the entitled
  subscription, or on pay as you go while it is on. Free and pay as you go are not purchasable as
  plans: checkout and plan change refuse them with 422 `errors.billing.freePlanNotPurchasable` and
  `errors.billing.payAsYouGoIsPrepaid`, and the Free card of a subscriber ("Switch to the free
  plan") opens the cancel confirmation of the settings page. `GET /api/v1/billing/usage` returns the
  credit units that metered uses took in the current calendar month.
- **Usage meter.** The billing settings page shows a usage card with the units that metered uses
  took from the credits this month, when the caller has credits or spent some this month. The
  credits card states the pay-as-you-go status: on, off, or waiting while a plan is active.
- **Plan change with proration.** The change-plan dialog in the billing settings selects a target
  subscription plan; Free and pay as you go are not targets. Then it shows a live proration mini-ledger from
  `/change/preview`. For YooKassa the ledger shows a credit line, a charge line and a bold "Due now"
  line. For Paddle it shows the net amount, because the provider settles the two parts. A negative net
  amount reads "Refund due".

  The Confirm button calls `POST /api/v1/billing/subscription/change`, which switches the plan
  immediately. Paddle computes the proration itself, through `subscriptions.update` with immediate
  proration. The server settles YooKassa with the refund-and-recharge policy: it charges the whole-day
  remainder of the new plan first, and then it refunds the unused remainder of the old plan. That
  makes two fiscal documents, and the invoice history shows the two as receipt rows.
- **Payment-method update.** The "Update" button on the payment-method card in the settings calls
  `POST /api/v1/billing/payment-method`. Then it redirects to the card replacement page of the
  provider.

  Paddle returns its zero-amount payment-method-change checkout. YooKassa binds the card again with a
  zero-amount payment, and its success webhook changes the default saved method. The old card is
  demoted and not deleted, and the next renewal charges the new token.
- **Remove card.** While a card is on file, "Remove card" on the payment-method card asks for a
  confirmation and calls `DELETE /api/v1/billing/payment-method`. The server deletes the saved cards
  and ends the subscription at the close of its period, so no automatic payment follows.

  A `past_due` subscription can use this route, because a correction of the card is how dunning
  recovers.
- **A stable billing day.** A self-managed subscription keeps the day of the month on which a person
  opened it. Each boundary comes from the recorded billing anchor and not from the previous boundary.
  Thus a short month clamps one time, and the original day returns as soon as the next month is long
  enough. For example, January 31 gives February 28, then March 31, then April 30. A trial anchors
  again to its conversion date. A provider-managed subscription takes each boundary from the provider.
- **Billing region.** The pricing page and the billing settings page show an Auto, Russia and
  International control to an authenticated user. The control sets the provider of the next
  checkout. It stays hidden when only one provider is available, unless the stored region resolves
  to a provider that is not available. The server refuses a region whose provider is not
  available, with a 409 that tells the user why. When the provider of the stored region is not
  available, the pricing page shows a notice and disables the plan, product and donation cards.
- **One-time purchases.** A section below the plan grid renders the `GET /api/v1/billing/products`
  catalog for an authenticated user.

  A fixed-price product is a horizontal ticket card. It has a tonal icon, the unlocked entitlement in
  the meta line, and a dashed rule between the price and the "Buy" button.

  A custom-amount product is a donation card. It has quick preset amounts that come from the catalog
  minimum. It has a bounded custom amount with validation on the client. It has an optional receipt
  note. Its pay button always shows the live amount.

  The client parks the purchase session reference in `sessionStorage` before the redirect to the
  provider. `/billing/success` finds the reference and polls the invoice list for the paid `one_time`
  invoice, keyed by the payment reference of the provider. It does not poll the subscription. It ends
  with a thank-you card that shows the product and the amount. A plan checkout removes an old
  reference, so its return polls the subscription.
- **Prepaid credit packs.** The one-time catalog holds `credits` products. The seeder ships packs of
  500, 1000 and 5000 units. They render as the same ticket cards.

  A paid pack adds units to the prepaid credit balance of the customer, which
  `GET /api/v1/billing/credits` reports. Each metered use takes its units from that balance at the
  moment of use, and a use that the balance does not cover is refused.

  A refund of a credit-pack invoice up to its full amount takes the units back. The refund can be one
  leg or several partial legs, because the refunds accumulate. If the customer already spent the
  units, the balance becomes negative. The system then blocks a new usage record with a 409 until the
  customer adds credits.
- **Credits wallet.** The billing settings page shows the balance as a wallet card. The card shares
  the ticket vocabulary of the catalog, that is a tonal toll icon and a dashed punch line. It has a
  confident zero state that reads "0 credits - top up". It has an overdrawn state in the error
  palette, which says that usage is paused. It has a top-up action that goes to the credit packs on
  the pricing page.
- **Entitlements are a first-class access axis.** `GET /api/v1/billing/entitlements` reports what the
  billing state of a caller truly gives: the plan in force, the capabilities and the numeric limits.

  The client mirrors it in an `EntitlementsStore` behind a `*nxsHasEntitlement` structural directive.
  The directive takes an optional else-template for an upgrade prompt. The mirror is advisory, and the
  entitlement guard on the server stays the boundary.

  The plan catalog is intentionally not a substitute. The catalog expresses neither a one-time
  purchase grant, nor the expiry of such a grant, nor the Free fallback, nor the full entitlements
  that the customer keeps through the `past_due` grace window.

  Each billing change pushes an `entitlements_updated` SSE event to that one user. Thus the mirror
  refreshes and does not wait for the cache TTL.
- **Plan-driven concurrent sessions.** The system enforces the numeric half of an entitlement, and it
  is not decorative. The number of refresh tokens that a user can hold at one time comes from the plan
  (`limits.sessions`, seeded as Pro 10 and Business 25). If the plan sets none, the value falls back
  to the built-in `MAX_CONCURRENT_SESSIONS` of 5.

  The system resolves the value on **both** sign-in paths, that is the password path and the OAuth
  path. Thus the path that the user takes cannot trim a paid allowance silently.

  The semantics are eviction and not rejection. A login always succeeds, and the system drops the
  oldest device. For that reason the UI reads "Devices at once: N".

  The resolution **fails open** to the constant. Thus a billing outage can never become a login
  outage.

  A downgrade revokes nothing at the time of the plan change. The trim occurs at the next sign-in of
  that user. Thus a catalog edit cannot log out a whole tier at one time.

  The key space of the limits is a closed union (`EntitlementLimitKey`). Thus an invented key or an
  incorrect key is a compile error and not a value that nothing reads.
- **Availability gating.** The public `billing` feature flag hides the billing navigation entry and
  the billing routes. The server keeps the flag off until a person configures at least one payment
  provider.
- The billing feature has full EN and RU translations, through a `billing` Transloco scope that loads
  on demand.

## In the admin panel

- **Billing console.** The "Subscriptions" section of the admin menu is at `/admin/billing`. It needs `search:Billing`, and the
  public `billing` flag hides it. A cancel needs `update:Billing` and a refund needs
  `refund:Billing`, so a role can cancel subscriptions without the right to return money. It shows read-only tables of the subscriptions and the invoices of
  each customer, as a table on a desktop and as cards on a handset. A tablet shows the cards too.

  It has the two M1 mutations. The first cancels a subscription, at the end of the period or
  immediately, through a confirmation dialog. If the subscription is no longer open, the server
  answers with a conflict and does not cancel it a second time. A period-end cancel is offered only
  for a paid row with no scheduled cancel; the server refuses a repeat with a conflict. The second
  refunds a paid invoice. It is offered only for a paid invoice with an amount above zero; the server
  refuses a paid invoice with nothing left as not refundable.

  Each list is cursor-paginated behind an infinite scroll, and each has its own store. Thus the page
  never reads a whole table. The console has full EN and RU translations.
