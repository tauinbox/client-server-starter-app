import type { ErrorIssueStatus } from '@app/shared/constants';
import type {
  ErrorIssueDistribution,
  ErrorIssueResponse,
  ErrorIssueShare,
  ErrorIssueStatusChange
} from '@app/shared/types';

/** One bar of the distribution. */
export type DistributionRow = {
  kind: 'value' | 'unknown' | 'other';
  value: string | null;
  percent: number;
};

export type DistributionGroup = {
  key: 'release' | 'browser';
  label: string;
  rows: DistributionRow[];
};

/** One entry of the history: a status change, or the first event of the issue. */
export type IssueHistoryEntry = {
  kind: 'first' | 'regression' | ErrorIssueStatus;
  at: string;
  actorEmail: string | null;
  release: string | null;
};

/** The bars of one field; none when no event has a known value. */
function distributionRows(
  shares: ErrorIssueShare[],
  eventCount: number
): DistributionRow[] {
  if (shares.every(({ value }) => value === null)) return [];

  const named = shares.reduce((sum, { count }) => sum + count, 0);
  const percent = (count: number) => Math.round((count / eventCount) * 100);
  const rows = shares.map(({ value, count }): DistributionRow => ({
    kind: value === null ? 'unknown' : 'value',
    value,
    percent: percent(count)
  }));

  return named < eventCount
    ? [
        ...rows,
        { kind: 'other', value: null, percent: percent(eventCount - named) }
      ]
    : rows;
}

/** The fields of the distribution that have a known value. */
export function distributionGroups({
  eventCount,
  releases,
  browsers
}: ErrorIssueDistribution): DistributionGroup[] {
  const groups: DistributionGroup[] = [
    {
      key: 'release',
      label: 'admin.errorTracking.issue.releaseLabel',
      rows: distributionRows(releases, eventCount)
    },
    {
      key: 'browser',
      label: 'admin.errorTracking.issue.browserLabel',
      rows: distributionRows(browsers, eventCount)
    }
  ];

  return groups.filter(({ rows }) => rows.length > 0);
}

/** The status changes, newest first, down to the first event of the issue. */
export function issueHistory(
  { createdAt, firstRelease }: ErrorIssueResponse,
  changes: ErrorIssueStatusChange[]
): IssueHistoryEntry[] {
  return [
    ...changes.map(
      ({ at, status, regression, actorEmail, release }): IssueHistoryEntry => ({
        kind: regression ? 'regression' : status,
        at,
        actorEmail,
        release
      })
    ),
    { kind: 'first', at: createdAt, actorEmail: null, release: firstRelease }
  ];
}
