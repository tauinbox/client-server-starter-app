# Mock Server

An in-memory Express server that simulates the API of `server/`. It needs no database, so it serves
frontend development and the client E2E tests. Run each command from `mock-server/`. The start of
the full development setup is in the root [`README.md`](../README.md).

## Commands

```bash
npm start                  # Start mock server (port 3000)
npm run start:dev          # Start with watch mode (node --watch + ts-node)
npm run typecheck          # tsc --noEmit (no build script - this is the
                           # type gate)
npm test                   # Unit tests and the parity specs
npm run lint               # Lint check
npm run lint:fix           # Lint with auto-fix
npm run format:check       # Prettier check
npm run format             # Prettier write
npm run check:imports      # Repo-wide cycle + barrel check (same script
                           # in all workspaces)
npm run check:versions     # Shared package versions agree across workspaces
npm run check:unused-deps  # No unused or undeclared dependency
npm run audit:ci           # npm audit, high and critical findings fail
```

The mock reads `MFA_REQUIRED_FOR_ADMINS` on every request, in the same way that the server reads its
own configuration, so one flag turns the two-factor requirement on for both. The mock keeps no
encrypted secret, thus it has no equivalent of `MFA_ENCRYPTION_KEY` and the flag is its whole
condition.

The seed fills the users list and the error tracking list with the same number of rows. The error
issues have different sources, levels, statuses and ages, and their times count back from the start
of the mock.

The mock has no payment provider, so it serves its own hosted checkout page at
`/api/__mock-checkout/<sessionRef>`. A plan checkout, a one-time purchase and a payment-method
update go there. "Pay" settles the payment and returns to the client, thus these flows complete
by hand on `npm start` in `client/` with the mock.

The mock also serves a billing lab page at `/api/__mock-billing`, through the same dev proxy. It
puts a user in a billing state (Free; Pro or Business active; pay as you go with a balance of 0
or 500; a Pro trial; Pro past due; Pro with a cancel at the period end) on YooKassa or
Paddle. It also uses units from the credits, adds credits, runs the renewal clock (a charge that succeeds, or one
that fails into dunning), sets the trial days of a paid plan, turns a provider on or off and resets
the state. Sign in to the app in another tab, change the state on the page, then reload `/billing/plans`.
