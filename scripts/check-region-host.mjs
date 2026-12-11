/**
 * Checks the API host of a region from outside, before the region opens
 * (docs/operations/data-regions.md "Start a new region"). It covers what no CI job can reach: the
 * DNS, the TLS and the proxy of the host. Zero dependencies.
 *
 *   node scripts/check-region-host.mjs <region> <SPA origin>
 *   node scripts/check-region-host.mjs --self-test
 *
 * 1. The API host has an address, and none that the SPA host has: a shared
 *    address is a CDN or a pool of another region that decrypts the traffic.
 * 2. The host answers over trusted TLS as the pool of the region, with
 *    `Cache-Control: no-store`, and allows CORS for the SPA origin only.
 * 3. A POST of another origin is refused, and a POST of the SPA is not.
 * 4. No path outside `/api/` answers: Grafana, Prometheus or another tool on
 *    this origin would share it with the application.
 *
 * Run it from a network that reaches the host as a user does. The country of
 * each printed address is a manual step (`whois`).
 */

import { lookup } from 'node:dns/promises';

const FOREIGN_ORIGIN = 'https://other-origin.invalid';
const CONFIG_PATH = '/api/v1/config/region';
const LOGIN_PATH = '/api/v1/auth/login';
const CLOSED_PATHS = [
  '/',
  '/metrics',
  '/swagger',
  '/grafana/',
  '/prometheus/',
  '/uploads/',
  '/server/'
];

async function addressesOf(host) {
  try {
    const found = await lookup(host, { all: true });

    return found.map(({ address }) => address);
  } catch (error) {
    if (error.code === 'ENOTFOUND') return [];

    throw error;
  }
}

async function send(url, { method = 'GET', origin, body } = {}) {
  const response = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: {
      ...(origin && { Origin: origin }),
      ...(body && { 'Content-Type': 'application/json' })
    },
    body
  });
  const text = await response.text();
  let json = null;

  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: the checks that read the body report it.
  }

  return { status: response.status, headers: response.headers, json };
}

function dnsErrors(apiAddresses, spaAddresses) {
  if (apiAddresses.length === 0) return ['the API host has no address'];

  return apiAddresses
    .filter((address) => spaAddresses.includes(address))
    .map((address) => `the SPA host has the address ${address} too`);
}

async function answerErrors({ region, apiOrigin, spaOrigin, request }) {
  const errors = [];
  const config = await request(apiOrigin + CONFIG_PATH, { origin: spaOrigin });

  if (config.status !== 200 || config.json?.region !== region)
    errors.push(
      `${CONFIG_PATH}: expected region ${region}, got ${config.status} ${config.json?.region}`
    );

  if (!config.headers.get('cache-control')?.includes('no-store'))
    errors.push(`${CONFIG_PATH}: no Cache-Control: no-store`);

  if (
    config.headers.get('access-control-allow-origin') !== spaOrigin ||
    config.headers.get('access-control-allow-credentials') !== 'true'
  )
    errors.push(`${CONFIG_PATH}: CORS does not allow ${spaOrigin}`);

  const foreign = await request(apiOrigin + CONFIG_PATH, {
    origin: FOREIGN_ORIGIN
  });

  if (
    ['*', FOREIGN_ORIGIN].includes(
      foreign.headers.get('access-control-allow-origin')
    )
  )
    errors.push(`${CONFIG_PATH}: CORS allows another origin`);

  const post = { method: 'POST', body: '{}' };
  const refused = await request(apiOrigin + LOGIN_PATH, {
    ...post,
    origin: FOREIGN_ORIGIN
  });

  if (refused.status !== 403 || refused.json?.message !== 'Origin not allowed')
    errors.push(
      `${LOGIN_PATH}: a POST of another origin is not refused (${refused.status})`
    );

  // An empty body passes the Origin guard and fails a later check.
  const accepted = await request(apiOrigin + LOGIN_PATH, {
    ...post,
    origin: spaOrigin
  });

  if (
    accepted.status < 400 ||
    accepted.status >= 500 ||
    accepted.status === 403
  )
    errors.push(
      `${LOGIN_PATH}: a POST of the SPA does not reach the handler (${accepted.status})`
    );

  for (const path of CLOSED_PATHS) {
    const { status } = await request(apiOrigin + path);

    if (status !== 404) errors.push(`${path}: expected 404, got ${status}`);
  }

  return errors;
}

