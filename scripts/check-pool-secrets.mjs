/**
 * Refuses a secret value that two regional pools hold (MR-14 of
 * docs/design/architecture.md, section 12.8). The deploy runs it when the deploy list
 * has several pools (`.github/workflows/deploy-pools.yml`). Zero dependencies.
 *
 *   node scripts/check-pool-secrets.mjs repository
 *   node scripts/check-pool-secrets.mjs digest <region> <out file>
 *   node scripts/check-pool-secrets.mjs compare <dir> <regions as JSON>
 *   node scripts/check-pool-secrets.mjs --self-test
 *
 * A job sees the secrets of one GitHub environment only, so no job can read
 * the values of two pools. Each pool job writes an HMAC of each of its values
 * (`digest`), and a job with no environment compares the files (`compare`).
 * The HMAC key is the repository secret CI_SECRET_DIGEST_KEY: the files are
 * artifacts of a public repository, and with no key an HMAC of a short value
 * (a user name, a shop id) cannot be guessed. A per-run key does not work: a
 * job output reaches the next job through `env:` or `run:`, and the log of a
 * public repository prints both. Whoever can read the key can also run a
 * workflow that reads every secret, so the key adds no new reader.
 *
 * The check compares every value with every value of the other pools, also
 * under another name: the database password of one pool must not be the admin
 * password of another.
 */

import { createHmac } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Repository secrets that every pool may read. Any other repository secret
// beside several pools would reach each pool that lacks it (deploy-pools.yml).
export const REPOSITORY_SECRET_NAMES = [
  'CI_JWT_SECRET',
  'CI_SECRET_DIGEST_KEY'
];

// Settings that are stored as secrets and that two pools may set to one value.
// A secret that is not here is compared. Add a name only when its value is not
// a credential.
export const SHAREABLE_SETTING_NAMES = [
  'MFA_REQUIRED_FOR_ADMINS',
  'SMTP_DKIM_SELECTOR',
  'SMTP_FROM',
  'VPS_USER'
];

// The token of the job, which GitHub puts into `secrets` with a new value for
// each job.
const JOB_TOKEN_NAME = 'github_token';
const DIGEST_KEY_NAME = 'CI_SECRET_DIGEST_KEY';
const MIN_KEY_LENGTH = 32;
const DIGEST_KEY_COMMAND = `openssl rand -hex 32 | gh secret set ${DIGEST_KEY_NAME}`;

