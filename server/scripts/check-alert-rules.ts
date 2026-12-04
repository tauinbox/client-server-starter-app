/**
 * Tests each Grafana-managed alert rule with promtool. The script turns each
 * rule of monitoring/grafana/provisioning/alerting/alert-rules.yml (a
 * Prometheus query, a threshold, a pending period) into a Prometheus alerting
 * rule, and runs the cases of monitoring/alert-rules.test.yml against it.
 *
 * It fails when:
 * - a rule has a shape that it cannot convert (a reduce or a math step);
 * - a rule has no case where it fires, or no case where it stays quiet;
 * - a case names a rule that does not exist;
 * - promtool reports a failed case;
 * - the cases of a rule still pass when the comparison of the rule is
 *   reversed, that is, they do not tell firing from quiet.
 *
 * promtool runs in the image of the Prometheus service of docker-compose.yml,
 * so the query engine is the one of production. Not covered: noDataState and
 * execErrState, which are Grafana settings with no promtool equivalent.
 *
 * Usage (from server/): npm run check:alert-rules
 *        npm run check:alert-rules -- --self-test
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';

const ROOT = path.join(__dirname, '..', '..');
const RULES_FILE = path.join(
  ROOT,
  'monitoring',
  'grafana',
  'provisioning',
  'alerting',
  'alert-rules.yml'
);
const TESTS_FILE = path.join(ROOT, 'monitoring', 'alert-rules.test.yml');
const COMPOSE_FILE = path.join(ROOT, 'docker-compose.yml');

const OPERATORS = { gt: '>', lt: '<' } as const;
const REVERSED = { gt: '<=', lt: '>=' } as const;

type Evaluator = keyof typeof OPERATORS;

interface GrafanaQuery {
  refId: string;
  datasourceUid: string;
  model: {
    expr?: string;
    type?: string;
    expression?: string;
    conditions?: { evaluator: { type: string; params: number[] } }[];
  };
}

interface GrafanaRule {
  uid: string;
  condition: string;
  for: string;
  data: GrafanaQuery[];
}

export interface ConvertedRule {
  alert: string;
  expr: string;
  reversedExpr: string;
  for: string;
}

interface AlertCase {
  alertname: string;
  exp_alerts?: unknown[];
}

interface TestGroup {
  name?: string;
  alert_rule_test?: AlertCase[];
}

/** Turns one Grafana rule into a Prometheus rule, or throws on a shape it does not know. */
export function convertRule(rule: GrafanaRule): ConvertedRule {
  const condition = rule.data.find(({ refId }) => refId === rule.condition);
  const evaluator = condition?.model.conditions?.[0]?.evaluator;

  if (
    condition?.datasourceUid !== '__expr__' ||
    condition.model.type !== 'threshold' ||
    rule.data.length !== 2 ||
    condition.model.conditions?.length !== 1 ||
    !evaluator ||
    !(evaluator.type in OPERATORS) ||
    evaluator.params.length !== 1
  ) {
    throw new Error(
      `${rule.uid}: only one Prometheus query and one threshold with gt or lt can be tested`
    );
  }

  const query = rule.data.find(
    ({ refId }) => refId === condition.model.expression
  );

  if (query?.datasourceUid !== 'prometheus' || !query.model.expr) {
    throw new Error(
      `${rule.uid}: the threshold does not read a Prometheus query`
    );
  }

  const type = evaluator.type as Evaluator;
  const [threshold] = evaluator.params;

  return {
    alert: rule.uid,
    expr: `(${query.model.expr}) ${OPERATORS[type]} ${threshold}`,
    reversedExpr: `(${query.model.expr}) ${REVERSED[type]} ${threshold}`,
    for: rule.for
  };
}

/** Lists each rule with no firing case or no quiet case, and each case of an unknown rule. */
export function coverageProblems(
  uids: readonly string[],
  groups: readonly TestGroup[]
): string[] {
  const cases = groups.flatMap(({ alert_rule_test }) => alert_rule_test ?? []);
  const known = new Set(uids);

  return [
    ...uids.flatMap((uid) => {
      const own = cases.filter(({ alertname }) => alertname === uid);
      const problems: string[] = [];

      if (!own.some(({ exp_alerts }) => (exp_alerts ?? []).length > 0)) {
        problems.push(`${uid}: no case where it fires`);
      }

      if (!own.some(({ exp_alerts }) => (exp_alerts ?? []).length === 0)) {
        problems.push(`${uid}: no case where it stays quiet`);
      }

      return problems;
    }),
    ...cases
      .filter(({ alertname }) => !known.has(alertname))
      .map(({ alertname }) => `a case names the unknown rule ${alertname}`)
  ];
}

/** The rules whose cases failed in a promtool output. */
export function failedRules(output: string): Set<string> {
  return new Set(
    [...output.matchAll(/alertname: ([\w-]+),/g)].map(([, name]) => name)
  );
}

function prometheusImage(): string {
  const image = /image:\s*(prom\/prometheus:\S+)/.exec(
    readFileSync(COMPOSE_FILE, 'utf8')
  )?.[1];

  if (!image)
    throw new Error('docker-compose.yml names no prom/prometheus image');

  return image;
}

