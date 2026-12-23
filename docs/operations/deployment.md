# Docker deployment

The project has a Dockerfile for each image and a Compose file for a production deployment.

## Build and run

```bash
# Build all images
docker-compose build

# Start all services (PostgreSQL, server, client)
docker-compose up -d
```

## Host Docker daemon

Give the deployment host this `/etc/docker/daemon.json` before the first `up`:

```json
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "registry-mirrors": ["https://mirror.gcr.io"]
}
```

- **Log rotation.** Only the server sends its logs to the log collector; every other container
  writes `json-file` logs with the options of the daemon. With no `log-opts`, these files grow with
  no limit and fill the disk. The daemon applies a change of `log-driver` or `log-opts` only to a
  container that it creates after a daemon restart (`sudo systemctl restart docker`). On a host that
  already runs the cell, recreate the containers after the restart
  (`scripts/cell.sh compose <region> up -d --force-recreate`).
- **Pull mirror.** The redis, db, prometheus, grafana, loki and log-collector images come from Docker
  Hub, and an anonymous Docker Hub pull can fail with `429 Too Many Requests`. If the mirror does not
  hold an image, the daemon pulls it from Docker Hub. To add only the mirror on a running host, keep
  the other keys and apply it with `sudo kill -HUP $(pidof dockerd)`: this key reloads without a
  daemon restart, thus the containers continue to run. `docker info` shows the mirror under
  `Registry Mirrors`.

Validate the file with `sudo dockerd --validate --config-file /etc/docker/daemon.json` before each
restart or reload.

Services:

- **redis** is redis:7.4-alpine. It supplies the distributed rate limiting and the shared permission
  cache.
- **db** is postgres:18-alpine with a persistent named volume.
- **server** is the NestJS API on port 3000. Its entrypoint runs the migrations, does the optional
  administrator seed, and then starts the server. It exposes `GET /metrics` for Prometheus. It joins
  the `default` network and the external `proxy` network (`nexus-intl-proxy` for the intl cell), thus
  a Caddy instance on the host reaches it as `nexus-intl-server:3000`. Only Caddy, the server and the
  client are on the proxy network, and the server trusts `X-Forwarded-For` only from it (refer to
  "The proxy network of a cell" in [Data-region cells](./data-regions.md)).
- **client** is the Angular SPA. nginx serves it on port 8080. The host binding is
  `127.0.0.1:4200:8080`, thus only the localhost reaches it, and Caddy uses `client:8080` internally.
  The build uses `--base-href /nexus/`, and `docker build --build-arg BASE_HREF=/` changes it. The
  service joins the `default` network and the external `proxy` network. The compose file declares
  `proxy`, and no person attaches it manually. Thus the proxy stays reachable after a recreate of a
  container. Its access log records paths only, without the query string or the `Referer`, because the
  mailed verification, reset and email-change links carry a one-time token in the query.
- **prometheus** is prom/prometheus:v3.17.0. It is on the internal network only and exposes no port.
  It scrapes `/metrics` each 15 s and keeps the data 30 days. Its configuration is
  `monitoring/prometheus.yml`.
