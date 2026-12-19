# Alerting

`/health/ready` intentionally stays `ok` when a non-fatal dependency degrades. An example is a
failed SMTP verify. Thus neither the container healthcheck nor the deploy gate sees the condition.

The `dependency_up` gauge is the signal that does see it. Each readiness indicator writes its result
onto the gauge: `1` is healthy, and `0` is degraded or down. There is one series for each dependency.

The first two Grafana-managed rules below watch the gauge. All rules come from files, thus the UI
shows them as read-only with `provenance: file`:

| Rule | Expression | `for` | No-data behaviour |
|---|---|---|---|
| Dependency degraded | `min by (dependency) (min_over_time(dependency_up[15m])) < 1` | 10m | `KeepLast`. One alert for each dependency when any node sees it down. A missing series is a scrape gap, and the rule below owns a dead server |
| Server unreachable | `max(up{job="nestjs-server"}) < 1` | 5m | `Alerting`. Each node is a target; no target at all means no node runs |
| Server node lost | `max(server_nodes_expected) - count(up{job="nestjs-server"} == 1) > 0` | 5m | `OK`. Fewer nodes answer than `SERVER_NODES`; with no node, `Server unreachable` fires |
| Redis memory near its cap | `max(redis_memory_used_ratio) > 0.8` | 5m | `OK`. The series exists only when Redis has a `maxmemory` |
| Settings out of date | `max(settings_heartbeat_age_seconds) > 60` | 2m | `KeepLast`. A copy of the settings replica and a restart have no series |
| Billing catalog changed | `min(billing_catalog_change_age_seconds) < 900` | 0m | `KeepLast`. The series is absent until the first change |
| Billing catalog watch stopped | `max(billing_catalog_watch_age_seconds) > 60` | 2m | `KeepLast`. A restart has no series |
| Audit rows lost | `sum by (action) (increase(audit_write_failures_total[15m])) > 0` | 0m | `OK`. The series exist from startup, so no data means a dead server |
| Heap near its ceiling | `max(nodejs_heap_size_used_bytes / nodejs_heap_size_limit_bytes) > 0.85` | 10m | `OK`. The series exist from startup. At the ceiling V8 stops the process |
| Container memory near its limit | `max(cgroup_memory_bytes{kind="working_set"} / ignoring(kind) cgroup_memory_bytes{kind="limit"}) > 0.85` | 2m | `OK`. The series are absent outside a container. At the limit the kernel kills the container |
| Event loop blocked | `max(clamp_min(nodejs_eventloop_lag_p99_seconds - 0.01, 0)) > 0.1` | 5m | `OK`. The query subtracts the 10 ms timer interval of the delay histogram |
| Server errors | `sum(increase(http_server_errors_total[15m])) > 0` | 0m | `OK`. The counter has no label and starts at 0, so the first 5xx answer fires it; health probes are not counted |
| Background errors | `sum(increase(app_errors_captured_total{level="error", source="server_background"}[15m])) > 0` | 0m | `OK`. Each series starts at 0, so the first background error fires it. The rule above holds the 5xx answers. A caller with no session can send a browser report, so the `client` source is on the dashboard only |
| Billing webhook in dead letter | `max(billing_webhook_dead_letter_events) > 0` | 0m | `KeepLast`. The gauge counts the rows at each scrape; no series means the database cannot be read |
| Server restarting in a loop | `max(changes(process_start_time_seconds{job="nestjs-server"}[15m])) > 3` | 0m | `OK`. A deploy starts the process 1 or 2 times |
| DB pool exhausted | `sum by (pool) (db_pool_connections{state="waiting"}) > 0` | 5m | `OK`. The series exist when a pool is initialized |

The pools set no `connectionTimeoutMillis`, so a request that finds every connection of a pool in use
waits in the queue of the pool with no limit and no error. The last rule fires for each `pool`
(`regional`, `settings`) whose queue is not empty for 5 minutes. Look in `pg_stat_activity` for a
long query or a transaction that stays `idle in transaction`; when the load is real, raise
`DB_POOL_MAX` within `max_connections` of Postgres. The boot steps refuse to start a node when
`(SERVER_NODES + 1) * DB_POOL_MAX + 5` is above the connections that a database server allows to a
role that is not a superuser; the `+ 1` is the extra node of a rolling deploy, and the 5 are the
boot steps of one node and an administrator session.

Each rule has tests. `monitoring/alert-rules.test.yml` holds, for each rule, a case where it fires and
a case where it stays quiet. `npm run check:alert-rules` (from `server/`, CI job `Repo – Checks`)
turns each rule into a Prometheus rule and runs the cases with promtool, in the `prom/prometheus`
image of `docker-compose.yml`. It fails on a rule with no firing case or no quiet case, on a failed
case, and on a rule whose cases still pass when its comparison is reversed. A new rule gets its two
cases in the same change. The check does not cover `noDataState`, which is a Grafana setting.

**The watch of the monitoring.** Every rule runs in Grafana, so a Grafana that hangs, a Prometheus
that stops or a lost host sends no alert, and Docker does not restart a container that hangs. The
deploy checks the monitoring only at a deploy (`pool.sh health`). Between deploys,
`.github/workflows/monitoring-watch.yml` (cron every 15 min) logs in to the host and runs
`scripts/monitoring-check.sh` for each cell of the host. The check fails when Grafana does not answer
`/api/health`, when Prometheus does not answer `/-/healthy`, or when an alert rule has no evaluation
in the last 5 min (Grafana answers `/api/health` with a hung evaluator), and when Grafana lists
fewer rules than the provisioning. It retries for 3 min, so a deploy that restarts Grafana does not
fail it. A red run is the notice: GitHub mails it, with no dependency on Grafana or on the webhook.
The watch has no way to send a message when all is well.

