import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, unquote, walk } from '../scripts/nginx-conf.mjs';

/**
 * The host of the SPA in a test of many regions. Chromium resolves each
 * `*.localhost` name to the loopback, and the API host of a region
 * (`<apiSubdomain>.nexus.localhost`) is then in the same site as the SPA, as
 * `ru-api.<domain>` is in production. Under `localhost` itself it is not:
 * `localhost` and `ru-api.localhost` are two sites, and the browser drops a
 * `SameSite=strict` cookie between them.
 */
export const SPA_HOST = 'nexus.localhost';

// Playwright loads the config and the specs as CommonJS, with no `import.meta`.
const NGINX_CONF = join(__dirname, '..', 'nginx.conf');
const REGION_API_SOURCE = /https:\/\/([a-z0-9-]+)\.\$host\b/g;

/**
 * The Content-Security-Policy of `nginx.conf`, for the e2e server on `port`.
 * The e2e serves plain HTTP, and the API host of a region is
 * `<subdomain>.SPA_HOST` on the port of the SPA, so each
 * `https://<subdomain>.$host` source takes that origin.
 */
export function productionCsp(nginxConf: string, port: string): string {
  const policies = [...walk(parse(nginxConf))]
    .filter(
      ({ name, args }) =>
        name === 'add_header' && args[0] === 'Content-Security-Policy'
    )
    .map(({ args }) => unquote(args[1]));

  // `serve` sends one header for every path, so a policy of one location
  // has no e2e form.
  if (policies.length !== 1) {
    throw new Error(
      `nginx.conf: expected one Content-Security-Policy header, found ${policies.length}`
    );
  }

  const policy = policies[0].replaceAll(
    REGION_API_SOURCE,
    (_, subdomain: string) => `http://${subdomain}.${SPA_HOST}:${port}`
  );

  if (policy.includes('$')) {
    throw new Error(
      `nginx.conf: the Content-Security-Policy has an nginx variable that the e2e cannot fill: ${policy}`
    );
  }

  return policy;
}

/**
 * Writes the `serve` config that sends the production CSP with each file of
 * the build, and returns its path.
 */
export function writeServeConfig(port: string): string {
  const csp = productionCsp(readFileSync(NGINX_CONF, 'utf8'), port);
  const path = join(tmpdir(), `nexus-e2e-serve.${port}.json`);
  const config = {
    headers: [
      {
        source: '**',
        headers: [{ key: 'Content-Security-Policy', value: csp }]
      }
    ]
  };

  writeFileSync(path, JSON.stringify(config));

  return path;
}
