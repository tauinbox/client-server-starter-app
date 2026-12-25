# Enabling CAPTCHA in production

The CAPTCHA on `/register`, `/forgot-password` and `/resend-verification` is **disabled by default**.
After a deploy, only the rate limiter protects the three endpoints. The limits are 5 requests each
hour for the register route, 2 requests each 5 minutes for the forgot-password route, and 3 requests
each minute for the resend-verification route, for each IP.

Do these steps to enable a Cloudflare Turnstile soft-trigger challenge. The challenge then activates
when an IP comes near the rate limit.

1. **Get the keys from Cloudflare.** This is free and takes approximately 2 minutes.
   - Sign in at https://dash.cloudflare.com. Each plan works, and the Free plan is sufficient.
   - Open **Turnstile**, then **Add site**.
   - Enter your production domain. Only that domain can use the site key. Thus a person cannot embed
     your key on another site.
   - Set the Widget Mode to **Managed**. Cloudflare then selects an interactive challenge or an
     invisible challenge from the risk score. This mode is the recommended one.
   - Save the site, and copy the **Site Key** and the **Secret Key**.

2. **Set the keys.** `docker-compose.yml` sets `CAPTCHA_PROVIDER=turnstile` for the production
   cell, and the boot is refused while one of the two keys is empty. For a deployment that does not
   use that file, also set `CAPTCHA_PROVIDER=turnstile` in `server/.env`. Select one of the two
   methods.

   **The recommended method, which survives a rebuild.** Add the two values as GitHub repository
   secrets: `TURNSTILE_SITE_KEY` for the public site key, and `TURNSTILE_SECRET_KEY` for the
   sensitive secret key.

   At the next `deploy.yml` or `rebuild.yml` run, `scripts/sync-prod-env.sh` writes the two into the
   VPS file `server/.env` automatically. They join the same managed list as `SMTP_*`, `JWT_*` and
   `DB_PASSWORD`. Refer to the section "Production credentials and secrets" in `docs/operations/deployment.md`.
   A rebuild of the VPS from nothing restores them with each other managed secret.

   **A quick local edit.** The next deploy overwrites this when the GitHub secret has a value.
   ```bash
   ssh user@your-vps
   cd /path/to/project
   nano server/.env
   # Add or replace:
   #   TURNSTILE_SITE_KEY=0x4AAAAAAA...      your real Site Key
   #   TURNSTILE_SECRET_KEY=0x4AAAAAAA...    your real Secret Key
   chmod 600 server/.env
   ```

3. **Apply the change.**
   - **For the GitHub-secrets method:** start a deploy. Push to master, or run `deploy.yml` with
     `workflow_dispatch`. The sync script writes the keys, and then the deploy replaces the server
     nodes, which read them.
   - **For the local-edit method:** replace the server nodes one at a time:
     ```bash
     bash scripts/pool.sh roll
     ```

   The client needs no new build in the two cases. It reads the public site key at run time from
   `GET /api/v1/auth/captcha-config`.

4. **Verify the result.**
   ```bash
   curl https://your-domain/api/v1/auth/captcha-config
   # gives {"enabled":true,"provider":"turnstile","siteKey":"0x4AAAAAAA..."}
   ```
   Then open `/register` in a browser and submit the form 4 times in sequence. Use a different email
   address each time, or expect a 409 for an address that exists. The widget must appear at the 4th
   attempt. After you solve it, the registration completes.

