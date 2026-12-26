import { HttpErrorResponse } from '@angular/common/http';
import {
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  Injector,
  signal,
  type WritableSignal
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, required, submit } from '@angular/forms/signals';
import { Subject, throwError } from 'rxjs';
import { ErrorKeys } from '@app/shared/constants';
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

  describe('a refusal of the value of one field', () => {
    async function refuseAfter(edit: (email: WritableSignal<string>) => void) {
      const request = new Subject<string>();
      const destroyRef = TestBed.inject(DestroyRef);
      const error = vi.fn();
      const probeForm = form(signal({ email: 'a@b.c' }), {
        injector: TestBed.inject(Injector),
        submission: {
          action: ({ email }) =>
            submitRequest(request, destroyRef, {
              refusal: { field: email, keys: [ErrorKeys.USERS.EMAIL_EXISTS] },
              error
            })
        }
      });
      const done = submit(probeForm);

      edit(probeForm.email().value);
      request.error(
        new HttpErrorResponse({
          status: 409,
          error: { errorKey: ErrorKeys.USERS.EMAIL_EXISTS }
        })
      );
      await done;

      return { errors: probeForm.email().errors(), error };
    }

    it('goes to the field that still holds the value', async () => {
      const { errors, error } = await refuseAfter(() => undefined);

      expect(errors).toMatchObject([{ message: ErrorKeys.USERS.EMAIL_EXISTS }]);
      expect(error).not.toHaveBeenCalled();
    });

    it('goes to the error handler when the user changed the value while the request ran', async () => {
      const { errors, error } = await refuseAfter((email) =>
        email.set('d@e.f')
      );

      expect(errors).toEqual([]);
      expect(error).toHaveBeenCalledTimes(1);
    });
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
