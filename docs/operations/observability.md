# Observability

The server exposes metrics for Prometheus. This page describes the endpoint, the scrape
configuration, the alert recipes and the Grafana dashboard.

## Prometheus metrics

`MetricsModule` (`server/src/modules/core/metrics/metrics.module.ts`) exposes `GET /metrics`. That route is
outside the `/api` prefix.

The route carries no bearer token, because it is `@Public()`. `InternalNetworkGuard`
(`server/src/modules/core/metrics/internal-network.guard.ts`) gates it instead. The server answers only a
request whose `req.ip` value is a loopback, private or unique-local address. Each other source gets a
`403`.

`req.ip` obeys the `trust proxy` setting (`TRUSTED_PROXIES`). Thus a spoofed `X-Forwarded-For` header
from an untrusted peer cannot get past the guard.

These are the counters and the histograms:

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `http_requests_total` | counter | `method`, `route`, `status_code` | Each answer, recorded by `HttpMetricsMiddleware` when its connection closes, with the status that the client got. A refusal of a guard (`401`, `403`, `429`), of a middleware or of the exception filter counts; a path with no route counts as `route="unmatched"`; a client that closed before the answer counts as `499`; a server-sent event stream counts once. Health probes and `/metrics` scrapes are not counted (`isObservabilityPoll`) |
| `http_request_duration_seconds` | histogram | `method`, `route`, `status_code` | The latency of each answer, in seconds. A server-sent event stream records no duration, because the life of a connection is not a latency. The highest bucket is 5 s |
| `http_server_errors_total` | counter | - | Each answer with a status of 500 or above. It has no label, so the series is 0 from startup and `increase()` sees the first server error, which a new route and status series of `http_requests_total` does not show |
| `auth_events_total` | counter | `event`, one of `login_success`, `login_failure`, `token_refresh_success`, `token_refresh_failure`, `token_reuse_detected`, `logout`, `register` | The authentication events. Every refused sign-in records `login_failure`: a wrong password, a locked account, an unverified address and a refused provider sign-in. Every refused refresh records `token_refresh_failure`, except a reuse, which records `token_reuse_detected` |
| `rbac_permission_denied_total` | counter | `action`, `subject`, `level`, one of `guard` or `instance` | The RBAC and ABAC denials. `level=guard` is a rejection from the `@Authorize` decorator. `level=instance` is an `ability.can(action, entity)` rejection after the server loaded the record |
| `sse_connections_active` | gauge | - | The SSE notification streams that are open now on this node; the dashboard shows the sum of the nodes |
| `server_nodes_expected` | gauge | - | `SERVER_NODES`, the nodes that the pool must run. Every node reports the same value, and the alert "Server node lost" compares its max with the count of the nodes that answer |
| `mail_queue_jobs` | gauge | `state`, one of `waiting`, `active`, `delayed`, `failed` | The BullMQ mail queue by job state. `waiting` and `active` are the backlog, `delayed` holds a retry that waits for its backoff, and `failed` holds the last jobs (up to 50, `removeOnFail`) that failed every attempt. There is no `completed` state: the jobs set `removeOnComplete`. The metric stays absent when no queue is configured, that is when `REDIS_URL` is empty and `MailService` sends the mail in the process |
| `mail_jobs_processed_total` | counter | `outcome`, one of `completed`, `retried` or `failed` | The mail jobs that the queue worker processed. BullMQ emits a failure for each failed attempt: an attempt that it retries counts as `retried`, and only a mail that failed its last attempt (not delivered) counts as `failed` |
| `db_pool_connections` | gauge | `pool`, one of `regional`, `settings`; `state`, one of `total`, `idle`, `waiting` | The size of each PostgreSQL connection pool, by state. The metric reads the pg pool of the two `DataSource` objects (the default regional one and `settings`), which divide `DB_POOL_MAX`. It reads the counters after one `setImmediate`, so the query that a query gauge of the same scrape starts has its connection and is not counted as waiting; that query lowers `idle` by one while it runs. A `waiting` value above 0 for a long time means that the pool is exhausted and the requests are in a queue |
| `cache_requests_total` | counter | `cache`, one of `permissions`, `roles`, `resources`, `feature_flags_all`, `entitlements`; and `outcome`, one of `hit` or `miss` | The lookups in each Redis-backed cache, by logical cache and by outcome. The hit ratio of a cache is `hit / (hit + miss)`. A ratio that stays low means that the invalidation is faster than the hits |
| `dependency_up` | gauge | `dependency`, one of `smtp` or `redis` | The health of an external dependency, as `/health/ready` last observed it. `1` is healthy, and `0` is degraded or down. A series appears only after its indicator runs. Thus a deployment with no SMTP configuration never emits `dependency="smtp"`. This is the only machine-readable signal for a degradation that readiness intentionally reports as up. Refer to [Alerting](./alerting.md) |
| `redis_memory_used_ratio` | gauge | `dependency`, always `redis` | `used_memory / maxmemory` of Redis, as `/health/ready` last read it from `INFO memory`. The series is absent until the first probe and while Redis has no `maxmemory`. At `1` Redis refuses writes (`noeviction`); Grafana alerts above `0.8` for 5 minutes |
| `settings_heartbeat_age_seconds` | gauge | - | The age of the heartbeat of the settings primary in the settings database of this pool, read at each scrape. The home pool writes the heartbeat every 10 seconds. The series is absent while the settings cannot be read. Grafana alerts above `60` for 2 minutes |
| `billing_catalog_change_age_seconds` | gauge | - | The age of the last `BILLING_CATALOG_CHANGE` audit row of this pool, read at each scrape. Every 10 seconds one node of the pool records the changes of the plans and products (`CatalogWatchService`). The series is absent until the first change. Grafana alerts below `900` |
| `billing_catalog_watch_age_seconds` | gauge | - | The age of the last run of that watch that ended, read from `billing_catalog_snapshot` at each scrape. Grafana alerts above `60` for 2 minutes |
| `billing_webhook_dead_letter_events` | gauge | - | The billing webhook deliveries of this pool in `dead_letter`, counted from `billing_webhook_events` at each scrape. The reconciliation sweep puts a delivery there after it failed every replay; its provider event had no effect until an admin requeues it. Grafana alerts above `0` |
| `app_errors_captured_total` | counter | `source`, one of `client`, `server_http` or `server_background`; `level`, one of `error` or `warning` | Each error that a source reports to error tracking. Each pair starts at 0 |
| `app_errors_dropped_total` | counter | `reason`, one of `buffer_full`, `flush_failed` or `sampled` | Each captured error that error tracking did not store: the buffer of the node held its limit, or the write of its batch failed. `sampled`: the sampling of a half-full buffer left out a browser report |

