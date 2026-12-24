# Email (MailModule)

- The module uses `nodemailer`. It sends the verification message, the password reset message and the
  email-change messages.
- The full set of the transactional messages, each sent fire-and-forget by its caller:
  - A verification link: a registration, a resend, an account that OAuth created, and an email
    change by an administrator.
  - A password-reset link: a forgot-password request.
  - An email change: a confirmation to the new address, and an alert and a notice of completion to
    the old address.
  - A changed password: a change by the owner, a change by an administrator, and a completed reset.
    The body names the source.
  - A sign-in provider linked or unlinked. The body names the provider.
  - A changed country of residence.
  - A second factor enabled, disabled or reset by an administrator, and new recovery codes.
  - A stored notice of `UserNotificationsService` (`sendUserNotice`). Only a billing notice uses it:
    a change of a credential or a sign-in method has its own message in this list.
- Each `send*` method of `MailService` is one item of this list.
- The notices of a change carry no action link. The unlink notice goes out after the transaction commits.
  Each message uses the language of `user.locale` (English or Russian).
- The module uses an **SMTP transport** when the `SMTP_HOST` variable has a value.

  It enforces STARTTLS on port 587 **when the credentials are configured**, through `requireTLS`.
  Thus a downgrade stops the delivery and does not leak the credentials.

  It uses implicit TLS on port 465, and also when `SMTP_SECURE=true`. It sets
  `minVersion: TLSv1.2` and keeps the certificate validation on.

  A local sink with no authentication is the exception. Mailpit is such a sink: it has no credentials
  and no STARTTLS. Thus plaintext delivery in development still operates.
- The module uses a **console transport** when `SMTP_HOST` has no value. It logs a URL that a person
  can click.
- An email link uses the `CLIENT_URL` variable. The two forms are
  `${clientUrl}/verify-email?token=xxx` and `${clientUrl}/reset-password?token=xxx`.
- **Delivery is asynchronous** when `REDIS_URL` has a value. The service renders the message and then
  puts it on the BullMQ queue `mail`. `MailProcessor` delivers it with 3 attempts and an exponential
  backoff.

  Without `REDIS_URL`, `MailService` delivers the message inline in the request, with no retry.

  The queue is transparent to a caller, because `MailService.sendXxx(...)` does not change.

  Mail is best-effort on the two paths. A failed enqueue, for example during a Redis outage, and a
  failed inline delivery are logged and never reach the caller.
- **Delivery test.** `server/test/email-delivery.e2e-spec.ts` starts the full app. It verifies the sequence
  of a register, an email, a verify and a login against a Mailpit sink. It reads the message through
  the REST API of Mailpit.

  CI runs a `mailpit` service with `SMTP_HOST` and `SMTP_PORT` set. The test is gated on `DB_HOST`
  **and** `SMTP_HOST`, from the environment or from `.env`. Thus it skips while no sink is
  configured, and it does not wait out the delivery timeout.

## Transport options

| Mode | When | Config |
|------|------|--------|
| Console | `SMTP_HOST` is empty | None. The server logs the links to its console |
| Local Mailpit | To test a true send locally | `SMTP_HOST=localhost`, `SMTP_PORT=1025`, with no user and no password |
| Own relay | Production (`docker-compose.yml`) | The `mail` service. Compose sets `SMTP_HOST=mail` and `SMTP_PORT=587`; the secrets give `SMTP_FROM` and the DKIM pair |
| Gmail SMTP | A deployment without the compose relay. It is free, with a limit of approximately 500 messages each day | `smtp.gmail.com:587` with an App Password |

**Local testing with Mailpit.** Capture the outgoing email in a local inbox, and send nothing
outside:

```sh
cd server
docker compose up -d mailpit   # or `docker compose up -d` for the whole dev
                               # stack
```

Set `SMTP_HOST=localhost` and `SMTP_PORT=1025` in `server/.env`. Leave `SMTP_USER` and `SMTP_PASS`
empty. Restart the dev server. Then start a flow, that is a register, a forgot-password or an email
change. Read the message at http://localhost:8025.

**Production with the own relay.** `docker-compose.yml` runs a `mail` service (Postfix,
`boky/postfix`) in each cell. It delivers straight to the MX of each recipient over port 25 of the
host, it accepts only the sender domain `MAIL_DOMAIN`, and it holds no key: the server signs each
message with DKIM. Compose sets `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`
and `SMTP_REGION` of the server, and these values win over `server/.env`. To set it up:

1. Choose a sender subdomain, for example `notify.<your domain>`, and set the `SMTP_FROM` secret of
   the pool to an address of it. `scripts/sync-prod-env.sh` writes its domain as `MAIL_DOMAIN` into
   the root `.env`, which compose reads.
2. Make a key pair (`openssl genrsa -out dkim.pem 2048`). Set the `SMTP_DKIM_SELECTOR` secret to a
   selector and the `SMTP_DKIM_PRIVATE_KEY` secret to `base64 -w0 dkim.pem`. Publish the public key
   as TXT `<selector>._domainkey.<subdomain>` = `v=DKIM1; k=rsa; p=<base64 of the public key>`.
3. Add for the subdomain: TXT `v=spf1 ip4:<IP of the host> -all`, an A record with the IP of the
   host, the PTR of that IP set to the subdomain, and TXT `_dmarc.<subdomain>` = `v=DMARC1; p=none`.
   Many providers block port 25 out by default: get it opened, and check it from the host with
   `nc -vz -w 5 <an MX of a mail provider> 25`. A move to another host changes the SPF and the PTR
   too (`docs/operations/data-regions.md`, "Move a cell to another host").
4. Deploy, register a test account, and check that the message reaches the inbox. A bounce is in
   the log of the relay (`docker compose logs mail`, `status=bounced`).

To rotate the key, publish a new selector, change both secrets and deploy; remove the old record
after the deploy.

**Production with Gmail SMTP.** For a deployment without the compose relay. This needs no paid
provider:

1. Enable 2-Step Verification on the Google account.
2. Make an **App Password**. Open the Google Account, then Security, then App passwords. The result
   is a token of 16 characters, and it is not the login password.
3. Put these values in the `server/.env` file of the deployment:
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=your-account@gmail.com
   SMTP_PASS=<16-char app password>
   SMTP_FROM=your-account@gmail.com
   ```
4. Restart the server container, thus it reads `server/.env` again.

> Gmail rewrites the `From` header to the authenticated account. Thus `SMTP_FROM` **must** be equal
> to `SMTP_USER`. If not, a message looks spoofed and a filter removes it. The free sending limit of
> Gmail is approximately 500 recipients each day.

> **On a VPS that CI deploys:** `SMTP_FROM` and the DKIM pair are GitHub secrets of the pool, as
> each other production secret. `scripts/sync-prod-env.sh` writes them into the VPS file `server/.env` at each
> deploy. Thus the next deploy overwrites a manual edit of a secret-managed key. Refer to
> ["Production credentials and secrets"](../operations/deployment.md#production-credentials-and-secrets) in
> the deployment page. That section has the full inventory, the caution about `DB_PASSWORD`, and the checklist to
> provision a VPS from nothing.

## Localization

Each transactional email comes from a shared branded Handlebars layout
(`server/src/modules/mail/email.template.ts`). The copy for each locale is in `server/src/modules/mail/mail-content.ts`.

The server sends each message in the stored `users.locale` value of the recipient. The languages are
EN and RU, and the default is `en`. The registration captures the locale through an optional `locale`
field. A user can edit it from the client profile.