function parseSecrets(json, variable) {
  let parsed;

  try {
    parsed = JSON.parse(json ?? '');
  } catch {
    throw new Error(`${variable} is not JSON. Pass toJSON(secrets).`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${variable} is not a JSON object. Pass toJSON(secrets).`);
  }

  return parsed;
}

/** The names of repository secrets that several pools must not have. */
export function sharedRepositorySecrets(secrets) {
  return Object.keys(secrets)
    .filter(
      (name) =>
        name !== JOB_TOKEN_NAME && !REPOSITORY_SECRET_NAMES.includes(name)
    )
    .toSorted();
}

/** One digest for each compared value of a pool. */
export function digestPool(secrets, key) {
  if (typeof key !== 'string' || key.length < MIN_KEY_LENGTH) {
    throw new Error(
      `The repository secret ${DIGEST_KEY_NAME} is missing or shorter than ${MIN_KEY_LENGTH} characters. Set it once with: ${DIGEST_KEY_COMMAND}`
    );
  }

  const skipped = new Set([
    JOB_TOKEN_NAME,
    ...REPOSITORY_SECRET_NAMES,
    ...SHAREABLE_SETTING_NAMES
  ]);

  return Object.entries(secrets)
    .filter(
      ([name, value]) =>
        !skipped.has(name) && typeof value === 'string' && value.trim() !== ''
    )
    .map(([name, value]) => ({
      name,
      digest: createHmac('sha256', key).update(value.trim()).digest('hex')
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * Each value that two pools hold, as "<region> <name> = <region> <name>".
 * A region of the list with no digests is an error too.
 */
export function sharedValues(pools, regions) {
  const errors = regions
    .filter((region) => !pools.some((pool) => pool.region === region))
    .map((region) => `The pool ${region} sent no digests.`);
  const holders = new Map();

  for (const { region, digests } of pools) {
    for (const { name, digest } of digests) {
      holders.set(digest, [...(holders.get(digest) ?? []), { region, name }]);
    }
  }

  for (const found of holders.values()) {
    const [first] = found;

    for (const other of found.slice(1)) {
      if (other.region !== first.region) {
        errors.push(
          `${first.region} ${first.name} = ${other.region} ${other.name}`
        );
      }
    }
  }

  return errors;
}

function readPools(dir) {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')));
}

function parseRegions(json) {
  const regions = JSON.parse(json ?? '');

  if (!Array.isArray(regions) || regions.length < 2) {
    throw new Error('The regions must be a JSON array of two or more pools.');
  }

  return regions;
}

function runRepository() {
  const shared = sharedRepositorySecrets(
    parseSecrets(process.env.REPOSITORY_SECRETS, 'REPOSITORY_SECRETS')
  );

  if (shared.length > 0) {
    console.error(
      `ERROR: the deploy list has several pools, but these secrets are repository secrets, which every pool can read: ${shared.join(' ')}. Set each one in the environment of its pool and delete it from the repository.`
    );
    process.exit(1);
  }

  console.log(
    'check-pool-secrets: no repository secret is shared by the pools.'
  );
}

function runDigest(region, outFile) {
  if (!region || !outFile) usage();

  const digests = digestPool(
    parseSecrets(process.env.POOL_SECRETS, 'POOL_SECRETS'),
    process.env.SECRET_DIGEST_KEY
  );

  writeFileSync(outFile, `${JSON.stringify({ region, digests })}\n`);
  console.log(
    `check-pool-secrets: ${digests.length} digests of the pool ${region}.`
  );
}

function runCompare(dir, regionsJson) {
  if (!dir || !regionsJson) usage();

  const regions = parseRegions(regionsJson);
  const errors = sharedValues(readPools(dir), regions);

  if (errors.length > 0) {
    console.error(
      `ERROR: these secrets have one value in two pools (MR-14). Generate a new value for one pool of each pair:\n${errors.map((line) => `  ${line}`).join('\n')}`
    );
    process.exit(1);
  }

  console.log(
    `check-pool-secrets: the pools ${regions.join(', ')} share no secret value.`
  );
}

function usage() {
  console.error(
    'Usage: check-pool-secrets.mjs repository | digest <region> <out file> | compare <dir> <regions as JSON> | --self-test'
  );
  process.exit(2);
}

function selfTest() {
  const key = 'k'.repeat(MIN_KEY_LENGTH);
  const failures = [];
  const expect = (name, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      failures.push(
        `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  };
  const repository = {
    CI_JWT_SECRET: 'a',
    CI_SECRET_DIGEST_KEY: key,
    github_token: 't'
  };
  const pool = (region, secrets) => ({
    region,
    digests: digestPool({ ...repository, ...secrets }, key)
  });

  expect(
    'separate values pass',
    sharedValues(
      [
        pool('intl', { DB_PASSWORD: 'one' }),
        pool('ru', { DB_PASSWORD: 'two' })
      ],
      ['intl', 'ru']
    ),
    []
  );
  expect(
    'one value under two names is refused',
    sharedValues(
      [
        pool('intl', { DB_PASSWORD: 'same' }),
        pool('ru', { ADMIN_PASSWORD: 'same' })
      ],
      ['intl', 'ru']
    ),
    ['intl DB_PASSWORD = ru ADMIN_PASSWORD']
  );
  expect(
    'a trailing newline does not hide a shared key',
    sharedValues(
      [
        pool('intl', { JWT_PRIVATE_KEY: 'pem' }),
        pool('ru', { JWT_PRIVATE_KEY: 'pem\n' })
      ],
      ['intl', 'ru']
    ),
    ['intl JWT_PRIVATE_KEY = ru JWT_PRIVATE_KEY']
  );
  expect(
    'a shareable setting and the repository secrets pass',
    sharedValues(
      [
        pool('intl', { SMTP_DKIM_SELECTOR: 'nexus1' }),
        pool('ru', { SMTP_DKIM_SELECTOR: 'nexus1' })
      ],
      ['intl', 'ru']
    ),
    []
  );
  expect(
    'one value twice in one pool is not a shared value',
    sharedValues(
      [
        pool('intl', { DB_PASSWORD: 'x', DB_REGIONAL_PASSWORD: 'x' }),
        pool('ru', {})
      ],
      ['intl', 'ru']
    ),
    []
  );
  expect(
    'a pool with no digests is refused',
    sharedValues([pool('intl', {})], ['intl', 'ru']),
    ['The pool ru sent no digests.']
  );
  expect(
    'an empty value is not compared',
    digestPool({ SMTP_DKIM_PRIVATE_KEY: ' ' }, key),
    []
  );
  expect(
    'the digest depends on the key',
    digestPool({ A: 'v' }, key)[0].digest ===
      digestPool({ A: 'v' }, 'j'.repeat(MIN_KEY_LENGTH))[0].digest,
    false
  );
  let refusal = '';

  try {
    digestPool({ A: 'v' }, 'short');
  } catch (error) {
    refusal = error.message;
  }

  expect('a short key is refused', refusal.includes(DIGEST_KEY_COMMAND), true);
  expect(
    'a repository secret beside several pools is refused',
    sharedRepositorySecrets({ ...repository, JWT_PRIVATE_KEY: 'p' }),
    ['JWT_PRIVATE_KEY']
  );
  expect(
    'the allowed repository secrets pass',
    sharedRepositorySecrets(repository),
    []
  );

  const dir = mkdtempSync(join(tmpdir(), 'pool-secrets-'));

  try {
    for (const item of [
      pool('intl', { A: 'same' }),
      pool('ru', { B: 'same' })
    ]) {
      writeFileSync(join(dir, `${item.region}.json`), JSON.stringify(item));
    }

    expect(
      'the files of a run are read',
      sharedValues(readPools(dir), ['intl', 'ru']),
      ['intl A = ru B']
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(
      `check-pool-secrets: self-test FAILED\n${failures.join('\n')}`
    );
    process.exit(1);
  }

  console.log('check-pool-secrets: self-test OK');
}

const [mode, ...rest] = process.argv.slice(2);

try {
  if (mode === '--self-test') selfTest();
  else if (mode === 'repository') runRepository();
  else if (mode === 'digest') runDigest(...rest);
  else if (mode === 'compare') runCompare(...rest);
  else usage();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
}