| `nodejs_heap_size_limit_bytes` | gauge | - | The V8 heap ceiling (`heap_size_limit`). Node sets it from the container `mem_limit`. A used heap that reaches it stops the process with "JavaScript heap out of memory". Compare `nodejs_heap_size_used_bytes` with this value, not with `nodejs_heap_size_total_bytes`: that is the committed heap, which V8 keeps 80-90 % full by design |
| `cgroup_memory_bytes` | gauge | `kind`, one of `working_set` or `limit` | The memory of the cgroup of the process, read from `/sys/fs/cgroup` at each scrape (cgroup v2, else cgroup v1). `working_set` is the usage (`memory.current`) without the inactive file cache (`inactive_file`), the value that the kernel compares with `limit` (`memory.max`) before an OOM kill. `limit` is absent when the cgroup has no limit, and both are absent outside a container. `process_resident_memory_bytes` can be higher than `working_set`, because it also counts the shared pages of the node binary, which are not charged to the container |

Each counter with a closed label set starts every series at 0 when the app starts, because a series
that appears at 1 has no earlier sample and `increase()` reads 0 for its first event.
`server/test/metric-series-at-startup.e2e-spec.ts` boots the app and fails on a counter with no series,
unless `OPEN_LABEL_COUNTERS` lists it with its reason (today `http_requests_total`, whose first 5xx
`http_server_errors_total` carries).

`@prometheus-io/client` also supplies the default Node.js process metrics. Those cover the heap, the GC, the
event-loop lag and the file descriptors. The event-loop lag statistics (`nodejs_eventloop_lag_p99_seconds`
and the others from `monitorEventLoopDelay`) record the whole interval of a timer, which
`EVENT_LOOP_RESOLUTION_MS` (`runtime.gauges.ts`) sets to 10 ms. An idle process reports about 10 ms,
so the dashboard subtracts 10 ms from each statistic. `server/test/grafana-metric-names.e2e-spec.ts` fails
when a dashboard or alert query names a metric that the server does not register, or reads an
event-loop statistic without that subtraction.

## Scrape configuration

The `monitoring/prometheus.yml` file of the project finds the targets through DNS: each address of
the name `server` (one for each node of the pool) is a target on port 3000, at the `/metrics` path.
Prometheus reads the addresses again every 15 seconds, so a rolling deploy changes the targets
without a restart. A change to the file itself needs a restart of Prometheus: the deploy does it
when `git diff` shows the file changed, because a bind mount of one file keeps the old content. The scrape interval is 15 seconds, inside the Docker Compose network. A
self-hosted Prometheus instance must add an equivalent scrape job with one target for each node.