function runPromtool(
  rules: ConvertedRule[],
  { reversed }: { reversed: boolean }
): { ok: boolean; output: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'alert-rules-'));

  // mkdtemp creates the folder 0700, and the image runs promtool as nobody,
  // which then cannot read it on a Linux host.
  chmodSync(dir, 0o755);

  try {
    writeFileSync(
      path.join(dir, 'rules.yml'),
      stringify({
        groups: [
          {
            name: 'grafana',
            interval: '1m',
            rules: rules.map((rule) => ({
              alert: rule.alert,
              expr: reversed ? rule.reversedExpr : rule.expr,
              for: rule.for
            }))
          }
        ]
      })
    );

    const tests = parse(readFileSync(TESTS_FILE, 'utf8')) as Record<
      string,
      unknown
    >;

    writeFileSync(
      path.join(dir, 'tests.yml'),
      stringify({ ...tests, rule_files: ['rules.yml'] })
    );

    const result = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '-v',
        `${dir}:/w`,
        '-w',
        '/w',
        '--entrypoint',
        'promtool',
        prometheusImage(),
        'test',
        'rules',
        'tests.yml'
      ],
      { encoding: 'utf8' }
    );

    if (result.error) throw result.error;

    return {
      ok: result.status === 0,
      output: `${result.stdout}${result.stderr}`
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(): void {
  const grafana = parse(readFileSync(RULES_FILE, 'utf8')) as {
    groups: { rules: GrafanaRule[] }[];
  };
  const rules = grafana.groups.flatMap((group) => group.rules.map(convertRule));
  const tests = parse(readFileSync(TESTS_FILE, 'utf8')) as {
    tests: TestGroup[];
  };
  const problems = coverageProblems(
    rules.map(({ alert }) => alert),
    tests.tests
  );

  const run = runPromtool(rules, { reversed: false });

  if (!run.ok) {
    problems.push(`promtool failed:\n${run.output}`);
  } else {
    const mutated = runPromtool(rules, { reversed: true });
    const caught = failedRules(mutated.output);

    for (const { alert } of rules) {
      if (!caught.has(alert)) {
        problems.push(
          `${alert}: its cases still pass with the comparison reversed`
        );
      }
    }
  }

  if (problems.length > 0) {
    console.error(`check-alert-rules: ${problems.length} problem(s)`);

    for (const problem of problems) console.error(`  - ${problem}`);

    console.error(
      'Fix: add or correct the cases in monitoring/alert-rules.test.yml.'
    );
    process.exit(1);
  }

  console.log(
    `check-alert-rules: OK - ${rules.length} rules, each fires and stays quiet in its cases, and each reversed rule fails them (${prometheusImage()}).`
  );
}

function selfTest(): void {
  const rule = (evaluator: Evaluator, data?: GrafanaQuery[]): GrafanaRule => ({
    uid: 'probe',
    condition: 'B',
    for: '5m',
    data: data ?? [
      {
        refId: 'A',
        datasourceUid: 'prometheus',
        model: { expr: 'max(x)' }
      },
      {
        refId: 'B',
        datasourceUid: '__expr__',
        model: {
          type: 'threshold',
          expression: 'A',
          conditions: [{ evaluator: { type: evaluator, params: [0.8] } }]
        }
      }
    ]
  });
  const checks: [string, boolean][] = [];

  const gt = convertRule(rule('gt'));

  checks.push([
    'gt converts to > and reverses to <=',
    gt.expr === '(max(x)) > 0.8' && gt.reversedExpr === '(max(x)) <= 0.8'
  ]);

  const lt = convertRule(rule('lt'));

  checks.push([
    'lt converts to < and reverses to >=',
    lt.expr === '(max(x)) < 0.8' && lt.reversedExpr === '(max(x)) >= 0.8'
  ]);

  let refused = false;

  try {
    convertRule(
      rule('gt', [
        { refId: 'A', datasourceUid: 'prometheus', model: { expr: 'x' } },
        { refId: 'B', datasourceUid: '__expr__', model: { type: 'reduce' } }
      ])
    );
  } catch {
    refused = true;
  }

  checks.push(['a reduce step is refused', refused]);

  checks.push([
    'a rule with only a firing case is reported',
    coverageProblems(
      ['probe'],
      [{ alert_rule_test: [{ alertname: 'probe', exp_alerts: [{}] }] }]
    ).join() === 'probe: no case where it stays quiet'
  ]);

  checks.push([
    'a rule with no case and a case of an unknown rule are reported',
    coverageProblems(
      ['probe'],
      [{ alert_rule_test: [{ alertname: 'other', exp_alerts: [] }] }]
    ).length === 3
  ]);

  checks.push([
    'a promtool failure names its rule',
    [
      ...failedRules(
        '  FAILED:\n    alertname: nexus-heap-near-limit, time: 15m,\n        exp:[...]'
      )
    ].join() === 'nexus-heap-near-limit'
  ]);

  let failed = false;

  for (const [name, ok] of checks) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    failed ||= !ok;
  }

  if (failed) {
    console.error('check-alert-rules: self-test FAILED');
    process.exit(1);
  }

  console.log('check-alert-rules: self-test OK');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  main();
}
