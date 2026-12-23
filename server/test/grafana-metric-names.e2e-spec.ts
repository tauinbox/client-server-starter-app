import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { Histogram, Summary, register } from '@prometheus-io/client';
import { parse } from 'yaml';
import { CoreModule } from '../src/modules/core/core.module';
import { EVENT_LOOP_RESOLUTION_MS } from '../src/modules/core/metrics/runtime.gauges';

const MONITORING = path.join(__dirname, '..', '..', 'monitoring', 'grafana');

// Series that Prometheus makes itself, not the server.
const PROMETHEUS_SERIES = new Set(['up']);

const PROMQL_KEYWORDS = new Set([
  'and',
  'or',
  'unless',
  'bool',
  'offset',
  'by',
  'without',
  'on',
  'ignoring',
  'group_left',
  'group_right'
]);

interface DashboardPanel {
  id: number;
  title?: string;
  targets?: { expr?: string }[];
}

interface AlertRule {
  uid: string;
  data: { datasourceUid: string; model: { expr?: string } }[];
}

const DASHBOARDS = [
  path.join('provisioning', 'dashboards', 'nexus.json'),
  path.join('dashboards', 'rbac.json')
];

function dashboardPanels(file: string): DashboardPanel[] {
  const { panels } = JSON.parse(
    readFileSync(path.join(MONITORING, file), 'utf8')
  ) as { panels: DashboardPanel[] };

  return panels;
}

function dashboardExprs(): { source: string; expr: string }[] {
  return DASHBOARDS.flatMap((file) => {
    const panels = dashboardPanels(file);

    return panels.flatMap(({ title, targets }) =>
      (targets ?? []).flatMap(({ expr }) =>
        expr ? [{ source: `panel "${title}" of ${file}`, expr }] : []
      )
    );
  });
}

function alertExprs(): { source: string; expr: string }[] {
  const rules = parse(
    readFileSync(
      path.join(MONITORING, 'provisioning', 'alerting', 'alert-rules.yml'),
      'utf8'
    )
  ) as { groups: { rules: AlertRule[] }[] };

  return rules.groups.flatMap((group) =>
    group.rules.flatMap(({ uid, data }) =>
      data.flatMap(({ datasourceUid, model: { expr } }) =>
        datasourceUid === 'prometheus' && expr
          ? [{ source: `alert ${uid}`, expr }]
          : []
      )
    )
  );
}

/** The metric names of a PromQL expression: no function, keyword or label. */
function metricNames(expr: string): string[] {
  const bare = expr
    .replaceAll(/"(?:[^"\\]|\\.)*"/g, '""')
    .replaceAll(/\{[^}]*\}/g, '')
    .replaceAll(/\[[^\]]*\]/g, '')
    .replaceAll(
      /\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g,
      ''
    );

  return [...bare.matchAll(/(?<![\w.])([A-Za-z_:][\w:]*)(?![\w:]|\s*\()/g)]
    .map(([, name]) => name)
    .filter((name) => !PROMQL_KEYWORDS.has(name));
}

function serverSeriesNames(): Set<string> {
  return new Set(
    register.getMetricsAsArray().flatMap((metric) => {
      if (metric instanceof Histogram) {
        return ['_bucket', '_sum', '_count'].map((s) => metric.name + s);
      }

      if (metric instanceof Summary) {
        return [metric.name, `${metric.name}_sum`, `${metric.name}_count`];
      }

      return [metric.name];
    })
  );
}

describe('Grafana queries name only metrics that the server exports', () => {
  let app: NestExpressApplication;
  const exprs = [...dashboardExprs(), ...alertExprs()];

  beforeAll(async () => {
    jest.spyOn(DataSource.prototype, 'initialize').mockImplementation(function (
      this: DataSource
    ) {
      return Promise.resolve(this);
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  it('reads the queries of each dashboard and of the alert rules', () => {
    for (const file of DASHBOARDS) {
      expect(
        exprs.filter(({ source }) => source.endsWith(` of ${file}`))
      ).not.toEqual([]);
    }

    expect(
      exprs.filter(({ source }) => source.startsWith('alert'))
    ).not.toEqual([]);
  });

  // Grafana renumbers a repeated id when it loads the dashboard, so a
  // viewPanel link or a panel link opens another panel.
  it('gives each panel of a dashboard its own id', () => {
    const repeated = DASHBOARDS.flatMap((file) => {
      const ids = dashboardPanels(file).map(({ id }) => id);

      return ids
        .filter((id, index) => ids.indexOf(id) !== index)
        .map((id) => `${file}: ${id}`);
    });

    expect(repeated).toEqual([]);
  });

  it('names no metric that the server does not register', () => {
    const known = serverSeriesNames();

    const unknown = exprs.flatMap(({ source, expr }) =>
      metricNames(expr)
        .filter((name) => !known.has(name) && !PROMETHEUS_SERIES.has(name))
        .map((name) => `${source}: ${name}`)
    );

    expect(unknown).toEqual([]);
  });

  it('subtracts the timer interval from each event loop delay statistic', () => {
    const offset = EVENT_LOOP_RESOLUTION_MS / 1000;

    const raw = exprs.flatMap(({ source, expr }) =>
      [...expr.matchAll(/nodejs_eventloop_lag_(?:min|max|mean|p\d+)_seconds/g)]
        .filter(([name]) => !expr.includes(`clamp_min(${name} - ${offset}, 0)`))
        .map(([name]) => `${source}: ${name}`)
    );

    expect(raw).toEqual([]);
  });

  it('compares the heap with its V8 ceiling, not with the committed heap', () => {
    const ratios = exprs
      .filter(({ expr }) => /\/\s*nodejs_heap_size_total_bytes/.test(expr))
      .map(({ source }) => source);

    expect(ratios).toEqual([]);
  });
});
