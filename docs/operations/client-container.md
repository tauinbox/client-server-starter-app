# Client container

A path on this page that does not start with a workspace folder is relative to `client/`.

The `Dockerfile` has 2 stages for a production build:

1. The **builder** stage installs the dependencies with `npm ci --ignore-scripts`. Then it builds
   Angular with `NODE_OPTIONS="--max-old-space-size=2048" npm run build -- --base-href $BASE_HREF`.
   The `BASE_HREF` ARG defaults to `/nexus/`. To change it, use
   `docker build --build-arg BASE_HREF=/`.
2. The **runner** stage copies the built assets to nginx:1.31-alpine with `client/nginx.conf`. That
   configuration enables gzip and supports HTML5 pushState through `try_files`. It sets
   `Cache-Control: public, max-age=31536000, immutable` for a content-hashed bundle, and
   `Cache-Control: no-cache` for `index.html`.

The access log uses the `nexus_redacted` format. It records the path without the query string, and it
does not record the `Referer`. The links in the verify-email, reset-password and confirm-email-change
mails carry a one-time token in `?token=`, and the server keeps only a hash of that token. The stock
nginx format would write the token in clear text to `docker logs`. `npm run check:nginx-log`
(`scripts/check-nginx-log-redaction.mjs`) fails when a `server` block does not use that format, or when a
`log_format` records `$request`, `$request_uri`, `$args`, `$query_string` or `$http_referer`. CI runs it
in the `Client` job, after its `--self-test`.

The `server` block sets the security headers one time: `Content-Security-Policy`, `X-Frame-Options`,
`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and
`Strict-Transport-Security: max-age=31536000; includeSubDomains`, which is the same value that the API
sends. By default, a `location` that has its own `add_header` (for example `Cache-Control`) drops all
the inherited headers. `add_header_inherit merge` keeps them, and that directive needs nginx 1.29.3 or
later. `npm run check:nginx-headers` (`scripts/check-nginx-headers.mjs`) calculates the headers of each
`server` and `location` block with the nginx inheritance rules. It fails when a block does not have all
six headers with `always`, or when the HSTS `max-age` is less than one year. CI runs it in the `Client`
job, after its `--self-test`.

The server supplies the Angular app from the `/nexus/` base href. Each internal API URL must be an
absolute path that starts with `/`, for example `/api/v1/users`. Thus the URL resolves to the server
root and not to `/nexus/api/v1/users`.

To run the full stack, use `docker-compose.yml` in the root of the repository.