## Permission-denied alert recipes

`rbac_permission_denied_total` is the best single signal for unexpected RBAC behavior. It shows a
misconfigured role, a brute-force probe of the administrator routes, a front-end defect that calls an
endpoint that the user cannot use, and a regression that adds a new check before a person updates the
seed data.

Put the rules below in a Prometheus rules file, for example `monitoring/rbac-rules.yml`. Load that
file with `rule_files:` in `prometheus.yml`. Each threshold is a starting point. Tune it against your
own baseline traffic before you page a person on it.

```yaml
groups:
  - name: rbac
    rules:
      # 1. Burst: more than 10 denials/min averaged over a 5-min window.
      # Usually points at a deploy that broke a role, or a runaway script.
      - alert: RbacDenialBurst
        expr: sum(rate(rbac_permission_denied_total[5m])) * 60 > 10
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "RBAC denials averaging above 10/min over 5 min"
          description: |
            Per-subject breakdown:
              sum by (subject, action) (rate(rbac_permission_denied_total[5m]))

      # 2. Concentrated abuse: one subject takes more than 70 % of denials.
      # Typical when a single role / UI screen is denied repeatedly.
      - alert: RbacDenialHotSubject
        expr: |
          (
            max(sum by (subject) (rate(rbac_permission_denied_total[10m])))
            /
            sum(rate(rbac_permission_denied_total[10m]))
          ) > 0.7
          and
          sum(rate(rbac_permission_denied_total[10m])) > 0.05
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "Single subject accounts for more than 70 % of RBAC denials"

      # 3. Instance-level denial spike - usually an ownership-check bug or
      # a tampered client cache. Guards block typed access; instance checks
      # block "you do not own this row", so a sudden rise often means the UI
      # is showing rows that must not be visible.
      - alert: RbacInstanceDenialSpike
        expr: >-
          sum(rate(rbac_permission_denied_total{level="instance"}[5m]))
          * 60 > 5
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Instance-level RBAC denials above 5/min over 5 min"

      # 4. Sustained background noise - under steady load these counters
      # must sit near zero for an authenticated user. A long-running
      # trickle is usually a broken UI that hides nothing client-side.
      - alert: RbacDenialChronic
        expr: sum(rate(rbac_permission_denied_total[30m])) * 60 > 2
        for: 30m
        labels:
          severity: info
        annotations:
          summary: >-
            RBAC denials above 2/min for 30 min (likely a UI bug, not abuse)
```

For a deployment with low traffic, replace `rate(...)` with
`increase(rbac_permission_denied_total[1h]) > N`. Thus the noise of a ratio against a small base does
not hide the alert.

## Grafana dashboard

A starter dashboard is at
[`monitoring/grafana/dashboards/rbac.json`](https://github.com/tauinbox/client-server-starter-app/blob/master/monitoring/grafana/dashboards/rbac.json). It shows the
breakdown of the permission denials. Grafana does not load it automatically, because it is not in
`provisioning/`.

To import it, open **Grafana**, then **Dashboards**, then **New**, then **Import**. Select the
Prometheus datasource of the Docker stack, which has the UID `prometheus`.

The panels are:

- Denials each minute, overall, over a 5-minute window. It is a single stat.
- Denials each second by level, that is `guard` against `instance`. It is a time series.
- Denials each minute by level. It is a bar gauge.
- The top pairs of subject and action over 5 minutes. It is a bar gauge.
- The distribution of the denials by subject over 1 hour. It is a pie chart.
- The cumulative denials by pair of subject and action over 24 hours. It is a table.

The provisioned **App Metrics** dashboard is at
`monitoring/grafana/provisioning/dashboards/nexus.json`. It covers the other metrics, that is the
HTTP traffic, the authentication events, the p95 latencies, the SSE streams and the Node.js runtime.

It also has an RBAC and Reliability section. That section shows the permission denials by level and
by action and subject, the process memory (the container working set against its limit, the RSS and
the used heap), the token-reuse-detected alarm, the uptime, and the active handles and requests.

It has a Mail Queue section, with the BullMQ depth by state and the counts of the failed and
completed jobs over 1 hour. It has a Database section, with the connection-pool size by state and an
alarm for the waiting connections.

It has an Error Tracking section, with the errors that error tracking captured in 15 minutes by
source and level. The section also shows the count of errors of level `error` over 1 hour.

Use the dedicated RBAC dashboard (`monitoring/grafana/dashboards/rbac.json`) beside it for a deeper security
investigation.
