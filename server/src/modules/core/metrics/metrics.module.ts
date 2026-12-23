import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PrometheusModule,
  makeCounterProvider,
  makeHistogramProvider,
  getToken
} from '@willsoto/nestjs-prometheus';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { Gauge, register } from '@prometheus-io/client';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import { MetricsService } from './metrics.service';
import { MetricsController } from './metrics.controller';
import {
  BILLING_CATALOG_CHANGE_METRIC_NAME,
  BILLING_CATALOG_WATCH_METRIC_NAME,
  BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME,
  createBillingCatalogChangeGauge,
  createBillingCatalogWatchGauge,
  createBillingWebhookDeadLetterGauge
} from './billing-catalog.gauges';
import { DB_POOL_METRIC_NAME, createDbPoolGauge } from './db-pool.gauge';
import {
  DEPENDENCY_HEALTH_REF,
  DEPENDENCY_UP_METRIC_NAME,
  DependencyHealthRef,
  createDependencyHealthRef,
  createDependencyUpGauge
} from './dependency-up.gauge';
import {
  REDIS_MEMORY_METRIC_NAME,
  REDIS_MEMORY_REF,
  RedisMemoryRef,
  createRedisMemoryGauge,
  createRedisMemoryRef
} from './redis-memory.gauge';
import {
  SETTINGS_HEARTBEAT_METRIC_NAME,
  createSettingsHeartbeatGauge
} from './settings-heartbeat.gauge';
import {
  CGROUP_MEMORY_METRIC_NAME,
  EVENT_LOOP_RESOLUTION_MS,
  HEAP_LIMIT_METRIC_NAME,
  createCgroupMemoryGauge,
  createHeapLimitGauge
} from './runtime.gauges';
import {
  SERVER_NODES_METRIC_NAME,
  createServerNodesGauge
} from './server-nodes.gauge';

export interface SseConnectionsRef {
  getCount: () => number;
}

export const SSE_CONNECTIONS_REF = Symbol('SSE_CONNECTIONS_REF');

export interface MailQueueRef {
  // Returns BullMQ job counts by state, or null when no queue is configured
  // (REDIS_URL unset → MailService sends in-process, MailProcessor not registered).
  getJobCounts: () => Promise<Record<string, number>> | null;
}

export const MAIL_QUEUE_REF = Symbol('MAIL_QUEUE_REF');