async function selfTest() {
  const spaOrigin = 'https://app.example.com';
  const apiOrigin = 'https://ru-api.app.example.com';
  const failures = [];

  const good = (path, { method, origin } = {}) => {
    const headers = { 'cache-control': 'no-store' };

    if (origin === spaOrigin) {
      headers['access-control-allow-origin'] = spaOrigin;
      headers['access-control-allow-credentials'] = 'true';
    }

    if (path === CONFIG_PATH)
      return { status: 200, headers, json: { region: 'ru' } };

    if (path === LOGIN_PATH && method === 'POST')
      return origin === spaOrigin
        ? { status: 422, headers, json: {} }
        : { status: 403, headers, json: { message: 'Origin not allowed' } };

    return { status: 404, headers, json: null };
  };
  const cases = [
    { name: 'a correct host', want: 0 },
    {
      name: 'another region',
      want: 1,
      change: (path, answer) =>
        path === CONFIG_PATH && { ...answer, json: { region: 'intl' } }
    },
    {
      name: 'a cache',
      want: 1,
      change: (path, { headers, ...answer }) =>
        path === CONFIG_PATH && {
          ...answer,
          headers: { ...headers, 'cache-control': 'public' }
        }
    },
    {
      name: 'no CORS for the SPA',
      want: 1,
      change: (path, answer) =>
        path === CONFIG_PATH && {
          ...answer,
          headers: { 'cache-control': 'no-store' }
        }
    },
    {
      name: 'CORS for another origin',
      want: 1,
      change: (path, { headers, ...answer }, { origin }) =>
        path === CONFIG_PATH &&
        origin === FOREIGN_ORIGIN && {
          ...answer,
          headers: { ...headers, 'access-control-allow-origin': origin }
        }
    },
    {
      name: 'no Origin guard',
      want: 1,
      change: (path, answer, { origin }) =>
        path === LOGIN_PATH &&
        origin === FOREIGN_ORIGIN && { ...answer, status: 422, json: {} }
    },
    {
      name: 'a guard that refuses the SPA',
      want: 1,
      change: (path, answer, { origin }) =>
        path === LOGIN_PATH &&
        origin === spaOrigin && { ...answer, status: 403 }
    },
    {
      name: 'a proxy error on the sign-in',
      want: 1,
      change: (path, answer, { origin }) =>
        path === LOGIN_PATH &&
        origin === spaOrigin && { ...answer, status: 502 }
    },
    ...CLOSED_PATHS.map((closed) => ({
      name: `an answer on ${closed}`,
      want: 1,
      change: (path, answer) => path === closed && { ...answer, status: 200 }
    }))
  ];

  for (const { name, want, change } of cases) {
    const request = async (url, options = {}) => {
      const path = url.slice(apiOrigin.length);
      const answer = good(path, options);
      const { headers, ...rest } = change?.(path, answer, options) || answer;

      return { ...rest, headers: new Headers(headers) };
    };
    const errors = await answerErrors({
      region: 'ru',
      apiOrigin,
      spaOrigin,
      request
    });

    if (errors.length !== want)
      failures.push(`${name}: ${errors.join('; ') || 'no error'}`);
  }

  const dnsCases = [
    { api: ['192.0.2.1'], spa: ['192.0.2.2'], want: 0 },
    { api: ['192.0.2.1', '192.0.2.2'], spa: ['192.0.2.2'], want: 1 },
    { api: [], spa: ['192.0.2.2'], want: 1 }
  ];

  for (const { api, spa, want } of dnsCases) {
    if (dnsErrors(api, spa).length !== want)
      failures.push(`addresses ${api.join(',')} and ${spa.join(',')}`);
  }

  if (failures.length > 0) {
    console.error(
      `ERROR: check-region-host self-test failed:\n  ${failures.join('\n  ')}`
    );
    process.exit(1);
  }

  console.log('check-region-host: self-test OK.');
}

async function main([region, spa]) {
  // The constants hold only erasable types, so Node runs the file as it is.
  const { REGIONS, isDataRegion } =
    await import('../shared/src/constants/data-region.constants.ts');

  if (!isDataRegion(region) || !URL.canParse(spa)) {
    console.error('usage: check-region-host.mjs <region> <SPA origin>');
    process.exit(2);
  }

  const { apiSubdomain } = REGIONS[region];

  if (apiSubdomain === null) {
    console.error(`ERROR: region ${region} has no API host of its own`);
    process.exit(2);
  }

  const { origin: spaOrigin, hostname, host, protocol } = new URL(spa);

  if (protocol !== 'https:') {
    console.error('ERROR: the SPA origin must be https');
    process.exit(2);
  }

  const [apiAddresses, spaAddresses] = await Promise.all([
    addressesOf(`${apiSubdomain}.${hostname}`),
    addressesOf(hostname)
  ]);

  console.log(`Addresses of the API host: ${apiAddresses.join(', ')}`);
  console.log(
    'Read the country of each one: whois <address>. It must be the country of the region.'
  );

  const errors = dnsErrors(apiAddresses, spaAddresses);

  if (apiAddresses.length > 0) {
    try {
      errors.push(
        ...(await answerErrors({
          region,
          apiOrigin: `https://${apiSubdomain}.${host}`,
          spaOrigin,
          request: send
        }))
      );
    } catch (error) {
      // `fetch` refuses an untrusted certificate and gives the cause only here.
      errors.push(`no answer: ${error.cause?.message ?? error.message}`);
    }
  }

  if (errors.length > 0) {
    console.error(`ERROR: ${errors.join('\nERROR: ')}`);
    process.exit(1);
  }

  console.log(`check-region-host: the API host of ${region} is OK.`);
}

const args = process.argv.slice(2);

if (args.includes('--self-test')) await selfTest();
else await main(args);
