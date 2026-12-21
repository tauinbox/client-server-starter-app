import {
  ERROR_ISSUE_STATUSES,
  ERROR_LEVELS,
  ERROR_SOURCES
} from '@app/shared/constants';
import { seedErrorTracking, seedUsers } from '../seed';
import { getState, resetState } from '../state';

const { issues, events } = seedErrorTracking;

describe('error tracking seed', () => {
  it('holds one distinct issue for each seeded user', () => {
    expect(issues).toHaveLength(seedUsers.length);
    expect(new Set(issues.map(({ id }) => id)).size).toBe(issues.length);
    // A repeat means that the sample lists are too short for the user count.
    expect(new Set(issues.map(({ fingerprint }) => fingerprint)).size).toBe(
      issues.length
    );
  });

  it('gives each source every status, and covers the levels and the regressions', () => {
    const pairs = new Set(
      issues.map(({ source, status }) => `${source} ${status}`)
    );

    expect(pairs.size).toBe(ERROR_SOURCES.length * ERROR_ISSUE_STATUSES.length);
    expect(new Set(issues.map(({ level }) => level)).size).toBe(
      ERROR_LEVELS.length
    );
  });

  it('has regressions of new issues and of issues from an earlier release', () => {
    const releasesOf = Map.groupBy(events, ({ issueId }) => issueId);
    const sameRelease = issues
      .filter(({ regressedAt }) => regressedAt !== null)
      .map(({ id, regressedRelease }) =>
        (releasesOf.get(id) ?? []).every(
          ({ release }) => release === regressedRelease
        )
      );

    expect(new Set(sameRelease)).toEqual(new Set([true, false]));
  });

  it('keeps the events of each issue in agreement with the issue', () => {
    const eventsOf = Map.groupBy(events, ({ issueId }) => issueId);

    for (const issue of issues) {
      const own = eventsOf.get(issue.id) ?? [];
      const times = own.map(({ createdAt }) => createdAt).toSorted();

      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(issue.eventCount);
      expect(times.at(-1)).toBe(issue.lastSeen);
      expect(times[0] >= issue.createdAt).toBe(true);
      // Only an issue that lost no event still has its first one.
      expect(times[0] === issue.createdAt).toBe(
        own.length === issue.eventCount
      );

      if (issue.regressedAt) expect(times).toContain(issue.regressedAt);
    }
  });

  it('comes back unchanged after a reset', () => {
    const [{ id, status }] = issues;

    resetState();
    getState().errorIssues.get(id)!.status = 'ignored';
    resetState();

    expect(status).not.toBe('ignored');
    expect(getState().errorIssues.get(id)?.status).toBe(status);
    expect(getState().errorIssues.size).toBe(issues.length);
  });
});
