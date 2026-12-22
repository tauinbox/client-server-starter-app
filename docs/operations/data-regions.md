# Data-region cells

One copy of `docker-compose.yml` runs one data-region cell: its own database, Redis, volumes,
networks, env files, secrets and Grafana. The design is in `docs/design/architecture.md`, [section 12](../design/architecture.md#section-12).

**Names.** The variable `CELL` selects the cell. The intl cell runs with `CELL` unset and keeps the
names that it had before cells existed. Another cell sets `CELL=<region>`, and each name then carries
the region:

| | intl (`CELL` unset) | another cell (`CELL=ru`) |
|---|---|---|
| Compose project | `nexus` | `nexus-ru` |
| Env files | `.env`, `server/.env` | `cells/ru/.env`, `cells/ru/server/.env` |
| Database volume (external) | `nexus_postgres_data_18` | `nexus-ru_postgres_data_18` |
| Other volumes | `nexus_mail_spool`, ... | `nexus-ru_mail_spool`, ... |
| Proxy network (external) | `nexus-intl-proxy` | `nexus-ru-proxy` |
| Proxy aliases | `nexus-intl-server`, `-client` | `nexus-ru-server`, `-client` |
| Client loopback port | 4200 | `CLIENT_HOST_PORT` |
| Grafana loopback port | 3001 | `GRAFANA_HOST_PORT` |
| Log collector loopback port | 24224 | `LOG_FORWARD_PORT` (required; `scripts/cell.sh` refuses 24224) |
| `DATA_REGION` of the server | `intl` | `ru` |

Never rename the volume of a running cell: a new name starts an empty database. The database volume
is external for that reason, so a wrong name makes `up` fail.

**Run a cell only through `scripts/cell.sh`.** Compose lets the shell and the env file override the
project name, so an env file with a wrong or missing `CELL` composes another cell, and `up` then
recreates the containers of that cell. The script refuses such a file before Docker reads it:

```bash
scripts/cell.sh compose ru up -d --wait     # any docker compose command
scripts/cell.sh backup ru                    # online backup
scripts/cell.sh backup ru --stop-writers     # stops the server first (a move)
scripts/cell.sh scheduled-backup ru          # the daily job (a deploy installs
                                             # it)
scripts/cell.sh restore ru <backup dir>      # only on a host without the cell
```

The deploy workflows serve the pools of `.github/deploy-pools.json`, today intl with two server
nodes. On a host that has
`cells/<region>`, each SSH script first evaluates `scripts/cell.sh env <region>`. Then its plain
`docker compose` uses the cell, and `scripts/sync-prod-env.sh` writes the two env files of the cell.
`npm run check:regions` (from `server/`) refuses an SSH script that composes without it.

**The proxy routes only by the aliases.** Compose also registers the bare service name (`server`) on
the proxy network. Each cell has its own proxy network, and a proxy that joins two of them and
resolves `server` gets one of the two cells, and which one is not defined. Thus a Caddyfile that
serves two cells must use `nexus-intl-server:3000` and `nexus-ru-server:3000`, never `server:3000`.

**The routes of a cell are in the repository.** `deploy/caddy/cell.caddy` holds the `/api/*` and
`/nexus/*` routes of one cell. It finds every server node of the cell by the DNS name
`nexus-<region>-server` (refreshed every 2 s), sends the requests round robin, and sends a request
again to another node when a node refuses the connection. The deploy checks the folder out at the
deployed commit, and reloads Caddy when it changed. The host Caddy mounts the folder, not the file,
because a file mount keeps the old file after `git checkout` replaces it:

```yaml
# /home/deploy/docker-compose.yml, service caddy
volumes:
  - /home/deploy/nexus/deploy/caddy:/etc/caddy/nexus:ro
```

```caddyfile
# /home/deploy/Caddyfile, in the site block, in place of the nexus routes
import /etc/caddy/nexus/cell.caddy intl
```

**The proxy network of a cell.** The network `nexus-<region>-proxy` holds the host Caddy, the server
nodes and the client of the cell, and nothing else: no container of another project (n8n, a
watchtower) joins it. The compose default of `TRUSTED_PROXIES` is loopback and the subnets of that
network, which `scripts/pool.sh` reads from the network into `PROXY_SUBNET` before it starts a node.
Thus only the proxy can set the client address of a request (the rate limits, the audit and the
session rows read it). A list that missed the proxy would give every client the address of the proxy
and one rate limit, so three checks guard it: `pool.sh` stops when the network does not exist or has
no subnet; it writes `PROXY_SUBNET` into the env file of compose (the root `.env` of the intl cell),
so a `docker compose` command run by hand composes the same list; and `pool.sh health` fails the
deploy when a running node does not trust each subnet. A pool whose balancer is not on this network
(another host) sets `TRUSTED_PROXIES` by hand, and `health` then skips the check. The host Caddy joins
the network of each cell that it serves:

```yaml
# /home/deploy/docker-compose.yml
services:
  caddy:
    networks:
      - shared           # the other sites of the host, if any
      - nexus-intl
networks:
  nexus-intl:
    external: true
    name: nexus-intl-proxy
```

To move a running cell to its own network: `docker network create nexus-<region>-proxy`, add it to
the Caddy service and run `docker compose up -d caddy` in `/home/deploy` (Caddy restarts for a few
seconds), then deploy. The roll moves the nodes one at a time; Caddy finds them by the alias on the
new network.

**Start and replace the server nodes with `scripts/pool.sh` only.** Compose has no rolling update:
`docker compose up -d` recreates every changed node at the same time, and the pool serves no
request until a new node is healthy. `pool.sh up` starts the other services, then rolls the nodes:
it adds one node of the current image and configuration, waits until it is healthy and Caddy has
read it, then stops one old node. Before each add it compares the memory caps of every running
container of the host, other projects included, plus one node with `MemTotal`. When they do not fit
and 2 or more nodes run, it stops the old node first, so the pool serves on one node less for that
step; with 1 node it fails. A container with no `mem_limit` counts at its current use, with a
warning, because its memory has no bound: give each container of a pool host a cap.
`pool.sh host-mem` prints the sum that a roll counts. `pool.sh roll` does the roll only, and `pool.sh health` is the
deploy gate: exactly `SERVER_NODES` healthy nodes, and every other container healthy.
`node scripts/check-server-roll.mjs` (CI, `Repo – Checks`) refuses a `docker compose up` in a
workflow or a script, and a restart of the server nodes. The CI job `Pool – two nodes` starts two
nodes behind Caddy with these routes, runs the two-node cases through Caddy, and replaces both nodes
under load: an answer other than 200 fails the job.

`pool.sh health` also waits until the monitoring sees each node: Prometheus has a target with `up=1`
at an address of the node, and the log store has a line of the node since it started. If it does
not see a node after 90 s, it prints the node and the missing part, restarts the monitoring once,
and then exits 3 ("app deployed, monitoring unhealthy"). `pool.sh seen` runs the same check once.

**Add a server node to a pool.** The balancer, the retry and the roll are proven by the CI job
`Pool – two nodes`. These steps check what that job cannot reach: the host and its database.

1. Before the merge: `(serverNodes + 1) * DB_POOL_MAX + 5` is at most `max_connections` of the
   database server (`SHOW max_connections` in the `db` container). The boot steps refuse a larger
   pool (see `SERVER_NODES` in `server/README.md`). Above that, a connection pooler is needed first.
2. Before the merge: `scripts/pool.sh host-mem` plus the `mem_limit` of one node is at most
   `MemTotal` of the host. If not, each roll stops a node before it starts the new one, and the
   pool serves on one node less during that step.
3. Set `serverNodes` of the pool in `.github/deploy-pools.json` and merge. The deploy prints
   `roll server: done, <N> nodes` and `pool healthy`, which includes the monitoring check above.
4. On the host: `scripts/pool.sh seen` prints `the monitoring sees each of the <N> server nodes`,
   and the alert "Server node lost" does not fire.
5. From outside the host: a GET of `/metrics` on each public host of the pool gets no metrics.

**Start a new region.** Do the steps in this order, and put the output of each check into the pull
request that adds the region to the deploy list. The region is closed to new accounts until the last
step. The IDs are the invariants of `docs/design/architecture.md`, [section 12.8.1](../design/architecture.md#section-12-8-1).

*Before the host.*

1. The region is a member of `DataRegion` and has an entry of `REGIONS`
   (`shared/src/constants/data-region.constants.ts`) with an `apiSubdomain`. Each
   `Record<DataRegion, ...>` has an entry for it (`npm run typecheck` of each workspace fails
   without one). One of them is the label key of the region in
   `client/src/app/shared/utils/data-region.utils.ts`. The key needs its text in the `dataRegion`
   block of `client/src/assets/i18n/en.json` and `ru.json`. The `connect-src` of the CSP in `client/nginx.conf` allows the API host of the region.
   `npm run check:regions` (from `server/`) passes.
2. The SPA is on a static host that only CI deploys and that no pool controls ([MR-32](../design/architecture.md#mr-32)). This host does
   not exist yet, and no second region opens before it does. When a CDN serves the SPA, the API of the
   home region has a host of its own first ([MR-02](../design/architecture.md#mr-02)).
3. The host, its disks and its backups are in the country of the region ([MR-01](../design/architecture.md#mr-01)). Write down the
   provider, the data center and the address.
4. The settings primary is on a Postgres server that holds no regional database, with
   `max_slot_wal_keep_size` below its free disk ([MR-04](../design/architecture.md#mr-04)). The home pool has
   `SETTINGS_REPLICATION_PASSWORD`, and its boot steps publish the settings.

*Secrets ([MR-14](../design/architecture.md#mr-14)).*

5. Make the GitHub environment of the region, and let only the `master` branch use it. Move the
   repository secrets as [Deploy list of the pools](./deployment.md#deploy-list-of-the-pools) says.
6. Generate each secret for this pool. Never copy one from another pool: the JWT key pair,
   `MFA_ENCRYPTION_KEY`, the three database passwords, `ADMIN_PASSWORD`, the Grafana password, the SSH
   key, the SMTP account, the payment account and the alert webhook. The first deploy with this pool
   in the list refuses a value that another pool holds (`scripts/check-pool-secrets.mjs`); put the
   line `the pools ... share no secret value` of its `Refuse a secret value of two pools` job into the
   pull request. The check sees GitHub secrets only. Generate the hand-maintained secrets of
   `cells/<region>/server/.env` (`JWT_SECRET`, `SETTINGS_DB_PASSWORD`) new as well, and compare them
   by hand. The password in `SETTINGS_PRIMARY_URL` is the one exception: it is the password of the
   replication role of the home pool ([MR-04](../design/architecture.md#mr-04)), which the replica must give.
7. Register an OAuth app for this pool with the callback
   `https://<API host>/api/v1/auth/oauth/<provider>/callback`. Use only the integrations that the entry
   of `REGIONS` lists, or the server refuses the boot ([MR-12](../design/architecture.md#mr-12)).

*Host.*

8. Do steps 1 and 2 of the "Checklist to provision a VPS from nothing" in [Docker deployment](./deployment.md), with the network and the
   volume of the cell: `docker network create nexus-<region>-proxy` and
   `docker volume create nexus-<region>_postgres_data_18`.
9. Copy `cells/.env.example` to `cells/<region>/.env` and `server/.env.example` to
   `cells/<region>/server/.env` (`chmod 600`). Set the variables of the variable inventory in the
   environment of the region; the deploy writes them. Fill in the keys of `cells/<region>/.env`
   with the values of the environment secrets. Make no root `.env` and no `server/.env`: a deploy of
   the home pool that reaches this host by mistake then refuses it.
10. The variable `CLIENT_URL` of the region is the SPA origin. In `cells/<region>/server/.env`:
    `CORS_ORIGINS` is empty (the server refuses it), `SETTINGS_PRIMARY_URL` has `sslmode=verify-full`,
    and `SETTINGS_DB_*` names an empty database. The secret `SMTP_FROM` is an address of the sender
    domain of this cell.
    `docker-compose.yml` points the server at the `mail` relay of the cell and sets `SMTP_REGION`
    to the region of the cell. Give the host of the cell the DNS records of that domain (SPF with
    the IP of the host, an A record and a matching PTR, DKIM, DMARC).
11. Route only `/api/` of the API host to `nexus-<region>-server:3000`, and answer every other path
    with 404 ([MR-33](../design/architecture.md#mr-33)). The server also answers `/metrics` with no sign-in, so a proxy that routes every
    path opens it. TLS ends on this host ([MR-02](../design/architecture.md#mr-02)). Grafana stays on loopback.

*First start.*

12. Add the region with its `serverNodes` to `.github/deploy-pools.json` and merge. The deploy does the home pool, then this
    pool. Until the deploy runs it, run `node dist/server/src/run-expand-settings.js` of the new build
    on this pool by hand. Do this before each release with a settings migration (see
    [Server container and boot steps](./server-boot.md)).
13. `scripts/cell.sh compose <region> ps` shows each service healthy, and
    `scripts/cell.sh compose <region> exec server wget -qO- http://127.0.0.1:3000/api/health/ready`
    reports every check `up`.
14. From a network outside the host: `node scripts/check-region-host.mjs <region> <SPA origin>` prints
    `OK`. It checks the DNS, the TLS, the region, `Cache-Control: no-store`, CORS, the `Origin` guard
    and that no path outside `/api/` answers ([MR-02](../design/architecture.md#mr-02), [MR-16](../design/architecture.md#mr-16), [MR-33](../design/architecture.md#mr-33)).
15. `whois` of each address that step 14 prints names the country of the region ([MR-02](../design/architecture.md#mr-02)).
16. The alert "Settings out of date" does not fire, and a role change on the home pool shows in this
    pool ([MR-20](../design/architecture.md#mr-20)).

*Data ([MR-01](../design/architecture.md#mr-01)).* For each kind, write down where it is stored. Each place is in the country.

17. The database volume; the backups (`BACKUP_ROOT` and each copy of it); Redis; the container logs
    and each log store; the mail queue (it is in Redis) and the mail provider; the Prometheus volume;
    the receiver of `ALERT_WEBHOOK_URL`. No error report or trace leaves the host.
18. Run `scripts/cell.sh backup <region>`, and restore it on another host in the country.

*Opening.*

19. Rotate the keys once with `rotate-keys.yml` and the input `region`. A sign-in works after it.
20. The legal texts and notices of the country are complete (owner).
21. A super administrator opens the region with `PUT /api/v1/admin/regions/<region>`. Register one
    account of a country of the region, sign in, and delete it.

**Backup.** `scripts/cell.sh backup <region>` writes `$BACKUP_ROOT/<project>-<UTC time>/` (default
`BACKUP_ROOT`: `$HOME/nexus-backups`): `db.dump` (`pg_dump -Fc`), `counts.txt` (the exact row count
of each table), `manifest` and `SHA256SUMS`. The row counts and the dump read one exported
snapshot (`pg_export_snapshot()`, `pg_dump --snapshot`), so a backup taken while the server
writes passes the count check of the restore. A failed backup stays under a
`.partial` name. The backup does not keep Redis (no volume), Prometheus (the metrics history starts
again) or Grafana (the repository provisions the dashboards and the alerts). The backup holds personal
data: keep it on a host in the jurisdiction of the cell.

**Scheduled backup.** Each deploy runs `scripts/cell.sh backup-schedule <region>`, which writes one
line into the crontab of the deploy user: `scripts/cell.sh scheduled-backup <region>` at 03:17 host
time each day, with its log in `$HOME/nexus-backups/scheduled/<region>.log`. The job writes the
backup into `$BACKUP_ROOT/scheduled/`, keeps the newest `BACKUP_KEEP` (default 7) backups of the cell
there and removes the `.partial` directories of failed runs; a manual backup outside that directory
stays. When a run fails, the job posts one firing alert to `ALERT_WEBHOOK_URL` (the payload shape of
a Grafana webhook), so the receiver must be reachable from the host, not only from Grafana. A backup
on the host does not survive a lost host: a store outside the host, in the jurisdiction of the cell,
pulls each new directory and checks its `SHA256SUMS`. The host holds no key to that store. Alert when
the newest pulled backup is older than 26 hours, because a job that does not run posts nothing.

**Restore.** `scripts/cell.sh restore <region> <backup dir>` checks the checksums and the region of
the backup, and refuses when the database volume or a container of the cell exists. It creates the
containers, starts the db only, restores the dump and compares the row counts. A backup from before
2026-12-03 also holds `uploads.tar.gz`; the restore checks its checksum and ignores it.
Then it ends every session of the dump: it deletes each `refresh_tokens` row, clears the pending
password-reset and email-change links, and writes `JWT_MIN_IAT=<restore time>` into the server env
file of the cell. A session that was revoked after the backup is a deleted row, so the dump would
bring it back. Thus every user signs in again after a move or a recovery. The restore cannot undo
the other changes after the backup: each password, second factor and email change made after it is
reverted, and spent recovery codes are valid again. The script prints the backup time; after a
recovery, tell the users who changed a credential after it to change it again.
It never starts the application. If it fails, remove what it made
(`scripts/cell.sh compose <region> down -v` and `docker volume rm nexus-<region>_postgres_data_18`)
and run it again. On Windows Git Bash, export `MSYS_NO_PATHCONV=1` first.

After a restore of the settings primary, each pool with a replica of the settings needs one more step.
The step is "After a restore of the settings primary" in [Server container and boot steps](./server-boot.md).

**Move a cell to another host.**

1. On the new host: Docker with the `daemon.json` of "Host Docker daemon" in [Docker deployment](./deployment.md#host-docker-daemon) (log rotation and the
   mirror), a checkout of the repository, the two env files of the cell (copy them directly, never
   through the backup) and the images.
   The mail of the cell needs three host settings, so set them before the move:
   - Port 25 out: the `mail` relay delivers to each MX over port 25 of the host, and many providers
     block it by default. Ask the provider to open it, then check from the new host:
     `nc -vz -w 5 <an MX of a mail provider> 25` connects.
   - PTR: set the reverse DNS of the new address to the sender domain of the cell. Choose a provider
     that lets you set the PTR.
   - SPF: add the new address to the SPF record of the sender domain (`ip4:<old> ip4:<new>`), so that
     the mail of both hosts passes during the switch. Remove the old address after the old host stops.
2. For the intl cell, disable the Deploy workflow first, so that no merge runs `up` during the move.
3. On the old host: `scripts/cell.sh backup <region> --stop-writers`. From here on the cell takes no
   write.
4. Copy the backup directory to the new host (`scp -r`), and run
   `scripts/cell.sh restore <region> <backup dir>` there. Stop on a count difference.
5. `scripts/cell.sh compose <region> up -d --wait`. Check `/api/health/ready`, the region at
   `/api/v1/config/region`, a sign-in and a search before any traffic reaches the host.
6. Point the DNS of the cell domain to the new host. For the intl cell, point the `VPS_HOST`,
   `VPS_HOST_KEY` and SSH secrets to the new host, and enable the Deploy workflow again.
7. Keep the old host and its volumes until the new host passes a week of service. To roll back before
   the DNS change, start the server on the old host again (`scripts/cell.sh compose <region> start server`).

**Legal limit.** While the host is outside Russia, a `ru` cell runs for tests only, with no real
Russian user (152-FZ Art. 18 p. 5).
