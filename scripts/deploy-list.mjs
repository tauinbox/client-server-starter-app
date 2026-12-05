/**
 * Reads the deploy list `.github/deploy-pools.json`: one entry for each
 * regional pool, `{ "region": "<region>", "serverNodes": <count> }`, the home
 * pool first. The deploy workflows use this script, not an inline parser, so
 * the same code runs in the deploy, in CI and on a workstation. Zero
 * dependencies.
 *
 *   node scripts/deploy-list.mjs check [file]           refuse a bad list
 *   node scripts/deploy-list.mjs outputs [file]         all, home, others, count
 *   node scripts/deploy-list.mjs nodes <region> [file]  serverNodes of a pool
 *   node scripts/deploy-list.mjs --self-test
 *
 * `npm run check:regions` (server/) compares the regions with the regions of
 * the code; this script checks the shape only.
 */

import { readFileSync } from 'node:fs';

const DEFAULT_FILE = '.github/deploy-pools.json';
const REGION = /^[a-z]+$/;

/** The errors of a list, or an empty array. */
export function listErrors(text) {
  let list;

  try {
    list = JSON.parse(text);
  } catch {
    return ['not JSON'];
  }

  if (!Array.isArray(list)) return ['not an array'];

  if (list.length === 0) return ['no pool'];

  const errors = list.flatMap(poolErrors);
  const regions = list.map((pool) => pool?.region);

  if (new Set(regions).size !== regions.length) errors.push('a region twice');

  return errors;
}

function poolErrors(pool) {
  const text = JSON.stringify(pool);

  if (typeof pool !== 'object' || pool === null || Array.isArray(pool))
    return [`${text} is not an object`];

  if (Object.keys(pool).toSorted().join(',') !== 'region,serverNodes')
    return [`${text} needs the keys region and serverNodes only`];

  const { region, serverNodes } = pool;
  const errors = [];

  if (typeof region !== 'string' || !REGION.test(region))
    errors.push(`${text}: region must match ${REGION}`);

  if (!Number.isInteger(serverNodes) || serverNodes < 1)
    errors.push(`${text}: serverNodes must be a whole number of at least 1`);

  return errors;
}

/** The pools of a valid list; throws with every error of a bad one. */
export function readList(text) {
  const errors = listErrors(text);

  if (errors.length > 0)
    throw new Error(`the deploy list is not valid:\n  ${errors.join('\n  ')}`);

  return JSON.parse(text);
}

/** The step outputs of deploy-pools.yml, one `key=value` line each. */
export function outputLines(pools) {
  const regions = pools.map(({ region }) => region);

  return [
    `all=${JSON.stringify(regions)}`,
    `home=${regions[0]}`,
    `others=${JSON.stringify(regions.slice(1))}`,
    `count=${regions.length}`
  ];
}

/** serverNodes of one pool; throws for a region with no pool. */
export function serverNodes(pools, region) {
  const pool = pools.find((entry) => entry.region === region);

  if (!pool) throw new Error(`no pool '${region}' in the deploy list`);

  return pool.serverNodes;
}

function selfTest() {
  const failures = [];
  const expect = (name, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want))
      failures.push(
        `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`
      );
  };
  const pool = (region, nodes = 1) =>
    JSON.stringify({ region, serverNodes: nodes });

  expect('one pool', listErrors(`[${pool('intl', 2)}]`), []);
  expect('two pools', listErrors(`[${pool('intl')}, ${pool('ru', 3)}]`), []);
  expect('not JSON', listErrors('['), ['not JSON']);
  expect('not an array', listErrors('{"intl": 1}'), ['not an array']);
  expect('empty', listErrors('[]'), ['no pool']);
  expect('old string form', listErrors('["intl"]'), [
    '"intl" is not an object'
  ]);
  expect('twice', listErrors(`[${pool('intl')}, ${pool('intl')}]`), [
    'a region twice'
  ]);
  expect('missing key', listErrors('[{"region": "intl"}]'), [
    '{"region":"intl"} needs the keys region and serverNodes only'
  ]);
  expect(
    'extra key',
    listErrors('[{"region": "intl", "serverNodes": 1, "x": 1}]'),
    [
      '{"region":"intl","serverNodes":1,"x":1} needs the keys region and serverNodes only'
    ]
  );
  expect('bad region', listErrors(`[${pool('Intl-1')}]`), [
    `${pool('Intl-1')}: region must match ${REGION}`
  ]);

  for (const nodes of [0, -1, 1.5, '2', null])
    expect(
      `serverNodes ${JSON.stringify(nodes)}`,
      listErrors(`[${pool('intl', nodes)}]`),
      [
        `${pool('intl', nodes)}: serverNodes must be a whole number of at least 1`
      ]
    );

  const pools = readList(`[${pool('intl', 2)}, ${pool('ru', 3)}]`);

  expect('outputs', outputLines(pools), [
    'all=["intl","ru"]',
    'home=intl',
    'others=["ru"]',
    'count=2'
  ]);
  expect('outputs of one pool', outputLines(readList(`[${pool('intl')}]`)), [
    'all=["intl"]',
    'home=intl',
    'others=[]',
    'count=1'
  ]);
  expect('nodes', serverNodes(pools, 'ru'), 3);

  for (const [name, run] of [
    ['read of a bad list', () => readList('["intl"]')],
    ['nodes of an absent pool', () => serverNodes(pools, 'eu')]
  ]) {
    try {
      run();
      failures.push(`${name}: no error`);
    } catch {
      // expected
    }
  }

  if (failures.length > 0) {
    console.error(`deploy-list: self-test FAILED\n${failures.join('\n')}`);
    process.exit(1);
  }

  console.log('deploy-list: self-test OK');
}

function usage() {
  console.error(
    'Usage: deploy-list.mjs check [file] | outputs [file] | nodes <region> [file] | --self-test'
  );
  process.exit(2);
}

const [mode, ...rest] = process.argv.slice(2);

try {
  if (mode === '--self-test') selfTest();
  else if (mode === 'check') {
    readList(readFileSync(rest[0] ?? DEFAULT_FILE, 'utf8'));
    console.log('deploy-list: OK');
  } else if (mode === 'outputs')
    console.log(
      outputLines(readList(readFileSync(rest[0] ?? DEFAULT_FILE, 'utf8'))).join(
        '\n'
      )
    );
  else if (mode === 'nodes' && rest[0])
    console.log(
      serverNodes(
        readList(readFileSync(rest[1] ?? DEFAULT_FILE, 'utf8')),
        rest[0]
      )
    );
  else usage();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
}
