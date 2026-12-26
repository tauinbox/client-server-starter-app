import { TestBed } from '@angular/core/testing';
import { signalStore, withMethods } from '@ngrx/signals';
import { withWorking } from './with-working';

describe('withWorking', () => {
  const WorkingStore = signalStore(
    withWorking(),
    withMethods((store) => ({
      run: <T>(action: () => Promise<T>) => store._whileWorking(action)
    }))
  );

  function setup() {
    TestBed.configureTestingModule({ providers: [WorkingStore] });

    return TestBed.inject(WorkingStore);
  }

  it('is on while the action runs and returns its result', async () => {
    const store = setup();
    const action = Promise.withResolvers<string>();

    expect(store.working()).toBe(false);

    const running = store.run(() => action.promise);

    expect(store.working()).toBe(true);

    action.resolve('done');

    expect(await running).toBe('done');
    expect(store.working()).toBe(false);
  });

  it('stays on until the last of two actions ends', async () => {
    const store = setup();
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const firstRun = store.run(() => first.promise);
    const secondRun = store.run(() => second.promise);

    first.resolve();
    await firstRun;

    expect(store.working()).toBe(true);

    second.resolve();
    await secondRun;

    expect(store.working()).toBe(false);
  });

  it('clears the flag and passes the error on when the action fails', async () => {
    const store = setup();
    const failure = new Error('refused');

    await expect(store.run(() => Promise.reject(failure))).rejects.toBe(
      failure
    );
    expect(store.working()).toBe(false);
  });
});
