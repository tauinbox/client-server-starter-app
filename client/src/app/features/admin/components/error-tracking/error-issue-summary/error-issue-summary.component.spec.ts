import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ErrorIssueResponse,
  ErrorIssueSummaryResponse
} from '@app/shared/types';
import { AuthStore } from '@features/auth/store/auth.store';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { ErrorIssueSummaryComponent } from './error-issue-summary.component';

const ISSUE: ErrorIssueResponse = {
  id: 'issue-1',
  fingerprint: 'a91f3c0d',
  source: 'client',
  level: 'error',
  type: 'TypeError',
  message: 'boom',
  culprit: null,
  status: 'unresolved',
  eventCount: 300,
  createdAt: '2026-12-09T14:05:00.000Z',
  lastSeen: '2026-12-15T10:27:41.000Z',
  firstRelease: 'rel-a',
  lastRelease: 'rel-b',
  regressedAt: null,
  regressedRelease: null
};

const SUMMARY: ErrorIssueSummaryResponse = {
  distribution: {
    eventCount: 200,
    userCount: 9,
    releases: [
      { value: 'rel-b', count: 160 },
      { value: null, count: 30 }
    ],
    browsers: [{ value: 'Chrome', count: 200 }]
  },
  history: [
    {
      at: '2026-12-13T10:02:00.000Z',
      status: 'unresolved',
      regression: true,
      actorEmail: null,
      release: 'rel-b'
    },
    {
      at: '2026-12-11T16:20:00.000Z',
      status: 'resolved',
      regression: false,
      actorEmail: 'admin@example.com',
      release: 'rel-a'
    }
  ]
};

function textsOf(element: HTMLElement, selector: string): string[] {
  return [...element.querySelectorAll(selector)].map((node) =>
    (node.textContent ?? '').replaceAll(/\s+/g, ' ').trim()
  );
}

describe('ErrorIssueSummaryComponent', () => {
  const store = {
    issue: signal<ErrorIssueResponse | null>(ISSUE),
    summary: signal<ErrorIssueSummaryResponse | null>(null),
    summaryFailed: signal(false)
  };
  const hasPermissions = vi.fn<() => boolean>();

  beforeEach(() => {
    store.summary.set(SUMMARY);
    store.summaryFailed.set(false);
    hasPermissions.mockReset().mockReturnValue(true);
    TestBed.configureTestingModule({
      imports: [ErrorIssueSummaryComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        { provide: ErrorIssueStore, useValue: store },
        { provide: AuthStore, useValue: { hasPermissions } }
      ]
    });
  });

  async function render(): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(ErrorIssueSummaryComponent);

    await fixture.whenStable();

    return fixture.nativeElement as HTMLElement;
  }

  it('shows the share of each value, of the unknown ones and of the rest', async () => {
    const element = await render();

    expect(textsOf(element, '.share')).toEqual([
      'rel-b 80%',
      'Unknown 15%',
      'Other 5%',
      'Chrome 100%'
    ]);
    expect(textsOf(element, '.users')).toEqual(['Distinct users9']);
    expect(element.textContent).toContain('over the last 200 events');
  });

  it('leaves out a field that no event has', async () => {
    store.summary.set({
      ...SUMMARY,
      distribution: {
        ...SUMMARY.distribution,
        browsers: [{ value: null, count: 200 }]
      }
    });

    expect(textsOf(await render(), 'h4')).toEqual(['Release']);
  });

  it('lists the status changes down to the first event', async () => {
    const element = await render();
    const entries = textsOf(element, '.entry');

    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatch(/^Regression .* · release rel-b$/);
    expect(entries[1]).toMatch(
      /^Resolved · admin@example.com .* · release rel-a$/
    );
    expect(entries[2]).toMatch(/^First event .* · release rel-a$/);
  });

  it('links to the audit log only for a reader of it', async () => {
    const [link] = (await render()).querySelectorAll('.audit-link');

    expect(link.getAttribute('href')).toBe('/admin/audit-log?audit.q=issue-1');

    hasPermissions.mockReturnValue(false);
    expect((await render()).querySelector('.audit-link')).toBeNull();
  });

  it('says that the summary did not load', async () => {
    store.summary.set(null);
    store.summaryFailed.set(true);

    expect((await render()).textContent).toContain(
      'Failed to load the distribution and the history'
    );
  });
});