The login uses its own key, which can run the check only. Set it up once for each watched host:

```bash
ssh-keygen -t ed25519 -N '' -C monitoring-watch -f monitoring-watch
# On the host, as deploy, append one line to ~/.ssh/authorized_keys:
#   restrict,command="bash /home/deploy/nexus/scripts/monitoring-check.sh"
#   <content of monitoring-watch.pub>
# (one line: a space separates the two parts)
gh secret set MONITORING_SSH_KEY < monitoring-watch
rm monitoring-watch monitoring-watch.pub
```

The job reads `VPS_HOST`, `VPS_USER` and `VPS_HOST_KEY` as the deploy does, so it watches the host
of the repository secrets. A pool on another host is not watched until the workflow gets a job for
it. GitHub runs a schedule late at high load and can drop a run; the daily `security-watch.yml`
starts 8 to 10 hours after its cron time on this repository (measured 2026-11-18 to 2026-12-06).
The scheduled runs of the watch came 9.5 to 12.2 hours apart (measured 2026-12-07 to 2026-12-09).
GitHub also disables a schedule with no signal (60 days with no activity in a public repository).
So the job "Monitoring watcher schedule" of `deploy.yml` fails the deploy run when the workflow is
not active or its last scheduled run is older than 26 hours; the deploy jobs do not wait for it.
Enable the workflow again in the Actions tab.

Each pool compares the plans and products of its settings with the last ones that it saw, every
10 seconds, and records each change in `audit_logs` of its own database
(`BILLING_CATALOG_CHANGE`, with the values before and after). The alert is expected after a seed that
adds a plan or a product, after SQL that sets price ids, and after a restore of the settings. With
none of them, treat the settings database as breached.

The home pool writes a heartbeat into the settings every 10 seconds, and each pool reports its age.
An old heartbeat in the home pool means that its nodes do not write it. In another pool it means that
the replica of the settings does not follow the primary, so a revoked grant can still be live there.
After a restore of the primary, or when the primary dropped the slot of the replica, the replica
needs one more step. The step is "After a restore of the settings primary" in
[Server container and boot steps](./server-boot.md).

A full Redis still answers PING, so `dependency_up` stays `1`. Production Redis runs with
`--maxmemory 72mb --maxmemory-policy noeviction`, and at the cap it refuses every write: step-up,
MFA and OAuth sign-ins refuse, the rate limits count in each instance only and no mail is queued. The readiness probe reads
`INFO memory` and exports `redis_memory_used_ratio` for the third rule.

The window of 10 minutes is intentional. `SmtpHealthIndicator` keeps its verify result for 5 minutes.
Thus a sample can be one TTL old, and a shorter window alerts on a dependency that already recovered.
The worst-case detection latency is therefore approximately 15 minutes. Before this rule existed, a
dead SMTP server stayed unknown for five and a half weeks.

**The rule reads the minimum of the window, and not the sample, because one healthy sample is not a
recovery.** A mail provider that rejects almost all logins can accept one, and the 5-minute verify
cache then holds that success as a 5-minute plateau of `1`. On the raw gauge the plateau cleared the
condition, Grafana delivered `RESOLVED`, and the next failed check delivered `FIRING` again 11 minutes
later. A `min_over_time` window of 15 minutes ignores one plateau, because the window is longer than
the cache. The cost is the recovery message: a dependency that is healthy again must supply 15 minutes
of healthy samples before the alert clears.

**`KeepLast` for missing data, and not `OK`, because a scrape gap is not a recovery either.** A restart
removes the series until the first readiness probe, and Prometheus marks the series stale after a
failed scrape. With `OK` each gap delivered a `RESOLVED` message, and the alert fired again 10 minutes
later. `Server unreachable` still owns a dead server, and it keeps `for: 5m`.

The delivery goes to one webhook contact point, `ops-webhook`. It reads `$ALERT_WEBHOOK_URL`.

The root notification policy also comes from a file, and it is not optional. Without it, Grafana
continues to route to its built-in email contact point. Grafana would then try to deliver the message
"mail is down" by mail.

**To set up the receiver:** make a webhook endpoint that accepts a `POST` with a JSON body. An n8n
*Webhook* node with the method `POST` and "Respond immediately" is sufficient. Then store its URL as
the `ALERT_WEBHOOK_URL` secret of the pool. Use its public address (for n8n behind the host Caddy:
`https://<domain>/n8n/webhook/<id>`): Grafana is on no network of another project, so a container
name such as `http://n8n:5678` resolves nowhere, and `scripts/sync-prod-env.sh` stops the deploy
for a host with no dot.

The deploy stops while that secret is empty. Grafana refuses to start with an empty
webhook URL, and it would stop the monitoring stack.

**A pool with no receiver:** set the variable `ALERT_DELIVERY` of the environment of the pool to
`none` (unset or `webhook` is the default above). The deploy then removes `ALERT_WEBHOOK_URL` from
the root `.env` of the pool, and Grafana keeps the placeholder receiver of `docker-compose.yml`,
a closed port of its own loopback address. Grafana starts, evaluates the rules and shows them in its
UI, but no alert leaves the host, and each deploy prints a warning. Any other value stops the deploy.
`scripts/check-grafana-boot.sh` (CI, `Repo – Checks`) starts Grafana of `docker-compose.yml` with
the provisioning of the repository in each mode and checks its health and its receiver.

The payload has the Alertmanager shape. It holds `status`,
`alerts[].labels.{alertname,dependency,severity}` and
`alerts[].annotations.{summary,description}`. Do the routing on `severity` (`warning` or `critical`)
or on `dependency` in the receiver, and not in Grafana.
