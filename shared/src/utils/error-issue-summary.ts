import { ERROR_ISSUE_TOP_VALUES } from '../constants/error-tracking.constants';
import type {
  ErrorIssueDistribution,
  ErrorIssueShare,
  ErrorIssueStatusChange,
  ErrorIssueStatusDetails
} from '../types/error-tracking.types';
import { describeUserAgent, normalizeUserAgent } from './user-agent';

/** The fields of a stored event that the distribution counts. */
export interface CountedErrorEvent {
  release: string | null;
  userId: string | null;
  /** The raw `User-Agent` header of the event. */
  userAgent: string | null;
}

/**
 * The raw `User-Agent` of a stored event: of the report of a client error, or
 * of the request that failed on the server.
 */
export function eventUserAgent(
  payload: Record<string, unknown>
): string | null {
  const headers = payload['headers'] as Record<string, unknown> | null;
  const value = payload['userAgent'] ?? headers?.['user-agent'];

  return typeof value === 'string' ? value : null;
}

/** The most frequent values first; equal counts keep the order of the events. */
function topShares(values: readonly (string | null)[]): ErrorIssueShare[] {
  const counts = new Map<string | null, number>();

  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);

  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .toSorted((a, b) => b.count - a.count)
    .slice(0, ERROR_ISSUE_TOP_VALUES);
}

/** Counts the events of an issue by release, browser family and user. */
export function errorIssueDistribution(
  events: readonly CountedErrorEvent[]
): ErrorIssueDistribution {
  const users = events.map(({ userId }) => userId).filter((id) => id !== null);

  return {
    eventCount: events.length,
    userCount: new Set(users).size,
    releases: topShares(events.map(({ release }) => release)),
    browsers: topShares(
      events.map(
        ({ userAgent }) =>
          describeUserAgent(normalizeUserAgent(userAgent ?? undefined)).browser
      )
    )
  };
}

/** A status change of an issue, read from its `ERROR_ISSUE_STATUS_UPDATE` row. */
export function errorIssueStatusChange<T extends Date | string>({
  createdAt,
  actorEmail,
  details
}: {
  createdAt: T;
  actorEmail: string | null;
  details: object | null;
}): Omit<ErrorIssueStatusChange, 'at'> & { at: T } {
  const { status, release, regression } = details as ErrorIssueStatusDetails;

  return { at: createdAt, status, regression, actorEmail, release };
}
