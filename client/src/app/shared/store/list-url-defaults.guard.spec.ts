import { TestBed } from '@angular/core/testing';
import {
  type ActivatedRouteSnapshot,
  provideRouter,
  type RouterStateSnapshot,
  UrlTree
} from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ERROR_ISSUE_LIST_QUERY } from '@app/shared/constants';
import { listUrlDefaultsGuard } from './list-url-defaults.guard';

describe('listUrlDefaultsGuard', () => {
  const guard = listUrlDefaultsGuard({
    key: 'errorIssues',
    spec: ERROR_ISSUE_LIST_QUERY,
    filters: { level: 'error', status: 'unresolved' }
  });

  function run(url: string): ReturnType<typeof guard> {
    return TestBed.runInInjectionContext(() =>
      // The guard reads only the URL of the state.
      guard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot)
    );
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });

  it('adds the default filters to a URL with no param of the list', () => {
    const result = run('/admin/error-logs?tab=1');

    expect(result).toBeInstanceOf(UrlTree);
    expect(String(result)).toBe(
      '/admin/error-logs?tab=1&errorIssues.status=unresolved&errorIssues.level=error'
    );
  });

  it('keeps a URL that holds a param of the list', () => {
    expect(run('/admin/error-logs?errorIssues.q=boom')).toBe(true);
  });
});
