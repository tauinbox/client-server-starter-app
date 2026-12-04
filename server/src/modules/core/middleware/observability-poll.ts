/**
 * Health probes (the docker healthcheck, every 30 s) and Prometheus scrapes
 * (every 15 s) are not traffic of a user. They would dominate the request log
 * and the HTTP metrics, so both leave them out.
 */
export function isObservabilityPoll(originalUrl: string): boolean {
  const [path] = originalUrl.split('?');

  return path.startsWith('/api/health/') || path === '/metrics';
}
