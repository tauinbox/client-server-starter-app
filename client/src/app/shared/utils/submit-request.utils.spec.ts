import {
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  Injector,
  signal
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, required, submit } from '@angular/forms/signals';
import { Subject, throwError } from 'rxjs';
import { submitRequest } from './submit-request.utils';

describe('submitRequest', () => {
  function setup(request: Subject<string>) {
    const injector = TestBed.inject(Injector);
    const destroyRef = TestBed.inject(DestroyRef);
    const next = vi.fn();
    const calls = { count: 0 };
    const probeForm = form(
      signal({ email: 'a@b.c' }),
      (path) => required(path.email),
      {
        injector,
        submission: {
          action: () => {
            calls.count++;

            return submitRequest(request, destroyRef, { next });
          }
        }
      }
    );

    return { probeForm, next, calls };
  }

  it('keeps the form submitting until the request ends and refuses a second submit', async () => {
    const request = new Subject<string>();
    const { probeForm, next, calls } = setup(request);

    const first = submit(probeForm);
    const second = await submit(probeForm);

    expect(second).toBe(false);
    expect(calls.count).toBe(1);
    expect(probeForm().submitting()).toBe(true);

    request.next('done');
    request.complete();

    expect(await first).toBe(true);
    expect(next).toHaveBeenCalledWith('done');
    expect(probeForm().submitting()).toBe(false);
  });

  it('ends the submission after the error handler of a failed request', async () => {
    const error = vi.fn();
    const destroyRef = TestBed.inject(DestroyRef);

    await submitRequest(
      throwError(() => new Error('boom')),
      destroyRef,
      { error }
    );

    expect(error).toHaveBeenCalled();
  });

  it('drops the request and ends the submission when the host is destroyed', async () => {
    const host = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector)
    );
    const request = new Subject<string>();
    const next = vi.fn();
    const done = submitRequest(request, host.get(DestroyRef), { next });

    host.destroy();
    request.next('late');

    await expect(done).resolves.toBeUndefined();
    expect(next).not.toHaveBeenCalled();
    expect(request.observed).toBe(false);
  });
});