5. **Disable the CAPTCHA for a short time.** Do this, for example, when Cloudflare has an outage and
   the `Turnstile siteverify request failed` message fills the log. A wrong `TURNSTILE_SECRET_KEY`
   gives the same message, with the HTTP status of the answer.

   Each verification attempt is abandoned after 2.5 s, thus an unresponsive Cloudflare costs a fast
   422 and does not hold a request handler open. The gate stays fail closed through an outage: the
   two routes refuse every caller whose rate-limit budget is nearly spent, until you do this step.

   The boot is refused when `CAPTCHA_PROVIDER` is empty and a `TURNSTILE_*` key is set, and when
   `CAPTCHA_PROVIDER` is `turnstile` and a key is empty. Thus change the two together. For an
   immediate correction on the VPS, comment the keys out and start the server with an empty
   provider:
   ```bash
   sed -i 's/^TURNSTILE_/# TURNSTILE_/' server/.env
   CAPTCHA_PROVIDER= bash scripts/pool.sh roll
   ```
   The next deploy selects `turnstile` again, because that is the default of `CAPTCHA_PROVIDER` in
   `docker-compose.yml`, and writes the keys again from the GitHub secrets. To keep the CAPTCHA disabled across deploys,
   clear the two `TURNSTILE_*` secrets, remove the keys from `server/.env` (the sync script skips an
   empty value, thus it does not clear the file), and set `CAPTCHA_PROVIDER: ''` in
   `docker-compose.yml`. To enable the CAPTCHA again, revert these changes.

## Content-Security-Policy requirements

The Turnstile script and the challenge widget load from `https://challenges.cloudflare.com`.

The CSP of the client **must** permit that host in `script-src`, for
`api.js?render=explicit`, and in `frame-src`, for the embedded challenge iframe.

Without the two directives, the backend continues to answer `CAPTCHA_REQUIRED` while the browser
blocks the widget silently. The user then sees only the error "Please complete the CAPTCHA challenge
to continue", and there is no widget to solve.

The `client/nginx.conf` file of the project already has the two directives in its single
`add_header Content-Security-Policy` rule.

You can put a different reverse proxy or CDN in front of the client, for example Caddy, Cloudflare or
CloudFront. You can also customize the nginx configuration. In those conditions, make sure that the
CSP that the server sends holds these two lines:

```
script-src 'self' https://challenges.cloudflare.com
frame-src https://challenges.cloudflare.com
```

To check this quickly from any environment:
```bash
curl -sI https://your-domain/ | grep -i content-security-policy
```

## Test keys against production keys

| Key pair | Behaviour | Use case |
|----------|-----------|----------|
| `1x00000000000000000000AA` / `1x0000000000000000000000000000000AA` | It always passes. It is public, thus each person can make a token | Local development, unit tests and CI. **Never production** |
| `2x00000000000000000000AB` / `2x0000000000000000000000000000000AA` | It always blocks. It is useful to test the failure path | A negative-path test |
| A true Site Key and Secret Key from your dashboard | A true challenge that machine learning drives | Production |

The test keys are **public**, thus a bot can also use them. They give no protection against abuse.

A production deploy that keeps a test value in `TURNSTILE_*` is the same as a deploy with no CAPTCHA.
It is worse in one way: the user sees a widget that does nothing useful.

## An alternative to a dependency on Cloudflare

The throttler alone gives reasonable protection against a brute force from one IP. Its limits are 5
requests each hour on the register route, and 2 requests each 5 minutes on the forgot-password route.

If you see spam in `audit_logs` although the throttler runs, you have three options:

- Add another provider, for example hCaptcha. A provider is one value in `CAPTCHA_PROVIDERS`
  (`shared/src/constants/auth.constants.ts`), one `CaptchaVerifier` class beside
  `turnstile.verifier.ts`, its env keys in `CAPTCHA_PROVIDER_ENV_KEYS`, its name in
  `REGION_INTEGRATIONS` and in the `integrations` of each region of `REGIONS` where it may run,
  and its widget script in the client `CaptchaService.loadScript()`. The
  hCaptcha protocol is the same as Turnstile: a form-encoded `secret` and `response` request, and a
  JSON `{ success: boolean }` answer. hCaptcha also needs an account.
- Host a proof-of-work challenge yourself, with no CAPTCHA. mCaptcha and Friendly Captcha are two
  such tools. This adds a container to `docker-compose.yml`, and it needs no external account.
- Add a honeypot field and a minimum form-fill time as a first line. This operates immediately and
  needs no third party. A more capable bot gets past it.