- **grafana** is grafana/grafana:13.4.1 on `127.0.0.1:3001` of the host only (`GRAFANA_HOST_PORT`).
  No reverse proxy routes to it: a tool on the origin of the application could read the session of
  the application. Open it through an SSH tunnel, see [Grafana access](#grafana-access). The stack
  provisions the Prometheus datasource
  and the **App Metrics** dashboard.
  Grafana starts each bundled data source as a separate process. `GF_PLUGINS_DISABLE_PLUGINS`
  stops the ones that the provisioning does not use, because all of them together almost fill the
  memory limit of the container. Before you provision a data source of a new type, remove it from
  that list.

  That dashboard shows the HTTP traffic, the p95 latency of each route, the authentication events, the
  SSE connections and the Node.js runtime. It has an RBAC and Reliability section, with the permission
  denials, the process memory against the container limit, the token-reuse alarm, the uptime, and the queue and handle health. It has
  a Mail Queue section, with the BullMQ depth by state and the counts of the failed and completed
  jobs. It has a Database section, with the depth of the connection pool by state. It has a Cache
  section, with the hit ratio of each Redis-backed RBAC cache and feature-flag cache.

  Refer to [Observability](./observability.md). That page has the
  full metric list, the Prometheus alert recipes for `rbac_permission_denied_total`, and an RBAC
  drill-down dashboard ([`monitoring/grafana/dashboards/rbac.json`](https://github.com/tauinbox/client-server-starter-app/blob/master/monitoring/grafana/dashboards/rbac.json)).

  Grafana-managed alerting comes from the files in `monitoring/grafana/provisioning/alerting/`. Refer
  to [Alerting](./alerting.md).

## Resource limits

Each service declares a conservative `mem_limit` as defense in depth. Thus one container with a leak
or a runaway process cannot take the memory of the others.

Each cap comes from the memory profile of its own service. Each cap is above the measured peak working
set of the container, and the startup spike and the migration spike are included. The caps are not
the steady-state value. Thus they hold on each host that runs the stack.

| Service | `mem_limit` | `mem_reservation` |
|---|---|---|
| server | 384m | 128m |
| db | 256m | 96m |
| grafana | 384m | 192m |
| prometheus | 192m | - |
| loki | 160m | - |
| redis | 96m | - |
| log-collector | 32m | - |
| mail | 64m | - |
| client | 64m | - |

A limit is a ceiling and not a reservation. Thus the sum of the limits can be more than the available
RAM. The container swap stays at the default, because the compose file sets no `memswap_limit`. Thus a
container can spill to swap before the kernel stops a process with an OOM kill.

## Container hardening

Each service runs with `security_opt: no-new-privileges:true` and `cap_drop: ALL`.

The official entrypoints of two images start as root and drop the privileges with `gosu`. Those two
images keep only the minimal capabilities for that drop. `redis` keeps `SETUID` and `SETGID`. `db`
keeps `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID` and `SETUID`, for initdb, for chown and for the
privilege drop.

`server`, `client`, `prometheus`, `grafana` and `loki` already run as a non-root user on a high port.
`log-collector` runs as `65534` (`nobody`). They need no capability.

`loki` and `log-collector` have no shell and no HTTP client in their images, so they have no
`healthcheck`; `scripts/pool.sh health` requires them to run, and counts them as monitoring. Its log
query (a line of each server node, sent from the `grafana` container) shows that both answer.

Each service also declares a `healthcheck`. Thus `restart: unless-stopped` recovers a container that
runs but does not answer, and not only a container that stopped. `prometheus` uses `/-/healthy` and
`grafana` uses `/api/health`. They join the existing checks on db, redis, server and client.

## Docker environment variables

Set these variables in `server/.env`, beside the standard server variables. They make an initial
administrator account at the first startup:

```
ADMIN_EMAIL=admin@yourdomain.com
ADMIN_PASSWORD=YourSecurePass1
ADMIN_NAME=Admin
```

The administrator seeder is idempotent. It skips the creation when the user already exists. It does
nothing when `ADMIN_EMAIL` is empty.

Set `GRAFANA_ADMIN_PASSWORD` as a shell environment variable before you run `docker-compose up`. It
controls the Grafana administrator password. The default is `admin`, and it is for local use only.

In production that default never applies. The `deploy-pool.yml` workflow stops before
it touches a container when the `GRAFANA_ADMIN_PASSWORD` secret is empty. Thus a cleared secret fails
the deploy loudly, and it does not ship `admin`/`admin` silently.

### Grafana access

Grafana listens on `127.0.0.1:3001` of the host (`GRAFANA_HOST_PORT` changes the port). On a local
machine, open http://localhost:3001. On a server, open an SSH tunnel first:

```bash
ssh -L 3001:127.0.0.1:3001 <user>@<host>
```

Then open http://localhost:3001 on your machine. Do not add a reverse-proxy route to Grafana.

### Logs of the pool

The Docker daemon sends the stdout of each server node to `log-collector` (Fluent Bit) through the
`fluentd` log driver of the `server` service, on `127.0.0.1:${LOG_FORWARD_PORT:-24224}` of the host.
Each cell on one host needs its own `LOG_FORWARD_PORT`. The collector writes the lines into `loki`,
the log store of the pool, which keeps them for 14 days (the period of the privacy policy: the lines
hold the client IP address and user agent). `docker logs` still shows each node, from the local copy
of the daemon. The driver connects in the background, so a collector that is down does not stop a
node from starting or stopping; the lines of that time stay in `docker logs` only.

The collector has no Docker socket and no host path, so it cannot read the env of a container or
the logs of another project on the host. `loki`, `log-collector` and `grafana` share the compose
network `logs`, and `loki` is on no other network, so the server and the client cannot read, forge
or flood the lines. Loki refuses its deletion API (`deletion_mode: disabled`): a line stays until
the 14 days end. Each stored line is the JSON line of the server, with the
labels `pool` and `service` and the node (container name) as structured metadata.

To find one request in Grafana (Explore, data source Loki):

```
{service="server"} |= "<X-Request-Id>"
```

The `node` field of the result names the node that served it. `| json` gives the fields of the line,
for example `{service="server"} | json | level >= 40` for the warnings and errors of every node.

## Deploy pipeline

`.github/workflows/deploy.yml` starts manually (`workflow_dispatch`) or on a push to `master`. It
builds the Docker images locally and scans them with Trivy for CRITICAL findings. It pushes
to GHCR only after the two scans pass. Then it deploys to each pool with health checks and an automatic
rollback. Last, after a healthy deploy, it orphans the resources whose controller the build removed.

The deploy starts the stack with `scripts/pool.sh up`, which rolls the server nodes one at a time
(see "Start and replace the server nodes" in [Data-region cells](./data-regions.md)). Its `docker compose up -d` of the other services
has a bound of `timeout 300`. Compose waits without a limit
for a `depends_on` target that stays in `health: starting`, and such a wait consumed the whole SSH
budget of two deploys on 2026-09-16. The health check, the rollback and the write of `.deployed-sha`
all come after that command, thus an unbounded wait left production with a release that no file on
the host recorded. The bound gives the decision back to the deploy script.

Grafana reads `monitoring/grafana/provisioning/` at startup only, and that directory is a bind mount.
Thus `docker compose up -d` does not apply a changed alert rule, datasource or contact point. The
deploy compares the directory against the commit of the last successful deploy, and it restarts the
Grafana container only when a file in it changed. It does the same for `monitoring/prometheus.yml`
(Prometheus), `monitoring/loki/` (Loki) and `monitoring/fluent-bit/` (the log collector).

`.github/workflows/rebuild.yml` is a weekly rebuild on Sunday at 03:00 UTC. It collects the OS
security patches. It rebuilds the images with `no-cache`, scans them and deploys them. It also
snapshots the current images as `:pre-rebuild` for a safe rollback.

On a HIGH or CRITICAL finding, the rebuild workflow calls `scripts/auto-patch-cves.sh`. That script
upgrades the vulnerable Alpine packages, with the stable repositories first and edge as the fallback.
It does this through a `CVE_PATCHES` block in the Dockerfile. Then it scans again and opens a patch
PR.

If the script cannot resolve a CVE, it opens a tracking issue with the label
`auto-patch-blocked`. The issue holds the `apk` resolver conflict. One example of such a condition is
a fix that conflicts with a pinned sibling package. The deploy stays blocked until a person acts.

`.github/workflows/edge-patch-cleanup.yml` is a quarterly check. It makes a PR that removes the
`CVE_PATCHES` blocks from the Dockerfiles when the base image already has the fixes.

The two paths above open their pull request with `GITHUB_TOKEN`. GitHub does not start a workflow run
for an event that this token raises. Thus those PRs arrive with no CI behind them.

For that reason the body of each PR starts with a necessary first action: close the pull request and
open it again. That is an event from a person, and it starts the full suite. Do not merge one of those
PRs until the checks are green, because the two change the Dockerfiles that build the production
images.

`.github/actions/preseed-ssh-client` is a local composite action. It installs the `drone-ssh` client
that `appleboy/ssh-action` uses, before that action runs.

`appleboy/ssh-action` downloads its worker binary from a GitHub release at each invocation. It stops
the job when that URL is not available. That is how a deploy failed after six sequential 503 answers.

The composite action restores the binary from the Actions cache, compares it with a pinned sha256, and
installs it where the action looks for it. Thus the action skips its own download.

Two properties follow. In the steady state a deploy contacts no third-party release URL. Also, a
digest pins the executable that runs with the SSH key of the VPS, and the workflow does not trust the
file on arrival.

The pinned version and the checksum are in that one file. Change the two together, and take the value
from the `checksums.txt` file of the release.

Each workflow that opens an SSH session to a VPS uses the composite action. Those workflows are
`deploy-pool.yml`, `deploy.yml`, `rollback.yml` and `rotate-keys.yml`.

The same action also computes the SHA256 fingerprint of the `VPS_HOST_KEY` secret and gives it as an
output. Each of the four workflows passes that output to the `fingerprint` input of the SSH action.

That fingerprint is what makes the client verify *which* host it authenticates to. With no fingerprint
the client accepts the key of whichever host answers. A runner starts each run with an empty
`known_hosts` file. Thus the first-use trust gap opens again at each deploy, with the deploy key and
the secrets of the pool on the other side of it.

The derivation lives in the composite action, thus it is in one place and not in four. An empty secret
fails the step, and it does not restore the unverified behavior silently.

The `resolve` job of `rollback.yml` does not check out the repository. Thus it writes
`~/.ssh/known_hosts` from the same secret itself, and it connects with `StrictHostKeyChecking=yes`.

`.github/dependabot.yml` keeps the `@sha256` base-image digests in `server/Dockerfile` and
`client/Dockerfile` current. It uses the docker ecosystem each week, and it ignores a major bump of
`node` and of `nginx`. Thus a build is reproducible and still gets reviewed upstream base updates.
One pull request changes an image in both files, because the client build stage of
`server/Dockerfile` must equal the builder stage of `client/Dockerfile`.

The two deploy paths refresh the checkout on the host with `git_authed_retry pull --ff-only`. Then
they check out `docker-compose.yml` at the commit of the images that they deploy. Thus a merge that
lands during a deploy cannot pair a newer compose file with older images. `rollback.yml` does the same
for its own target SHA. The next run restores the file before it pulls.

That fetch is authenticated. The host clone talks to GitHub over HTTPS and the repository is public,
so the fetch used to go out anonymous. On 2026-08-31, for about 15 minutes, GitHub answered the
anonymous `POST /git-upload-pack` from this host with 401 and `WWW-Authenticate: Basic`, and git
answers a 401 by asking a credential helper and repeating the request. The clone had no helper, so git
tried to prompt, and a deploy has no terminal. The deploy then died on
`fatal: could not read Username for 'https://github.com'` before it touched a container. Anonymous
samples taken after the window all answered 200, so the fault was an episode rather than a new rule.
`git_authed` adds a helper that reads `GH_FETCH_TOKEN` from the environment at the moment git runs it,
so the token stays out of the process table. `git_authed_retry` adds 3 attempts for a transient
network failure. `GH_FETCH_TOKEN` carries the job's own `GITHUB_TOKEN`, and each deploy job declares
`permissions: contents: read`, so the forwarded token is read-only and expires with the job.

Each workflow that touches the VPS shares the `deploy-production` concurrency group, thus there is no
race condition. `rollback.yml` is the one member with `cancel-in-progress: true`. Thus an emergency
rollback stops whichever run holds the group, and it does not wait behind it. Without that setting, a
wedged deploy blocks the rollback that must undo it.

Each job that opens an SSH session also has a `timeout-minutes` value. A person observed that the
connect timeout and the command timeout of the SSH action do not always end a session against a host
that does not answer.

### Deploy list of the pools

`.github/deploy-pools.json` lists the regions that have a pool, the home region first. An entry is
`{ "region": "intl", "serverNodes": 2 }`: the region, and the number of server nodes of its pool.
`scripts/deploy-list.mjs` is the one reader of the file: `deploy-pools.yml` takes the regions from
it, `deploy-pool.yml` takes `serverNodes` of its pool, and `Repo – Checks` runs its `check` and
`--self-test`. `scripts/sync-prod-env.sh` writes the count into the root `.env` of the pool as
`SERVER_NODES`, so a rollback, a key rotation and a manual `scripts/pool.sh` keep the count. Each
pool is a GitHub environment with the name of its region. `deploy.yml` and `rebuild.yml` call
`deploy-pool.yml` for the home pool, then for each other pool. When the home pool fails, the others
stay on the previous build. When another pool fails, it rolls back alone and the rest continue.
`rollback.yml` rolls every pool back to one build. `rotate-keys.yml` rotates the keys of one pool.
`npm run check:regions` (from `server/`) refuses a list that does not match the regions of the code.

A job reads a repository secret when its environment has no secret of that name. With one pool the
repository secrets therefore stay valid. Before a second pool goes into the list:

1. Make an environment for each region, and let only the `master` branch use it.
2. Set each secret of the inventory below in each environment, with its own value.
3. Delete those secrets from the repository. `CI_JWT_SECRET` stays a repository secret. The deploy
   refuses a list of several pools while another repository secret exists.
4. Set the repository secret `CI_SECRET_DIGEST_KEY` once:
   `openssl rand -hex 32 | gh secret set CI_SECRET_DIGEST_KEY`. No person needs its value.

With several pools, each deploy, rebuild, rollback and key rotation first runs
`scripts/check-pool-secrets.mjs`. A job in the environment of each pool writes an HMAC of each secret
value with that key, and a job with no environment refuses a value that two pools hold, also under
two names (`DB_PASSWORD` of one pool and `ADMIN_PASSWORD` of another). The output names the pools and
the secrets, never a value. The settings in `SHAREABLE_SETTING_NAMES` of the script
(`SMTP_DKIM_SELECTOR`, `SMTP_FROM`, `VPS_USER`, `MFA_REQUIRED_FOR_ADMINS`) are not compared. A new secret that
two pools may share on purpose goes into that list only when its value is not a credential.

### Rollback over the move of the settings schema

The release of 2026-11-25 moves the settings tables from `public` into the `settings` schema
(`MoveSettingsToSchema1795700000000`). A build before it reads `"public"."roles"` and does not start
on the moved schema. The boot steps check the two role passwords before the first migration, so a
missing `DB_REGIONAL_PASSWORD` or `DB_SETTINGS_PASSWORD` stops the new build with the old schema in
place, and the automatic rollback works. If the new build fails after the move, the automatic
rollback starts an old build that cannot start. Then, on the host:

1. With the image of the new build, move the tables back. The image has no `npm`, so the step calls
   the TypeORM CLI directly:
   `docker compose run --rm --entrypoint "" server node node_modules/typeorm/cli.js migration:revert -d dist/server/src/settings-data-source.js`.
   Its `down()` moves the tables and the change log function back into `public`.
2. Move the migrations table of the settings set back, because the old build reads it in `public`:
   `docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "ALTER TABLE settings.settings_migrations SET SCHEMA public"'`.
3. Run `rollback.yml` to the previous SHA.

A local probe of 2026-11-25 ran steps 1 and 2 on a migrated database: every table, the
`settings_migrations` row of the settings baseline and the change log function were in `public`
after them, which is the layout of the previous build.

Do this only when the rollback must go to a build before 2026-11-25. A rollback between two later
builds needs no step.

## Production credentials and secrets

**Model.** Each production secret is a **GitHub secret** of the environment of its pool, and that is the
single source of truth. While the deploy list has one pool, the repository secrets serve it (see
[Deploy list of the pools](#deploy-list-of-the-pools)).

On each `deploy.yml` and `rebuild.yml` run, after the `git pull`, `scripts/sync-prod-env.sh` writes
the secrets into the VPS file `server/.env`. It also writes `DB_PASSWORD` into the root `.env` file.
In this section, a pool other than the home pool has `cells/<region>/server/.env` in place of
`server/.env` and `cells/<region>/.env` in place of the root `.env`.
Thus the env files on disk are a **derived artifact**. A rebuild of the VPS from nothing restores the
credentials, and it does not drop the email, authentication or DB access silently.

The script writes a secret **only when it is not empty**. An unset secret leaves the value on disk
unchanged. Thus it is safe to add a key before a person fills its secret.

The script also writes the configuration that is not a secret, so no key of the two env files is
written by hand:

- the variables of the environment of the pool (refer to the variable inventory below);
- the production configuration of every pool, as constants of the script: `REQUEST_LOG_LEVEL=warn`,
  `DB_LOGGING`, `DB_SLOW_QUERY_THRESHOLD`, `JWT_ALGORITHM=RS256`, `JWT_EXPIRATION` and
  `JWT_REFRESH_EXPIRATION`;
- `SERVER_IMAGE` and `CLIENT_IMAGE` in the root `.env`, from the owner of the images.

It removes the keys of `DEFAULT_KEYS` in the script (`APPLICATION_PORT`, `DB_PORT`, the DB pool
settings and others): the server default or `docker-compose.yml` gives their value. It does not
touch `JWT_MIN_IAT` (`rotate-keys.yml`), `PROXY_SUBNET` (`scripts/pool.sh`), `CORS_ORIGINS` and the
`SETTINGS_*` keys of a cell.

**How `scripts/sync-prod-env.sh` operates.** The deploy workflow exports the managed keys as
environment variables, from `${{ secrets.* }}`. Then it runs the script from the checkout root on the
VPS. For each managed key the script calls an `upsert KEY VALUE FILE` helper. That helper does four
things:

1. **It skips an empty value.** If the secret is unset or empty, the key on disk stays exactly as it
   is. For that reason it is safe to add a new managed key before its secret exists.
2. **It replaces the line or appends it.** It removes an existing `KEY=` line and writes a new
   `KEY=value` line. Thus there is never a duplicate line, and the value updates in place.
3. **It escapes each `$` as `$$`.** Docker Compose interpolates both `server/.env` (an `env_file`)
   and the root `.env`, so an unescaped `$` starts a variable reference and the container gets the
   value cut at that point. Compose reads `$$` back as one `$`. `--self-test` checks this rule, and
   the `Repo – Checks` CI job runs it.
4. **It writes atomically.** It builds a temporary file and moves it over the target. Thus a crash in
   the middle of a write cannot leave a half-written env file.

The script targets `server/.env` for each managed key. It also mirrors `DB_PASSWORD` into the root
`.env` file, which the `db` postgres service reads. Then it sets the mode of the two files to `600`.

The script keeps each other line of `server/.env` byte for byte, including `JWT_MIN_IAT` and each
comment. The header comment of the script is the authoritative reference for the key list.

**Secret inventory:**

| GitHub secret | Used by | Injected into | Notes |
|---|---|---|---|
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` | all VPS workflows | - (SSH auth) | How Actions reaches the VPS |
| `VPS_HOST_KEY` | all VPS workflows | - (SSH host verification) | The public key of the VPS host, as one line in the `ssh-keyscan` output format. Each SSH job verifies the far side against it before it authenticates. Thus a redirected connection cannot collect the deploy key and the secrets with it. **An empty value fails the job by design**, because the SSH client skips the verification silently when it has no key to compare against. **The value must be the ECDSA key of the host.** The host answers with the host key that the client asks for. The Go client inside `drone-ssh` prefers `ecdsa-sha2-nistp256`. Thus an `ssh-ed25519` value fails each job with `host key fingerprint mismatch`. Local OpenSSH prefers ed25519 and verifies against such a value without an error, thus the incorrect key looks correct. Take the key again if a person reinstalls the host: run `ssh-keyscan -t ecdsa <host>` and compare it with `/etc/ssh/ssh_host_ecdsa_key.pub`, read on the host itself. A reboot or a resize keeps the same key. |
| `GITHUB_TOKEN` | all | `GH_FETCH_TOKEN` on the VPS (deploy, rebuild, rollback) | Actions supplies it automatically. It logs the build jobs in to GHCR, and the deploy jobs of `deploy-pool.yml` and `rollback.yml` forward it to the host so the `git` fetch there is authenticated. Those jobs pin `permissions: contents: read`, so the forwarded copy is read-only and expires with the job. |
| `GRAFANA_ADMIN_PASSWORD` | deploy, rebuild | `docker-compose.yml` `${}` | Environment of the Grafana container. An empty `GRAFANA_ADMIN_PASSWORD` stops the deploy, thus production gets no silent `admin` default. |
| `ALERT_WEBHOOK_URL` | deploy, rebuild | root `.env`, then `docker-compose.yml` `${}` | The address to which Grafana POSTs a firing alert. An empty value stops the deploy, because Grafana exits at startup when a provisioned webhook has no URL. Not read when the variable `ALERT_DELIVERY` of the pool is `none`. Treat the URL as a capability: a person who can POST to it can inject false alerts. |
| `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` | deploy, rebuild, rotate-keys | `server/.env` | The RS256 keypair, as base64 PEM |
| `DB_PASSWORD` | deploy, rebuild | `server/.env` and root `.env` | It must be equal to the password of the postgres volume. Refer to the caution below |
| `DB_REGIONAL_PASSWORD`, `DB_SETTINGS_PASSWORD` | deploy, rebuild | `server/.env` | The passwords of the login roles of the server (`app_regional`, `app_settings`). The boot steps set them in Postgres on each start, so a change of the secret takes effect on the next deploy. An empty value stops the boot |
| `GOOGLE_CLIENT_SECRET`, `FACEBOOK_CLIENT_SECRET`, `VK_CLIENT_SECRET` | deploy, rebuild | `server/.env` | The OAuth client secrets |
| `ADMIN_PASSWORD` | deploy, rebuild | `server/.env` | The password of the initial administrator |
| `MFA_ENCRYPTION_KEY` | deploy, rebuild | `server/.env` | The AES-256-GCM key of the two-factor secret column. It is not stored with the data it protects. While the secret is empty, two-factor enrolment answers HTTP 501 and nothing else changes |
| `MFA_REQUIRED_FOR_ADMINS` | deploy, rebuild | `server/.env` | Not a credential, but carried the same way because this is the only channel that survives a from-scratch rebuild of the host. Set it to `true` to make two-factor authentication mandatory for every account with a super role. It has no effect while `MFA_ENCRYPTION_KEY` is empty |
| `SMTP_FROM`, `SMTP_DKIM_SELECTOR`, `SMTP_DKIM_PRIVATE_KEY` | deploy, rebuild | `server/.env`; `MAIL_DOMAIN` in `.env` | Outgoing email through the `mail` relay of `docker-compose.yml`, which sets the other `SMTP_*` values. The sender address, and the DKIM key with which the server signs. The script writes the domain of `SMTP_FROM` as `MAIL_DOMAIN`, the one sender domain that the relay accepts, and removes an older `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` from `server/.env` |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | deploy, rebuild | `server/.env` | The Cloudflare Turnstile CAPTCHA on `/register`, `/forgot-password` and `/resend-verification`. The site key is public, but the workflow injects it in the same way for safety during a rebuild. `docker-compose.yml` selects `CAPTCHA_PROVIDER=turnstile`, thus the boot is refused while one of the two is empty. Refer to [Enabling CAPTCHA in production](./captcha.md) |
| `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` | deploy, rebuild | `server/.env` | The credentials of the billing providers. Billing stays hidden until the full pair of a provider has a value. YooKassa also needs `REDIS_URL`. Keep them empty until a person connects a provider |
| `PADDLE_CLIENT_TOKEN` | deploy, rebuild | `server/.env` | The public client-side token of Paddle.js. It is not a credential, but the workflow injects it in the same way, as it does for `TURNSTILE_SITE_KEY`. Without it no Paddle payment can complete |
| `CI_JWT_SECRET` | ci.yml | - (CI tests only) | Production does not use it. The `Server E2E` job runs on HS256, thus the value must hold a minimum of 32 characters |
| `CI_SECRET_DIGEST_KEY` | deploy-pools.yml | - (the secret check of the pools) | A repository secret, not a secret of a pool. The HMAC key of `scripts/check-pool-secrets.mjs`, which refuses a secret value of two pools. Needed only when the deploy list has several pools; the check refuses a value shorter than 32 characters. Refer to [Deploy list of the pools](#deploy-list-of-the-pools) |

> **Caution about `DB_PASSWORD`.** Postgres writes the password into its data volume at the first
> initialization. A change of the `DB_PASSWORD` secret does **not** change the key of an existing
> volume, and the application then cannot connect. Keep the secret equal to the live password. To
> rotate it truly, change it inside postgres too.

**Variable inventory.** The configuration of a pool that is not a secret is a variable of the
GitHub environment of the pool (`gh variable set <NAME> --env <region> --body <value>`).
`deploy-pool.yml` forwards it, and `scripts/sync-prod-env.sh` writes it.

| GitHub variable | Injected into | Notes |
|---|---|---|
| `CLIENT_URL` | `server/.env` | The origin and path of the SPA, for the links in the mail and the OAuth redirects. **An empty value stops the deploy** before any write |
| `DB_NAME`, `DB_USER` | `server/.env` and root `.env` | The database and the administrator login of the pool, for the server and the `db` service. They must be equal to the values of the postgres volume. **An empty value stops the deploy** before any write |
| `ADMIN_EMAIL` | `server/.env` | The email of the initial administrator. An empty value removes the key, and the boot then creates no administrator |
| `GOOGLE_CLIENT_ID`, `FACEBOOK_CLIENT_ID`, `VK_CLIENT_ID` | `server/.env` | The OAuth client IDs of the pool (public values). An empty value removes the key |
| `ALERT_DELIVERY` | - (read by the script) | `webhook` (or unset) or `none`. Refer to "A pool with no receiver" |

`CORS_ORIGINS` stays unset in production: Caddy serves the client and the API from one origin.

**Checklist to provision a VPS from nothing:**

1. Install Docker and Compose, and write `/etc/docker/daemon.json` of "Host Docker daemon" (log
   rotation and the mirror) before the first container starts. Make the `deploy` user and the
   directory `/home/deploy/nexus`. Clone the repository there. Get port 25 out opened at the
   provider, the PTR of the address set to the sender domain, and the SPF of the sender domain set
   to the address (see "Move a cell to another host" in [Data-region cells](./data-regions.md), step 1).
2. Create the proxy network of the cell, `docker network create nexus-intl-proxy`, and join the host
   Caddy to it (refer to "The proxy network of a cell" in [Data-region cells](./data-regions.md)). Make sure that Caddy imports
   `deploy/caddy/cell.caddy`.
3. Fill each GitHub secret and each GitHub variable in the two inventories above.
4. Make an empty `server/.env` and an empty root `.env` (`chmod 600`). The deploy writes every key.
5. Start `deploy.yml` with `workflow_dispatch`. The sync script fills the two env files. The
   stack starts, and `/api/health/ready` reports `database/settingsDatabase/redis/smtp: up`.

---
