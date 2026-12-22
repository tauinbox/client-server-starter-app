import { ERROR_ISSUE_TOP_VALUES } from '@app/shared/constants';
import {
  errorIssueDistribution,
  eventUserAgent,
  type CountedErrorEvent
} from '@app/shared/utils/error-issue-summary';

const FIREFOX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

function counted(event: Partial<CountedErrorEvent>): CountedErrorEvent {
  return { release: null, userId: null, userAgent: null, ...event };
}

describe('errorIssueDistribution', () => {
  it('answers zero counts for an issue with no stored event', () => {
    expect(errorIssueDistribution([])).toEqual({
      eventCount: 0,
      userCount: 0,
      releases: [],
      browsers: []
    });
  });

  it('counts two versions of one browser as one family, and an unknown one as null', () => {
    const { browsers } = errorIssueDistribution([
      counted({ userAgent: 'curl/8.9.1' }),
      counted({ userAgent: FIREFOX }),
      counted({ userAgent: FIREFOX.replaceAll('130', '131') })
    ]);

    expect(browsers).toEqual([
      { value: 'Firefox', count: 2 },
      { value: null, count: 1 }
    ]);
  });

  it('counts each signed-in user once', () => {
    const { userCount } = errorIssueDistribution(
      ['a', 'b', 'a', null].map((userId) => counted({ userId }))
    );

    expect(userCount).toBe(2);
  });

  it('names only the most frequent releases', () => {
    const releases = Array.from(
      { length: ERROR_ISSUE_TOP_VALUES + 2 },
      (_, i) => `rel-${i}`
    );
    const distribution = errorIssueDistribution(
      [...releases, 'rel-6'].map((release) => counted({ release }))
    );

    expect(distribution.releases).toHaveLength(ERROR_ISSUE_TOP_VALUES);
    expect(distribution.releases[0]).toEqual({ value: 'rel-6', count: 2 });
    expect(distribution.eventCount).toBe(releases.length + 1);
  });
});

describe('eventUserAgent', () => {
  it('reads the header of a browser report and of a failed request', () => {
    expect(eventUserAgent({ userAgent: 'a' })).toBe('a');
    expect(eventUserAgent({ headers: { 'user-agent': 'b' } })).toBe('b');
  });

  it('answers null for an event with no header', () => {
    expect(eventUserAgent({})).toBeNull();
    expect(eventUserAgent({ headers: null })).toBeNull();
  });
});
