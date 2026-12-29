import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SORT_BY,
  DEFAULT_SORT_ORDER,
  ERROR_ISSUE_LIST_QUERY
} from '@app/shared/constants';
import type { ListFilters, SortOrder } from '@app/shared/types';
import { bindListToUrl } from './bind-list-to-url';

type Filters = Partial<ListFilters<typeof ERROR_ISSUE_LIST_QUERY>>;

@Component({ selector: 'nxs-test-list', template: '' })
class ListComponent {
  readonly filters = signal<Filters>({});
  readonly sortBy = signal(DEFAULT_SORT_BY);
  readonly sortOrder = signal<SortOrder>(DEFAULT_SORT_ORDER);
  readonly load = vi.fn();
  readonly list = bindListToUrl(
    {
      listSpec: ERROR_ISSUE_LIST_QUERY,
      listUrlKey: 'errors',
      filters: this.filters,
      sortBy: this.sortBy,
      sortOrder: this.sortOrder,
      setFilters: (filters: Filters) => this.filters.set(filters),
      setSorting: (sortBy: string, sortOrder: SortOrder) => {
        this.sortBy.set(sortBy);
        this.sortOrder.set(sortOrder);
      },
      load: this.load
    },
    { typed: ['requestId'] }
  );
}

@Component({ selector: 'nxs-test-detail', template: '' })
class DetailComponent {}

describe('bindListToUrl', () => {
  let harness: RouterTestingHarness;
  let router: Router;
  let list: ListComponent;
  let guard: PromiseWithResolvers<boolean>;

  beforeEach(async () => {
    guard = Promise.withResolvers<boolean>();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'list', component: ListComponent },
          {
            path: 'detail',
            component: DetailComponent,
            canActivate: [() => guard.promise]
          }
        ])
      ]
    });
    router = TestBed.inject(Router);
    harness = await RouterTestingHarness.create();
    list = await harness.navigateByUrl('/list', ListComponent);
  });

  it('writes a search to the URL and loads the list once', async () => {
    list.list.setFilters({ q: 'beta' });
    await harness.fixture.whenStable();

    expect(router.url).toBe('/list?errors.q=beta');
    expect(list.filters()).toEqual({ q: 'beta' });
    expect(list.load).toHaveBeenCalledTimes(2);
  });

  it('lets a link in progress open its page and drops the search', async () => {
    const opened = router.navigateByUrl('/detail');

    list.list.setFilters({ q: 'beta' });
    harness.detectChanges();
    guard.resolve(true);

    expect(await opened).toBe(true);
    await harness.fixture.whenStable();
    expect(router.url).toBe('/detail');
  });

  it('applies the search when the link in progress is refused', async () => {
    const opened = router.navigateByUrl('/detail');

    list.list.setFilters({ q: 'beta' });
    harness.detectChanges();
    guard.resolve(false);

    expect(await opened).toBe(false);
    await harness.fixture.whenStable();
    expect(router.url).toBe('/list?errors.q=beta');
  });

  it('keeps a select that is still being written when a search follows', async () => {
    list.list.setFilters({ level: 'error' });
    list.list.setFilters({ q: 'beta' });
    await harness.fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams).toEqual({
      'errors.level': 'error',
      'errors.q': 'beta'
    });
  });

  it('lets a link in progress open its page and drops a typed filter', async () => {
    const opened = router.navigateByUrl('/detail');

    list.list.setFilters({ requestId: 'req-1' });
    harness.detectChanges();
    guard.resolve(true);

    expect(await opened).toBe(true);
    await harness.fixture.whenStable();
    expect(router.url).toBe('/detail');
  });

  it('replaces the history entry for a typed filter and adds one for a select', async () => {
    const navigate = vi.spyOn(router, 'navigate');

    list.list.setFilters({ requestId: 'req-1' });
    await harness.fixture.whenStable();
    list.list.setFilters({ requestId: 'req-1', level: 'error' });
    await harness.fixture.whenStable();

    expect(navigate.mock.calls.map(([, extras]) => extras?.replaceUrl)).toEqual(
      [true, false]
    );
    expect(router.parseUrl(router.url).queryParams).toEqual({
      'errors.level': 'error',
      'errors.requestId': 'req-1'
    });
  });

  it('keeps a filter that is still being written when another filter or a sort follows', async () => {
    list.list.setFilters({ level: 'error' });
    list.list.setFilters({ status: 'resolved' });
    list.list.setSort('eventCount', 'asc');
    await harness.fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams).toEqual({
      'errors.level': 'error',
      'errors.status': 'resolved',
      'errors.sortBy': 'eventCount',
      'errors.sortOrder': 'asc'
    });
  });

  it('resets every filter, one still being written and a waiting search too, and keeps the sort', async () => {
    list.list.setSort('eventCount', 'asc');
    await harness.fixture.whenStable();
    list.list.setFilters({ level: 'error' });
    list.list.setFilters({ q: 'beta' });
    list.list.resetFilters();
    await harness.fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams).toEqual({
      'errors.sortBy': 'eventCount',
      'errors.sortOrder': 'asc'
    });
    expect(list.filters()).toEqual({});
  });
});