@Global()
@Module({
  imports: [
    PrometheusModule.register({
      path: '/metrics',
      controller: MetricsController,
      defaultMetrics: {
        enabled: true,
        config: { eventLoopMonitoringPrecision: EVENT_LOOP_RESOLUTION_MS }
      }
    })
  ],
  providers: [
    MetricsService,
    makeCounterProvider({
      name: 'http_requests_total',
      help: 'Total number of HTTP requests',
      labelNames: ['method', 'route', 'status_code']
    }),
    // No label, so the series is 0 from startup and increase() sees the first
    // server error, which a new route and status series of
    // http_requests_total does not show.
    makeCounterProvider({
      name: 'http_server_errors_total',
      help: 'HTTP answers with a status of 500 or above'
    }),
    makeHistogramProvider({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]
    }),
    makeCounterProvider({
      name: 'auth_events_total',
      help: 'Total number of authentication events',
      labelNames: ['event']
    }),
    makeCounterProvider({
      name: 'rbac_permission_denied_total',
      help: 'Total number of RBAC/ABAC permission denials',
      labelNames: ['action', 'subject', 'level']
    }),
    makeCounterProvider({
      name: 'mail_jobs_processed_total',
      help: 'Total number of mail jobs processed by the queue worker',
      labelNames: ['outcome']
    }),
    makeCounterProvider({
      name: 'cache_requests_total',
      help: 'Total cache lookups by logical cache and hit/miss outcome',
      labelNames: ['cache', 'outcome']
    }),
    // The `provider` label is the closed set of registered billing providers;
    // the customer is deliberately left out - it would be unbounded.
    makeCounterProvider({
      name: 'billing_off_session_charges_unmatched_total',
      help: 'Off-session charges a provider confirmed against no pending invoice',
      labelNames: ['provider']
    }),
    // The `outcome` label is the closed BreachLookupOutcome union; the password
    // itself never reaches a label, only the verdict.
    makeCounterProvider({
      name: 'password_breach_lookups_total',
      help: 'Breached-password blocklist lookups by verdict, including the fail-open branch',
      labelNames: ['outcome']
    }),
    // The `action` label is the closed AuditAction enum.
    makeCounterProvider({
      name: 'audit_write_failures_total',
      help: 'Audit rows that a fire-and-forget write lost',
      labelNames: ['action']
    }),
    // `source` and `level` are the closed lists of error tracking.
    makeCounterProvider({
      name: 'app_errors_captured_total',
      help: 'Errors that error tracking captured',
      labelNames: ['source', 'level']
    }),
    makeCounterProvider({
      name: 'app_errors_dropped_total',
      help: 'Captured errors that error tracking did not store',
      labelNames: ['reason']
    }),
    {
      provide: SSE_CONNECTIONS_REF,
      useFactory: (): SseConnectionsRef => ({ getCount: () => 0 })
    },
    {
      provide: MAIL_QUEUE_REF,
      useFactory: (): MailQueueRef => ({ getJobCounts: () => null })
    },
    {
      provide: getToken('mail_queue_jobs'),
      useFactory: (ref: MailQueueRef): Gauge<string> => {
        const existing = register.getSingleMetric('mail_queue_jobs');

        if (existing) {
          return existing as Gauge<string>;
        }

        return new Gauge<string>({
          name: 'mail_queue_jobs',
          help: 'Number of mail-queue jobs by state',
          labelNames: ['state'],
          async collect() {
            try {
              const counts = await ref.getJobCounts();

              if (!counts) {
                return;
              }

              for (const [state, value] of Object.entries(counts)) {
                this.set({ state }, value);
              }
            } catch {
              // Scraping must never fail because Redis is briefly unreachable;
              // leave the previous sample in place and try again next scrape.
            }
          }
        });
      },
      inject: [MAIL_QUEUE_REF]
    },
    {
      provide: getToken('sse_connections_active'),
      useFactory: (ref: SseConnectionsRef): Gauge<string> => {
        // Re-use the existing metric if already registered (e.g. multiple module
        // initializations in the same process during E2E tests or hot-reload).
        const existing = register.getSingleMetric('sse_connections_active');

        if (existing) {
          return existing as Gauge<string>;
        }

        return new Gauge<string>({
          name: 'sse_connections_active',
          help: 'Number of currently active SSE connections',
          collect() {
            this.set(ref.getCount());
          }
        });
      },
      inject: [SSE_CONNECTIONS_REF]
    },
    {
      provide: getToken(DB_POOL_METRIC_NAME),
      useFactory: (regional: DataSource, settings: DataSource): Gauge<string> =>
        createDbPoolGauge({ regional, settings }),
      inject: [getDataSourceToken(), getDataSourceToken(SETTINGS_DATA_SOURCE)]
    },
    {
      provide: getToken(SETTINGS_HEARTBEAT_METRIC_NAME),
      useFactory: (settings: DataSource): Gauge<string> =>
        createSettingsHeartbeatGauge(settings),
      inject: [getDataSourceToken(SETTINGS_DATA_SOURCE)]
    },
    {
      provide: getToken(BILLING_CATALOG_CHANGE_METRIC_NAME),
      useFactory: (regional: DataSource): Gauge<string> =>
        createBillingCatalogChangeGauge(regional),
      inject: [getDataSourceToken()]
    },
    {
      provide: getToken(BILLING_CATALOG_WATCH_METRIC_NAME),
      useFactory: (regional: DataSource): Gauge<string> =>
        createBillingCatalogWatchGauge(regional),
      inject: [getDataSourceToken()]
    },
    {
      provide: getToken(BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME),
      useFactory: (regional: DataSource): Gauge<string> =>
        createBillingWebhookDeadLetterGauge(regional),
      inject: [getDataSourceToken()]
    },
    {
      provide: DEPENDENCY_HEALTH_REF,
      useFactory: createDependencyHealthRef
    },
    {
      provide: getToken(DEPENDENCY_UP_METRIC_NAME),
      useFactory: (ref: DependencyHealthRef): Gauge<string> =>
        createDependencyUpGauge(ref),
      inject: [DEPENDENCY_HEALTH_REF]
    },
    {
      provide: getToken(HEAP_LIMIT_METRIC_NAME),
      useFactory: (): Gauge<string> => createHeapLimitGauge()
    },
    {
      provide: getToken(SERVER_NODES_METRIC_NAME),
      useFactory: (config: ConfigService): Gauge<string> =>
        createServerNodesGauge(config.getOrThrow<number>('SERVER_NODES')),
      inject: [ConfigService]
    },
    {
      provide: getToken(CGROUP_MEMORY_METRIC_NAME),
      useFactory: (): Gauge<string> => createCgroupMemoryGauge()
    },
    {
      provide: REDIS_MEMORY_REF,
      useFactory: createRedisMemoryRef
    },
    {
      provide: getToken(REDIS_MEMORY_METRIC_NAME),
      useFactory: (ref: RedisMemoryRef): Gauge<string> =>
        createRedisMemoryGauge(ref),
      inject: [REDIS_MEMORY_REF]
    }
  ],
  exports: [
    MetricsService,
    SSE_CONNECTIONS_REF,
    MAIL_QUEUE_REF,
    DEPENDENCY_HEALTH_REF,
    REDIS_MEMORY_REF
  ]
})
export class MetricsModule {}
