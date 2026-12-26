import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter, withAutoCleanupInjectors } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { signalStore } from '@ngrx/signals';
import { withEntities } from '@ngrx/signals/entities';
import { Subject } from 'rxjs';
import type { CursorPaginatedResponse } from '@app/shared/types';
import { NotifyService } from '@core/services/notify.service';
import { withCursorList } from './with-cursor-list';

type Row = { id: string };
type Page = CursorPaginatedResponse<Row>;

const pageOf = (id: string): Page => ({
  data: [{ id }],
  meta: { nextCursor: `after-${id}`, hasMore: true, limit: 1 }
});

describe('withCursorList', () => {
  const ListStore = signalStore(
    withEntities<Row>(),
    withCursorList<Row>({ fallbackKey: 'list.errorLoadFailed' })
  );

  function setup() {
    const notify = { error: vi.fn() };

    TestBed.configureTestingModule({
      providers: [ListStore, { provide: NotifyService, useValue: notify }]
    });

    return { store: TestBed.inject(ListStore), notify };
  }

  async function withFirstPage() {
    const context = setup();
    const first = new Subject<Page>();
    const loaded = context.store.loadFirstPage(() => first);

    first.next(pageOf('a'));
    await loaded;

    return context;
  }

  it('loads the next page after a reload abandoned the one in flight', async () => {
    const { store } = await withFirstPage();
    const abandoned = new Subject<Page>();
    const reload = new Subject<Page>();
    const next = new Subject<Page>();

    const abandonedLoad = store.loadNextPage(() => abandoned);
    const reloaded = store.loadFirstPage(() => reload);

    expect(store.isLoadingMore()).toBe(false);

    reload.next(pageOf('b'));
    abandoned.next(pageOf('stale'));
    await Promise.all([abandonedLoad, reloaded]);

    const nextLoad = store.loadNextPage(() => next);

    expect(store.isLoadingMore()).toBe(true);

    next.next(pageOf('c'));
    await nextLoad;

    expect(store.ids()).toEqual(['b', 'c']);
    expect(store.isLoadingMore()).toBe(false);
  });

  it('keeps the flag of a new next page when an abandoned one ends late', async () => {
    const { store } = await withFirstPage();
    const abandoned = new Subject<Page>();
    const reload = new Subject<Page>();

    const abandonedLoad = store.loadNextPage(() => abandoned);
    const reloaded = store.loadFirstPage(() => reload);

    reload.next(pageOf('b'));
    await reloaded;
    void store.loadNextPage(() => new Subject<Page>());
    abandoned.next(pageOf('stale'));
    await abandonedLoad;

    expect(store.isLoadingMore()).toBe(true);
    expect(store.ids()).toEqual(['b']);
  });

  it('reports a failed load', async () => {
    const { store, notify } = setup();
    const first = new Subject<Page>();
    const failure = new HttpErrorResponse({ status: 500 });
    const loaded = store.loadFirstPage(() => first);

    first.error(failure);
    await loaded;

    expect(store.loadFailed()).toBe(true);
    expect(store.loading()).toBe(false);
    expect(notify.error).toHaveBeenCalledExactlyOnceWith(
      failure,
      'list.errorLoadFailed'
    );
  });

  it('cancels each request with the store and reports nothing', async () => {
    const { store, notify } = await withFirstPage();
    const next = new Subject<Page>();
    const nextLoad = store.loadNextPage(() => next);

    TestBed.resetTestingModule();

    expect(next.observed).toBe(false);

    await nextLoad;

    const fetcher = vi.fn(() => new Subject<Page>());

    await store.loadFirstPage(fetcher);

    expect(fetcher).not.toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
  });

  it('cancels a first page with the store and reports nothing', async () => {
    const { store, notify } = setup();
    const first = new Subject<Page>();
    const loaded = store.loadFirstPage(() => first);

    TestBed.resetTestingModule();

    expect(first.observed).toBe(false);

    await loaded;

    expect(notify.error).not.toHaveBeenCalled();
  });

  it('ends with the route that provides it, and a return starts a new list', async () => {
    @Component({ selector: 'nxs-test-list', template: '' })
    class ListComponent {
      readonly store = inject(ListStore);
    }

    @Component({ selector: 'nxs-test-other', template: '' })
    class OtherComponent {}

    const notify = { error: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        { provide: NotifyService, useValue: notify },
        provideRouter(
          [
            { path: 'list', providers: [ListStore], component: ListComponent },
            { path: 'other', component: OtherComponent }
          ],
          withAutoCleanupInjectors()
        )
      ]
    });

    const harness = await RouterTestingHarness.create();
    const { store } = await harness.navigateByUrl('/list', ListComponent);
    const first = new Subject<Page>();
    const loaded = store.loadFirstPage(() => first);

    first.next(pageOf('a'));
    await loaded;

    const next = new Subject<Page>();
    const nextLoad = store.loadNextPage(() => next);

    await harness.navigateByUrl('/other', OtherComponent);

    expect(next.observed).toBe(false);

    await nextLoad;

    expect(notify.error).not.toHaveBeenCalled();

    const reopened = await harness.navigateByUrl('/list', ListComponent);

    expect(reopened.store).not.toBe(store);
    expect(reopened.store.ids()).toEqual([]);
  });
});
