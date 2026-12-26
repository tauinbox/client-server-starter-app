import { TestBed } from '@angular/core/testing';
import { signalStore } from '@ngrx/signals';
import { Subject } from 'rxjs';
import { withLoadOnce } from './with-load-once';

type NameResponse = { data: string };

describe('withLoadOnce', () => {
  function setup() {
    const requests: Subject<NameResponse>[] = [];
    const LoadStore = signalStore(
      withLoadOnce({
        empty: { name: '' },
        fetcher: () => () => {
          const request = new Subject<NameResponse>();

          requests.push(request);

          return request;
        },
        toState: ({ data }: NameResponse) => ({ name: data })
      })
    );

    TestBed.configureTestingModule({ providers: [LoadStore] });

    return { store: TestBed.inject(LoadStore), requests };
  }

  async function loadedWith(data: string) {
    const context = setup();
    const loading = context.store.load();

    context.requests[0].next({ data });
    await loading;

    return context;
  }

  it('shares one request between concurrent loads and keeps its result', async () => {
    const { store, requests } = setup();
    const loads = [store.load(), store.load()];

    expect(requests).toHaveLength(1);

    requests[0].next({ data: 'a' });
    await Promise.all(loads);
    void store.load();

    expect(requests).toHaveLength(1);
    expect(store.name()).toBe('a');
    expect(store.loaded()).toBe(true);
  });

  it('sends a new request on reload() and drops the older response', async () => {
    const { store, requests } = setup();
    const older = store.load();
    const newer = store.reload();

    requests[1].next({ data: 'new' });
    await newer;
    requests[0].next({ data: 'old' });
    await older;

    expect(store.name()).toBe('new');
  });

  it('joins the running reload when an older request ends first', async () => {
    const { store, requests } = setup();
    const older = store.load();
    const newer = store.reload();

    requests[0].next({ data: 'old' });
    await older;

    const joined = store.load();

    expect(requests).toHaveLength(2);

    requests[1].next({ data: 'new' });
    await Promise.all([newer, joined]);

    expect(store.name()).toBe('new');
  });

  it('retries on the next load() after a failure', async () => {
    const { store, requests } = setup();
    const failed = store.load();

    requests[0].error(new Error('offline'));
    await failed;

    expect(store.loaded()).toBe(false);

    const retried = store.load();

    requests[1].next({ data: 'a' });
    await retried;

    expect(store.name()).toBe('a');
  });

  it('joins a running reload when the state is already loaded', async () => {
    const { store } = await loadedWith('a');
    const reloading = store.reload();

    expect(store.load()).toBe(reloading);
  });

  it('keeps the loaded state when a reload fails', async () => {
    const { store, requests } = await loadedWith('a');
    const reloading = store.reload();

    requests[1].error(new Error('offline'));
    await reloading;

    expect(store.name()).toBe('a');
    expect(store.loaded()).toBe(true);
  });

  it('clear() empties the state and drops the response in flight', async () => {
    const { store, requests } = await loadedWith('a');
    const reloading = store.reload();

    store.clear();
    requests[1].next({ data: 'late' });
    await reloading;

    expect(store.name()).toBe('');
    expect(store.loaded()).toBe(false);
  });
});
