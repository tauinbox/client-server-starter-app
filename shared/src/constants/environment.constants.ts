/**
 * Deployment environments the server can run as (the ENVIRONMENT variable).
 * Feature-flag targeting compares a flag's `environments` against that value,
 * so a name outside this list can never match: accepting one would silently
 * disable the flag everywhere instead of reporting the typo.
 */
export const APP_ENVIRONMENTS = [
  'local',
  'development',
  'staging',
  'production'
] as const;

export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

/** The ENVIRONMENT of a server that does not set one. */
export const DEFAULT_APP_ENVIRONMENT: AppEnvironment = 'production';

/** The REQUEST_LOG_LEVEL of a server that does not set one: log each request. */
export const DEFAULT_REQUEST_LOG_LEVEL = 'all';

/**
 * Trims, lowercases and de-duplicates an environments list, preserving order.
 * Non-string entries pass through untouched so the caller's own type check
 * reports them rather than this helper swallowing them.
 */
export function normalizeEnvironmentList(
  values: readonly unknown[]
): unknown[] {
  const seen = new Set<unknown>();
  const normalized: unknown[] = [];

  for (const entry of values) {
    const value =
      typeof entry === 'string' ? entry.trim().toLowerCase() : entry;

    if (seen.has(value)) continue;

    seen.add(value);
    normalized.push(value);
  }

  return normalized;
}

/**
 * Decides the `Secure` attribute of the cookies the server sets. Only `local`
 * is served over plain HTTP - the dev proxy on localhost, where a Secure cookie
 * is dropped and every sign-in fails. Each other value is a deployment that
 * must not put a session cookie on the wire unprotected, so an unknown or a
 * missing value is secure too.
 */
export function requiresSecureCookies(
  environment: string | undefined
): boolean {
  return environment !== 'local';
}
